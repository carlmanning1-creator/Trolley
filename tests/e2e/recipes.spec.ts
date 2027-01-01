import { expect, test, type Page } from "@playwright/test";
import {
  admin,
  createTestHousehold,
  createTestPerson,
  removeTestHousehold,
  removeTestPerson,
  signInThroughUi,
  type TestHousehold,
  type TestPerson,
} from "./helpers";
import { receiptPhoto } from "./receipt-fixture";
import { recipePhoto } from "./recipe-fixture";

// These use the real recipe reader (a cent or two a run), like the receipt test.
let house: TestHousehold;
let grace: TestPerson;

test.beforeAll(async () => {
  house = await createTestHousehold();
  grace = await createTestPerson("Grace", house.id);
});
test.afterAll(async () => {
  const { data: files } = await admin.storage.from("product-images").list(house.id);
  if (files?.length) await admin.storage.from("product-images").remove(files.map((f) => `${house.id}/${f.name}`));
  await admin.from("meal_ingredients").delete().eq("household_id", house.id);
  await admin.from("meals").delete().eq("household_id", house.id);
  await admin.from("products").delete().eq("household_id", house.id);
  await removeTestPerson(grace);
  await removeTestHousehold(house);
});

test.describe.configure({ mode: "serial" });

async function newMeal(page: Page) {
  await signInThroughUi(page, grace);
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Meals" }).click();
  await page.getByRole("button", { name: "Our meals" }).click();
  await page.getByRole("button", { name: "+ New meal" }).click();
}

test("a recipe photo becomes a meal with its ingredients and amounts, and keeps the picture", async ({ page }) => {
  test.setTimeout(150_000);
  await newMeal(page);
  await page
    .getByLabel("Choose a recipe screenshot or picture")
    .setInputFiles({ name: "recipe.jpg", mimeType: "image/jpeg", buffer: await recipePhoto() });
  const name = page.getByLabel("Meal name");
  await expect(name).toHaveValue(/leek pie/i, { timeout: 90_000 });

  // Amounts in shopping units come through; spoons and cups don't.
  const read = page.getByRole("list", { name: "Ingredients read" });
  await expect(read.getByRole("textbox", { name: /Amount of Chicken thigh/i })).toHaveValue("800g");
  await expect(read.getByRole("textbox", { name: /Amount of Leek/i })).toHaveValue("2");
  // Flour is pantry; untick salt and pepper.
  await expect(read.locator("li").filter({ has: page.locator('input[value*="lour" i]') }).getByRole("button", { name: "Pantry" })).toHaveAttribute("aria-pressed", "true");
  const salt = read.getByRole("checkbox", { name: /Include Salt/i });
  if (await salt.count()) await salt.uncheck();

  await page.getByRole("button", { name: /^Save meal with \d+ ingredients$/ }).click();
  await expect(page.getByRole("heading", { name: "Meal", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open the recipe picture" })).toBeVisible();
  await expect(page.getByTestId("sync-status")).toHaveText("Synced", { timeout: 30_000 });

  const { data: meal } = await admin.from("meals").select("id, name, recipe_image_path").eq("household_id", house.id).single();
  expect(meal!.name).toMatch(/leek pie/i);
  expect(meal!.recipe_image_path).toMatch(new RegExp(`^${house.id}/recipe-`));
  const { data: ings } = await admin.from("meal_ingredients").select("name, quantity, unit, is_pantry").eq("meal_id", meal!.id).is("deleted_at", null);
  const byName = (re: RegExp) => ings!.find((i) => re.test(i.name));
  expect(byName(/chicken thigh/i)).toMatchObject({ quantity: 800, unit: "g" });
  expect(byName(/leek/i)).toMatchObject({ quantity: 2, unit: null });
  expect(byName(/flour/i)?.is_pantry).toBe(true);
  expect(byName(/salt/i)).toBeUndefined();
  expect(ings!.some((i) => /water|oven|bake/i.test(i.name))).toBe(false);

  // The picture reaches storage, and opens full size.
  await expect
    .poll(async () => (await admin.storage.from("product-images").download(meal!.recipe_image_path!)).error === null, { timeout: 30_000 })
    .toBe(true);
  await page.getByRole("button", { name: "Open the recipe picture" }).click();
  await expect(page.getByRole("img", { name: "The recipe" })).toBeVisible();
  await page.getByRole("button", { name: "Close the recipe picture" }).click();
});

test("a recipe link is read and kept on the meal", async ({ page }) => {
  test.setTimeout(150_000);
  const link = "https://www.bbcgoodfood.com/recipes/chicken-leek-pie";
  await newMeal(page);
  await page.getByLabel("Recipe link").fill(link);
  await page.getByRole("button", { name: "Read", exact: true }).click();
  await expect(page.getByLabel("Meal name")).toHaveValue(/leek/i, { timeout: 90_000 });
  // It's close to the meal saved above, so it says so.
  await expect(page.getByRole("status").filter({ hasText: "You already have a meal called" })).toBeVisible();
  await page.getByLabel("Meal name").fill("BBC chicken and leek pie");
  await page.getByRole("button", { name: /^Save meal with/ }).click();
  await expect(page.getByRole("link", { name: "Open recipe" })).toHaveAttribute("href", link);
  await expect(page.getByTestId("sync-status")).toHaveText("Synced", { timeout: 30_000 });
  const { data: meal } = await admin.from("meals").select("id, recipe_url").eq("household_id", house.id).eq("name", "BBC chicken and leek pie").single();
  expect(meal!.recipe_url).toBe(link);
  const { count } = await admin.from("meal_ingredients").select("id", { count: "exact", head: true }).eq("meal_id", meal!.id);
  expect(count).toBeGreaterThan(5);
});

test("a picture that isn't a recipe says so kindly", async ({ page }) => {
  test.setTimeout(120_000);
  await newMeal(page);
  await page
    .getByLabel("Choose a recipe screenshot or picture")
    .setInputFiles({ name: "receipt.jpg", mimeType: "image/jpeg", buffer: await receiptPhoto() });
  await expect(page.getByRole("alert").filter({ hasText: /doesn't look like a recipe/i })).toBeVisible({ timeout: 90_000 });
  await expect(page.getByLabel("Name of the meal")).toBeVisible();
});

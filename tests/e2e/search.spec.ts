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

let house: TestHousehold;
let person: TestPerson;

test.beforeAll(async () => {
  house = await createTestHousehold();
  person = await createTestPerson("Searcher", house.id);
});
test.afterAll(async () => {
  await removeTestPerson(person);
  await removeTestHousehold(house);
});

const item = (page: Page, name: string) => page.locator(`[data-testid="list-item"][data-name="${name}"]`);

test("search the list you're on, tick from the results, and find things already in the trolley", async ({ page }) => {
  const rows = ["Tomatoes", "Tomato paste", "Milk", "Bread", "Cheese"].map((name, i) => ({
    id: crypto.randomUUID(),
    household_id: house.id,
    list_id: house.groceriesId,
    name,
    note: name === "Cheese" ? "for the tomato toasties" : null,
    checked: name === "Bread",
    created_at: new Date(Date.now() - (10 - i) * 1000).toISOString(),
  }));
  await admin.from("list_items").insert(rows).throwOnError();
  await admin
    .from("list_items")
    .insert({ id: crypto.randomUUID(), household_id: house.id, list_id: house.hardwareId, name: "Tomato stakes" })
    .throwOnError();

  await signInThroughUi(page, person);
  await expect(item(page, "Milk")).toBeVisible({ timeout: 20_000 });

  await page.getByRole("button", { name: "Search Groceries" }).click();
  const box = page.getByRole("searchbox", { name: "Search Groceries" });
  await expect(box).toBeFocused();
  await expect(page.getByLabel("Add an item")).toHaveCount(0);
  await box.fill("tom");
  // Name or note matches, only on this list.
  await expect(item(page, "Tomatoes")).toBeVisible();
  await expect(item(page, "Tomato paste")).toBeVisible();
  await expect(item(page, "Cheese")).toBeVisible();
  await expect(item(page, "Milk")).toHaveCount(0);
  await expect(item(page, "Tomato stakes")).toHaveCount(0);

  // Tick straight from the results.
  await item(page, "Tomatoes").getByRole("checkbox").click();
  await expect(item(page, "Tomatoes")).toHaveAttribute("data-checked", "true");
  await expect(item(page, "Tomatoes")).toBeVisible();

  // Things already in the trolley turn up too, so they can be unticked.
  await box.fill("bread");
  await expect(item(page, "Bread")).toHaveAttribute("data-checked", "true");
  await expect(page.getByText("Only in the trolley:")).toBeVisible();
  await box.fill("zzz");
  await expect(page.getByText("Nothing on this list matches.")).toBeVisible();

  // Done puts the whole list back.
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByRole("searchbox", { name: "Search Groceries" })).toHaveCount(0);
  await expect(item(page, "Milk")).toBeVisible();
  await expect(page.getByLabel("Add an item")).toBeVisible();

  // Moving to another list closes the search.
  await page.getByRole("button", { name: "Search Groceries" }).click();
  await page.getByRole("searchbox", { name: "Search Groceries" }).fill("tom");
  await page.getByRole("button", { name: /Bunnings/ }).click();
  await expect(item(page, "Tomato stakes")).toBeVisible();
  await expect(page.getByRole("searchbox", { name: "Search Bunnings" })).toHaveCount(0);
});

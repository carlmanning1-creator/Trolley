import { randomUUID } from "node:crypto";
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
let grace: TestPerson;
const ids: Record<string, string> = {};
const itemId = randomUUID();

test.beforeAll(async () => {
  house = await createTestHousehold();
  grace = await createTestPerson("Grace", house.id); // not the admin: anyone can tidy up
  const names: [string, boolean][] = [
    ["Mushroom", false],
    ["Mushrooms", true],
    ["Yogurt", false],
    ["Yogurts", false],
    ["Cheese", false],
    ["Cream cheese", false],
    ["Coke Zero", false],
    ["Coke no sugar", false],
  ];
  for (const [name] of names) ids[name] = randomUUID();
  await admin
    .from("products")
    .insert(names.map(([name, is_staple]) => ({ id: ids[name], household_id: house.id, name, is_staple })))
    .throwOnError();
  await admin
    .from("list_items")
    .insert({ id: itemId, household_id: house.id, list_id: house.groceriesId, product_id: ids["Mushroom"], name: "Mushroom", added_by: grace.id })
    .throwOnError();
});
test.afterAll(async () => {
  await admin.from("list_items").delete().eq("household_id", house.id);
  await admin.from("products").delete().eq("household_id", house.id);
  await removeTestPerson(grace);
  await removeTestHousehold(house);
});

test.describe.configure({ mode: "serial" });

const group = (page: Page, name: string) => page.getByTestId("tidy-group").filter({ hasText: name });

async function openTidy(page: Page) {
  await signInThroughUi(page, grace);
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: /Tidy up products/ }).click();
  await expect(page.getByRole("heading", { name: "Tidy up products" })).toBeVisible();
}

test("suggests same-name products, merges them into the staple and moves the list item", async ({ page }) => {
  await openTidy(page);
  await expect(group(page, "Mushrooms")).toBeVisible();
  await expect(group(page, "Yogurts")).toBeVisible();
  // Different things aren't suggested.
  await expect(group(page, "Cream cheese")).toHaveCount(0);

  // The staple is picked to keep.
  await expect(group(page, "Mushrooms").getByRole("radio", { name: /^Mushrooms/ })).toBeChecked();
  await group(page, "Mushrooms").getByRole("button", { name: "Merge" }).click();
  await expect(group(page, "Mushrooms")).toHaveCount(0);

  const item = await admin.from("list_items").select("product_id").eq("id", itemId).single();
  expect(item.data!.product_id).toBe(ids["Mushrooms"]);
  const hidden = await admin.from("products").select("deleted_at").eq("id", ids["Mushroom"]).single();
  expect(hidden.data!.deleted_at).not.toBeNull();
});

test("'They're different' is remembered", async ({ page }) => {
  await openTidy(page);
  await group(page, "Yogurts").getByRole("button", { name: "They're different" }).click();
  await expect(group(page, "Yogurts")).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Nothing to tidy" })).toBeVisible();
  await expect(page.getByTestId("sync-status")).toHaveText("Synced", { timeout: 20_000 });
  const rows = await admin.from("products").select("id, distinct_from").in("id", [ids["Yogurt"], ids["Yogurts"]]);
  expect(rows.data!.find((r) => r.id === ids["Yogurt"])!.distinct_from).toEqual([ids["Yogurts"]]);
});

test("merge any products by hand, choosing the name to keep", async ({ page }) => {
  await openTidy(page);
  await page.getByRole("button", { name: /Merge any two products/ }).click();
  await page.getByLabel("Search products").fill("coke");
  await page.getByRole("checkbox", { name: /Coke no sugar/ }).check();
  await page.getByRole("checkbox", { name: /Coke Zero/ }).check();
  await page.getByRole("radio", { name: /^Coke Zero/ }).check();
  await page.getByRole("button", { name: 'Merge into "Coke Zero"' }).click();
  await expect(page.getByRole("status").filter({ hasText: 'Merged into "Coke Zero".' })).toBeVisible();
  const rows = await admin.from("products").select("name, deleted_at").in("id", [ids["Coke Zero"], ids["Coke no sugar"]]);
  expect(rows.data!.find((r) => r.name === "Coke Zero")!.deleted_at).toBeNull();
  expect(rows.data!.find((r) => r.name === "Coke no sugar")!.deleted_at).not.toBeNull();
});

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
let carl: TestPerson;
let bec: TestPerson;

test.beforeAll(async () => {
  house = await createTestHousehold();
  carl = await createTestPerson("Carl", house.id);
  bec = await createTestPerson("Bec", house.id);
  // Fruit & Veg, then Dairy & Eggs, then Pantry in the household's order.
  const rows = [
    ["Bananas", "Fruit & Veg"],
    ["Cheese", "Dairy & Eggs"],
    ["Rice", "Pantry"],
  ].map(([name, aisle]) => ({ household_id: house.id, list_id: house.groceriesId, name, aisle_id: house.aisles[aisle] }));
  await admin.from("list_items").insert(rows).throwOnError();
});
test.afterAll(async () => {
  await removeTestPerson(carl);
  await removeTestPerson(bec);
  await removeTestHousehold(house);
});

test.describe.configure({ mode: "serial" });

// Aisle headings on the list, without icons or fold arrows.
const headings = async (page: Page) =>
  (await page.locator("main h3").allTextContents())
    .map((h) => h.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, ""))
    .filter((h) => ["Fruit & Veg", "Dairy & Eggs", "Pantry"].includes(h));

test("set your own order while shopping; it's yours alone and ticks stay shared", async ({ page, browser }) => {
  await signInThroughUi(page, carl);
  await expect.poll(() => headings(page), { timeout: 20_000 }).toEqual(["Fruit & Veg", "Dairy & Eggs", "Pantry"]);

  await page.getByRole("button", { name: "Start shopping" }).click();
  await page.getByRole("button", { name: "Coles" }).click();
  await page.getByRole("button", { name: "Reorder aisles" }).click();
  await expect(page.getByRole("heading", { name: "My aisle order: Coles" })).toBeVisible();
  // The household's aisles here: Fruit & Veg, Bakery, Dairy & Eggs, Pantry, Other. Three moves up puts Pantry first.
  for (let i = 0; i < 3; i++) await page.getByRole("button", { name: "Move Pantry up" }).click();
  await expect(page.getByTestId("own-aisle-order").locator("li").first()).toContainText("Pantry");
  await page.getByRole("button", { name: "Done" }).click();
  await expect.poll(() => headings(page)).toEqual(["Pantry", "Fruit & Veg", "Dairy & Eggs"]);

  // Bec at the same time sees the usual order, and Carl's tick.
  const ctx = await browser.newContext();
  const pb = await ctx.newPage();
  await signInThroughUi(pb, bec);
  await expect.poll(() => headings(pb), { timeout: 20_000 }).toEqual(["Fruit & Veg", "Dairy & Eggs", "Pantry"]);
  await page.locator('[data-testid="list-item"][data-name="Rice"]').getByRole("checkbox").click();
  await expect(page.getByTestId("sync-status")).toHaveText("Synced", { timeout: 20_000 });
  await pb.reload();
  await pb.getByRole("button", { name: /In the trolley/ }).click();
  await expect(pb.locator('[data-testid="list-item"][data-name="Rice"]')).toHaveAttribute("data-checked", "true", { timeout: 20_000 });
  await ctx.close();

  await expect
    .poll(async () => (await admin.from("aisle_orders").select("profile_id, store").eq("household_id", house.id)).data)
    .toEqual([{ profile_id: carl.id, store: "coles" }]);
});

test("an everyday order from Settings, and Reset goes back", async ({ page }) => {
  await admin.from("list_items").update({ checked: false }).eq("household_id", house.id).throwOnError();
  await admin.from("shopping_sessions").update({ ended_at: new Date().toISOString() }).eq("household_id", house.id).throwOnError();
  await signInThroughUi(page, carl);
  await expect.poll(() => headings(page), { timeout: 20_000 }).toEqual(["Fruit & Veg", "Dairy & Eggs", "Pantry"]);

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Everyday" }).click();
  await expect(page.getByRole("heading", { name: "My aisle order: Everyday" })).toBeVisible();
  for (let i = 0; i < 2; i++) await page.getByRole("button", { name: "Move Dairy & Eggs up" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect.poll(() => headings(page)).toEqual(["Dairy & Eggs", "Fruit & Veg", "Pantry"]);

  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Everyday" }).click();
  await page.getByRole("button", { name: "Reset to household order" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect.poll(() => headings(page)).toEqual(["Fruit & Veg", "Dairy & Eggs", "Pantry"]);
});

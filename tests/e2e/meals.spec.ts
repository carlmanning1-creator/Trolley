import { expect, test, type Page } from "@playwright/test";
import { generateKeyPairSync, randomBytes } from "node:crypto";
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
});
test.afterAll(async () => {
  await removeTestPerson(carl);
  await removeTestPerson(bec);
  await removeTestHousehold(house);
});

test.describe.configure({ mode: "serial" });
test.use({ timezoneId: "Australia/Sydney" });

// The phone's "today", in Sydney like the family's phones.
function sydneyDay(offset = 0): string {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Australia/Sydney" }).format(d);
}
const today = sydneyDay();
const planId = (day: string) => `${house.id}:${day}`;

async function synced(page: Page) {
  await expect(page.getByTestId("sync-status")).toHaveText("Synced", { timeout: 20_000 });
}
async function openMeals(page: Page) {
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Meals" }).click();
  await expect(page.getByRole("heading", { name: "Meals", level: 2 })).toBeVisible();
}
const dayRow = (page: Page, day: string) => page.locator(`[data-testid="plan-days"] li[data-day="${day}"]`);
async function planRow(day: string) {
  return (await admin.from("meal_plan_days").select("*").eq("id", planId(day)).maybeSingle()).data;
}

test("plan a new meal, give it ingredients, then add them to Groceries after a check", async ({ page }) => {
  await signInThroughUi(page, carl);
  await openMeals(page);
  await page.getByRole("tab", { name: "week" }).click();

  // Nothing planned yet: today stands out.
  await expect(dayRow(page, today)).toHaveAttribute("data-empty", "true");
  await expect(dayRow(page, today)).toContainText("Nothing planned");

  await dayRow(page, today).getByRole("button").click();
  await expect(page.getByRole("heading", { name: "Dinner, Today" })).toBeVisible();
  await page.getByRole("button", { name: "+ New meal" }).click();
  await page.getByLabel("Name of the meal").fill("chicken tacos");
  await page.getByRole("button", { name: "Add meal" }).click();
  await expect(dayRow(page, today)).toContainText("Chicken tacos");
  await expect(dayRow(page, today)).toHaveAttribute("data-empty", "false");

  // No ingredients yet: the notice offers to add some.
  await page.getByRole("button", { name: "Add ingredients", exact: true }).click();
  for (const thing of ["Chicken thighs", "Taco shells", "Taco spice mix"]) {
    await page.getByLabel("Add an ingredient").fill(thing);
    await page.getByLabel("Add an ingredient").press("Enter");
    await expect(page.getByTestId("ingredient-row").filter({ hasText: thing })).toBeVisible();
  }
  await page.getByTestId("ingredient-row").filter({ hasText: "Taco spice mix" }).getByRole("button", { name: "Pantry" }).click();
  await page.getByRole("button", { name: "Done" }).click();

  await page.getByRole("button", { name: "Add ingredients to Groceries" }).click();
  await expect(page.getByRole("heading", { name: "Which days need ingredients?" })).toBeVisible();
  await page.screenshot({ path: `test-results/meals-choose-days-${test.info().project.name}.png` });
  await page.getByRole("button", { name: /Next: check 1 meal's ingredients/ }).click();
  await expect(page.getByRole("heading", { name: "Check the ingredients" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Taco spice mix/ })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /Chicken thighs/ })).toBeChecked();
  await page.screenshot({ path: `test-results/meals-review-${test.info().project.name}.png` });
  await page.getByRole("button", { name: "Add 2 items to Groceries" }).click();
  await expect(page.getByText("Added 2 items to Groceries")).toBeVisible();
  await expect(dayRow(page, today)).toContainText("On the list");

  // On the list, saying what they're for.
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Lists" }).click();
  const thighs = page.locator('[data-testid="list-item"][data-name="Chicken thighs"]');
  await expect(thighs).toBeVisible();
  await expect(thighs).toContainText("For Chicken tacos");
  await expect(page.locator('[data-testid="list-item"][data-name="Taco spice mix"]')).toHaveCount(0);

  await synced(page);
  await expect.poll(async () => (await planRow(today))?.added_item_ids?.length, { timeout: 20_000 }).toBe(2);
  const meals = (await admin.from("meals").select("name").eq("household_id", house.id)).data;
  expect(meals).toEqual([{ name: "Chicken tacos" }]);
});

test("the same meal typed another way is caught, and the library finds it", async ({ page }) => {
  await signInThroughUi(page, carl);
  await openMeals(page);
  await page.getByRole("button", { name: "Our meals" }).click();
  await page.getByRole("button", { name: "+ New meal" }).click();
  await page.getByLabel("Name of the meal").fill("chiken taco");
  await page.getByRole("button", { name: "Add meal" }).click();
  await expect(page.getByText("Looks like one you already have:")).toBeVisible();
  await page.getByRole("button", { name: "Use Chicken tacos" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Chicken tacos");
  await page.getByRole("button", { name: "Done" }).click();

  // Back in the library, still with just the one meal.
  await expect(page.getByRole("heading", { name: "Our meals (1)" })).toBeVisible();
  await page.getByPlaceholder("Search").fill("TACO");
  await expect(page.getByTestId("meal-row")).toHaveCount(1);
  await expect(page.getByTestId("meal-row")).toContainText("3 ingredients");
  await page.keyboard.press("Escape");

  await synced(page);
  expect((await admin.from("meals").select("id").eq("household_id", house.id)).data).toHaveLength(1);
});

test("swapping a meal offers to take its unbought ingredients off the list", async ({ page }) => {
  await signInThroughUi(page, carl);
  await openMeals(page);
  await page.getByRole("tab", { name: "week" }).click();
  await dayRow(page, today).getByRole("button").click();
  await expect(page.getByTestId("day-detail")).toContainText("Chicken tacos");
  await page.screenshot({ path: `test-results/meals-day-${test.info().project.name}.png` });
  await page.getByRole("button", { name: "Swap" }).click();
  await page.getByRole("button", { name: "Eating out" }).click();

  await expect(page.getByRole("heading", { name: "Take Chicken tacos's ingredients off?" })).toBeVisible();
  await page.getByRole("button", { name: "Take them off the list" }).click();
  await expect(page.getByText("Took 2 off the list")).toBeVisible();
  await expect(dayRow(page, today)).toContainText("Eating out");

  await synced(page);
  await expect
    .poll(async () =>
      (await admin.from("list_items").select("deleted_at").eq("household_id", house.id).in("name", ["Chicken thighs", "Taco shells"])).data?.every(
        (r) => r.deleted_at,
      ),
    )
    .toBe(true);
  expect((await planRow(today))?.added_item_ids).toEqual([]);
});

test("picking a meal with ingredients asks whether to add them now; Not now leaves them for later", async ({ page }) => {
  const tomorrow = sydneyDay(1);
  await signInThroughUi(page, carl);
  await openMeals(page);
  const target = tomorrow; // the fortnight view always shows tomorrow
  await page.getByRole("tab", { name: "fortnight" }).click();
  await dayRow(page, target).getByRole("button").click();
  await page.getByRole("button", { name: /Chicken tacos/ }).first().click();
  await expect(page.getByRole("heading", { name: "Add Chicken tacos's ingredients now?" })).toBeVisible();
  await page.getByRole("button", { name: "Not now" }).click();
  await expect(page.getByRole("heading", { name: "Add Chicken tacos's ingredients now?" })).toHaveCount(0);

  // Later, the day picker has it ready to tick.
  await page.getByRole("button", { name: "Add ingredients to Groceries" }).click();
  await expect(page.getByRole("checkbox").first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Next: check 1 meal's ingredients/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await synced(page);
  await expect.poll(async () => (await planRow(target))?.meal_id).toBeTruthy();
  expect((await planRow(target))?.ingredients_added_at).toBeNull();
});

test("each day can carry a note", async ({ page }) => {
  await signInThroughUi(page, carl);
  await openMeals(page);
  await page.getByRole("tab", { name: "day" }).click();
  const note = page.getByLabel("Note for the day (optional)");
  await note.fill("Grace not home");
  await note.press("Enter");
  await page.getByRole("tab", { name: "week" }).click();
  await expect(dayRow(page, today)).toContainText("Note: Grace not home");
  await synced(page);
  await expect.poll(async () => (await planRow(today))?.note).toBe("Grace not home");
});

test("the kitchen screen switches to meals, or shows both side by side", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await signInThroughUi(page, carl);
  await expect(page.getByLabel("Add an item")).toBeVisible({ timeout: 20_000 });
  await page.goto("/kiosk");
  await page.getByRole("tab", { name: "Meals" }).click();
  await expect(page.getByRole("button", { name: /^Tonight/ })).toBeVisible();
  await page.screenshot({ path: "test-results/kiosk-meals.png" });
  await expect(page.getByLabel("Add an item")).toHaveCount(0);
  await page.getByRole("button", { name: "Split view" }).click();
  await expect(page.getByLabel("Add an item")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Tonight/ })).toBeVisible();
  await page.screenshot({ path: "test-results/kiosk-split.png" });
  // Remembered on this screen.
  await page.reload();
  await expect(page.getByRole("button", { name: "Split view" })).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  await page.getByRole("button", { name: "Split view" }).click();
  await expect(page.getByRole("tab", { name: "Groceries" })).toHaveAttribute("aria-selected", "true");
});

// A push subscription the push service accepts, for checking a notification really went.
async function phoneFor(person: TestPerson) {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-65);
  await admin
    .from("push_subscriptions")
    .insert({
      profile_id: person.id,
      household_id: house.id,
      endpoint: `https://httpbin.org/status/201?${randomBytes(4).toString("hex")}`,
      keys: { p256dh: Buffer.from(raw).toString("base64url"), auth: randomBytes(16).toString("base64url") },
    })
    .throwOnError();
}

test("the plan shows who added a dinner, and picking someone else to cook tells them", async ({ page }) => {
  const day = sydneyDay(2);
  const meal = crypto.randomUUID();
  await admin.from("meals").insert({ id: meal, household_id: house.id, name: "Bec's curry" }).throwOnError();
  await admin
    .from("meal_plan_days")
    .upsert({ id: planId(day), household_id: house.id, day, kind: "meal", meal_id: meal, added_by: bec.id })
    .throwOnError();
  await admin.from("push_subscriptions").delete().eq("profile_id", bec.id);
  await phoneFor(bec);

  await signInThroughUi(page, carl);
  await openMeals(page);
  await page.getByRole("tab", { name: "fortnight" }).click();
  await expect(dayRow(page, day).getByTitle("Added by Bec")).toBeVisible();
  await expect(dayRow(page, day).getByRole("button", { name: /added by Bec/ })).toBeVisible();
  await dayRow(page, day).getByRole("button").first().click();
  await expect(page.getByTestId("day-detail")).toContainText("Added by Bec");

  const told = page.waitForResponse((r) => r.url().endsWith("/api/push/notify") && r.request().postDataJSON()?.event === "cook");
  await page.getByRole("button", { name: "Bec", exact: true }).click();
  expect(await (await told).json()).toEqual({ sent: 1 });
  await expect(page.getByRole("button", { name: "Bec", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(dayRow(page, day)).toContainText("Bec cooking");

  // Putting yourself down sends nothing; your own dinners carry no initial.
  await dayRow(page, day).getByRole("button").first().click();
  await page.getByRole("button", { name: "Carl (you)" }).click();
  await page.keyboard.press("Escape");
  await expect(dayRow(page, day)).toContainText("You're cooking");
  await synced(page);
  await expect.poll(async () => (await planRow(day))?.cook_id).toBe(carl.id);
});

test("the 3pm reminder goes once a day to whoever switched it on", async ({ request }) => {
  const hour = Number(new Intl.DateTimeFormat("en-AU", { timeZone: "Australia/Sydney", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
  // Dinner tonight, by the server's Sydney date.
  const meal = { id: crypto.randomUUID() };
  await admin.from("meals").insert({ id: meal.id, household_id: house.id, name: "Reminder roast" }).throwOnError();
  await admin
    .from("meal_plan_days")
    .upsert({ id: planId(today), household_id: house.id, day: today, kind: "meal", meal_id: meal.id, ingredients_added_at: null, added_item_ids: [] })
    .throwOnError();
  await admin.from("profiles").update({ meal_reminder: true }).eq("id", carl.id).throwOnError();
  // Bec hasn't switched the reminder on, but she's cooking tonight.
  await admin.from("meal_plan_days").update({ cook_id: bec.id }).eq("id", planId(today)).throwOnError();
  await admin.from("push_subscriptions").delete().eq("profile_id", bec.id);
  await phoneFor(bec);
  await phoneFor(carl);

  const first = await (await request.get("/api/meals/reminder")).json();
  if (hour < 15 || hour > 17) {
    // Outside the afternoon nothing goes, whoever calls.
    expect(first).toEqual({ sent: 0, skipped: "not the afternoon" });
    return;
  }
  expect(first.sent).toBeGreaterThanOrEqual(2);
  const sentRows = (await admin.from("meal_reminders_sent").select("day").eq("profile_id", carl.id)).data;
  expect(sentRows).toEqual([{ day: today }]);
  expect((await admin.from("meal_reminders_sent").select("day").eq("profile_id", bec.id)).data).toEqual([{ day: today }]);
  // Calling again the same day sends nothing more to Carl.
  await request.get("/api/meals/reminder");
  expect((await admin.from("meal_reminders_sent").select("day").eq("profile_id", carl.id)).data).toHaveLength(1);
});

test("the dinner reminder switch turns on and stays on", async ({ page }) => {
  await admin.from("profiles").update({ meal_reminder: false }).eq("id", carl.id).throwOnError();
  await signInThroughUi(page, carl);
  await expect(page.getByLabel("Add an item")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Settings" }).click();
  const reminder = page.getByRole("switch", { name: /Dinner reminder at 3pm/ });
  await expect(reminder).not.toBeChecked();
  // A proper tap-sized box, not squeezed by the words beside it.
  expect((await reminder.boundingBox())!.width).toBeGreaterThanOrEqual(20);
  await reminder.click();
  await expect(reminder).toBeChecked();
  await synced(page);
  await expect.poll(async () => (await admin.from("profiles").select("meal_reminder").eq("id", carl.id).single()).data?.meal_reminder).toBe(true);
  await page.reload();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("switch", { name: /Dinner reminder at 3pm/ })).toBeChecked({ timeout: 20_000 });
});

test("ingredient suggestions sit under the box, Tomato joins Tomatoes, and a long panel can always be closed", async ({ page }) => {
  const tomatoes = crypto.randomUUID();
  await admin.from("products").insert({ id: tomatoes, household_id: house.id, name: "Tomatoes" }).throwOnError();
  await signInThroughUi(page, carl);
  await openMeals(page);
  await page.getByRole("button", { name: "Our meals" }).click();
  await page.getByRole("button", { name: "+ New meal" }).click();
  await page.getByLabel("Name of the meal").fill("Burgers and chips");
  await page.getByRole("button", { name: "Add meal" }).click();

  const box = page.getByLabel("Add an ingredient");
  await box.fill("toma");
  const suggestion = page.getByRole("button", { name: "+ Tomatoes" });
  await expect(suggestion).toBeVisible();
  const boxRect = (await box.boundingBox())!;
  expect((await suggestion.boundingBox())!.y).toBeGreaterThanOrEqual(boxRect.y + boxRect.height);

  // Typing the singular still uses the household's "Tomatoes".
  await box.fill("Tomato");
  await box.press("Enter");
  await expect(page.getByTestId("ingredient-row").filter({ hasText: "Tomatoes" })).toBeVisible();
  for (const thing of ["Buns", "Mince", "Cheese slices", "Lettuce", "Beetroot", "Chips", "Pickles", "Mustard", "Onion"]) {
    await box.fill(thing);
    await box.press("Enter");
  }
  await expect(page.getByTestId("ingredient-row")).toHaveCount(10);

  // Scrolled to the bottom of a long panel, the close button is still there.
  await page.getByRole("button", { name: "Delete meal" }).scrollIntoViewIfNeeded();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Close" })).toBeInViewport();
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();

  await synced(page);
  const { data } = await admin.from("meal_ingredients").select("product_id").eq("household_id", house.id).eq("name", "Tomatoes");
  expect(data?.map((r) => r.product_id)).toContain(tomatoes);
});

test("amounts on ingredients add up on the list, and top up what's already there", async ({ page }) => {
  const bol = crypto.randomUUID();
  await admin.from("meals").insert({ id: bol, household_id: house.id, name: "Bolognese" }).throwOnError();
  const days = [sydneyDay(3), sydneyDay(5), sydneyDay(7), sydneyDay(9)];
  await admin
    .from("meal_plan_days")
    .upsert(days.map((day) => ({ id: planId(day), household_id: house.id, day, kind: "meal", meal_id: bol, added_item_ids: [], ingredients_added_at: null })))
    .throwOnError();

  await signInThroughUi(page, carl);
  await openMeals(page);
  await page.getByRole("button", { name: "Our meals" }).click();
  await page.getByTestId("meal-row").filter({ hasText: "Bolognese" }).getByRole("button").first().click();
  await page.getByLabel("Add an ingredient").fill("Beef mince");
  await page.getByLabel("Add an ingredient").press("Enter");
  const amount = page.getByLabel("Amount of Beef mince");
  await amount.fill("500 g");
  await amount.press("Enter");
  await page.getByRole("button", { name: "Done" }).click();
  await page.keyboard.press("Escape");

  // Some mince is already on the list (1kg); four Bolognese nights need 2kg more.
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Lists" }).click();
  await page.getByLabel("Add an item").fill("1kg beef mince");
  await page.getByLabel("Add an item").press("Enter");
  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Meals" }).click();

  await page.getByRole("button", { name: "Add ingredients to Groceries" }).click();
  await page.getByRole("button", { name: "Next 14 days" }).click();
  await page.getByRole("button", { name: /Next: check/ }).click();
  const row = page.getByRole("checkbox", { name: /Beef mince/ });
  await expect(row).toBeChecked();
  await expect(page.getByText(/on the list: 1kg, will be 3kg/)).toBeVisible();
  await page.getByRole("button", { name: /^Add \d+ items? to Groceries$/ }).click();

  await page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "Lists" }).click();
  const mince = page.locator('[data-testid="list-item"][data-name="Beef mince"]');
  await expect(mince).toHaveCount(1);
  await expect(mince).toContainText("3kg");
  await synced(page);
  await expect
    .poll(async () => (await admin.from("list_items").select("quantity, unit").eq("household_id", house.id).eq("name", "Beef mince").is("deleted_at", null)).data)
    .toEqual([{ quantity: 3, unit: "kg" }]);
});

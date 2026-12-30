import { describe, expect, it } from "vitest";
import {
  addDays,
  buildReview,
  findSimilarMeal,
  lastPlanned,
  leftBehind,
  planTitle,
  rangeLabel,
  relativeDay,
  shortDay,
  sourceNote,
  weekStart,
} from "@/lib/mealPlan";
import { reminderBody, sydneyNow } from "@/lib/mealReminderText";
import type { ListItemRow, MealIngredientRow, MealPlanDayRow, MealRow } from "@/lib/types";

const t = "2026-12-01T00:00:00.000Z";
const meal = (id: string, name: string): MealRow => ({
  id, household_id: "h", name, recipe_url: null, is_favourite: false, deleted_at: null, created_at: t, updated_at: t,
});
const ing = (meal_id: string, name: string, extra: Partial<MealIngredientRow> = {}): MealIngredientRow => ({
  id: `${meal_id}-${name}`, household_id: "h", meal_id, product_id: `p-${name}`, name, quantity: null, unit: null,
  is_pantry: false, sort_order: 0, deleted_at: null, created_at: t, updated_at: t, ...extra,
});
const plan = (day: string, extra: Partial<MealPlanDayRow> = {}): MealPlanDayRow => ({
  id: `h:${day}`, household_id: "h", day, kind: "meal", meal_id: null, note: null, added_item_ids: [],
  ingredients_added_at: null, created_at: t, updated_at: t, ...extra,
});
const item = (id: string, name: string, extra: Partial<ListItemRow> = {}): ListItemRow => ({
  id, household_id: "h", list_id: "groceries", product_id: `p-${name}`, aisle_id: null, name, quantity: null, unit: null,
  note: null, link: null, added_by: null, checked: false, checked_by: null, checked_at: null, check_changed_at: null,
  deleted_at: null, created_at: t, updated_at: t, ...extra,
});

describe("days", () => {
  it("starts weeks on Monday", () => {
    expect(weekStart("2026-12-29")).toBe("2026-12-28"); // a Tuesday
    expect(weekStart("2026-12-28")).toBe("2026-12-28"); // Monday itself
    expect(weekStart("2027-01-03")).toBe("2026-12-28"); // Sunday belongs to the week before
  });

  it("steps across months and years", () => {
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("labels days the way the screens show them", () => {
    expect(shortDay("2026-12-31")).toBe("Thu 31");
    expect(rangeLabel("2026-12-28", "2027-01-03")).toBe("28 Dec – 3 Jan");
    expect(relativeDay("2026-12-29", "2026-12-29")).toBe("Today");
    expect(relativeDay("2026-12-30", "2026-12-29")).toBe("Tomorrow");
    expect(relativeDay("2027-01-01", "2026-12-29")).toBe("Fri 1");
  });
});

describe("plan titles", () => {
  const meals = new Map([["m1", meal("m1", "Chicken tacos")]]);
  it("shows the meal, the kind of night, or nothing", () => {
    expect(planTitle(plan("2026-12-29", { meal_id: "m1" }), meals)).toBe("Chicken tacos");
    expect(planTitle(plan("2026-12-29", { kind: "eating_out" }), meals)).toBe("Eating out");
    expect(planTitle(plan("2026-12-29", { kind: null }), meals)).toBeNull();
    expect(planTitle(undefined, meals)).toBeNull();
  });

  it("finds when each meal was last planned", () => {
    const last = lastPlanned([
      plan("2026-11-02", { meal_id: "m1" }),
      plan("2026-12-01", { meal_id: "m1" }),
      plan("2026-12-05", { kind: "leftovers" }),
    ]);
    expect(last.get("m1")).toBe("2026-12-01");
    expect(last.size).toBe(1);
  });
});

describe("the meal library", () => {
  const library = [meal("a", "Chicken tacos"), meal("b", "Spag bol"), meal("c", "Fish tacos")];
  it("catches the same meal typed another way", () => {
    expect(findSimilarMeal("chicken tacos", library)?.id).toBe("a");
    expect(findSimilarMeal("  Chicken   Tacos ", library)?.id).toBe("a");
    expect(findSimilarMeal("chiken taco", library)?.id).toBe("a");
    expect(findSimilarMeal("Spag bols", library)?.id).toBe("b");
  });

  it("leaves different meals alone", () => {
    expect(findSimilarMeal("Beef tacos", library)).toBeUndefined();
    expect(findSimilarMeal("Spaghetti carbonara", library)).toBeUndefined();
  });

  it("ignores deleted meals and the meal being renamed", () => {
    expect(findSimilarMeal("Spag bol", [{ ...library[1], deleted_at: t }])).toBeUndefined();
    expect(findSimilarMeal("Spag bol", library, "b")).toBeUndefined();
  });
});

describe("the ingredients check list", () => {
  const meals = new Map([
    ["tacos", meal("tacos", "Chicken tacos")],
    ["pizza", meal("pizza", "Homemade pizza")],
  ]);
  const ingredients = [
    ing("tacos", "Tomatoes"),
    ing("tacos", "Lettuce"),
    ing("tacos", "Taco spice", { is_pantry: true }),
    ing("pizza", "Tomatoes"),
    ing("pizza", "Olive oil", { is_pantry: true }),
    ing("pizza", "Gone", { deleted_at: t }),
  ];
  const days = [
    plan("2026-12-31", { meal_id: "tacos" }),
    plan("2027-01-01", { meal_id: "pizza" }),
    plan("2027-01-02", { kind: "eating_out" }),
  ];

  it("lists each ingredient once, naming every meal it's for", () => {
    const rows = buildReview(days, meals, ingredients, []);
    const tomatoes = rows.find((r) => r.name === "Tomatoes")!;
    expect(rows.map((r) => r.name)).toEqual(["Tomatoes", "Lettuce", "Taco spice", "Olive oil"]);
    expect(tomatoes.sources).toEqual([
      { day: "2026-12-31", mealName: "Chicken tacos" },
      { day: "2027-01-01", mealName: "Homemade pizza" },
    ]);
    expect(sourceNote(tomatoes.sources)).toBe("For Chicken tacos, Thu 31 · Homemade pizza, Fri 1");
  });

  it("marks what's already on the list and what's usually in the pantry", () => {
    const rows = buildReview(days, meals, ingredients, [item("i1", "Lettuce"), item("i2", "Tomatoes", { checked: true })]);
    const state = Object.fromEntries(rows.map((r) => [r.name, r.state]));
    expect(state).toEqual({ Tomatoes: "add", Lettuce: "on", "Taco spice": "pantry", "Olive oil": "pantry" });
  });

  it("matches an item on the list by name when it isn't linked to the same product", () => {
    const rows = buildReview(days, meals, ingredients, [item("i1", " lettuce ", { product_id: null })]);
    expect(rows.find((r) => r.name === "Lettuce")!.state).toBe("on");
  });

  it("treats Tomato and Tomatoes as one thing, even from two catalogue entries", () => {
    const split = [ing("tacos", "Tomatoes"), { ...ing("pizza", "Tomato"), product_id: "p-other-tomato" }];
    const rows = buildReview(days, meals, split, [item("i1", "Tomatos", { product_id: "p-third" })]);
    expect(rows).toHaveLength(1);
    expect(rows[0].sources.map((s) => s.mealName)).toEqual(["Chicken tacos", "Homemade pizza"]);
    expect(rows[0].state).toBe("on");
  });

  it("adds up amounts only when every meal gave one in the same unit", () => {
    const withAmounts = [
      ing("tacos", "Mince", { quantity: 500, unit: "g" }),
      ing("pizza", "Mince", { quantity: 250, unit: "g" }),
      ing("tacos", "Onions", { quantity: 2 }),
      ing("pizza", "Onions"),
    ];
    const rows = buildReview(days, meals, withAmounts, []);
    expect(rows.find((r) => r.name === "Mince")).toMatchObject({ quantity: 750, unit: "g" });
    expect(rows.find((r) => r.name === "Onions")).toMatchObject({ quantity: null, unit: null });
  });
});

describe("amounts across a fortnight", () => {
  const meals = new Map([["bol", meal("bol", "Spag bol")], ["tacos", meal("tacos", "Chicken tacos")]]);
  const fortnight = ["2027-01-01", "2027-01-04", "2027-01-07", "2027-01-10"].map((d, i) =>
    plan(d, { meal_id: i % 2 ? "tacos" : "bol" }),
  );
  const mince = [ing("bol", "Beef mince", { quantity: 500, unit: "g" }), ing("tacos", "Beef mince", { quantity: 0.5, unit: "kg" })];

  it("adds four meals of 500g mince up to 2kg, mixing grams and kilos", () => {
    const [row] = buildReview(fortnight, meals, mince, []);
    expect(row).toMatchObject({ name: "Beef mince", quantity: 2, unit: "kg", state: "add" });
  });

  it("tops up mince already on the list instead of adding it twice", () => {
    const [row] = buildReview(fortnight, meals, mince, [item("m", "Beef mince", { quantity: 1, unit: "kg" })]);
    expect(row.state).toBe("topup");
    expect(row.topUp).toEqual({ itemId: "m", was: { quantity: 1, unit: "kg" }, becomes: { quantity: 3, unit: "kg" } });
  });

  it("gives an item with no amount the meals' total, and leaves odd units alone", () => {
    expect(buildReview(fortnight, meals, mince, [item("m", "Beef mince")])[0].topUp?.becomes).toEqual({ quantity: 2, unit: "kg" });
    expect(buildReview(fortnight, meals, mince, [item("m", "Beef mince", { quantity: 2, unit: "pack" })])[0].state).toBe("on");
  });
});

describe("taking a changed meal's ingredients off the list", () => {
  const items = new Map(
    [item("a", "Tomatoes"), item("b", "Lettuce"), item("c", "Cheese", { checked: true }), item("d", "Gone", { deleted_at: t })].map(
      (i) => [i.id, i],
    ),
  );
  it("offers only what's unbought and not needed by another meal still to come", () => {
    const tacos = plan("2026-12-31", { meal_id: "tacos", added_item_ids: ["a", "b", "c", "d"] });
    const pizza = plan("2027-01-01", { meal_id: "pizza", added_item_ids: ["a"] });
    const pastMeal = plan("2026-12-01", { meal_id: "old", added_item_ids: ["b"] });
    const offered = leftBehind(tacos, [tacos, pizza, pastMeal], items, "2026-12-29");
    expect(offered.map((i) => i.name)).toEqual(["Lettuce"]);
  });
});

describe("the 3pm reminder", () => {
  it("works out the day and hour in Sydney, daylight saving included", () => {
    expect(sydneyNow(new Date("2026-12-29T04:00:00Z"))).toEqual({ day: "2026-12-29", hour: 15 }); // AEDT
    expect(sydneyNow(new Date("2026-07-01T05:00:00Z"))).toEqual({ day: "2026-07-01", hour: 15 }); // AEST
    expect(sydneyNow(new Date("2026-12-29T14:30:00Z"))).toEqual({ day: "2026-12-30", hour: 1 });
  });

  it("says how much is still to buy", () => {
    expect(reminderBody(2, true, true)).toBe("2 ingredients are still on the list");
    expect(reminderBody(1, true, true)).toBe("1 ingredient is still on the list");
    expect(reminderBody(0, false, true)).toBe("Its ingredients haven't been added to the list");
    expect(reminderBody(0, true, true)).toBe("Everything for it is bought");
    expect(reminderBody(0, false, false)).toBe("Everything for it is bought");
  });
});

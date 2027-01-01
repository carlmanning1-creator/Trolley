// Changes people make in the meal planner. Like the list, each one writes to the device first
// (works with no signal) and queues the change for the server.

import { db } from "@/lib/db";
import { sameThingKey } from "@/lib/duplicates";
import { planId, sourceNote, today, type ReviewRow } from "@/lib/mealPlan";
import {
  addItem,
  createProduct,
  deleteItem,
  findProductByName,
  newId,
  nowIso,
  type Actor,
  type AddResult,
} from "@/lib/mutations";
import { parseItem } from "@/lib/parse";
import { noticeCook } from "@/lib/shopping";
import { patchLocal, saveLocal } from "@/lib/sync";
import type { ListItemRow, MealIngredientRow, MealPlanDayRow, MealRow, PlanKind } from "@/lib/types";

// ---------------------------------------------------------------------------
// Meals
// ---------------------------------------------------------------------------

export async function createMeal(actor: Actor, name: string): Promise<MealRow> {
  const t = nowIso();
  const meal: MealRow = {
    id: newId(),
    household_id: actor.householdId,
    name: tidy(name),
    recipe_url: null,
    recipe_image_path: null,
    is_favourite: false,
    deleted_at: null,
    created_at: t,
    updated_at: t,
  };
  await saveLocal("meals", meal);
  return meal;
}

export async function updateMeal(meal: MealRow, patch: Partial<Pick<MealRow, "name" | "recipe_url" | "recipe_image_path" | "is_favourite">>) {
  const clean = { ...patch };
  if (clean.name !== undefined) clean.name = tidy(clean.name);
  await patchLocal<MealRow>("meals", meal.id, { ...clean, updated_at: nowIso() });
}

// Deleting a meal also clears it from the days still to come; past days keep showing it.
export async function deleteMeal(actor: Actor, meal: MealRow): Promise<void> {
  const t = nowIso();
  await patchLocal<MealRow>("meals", meal.id, { deleted_at: t, updated_at: t });
  const from = today();
  const planned = await db()
    .meal_plan_days.filter((d) => d.meal_id === meal.id && d.day >= from)
    .toArray();
  for (const d of planned) await setPlan(actor, d.day, null);
}

function tidy(name: string): string {
  const n = name.replace(/\s+/g, " ").trim();
  return n ? n.charAt(0).toUpperCase() + n.slice(1) : n;
}

// ---------------------------------------------------------------------------
// Ingredients
// ---------------------------------------------------------------------------

// "2 avocados" becomes an ingredient linked to the household's own product for avocados
// (made if there isn't one), so its picture and aisle carry over. Adding the same thing twice
// to one meal keeps the one that's there.
export async function addIngredient(actor: Actor, meal: MealRow, text: string): Promise<MealIngredientRow | null> {
  const parsed = parseItem(text);
  if (!parsed.name) return null;
  // "Tomato" uses the household's "Tomatoes" if there is one, so meals don't split one thing in two.
  const product =
    (await findProductByName(parsed.name)) ??
    (await findSameProduct(parsed.name)) ??
    (await createProduct(actor, { name: parsed.name }));
  const current = await db().meal_ingredients.where("meal_id").equals(meal.id).filter((i) => !i.deleted_at).toArray();
  const same = current.find((i) => i.product_id === product.id);
  if (same) return same;
  const t = nowIso();
  const ingredient: MealIngredientRow = {
    id: newId(),
    household_id: actor.householdId,
    meal_id: meal.id,
    product_id: product.id,
    name: product.name,
    quantity: parsed.quantity,
    unit: parsed.unit,
    is_pantry: false,
    sort_order: current.reduce((max, i) => Math.max(max, i.sort_order), -1) + 1,
    deleted_at: null,
    created_at: t,
    updated_at: t,
  };
  await saveLocal("meal_ingredients", ingredient);
  return ingredient;
}

async function findSameProduct(name: string) {
  const key = sameThingKey(name);
  if (!key) return undefined;
  const matches = await db().products.filter((p) => !p.deleted_at && sameThingKey(p.name) === key).toArray();
  return matches.sort((a, b) => Number(Boolean(b.image_path)) - Number(Boolean(a.image_path)) || a.created_at.localeCompare(b.created_at))[0];
}

// The optional amount a meal needs ("500g"); null clears it.
export async function setIngredientAmount(ingredient: MealIngredientRow, quantity: number | null, unit: string | null) {
  await patchLocal<MealIngredientRow>("meal_ingredients", ingredient.id, { quantity, unit, updated_at: nowIso() });
}

export async function setPantry(ingredient: MealIngredientRow, isPantry: boolean) {
  await patchLocal<MealIngredientRow>("meal_ingredients", ingredient.id, { is_pantry: isPantry, updated_at: nowIso() });
}

export async function removeIngredient(ingredient: MealIngredientRow) {
  const t = nowIso();
  await patchLocal<MealIngredientRow>("meal_ingredients", ingredient.id, { deleted_at: t, updated_at: t });
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

function emptyDay(actor: Actor, day: string, t: string): MealPlanDayRow {
  return {
    id: planId(actor.householdId, day),
    household_id: actor.householdId,
    day,
    kind: null,
    meal_id: null,
    note: null,
    added_item_ids: [],
    ingredients_added_at: null,
    cook_id: null,
    added_by: null,
    created_at: t,
    updated_at: t,
  };
}

async function writeDay(
  actor: Actor,
  day: string,
  change: (current: MealPlanDayRow) => Partial<MealPlanDayRow>,
): Promise<{ before: MealPlanDayRow; after: MealPlanDayRow }> {
  const t = nowIso();
  const id = planId(actor.householdId, day);
  const existing = await db().meal_plan_days.get(id);
  const before = existing ?? emptyDay(actor, day, t);
  if (!existing) {
    const after = { ...before, ...change(before), updated_at: t };
    await saveLocal("meal_plan_days", after);
    return { before, after };
  }
  const after = await patchLocal<MealPlanDayRow>("meal_plan_days", id, (cur) => ({ ...change(cur), updated_at: t }));
  return { before, after: after ?? before };
}

export type PlanChoice = { kind: "meal"; mealId: string } | { kind: Exclude<PlanKind, "meal"> } | null;

// Sets dinner for a day (null clears it). The note stays. When the meal changes, what was added
// to the list for the old one is forgotten here and returned, so the caller can offer to take
// it off the list.
export async function setPlan(actor: Actor, day: string, choice: PlanChoice): Promise<MealPlanDayRow> {
  const { before } = await writeDay(actor, day, (cur) => {
    const sameMeal = choice?.kind === "meal" && cur.kind === "meal" && cur.meal_id === choice.mealId;
    if (sameMeal) return {};
    return {
      kind: choice?.kind ?? null,
      meal_id: choice?.kind === "meal" ? choice.mealId : null,
      added_item_ids: [],
      ingredients_added_at: null,
      added_by: choice ? actor.userId : null,
      // Nothing planned means nobody cooking; a different dinner keeps the cook.
      cook_id: choice ? (cur.cook_id ?? null) : null,
    };
  });
  return before;
}

// Who's cooking (null: nobody yet). Someone else being picked gets a notification.
export async function setCook(actor: Actor, day: string, cookId: string | null) {
  const { before } = await writeDay(actor, day, () => ({ cook_id: cookId }));
  if (cookId && cookId !== actor.userId && before.cook_id !== cookId) {
    await noticeCook(planId(actor.householdId, day));
  }
}

export async function setDayNote(actor: Actor, day: string, note: string) {
  const clean = note.replace(/\s+/g, " ").trim().slice(0, 200);
  await writeDay(actor, day, () => ({ note: clean || null }));
}

// Moves dinner to another day; whatever was planned there comes back the other way.
// Notes belong to the day, so they stay put.
export async function moveDinner(actor: Actor, from: string, to: string) {
  if (from === to) return;
  const a = await db().meal_plan_days.get(planId(actor.householdId, from));
  const b = await db().meal_plan_days.get(planId(actor.householdId, to));
  const dinner = (d: MealPlanDayRow | undefined) => ({
    kind: d?.kind ?? null,
    meal_id: d?.meal_id ?? null,
    added_item_ids: d?.added_item_ids ?? [],
    ingredients_added_at: d?.ingredients_added_at ?? null,
    cook_id: d?.cook_id ?? null,
    added_by: d?.added_by ?? null,
  });
  await writeDay(actor, to, () => dinner(a));
  await writeDay(actor, from, () => dinner(b));
}

// ---------------------------------------------------------------------------
// Ingredients onto the shopping list
// ---------------------------------------------------------------------------

// Adds the ticked rows of the check list to a list. Each new item notes which meals it's for.
// Every chosen day is then marked as done (even if all its ingredients were already there),
// remembering which items were added for it.
export async function addIngredientsToList(
  actor: Actor,
  listId: string,
  rows: ReviewRow[],
  days: string[],
): Promise<AddResult[]> {
  const results: AddResult[] = [];
  const addedFor = new Map<string, string[]>(days.map((d) => [d, []]));
  const products = db().products;
  for (const row of rows) {
    if (row.state === "topup" && row.topUp) {
      // Already on the list: its amount goes up instead of a second item appearing.
      const { itemId, becomes } = row.topUp;
      const item = await patchLocal<ListItemRow>("list_items", itemId, (cur) =>
        cur.checked || cur.deleted_at ? null : { quantity: becomes.quantity, unit: becomes.unit, updated_at: nowIso() },
      );
      if (item && !item.checked && !item.deleted_at) continue;
    }
    const product = (row.productId && (await products.get(row.productId))) || undefined;
    const r = await addItem(actor, listId, product ? { product, quantity: row.quantity, unit: row.unit } : { text: row.name });
    if (!r) continue;
    results.push(r);
    if (r.status === "already") continue;
    await patchLocal<ListItemRow>("list_items", r.item.id, { note: sourceNote(row.sources), updated_at: nowIso() });
    for (const s of row.sources) addedFor.get(s.day)?.push(r.item.id);
  }
  const t = nowIso();
  for (const day of days) {
    const ids = addedFor.get(day) ?? [];
    await writeDay(actor, day, (cur) => ({
      added_item_ids: [...new Set([...(cur.added_item_ids ?? []), ...ids])],
      ingredients_added_at: t,
    }));
  }
  return results;
}

// Takes items off the list (with History entries, like a delete by hand). Returns their ids for Undo.
export async function takeOffList(actor: Actor, items: ListItemRow[]): Promise<string[]> {
  for (const i of items) await deleteItem(actor, i);
  return items.map((i) => i.id);
}

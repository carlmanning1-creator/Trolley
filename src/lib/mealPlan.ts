// The meal planner's rules, kept free of the database so they can be tested on their own:
// days and weeks, the "add ingredients" check list, which list items a changed meal leaves
// behind, and spotting a meal that's already in the library under another spelling.

import { looksLikeSameThing, sameThingKey } from "@/lib/duplicates";
import { addAmounts } from "@/lib/parse";
import type { ListItemRow, MealIngredientRow, MealPlanDayRow, MealRow, PlanKind } from "@/lib/types";

// ---------------------------------------------------------------------------
// Days. A day is "YYYY-MM-DD" in the phone's own time zone.
// ---------------------------------------------------------------------------

const pad = (n: number) => String(n).padStart(2, "0");

export function toDay(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fromDay(day: string): Date {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function today(): string {
  return toDay(new Date());
}

export function addDays(day: string, n: number): string {
  const d = fromDay(day);
  d.setDate(d.getDate() + n);
  return toDay(d);
}

export function daysFrom(start: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(start, i));
}

// Weeks start on Monday.
export function weekStart(day: string): string {
  const dow = (fromDay(day).getDay() + 6) % 7; // Monday 0 … Sunday 6
  return addDays(day, -dow);
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEKDAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export function weekday(day: string): string {
  return WEEKDAYS[fromDay(day).getDay()];
}

// "Thu 31"
export function shortDay(day: string): string {
  const d = fromDay(day);
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()}`;
}

// "31 Dec"
export function dayMonth(day: string): string {
  const d = fromDay(day);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

// "Thursday 31 December"
export function longDay(day: string): string {
  const d = fromDay(day);
  return `${WEEKDAYS_LONG[d.getDay()]} ${d.getDate()} ${MONTHS_LONG[d.getMonth()]}`;
}

// "28 Dec – 3 Jan"
export function rangeLabel(first: string, last: string): string {
  return `${dayMonth(first)} – ${dayMonth(last)}`;
}

// "Today", "Tomorrow", else "Thu 31".
export function relativeDay(day: string, now = today()): string {
  if (day === now) return "Today";
  if (day === addDays(now, 1)) return "Tomorrow";
  return shortDay(day);
}

// ---------------------------------------------------------------------------
// Plan rows
// ---------------------------------------------------------------------------

export function planId(householdId: string, day: string): string {
  return `${householdId}:${day}`;
}

export const KIND_LABELS: Record<Exclude<PlanKind, "meal">, string> = {
  leftovers: "Leftovers",
  eating_out: "Eating out",
  takeaway: "Takeaway",
};

export function isPlanned(row: MealPlanDayRow | undefined): boolean {
  return Boolean(row?.kind);
}

// What a day shows: the meal's name, "Leftovers" and so on, or null when nothing's planned.
export function planTitle(row: MealPlanDayRow | undefined, meals: Map<string, MealRow>): string | null {
  if (!row?.kind) return null;
  if (row.kind === "meal") return (row.meal_id && meals.get(row.meal_id)?.name) || "A meal";
  return KIND_LABELS[row.kind];
}

// The meal a day needs ingredients for, if any.
export function plannedMeal(row: MealPlanDayRow | undefined, meals: Map<string, MealRow>): MealRow | undefined {
  if (row?.kind !== "meal" || !row.meal_id) return undefined;
  return meals.get(row.meal_id);
}

// The most recent day each meal was planned on, for "Not had in a while".
export function lastPlanned(plans: MealPlanDayRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const p of plans) {
    if (p.kind !== "meal" || !p.meal_id) continue;
    const seen = out.get(p.meal_id);
    if (!seen || p.day > seen) out.set(p.meal_id, p.day);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The meal library: catching the same meal under another spelling
// ---------------------------------------------------------------------------

// "chiken taco" finds "Chicken tacos": same rules as the shopping list's double-up check
// (capitals, spaces, plurals, small typos).
export function findSimilarMeal(name: string, meals: MealRow[], exceptId?: string): MealRow | undefined {
  const key = name.trim();
  if (!key) return undefined;
  const live = meals.filter((m) => !m.deleted_at && m.id !== exceptId);
  return (
    live.find((m) => m.name.trim().toLowerCase() === key.toLowerCase()) ??
    live.find((m) => looksLikeSameThing(m.name, key))
  );
}

// ---------------------------------------------------------------------------
// The "add ingredients" check list
// ---------------------------------------------------------------------------

export type ReviewSource = { day: string; mealName: string };

export type ReviewRow = {
  key: string;
  name: string;
  productId: string | null;
  quantity: number | null;
  unit: string | null;
  sources: ReviewSource[];
  // add: ticked to go on the list; on: already on the list; pantry: usually in the cupboard
  // (unticked); topup: on the list already, and its amount goes up by this much (ticked)
  state: "add" | "on" | "pantry" | "topup";
  topUp?: { itemId: string; was: { quantity: number | null; unit: string | null }; becomes: { quantity: number; unit: string | null } };
};

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

// Gathers the ingredients of the chosen days' meals into one list: the same ingredient for two
// meals shows once, naming both. Something already on the list (not yet ticked) is marked as
// such, and an ingredient that every meal marks as pantry starts unticked.
export function buildReview(
  days: MealPlanDayRow[],
  meals: Map<string, MealRow>,
  ingredients: MealIngredientRow[],
  openItems: ListItemRow[],
): ReviewRow[] {
  const rows = new Map<string, ReviewRow & { pantryCount: number; parts: MealIngredientRow[] }>();
  const sorted = [...days].sort((a, b) => a.day.localeCompare(b.day));
  for (const day of sorted) {
    const meal = plannedMeal(day, meals);
    if (!meal) continue;
    const mine = ingredients
      .filter((i) => i.meal_id === meal.id && !i.deleted_at)
      .sort((a, b) => a.sort_order - b.sort_order);
    for (const ing of mine) {
      // One row per thing, even when two meals point at two catalogue entries for it
      // ("Tomato" and "Tomatoes").
      const key = sameThingKey(ing.name) || ing.product_id || `name:${norm(ing.name)}`;
      let row = rows.get(key);
      if (!row) {
        row = {
          key,
          name: ing.name,
          productId: ing.product_id,
          quantity: null,
          unit: null,
          sources: [],
          state: "add",
          pantryCount: 0,
          parts: [],
        };
        rows.set(key, row);
      }
      row.parts.push(ing);
      if (ing.is_pantry) row.pantryCount++;
      if (!row.sources.some((s) => s.day === day.day && s.mealName === meal.name)) {
        row.sources.push({ day: day.day, mealName: meal.name });
      }
    }
  }

  const onList = (r: ReviewRow & { parts: MealIngredientRow[] }) =>
    openItems.find(
      (i) =>
        !i.checked &&
        !i.deleted_at &&
        (r.parts.some((p) => p.product_id && i.product_id === p.product_id) || sameThingKey(i.name) === sameThingKey(r.name)),
    );

  return [...rows.values()].map((row): ReviewRow => {
    const { pantryCount, parts, ...r } = row;
    // Amounts add up when every meal gave one in units that go together (500g × 4 = 2kg);
    // otherwise none is set.
    const total = addAmounts(parts);
    const base = { ...r, quantity: total?.quantity ?? null, unit: total?.unit ?? null };
    const existing = onList(row);
    if (existing) {
      // Already on the list: with an amount, it's topped up (500g there + 1kg for meals = 1.5kg).
      // An item with no amount just takes the meals' total.
      const becomes = total && (existing.quantity === null && !existing.unit ? total : addAmounts([existing, total]));
      if (becomes) {
        return { ...base, state: "topup", topUp: { itemId: existing.id, was: { quantity: existing.quantity, unit: existing.unit }, becomes } };
      }
      return { ...base, state: "on" };
    }
    return { ...base, state: pantryCount === parts.length ? "pantry" : "add" };
  });
}

// "For Chicken tacos, Thu 31" or "For Pizza, Fri 1 · Stir fry, Mon 4", kept on the list item.
export function sourceNote(sources: ReviewSource[]): string {
  return `For ${sources.map((s) => `${s.mealName}, ${shortDay(s.day)}`).join(" · ")}`;
}

// ---------------------------------------------------------------------------
// Taking a changed meal's ingredients off the list
// ---------------------------------------------------------------------------

// The items added for this day's meal that nobody has bought yet, and that no other planned
// day (from today on) still needs.
export function leftBehind(
  day: MealPlanDayRow,
  allDays: MealPlanDayRow[],
  items: Map<string, ListItemRow>,
  now = today(),
): ListItemRow[] {
  const stillNeeded = new Set(
    allDays
      .filter((d) => d.id !== day.id && d.day >= now && d.kind === "meal")
      .flatMap((d) => d.added_item_ids ?? []),
  );
  return (day.added_item_ids ?? [])
    .filter((id) => !stillNeeded.has(id))
    .map((id) => items.get(id))
    .filter((i): i is ListItemRow => Boolean(i && !i.checked && !i.deleted_at));
}

"use client";

import { useMemo, useState } from "react";
import {
  ChooseDaysSheet,
  IngredientReviewSheet,
  MealEditorSheet,
  MealsLibrarySheet,
  PickMealSheet,
  RemoveLeftoversSheet,
  type Pick,
} from "@/components/MealSheets";
import { Sheet } from "@/components/Sheet";
import { useAllItems, useMealIngredients, useMeals, usePlanDays, useToday } from "@/lib/hooks";
import {
  addDays,
  daysFrom,
  leftBehind,
  longDay,
  plannedMeal,
  planTitle,
  rangeLabel,
  relativeDay,
  shortDay,
  weekStart,
  weekday,
} from "@/lib/mealPlan";
import { moveDinner, setCook, setDayNote, setPlan, takeOffList } from "@/lib/meals";
import { restoreItems, type Actor, type AddResult } from "@/lib/mutations";
import { notify } from "@/lib/notices";
import type { AisleRow, ListItemRow, ListRow, MealPlanDayRow, MealRow, ProductRow, ProfileRow } from "@/lib/types";

type Range = "day" | "week" | "fortnight";
const RANGE_KEY = "trolley-meal-range";

function readRange(): Range {
  try {
    const r = localStorage.getItem(RANGE_KEY);
    return r === "day" || r === "fortnight" ? r : "week";
  } catch {
    return "week";
  }
}

// The meal planner: dinner for each day, by day, week (Monday to Sunday) or fortnight.
// Days with nothing planned stand out, so gaps are easy to spot before the big shop.
export function MealsView({
  actor,
  list,
  products,
  aisles,
  onAdded,
  profiles,
  large = false,
}: {
  actor: Actor;
  list: ListRow; // where ingredients go: Groceries
  profiles: Map<string, ProfileRow>;
  products: Map<string, ProductRow>;
  aisles: AisleRow[];
  onAdded: (r: AddResult) => void;
  large?: boolean;
}) {
  const now = useToday();
  const meals = useMeals();
  const plans = usePlanDays();
  const ingredients = useMealIngredients();
  const allItems = useAllItems();
  const planList = useMemo(() => [...plans.values()], [plans]);
  const openItems = useMemo(
    () => [...allItems.values()].filter((i) => i.list_id === list.id && !i.deleted_at && !i.checked),
    [allItems, list.id],
  );

  const [range, setRangeState] = useState<Range>(readRange);
  const [anchor, setAnchor] = useState<string | null>(null); // null: follow today
  const [openDay, setOpenDay] = useState<string | null>(null);
  const [picking, setPicking] = useState<string | null>(null);
  const [review, setReview] = useState<{ days: string[]; title: string; skipLabel?: string } | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [library, setLibrary] = useState(false);
  const [editingMeal, setEditingMeal] = useState<string | null>(null);
  const [leftovers, setLeftovers] = useState<{ mealName: string; items: ListItemRow[]; then?: () => void } | null>(null);

  const setRange = (r: Range) => {
    setRangeState(r);
    try {
      localStorage.setItem(RANGE_KEY, r);
    } catch {
      // not remembered: fine
    }
  };

  const at = anchor ?? now;
  const first = range === "day" ? at : weekStart(at);
  const count = range === "day" ? 1 : range === "week" ? 7 : 14;
  const days = daysFrom(first, count);
  const step = (dir: -1 | 1) => setAnchor(addDays(at, dir * count));
  const emptyCount = days.filter((d) => d >= now && !plans.get(d)?.kind).length;
  const addedCount = days.filter((d) => d >= now && plans.get(d)?.ingredients_added_at).length;

  function addResults(results: AddResult[]) {
    results.forEach(onAdded);
    const added = results.filter((r) => r.status !== "already").length;
    notify(added ? `Added ${added} ${added === 1 ? "item" : "items"} to ${list.name}` : "Marked as done");
  }

  // Before a day's meal changes, offer to take what was added for the old one off the list.
  function thenOfferRemoval(before: MealPlanDayRow | undefined, next: () => void, keptMealId?: string) {
    const oldMeal = plannedMeal(before, meals);
    const changed = oldMeal && oldMeal.id !== keptMealId;
    const stale = before && changed ? leftBehind(before, planList, allItems, now) : [];
    if (oldMeal && stale.length) setLeftovers({ mealName: oldMeal.name, items: stale, then: next });
    else next();
  }

  async function onPick(day: string, pick: Pick) {
    setPicking(null);
    const before = plans.get(day);
    if (pick.kind === "meal") {
      await setPlan(actor, day, { kind: "meal", mealId: pick.meal.id });
      const hasIngredients = ingredients.some((i) => i.meal_id === pick.meal.id);
      thenOfferRemoval(before, () => {
        if (hasIngredients) {
          setReview({ days: [day], title: `Add ${pick.meal.name}'s ingredients now?`, skipLabel: "Not now" });
        } else {
          notify(`${pick.meal.name} is on ${relativeDay(day, now)}`, {
            label: "Add ingredients",
            run: () => setEditingMeal(pick.meal.id),
          });
        }
      }, pick.meal.id);
    } else {
      await setPlan(actor, day, { kind: pick.kind });
      thenOfferRemoval(before, () => undefined);
    }
  }

  async function clearDay(day: string) {
    const before = plans.get(day);
    await setPlan(actor, day, null);
    setOpenDay(null);
    thenOfferRemoval(before, () => undefined);
  }

  const cell = (day: string) => {
    const plan = plans.get(day);
    const title = planTitle(plan, meals);
    const cook = title && plan?.cook_id ? profiles.get(plan.cook_id) : undefined;
    // Like the list: other people's initials show, your own don't.
    const adder = title && plan?.added_by && plan.added_by !== actor.userId ? profiles.get(plan.added_by) : undefined;
    return { plan, title, empty: !title, past: day < now, isToday: day === now, cook, adder };
  };
  const cookText = (cook: ProfileRow | undefined) =>
    cook ? (cook.id === actor.userId ? "You're cooking" : `${cook.display_name} cooking`) : null;

  return (
    <div className={`flex flex-col gap-4 ${large ? "text-xl" : ""}`}>
      <div className="flex items-center justify-between gap-3">
        <h2 className={`font-bold ${large ? "text-4xl" : "text-2xl"}`}>Meals</h2>
        <button type="button" onClick={() => setLibrary(true)} className="min-h-11 rounded-full border border-border bg-surface px-4 font-semibold">
          Our meals
        </button>
      </div>

      {large && (
        // Kitchen screen: tonight and tomorrow, readable from across the room.
        <div className="grid grid-cols-2 gap-4">
          {[now, addDays(now, 1)].map((d, i) => {
            const title = planTitle(plans.get(d), meals);
            const note = plans.get(d)?.note;
            const cook = title ? cookText(cell(d).cook) : null;
            return (
              <button
                key={d}
                type="button"
                onClick={() => (title ? setOpenDay(d) : setPicking(d))}
                className={`flex flex-col items-start gap-1 rounded-3xl p-6 text-left ${
                  !title ? "border-2 border-dashed border-warn-fg bg-warn-bg text-warn-fg" : i === 0 ? "bg-brand text-brand-contrast" : "bg-surface"
                }`}
              >
                <span className="text-xl font-semibold opacity-90">{i === 0 ? "Tonight" : "Tomorrow"}</span>
                <span className="text-5xl leading-tight font-extrabold">{title ?? "Nothing planned"}</span>
                {cook && <span className="text-2xl font-semibold">{cook}</span>}
                {note && <span className="text-xl">Note: {note}</span>}
              </button>
            );
          })}
        </div>
      )}

      <div role="tablist" aria-label="How much to show" className="grid grid-cols-3 gap-1 rounded-xl bg-surface-2 p-1">
        {(["day", "week", "fortnight"] as Range[]).map((r) => (
          <button
            key={r}
            type="button"
            role="tab"
            aria-selected={range === r}
            onClick={() => setRange(r)}
            className={`min-h-11 rounded-lg capitalize ${range === r ? "bg-surface font-bold shadow-sm" : "text-muted"}`}
          >
            {r}
          </button>
        ))}
      </div>

      <div className="flex items-center justify-between">
        <button type="button" aria-label={`Previous ${range}`} onClick={() => step(-1)} className="min-h-11 min-w-11 text-2xl text-muted">
          ‹
        </button>
        <p className="text-center font-semibold">
          {range === "day" ? (at === now ? `Today · ${longDay(at)}` : longDay(at)) : rangeLabel(days[0], days[days.length - 1])}
          {anchor && anchor !== now && (
            <button type="button" onClick={() => setAnchor(null)} className="ml-2 min-h-11 px-2 text-sm font-semibold text-brand-strong underline">
              Today
            </button>
          )}
        </p>
        <button type="button" aria-label={`Next ${range}`} onClick={() => step(1)} className="min-h-11 min-w-11 text-2xl text-muted">
          ›
        </button>
      </div>

      {range === "day" ? (
        <DayDetail
          day={at}
          today={now}
          actor={actor}
          plan={plans.get(at)}
          meals={meals}
          ingredients={ingredients}
          allItems={allItems}
          openItems={openItems}
          onPick={() => setPicking(at)}
          onClear={() => void clearDay(at)}
          onEditMeal={setEditingMeal}
          onAddMissing={(meal) => setReview({ days: [at], title: `Add ${meal.name}'s ingredients` })}
          titleFor={(d) => planTitle(plans.get(d), meals)}
          profiles={profiles}
        />
      ) : (
        <ul className={range === "week" ? "flex flex-col gap-2" : "grid grid-cols-2 gap-2 lg:grid-cols-7"} data-testid="plan-days">
          {days.map((day) => {
            const c = cell(day);
            const open = () => (c.empty ? setPicking(day) : setOpenDay(day));
            const tone = c.empty && !c.past ? "border-2 border-dashed border-warn-fg bg-warn-bg text-warn-fg" : c.isToday ? "border-2 border-brand bg-surface" : "border-2 border-transparent bg-surface";
            return (
              <li key={day} data-day={day} data-empty={c.empty} className={c.past ? "opacity-70" : ""}>
                <button
                  type="button"
                  onClick={open}
                  className={`relative flex w-full items-center gap-3 rounded-2xl text-left ${tone} ${
                    range === "week" ? "min-h-16 px-3 py-2" : "min-h-16 flex-col items-start gap-0.5 px-3 py-2"
                  }`}
                >
                  {range === "week" ? (
                    <span className="flex w-11 shrink-0 flex-col items-center leading-tight">
                      <span className="text-xs font-semibold uppercase">{weekday(day)}</span>
                      <span className="text-lg font-bold">{Number(day.slice(8))}</span>
                    </span>
                  ) : (
                    <span className="text-xs font-semibold">{c.isToday ? `${shortDay(day)} · today` : shortDay(day)}</span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className={`block truncate font-semibold ${large ? "text-2xl" : "text-lg"}`}>{c.title ?? "Nothing planned"}</span>
                    {range === "week" && (c.isToday || c.cook) && (
                      <span className="block truncate text-sm text-muted">
                        {[c.isToday && !c.empty ? "Tonight" : null, cookText(c.cook)].filter(Boolean).join(" · ")}
                      </span>
                    )}
                    {range === "fortnight" && c.cook && <span className="block truncate text-xs text-muted">{cookText(c.cook)}</span>}
                    {c.plan?.note && (
                      <span className={`block truncate font-semibold text-blue-700 dark:text-blue-300 ${range === "week" ? "text-sm" : "text-xs"}`}>
                        {range === "week" ? `Note: ${c.plan.note}` : c.plan.note}
                      </span>
                    )}
                  </span>
                  {c.adder && <AddedBy person={c.adder} className={range === "week" ? "" : "absolute top-2 right-2"} />}
                  {range === "week" && c.plan?.ingredients_added_at && (
                    <span className="shrink-0 rounded-full bg-brand/15 px-2 py-0.5 text-xs font-semibold text-brand-strong">On the list</span>
                  )}
                  {range === "week" && c.empty && !c.past && (
                    <span aria-hidden className="shrink-0 rounded-xl bg-warn-fg px-3 py-2 font-bold text-warn-bg">
                      + Add
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="flex flex-col gap-1.5">
        <button type="button" onClick={() => setChoosing(true)} className="min-h-12 rounded-2xl bg-brand px-4 font-semibold text-brand-contrast">
          Add ingredients to {list.name}
        </button>
        {range !== "day" && (emptyCount > 0 || addedCount > 0) && (
          <p className="text-center text-sm text-muted">
            {emptyCount > 0 && (
              <span className="font-semibold text-warn-fg">
                {emptyCount} {emptyCount === 1 ? "day" : "days"} with nothing planned
              </span>
            )}
            {emptyCount > 0 && addedCount > 0 && " · "}
            {addedCount > 0 && `${addedCount} ${addedCount === 1 ? "day" : "days"} already on the list`}
          </p>
        )}
      </div>

      <Sheet open={openDay !== null} onClose={() => setOpenDay(null)} title={openDay ? (openDay === now ? `Today · ${longDay(openDay)}` : longDay(openDay)) : ""}>
        {openDay && (
          <DayDetail
            day={openDay}
            today={now}
            actor={actor}
            plan={plans.get(openDay)}
            meals={meals}
            ingredients={ingredients}
            allItems={allItems}
            openItems={openItems}
            onPick={() => {
              setPicking(openDay);
              setOpenDay(null);
            }}
            onClear={() => void clearDay(openDay)}
            onEditMeal={(id) => {
              setOpenDay(null);
              setEditingMeal(id);
            }}
            onAddMissing={(meal) => {
              const d = openDay;
              setOpenDay(null);
              setReview({ days: [d], title: `Add ${meal.name}'s ingredients` });
            }}
            titleFor={(d) => planTitle(plans.get(d), meals)}
            profiles={profiles}
          />
        )}
      </Sheet>

      <PickMealSheet
        day={picking}
        today={now}
        actor={actor}
        meals={meals}
        plans={planList}
        ingredients={ingredients}
        onPick={(d, p) => void onPick(d, p)}
        onClose={() => setPicking(null)}
      />

      <ChooseDaysSheet
        open={choosing}
        today={now}
        meals={meals}
        plans={plans}
        ingredients={ingredients}
        onNext={(chosen) => {
          setChoosing(false);
          setReview({ days: chosen, title: "Check the ingredients" });
        }}
        onClose={() => setChoosing(false)}
      />

      <IngredientReviewSheet
        request={review}
        actor={actor}
        listId={list.id}
        listName={list.name}
        meals={meals}
        plans={plans}
        ingredients={ingredients}
        openItems={openItems}
        products={products}
        aisles={aisles}
        onAdded={addResults}
        onClose={() => setReview(null)}
      />

      <RemoveLeftoversSheet
        request={leftovers}
        onAnswer={async (takeOff) => {
          const req = leftovers;
          setLeftovers(null);
          if (!req) return;
          if (takeOff) {
            const ids = await takeOffList(actor, req.items);
            notify(`Took ${ids.length} off the list`, { label: "Undo", run: () => restoreItems(actor, ids) });
          }
          req.then?.();
        }}
      />

      <MealsLibrarySheet
        open={library && editingMeal === null}
        actor={actor}
        meals={meals}
        ingredients={ingredients}
        onEdit={setEditingMeal}
        onClose={() => setLibrary(false)}
      />

      <MealEditorSheet
        mealId={editingMeal}
        actor={actor}
        meals={meals}
        ingredients={ingredients}
        onDeleted={(meal, plannedDays) => {
          setEditingMeal(null);
          const stale = plannedDays
            .filter((d) => d.day >= now)
            .flatMap((d) => leftBehind(d, planList.filter((p) => p.meal_id !== meal.id), allItems, now));
          const unique = [...new Map(stale.map((i) => [i.id, i])).values()];
          notify(`Deleted ${meal.name}`);
          if (unique.length) setLeftovers({ mealName: meal.name, items: unique });
        }}
        onClose={() => setEditingMeal(null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One day: the meal, its ingredients and where they're at, and the day's note
// ---------------------------------------------------------------------------

function DayDetail({
  day,
  today,
  actor,
  plan,
  meals,
  ingredients,
  allItems,
  openItems,
  onPick,
  onClear,
  onEditMeal,
  onAddMissing,
  titleFor,
  profiles,
}: {
  day: string;
  today: string;
  actor: Actor;
  plan: MealPlanDayRow | undefined;
  meals: Map<string, MealRow>;
  ingredients: ReturnType<typeof useMealIngredients>;
  allItems: Map<string, ListItemRow>;
  openItems: ListItemRow[];
  onPick: () => void;
  onClear: () => void;
  onEditMeal: (mealId: string) => void;
  onAddMissing: (meal: MealRow) => void;
  titleFor: (day: string) => string | null;
  profiles: Map<string, ProfileRow>;
}) {
  const title = planTitle(plan, meals);
  const meal = plannedMeal(plan, meals);
  const mine = meal ? ingredients.filter((i) => i.meal_id === meal.id).sort((a, b) => a.sort_order - b.sort_order) : [];
  const added = (plan?.added_item_ids ?? []).map((id) => allItems.get(id)).filter((i): i is ListItemRow => Boolean(i));
  const status = (ing: (typeof mine)[number]) => {
    const mineAdded = added.find((i) => i.product_id === ing.product_id && !i.deleted_at);
    if (mineAdded?.checked) return "bought";
    if (mineAdded || openItems.some((i) => i.product_id === ing.product_id)) return "on";
    if (ing.is_pantry) return "pantry";
    return "missing";
  };
  const tags = {
    bought: ["Bought", "bg-brand/15 text-brand-strong"],
    on: ["On the list", "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200"],
    pantry: ["Pantry", "bg-surface-2 text-muted"],
    missing: ["Not on list", "bg-needed-bg text-needed"],
  } as const;
  const missing = mine.filter((i) => status(i) === "missing").length;

  const [moving, setMoving] = useState(false);
  const [note, setNote] = useState(plan?.note ?? "");
  const [noteFor, setNoteFor] = useState(day);
  if (noteFor !== day) {
    setNoteFor(day);
    setNote(plan?.note ?? "");
  }

  return (
    <div className="flex flex-col gap-4" data-testid="day-detail">
      <section aria-label="Dinner" className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
        <div>
          <p className="text-sm font-semibold tracking-wide text-muted uppercase">Dinner</p>
          <p className={`text-2xl font-bold ${title ? "" : "text-warn-fg"}`}>{title ?? "Nothing planned"}</p>
          {title && plan?.added_by && profiles.get(plan.added_by) && (
            <p className="text-sm text-muted">
              Added by {plan.added_by === actor.userId ? "you" : profiles.get(plan.added_by)!.display_name}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={onPick} className={title ? "min-h-11 rounded-xl border border-border px-4 font-semibold" : "min-h-11 rounded-xl bg-brand px-4 font-semibold text-brand-contrast"}>
            {title ? "Swap" : "+ Add a meal"}
          </button>
          {title && (
            <button type="button" onClick={() => setMoving((m) => !m)} aria-expanded={moving} className="min-h-11 rounded-xl border border-border px-4 font-semibold">
              Move day
            </button>
          )}
          {meal && (
            <button type="button" onClick={() => onEditMeal(meal.id)} className="min-h-11 rounded-xl border border-border px-4 font-semibold">
              Edit meal
            </button>
          )}
          {meal?.recipe_url && (
            <a href={meal.recipe_url} target="_blank" rel="noopener noreferrer" className="flex min-h-11 items-center rounded-xl border border-border px-4 font-semibold">
              Open recipe
            </a>
          )}
          {title && (
            <button type="button" onClick={onClear} className="min-h-11 rounded-xl px-3 font-semibold text-danger">
              Clear
            </button>
          )}
        </div>
        {moving && (
          <label className="flex flex-col gap-1.5 font-medium">
            Move dinner to
            <select
              defaultValue=""
              onChange={async (e) => {
                if (!e.target.value) return;
                await moveDinner(actor, day, e.target.value);
                setMoving(false);
                notify(`Moved to ${relativeDay(e.target.value, today)}`);
              }}
              className="min-h-12 rounded-xl border border-border bg-background px-3"
            >
              <option value="">Pick a day</option>
              {daysFrom(today, 21)
                .filter((d) => d !== day)
                .map((d) => (
                  <option key={d} value={d}>
                    {relativeDay(d, today)}
                    {titleFor(d) ? ` (now ${titleFor(d)})` : ""}
                  </option>
                ))}
            </select>
          </label>
        )}
        {title && (
          <fieldset className="flex flex-col gap-2 border-t border-border pt-3">
            <legend className="mb-2 font-bold">Who&apos;s cooking? (optional)</legend>
            <div className="flex flex-wrap gap-2">
              {[undefined, ...[...profiles.values()].sort((a, b) => a.display_name.localeCompare(b.display_name))].map((p) => {
                const on = (plan?.cook_id ?? null) === (p?.id ?? null);
                return (
                  <button
                    key={p?.id ?? "nobody"}
                    type="button"
                    aria-pressed={on}
                    onClick={() => void setCook(actor, day, p?.id ?? null)}
                    className={`flex min-h-11 items-center gap-2 rounded-full border px-3 font-semibold ${
                      on ? "border-brand bg-brand text-brand-contrast" : "border-border"
                    }`}
                  >
                    {p && <span aria-hidden className="h-3 w-3 rounded-full" style={{ backgroundColor: p.colour }} />}
                    {p ? (p.id === actor.userId ? `${p.display_name} (you)` : p.display_name) : "Nobody yet"}
                  </button>
                );
              })}
            </div>
            {plan?.cook_id && plan.cook_id !== actor.userId && (
              <p className="text-sm text-muted">They get a notification on their phone.</p>
            )}
          </fieldset>
        )}
        {meal && (
          <div className="border-t border-border pt-3">
            <p className="mb-2 font-bold">Ingredients</p>
            {mine.length === 0 ? (
              <p className="text-muted">No ingredients yet. Add them with Edit meal.</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {mine.map((i) => {
                  const [label, cls] = tags[status(i)];
                  return (
                    <li key={i.id} className="flex min-h-9 items-center justify-between gap-2">
                      <span>{i.name}</span>
                      <span className={`rounded-full px-2 py-0.5 text-sm font-semibold ${cls}`}>{label}</span>
                    </li>
                  );
                })}
              </ul>
            )}
            {missing > 0 && (
              <button type="button" onClick={() => onAddMissing(meal)} className="mt-3 min-h-12 w-full rounded-2xl bg-brand px-4 font-semibold text-brand-contrast">
                Add the {missing} missing to the list
              </button>
            )}
          </div>
        )}
      </section>
      <label className="flex flex-col gap-1.5 font-medium text-muted">
        Note for the day (optional)
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => {
            if ((plan?.note ?? "") !== note.trim()) void setDayNote(actor, day, note);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          }}
          placeholder="e.g. Grace not home"
          maxLength={200}
          className="min-h-12 rounded-xl border border-border bg-background px-3 font-normal text-foreground"
        />
      </label>
    </div>
  );
}

// The coloured initial of whoever put a dinner on the plan, as on list items.
function AddedBy({ person, className = "" }: { person: ProfileRow; className?: string }) {
  return (
    <span
      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${className}`}
      style={{ backgroundColor: person.colour }}
      title={`Added by ${person.display_name}`}
    >
      <span aria-hidden>{person.display_name.charAt(0).toUpperCase()}</span>
      {/* Inside a button only text is read out, so say it in words. */}
      <span className="sr-only">, added by {person.display_name}</span>
    </span>
  );
}

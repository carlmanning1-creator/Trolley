"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import {
  RecipeCheck,
  RecipeFromSource,
  RecipePhoto,
  type ReadRecipe,
} from "@/components/RecipeImport";
import { Sheet } from "@/components/Sheet";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "@/lib/db";
import { sameThingKey } from "@/lib/duplicates";
import {
  KIND_LABELS,
  buildReview,
  dayMonth,
  findSimilarMeal,
  lastPlanned,
  plannedMeal,
  planTitle,
  relativeDay,
  shortDay,
  daysFrom,
  addDays,
  toDay,
  type ReviewRow,
} from "@/lib/mealPlan";
import {
  addIngredient,
  addIngredientsToList,
  createMeal,
  deleteMeal,
  removeIngredient,
  setIngredientAmount,
  setPantry,
  updateMeal,
} from "@/lib/meals";
import type { Actor, AddResult } from "@/lib/mutations";
import { formatQuantity, parseAmount } from "@/lib/parse";
import type {
  AisleRow,
  ListItemRow,
  MealIngredientRow,
  MealPlanDayRow,
  MealRow,
  PlanKind,
  ProductRow,
} from "@/lib/types";

const input =
  "min-h-12 w-full rounded-xl border border-border bg-background px-3 text-base";
const primary =
  "min-h-12 w-full rounded-2xl bg-brand px-4 font-semibold text-brand-contrast disabled:opacity-50";
const secondary =
  "min-h-12 w-full rounded-2xl border border-border px-4 font-semibold";
const sectionTitle =
  "mb-1.5 text-sm font-semibold tracking-wide text-muted uppercase";

// ---------------------------------------------------------------------------
// New meal, with the near-duplicate check
// ---------------------------------------------------------------------------

// A name box for a new meal. A name close to one already in the library ("chiken taco" for
// "Chicken tacos") asks first, so the library doesn't fill with the same meal spelt two ways.
export function NewMealForm({
  actor,
  meals,
  initial = "",
  onDone,
}: {
  actor: Actor;
  meals: MealRow[];
  initial?: string;
  onDone: (meal: MealRow, isNew: boolean) => void;
}) {
  const [name, setName] = useState(initial);
  const [similar, setSimilar] = useState<MealRow | null>(null);
  const [recipe, setRecipe] = useState<ReadRecipe | null>(null);

  if (recipe) {
    return (
      <RecipeCheck
        recipe={recipe}
        actor={actor}
        meals={meals}
        onSaved={(m) => onDone(m, true)}
        onBack={() => setRecipe(null)}
      />
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    const match = findSimilarMeal(n, meals);
    // The very same name just means that meal; a near miss asks.
    if (match && match.name.trim().toLowerCase() === n.toLowerCase())
      return onDone(match, false);
    if (match && !similar) return setSimilar(match);
    onDone(await createMeal(actor, n), true);
  }

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <label className="flex flex-col gap-1.5 font-medium">
          Name of the meal
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setSimilar(null);
            }}
            className={input}
            maxLength={120}
            autoComplete="off"
          />
        </label>
        {similar ? (
          <div
            role="status"
            className="flex flex-col gap-2 rounded-2xl bg-warn-bg p-3 text-warn-fg"
          >
            <p>
              <strong>Looks like one you already have:</strong> {similar.name}
            </p>
            <button
              type="button"
              onClick={() => onDone(similar, false)}
              className={primary}
            >
              Use {similar.name}
            </button>
            <button
              type="submit"
              className="min-h-11 rounded-xl border border-warn-fg/40 bg-surface px-3 font-semibold"
            >
              It&apos;s different, add as a new meal
            </button>
          </div>
        ) : (
          <button type="submit" disabled={!name.trim()} className={primary}>
            Add meal
          </button>
        )}
      </form>
      {!similar && (
        <>
          <p aria-hidden className="flex items-center gap-3 text-sm text-muted">
            <span className="h-px flex-1 bg-border" />
            or
            <span className="h-px flex-1 bg-border" />
          </p>
          <RecipeFromSource onRead={setRecipe} />
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Pick a meal for a day
// ---------------------------------------------------------------------------

export type Pick =
  | { kind: "meal"; meal: MealRow; isNew: boolean }
  | { kind: Exclude<PlanKind, "meal"> };

export function PickMealSheet({
  day,
  today,
  actor,
  meals,
  plans,
  ingredients,
  onPick,
  onClose,
}: {
  day: string | null;
  today: string;
  actor: Actor;
  meals: Map<string, MealRow>;
  plans: MealPlanDayRow[];
  ingredients: MealIngredientRow[];
  onPick: (day: string, pick: Pick) => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={day !== null}
      onClose={onClose}
      title={day ? `Dinner, ${relativeDay(day, today)}` : "Dinner"}
    >
      {day && (
        <PickMeal
          key={day}
          day={day}
          today={today}
          actor={actor}
          meals={meals}
          plans={plans}
          ingredients={ingredients}
          onPick={onPick}
        />
      )}
    </Sheet>
  );
}

function PickMeal({
  day,
  today,
  actor,
  meals,
  plans,
  ingredients,
  onPick,
}: {
  day: string;
  today: string;
  actor: Actor;
  meals: Map<string, MealRow>;
  plans: MealPlanDayRow[];
  ingredients: MealIngredientRow[];
  onPick: (day: string, pick: Pick) => void;
}) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const live = useMemo(
    () =>
      [...meals.values()]
        .filter((m) => !m.deleted_at)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [meals],
  );
  const last = useMemo(() => lastPlanned(plans), [plans]);
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const i of ingredients) c.set(i.meal_id, (c.get(i.meal_id) ?? 0) + 1);
    return c;
  }, [ingredients]);

  const q = query.trim().toLowerCase();
  const found = q
    ? live.filter(
        (m) => m.name.toLowerCase().includes(q) || findSimilarMeal(query, [m]),
      )
    : [];
  // Never planned first, then the longest since last time; only meals not had in three weeks.
  const threeWeeksAgo = addDays(today, -21);
  const stale = live
    .filter((m) => (last.get(m.id) ?? "") < threeWeeksAgo)
    .sort((a, b) => (last.get(a.id) ?? "").localeCompare(last.get(b.id) ?? ""))
    .slice(0, 3);
  const faves = live.filter((m) => m.is_favourite);

  const pickMeal = (meal: MealRow, isNew = false) =>
    onPick(day, { kind: "meal", meal, isNew });
  const sub = (m: MealRow) => {
    const when = last.get(m.id);
    const n = counts.get(m.id) ?? 0;
    return [
      n ? `${n} ingredient${n === 1 ? "" : "s"}` : "No ingredients yet",
      when ? `last ${dayMonth(when)}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const row = (m: MealRow) => (
    <li key={m.id}>
      <button
        type="button"
        onClick={() => pickMeal(m)}
        className="flex min-h-14 w-full items-center justify-between gap-3 rounded-xl bg-surface-2/70 px-3 text-left"
      >
        <span className="font-semibold">{m.name}</span>
        <span className="shrink-0 text-sm text-muted">{sub(m)}</span>
      </button>
    </li>
  );

  if (creating) {
    return (
      <NewMealForm
        actor={actor}
        meals={live}
        initial={query}
        onDone={(m, isNew) => pickMeal(m, isNew)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <label className="block">
        <span className="sr-only">Search meals</span>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search meals, or type a new one"
          className={input}
          autoComplete="off"
        />
      </label>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(KIND_LABELS) as (keyof typeof KIND_LABELS)[]).map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => onPick(day, { kind: k })}
            className="min-h-11 rounded-full border border-border px-4 font-semibold"
          >
            {KIND_LABELS[k]}
          </button>
        ))}
      </div>

      {q ? (
        <section aria-label="Matching meals">
          <ul className="flex flex-col gap-1.5">{found.map(row)}</ul>
          {found.length === 0 && (
            <p className="py-2 text-muted">No meal called that yet.</p>
          )}
        </section>
      ) : (
        <>
          {stale.length > 0 && (
            <section aria-label="Not had in a while">
              <h3 className={sectionTitle}>Not had in a while</h3>
              <ul className="flex flex-col gap-1.5">{stale.map(row)}</ul>
            </section>
          )}
          {faves.length > 0 && (
            <section aria-label="Favourites">
              <h3 className={sectionTitle}>Favourites</h3>
              <ul className="flex flex-col gap-1.5">{faves.map(row)}</ul>
            </section>
          )}
          <section aria-label="All meals">
            <h3 className={sectionTitle}>All meals</h3>
            {live.length === 0 ? (
              <p className="text-muted">
                No meals yet. Add your first one below.
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">{live.map(row)}</ul>
            )}
          </section>
        </>
      )}
      <button
        type="button"
        onClick={() => setCreating(true)}
        className="min-h-12 rounded-2xl border-2 border-dashed border-brand font-semibold text-brand-strong"
      >
        + New meal{q ? `: “${query.trim()}”` : ""}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The ingredients check list, then onto Groceries
// ---------------------------------------------------------------------------

export function IngredientReviewSheet({
  request,
  actor,
  listId,
  listName,
  meals,
  plans,
  ingredients,
  openItems,
  products,
  aisles,
  onAdded,
  onClose,
}: {
  request: { days: string[]; title: string; skipLabel?: string } | null;
  actor: Actor;
  listId: string;
  listName: string;
  meals: Map<string, MealRow>;
  plans: Map<string, MealPlanDayRow>;
  ingredients: MealIngredientRow[];
  openItems: ListItemRow[];
  products: Map<string, ProductRow>;
  aisles: AisleRow[];
  onAdded: (results: AddResult[]) => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      open={request !== null}
      onClose={onClose}
      title={request?.title ?? ""}
      wide
    >
      {request && (
        <Review
          key={request.days.join(",")}
          days={request.days}
          skipLabel={request.skipLabel}
          actor={actor}
          listId={listId}
          listName={listName}
          meals={meals}
          plans={plans}
          ingredients={ingredients}
          openItems={openItems}
          products={products}
          aisles={aisles}
          onAdded={onAdded}
          onClose={onClose}
        />
      )}
    </Sheet>
  );
}

function Review({
  days,
  skipLabel,
  actor,
  listId,
  listName,
  meals,
  plans,
  ingredients,
  openItems,
  products,
  aisles,
  onAdded,
  onClose,
}: {
  days: string[];
  skipLabel?: string;
  actor: Actor;
  listId: string;
  listName: string;
  meals: Map<string, MealRow>;
  plans: Map<string, MealPlanDayRow>;
  ingredients: MealIngredientRow[];
  openItems: ListItemRow[];
  products: Map<string, ProductRow>;
  aisles: AisleRow[];
  onAdded: (results: AddResult[]) => void;
  onClose: () => void;
}) {
  const dayRows = useMemo(
    () =>
      days
        .map((d) => plans.get(d))
        .filter((d): d is MealPlanDayRow => Boolean(d)),
    [days, plans],
  );
  // Worked out once when the sheet opens, so rows don't jump about as items get added.
  const [rows] = useState<ReviewRow[]>(() =>
    buildReview(dayRows, meals, ingredients, openItems),
  );
  const [ticked, setTicked] = useState<Set<string>>(
    () =>
      new Set(
        rows
          .filter((r) => r.state === "add" || r.state === "topup")
          .map((r) => r.key),
      ),
  );
  const [busy, setBusy] = useState(false);

  const aisleIndex = new Map(aisles.map((a, i) => [a.id, i]));
  const groups = new Map<
    string,
    { title: string; order: number; rows: ReviewRow[] }
  >();
  for (const r of rows) {
    const aisle = r.productId
      ? aisles.find((a) => a.id === products.get(r.productId!)?.aisle_id)
      : undefined;
    const key = aisle?.id ?? "other";
    const g = groups.get(key) ?? {
      title: aisle?.name ?? "Other",
      order: aisle ? aisleIndex.get(aisle.id)! : 999,
      rows: [],
    };
    g.rows.push(r);
    groups.set(key, g);
  }
  const sorted = [...groups.values()].sort((a, b) => a.order - b.order);
  const mealNames = [
    ...new Set(dayRows.map((d) => plannedMeal(d, meals)?.name).filter(Boolean)),
  ];

  async function add() {
    setBusy(true);
    try {
      const chosen = rows.filter((r) => ticked.has(r.key));
      const results = await addIngredientsToList(actor, listId, chosen, days);
      onAdded(results);
      onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">
        {mealNames.length ? `${mealNames.join(", ")}. ` : ""}Untick anything you
        already have.
      </p>
      {rows.length === 0 && (
        <p className="rounded-xl bg-surface-2 p-3">
          These meals have no ingredients yet. Add them in Our meals.
        </p>
      )}
      {sorted.map((g) => (
        <section key={g.title} aria-label={g.title}>
          <h3 className={sectionTitle}>{g.title}</h3>
          <ul className="flex flex-col rounded-xl bg-surface-2/70 px-3">
            {g.rows.map((r) => {
              const qty = formatQuantity(r.quantity, r.unit);
              const why = r.sources
                .map((s) => `${s.mealName} (${shortDay(s.day)})`)
                .join(", ");
              const extra =
                r.state === "on"
                  ? " · already on the list"
                  : r.state === "pantry"
                    ? " · usually in the pantry"
                    : r.state === "topup" && r.topUp
                      ? ` · on the list${formatQuantity(r.topUp.was.quantity, r.topUp.was.unit) ? `: ${formatQuantity(r.topUp.was.quantity, r.topUp.was.unit)}` : ""}, will be ${formatQuantity(r.topUp.becomes.quantity, r.topUp.becomes.unit)}`
                      : "";
              return (
                <li key={r.key}>
                  <label
                    className={`flex min-h-12 items-center gap-3 py-1 ${r.state === "on" ? "text-muted" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={ticked.has(r.key)}
                      disabled={r.state === "on"}
                      onChange={(e) =>
                        setTicked((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(r.key);
                          else next.delete(r.key);
                          return next;
                        })
                      }
                      className="h-5 w-5 shrink-0 accent-[var(--brand)]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block font-semibold">
                        {r.name}
                        {qty && (
                          <span className="ml-2 font-normal text-muted">
                            {qty}
                          </span>
                        )}
                      </span>
                      <span className="block text-sm text-muted">
                        {why}
                        {extra}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      <div className="flex flex-col gap-2">
        <button
          type="button"
          onClick={() => void add()}
          disabled={busy}
          className={primary}
        >
          {ticked.size === 0
            ? "Nothing to add, mark as done"
            : `Add ${ticked.size} ${ticked.size === 1 ? "item" : "items"} to ${listName}`}
        </button>
        {skipLabel && (
          <button type="button" onClick={onClose} className={secondary}>
            {skipLabel}
          </button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Which days need ingredients?
// ---------------------------------------------------------------------------

type DayState = "ready" | "added" | "nothing" | "empty" | "no-ingredients";

export function ChooseDaysSheet({
  open,
  today,
  meals,
  plans,
  ingredients,
  onNext,
  onClose,
}: {
  open: boolean;
  today: string;
  meals: Map<string, MealRow>;
  plans: Map<string, MealPlanDayRow>;
  ingredients: MealIngredientRow[];
  onNext: (days: string[]) => void;
  onClose: () => void;
}) {
  return (
    <Sheet open={open} onClose={onClose} title="Which days need ingredients?">
      {open && (
        <ChooseDays
          today={today}
          meals={meals}
          plans={plans}
          ingredients={ingredients}
          onNext={onNext}
        />
      )}
    </Sheet>
  );
}

function ChooseDays({
  today,
  meals,
  plans,
  ingredients,
  onNext,
}: {
  today: string;
  meals: Map<string, MealRow>;
  plans: Map<string, MealPlanDayRow>;
  ingredients: MealIngredientRow[];
  onNext: (days: string[]) => void;
}) {
  const withIngredients = useMemo(
    () => new Set(ingredients.map((i) => i.meal_id)),
    [ingredients],
  );
  const days = daysFrom(today, 14).map((day) => {
    const plan = plans.get(day);
    const meal = plannedMeal(plan, meals);
    const state: DayState = !plan?.kind
      ? "empty"
      : plan.kind !== "meal"
        ? "nothing"
        : !meal || !withIngredients.has(meal.id)
          ? "no-ingredients"
          : plan.ingredients_added_at
            ? "added"
            : "ready";
    return { day, plan, title: planTitle(plan, meals), state };
  });
  const within = (n: number) =>
    days
      .slice(0, n)
      .filter((d) => d.state === "ready")
      .map((d) => d.day);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(within(7)));
  const [range, setRange] = useState<7 | 14 | null>(7);

  const tags: Record<Exclude<DayState, "ready">, string> = {
    added: "",
    nothing: "Nothing to buy",
    empty: "Nothing planned",
    "no-ingredients": "No ingredients yet",
  };
  const quick = (n: 7 | 14 | null) => {
    setRange(n);
    setChosen(new Set(n ? within(n) : []));
  };
  const quickButton = (n: 7 | 14 | null, label: string) => (
    <button
      type="button"
      aria-pressed={range === n}
      onClick={() => quick(n)}
      className={`min-h-11 rounded-xl border px-2 font-semibold ${
        range === n
          ? "border-brand bg-brand text-brand-contrast"
          : "border-border"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">Days already added are left unticked.</p>
      <div className="grid grid-cols-3 gap-2">
        {quickButton(7, "Next 7 days")}
        {quickButton(14, "Next 14 days")}
        {quickButton(null, "Clear")}
      </div>
      <ul className="flex flex-col rounded-xl bg-surface-2/70 px-3">
        {days.map((d) => {
          const can = d.state === "ready" || d.state === "added";
          const tag =
            d.state === "added"
              ? `Added ${dayMonth(toDay(new Date(d.plan!.ingredients_added_at!)))}`
              : d.state !== "ready"
                ? tags[d.state]
                : "";
          return (
            <li key={d.day}>
              <label
                className={`flex min-h-12 items-center gap-3 ${can ? "" : "opacity-75"}`}
              >
                <input
                  type="checkbox"
                  checked={chosen.has(d.day)}
                  disabled={!can}
                  onChange={(e) => {
                    setRange(null);
                    setChosen((prev) => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(d.day);
                      else next.delete(d.day);
                      return next;
                    });
                  }}
                  className="h-5 w-5 shrink-0 accent-[var(--brand)]"
                />
                <span className="w-20 shrink-0 text-sm font-semibold text-muted">
                  {relativeDay(d.day, today)}
                </span>
                <span
                  className={`min-w-0 flex-1 truncate font-semibold ${d.state === "empty" ? "text-warn-fg" : ""}`}
                >
                  {d.title ?? ""}
                </span>
                {tag && (
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ${
                      d.state === "added"
                        ? "bg-brand/15 text-brand-strong"
                        : d.state === "empty"
                          ? "bg-warn-bg text-warn-fg"
                          : "bg-surface text-muted"
                    }`}
                  >
                    {tag}
                  </span>
                )}
              </label>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        disabled={chosen.size === 0}
        onClick={() => onNext([...chosen].sort())}
        className={primary}
      >
        {chosen.size === 0
          ? "Pick at least one day"
          : `Next: check ${chosen.size} ${chosen.size === 1 ? "meal's" : "meals'"} ingredients`}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Taking a changed meal's ingredients off the list
// ---------------------------------------------------------------------------

export function RemoveLeftoversSheet({
  request,
  onAnswer,
}: {
  request: { mealName: string; items: ListItemRow[] } | null;
  onAnswer: (takeOff: boolean) => void;
}) {
  const n = request?.items.length ?? 0;
  return (
    <Sheet
      open={request !== null}
      onClose={() => onAnswer(false)}
      title={`Take ${request?.mealName ?? ""}'s ingredients off?`}
    >
      {request && (
        <div className="flex flex-col gap-4">
          <p>
            {n === 1 ? "This was" : `These ${n} were`} added for{" "}
            {request.mealName} and {n === 1 ? "hasn't" : "haven't"} been bought
            yet:
          </p>
          <ul className="list-disc pl-6 text-muted">
            {request.items.map((i) => (
              <li key={i.id}>{i.name}</li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => onAnswer(true)}
            className={primary}
          >
            Take {n === 1 ? "it" : "them"} off the list
          </button>
          <button
            type="button"
            onClick={() => onAnswer(false)}
            className={secondary}
          >
            Keep {n === 1 ? "it" : "them"}
          </button>
        </div>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// Our meals: the library
// ---------------------------------------------------------------------------

type Filter = "all" | "favourites" | "none";

export function MealsLibrarySheet({
  open,
  actor,
  meals,
  ingredients,
  onEdit,
  onClose,
}: {
  open: boolean;
  actor: Actor;
  meals: Map<string, MealRow>;
  ingredients: MealIngredientRow[];
  onEdit: (mealId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [creating, setCreating] = useState(false);
  const live = useMemo(
    () =>
      [...meals.values()]
        .filter((m) => !m.deleted_at)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [meals],
  );
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const i of ingredients) c.set(i.meal_id, (c.get(i.meal_id) ?? 0) + 1);
    return c;
  }, [ingredients]);
  const q = query.trim().toLowerCase();
  const shown = live.filter(
    (m) =>
      (!q || m.name.toLowerCase().includes(q) || findSimilarMeal(query, [m])) &&
      (filter === "all" ||
        (filter === "favourites" ? m.is_favourite : !counts.get(m.id))),
  );
  const filters: [Filter, string][] = [
    ["all", "All"],
    ["favourites", "Favourites"],
    ["none", "No ingredients"],
  ];

  return (
    <Sheet
      open={open}
      onClose={() => {
        setCreating(false);
        onClose();
      }}
      title={creating ? "New meal" : `Our meals (${live.length})`}
      wide
    >
      {creating ? (
        <NewMealForm
          actor={actor}
          meals={live}
          initial={query}
          onDone={(m) => {
            setCreating(false);
            onEdit(m.id);
          }}
        />
      ) : (
        <div className="flex flex-col gap-4">
          <label className="block">
            <span className="sr-only">Search our meals</span>
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search"
              className={input}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            {filters.map(([f, label]) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => setFilter(f)}
                className={`min-h-11 rounded-full border px-4 font-semibold ${
                  filter === f
                    ? "border-brand bg-brand text-brand-contrast"
                    : "border-border"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          <ul className="flex flex-col gap-1.5">
            {shown.map((m) => {
              const n = counts.get(m.id) ?? 0;
              return (
                <li
                  key={m.id}
                  className="flex items-center gap-2 rounded-xl bg-surface-2/70 pl-3"
                  data-testid="meal-row"
                >
                  <button
                    type="button"
                    onClick={() => onEdit(m.id)}
                    className="flex min-h-14 min-w-0 flex-1 flex-col justify-center text-left"
                  >
                    <span className="font-semibold">{m.name}</span>
                    <span
                      className={`text-sm ${n ? "text-muted" : "text-warn-fg"}`}
                    >
                      {n
                        ? `${n} ingredient${n === 1 ? "" : "s"}`
                        : "No ingredients yet"}
                      {m.recipe_url ? " · recipe link" : ""}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={m.is_favourite}
                    aria-label={
                      m.is_favourite
                        ? `${m.name} is a favourite`
                        : `Make ${m.name} a favourite`
                    }
                    onClick={() =>
                      void updateMeal(m, { is_favourite: !m.is_favourite })
                    }
                    className={`flex min-h-12 min-w-12 items-center justify-center text-2xl ${m.is_favourite ? "text-amber-500" : "text-muted"}`}
                  >
                    {m.is_favourite ? "★" : "☆"}
                  </button>
                </li>
              );
            })}
          </ul>
          {shown.length === 0 && (
            <p className="text-muted">
              {live.length ? "No meals match." : "No meals yet."}
            </p>
          )}
          <button
            type="button"
            onClick={() => setCreating(true)}
            className={primary}
          >
            + New meal
          </button>
        </div>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------------------
// One meal: name, recipe link and ingredients
// ---------------------------------------------------------------------------

export function MealEditorSheet({
  mealId,
  actor,
  meals,
  ingredients,
  onDeleted,
  onClose,
}: {
  mealId: string | null;
  actor: Actor;
  meals: Map<string, MealRow>;
  ingredients: MealIngredientRow[];
  onDeleted: (meal: MealRow, plannedDays: MealPlanDayRow[]) => void;
  onClose: () => void;
}) {
  const meal = mealId ? meals.get(mealId) : undefined;
  return (
    <Sheet
      open={Boolean(meal && !meal.deleted_at)}
      onClose={onClose}
      title="Meal"
      wide
    >
      {meal && (
        <MealEditor
          key={meal.id}
          meal={meal}
          actor={actor}
          meals={meals}
          ingredients={ingredients
            .filter((i) => i.meal_id === meal.id)
            .sort((a, b) => a.sort_order - b.sort_order)}
          onDeleted={onDeleted}
          onClose={onClose}
        />
      )}
    </Sheet>
  );
}

function MealEditor({
  meal,
  actor,
  meals,
  ingredients,
  onDeleted,
  onClose,
}: {
  meal: MealRow;
  actor: Actor;
  meals: Map<string, MealRow>;
  ingredients: MealIngredientRow[];
  onDeleted: (meal: MealRow, plannedDays: MealPlanDayRow[]) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(meal.name);
  const [link, setLink] = useState(meal.recipe_url ?? "");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [adding, setAdding] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const productNames =
    useLiveQuery(
      async () =>
        (await db().products.toArray())
          .filter((p) => !p.deleted_at)
          .map((p) => p.name),
      [],
    ) ?? [];
  const similar =
    name.trim() && name.trim() !== meal.name
      ? findSimilarMeal(name, [...meals.values()], meal.id)
      : undefined;
  // Products whose name has what's typed (names that start with it first), not already in this meal.
  const typed = adding.trim().toLowerCase();
  const inMeal = new Set(ingredients.map((i) => sameThingKey(i.name)));
  const suggestions =
    typed.length < 2
      ? []
      : [...new Set(productNames)]
          .filter(
            (n) =>
              !inMeal.has(sameThingKey(n)) && n.toLowerCase().includes(typed),
          )
          .sort(
            (a, b) =>
              Number(!a.toLowerCase().startsWith(typed)) -
                Number(!b.toLowerCase().startsWith(typed)) ||
              a.localeCompare(b),
          )
          .slice(0, 5);

  function saveName() {
    const n = name.trim();
    if (!n) return setName(meal.name);
    if (n !== meal.name) void updateMeal(meal, { name: n });
  }
  function saveLink() {
    const l = link.trim();
    if (l && !/^https?:\/\/\S+$/i.test(l))
      return setLinkError("Paste a web link starting with https://");
    setLinkError(null);
    if ((meal.recipe_url ?? "") !== l)
      void updateMeal(meal, { recipe_url: l || null });
  }
  // Clear the box before saving, so typing the next one straight away never loses it.
  const adds = useRef(Promise.resolve());
  function addOne(e: FormEvent) {
    e.preventDefault();
    const text = adding.trim();
    if (!text) return;
    setAdding("");
    // One at a time, in the order typed, so each lands in its place in the list.
    adds.current = adds.current
      .then(() => addIngredient(actor, meal, text))
      .then(
        () => undefined,
        () => undefined,
      );
  }

  return (
    <div className="flex flex-col gap-4">
      <label className="flex flex-col gap-1.5 font-medium">
        Name
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={saveName}
          className={`${input} font-semibold`}
          maxLength={120}
        />
      </label>
      {similar && (
        <p role="status" className="rounded-xl bg-warn-bg p-3 text-warn-fg">
          You already have a meal called {similar.name}.
        </p>
      )}
      <label className="flex flex-col gap-1.5 font-medium">
        Recipe link (optional)
        <input
          type="url"
          inputMode="url"
          value={link}
          onChange={(e) => setLink(e.target.value)}
          onBlur={saveLink}
          placeholder="Paste a link"
          className={input}
        />
      </label>
      {linkError && (
        <p role="alert" className="text-danger">
          {linkError}
        </p>
      )}
      {meal.recipe_url && (
        <a
          href={meal.recipe_url}
          target="_blank"
          rel="noopener noreferrer"
          className="self-start font-semibold text-brand-strong underline"
        >
          Open recipe
        </a>
      )}
      <RecipePhoto meal={meal} />
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          checked={meal.is_favourite}
          onChange={(e) =>
            void updateMeal(meal, { is_favourite: e.target.checked })
          }
          className="h-5 w-5 accent-[var(--brand)]"
        />
        <span className="font-medium">Favourite</span>
      </label>

      <section aria-label="Ingredients" className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between">
          <h3 className="text-lg font-bold">Ingredients</h3>
          <span className="text-sm text-muted">Optional</span>
        </div>
        <ul className="flex flex-col gap-1.5">
          {ingredients.map((i) => (
            <li
              key={i.id}
              className="flex items-center gap-2 rounded-xl bg-surface-2/70 pl-3"
              data-testid="ingredient-row"
            >
              <span className="min-w-0 flex-1 font-semibold">{i.name}</span>
              <AmountBox ingredient={i} />
              <button
                type="button"
                aria-pressed={i.is_pantry}
                onClick={() => void setPantry(i, !i.is_pantry)}
                className={`min-h-11 rounded-full border px-3 text-sm font-semibold ${
                  i.is_pantry
                    ? "border-foreground bg-foreground text-background"
                    : "border-border text-muted"
                }`}
              >
                Pantry
              </button>
              <button
                type="button"
                aria-label={`Remove ${i.name}`}
                onClick={() => void removeIngredient(i)}
                className="flex min-h-11 min-w-11 items-center justify-center text-xl text-muted"
              >
                ×
              </button>
            </li>
          ))}
        </ul>
        <form onSubmit={addOne} className="flex gap-2">
          <label htmlFor="add-ingredient" className="sr-only">
            Add an ingredient
          </label>
          <input
            id="add-ingredient"
            value={adding}
            onChange={(e) => setAdding(e.target.value)}
            placeholder="Add an ingredient, e.g. 2 avocados"
            autoComplete="off"
            className={`${input} min-w-0 flex-1`}
          />
          <button
            type="submit"
            className="min-h-12 shrink-0 rounded-xl bg-brand px-4 font-semibold text-brand-contrast"
          >
            Add
          </button>
        </form>
        {suggestions.length > 0 && (
          // Under the box, never over it: things already in your products, one tap to add.
          <ul aria-label="Suggestions" className="flex flex-wrap gap-2">
            {suggestions.map((name) => (
              <li key={name}>
                <button
                  type="button"
                  onClick={() => {
                    setAdding("");
                    adds.current = adds.current
                      .then(() => addIngredient(actor, meal, name))
                      .then(
                        () => undefined,
                        () => undefined,
                      );
                  }}
                  className="min-h-11 rounded-full border border-border px-3 font-semibold"
                >
                  + {name}
                </button>
              </li>
            ))}
          </ul>
        )}
        <p className="text-sm text-muted">
          Amounts are optional: across several meals they add up on the list (4
          × 500g mince is 2kg). Pantry items start unticked when you add
          ingredients to the list. Ingredients come from your products, so
          pictures and aisles carry over.
        </p>
      </section>

      <div className="flex flex-col gap-2 border-t border-border pt-4">
        <button type="button" onClick={onClose} className={primary}>
          Done
        </button>
        <button
          type="button"
          onClick={async () => {
            if (!confirmDelete) return setConfirmDelete(true);
            const planned = await db()
              .meal_plan_days.filter((d) => d.meal_id === meal.id)
              .toArray();
            await deleteMeal(actor, meal);
            onDeleted(meal, planned);
          }}
          className="min-h-12 rounded-2xl px-4 font-semibold text-danger"
        >
          {confirmDelete ? "Tap again to delete this meal" : "Delete meal"}
        </button>
      </div>
    </div>
  );
}

// The optional amount for one ingredient ("500g", "2", "1.5 kg"), saved when you leave the box.
function AmountBox({ ingredient }: { ingredient: MealIngredientRow }) {
  const shown = formatQuantity(ingredient.quantity, ingredient.unit).replace(
    /^×/,
    "",
  );
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  const [was, setWas] = useState(shown);
  if (was !== shown) {
    // Changed elsewhere (another phone): show the new amount.
    setWas(shown);
    setText(shown);
  }
  function save() {
    const amount = parseAmount(text);
    if (!amount) {
      setBad(true);
      return;
    }
    setBad(false);
    if (
      amount.quantity !== ingredient.quantity ||
      amount.unit !== ingredient.unit
    ) {
      void setIngredientAmount(ingredient, amount.quantity, amount.unit);
    }
  }
  return (
    <input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        setBad(false);
      }}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
      placeholder="Amount"
      aria-label={`Amount of ${ingredient.name}`}
      aria-invalid={bad}
      title={bad ? "Try something like 500g, 2 or 1.5 kg" : undefined}
      autoComplete="off"
      className={`min-h-11 w-24 shrink-0 rounded-lg border bg-background px-2 text-base ${bad ? "border-danger" : "border-border"}`}
    />
  );
}

"use client";

import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { findSimilarMeal } from "@/lib/mealPlan";
import type { Actor } from "@/lib/mutations";
import { formatQuantity, parseAmount } from "@/lib/parse";
import { useProductImageUrl } from "@/lib/images";
import {
  readRecipeLink,
  readRecipePhoto,
  removeRecipePhoto,
  saveRecipeMeal,
  setRecipePhoto,
  shrinkRecipePhoto,
  type RecipeIngredient,
  type RecipeReading,
} from "@/lib/recipes";
import type { MealRow } from "@/lib/types";

const input =
  "min-h-12 w-full rounded-xl border border-border bg-background px-3 text-base";
const primary =
  "min-h-12 w-full rounded-2xl bg-brand px-4 font-semibold text-brand-contrast disabled:opacity-50";
const choice =
  "flex min-h-12 flex-1 cursor-pointer items-center justify-center gap-2 rounded-2xl border border-border bg-background px-3 text-center font-semibold";

export type ReadRecipe = {
  reading: RecipeReading;
  photo: Blob | null;
  url: string | null;
};

// New meal, "From a recipe": a photo, a screenshot or a web link, read by the recipe reader.
export function RecipeFromSource({
  onRead,
}: {
  onRead: (r: ReadRecipe) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState("");

  async function run(task: () => Promise<ReadRecipe>) {
    setBusy(true);
    setError(null);
    try {
      onRead(await task());
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Couldn't read that recipe.",
      );
    } finally {
      setBusy(false);
    }
  }

  function picked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    void run(async () => {
      const photo = await shrinkRecipePhoto(file);
      return { reading: await readRecipePhoto(photo), photo, url: null };
    });
  }

  function readLink() {
    const url = link.trim();
    if (!/^https?:\/\/\S+$/i.test(url))
      return setError("Paste a web link starting with https://");
    void run(async () => ({
      reading: await readRecipeLink(url),
      photo: null,
      url,
    }));
  }

  return (
    <section
      aria-label="From a recipe"
      className="flex flex-col gap-3 rounded-2xl bg-surface p-3"
    >
      <div>
        <h3 className="font-bold">From a recipe</h3>
        <p className="text-sm text-muted">
          Trolley reads the name and ingredients, then you check them before
          saving.
        </p>
      </div>
      {busy ? (
        <p
          role="status"
          className="flex min-h-12 items-center justify-center rounded-2xl bg-background font-semibold"
        >
          Reading the recipe…
        </p>
      ) : (
        <>
          <div className="flex gap-2">
            <label className={choice}>
              📷 Take a photo
              <input
                type="file"
                accept="image/*"
                capture="environment"
                onChange={picked}
                className="sr-only"
              />
            </label>
            <label className={choice}>
              🖼️ Screenshot or picture
              <input
                type="file"
                accept="image/*"
                onChange={picked}
                className="sr-only"
                aria-label="Choose a recipe screenshot or picture"
              />
            </label>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              readLink();
            }}
            className="flex gap-2"
          >
            <label className="min-w-0 flex-1">
              <span className="sr-only">Recipe link</span>
              <input
                type="url"
                inputMode="url"
                value={link}
                onChange={(e) => setLink(e.target.value)}
                placeholder="Or paste a recipe link"
                className={input}
                autoComplete="off"
              />
            </label>
            <button
              type="submit"
              disabled={!link.trim()}
              className="min-h-12 shrink-0 rounded-2xl border border-border px-4 font-semibold disabled:opacity-50"
            >
              Read
            </button>
          </form>
        </>
      )}
      {error && (
        <p role="alert" className="font-medium text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

type Row = RecipeIngredient & { key: number; on: boolean; amount: string };

function amountText(i: RecipeIngredient): string {
  return i.quantity === null
    ? ""
    : formatQuantity(i.quantity, i.unit).replace(/^×/, "");
}

// A preview of the photo being checked. One small object URL per recipe read; not revoked, so
// React's double-run of effects in development can't leave a dead preview.
function useBlobUrl(blob: Blob | null): string | null {
  return useMemo(() => (blob ? URL.createObjectURL(blob) : null), [blob]);
}

// "Check the recipe": the name (checked for near-duplicates) and each ingredient, to untick,
// rename, change the amount of, or mark as pantry, before saving it as a meal.
export function RecipeCheck({
  recipe,
  actor,
  meals,
  onSaved,
  onBack,
}: {
  recipe: ReadRecipe;
  actor: Actor;
  meals: MealRow[];
  onSaved: (meal: MealRow) => void;
  onBack: () => void;
}) {
  const [name, setName] = useState(recipe.reading.name ?? "");
  const [rows, setRows] = useState<Row[]>(() =>
    recipe.reading.ingredients.map((i, key) => ({
      ...i,
      key,
      on: true,
      amount: amountText(i),
    })),
  );
  const [saving, setSaving] = useState(false);
  const photoUrl = useBlobUrl(recipe.photo);
  const similar = name.trim() ? findSimilarMeal(name, meals) : undefined;
  const bad = new Set(
    rows.filter((r) => r.on && !parseAmount(r.amount)).map((r) => r.key),
  );
  const chosen = rows.filter((r) => r.on && r.name.trim());
  const edit = (key: number, patch: Partial<Row>) =>
    setRows((all) => all.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  async function save() {
    if (!name.trim() || bad.size > 0) return;
    setSaving(true);
    const ingredients = chosen.map((r) => {
      const a = parseAmount(r.amount) ?? { quantity: null, unit: null };
      return {
        name: r.name.trim(),
        quantity: a.quantity,
        unit: a.unit,
        pantry: r.pantry,
      };
    });
    const meal = await saveRecipeMeal(actor, {
      name: name.trim(),
      ingredients,
      photo: recipe.photo,
      url: recipe.url,
    });
    onSaved(meal);
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-end gap-3">
        {photoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={photoUrl}
            alt="The recipe"
            className="size-16 shrink-0 rounded-xl object-cover"
          />
        ) : (
          <span
            aria-hidden
            className="flex size-16 shrink-0 items-center justify-center rounded-xl bg-surface text-3xl"
          >
            📖
          </span>
        )}
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-semibold text-muted">
          Meal name
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={120}
            className={`${input} font-semibold text-foreground`}
          />
        </label>
      </div>
      {similar && (
        <p role="status" className="rounded-xl bg-warn-bg p-3 text-warn-fg">
          You already have a meal called <strong>{similar.name}</strong>. Saving
          adds this one as a new meal.
        </p>
      )}
      <p className="text-sm text-muted">
        Untick anything you don&apos;t want. Pantry items start unticked when
        you add ingredients to Groceries.
      </p>
      <ul className="flex flex-col gap-1.5" aria-label="Ingredients read">
        {rows.map((r) => (
          <li
            key={r.key}
            className={`flex items-center gap-2 rounded-xl bg-surface px-2 py-1 ${r.on ? "" : "opacity-60"}`}
          >
            <input
              type="checkbox"
              checked={r.on}
              onChange={(e) => edit(r.key, { on: e.target.checked })}
              aria-label={`Include ${r.name}`}
              className="size-5 shrink-0 accent-[var(--brand)]"
            />
            <input
              value={r.name}
              onChange={(e) => edit(r.key, { name: e.target.value })}
              aria-label={`Name of ingredient ${r.key + 1}`}
              className="min-h-11 min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 font-semibold focus:border-border"
            />
            <input
              value={r.amount}
              onChange={(e) => edit(r.key, { amount: e.target.value })}
              placeholder="Amount"
              aria-label={`Amount of ${r.name}`}
              aria-invalid={bad.has(r.key)}
              title={
                bad.has(r.key)
                  ? "Try something like 500g, 2 or 1.5 kg"
                  : undefined
              }
              className={`min-h-11 w-20 shrink-0 rounded-lg border bg-background px-2 ${bad.has(r.key) ? "border-danger" : "border-border"}`}
            />
            <button
              type="button"
              aria-pressed={r.pantry}
              onClick={() => edit(r.key, { pantry: !r.pantry })}
              className={`min-h-11 shrink-0 rounded-full border px-3 text-sm font-semibold ${r.pantry ? "border-foreground bg-foreground text-background" : "border-border text-muted"}`}
            >
              Pantry
            </button>
          </li>
        ))}
      </ul>
      {bad.size > 0 && (
        <p role="alert" className="text-sm font-medium text-danger">
          Fix the amounts outlined in red (like 500g, 2 or 1.5 kg), or clear
          them.
        </p>
      )}
      <button
        type="button"
        disabled={saving || !name.trim() || bad.size > 0}
        onClick={() => void save()}
        className={primary}
      >
        {saving
          ? "Saving…"
          : `Save meal with ${chosen.length} ingredient${chosen.length === 1 ? "" : "s"}`}
      </button>
      <button
        type="button"
        onClick={onBack}
        className="min-h-11 self-center font-semibold text-muted underline"
      >
        Start again
      </button>
    </div>
  );
}

// The recipe photo kept on a meal: a thumbnail that opens full size, with replace and remove.
export function RecipePhoto({ meal }: { meal: MealRow }) {
  const url = useProductImageUrl(meal.recipe_image_path ?? null);
  const [full, setFull] = useState(false);
  const [busy, setBusy] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (full) closeRef.current?.focus();
  }, [full]);

  function picked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    void shrinkRecipePhoto(file)
      .then((photo) => setRecipePhoto(meal, photo))
      .finally(() => setBusy(false));
  }

  return (
    <section aria-label="Recipe picture" className="flex flex-col gap-2">
      {meal.recipe_image_path ? (
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setFull(true)}
            className="shrink-0 overflow-hidden rounded-xl bg-surface"
            aria-label="Open the recipe picture"
          >
            {url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={url} alt="" className="size-20 object-cover" />
            ) : (
              <span className="flex size-20 items-center justify-center text-3xl">
                📖
              </span>
            )}
          </button>
          <div className="flex flex-1 flex-wrap gap-2">
            <label className="flex min-h-11 cursor-pointer items-center rounded-xl border border-border px-3 font-semibold">
              {busy ? "Saving…" : "Replace"}
              <input
                type="file"
                accept="image/*"
                onChange={picked}
                className="sr-only"
                aria-label="Replace the recipe picture"
              />
            </label>
            <button
              type="button"
              onClick={() => void removeRecipePhoto(meal)}
              className="min-h-11 rounded-xl border border-border px-3 font-semibold"
            >
              Remove
            </button>
          </div>
        </div>
      ) : (
        <label className="flex min-h-11 cursor-pointer items-center self-start rounded-xl border border-border px-3 font-semibold">
          {busy ? "Saving…" : "📷 Add a recipe picture"}
          <input
            type="file"
            accept="image/*"
            onChange={picked}
            className="sr-only"
            aria-label="Add a recipe picture"
          />
        </label>
      )}
      {full && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Recipe picture"
          className="fixed inset-0 z-[60] flex flex-col bg-black/90"
        >
          <div className="flex justify-end p-2">
            <button
              ref={closeRef}
              type="button"
              onClick={() => setFull(false)}
              aria-label="Close the recipe picture"
              className="flex size-12 items-center justify-center rounded-full bg-white/15 text-2xl text-white"
            >
              ✕
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-auto p-2">
            {url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={url}
                alt="The recipe"
                className="mx-auto w-full max-w-3xl"
              />
            ) : (
              <p className="p-6 text-center text-white">
                The picture will show once there&apos;s a signal.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

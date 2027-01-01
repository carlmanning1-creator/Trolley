"use client";

import { callApi } from "@/lib/api";
import { db } from "@/lib/db";
import { flushUploads, PRODUCT_BUCKET, putLocalImage } from "@/lib/images";
import { resizeImage } from "@/lib/imageResize";
import { addIngredient, createMeal, setIngredientAmount, setPantry, updateMeal } from "@/lib/meals";
import { nowIso, type Actor } from "@/lib/mutations";
import type { MealRow } from "@/lib/types";

// What the recipe reader found, checked by a person before it becomes a meal.
export type RecipeIngredient = { name: string; quantity: number | null; unit: string | null; pantry: boolean };
export type RecipeReading = { name: string | null; ingredients: RecipeIngredient[] };

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function offline(): boolean {
  return typeof navigator !== "undefined" && !navigator.onLine;
}

// A recipe photo kept big enough to read the cooking steps.
export function shrinkRecipePhoto(file: Blob): Promise<Blob> {
  return resizeImage(file, 1600, 0.85);
}

export async function readRecipePhoto(photo: Blob): Promise<RecipeReading> {
  if (offline()) throw new Error("Reading a recipe needs a signal. Try again once you're online.");
  const mediaType = photo.type === "image/webp" ? "image/webp" : photo.type === "image/png" ? "image/png" : "image/jpeg";
  return callApi<RecipeReading>("/api/meals/read-recipe", {
    method: "POST",
    json: { image: { mediaType, data: await toBase64(photo) } },
  });
}

export async function readRecipeLink(url: string): Promise<RecipeReading> {
  if (offline()) throw new Error("Reading a recipe needs a signal. Try again once you're online.");
  return callApi<RecipeReading>("/api/meals/read-recipe", { method: "POST", json: { url } });
}

// Keeps a recipe photo on a meal: shown straight away, uploaded when there's signal.
export async function setRecipePhoto(meal: MealRow, photo: Blob): Promise<void> {
  const ext = photo.type === "image/webp" ? "webp" : "jpg";
  const path = `${meal.household_id}/recipe-${meal.id}-${Date.now()}.${ext}`;
  await putLocalImage(path, photo);
  await db().uploads.put({ path, bucket: PRODUCT_BUCKET, content_type: photo.type || "image/jpeg", queued_at: nowIso() });
  await updateMeal(meal, { recipe_image_path: path });
  void flushUploads();
}

export async function removeRecipePhoto(meal: MealRow): Promise<void> {
  await updateMeal(meal, { recipe_image_path: null });
}

// Saves the checked recipe as a new meal with its ingredients, amounts and pantry marks.
export async function saveRecipeMeal(
  actor: Actor,
  opts: { name: string; ingredients: RecipeIngredient[]; photo: Blob | null; url: string | null },
): Promise<MealRow> {
  const meal = await createMeal(actor, opts.name);
  if (opts.url) await updateMeal(meal, { recipe_url: opts.url });
  if (opts.photo) await setRecipePhoto(meal, opts.photo);
  for (const ing of opts.ingredients) {
    const row = await addIngredient(actor, meal, ing.name);
    if (!row) continue;
    if (ing.quantity !== null) await setIngredientAmount(row, ing.quantity, ing.unit);
    if (ing.pantry) await setPantry(row, true);
  }
  return meal;
}

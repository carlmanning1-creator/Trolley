import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { anthropic } from "@/lib/server/anthropic";
import { admin } from "@/lib/server/auth";
import { serverEnv } from "@/lib/server/env";

// Reads a recipe (a photo, a screenshot, or a web page's text) into a meal name and the
// ingredients to shop for. Cooking steps aren't read: the photo or link is kept on the meal.

export const RECIPE_UNITS = ["g", "kg", "mL", "L", "pack", "can", "tin", "bunch", "bottle", "jar", "bag", "box", "dozen"] as const;

export const RecipeSchema = z.object({
  is_recipe: z.boolean().describe("False if this isn't a recipe with an ingredient list"),
  name: z.string().nullable().describe("The dish's name, short, in sentence case"),
  ingredients: z.array(
    z.object({
      name: z.string().describe("What to buy, as a short shopping-list name, e.g. 'Chicken thighs', 'Leeks', 'Puff pastry'"),
      quantity: z.number().nullable().describe("How much to buy, only when it's a count or a weight/volume in the allowed units"),
      unit: z.enum(RECIPE_UNITS).nullable().describe("Unit for quantity; null for a plain count"),
      pantry: z.boolean().describe("True for things most kitchens already have: salt, pepper, oil, flour, sugar, spices, stock cubes, sauces"),
    }),
  ),
});

export type RecipeReading = z.infer<typeof RecipeSchema>;

const SYSTEM = `You read recipes for an Australian family's shopping list app.
Return the dish name and the ingredients to buy, one entry per thing to buy, in the recipe's order.
- Use plain shopping names (no preparation words like "finely chopped", no brand unless it matters).
- quantity and unit describe how much to buy. Convert only what's exact: "800g chicken thighs" is 800 g, "2 leeks" is 2 with no unit, "400g can diced tomatoes" is 400 g, "2 cans chickpeas" is 2 can. Spoons, cups, pinches, "to taste" and ranges give quantity null.
- Use pack, can, tin, jar, bottle, bag or box only when the recipe names that package. Parts of a package (sheets of pastry, slices, cloves, rashers, sprigs) give quantity null, because the shop sells them in packs of several.
- Merge repeats of the same ingredient. Skip water.
- Ignore the method and any text that isn't part of this recipe.
- If there is no recipe with ingredients, set is_recipe to false and return no ingredients.`;

export type RecipeInput =
  | { kind: "image"; mediaType: "image/jpeg" | "image/png" | "image/webp"; data: string }
  | { kind: "text"; text: string };

export async function readRecipe(input: RecipeInput): Promise<RecipeReading> {
  const content: Anthropic.ContentBlockParam[] =
    input.kind === "image"
      ? [
          { type: "image", source: { type: "base64", media_type: input.mediaType, data: input.data } },
          { type: "text", text: "Read this recipe." },
        ]
      : [{ type: "text", text: `Read this recipe from a web page:\n\n${input.text}` }];

  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await anthropic().messages.parse({
        model: serverEnv.receiptModel(),
        max_tokens: 4000,
        system: SYSTEM,
        messages: [{ role: "user", content }],
        output_config: { format: zodOutputFormat(RecipeSchema) },
      });
      if (response.stop_reason === "refusal") throw new Error("The recipe reader declined this.");
      if (!response.parsed_output) throw new Error("Recipe reading came back in an unexpected shape.");
      return response.parsed_output;
    } catch (err) {
      lastError = err;
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.BadRequestError) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Couldn't read the recipe.");
}

// Each reading costs about a cent; a household can read this many a month.
export const MONTHLY_RECIPE_READS = 100;

export async function recipeUnderCap(householdId: string): Promise<boolean> {
  const { data, error } = await admin().rpc("bump_usage", {
    p_household: householdId,
    p_month: new Date().toISOString().slice(0, 7),
    p_kind: "recipe",
  });
  if (error) {
    console.error("usage counter failed", error);
    return false;
  }
  return (data as number) <= MONTHLY_RECIPE_READS;
}

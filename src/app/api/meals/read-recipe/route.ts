import { z } from "zod";
import { recipeTextFromHtml } from "@/lib/recipeText";
import { getCaller, unauthorised } from "@/lib/server/auth";
import { serverEnv } from "@/lib/server/env";
import { readRecipe, recipeUnderCap, type RecipeInput } from "@/lib/server/recipes";
import { safeFetch, UnsafeUrl } from "@/lib/server/safeFetch";

export const maxDuration = 60;

const Body = z.union([
  z.object({
    image: z.object({
      mediaType: z.enum(["image/jpeg", "image/png", "image/webp"]),
      data: z.string().min(100).max(6_000_000),
    }),
  }),
  z.object({ url: z.string().url().max(2000) }),
]);

// Reads a recipe photo, screenshot or web link into a meal name and ingredients to check.
export async function POST(req: Request) {
  const caller = await getCaller(req);
  if (!caller) return unauthorised();
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "That didn't come through. Try again." }, { status: 400 });

  let input: RecipeInput;
  if ("url" in parsed.data) {
    try {
      const page = await safeFetch(parsed.data.url, {
        maxBytes: 3_000_000,
        timeoutMs: 15_000,
        accept: "text/html,application/xhtml+xml",
        userAgent: serverEnv.offUserAgent(),
      });
      if (!page.type.includes("html")) {
        return Response.json({ error: "That link isn't a web page Trolley can read." }, { status: 422 });
      }
      input = { kind: "text", text: recipeTextFromHtml(page.body.toString("utf8")) };
    } catch (err) {
      const message =
        err instanceof UnsafeUrl
          ? "Only ordinary https recipe links can be read."
          : "Couldn't open that link. Check it, or take a screenshot of the recipe instead.";
      return Response.json({ error: message }, { status: 422 });
    }
  } else {
    input = { kind: "image", mediaType: parsed.data.image.mediaType, data: parsed.data.image.data };
  }

  if (!(await recipeUnderCap(caller.householdId))) {
    return Response.json({ error: "That's all the recipe reading for this month. Add the ingredients by hand for now." }, { status: 429 });
  }

  try {
    const reading = await readRecipe(input);
    if (!reading.is_recipe || reading.ingredients.length === 0) {
      return Response.json({ error: "That doesn't look like a recipe with ingredients." }, { status: 422 });
    }
    return Response.json(reading);
  } catch (err) {
    console.error("recipe reading failed", err);
    return Response.json({ error: "Couldn't read that recipe. Try again, or a clearer photo." }, { status: 502 });
  }
}

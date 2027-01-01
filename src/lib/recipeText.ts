// Turns a recipe web page into short text for the recipe reader. Most recipe sites publish the
// recipe as structured data (schema.org Recipe in JSON-LD): the name and ingredient lines are
// taken from there. Otherwise the page's visible text is used, trimmed.

const MAX_TEXT = 40_000;

type Json = unknown;

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#039;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)));
}

function isRecipe(node: Json): node is { name?: unknown; recipeIngredient?: unknown; ingredients?: unknown } {
  if (!node || typeof node !== "object") return false;
  const type = (node as { "@type"?: unknown })["@type"];
  return type === "Recipe" || (Array.isArray(type) && type.includes("Recipe"));
}

function findRecipe(node: Json, depth = 0): { name?: unknown; recipeIngredient?: unknown; ingredients?: unknown } | null {
  if (depth > 6 || !node || typeof node !== "object") return null;
  if (isRecipe(node)) return node;
  const children = Array.isArray(node) ? node : Object.values(node as Record<string, Json>);
  for (const c of children) {
    const found = findRecipe(c, depth + 1);
    if (found) return found;
  }
  return null;
}

export function recipeFromJsonLd(html: string): { name: string | null; ingredients: string[] } | null {
  const blocks = html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, body] of blocks) {
    let data: Json;
    try {
      data = JSON.parse(body.trim());
    } catch {
      continue;
    }
    const recipe = findRecipe(data);
    if (!recipe) continue;
    const raw = recipe.recipeIngredient ?? recipe.ingredients;
    const ingredients = (Array.isArray(raw) ? raw : [])
      .filter((x): x is string => typeof x === "string")
      .map((x) => decodeEntities(x).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim())
      .filter(Boolean);
    if (ingredients.length === 0) continue;
    const name = typeof recipe.name === "string" ? decodeEntities(recipe.name).trim() || null : null;
    return { name, ingredients };
  }
  return null;
}

export function pageText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|svg|nav|footer|header)[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<br\s*\/?>|<\/(p|li|h\d|div|tr)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim()
    .slice(0, MAX_TEXT);
}

// What the reader is given for a web page.
export function recipeTextFromHtml(html: string): string {
  const structured = recipeFromJsonLd(html);
  if (structured) {
    return `Recipe name: ${structured.name ?? "(not given)"}\nIngredients:\n${structured.ingredients.map((i) => `- ${i}`).join("\n")}`;
  }
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  return `${title ? `Page title: ${decodeEntities(title).trim()}\n\n` : ""}${pageText(html)}`;
}

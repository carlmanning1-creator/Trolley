import { looksLikeSameThing, sameThingKey } from "@/lib/duplicates";
import type { ProductRow } from "@/lib/types";

// How much a product is used: times ticked or bought, and meals it's in.
export type ProductUse = { bought: number; meals: number };

// Which product of a group keeps its name: a staple first, then the most used, then the oldest.
export function keeperOrder(products: ProductRow[], uses: Map<string, ProductUse>): ProductRow[] {
  const score = (p: ProductRow) => {
    const u = uses.get(p.id);
    return (u?.bought ?? 0) + (u?.meals ?? 0);
  };
  return [...products].sort(
    (a, b) =>
      Number(b.is_staple) - Number(a.is_staple) || score(b) - score(a) || a.created_at.localeCompare(b.created_at),
  );
}

function markedDifferent(a: ProductRow, b: ProductRow): boolean {
  return Boolean(a.distinct_from?.includes(b.id) || b.distinct_from?.includes(a.id));
}

// Products that look like the same thing, grouped (by the list's double-up rules), best keeper
// first. Pairs someone said are different are never joined.
export function findProductDuplicates(all: Iterable<ProductRow>, uses: Map<string, ProductUse>): ProductRow[][] {
  const products = [...all].filter((p) => !p.deleted_at && p.name.trim());
  const parent = new Map(products.map((p) => [p.id, p.id]));
  const root = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    return r;
  };
  const keys = products.map((p) => sameThingKey(p.name));
  for (let i = 0; i < products.length; i++) {
    for (let j = i + 1; j < products.length; j++) {
      const a = products[i];
      const b = products[j];
      if (markedDifferent(a, b)) continue;
      if (keys[i] === keys[j] || looksLikeSameThing(a.name, b.name)) parent.set(root(a.id), root(b.id));
    }
  }
  const groups = new Map<string, ProductRow[]>();
  for (const p of products) groups.set(root(p.id), [...(groups.get(root(p.id)) ?? []), p]);
  return [...groups.values()]
    .filter((g) => g.length > 1)
    .map((g) => keeperOrder(g, uses))
    .sort((a, b) => a[0].name.localeCompare(b[0].name));
}

export function usageText(u: ProductUse | undefined, staple: boolean): string {
  const parts = [];
  if (staple) parts.push("⭐");
  if (u?.bought) parts.push(`bought ${u.bought}×`);
  if (u?.meals) parts.push(`in ${u.meals} meal${u.meals === 1 ? "" : "s"}`);
  return parts.join(" ") || "not used yet";
}

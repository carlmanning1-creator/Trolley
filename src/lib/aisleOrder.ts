// Someone's own aisle order on top of the usual one (the store's learned order, or the
// household's). Aisles they've placed come in their order; any they haven't (a new aisle,
// say) keep their usual place relative to the rest.

import type { AisleRow } from "@/lib/types";

export function applyOwnOrder(usual: AisleRow[], own: string[] | undefined): AisleRow[] {
  if (!own?.length) return usual;
  const rank = new Map(own.map((id, i) => [id, i]));
  const placed = usual.filter((a) => rank.has(a.id)).sort((a, b) => rank.get(a.id)! - rank.get(b.id)!);
  // Unplaced aisles go back in after the placed aisle that came before them in the usual order.
  const out: AisleRow[] = [];
  const unplacedAfter = new Map<string | null, AisleRow[]>();
  let lastPlaced: string | null = null;
  for (const a of usual) {
    if (rank.has(a.id)) lastPlaced = a.id;
    else unplacedAfter.set(lastPlaced, [...(unplacedAfter.get(lastPlaced) ?? []), a]);
  }
  out.push(...(unplacedAfter.get(null) ?? []));
  for (const a of placed) out.push(a, ...(unplacedAfter.get(a.id) ?? []));
  return out;
}

// Moves one aisle up or down in a full order, returning the new list of ids.
export function moveAisleId(order: string[], id: string, dir: -1 | 1): string[] {
  const i = order.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= order.length) return order;
  const next = [...order];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

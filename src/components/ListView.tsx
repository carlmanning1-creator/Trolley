"use client";

import { useMemo, useState } from "react";
import { ItemRow } from "@/components/ItemRow";
import { findDuplicates } from "@/lib/duplicates";
import { groupItems } from "@/lib/grouping";
import { clearTicked, deleteItem, restoreItems, setChecked, type Actor } from "@/lib/mutations";
import { notify } from "@/lib/notices";
import type { AisleRow, ListItemRow, ListRow, ProductRow, ProfileRow } from "@/lib/types";

export function ListView({
  actor,
  list,
  items,
  aisles,
  products,
  profiles,
  highlightIds,
  large = false,
  shopping = false,
  swipe = true,
  tapToTick = false,
  columns = 1,
  searching = false,
  onEdit,
  onDuplicates,
}: {
  actor: Actor;
  list: ListRow;
  items: ListItemRow[];
  aisles: AisleRow[];
  products: Map<string, ProductRow>;
  profiles: Map<string, ProfileRow>;
  highlightIds?: Set<string>;
  large?: boolean;
  shopping?: boolean; // bigger ticks while at the shops
  swipe?: boolean; // swipe to tick or delete
  tapToTick?: boolean; // a tap anywhere on an item ticks it
  columns?: 1 | 2 | 3;
  searching?: boolean; // showing search results: ticked matches open, and a "nothing matches" message
  onEdit: (item: ListItemRow) => void;
  onDuplicates?: (ids: string[]) => void;
}) {
  const [showTicked, setShowTicked] = useState(false);
  // Aisles folded away for now. Everything starts open each time the list is shown.
  const [folded, setFolded] = useState<Set<string>>(() => new Set());
  const toggleFolded = (key: string) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  const groups = useMemo(() => groupItems(items, aisles, list.use_aisles), [items, aisles, list.use_aisles]);
  const ticked = useMemo(
    () => items.filter((i) => i.checked).sort((a, b) => (b.checked_at ?? "").localeCompare(a.checked_at ?? "")),
    [items],
  );
  const aisleById = useMemo(() => new Map(aisles.map((a) => [a.id, a])), [aisles]);
  const duplicates = useMemo(() => findDuplicates(items), [items]);

  const row = (item: ListItemRow) => (
    <ItemRow
      key={item.id}
      item={item}
      product={item.product_id ? products.get(item.product_id) : undefined}
      aisle={item.aisle_id ? aisleById.get(item.aisle_id) : undefined}
      addedBy={item.added_by && item.added_by !== actor.userId ? profiles.get(item.added_by) : undefined}
      highlight={highlightIds?.has(item.id)}
      large={large}
      shopping={shopping}
      swipe={swipe}
      tapToTick={tapToTick}
      duplicate={duplicates.has(item.id)}
      onToggle={() => void setChecked(actor, item, !item.checked)}
      onEdit={() => onEdit(item)}
      onDelete={async () => {
        await deleteItem(actor, item);
        notify(`Deleted ${item.name}`, { label: "Undo", run: () => restoreItems(actor, [item.id]) });
      }}
      onDuplicate={onDuplicates ? () => onDuplicates(duplicates.get(item.id) ?? []) : undefined}
    />
  );

  const columnClass = columns === 3 ? "lg:columns-3" : columns === 2 ? "lg:columns-2" : "";

  return (
    <div className="flex flex-col gap-6">
      {groups.length === 0 && (
        <p className={`py-10 text-center text-muted ${large ? "text-2xl" : "text-lg"}`}>
          {searching
            ? ticked.length
              ? "Only in the trolley:"
              : "Nothing on this list matches."
            : ticked.length
              ? "Everything's in the trolley."
              : "Nothing on this list yet."}
        </p>
      )}

      <div className={`${columnClass} gap-6`}>
        {groups.map((g) => (
          <section key={g.key} aria-label={g.title || list.name} className="mb-5 break-inside-avoid">
            {g.title && (
              <h3 className={`mb-2 font-semibold text-muted ${large ? "text-2xl" : "text-sm uppercase tracking-wide"}`}>
                <button
                  type="button"
                  aria-expanded={!folded.has(g.key)}
                  onClick={() => toggleFolded(g.key)}
                  className="flex min-h-11 w-full items-center gap-2 text-left"
                >
                  <span aria-hidden>{g.icon}</span>
                  <span className="flex-1">
                    {g.title}
                    {folded.has(g.key) && <span className="ml-1.5 normal-case tracking-normal">({g.items.length})</span>}
                  </span>
                  <span aria-hidden>{folded.has(g.key) ? "▸" : "▾"}</span>
                </button>
              </h3>
            )}
            {!folded.has(g.key) && <ul className="flex flex-col gap-1.5">{g.items.map(row)}</ul>}
          </section>
        ))}
      </div>

      {ticked.length > 0 && (
        <section aria-label="In the trolley" className="rounded-2xl bg-surface-2/60 p-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={showTicked}
              onClick={() => setShowTicked((s) => !s)}
              className={`flex min-h-11 flex-1 items-center gap-2 px-2 text-left font-semibold ${large ? "text-xl" : ""}`}
            >
              <span aria-hidden>{showTicked ? "▾" : "▸"}</span>
              In the trolley ({ticked.length})
            </button>
            <button
              type="button"
              onClick={async () => {
                const ids = await clearTicked(actor, list.id);
                if (ids.length) {
                  notify(`Cleared ${ids.length} item${ids.length === 1 ? "" : "s"}`, { label: "Undo", run: () => restoreItems(actor, ids) });
                }
              }}
              className="min-h-11 rounded-xl px-3 font-medium text-brand-strong hover:bg-surface"
            >
              Clear ticked items
            </button>
          </div>
          {(showTicked || searching) && <ul className="mt-2 flex flex-col gap-1.5">{ticked.map(row)}</ul>}
        </section>
      )}
    </div>
  );
}

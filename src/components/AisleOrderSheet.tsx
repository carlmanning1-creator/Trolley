"use client";

import { useState } from "react";
import { Sheet } from "@/components/Sheet";
import { applyOwnOrder, moveAisleId } from "@/lib/aisleOrder";
import { useOwnAisleOrders, useStoreAisleOrder } from "@/lib/hooks";
import { setOwnAisleOrder, type Actor } from "@/lib/mutations";
import { STORE_NAMES } from "@/lib/storeOrder";
import type { AisleOrderStore, AisleRow } from "@/lib/types";

export const ORDER_STORES: AisleOrderStore[] = ["everyday", "coles", "woolworths", "aldi", "other"];
export const orderStoreName = (s: AisleOrderStore) => (s === "everyday" ? "Everyday" : STORE_NAMES[s]);

// Your own aisle order for one store (or for everyday use). It starts from what you'd see
// anyway (the store's learned order, else the household's); each move is saved for you alone.
export function AisleOrderSheet({
  store,
  actor,
  aisles,
  onClose,
}: {
  store: AisleOrderStore | null;
  actor: Actor;
  aisles: AisleRow[]; // the household's order
  onClose: () => void;
}) {
  return (
    <Sheet open={store !== null} onClose={onClose} title={store ? `My aisle order: ${orderStoreName(store)}` : ""}>
      {store && <Editor key={store} store={store} actor={actor} aisles={aisles} onClose={onClose} />}
    </Sheet>
  );
}

function Editor({ store, actor, aisles, onClose }: { store: AisleOrderStore; actor: Actor; aisles: AisleRow[]; onClose: () => void }) {
  const learned = useStoreAisleOrder(store === "everyday" ? null : store, aisles);
  const usual = learned ?? aisles;
  const own = useOwnAisleOrders(actor.userId).get(store);
  // Taps build on each other straight away, without waiting for the last one to save.
  const [local, setLocal] = useState<string[] | null>(null);
  const shown = applyOwnOrder(usual, local ?? own);
  const ids = shown.map((a) => a.id);
  const custom = Boolean((local ?? own)?.length);
  const move = (id: string, dir: -1 | 1) => {
    const next = moveAisleId(ids, id, dir);
    setLocal(next);
    void setOwnAisleOrder(actor, store, next);
  };
  const usualName = learned ? `the order Trolley learned at ${orderStoreName(store)}` : "the household's order";

  return (
    <div className="flex flex-col gap-4">
      <p className="text-muted">
        {custom ? "Your own order, just for you." : `Starts from ${usualName}.`} Others keep theirs, and ticks still sync live.
      </p>
      <ol className="flex flex-col gap-1.5" data-testid="own-aisle-order">
        {shown.map((a, i) => (
          <li key={a.id} className="flex items-center gap-2 rounded-xl bg-surface-2/70 py-1 pr-1 pl-3">
            <span className="w-6 text-sm font-bold text-muted">{i + 1}</span>
            <span className="min-w-0 flex-1 font-semibold">
              <span aria-hidden className="mr-1.5">
                {a.icon}
              </span>
              {a.name}
            </span>
            <button
              type="button"
              aria-label={`Move ${a.name} up`}
              disabled={i === 0}
              onClick={() => move(a.id, -1)}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-surface text-lg disabled:opacity-30"
            >
              ↑
            </button>
            <button
              type="button"
              aria-label={`Move ${a.name} down`}
              disabled={i === shown.length - 1}
              onClick={() => move(a.id, 1)}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-border bg-surface text-lg disabled:opacity-30"
            >
              ↓
            </button>
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <button
          type="button"
          disabled={!custom}
          onClick={() => {
            setLocal([]);
            void setOwnAisleOrder(actor, store, []);
          }}
          className="min-h-12 flex-1 rounded-2xl border border-border px-3 font-semibold disabled:opacity-40"
        >
          {learned ? "Reset to learned order" : "Reset to household order"}
        </button>
        <button type="button" onClick={onClose} className="min-h-12 flex-1 rounded-2xl bg-brand px-3 font-semibold text-brand-contrast">
          Done
        </button>
      </div>
    </div>
  );
}

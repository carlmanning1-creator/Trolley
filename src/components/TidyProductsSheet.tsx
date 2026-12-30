"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useMemo, useState } from "react";
import { Sheet } from "@/components/Sheet";
import { db } from "@/lib/db";
import { useMealIngredients, useProducts } from "@/lib/hooks";
import { markProductsDifferent, mergeProducts } from "@/lib/mutations";
import { findProductDuplicates, keeperOrder, usageText, type ProductUse } from "@/lib/productMerge";
import type { ProductRow } from "@/lib/types";

const btn = "min-h-11 flex-1 rounded-xl border border-border bg-surface px-3 font-semibold disabled:opacity-40";
const primary = "min-h-11 flex-1 rounded-xl bg-brand px-3 font-bold text-brand-contrast disabled:opacity-40";

function useProductUses(): Map<string, ProductUse> {
  const purchases = useLiveQuery(() => db().purchases.toArray(), []);
  const ingredients = useMealIngredients();
  return useMemo(() => {
    const uses = new Map<string, ProductUse>();
    const get = (id: string) => uses.get(id) ?? uses.set(id, { bought: 0, meals: 0 }).get(id)!;
    for (const p of purchases ?? []) if (!p.deleted_at && p.product_id) get(p.product_id).bought++;
    const inMeal = new Set<string>();
    for (const i of ingredients) {
      if (i.deleted_at || !i.product_id || inMeal.has(`${i.product_id}:${i.meal_id}`)) continue;
      inMeal.add(`${i.product_id}:${i.meal_id}`);
      get(i.product_id).meals++;
    }
    return uses;
  }, [purchases, ingredients]);
}

// Settings, Tidy up products: products that look like the same thing, to merge or mark as
// different, plus merging any products by hand. Anyone in the household can use it.
export function TidyProductsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [mode, setMode] = useState<"suggested" | "any">("suggested");
  const close = () => {
    setMode("suggested");
    onClose();
  };
  return (
    <Sheet open={open} onClose={close} title={mode === "any" ? "Merge products" : "Tidy up products"}>
      {open && (mode === "any" ? <MergeAny onBack={() => setMode("suggested")} /> : <Suggested onAny={() => setMode("any")} />)}
    </Sheet>
  );
}

function Suggested({ onAny }: { onAny: () => void }) {
  const products = useProducts();
  const uses = useProductUses();
  const groups = useMemo(() => findProductDuplicates(products.values(), uses), [products, uses]);

  return (
    <div className="flex flex-col gap-3">
      <p className="text-muted">
        These look like the same thing. Merging keeps the name you pick and moves everything to it: items on lists,
        history, meals and staples.
      </p>
      {groups.length === 0 && (
        <p className="rounded-xl bg-surface p-4 font-medium" role="status">
          Nothing to tidy. Every product looks different.
        </p>
      )}
      {groups.map((g) => (
        <GroupCard key={g.map((p) => p.id).join(":")} group={g} uses={uses} />
      ))}
      <button type="button" onClick={onAny} className="min-h-12 rounded-xl border border-border bg-surface px-4 font-semibold">
        🔍 Merge any two products…
      </button>
    </div>
  );
}

function KeepChoice({
  products,
  uses,
  keep,
  onKeep,
  name,
}: {
  products: ProductRow[];
  uses: Map<string, ProductUse>;
  keep: string;
  onKeep: (id: string) => void;
  name: string;
}) {
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="mb-1 text-sm font-semibold text-muted">Keep which name?</legend>
      {products.map((p) => (
        <label
          key={p.id}
          className={`flex min-h-11 items-center gap-3 rounded-xl border px-3 ${keep === p.id ? "border-brand bg-brand/10" : "border-border"}`}
        >
          <input type="radio" name={name} checked={keep === p.id} onChange={() => onKeep(p.id)} className="size-5 accent-brand" />
          <span className="flex-1 font-semibold">{p.name}</span>
          <span className="text-sm text-muted">{usageText(uses.get(p.id), p.is_staple)}</span>
        </label>
      ))}
    </fieldset>
  );
}

function GroupCard({ group, uses }: { group: ProductRow[]; uses: Map<string, ProductUse> }) {
  const [keep, setKeep] = useState(group[0].id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keeper = group.find((p) => p.id === keep) ?? group[0];

  const merge = async () => {
    setBusy(true);
    setError(null);
    const r = await mergeProducts(keeper.id, group.filter((p) => p.id !== keeper.id).map((p) => p.id));
    if (!r.ok) setError(r.message);
    setBusy(false);
  };

  return (
    <section aria-label={group.map((p) => p.name).join(" or ")} data-testid="tidy-group" className="flex flex-col gap-2 rounded-2xl bg-surface p-3">
      <KeepChoice products={group} uses={uses} keep={keeper.id} onKeep={setKeep} name={`keep-${group[0].id}`} />
      {error && (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <button type="button" disabled={busy} onClick={() => void markProductsDifferent(group)} className={btn}>
          They&apos;re different
        </button>
        <button type="button" disabled={busy} onClick={() => void merge()} className={primary}>
          {busy ? "Merging…" : "Merge"}
        </button>
      </div>
    </section>
  );
}

function MergeAny({ onBack }: { onBack: () => void }) {
  const products = useProducts();
  const uses = useProductUses();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [keep, setKeep] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null);

  const live = [...products.values()].filter((p) => !p.deleted_at);
  const pickedRows = keeperOrder(
    picked.map((id) => products.get(id)).filter((p): p is ProductRow => Boolean(p && !p.deleted_at)),
    uses,
  );
  const q = query.trim().toLowerCase();
  const matches = q
    ? live
        .filter((p) => p.name.toLowerCase().includes(q) && !picked.includes(p.id))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 30)
    : [];
  const keeper = pickedRows.find((p) => p.id === keep) ?? pickedRows[0];

  const toggle = (id: string) => {
    setMessage(null);
    setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  };

  const merge = async () => {
    if (!keeper) return;
    setBusy(true);
    const r = await mergeProducts(keeper.id, pickedRows.filter((p) => p.id !== keeper.id).map((p) => p.id));
    setBusy(false);
    if (!r.ok) return setMessage({ text: r.message, error: true });
    setMessage({ text: `Merged into "${keeper.name}".`, error: false });
    setPicked([]);
    setKeep(null);
    setQuery("");
  };

  const row = (p: ProductRow, on: boolean) => (
    <li key={p.id}>
      <label className={`flex min-h-12 items-center gap-3 rounded-xl border bg-surface px-3 ${on ? "border-brand" : "border-transparent"}`}>
        <input type="checkbox" checked={on} onChange={() => toggle(p.id)} className="size-5 accent-brand" />
        <span className="flex-1 font-semibold">{p.name}</span>
        <span className="text-sm text-muted">{usageText(uses.get(p.id), p.is_staple)}</span>
      </label>
    </li>
  );

  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={onBack} className="min-h-11 self-start rounded-full border border-border px-4 font-semibold">
        ← Suggestions
      </button>
      <p className="text-muted">Pick two or more products that are the same thing, then choose the name to keep.</p>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search products"
        aria-label="Search products"
        autoComplete="off"
        className="min-h-12 rounded-2xl border-2 border-brand bg-surface px-4 text-lg"
      />
      {pickedRows.length > 0 && <ul className="flex flex-col gap-1" aria-label="Picked">{pickedRows.map((p) => row(p, true))}</ul>}
      {q && matches.length === 0 && <p className="text-muted">No other products match.</p>}
      {matches.length > 0 && <ul className="flex flex-col gap-1" aria-label="Products">{matches.map((p) => row(p, false))}</ul>}
      {message && (
        <p role={message.error ? "alert" : "status"} className={`font-medium ${message.error ? "text-danger" : "text-brand"}`}>
          {message.text}
        </p>
      )}
      {pickedRows.length >= 2 && keeper && (
        <div className="flex flex-col gap-2 rounded-2xl bg-surface p-3">
          <KeepChoice products={pickedRows} uses={uses} keep={keeper.id} onKeep={setKeep} name="keep-any" />
          <button type="button" disabled={busy} onClick={() => void merge()} className={`${primary} min-h-12`}>
            {busy ? "Merging…" : `Merge into "${keeper.name}"`}
          </button>
        </div>
      )}
    </div>
  );
}

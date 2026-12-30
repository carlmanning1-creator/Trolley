// Every change people make. Each one writes to the device first (instant, works offline)
// and queues the change for the server.

import { db } from "@/lib/db";
import { aisleForName } from "@/lib/keywords";
import { parseItem } from "@/lib/parse";
import { patchLocal, pull, saveLocal } from "@/lib/sync";
import { supabase } from "@/lib/supabase";
import { isActive } from "@/lib/trips";
import type {
  AisleOrderRow,
  AisleOrderStore,
  AisleRow,
  ItemEventKind,
  ItemEventRow,
  ListItemRow,
  ListRow,
  ProductRow,
  ProfileRow,
  PurchaseRow,
} from "@/lib/types";

export const nowIso = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

export type Actor = { userId: string; householdId: string };

// History: what happened to an item, who did it and when. Queued like any other change,
// so it's recorded even with no signal.
async function logEvent(actor: Actor, item: ListItemRow, kind: ItemEventKind, at: string) {
  const event: ItemEventRow = {
    id: newId(),
    household_id: actor.householdId,
    list_id: item.list_id,
    list_item_id: item.id,
    product_id: item.product_id,
    name: item.name,
    kind,
    actor: actor.userId,
    at,
    created_at: at,
    updated_at: at,
  };
  await saveLocal("item_events", event);
}

export function normaliseName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

// ---------------------------------------------------------------------------
// Products (the household catalogue)
// ---------------------------------------------------------------------------

export async function findProductByName(name: string): Promise<ProductRow | undefined> {
  const key = normaliseName(name);
  if (!key) return undefined;
  const matches = await db()
    .products.filter((p) => !p.deleted_at && normaliseName(p.name) === key)
    .toArray();
  // If two phones created the same product offline, prefer the one with a picture, then the oldest.
  return matches.sort(
    (a, b) =>
      Number(Boolean(b.image_path)) - Number(Boolean(a.image_path)) ||
      a.created_at.localeCompare(b.created_at),
  )[0];
}

export async function aisleIdByName(name: string | null): Promise<string | null> {
  if (!name) return null;
  const aisle = await db()
    .aisles.filter((a) => !a.deleted_at && a.name.toLowerCase() === name.toLowerCase())
    .first();
  return aisle?.id ?? null;
}

export async function createProduct(
  actor: Actor,
  fields: Partial<ProductRow> & { name: string },
): Promise<ProductRow> {
  const t = nowIso();
  const aisleId =
    fields.aisle_id !== undefined ? fields.aisle_id : await aisleIdByName(aisleForName(fields.name));
  const product: ProductRow = {
    id: newId(),
    household_id: actor.householdId,
    barcode: null,
    image_path: null,
    image_source: "none",
    off_code: null,
    is_staple: false,
    default_quantity: null,
    default_unit: null,
    times_bought: 0,
    last_bought_at: null,
    deleted_at: null,
    created_at: t,
    updated_at: t,
    ...fields,
    aisle_id: aisleId,
  };
  await saveLocal("products", product);
  return product;
}

export async function updateProduct(product: ProductRow, patch: Partial<ProductRow>): Promise<ProductRow> {
  const next = await patchLocal<ProductRow>("products", product.id, { ...patch, updated_at: nowIso() });
  return next ?? { ...product, ...patch };
}

// ---------------------------------------------------------------------------
// List items
// ---------------------------------------------------------------------------

export type AddResult = { item: ListItemRow; product: ProductRow; status: "added" | "already" | "restored" };

// Adds typed text ("2 milk") or a known product to a list.
// If it's already on the list it isn't doubled up; if it was already ticked, it comes back.
export async function addItem(
  actor: Actor,
  listId: string,
  input: { text?: string; product?: ProductRow; quantity?: number | null; unit?: string | null; neededSoon?: boolean },
): Promise<AddResult | null> {
  const parsed = input.text ? parseItem(input.text) : null;
  const name = input.product?.name ?? parsed?.name ?? "";
  if (!name) return null;
  const quantity = input.quantity ?? parsed?.quantity ?? input.product?.default_quantity ?? null;
  const unit = input.unit ?? parsed?.unit ?? input.product?.default_unit ?? null;

  const product = input.product ?? (await findProductByName(name)) ?? (await createProduct(actor, { name }));

  const existing = await db()
    .list_items.where("list_id")
    .equals(listId)
    .filter((i) => !i.deleted_at && i.product_id === product.id)
    .first();

  const t = nowIso();
  if (existing && !existing.checked) {
    // Already on the list: adding it again as needed soon flags the one that's there.
    if (input.neededSoon && !existing.needed_soon) await setNeededSoon(actor, existing, true);
    return { item: existing, product, status: "already" };
  }
  if (existing && existing.checked) {
    const restored = await patchLocal<ListItemRow>("list_items", existing.id, (cur) => ({
      checked: false,
      checked_by: null,
      checked_at: null,
      check_changed_at: t,
      quantity: quantity ?? cur.quantity,
      unit: unit ?? cur.unit,
      added_by: actor.userId,
      needed_soon: Boolean(input.neededSoon),
      updated_at: t,
    }));
    await logEvent(actor, restored ?? existing, "readded", t);
    if (input.neededSoon) await logEvent(actor, restored ?? existing, "flagged", t);
    return { item: restored ?? existing, product, status: "restored" };
  }

  const item: ListItemRow = {
    id: newId(),
    household_id: actor.householdId,
    list_id: listId,
    product_id: product.id,
    aisle_id: product.aisle_id,
    name: product.name,
    quantity,
    unit,
    note: null,
    link: null,
    distinct_from: [],
    needed_soon: Boolean(input.neededSoon),
    added_by: actor.userId,
    checked: false,
    checked_by: null,
    checked_at: null,
    check_changed_at: null,
    created_at: t,
    updated_at: t,
    deleted_at: null,
  };
  await saveLocal("list_items", item);
  await logEvent(actor, item, "added", t);
  if (item.needed_soon) await logEvent(actor, item, "flagged", t);
  return { item, product, status: "added" };
}

// An untick this soon after the tick is taken as a correction, so the purchase is taken back.
const UNTICK_UNDOES_WITHIN_MS = 24 * 60 * 60 * 1000;

// Ticking only touches the tick fields, so it never overwrites someone else's edit to the name
// or note. The server keeps whichever tick or untick happened last. Each tick is also kept as
// a purchase, which is what Running low learns from.
export async function setChecked(actor: Actor, item: ListItemRow, checked: boolean): Promise<void> {
  const t = nowIso();
  await patchLocal<ListItemRow>("list_items", item.id, {
    checked,
    checked_by: checked ? actor.userId : null,
    checked_at: checked ? t : null,
    check_changed_at: t,
  });
  if (checked) await recordPurchase(actor, item, t);
  else await takeBackPurchase(item.id, t);
  await logEvent(actor, item, checked ? "ticked" : "unticked", t);
}

async function recordPurchase(actor: Actor, item: ListItemRow, at: string) {
  if (!item.product_id) return;
  const trips = await db().shopping_sessions.where("list_id").equals(item.list_id).toArray();
  const trip = trips.find((s) => isActive(s));
  const purchase: PurchaseRow = {
    id: newId(),
    household_id: actor.householdId,
    product_id: item.product_id,
    list_item_id: item.id,
    list_id: item.list_id,
    session_id: trip?.id ?? null,
    bought_by: actor.userId,
    bought_at: at,
    created_at: at,
    updated_at: at,
    deleted_at: null,
  };
  await saveLocal("purchases", purchase);
}

async function takeBackPurchase(listItemId: string, at: string) {
  const since = Date.parse(at) - UNTICK_UNDOES_WITHIN_MS;
  const recent = await db()
    .purchases.where("list_item_id")
    .equals(listItemId)
    .filter((p) => !p.deleted_at && Date.parse(p.bought_at) >= since)
    .toArray();
  for (const p of recent) await patchLocal<PurchaseRow>("purchases", p.id, { deleted_at: at, updated_at: at });
}

// Returns the item's product when a rename moved it to a different one, so the caller can
// look for that product's picture and aisle.
export async function updateItem(
  actor: Actor,
  item: ListItemRow,
  patch: Partial<Pick<ListItemRow, "name" | "quantity" | "unit" | "note" | "link" | "aisle_id">>,
): Promise<ProductRow | null> {
  let relinked: ProductRow | null = null;
  if (patch.name !== undefined && normaliseName(patch.name) !== normaliseName(item.name)) {
    // A new name is a different thing ("Milk" to "Oat milk"): point the item at the product
    // with that name, creating it if needed. The old product and its photo are left alone.
    const byName = await findProductByName(patch.name);
    relinked =
      byName ??
      (await createProduct(actor, {
        name: patch.name.trim(),
        ...(aisleForName(patch.name) ? {} : { aisle_id: patch.aisle_id ?? item.aisle_id }),
      }));
    patch = {
      ...patch,
      aisle_id: patch.aisle_id !== undefined && patch.aisle_id !== item.aisle_id ? patch.aisle_id : (relinked.aisle_id ?? item.aisle_id),
    };
    await patchLocal<ListItemRow>("list_items", item.id, { ...patch, product_id: relinked.id, updated_at: nowIso() });
    // An aisle picked in the same edit teaches the new product too.
    if (patch.aisle_id && relinked.aisle_id !== patch.aisle_id) {
      relinked = await updateProduct(relinked, { aisle_id: patch.aisle_id });
    }
    return relinked;
  }
  await patchLocal<ListItemRow>("list_items", item.id, { ...patch, updated_at: nowIso() });
  // Moving an item to another aisle teaches the catalogue, so it lands there next time.
  if (patch.aisle_id !== undefined && item.product_id) {
    const product = await db().products.get(item.product_id);
    if (product && product.aisle_id !== patch.aisle_id) {
      await updateProduct(product, { aisle_id: patch.aisle_id });
      // Other items for the same product follow along.
      const siblings = await db()
        .list_items.where("product_id")
        .equals(product.id)
        .filter((i) => !i.deleted_at && i.id !== item.id && i.aisle_id !== patch.aisle_id)
        .toArray();
      const t = nowIso();
      for (const s of siblings) {
        await patchLocal<ListItemRow>("list_items", s.id, { aisle_id: patch.aisle_id ?? null, updated_at: t });
      }
    }
  }
  return null;
}

// "Needed soon": grab it next time anyone is at the shops.
export async function setNeededSoon(actor: Actor, item: ListItemRow, on: boolean): Promise<void> {
  const t = nowIso();
  await patchLocal<ListItemRow>("list_items", item.id, { needed_soon: on, updated_at: t });
  await logEvent(actor, item, on ? "flagged" : "unflagged", t);
}

export async function deleteItem(actor: Actor, item: ListItemRow): Promise<void> {
  const t = nowIso();
  await patchLocal<ListItemRow>("list_items", item.id, { deleted_at: t, updated_at: t });
  await logEvent(actor, item, "deleted", t);
}

// Returns the ids it cleared, so the caller can offer Undo.
export async function clearTicked(actor: Actor, listId: string): Promise<string[]> {
  const t = nowIso();
  const ticked = await db()
    .list_items.where("list_id")
    .equals(listId)
    .filter((i) => !i.deleted_at && i.checked)
    .toArray();
  const cleared: string[] = [];
  for (const i of ticked) {
    // Re-check at write time: someone may have unticked it a moment ago.
    const next = await patchLocal<ListItemRow>("list_items", i.id, (cur) =>
      cur.checked && !cur.deleted_at ? { deleted_at: t, updated_at: t } : null,
    );
    if (next?.deleted_at === t) {
      cleared.push(i.id);
      await logEvent(actor, next, "cleared", t);
    }
  }
  return cleared;
}

// Undo for a delete or a clear: brings the items back as they were.
export async function restoreItems(actor: Actor, ids: string[]): Promise<void> {
  const t = nowIso();
  for (const id of ids) {
    const before = await db().list_items.get(id);
    if (!before?.deleted_at) continue;
    const next = await patchLocal<ListItemRow>("list_items", id, (cur) =>
      cur.deleted_at ? { deleted_at: null, updated_at: t } : null,
    );
    if (next) await logEvent(actor, next, "restored", t);
  }
}

// ---------------------------------------------------------------------------
// Lists
// ---------------------------------------------------------------------------

export async function addList(actor: Actor, name: string, icon = "📝"): Promise<ListRow> {
  const lists = await db().lists.filter((l) => !l.deleted_at).toArray();
  const t = nowIso();
  const list: ListRow = {
    id: newId(),
    household_id: actor.householdId,
    name: name.trim(),
    icon,
    sort_order: Math.max(0, ...lists.map((l) => l.sort_order)) + 1,
    use_aisles: false,
    created_at: t,
    updated_at: t,
    deleted_at: null,
  };
  await saveLocal("lists", list);
  return list;
}

export async function updateList(list: ListRow, patch: Partial<Pick<ListRow, "name" | "icon" | "use_aisles">>) {
  await patchLocal<ListRow>("lists", list.id, { ...patch, updated_at: nowIso() });
}

export async function deleteList(list: ListRow) {
  const t = nowIso();
  await patchLocal<ListRow>("lists", list.id, { deleted_at: t, updated_at: t });
}

// Moves a list or aisle one place up (-1) or down (+1) by swapping sort order with its neighbour.
async function move<T extends ListRow | AisleRow>(table: "lists" | "aisles", rows: T[], id: string, dir: -1 | 1) {
  const sorted = [...rows].sort((a, b) => a.sort_order - b.sort_order);
  const i = sorted.findIndex((r) => r.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= sorted.length) return;
  const t = nowIso();
  // Renumber everything so equal sort orders can't get stuck.
  const reordered = [...sorted];
  [reordered[i], reordered[j]] = [reordered[j], reordered[i]];
  for (const [idx, r] of reordered.entries()) {
    if (r.sort_order !== idx + 1) await patchLocal<T>(table, r.id, { sort_order: idx + 1, updated_at: t } as Partial<T>);
  }
}

export async function moveList(id: string, dir: -1 | 1) {
  const lists = await db().lists.filter((l) => !l.deleted_at).toArray();
  await move("lists", lists, id, dir);
}

// ---------------------------------------------------------------------------
// Aisles
// ---------------------------------------------------------------------------

export async function renameAisle(aisle: AisleRow, name: string) {
  await patchLocal<AisleRow>("aisles", aisle.id, { name: name.trim(), updated_at: nowIso() });
}

export async function moveAisle(id: string, dir: -1 | 1) {
  const aisles = await db().aisles.filter((a) => !a.deleted_at).toArray();
  await move("aisles", aisles, id, dir);
}

// ---------------------------------------------------------------------------
// Your own aisle order (for everyday use, or one store). An empty list means none of your own.
// ---------------------------------------------------------------------------

export async function setOwnAisleOrder(actor: Actor, store: AisleOrderStore, aisleIds: string[]) {
  const id = `${actor.userId}:${store}`;
  const t = nowIso();
  const existing = await db().aisle_orders.get(id);
  if (existing) {
    await patchLocal<AisleOrderRow>("aisle_orders", id, { aisle_ids: aisleIds, updated_at: t });
    return;
  }
  await saveLocal<AisleOrderRow>("aisle_orders", {
    id,
    household_id: actor.householdId,
    profile_id: actor.userId,
    store,
    aisle_ids: aisleIds,
    created_at: t,
    updated_at: t,
  });
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

export async function updateProfile(
  profile: ProfileRow,
  patch: Partial<Pick<ProfileRow, "display_name" | "colour" | "swipe_actions" | "tap_to_tick" | "meal_reminder">>,
) {
  await patchLocal<ProfileRow>("profiles", profile.id, { ...patch, updated_at: nowIso() });
}

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

// The pack size in a name ("400g diced tomatoes" is a 400g tin), in grams or millilitres.
function packInName(name: string): { amount: number; base: "g" | "mL" } | null {
  const m = name.match(/(\d+(?:\.\d+)?)\s*(kg|g|ml|l)\b/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = m[2].toLowerCase();
  return u === "kg" ? { amount: n * 1000, base: "g" } : u === "g" ? { amount: n, base: "g" } : u === "l" ? { amount: n * 1000, base: "mL" } : { amount: n, base: "mL" };
}

// Each item as a count of one pack size, when that can be told: "2 × 400g diced tomatoes" is
// two 400g packs, and "Canned tomatoes, 400g" is one.
function asPacks(item: ListItemRow): { count: number; pack: string } | null {
  const inName = packInName(item.name);
  if (inName && (item.unit === null || item.unit === "")) return { count: item.quantity ?? 1, pack: `${inName.amount}${inName.base}` };
  const scale: Record<string, [string, number]> = { kg: ["g", 1000], g: ["g", 1], L: ["mL", 1000], mL: ["mL", 1] };
  if (!inName && item.unit && scale[item.unit] && item.quantity !== null) {
    const [base, mult] = scale[item.unit];
    return { count: 1, pack: `${item.quantity * mult}${base}` };
  }
  return null;
}

function combineQuantities(items: ListItemRow[]): { quantity: number | null; unit: string | null; leftover: string[] } {
  // The same size of pack named two ways adds up as packs, kept on an item whose name says the size.
  const packs = items.map(asPacks);
  if (packs.every(Boolean) && new Set(packs.map((p) => p!.pack)).size === 1 && packInName(items[0].name)) {
    return { quantity: packs.reduce((sum, p) => sum + p!.count, 0), unit: null, leftover: [] };
  }
  const units = new Set(items.map((i) => i.unit ?? ""));
  const anyQty = items.some((i) => i.quantity !== null);
  if (units.size === 1) {
    // Same unit (or none): add them up, counting an item with no quantity as one.
    const quantity = anyQty ? items.reduce((sum, i) => sum + (i.quantity ?? 1), 0) : null;
    return { quantity, unit: items[0].unit, leftover: [] };
  }
  // Different units can't be added ("2 kg" and "3 bags"): keep the first, note the rest.
  const [first, ...rest] = items;
  return {
    quantity: first.quantity,
    unit: first.unit,
    leftover: rest
      .filter((i) => i.quantity !== null || i.unit)
      .map((i) => `also ${[i.quantity, i.unit].filter((x) => x !== null && x !== "").join(" ")}`),
  };
}

// Merges duplicates into `keep`: quantities added, notes combined, first link kept.
export async function mergeItems(actor: Actor, keep: ListItemRow, others: ListItemRow[]): Promise<void> {
  const all = [keep, ...others];
  const { quantity, unit, leftover } = combineQuantities(all);
  const notes = [...new Set([...all.map((i) => i.note?.trim()).filter((n): n is string => Boolean(n)), ...leftover])];
  const t = nowIso();
  await patchLocal<ListItemRow>("list_items", keep.id, {
    quantity,
    unit,
    note: notes.length ? notes.join("; ") : null,
    link: all.find((i) => i.link)?.link ?? null,
    updated_at: t,
  });
  for (const o of others) {
    await patchLocal<ListItemRow>("list_items", o.id, { deleted_at: t, updated_at: t });
    await logEvent(actor, o, "merged", t);
  }
}

// Marks a group as "not duplicates" so the flag doesn't come back.
export async function keepSeparate(items: ListItemRow[]): Promise<void> {
  const t = nowIso();
  for (const i of items) {
    const others = items.filter((o) => o.id !== i.id).map((o) => o.id);
    await patchLocal<ListItemRow>("list_items", i.id, (cur) => ({
      distinct_from: [...new Set([...(cur.distinct_from ?? []), ...others])],
      updated_at: t,
    }));
  }
}

// ---------------------------------------------------------------------------
// Tidy up products
// ---------------------------------------------------------------------------

// "They're different": each product remembers the others, so the group isn't suggested again.
export async function markProductsDifferent(products: ProductRow[]) {
  const t = nowIso();
  for (const p of products) {
    const others = products.filter((o) => o.id !== p.id).map((o) => o.id);
    const distinct_from = [...new Set([...(p.distinct_from ?? []), ...others])];
    await patchLocal<ProductRow>("products", p.id, { distinct_from, updated_at: t });
  }
}

// Merging changes every list, meal and history row that used the products, so it runs on the
// server in one go (merge_products) and needs a signal. The phone then catches up.
export async function mergeProducts(keepId: string, mergedIds: string[]): Promise<{ ok: true } | { ok: false; message: string }> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return { ok: false, message: "Merging needs a signal. Try again once you're online." };
  }
  const { error } = await supabase().rpc("merge_products", { keep: keepId, merged: mergedIds });
  if (error) return { ok: false, message: "That didn't merge. Check your signal and try again." };
  await pull();
  return { ok: true };
}


// Proves row level security keeps households apart, against the real Supabase project.
// Creates a throwaway second household with its own user, checks it can see and change nothing
// of the Manning household, then removes everything it made.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { config } from "dotenv";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

config({ path: ".env.local", quiet: true });

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const secret = process.env.SUPABASE_SERVICE_ROLE_KEY!;

const MANNING = "6b0f5a52-8f7e-4c1e-9a53-3f7c2d1b9e01";
const TABLES = [
  "households",
  "profiles",
  "lists",
  "aisles",
  "products",
  "list_items",
  "shopping_sessions",
  "push_subscriptions",
  "receipts",
  "receipt_lines",
  "purchases",
  "item_events",
  "meals",
  "meal_ingredients",
  "meal_plan_days",
  "aisle_orders",
] as const;

const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });

const outsiderHousehold = randomUUID();
const outsiderEmail = `rls-outsider-${Date.now()}@trolley.test`;
const insiderEmail = `rls-insider-${Date.now()}@trolley.test`;
const password = `Pw-${randomUUID()}`;
let outsiderId = "";
let insiderId = "";
let outsider: SupabaseClient;
let insider: SupabaseClient;
let manningListId = "";
let manningItemId = "";
let manningProductId = "";
let manningReceiptId = "";
const manningEventId = randomUUID();
const manningMealId = randomUUID();
const manningPlanDay = "2099-01-01";
const manningObject = `${MANNING}/rls-test-${Date.now()}.png`;

async function signedInClient(email: string) {
  const c = createClient(url, publishable, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}

beforeAll(async () => {
  // Anything an earlier run left behind in the real household (a run stopped part way).
  const stale = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  await admin.from("item_events").delete().eq("household_id", MANNING).like("name", "RLS test %").lt("created_at", stale);
  await admin.from("meals").delete().eq("household_id", MANNING).eq("name", "RLS test meal").lt("created_at", stale);
  await admin.from("list_items").delete().eq("household_id", MANNING).eq("name", "RLS test item").lt("created_at", stale);
  await admin.from("products").delete().eq("household_id", MANNING).eq("name", "RLS test product").lt("created_at", stale);

  // A second household with one person in it.
  await admin.from("households").insert({ id: outsiderHousehold, name: "RLS test household" }).throwOnError();
  const o = await admin.auth.admin.createUser({ email: outsiderEmail, password, email_confirm: true });
  if (o.error) throw o.error;
  outsiderId = o.data.user.id;
  await admin
    .from("profiles")
    .insert({ id: outsiderId, household_id: outsiderHousehold, display_name: "Outsider" })
    .throwOnError();

  // A temporary member of the Manning household, to prove the rules still let members in.
  const i = await admin.auth.admin.createUser({ email: insiderEmail, password, email_confirm: true });
  if (i.error) throw i.error;
  insiderId = i.data.user.id;
  await admin
    .from("profiles")
    .insert({ id: insiderId, household_id: MANNING, display_name: "Insider" })
    .throwOnError();

  // Make sure every Manning table has at least one row to try to steal.
  const list = await admin.from("lists").select("id").eq("household_id", MANNING).limit(1).single();
  manningListId = list.data!.id;
  manningProductId = randomUUID();
  await admin
    .from("products")
    .insert({ id: manningProductId, household_id: MANNING, name: "RLS test product" })
    .throwOnError();
  manningItemId = randomUUID();
  await admin
    .from("list_items")
    .insert({
      id: manningItemId,
      household_id: MANNING,
      list_id: manningListId,
      product_id: manningProductId,
      name: "RLS test item",
      added_by: insiderId,
    })
    .throwOnError();
  await admin
    .from("shopping_sessions")
    .insert({ household_id: MANNING, list_id: manningListId, started_by: insiderId, ended_at: new Date().toISOString() })
    .throwOnError();
  await admin
    .from("push_subscriptions")
    .insert({
      profile_id: insiderId,
      household_id: MANNING,
      endpoint: `https://push.invalid/${randomUUID()}`,
      keys: { p256dh: "x", auth: "y" },
    })
    .throwOnError();
  manningReceiptId = randomUUID();
  await admin
    .from("receipts")
    .insert({ id: manningReceiptId, household_id: MANNING, image_path: `${MANNING}/x.jpg`, status: "failed" })
    .throwOnError();
  await admin
    .from("receipt_lines")
    .insert({ receipt_id: manningReceiptId, household_id: MANNING, description: "RLS test line" })
    .throwOnError();
  await admin
    .from("item_events")
    .insert({ id: manningEventId, household_id: MANNING, name: "RLS test event", kind: "added", actor: insiderId, at: new Date().toISOString() })
    .throwOnError();
  // Removed with the test product (purchases go when their product does).
  await admin
    .from("purchases")
    .insert({ household_id: MANNING, product_id: manningProductId, bought_by: insiderId, bought_at: new Date().toISOString() })
    .throwOnError();
  await admin.from("meals").insert({ id: manningMealId, household_id: MANNING, name: "RLS test meal" }).throwOnError();
  await admin
    .from("meal_ingredients")
    .insert({ household_id: MANNING, meal_id: manningMealId, product_id: manningProductId, name: "RLS test product" })
    .throwOnError();
  await admin
    .from("meal_plan_days")
    .insert({ id: `${MANNING}:${manningPlanDay}`, household_id: MANNING, day: manningPlanDay, kind: "meal", meal_id: manningMealId })
    .throwOnError();
  const firstAisle = (await admin.from("aisles").select("id").eq("household_id", MANNING).limit(1).single()).data!.id;
  await admin
    .from("aisle_orders")
    .insert({ id: `${insiderId}:everyday`, household_id: MANNING, profile_id: insiderId, store: "everyday", aisle_ids: [firstAisle] })
    .throwOnError();
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
    "base64",
  );
  const up = await admin.storage.from("product-images").upload(manningObject, png, { contentType: "image/png" });
  if (up.error) throw up.error;

  outsider = await signedInClient(outsiderEmail);
  insider = await signedInClient(insiderEmail);
});

afterAll(async () => {
  await admin.storage.from("product-images").remove([manningObject]);
  await admin.from("receipts").delete().eq("id", manningReceiptId);
  await admin.from("item_events").delete().eq("id", manningEventId);
  await admin.from("meal_plan_days").delete().eq("id", `${MANNING}:${manningPlanDay}`);
  await admin.from("meals").delete().eq("id", manningMealId);
  await admin.from("list_items").delete().eq("id", manningItemId);
  await admin.from("products").delete().eq("id", manningProductId);
  await admin.from("shopping_sessions").delete().eq("household_id", MANNING).eq("started_by", insiderId);
  await admin.from("push_subscriptions").delete().eq("profile_id", insiderId);
  if (outsiderId) await admin.auth.admin.deleteUser(outsiderId);
  if (insiderId) await admin.auth.admin.deleteUser(insiderId);
  await admin.from("households").delete().eq("id", outsiderHousehold);
});

describe("row level security", () => {
  it.each(TABLES)("an outsider reads nothing of the Manning household from %s", async (table) => {
    const { data, error } = await outsider.from(table).select("*");
    expect(error).toBeNull();
    const leaked = (data ?? []).filter(
      (r: Record<string, unknown>) =>
        r.household_id === MANNING || r.id === MANNING || r.profile_id === insiderId,
    );
    expect(leaked).toEqual([]);
  });

  it.each(TABLES.filter((t) => t !== "push_subscriptions"))(
    "a Manning member can read %s",
    async (table) => {
      const { data, error } = await insider.from(table).select("*").limit(5);
      expect(error).toBeNull();
      expect((data ?? []).length).toBeGreaterThan(0);
    },
  );

  it("a member sees only their own push subscriptions", async () => {
    const mine = await insider.from("push_subscriptions").select("profile_id");
    expect(mine.data?.length).toBeGreaterThan(0);
    expect(mine.data?.every((r) => r.profile_id === insiderId)).toBe(true);
  });

  it("an outsider cannot add items to a Manning list", async () => {
    const { error } = await outsider.from("list_items").insert({
      id: randomUUID(),
      household_id: MANNING,
      list_id: manningListId,
      name: "sneaky",
    });
    expect(error).not.toBeNull();
  });

  it("an outsider cannot smuggle an item onto a Manning list through their own household", async () => {
    const { error } = await outsider.from("list_items").insert({
      id: randomUUID(),
      household_id: outsiderHousehold,
      list_id: manningListId,
      name: "sneaky",
    });
    expect(error).not.toBeNull();
  });

  it("an outsider cannot change or delete Manning rows", async () => {
    const upd = await outsider.from("list_items").update({ name: "hacked" }).eq("id", manningItemId).select();
    expect(upd.data ?? []).toEqual([]);
    const del = await outsider.from("list_items").delete().eq("id", manningItemId).select();
    expect(del.data ?? []).toEqual([]);
    const still = await admin.from("list_items").select("name, deleted_at").eq("id", manningItemId).single();
    expect(still.data).toEqual({ name: "RLS test item", deleted_at: null });
  });

  it("an outsider cannot move themselves into the Manning household", async () => {
    await outsider.from("profiles").update({ household_id: MANNING }).eq("id", outsiderId);
    const p = await admin.from("profiles").select("household_id").eq("id", outsiderId).single();
    expect(p.data?.household_id).toBe(outsiderHousehold);
  });

  it("nobody can make themselves a household admin", async () => {
    const res = await outsider.from("profiles").update({ is_admin: true }).eq("id", outsiderId).select();
    expect(res.error?.code).toBe("42501");
    const p = await admin.from("profiles").select("is_admin").eq("id", outsiderId).single();
    expect(p.data?.is_admin).toBe(false);
    // Ordinary profile edits still work.
    const ok = await outsider.from("profiles").update({ display_name: "Outsider" }).eq("id", outsiderId).select();
    expect(ok.error).toBeNull();
    expect(ok.data).toHaveLength(1);
  });

  it("an outsider cannot use a Manning meal or plan a Manning day", async () => {
    const ing = await outsider.from("meal_ingredients").insert({
      household_id: outsiderHousehold,
      meal_id: manningMealId,
      name: "sneaky",
    });
    expect(ing.error).not.toBeNull();
    const day = await outsider.from("meal_plan_days").insert({
      id: `${outsiderHousehold}:2099-01-02`,
      household_id: outsiderHousehold,
      day: "2099-01-02",
      kind: "meal",
      meal_id: manningMealId,
    });
    expect(day.error).not.toBeNull();
    const theirs = await outsider.from("meal_plan_days").insert({
      id: `${MANNING}:2099-01-03`,
      household_id: MANNING,
      day: "2099-01-03",
      kind: "takeaway",
    });
    expect(theirs.error).not.toBeNull();
    const upd = await outsider.from("meal_plan_days").update({ note: "hacked" }).eq("id", `${MANNING}:${manningPlanDay}`).select();
    expect(upd.data ?? []).toEqual([]);
  });

  it("a plan day's id must match its household and date", async () => {
    const { error } = await insider.from("meal_plan_days").insert({
      id: `${MANNING}:2099-02-02`,
      household_id: MANNING,
      day: "2099-02-03",
      kind: "takeaway",
    });
    expect(error).not.toBeNull();
  });

  it("only you can change your own aisle order", async () => {
    const otherManning = (await admin.from("profiles").select("id").eq("household_id", MANNING).neq("id", insiderId).limit(1).single()).data!.id;
    const forSomeoneElse = await insider.from("aisle_orders").insert({
      id: `${otherManning}:coles`,
      household_id: MANNING,
      profile_id: otherManning,
      store: "coles",
      aisle_ids: [],
    });
    expect(forSomeoneElse.error).not.toBeNull();
    const upd = await outsider.from("aisle_orders").update({ aisle_ids: [] }).eq("id", `${insiderId}:everyday`).select();
    expect(upd.data ?? []).toEqual([]);
  });

  it("merging products only works inside your own household, and moves what used them", async () => {
    const mine = randomUUID();
    const dupe = randomUUID();
    await admin
      .from("products")
      .insert([
        { id: mine, household_id: outsiderHousehold, name: "Mushrooms", is_staple: false },
        { id: dupe, household_id: outsiderHousehold, name: "Mushroom", is_staple: true },
      ])
      .throwOnError();
    const list = randomUUID();
    await admin.from("lists").insert({ id: list, household_id: outsiderHousehold, name: "Test" }).throwOnError();
    const item = randomUUID();
    await admin
      .from("list_items")
      .insert({ id: item, household_id: outsiderHousehold, list_id: list, product_id: dupe, name: "Mushroom", added_by: outsiderId })
      .throwOnError();

    // Not someone else's products, either way round, and not without signing in.
    expect((await outsider.rpc("merge_products", { keep: manningProductId, merged: [mine] })).error).not.toBeNull();
    expect((await outsider.rpc("merge_products", { keep: mine, merged: [manningProductId] })).error).not.toBeNull();
    const anon = createClient(url, publishable, { auth: { persistSession: false, autoRefreshToken: false } });
    expect((await anon.rpc("merge_products", { keep: mine, merged: [dupe] })).error).not.toBeNull();
    const manning = await admin.from("products").select("deleted_at").eq("id", manningProductId).single();
    expect(manning.data!.deleted_at).toBeNull();

    // Your own: the item follows the kept product, which becomes a staple; the other is hidden.
    expect((await outsider.rpc("merge_products", { keep: mine, merged: [dupe] })).error).toBeNull();
    const moved = await admin.from("list_items").select("product_id").eq("id", item).single();
    expect(moved.data!.product_id).toBe(mine);
    const after = await admin.from("products").select("id, is_staple, deleted_at").in("id", [mine, dupe]);
    expect(after.data!.find((p) => p.id === mine)).toMatchObject({ is_staple: true, deleted_at: null });
    expect(after.data!.find((p) => p.id === dupe)!.deleted_at).not.toBeNull();

    await admin.from("list_items").delete().eq("id", item);
    await admin.from("lists").delete().eq("id", list);
    await admin.from("products").delete().in("id", [mine, dupe]);
  });

  it("dinner reminders sent can only be reached through the server", async () => {
    const read = await insider.from("meal_reminders_sent").select("*");
    expect(read.data ?? []).toEqual([]);
    const write = await insider.from("meal_reminders_sent").insert({ profile_id: insiderId, day: "2099-01-01" });
    expect(write.error).not.toBeNull();
  });

  it("problem reports can only be reached through the server", async () => {
    const id = randomUUID();
    await admin.from("problem_reports").insert({ id, household_id: MANNING, message: "RLS test report" }).throwOnError();
    try {
      const read = await insider.from("problem_reports").select("id");
      expect(read.data ?? []).toEqual([]);
      const write = await insider.from("problem_reports").insert({ household_id: MANNING, message: "sneaky" });
      expect(write.error).not.toBeNull();
    } finally {
      await admin.from("problem_reports").delete().eq("id", id);
    }
  });

  it("an outsider cannot see or download Manning photos", async () => {
    const listed = await outsider.storage.from("product-images").list(MANNING);
    expect(listed.data ?? []).toEqual([]);
    const dl = await outsider.storage.from("product-images").download(manningObject);
    expect(dl.data).toBeNull();
    const ok = await insider.storage.from("product-images").download(manningObject);
    expect(ok.error).toBeNull();
  });

  it("an outsider cannot upload into the Manning folder", async () => {
    const { error } = await outsider.storage
      .from("receipts")
      .upload(`${MANNING}/evil-${Date.now()}.png`, Buffer.from("x"), { contentType: "image/png" });
    expect(error).not.toBeNull();
  });
});

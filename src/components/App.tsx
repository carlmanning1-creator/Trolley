"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AddBar } from "@/components/AddBar";
import { useAuth } from "@/components/AuthProvider";
import { ComparePrices } from "@/components/ComparePrices";
import { DuplicateSheet } from "@/components/DuplicateSheet";
import { HistorySheet } from "@/components/HistorySheet";
import { ItemSheet } from "@/components/ItemSheet";
import { LastBought } from "@/components/LastBought";
import { ListView } from "@/components/ListView";
import { AisleOrderSheet } from "@/components/AisleOrderSheet";
import { TidyProductsSheet } from "@/components/TidyProductsSheet";
import { ListsSheet } from "@/components/ListsSheet";
import { MealReminderSetting } from "@/components/MealReminderSetting";
import { MealsView } from "@/components/MealsView";
import { Settings } from "@/components/Settings";
import { NotificationSettings } from "@/components/NotificationSettings";
import { PictureEditor } from "@/components/PictureEditor";
import { ReceiptsSheet } from "@/components/ReceiptsSheet";
import { RunningLowSheet } from "@/components/RunningLowSheet";
import { ScanSheet } from "@/components/ScanSheet";
import { ShoppingBar } from "@/components/ShoppingBar";
import { StaplesSheet } from "@/components/StaplesSheet";
import { StatusPill } from "@/components/StatusPill";
import { WakeLock } from "@/components/WakeLock";
import { APP_NAME } from "@/lib/config";
import { db, isUpdateBlocked, openDb, subscribeUpdateBlocked } from "@/lib/db";
import {
  useActiveSessions,
  useAisles,
  useItems,
  useLists,
  usePendingCount,
  useProducts,
  useProfiles,
  useNeededSoon,
  useOwnAisleOrders,
  useRunningLow,
  useStoreAisleOrder,
  useSyncStatus,
} from "@/lib/hooks";
import { applyOwnOrder } from "@/lib/aisleOrder";
import { ensureNotificationsRegistered } from "@/lib/push";
import { NotificationNudge } from "@/components/NotificationNudge";
import { processPendingReceipts } from "@/lib/receipts";
import { noticeItemAdded, sendPendingNotices } from "@/lib/shopping";
import { autoSortProduct, sweepUnsorted } from "@/lib/autosort";
import { findPicture, flushUploads, sweepPictures } from "@/lib/images";
import { updateProduct, type Actor, type AddResult } from "@/lib/mutations";
import { dismissNotice, notify, useNotice } from "@/lib/notices";
import { startSync, stopSync } from "@/lib/sync";
import type { AisleOrderStore, AisleRow, ListItemRow, ProductRow } from "@/lib/types";

const ACTIVE_LIST_KEY = "trolley-active-list";
const KIOSK_VIEW_KEY = "trolley-kiosk-view";

// What the kitchen screen shows: the Groceries list, the meal plan, or both side by side.
type KioskView = "list" | "meals" | "split";
function readKioskView(): KioskView {
  try {
    const v = localStorage.getItem(KIOSK_VIEW_KEY);
    return v === "meals" || v === "split" ? v : "list";
  } catch {
    return "list";
  }
}

function readActiveList(): string | null {
  try {
    return localStorage.getItem(ACTIVE_LIST_KEY);
  } catch {
    return null;
  }
}

// Opens this person's local store and starts syncing before anything reads from it.
export function App({ mode = "phone" }: { mode?: "phone" | "kiosk" }) {
  const { session, profile } = useAuth();
  const userId = session.user.id;
  // Opening is synchronous (Dexie connects lazily), so the store exists before Main renders.
  useMemo(() => openDb(userId), [userId]);

  useEffect(() => {
    void startSync(profile.household_id);
    return () => stopSync();
  }, [userId, profile.household_id]);

  return <Main key={userId} mode={mode} />;
}

type Overlay = null | "settings" | "lists" | "staples" | "scan" | "receipts" | "running-low" | "history" | "tidy";

function Main({ mode }: { mode: "phone" | "kiosk" }) {
  const { session, profile: authProfile, signOut } = useAuth();
  const actor: Actor = useMemo(
    () => ({ userId: session.user.id, householdId: authProfile.household_id }),
    [session.user.id, authProfile.household_id],
  );
  const { ready } = useSyncStatus();
  const lists = useLists();
  const loadedAisles = useAisles();
  const aisles = useMemo(() => loadedAisles ?? [], [loadedAisles]);
  const profiles = useProfiles();
  const products = useProducts();
  const [chosenList, setChosenList] = useState<string | null>(readActiveList);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const [editing, setEditing] = useState<ListItemRow | null>(null);
  const [dupIds, setDupIds] = useState<string[] | null>(null);
  const kiosk = mode === "kiosk";
  // Phone: the list or the meal planner (Meals in the bottom bar). Kitchen screen: see KioskView.
  const [phoneView, setPhoneView] = useState<"list" | "meals">("list");
  const [kioskView, setKioskViewState] = useState<KioskView>(readKioskView);
  const setKioskView = (v: KioskView) => {
    setKioskViewState(v);
    try {
      localStorage.setItem(KIOSK_VIEW_KEY, v);
    } catch {
      // not remembered: fine
    }
  };
  const showList = kiosk ? kioskView !== "meals" : phoneView === "list";
  const showMeals = kiosk ? kioskView !== "list" : phoneView === "meals";
  const split = kiosk && kioskView === "split";

  const activeList = useMemo(() => {
    if (!lists || lists.length === 0) return null;
    if (kiosk) return lists.find((l) => l.name.toLowerCase() === "groceries") ?? lists[0];
    return lists.find((l) => l.id === chosenList) ?? lists[0];
  }, [lists, chosenList, kiosk]);

  const loadedItems = useItems(activeList?.id ?? null);
  const items = useMemo(() => loadedItems ?? [], [loadedItems]);
  const sessions = useActiveSessions(activeList?.id ?? null);
  const suggestions = useRunningLow(activeList?.id ?? null) ?? [];
  const dueCount = suggestions.filter((s) => !s.onList).length;
  // Needed soon: flagged items on every list, and whether the list is showing only those.
  const needed = useNeededSoon();
  const [neededOnly, setNeededOnly] = useState(false);
  // Searching the list you're on (null: not searching). Matches the item's name or note.
  const [search, setSearch] = useState<string | null>(null);
  const searching = search !== null;
  const query = search?.trim().toLowerCase() ?? "";
  // Nothing flagged any more: drop the filter, so the next flag doesn't open straight into it.
  if (neededOnly && needed.length === 0) setNeededOnly(false);
  const showNeeded = neededOnly && needed.length > 0;
  const pending = usePendingCount();
  const mySession = sessions.find((s) => s.started_by === actor.userId);
  // Whoever is at the shop (the shopper, or someone walking round with them) sees the list in
  // the order that store is usually walked, once the app has learned it.
  const tripStore = mySession?.store ?? sessions.find((s) => s.store)?.store ?? null;
  const storeAisles = useStoreAisleOrder(tripStore, aisles);
  // Your own order on top: for the store you're at, or your everyday one.
  const ownOrders = useOwnAisleOrders(actor.userId);
  const orderStore: AisleOrderStore = tripStore ?? "everyday";
  const ownOrder = ownOrders.get(orderStore);
  const shownAisles = useMemo(() => applyOwnOrder(storeAisles ?? aisles, ownOrder), [storeAisles, aisles, ownOrder]);
  const [orderFor, setOrderFor] = useState<AisleOrderStore | null>(null);
  // Which trip the add box was opened on, so it starts folded again on the next trip.
  const [addOpenOn, setAddOpenOn] = useState<string | null>(null);
  const addOpen = Boolean(mySession) && addOpenOn === mySession?.id;
  // While I'm shopping, things other people add after I started get highlighted.
  // (Compared as times, not text: the server and the phone write timestamps differently.)
  const highlightIds = useMemo(() => {
    if (!mySession) return new Set<string>();
    const since = Date.parse(mySession.started_at);
    return new Set(
      items
        .filter((i) => !i.checked && i.added_by !== actor.userId && Date.parse(i.created_at) >= since)
        .map((i) => i.id),
    );
  }, [items, mySession, actor.userId]);

  // Notifications go once the thing they're about has reached the server.
  useEffect(() => {
    if (pending === 0) void sendPendingNotices();
  }, [pending]);
  const openCount = items.filter((i) => !i.checked).length;

  const chooseList = useCallback((id: string) => {
    setChosenList(id);
    setSearch(null);
    try {
      localStorage.setItem(ACTIVE_LIST_KEY, id);
    } catch {
      // not saved: fine
    }
  }, []);


  // Sort anything still unsorted once the device has caught up, and again when signal returns.
  useEffect(() => {
    if (!ready) return;
    void ensureNotificationsRegistered(actor.householdId, actor.userId);
    void sweepUnsorted();
    void flushUploads();
    void processPendingReceipts(actor);
    // Give first-time lookups a head start before retrying anything still missing a picture.
    const first = setTimeout(() => void sweepPictures(), 30_000);
    const onOnline = () => {
      void sweepUnsorted();
      void flushUploads();
      void processPendingReceipts(actor);
      void sweepPictures();
    };
    window.addEventListener("online", onOnline);
    return () => {
      clearTimeout(first);
      window.removeEventListener("online", onOnline);
    };
  }, [ready, actor]);

  const closeOverlay = useCallback(() => setOverlay(null), []);
  const closeEditor = useCallback(() => setEditing(null), []);

  function onAdded(r: AddResult) {
    if (!r.product.aisle_id) void autoSortProduct(r.product);
    // Scanned products already fetch their Open Food Facts picture in the scanner.
    if (!r.product.image_path && !r.product.off_code) void findPicture(r.product);
    if (r.status !== "already" && sessions.some((s) => s.started_by !== actor.userId)) {
      void noticeItemAdded(r.item.id);
    }
    if (r.status === "already") notify(`${r.item.name} is already on the list`);
    else if (r.status === "restored") notify(`${r.item.name} is back on the list`);
  }

  // Keep the editor showing the latest version of the item if it changes elsewhere.
  // Read from the store by id: it may be on another list when opened from Needed soon.
  const editingNow = useLiveQuery(async () => (editing ? await db().list_items.get(editing.id) : undefined), [editing?.id]);
  const liveEditing = editing && editingNow && !editingNow.deleted_at ? editingNow : null;
  const editingProduct = liveEditing?.product_id ? products.get(liveEditing.product_id) : undefined;

  // The first time on a device, wait for the first full download so nothing gets added twice.
  // After that the app opens straight from the device, signal or not.
  // Ingredients from the meal planner go on Groceries.
  const groceries = lists?.find((l) => l.name.toLowerCase() === "groceries") ?? lists?.[0];

  if (!ready || !lists || !activeList || !groceries) {
    return <Loading ready={ready} />;
  }

  const nav: { key: string; label: string; icon: string; onClick: () => void; badge?: number; current?: boolean }[] = [
    {
      key: "lists",
      label: "Lists",
      icon: "📋",
      // From the meal planner, Lists goes back to the list; on the list it opens the list picker.
      onClick: () => (phoneView === "meals" ? setPhoneView("list") : setOverlay("lists")),
      current: phoneView === "list",
    },
    { key: "meals", label: "Meals", icon: "🍽️", onClick: () => setPhoneView("meals"), current: phoneView === "meals" },
    { key: "scan", label: "Scan", icon: "📷", onClick: () => setOverlay("scan") },
    { key: "staples", label: "Staples", icon: "⭐", onClick: () => setOverlay("staples") },
    { key: "running-low", label: "Running low", icon: "⏳", onClick: () => setOverlay("running-low"), badge: dueCount },
    { key: "settings", label: "Settings", icon: "⚙️", onClick: () => setOverlay("settings") },
  ];

  // The list part of the screen: running-low hint, needed-soon view or the list itself.
  const shownItems = query
    ? items.filter((i) => i.name.toLowerCase().includes(query) || (i.note ?? "").toLowerCase().includes(query))
    : items;
  const renderList = (columns: 2 | 3) => (
    <>
          {!kiosk && !mySession && !searching && <NotificationNudge householdId={actor.householdId} userId={actor.userId} />}
          {!kiosk && !mySession && !showNeeded && !searching && dueCount > 0 && (
            <button
              type="button"
              onClick={() => setOverlay("running-low")}
              className="mb-3 flex min-h-11 w-full items-center gap-2 rounded-xl bg-surface-2 px-3 text-left text-sm font-medium"
            >
              <span aria-hidden>⏳</span>
              <span className="flex-1">
                {dueCount === 1 ? "1 thing might be running low" : `${dueCount} things might be running low`}
              </span>
              <span aria-hidden className="text-brand-strong">
                See →
              </span>
            </button>
          )}
          {showNeeded && !searching ? (
            // Everything needed soon, on every list, each in its usual order.
            lists
              .filter((l) => needed.some((n) => n.list_id === l.id))
              .map((l) => (
                <section key={l.id} aria-label={`${l.name}, needed soon`} className="mb-6">
                  <h2 className={`mb-3 flex items-center gap-2 font-bold ${kiosk ? "text-3xl" : "text-xl"}`}>
                    <span aria-hidden>{l.icon}</span>
                    {l.name}
                  </h2>
                  <ListView
                    actor={actor}
                    list={l}
                    items={needed.filter((n) => n.list_id === l.id)}
                    aisles={shownAisles}
                    products={products}
                    profiles={profiles}
                    large={kiosk}
                    shopping={Boolean(mySession)}
                    swipe={profiles.get(actor.userId)?.swipe_actions ?? true}
                    tapToTick={profiles.get(actor.userId)?.tap_to_tick ?? false}
                    columns={columns}
                    onEdit={setEditing}
                  />
                </section>
              ))
          ) : (
            <ListView
              actor={actor}
              list={activeList}
              items={shownItems}
              searching={Boolean(query)}
              aisles={shownAisles}
              shopping={Boolean(mySession)}
              swipe={profiles.get(actor.userId)?.swipe_actions ?? true}
              tapToTick={profiles.get(actor.userId)?.tap_to_tick ?? false}
              products={products}
              profiles={profiles}
              large={kiosk}
              columns={columns}
              highlightIds={highlightIds}
              onDuplicates={setDupIds}
              onEdit={setEditing}
            />
          )}
    </>
  );
  const renderMeals = () => (
    <MealsView actor={actor} list={groceries} profiles={profiles} products={products} aisles={aisles} onAdded={onAdded} large={kiosk} />
  );

  return (
    <div className={`mx-auto flex min-h-dvh flex-col ${kiosk ? "max-w-none" : "max-w-3xl lg:max-w-6xl"}`}>
      <header className="sticky top-0 z-20 flex flex-col gap-2.5 bg-background/95 px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-2.5 backdrop-blur">
        {kiosk && <KioskSwitch view={kioskView} onChange={setKioskView} />}
        {!kiosk && !showList && (
          <div className="flex items-center justify-end">
            <h1 className="sr-only">{APP_NAME}: meal planner</h1>
            <StatusPill />
          </div>
        )}
        {showList && (
          <>
          {kiosk ? (
            <div className="flex items-center justify-between gap-3">
              <h1 className="flex items-center gap-2 text-4xl font-bold">
                <span aria-hidden>{activeList.icon}</span>
                {activeList.name}
                <span className="sr-only">, {openCount} items to get</span>
              </h1>
              <button
                type="button"
                aria-label={`Search ${activeList.name}`}
                aria-pressed={searching}
                onClick={() => setSearch((s) => (s === null ? "" : null))}
                className={`flex min-h-14 shrink-0 items-center gap-2 rounded-2xl px-5 text-2xl font-semibold ${
                  searching ? "bg-brand text-brand-contrast" : "bg-surface-2"
                }`}
              >
                <span aria-hidden>🔍</span> Search
              </button>
            </div>
          ) : (
            // On a phone the list tabs are the heading: no title row, more room for the list.
            <div className="flex items-center gap-2">
              <h1 className="sr-only">
                {APP_NAME}: {activeList.name}, {openCount} items to get
              </h1>
              <nav aria-label="Lists" className="-ml-4 flex min-w-0 flex-1 gap-2 overflow-x-auto py-0.5 pl-4">
                {lists.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    aria-current={l.id === activeList.id ? "page" : undefined}
                    onClick={() => chooseList(l.id)}
                    className={`flex min-h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 font-medium ${
                      l.id === activeList.id ? "bg-brand text-brand-contrast" : "bg-surface-2"
                    }`}
                  >
                    <span aria-hidden>{l.icon}</span>
                    {l.name}
                  </button>
                ))}
              </nav>
              <button
                type="button"
                aria-label={`Search ${activeList.name}`}
                aria-pressed={searching}
                onClick={() => setSearch((s) => (s === null ? "" : null))}
                className={`flex shrink-0 items-center justify-center rounded-full ${kiosk ? "min-h-14 min-w-14 text-2xl" : "min-h-11 min-w-11 text-xl"} ${
                  searching ? "bg-brand text-brand-contrast" : "bg-surface-2"
                }`}
              >
                <span aria-hidden>🔍</span>
              </button>
              <StatusPill />
            </div>
          )}
          {searching && (
            <div className="flex items-center gap-2">
              <label htmlFor="search-list" className="sr-only">
                Search {activeList.name}
              </label>
              <input
                id="search-list"
                type="search"
                autoFocus
                autoComplete="off"
                enterKeyHint="search"
                placeholder={`Search ${activeList.name}`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setSearch(null);
                }}
                className={`min-w-0 flex-1 rounded-2xl border-2 border-brand bg-surface px-4 ${kiosk ? "min-h-16 text-2xl" : "min-h-12 text-lg"}`}
              />
              <button
                type="button"
                onClick={() => setSearch(null)}
                className={`shrink-0 rounded-2xl border border-border px-4 font-semibold ${kiosk ? "min-h-16 text-2xl" : "min-h-12"}`}
              >
                Done
              </button>
            </div>
          )}
          {searching ? null : kiosk ? (
            <div className="flex items-start gap-3">
              <div className="min-w-0 flex-1">
                <AddBar actor={actor} listId={activeList.id} onAdded={onAdded} large />
              </div>
              <button
                type="button"
                onClick={() => setOverlay("scan")}
                className="flex min-h-16 shrink-0 items-center gap-2 rounded-2xl border-2 border-brand px-6 text-2xl font-semibold text-brand-strong"
              >
                <span aria-hidden>📷</span> Scan
              </button>
            </div>
          ) : (
            // While shopping the list matters more than the add box, so it folds away.
            mySession && !addOpen ? (
              <button
                type="button"
                onClick={() => setAddOpenOn(mySession.id)}
                className="min-h-11 rounded-2xl border border-border px-4 text-left font-medium text-muted"
              >
                + Add something
              </button>
            ) : (
              <AddBar actor={actor} listId={activeList.id} onAdded={onAdded} />
            )
          )}
          <ShoppingBar
            actor={actor}
            list={activeList}
            sessions={sessions}
            profiles={profiles}
            items={items}
            large={kiosk}
            controls={!kiosk}
            storeOrderLearned={Boolean(storeAisles)}
            onStarted={() => {
              // At the shops: lead with what people need soon.
              if (needed.length === 0) return;
              setNeededOnly(true);
              notify(`${needed.length} ${needed.length === 1 ? "item is" : "items are"} needed soon`);
            }}
            onScanReceipt={() => setOverlay("receipts")}
          />
          {mySession && !kiosk && (
            <button
              type="button"
              onClick={() => setOrderFor(orderStore)}
              className="flex min-h-11 items-center gap-2 self-start rounded-full border border-border px-4 font-semibold"
            >
              <span aria-hidden>↕</span> Reorder aisles
            </button>
          )}
          {needed.length > 0 && (
            <button
              type="button"
              aria-pressed={showNeeded}
              onClick={() => setNeededOnly((on) => !on)}
              className={`flex min-h-11 items-center justify-center gap-2 self-start rounded-full border-2 px-4 font-semibold ${
                showNeeded ? "border-needed bg-needed text-background" : "border-needed bg-needed-bg text-needed"
              } ${kiosk ? "text-xl" : ""}`}
            >
              <span aria-hidden>⚡</span>
              Needed soon ({needed.length})
              {showNeeded && <span className="font-normal">· show everything</span>}
            </button>
          )}
          </>
        )}
      </header>

      <main className={`flex-1 px-4 pt-2 ${kiosk ? "pb-8" : "pb-28"}`}>
        {split ? (
          <div className="grid grid-cols-2 items-start gap-8">
            <div className="min-w-0">{renderList(2)}</div>
            <div className="min-w-0">{renderMeals()}</div>
          </div>
        ) : showMeals ? (
          renderMeals()
        ) : (
          renderList(kiosk ? 3 : 2)
        )}
      </main>

      {!kiosk && (
        <nav
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-20 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur"
        >
          <ul className="mx-auto flex max-w-3xl justify-around">
            {nav.map((n) => (
              <li key={n.key} className="flex-1">
                <button
                  type="button"
                  onClick={n.onClick}
                  aria-current={n.current ? "page" : undefined}
                  className={`flex min-h-16 w-full flex-col items-center justify-center gap-0.5 text-sm ${
                    n.current ? "font-bold text-brand-strong" : "font-medium"
                  }`}
                >
                  <span aria-hidden className="relative text-xl">
                    {n.icon}
                    {n.badge ? (
                      <span className="absolute -top-1 -right-3 min-w-5 rounded-full bg-brand px-1 text-center text-xs font-bold text-brand-contrast">
                        {n.badge}
                      </span>
                    ) : null}
                  </span>
                  <span className="leading-tight">{n.label}</span>
                  {n.badge ? <span className="sr-only">, {n.badge} suggested</span> : null}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <NoticeBar />
      {mySession && <WakeLock />}

      <DuplicateSheet
        actor={actor}
        group={dupIds ? items.filter((i) => dupIds.includes(i.id) && !i.deleted_at && !i.checked) : null}
        products={products}
        aisles={aisles}
        profiles={profiles}
        onClose={() => setDupIds(null)}
      />

      <ItemSheet
        actor={actor}
        item={liveEditing}
        aisles={aisles}
        onClose={closeEditor}
        details={
          editingProduct && liveEditing ? (
            <>
              <LastBought productId={editingProduct.id} profiles={profiles} />
              {editingProduct.barcode && <ComparePrices barcode={editingProduct.barcode} name={liveEditing.name} />}
            </>
          ) : undefined
        }
        extra={
          editingProduct && (
            <ItemExtras
              product={editingProduct}
              aisle={aisles.find((a) => a.id === (liveEditing?.aisle_id ?? editingProduct.aisle_id))}
            />
          )
        }
      />

      <ScanSheet
        open={overlay === "scan"}
        onClose={closeOverlay}
        actor={actor}
        listId={activeList.id}
        aisles={aisles}
        onAdded={onAdded}
      />

      <HistorySheet
        open={overlay === "history"}
        onClose={closeOverlay}
        lists={lists}
        profiles={profiles}
        activeListId={activeList.id}
      />

      <RunningLowSheet
        open={overlay === "running-low"}
        onClose={closeOverlay}
        actor={actor}
        listId={activeList.id}
        listName={activeList.name}
        aisles={aisles}
        suggestions={suggestions}
        onAdded={onAdded}
      />

      <ReceiptsSheet open={overlay === "receipts"} onClose={closeOverlay} actor={actor} listId={activeList.id} />

      <StaplesSheet
        open={overlay === "staples"}
        onClose={closeOverlay}
        actor={actor}
        listId={activeList.id}
        aisles={aisles}
      />

      <ListsSheet
        open={overlay === "lists"}
        onClose={closeOverlay}
        lists={lists}
        active={activeList}
        items={items}
        aisles={aisles}
        profiles={profiles}
        onPick={chooseList}
        onManage={() => setOverlay("settings")}
        onHistory={() => setOverlay("history")}
        onToast={notify}
      />

      <TidyProductsSheet open={overlay === "tidy"} onClose={closeOverlay} />

      <AisleOrderSheet store={orderFor} actor={actor} aisles={aisles} onClose={() => setOrderFor(null)} />

      <Settings
        open={overlay === "settings"}
        onClose={closeOverlay}
        actor={actor}
        profile={profiles.get(actor.userId)}
        onSignOut={() => void signOut()}
        onOpenReceipts={() => setOverlay("receipts")}
        onTidyProducts={() => setOverlay("tidy")}
        onAisleOrder={(store) => {
          setOverlay(null);
          setOrderFor(store);
        }}
        notifications={
          <>
            <NotificationSettings householdId={actor.householdId} userId={actor.userId} />
            <MealReminderSetting profile={profiles.get(actor.userId)} />
          </>
        }
      />
    </div>
  );
}

// Picture, staple and Running low controls under the item editor: these belong to the product, so they
// carry over to every list the product is on.
function ItemExtras({ product, aisle }: { product: ProductRow; aisle: AisleRow | undefined }) {
  return (
    <>
      <PictureEditor product={product} aisle={aisle} />
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          checked={product.is_staple}
          onChange={(e) => void updateProduct(product, { is_staple: e.target.checked })}
          className="h-5 w-5 accent-[var(--brand)]"
        />
        <span>
          <span className="font-medium">Staple</span>
          <span className="block text-sm text-muted">Keep it on the Staples sheet for one-tap adding</span>
        </span>
      </label>
      <label className="flex min-h-11 items-center gap-3">
        <input
          type="checkbox"
          checked={!product.hide_running_low}
          onChange={(e) => void updateProduct(product, { hide_running_low: !e.target.checked })}
          className="h-5 w-5 accent-[var(--brand)]"
        />
        <span>
          <span className="font-medium">Suggest when running low</span>
          <span className="block text-sm text-muted">Offer it on Running low when it&apos;s usually due</span>
        </span>
      </label>
    </>
  );
}

// The message at the bottom of the screen, with its Undo (or other) button when it has one.
function NoticeBar() {
  const notice = useNotice();
  if (!notice) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-4 bottom-24 z-40 mx-auto flex max-w-md items-center gap-3 rounded-2xl bg-foreground px-4 py-2 text-background shadow-xl"
    >
      <span className="min-h-8 flex-1 py-1.5">{notice.text}</span>
      {notice.action && (
        <button
          type="button"
          onClick={() => {
            const { run } = notice.action!;
            dismissNotice();
            void run();
          }}
          className="min-h-11 rounded-xl px-3 font-bold underline"
        >
          {notice.action.label}
        </button>
      )}
    </div>
  );
}

// Kitchen screen: Groceries or Meals, or both side by side.
function KioskSwitch({ view, onChange }: { view: KioskView; onChange: (v: KioskView) => void }) {
  const tab = (v: "list" | "meals", label: string) => {
    const on = view === v;
    return (
      <button
        type="button"
        role="tab"
        aria-selected={on}
        onClick={() => onChange(v)}
        className={`min-h-14 rounded-xl px-8 text-2xl ${on ? "bg-surface font-bold shadow-sm" : "text-muted"}`}
      >
        {label}
      </button>
    );
  };
  return (
    <div className="flex items-center justify-between gap-3">
      <div role="tablist" aria-label="Show" className="flex gap-1 rounded-2xl bg-surface-2 p-1">
        {tab("list", "Groceries")}
        {tab("meals", "Meals")}
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-pressed={view === "split"}
          onClick={() => onChange(view === "split" ? "list" : "split")}
          className={`min-h-14 rounded-2xl border-2 px-6 text-xl font-semibold ${
            view === "split" ? "border-brand bg-brand text-brand-contrast" : "border-border"
          }`}
        >
          Split view
        </button>
        <StatusPill />
      </div>
    </div>
  );
}

// While the phone's copy of the lists opens. If another open copy of Trolley on an older
// version is holding up an update, or it's simply taking too long, say what to do.
function Loading({ ready }: { ready: boolean }) {
  const blocked = useSyncExternalStore(subscribeUpdateBlocked, isUpdateBlocked, () => false);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 15_000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center" role="status">
      {blocked ? (
        <p className="max-w-sm">
          Trolley has just updated, but another copy of it is still open on the old version. Close any other Trolley tabs or
          windows (including in Chrome or Safari), then tap Reload.
        </p>
      ) : (
        <p className="text-muted">{ready ? "Getting your lists…" : "Getting your lists… (this needs signal the first time)"}</p>
      )}
      {(blocked || slow) && (
        <button type="button" onClick={() => window.location.reload()} className="min-h-12 rounded-2xl bg-brand px-6 font-semibold text-brand-contrast">
          Reload
        </button>
      )}
      {slow && !blocked && (
        <p className="max-w-sm text-sm text-muted">Taking a while? Close any other Trolley tabs or windows, then tap Reload.</p>
      )}
    </div>
  );
}

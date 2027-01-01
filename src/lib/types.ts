// Row shapes shared by the local store and Supabase. Timestamps are ISO strings.

type Stamps = {
  created_at: string;
  updated_at: string;
  synced_at?: string;
};

export type Household = Stamps & { id: string; name: string };

export type ProfileRow = Stamps & {
  id: string;
  household_id: string;
  display_name: string;
  colour: string;
  is_admin?: boolean;
  swipe_actions?: boolean; // swipe right to tick, left to delete (on unless turned off)
  tap_to_tick?: boolean; // a tap anywhere on an item ticks it (off: only the tick circle does)
  meal_reminder?: boolean; // a 3pm "Tonight: ..." notification (off unless switched on)
};

export type ListRow = Stamps & {
  id: string;
  household_id: string;
  name: string;
  icon: string;
  sort_order: number;
  use_aisles: boolean;
  deleted_at: string | null;
};

export type AisleRow = Stamps & {
  id: string;
  household_id: string;
  name: string;
  icon: string;
  sort_order: number;
  deleted_at: string | null;
};

export type ImageSource = "off" | "photo" | "upload" | "none" | "commons" | "web";

export type ProductRow = Stamps & {
  id: string;
  household_id: string;
  name: string;
  barcode: string | null;
  aisle_id: string | null;
  image_path: string | null;
  image_source: ImageSource;
  off_code: string | null;
  is_staple: boolean;
  default_quantity: number | null;
  default_unit: string | null;
  times_bought: number;
  last_bought_at: string | null;
  image_source_url?: string | null; // the page the picture came from (Open Food Facts, Commons, a website)
  rejected_sources?: string[]; // pictures someone marked as wrong, never offered again
  hide_running_low?: boolean; // "Don't suggest this" on Running low
  distinct_from?: string[]; // products someone said aren't the same thing (Tidy up products)
  deleted_at: string | null;
};

export type ListItemRow = Stamps & {
  id: string;
  household_id: string;
  list_id: string;
  product_id: string | null;
  aisle_id: string | null;
  name: string;
  quantity: number | null;
  unit: string | null;
  note: string | null;
  link: string | null;
  distinct_from?: string[];
  needed_soon?: boolean; // flagged to grab next time anyone is at the shops
  added_by: string | null;
  checked: boolean;
  checked_by: string | null;
  checked_at: string | null;
  check_changed_at: string | null;
  deleted_at: string | null;
};

export type Store = "coles" | "woolworths" | "aldi" | "other";

export type ShoppingSessionRow = Stamps & {
  id: string;
  household_id: string;
  list_id: string;
  started_by: string | null;
  started_at: string;
  ended_at: string | null;
  store?: Store | null;
};

// One ticked-off item: the history Running low learns from.
export type PurchaseRow = Stamps & {
  id: string;
  household_id: string;
  product_id: string;
  list_item_id: string | null;
  list_id: string | null;
  session_id: string | null;
  bought_by: string | null;
  bought_at: string;
  deleted_at: string | null;
};

// One thing that happened to a list item, for History.
export type ItemEventKind =
  | "added"
  | "readded"
  | "ticked"
  | "unticked"
  | "deleted"
  | "cleared"
  | "restored"
  | "merged"
  | "flagged"
  | "unflagged";
export type ItemEventRow = Stamps & {
  id: string;
  household_id: string;
  list_id: string | null;
  list_item_id: string | null;
  product_id: string | null;
  name: string;
  kind: ItemEventKind;
  actor: string | null;
  at: string;
};

// Someone's own aisle order, for everyday use or for one store. Empty: none of their own.
export type AisleOrderStore = Store | "everyday";
export type AisleOrderRow = Stamps & {
  id: string; // "<profile id>:<store or everyday>"
  household_id: string;
  profile_id: string;
  store: AisleOrderStore;
  aisle_ids: string[];
};

// A meal the household cooks, with optional ingredients (meal_ingredients).
export type MealRow = Stamps & {
  id: string;
  household_id: string;
  name: string;
  recipe_url: string | null;
  recipe_image_path?: string | null; // a recipe photo or screenshot kept with the meal
  is_favourite: boolean;
  deleted_at: string | null;
};

export type MealIngredientRow = Stamps & {
  id: string;
  household_id: string;
  meal_id: string;
  product_id: string | null;
  name: string;
  quantity: number | null;
  unit: string | null;
  is_pantry: boolean; // usually in the cupboard: starts unticked when adding to the list
  sort_order: number;
  deleted_at: string | null;
};

// What's for dinner on one day. Nothing planned: kind is null.
export type PlanKind = "meal" | "leftovers" | "eating_out" | "takeaway";
export type MealPlanDayRow = Stamps & {
  id: string; // "<household id>:<YYYY-MM-DD>", the same on every phone
  household_id: string;
  day: string; // YYYY-MM-DD
  kind: PlanKind | null;
  meal_id: string | null;
  note: string | null;
  added_item_ids: string[]; // list items added for this day's meal
  ingredients_added_at: string | null;
  cook_id?: string | null; // who's cooking (optional)
  added_by?: string | null; // who put this dinner on the plan
};

// Tables mirrored on the device, in the order the outbox must push them
// (a list item can only reach the server after its list, aisle and product).
// Aisles come before lists so that by the time a list shows on a new device, new items can be sorted.
export const SYNCED_TABLES = [
  "profiles",
  "aisles",
  "aisle_orders",
  "lists",
  "products",
  "meals",
  "meal_ingredients",
  "list_items",
  "shopping_sessions",
  "purchases",
  "item_events",
  "meal_plan_days",
] as const;

export type SyncedTable = (typeof SYNCED_TABLES)[number];

export type RowFor<T extends SyncedTable> = T extends "profiles"
  ? ProfileRow
  : T extends "lists"
    ? ListRow
    : T extends "aisles"
      ? AisleRow
      : T extends "products"
        ? ProductRow
        : T extends "list_items"
          ? ListItemRow
          : T extends "shopping_sessions"
            ? ShoppingSessionRow
            : T extends "purchases"
              ? PurchaseRow
              : T extends "item_events"
                ? ItemEventRow
                : T extends "meals"
                  ? MealRow
                  : T extends "meal_ingredients"
                    ? MealIngredientRow
                    : T extends "meal_plan_days"
                      ? MealPlanDayRow
                      : AisleOrderRow;

export type AnyRow =
  | ProfileRow
  | ListRow
  | AisleRow
  | ProductRow
  | ListItemRow
  | ShoppingSessionRow
  | PurchaseRow
  | ItemEventRow
  | MealRow
  | MealIngredientRow
  | MealPlanDayRow
  | AisleOrderRow;

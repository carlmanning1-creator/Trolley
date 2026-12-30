-- Each person's own aisle order: one for everyday use and one per store. It starts from what
-- they see (the store's learned order, or the household's) and their moves are kept, for them
-- alone. Ticks and everything else on the list stay shared.

create table public.aisle_orders (
  id text primary key, -- "<profile id>:<store or everyday>", the same on every phone
  household_id uuid not null references public.households (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  store text not null check (store in ('everyday', 'coles', 'woolworths', 'aldi', 'other')),
  aisle_ids uuid[] not null default '{}', -- empty: none of your own, so the usual order
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at timestamptz not null default clock_timestamp(),
  constraint aisle_orders_id_matches check (id = profile_id::text || ':' || store),
  constraint aisle_orders_one_per_store unique (profile_id, store)
);
create index aisle_orders_synced_idx on public.aisle_orders (household_id, synced_at);

create trigger "10_aisle_orders_clamp" before insert or update on public.aisle_orders
  for each row execute function public.clamp_timestamps();
create trigger "20_aisle_orders_lww" before update on public.aisle_orders
  for each row execute function public.last_write_wins();
create trigger "30_aisle_orders_synced" before insert or update on public.aisle_orders
  for each row execute function public.stamp_synced_at();

alter table public.aisle_orders enable row level security;
revoke all on public.aisle_orders from anon;
-- Readable by the household (so it syncs like everything else); only its owner can change it.
create policy aisle_orders_select on public.aisle_orders
  for select to authenticated using (household_id = (select public.my_household_id()));
create policy aisle_orders_insert on public.aisle_orders
  for insert to authenticated
  with check (household_id = (select public.my_household_id()) and profile_id = (select auth.uid()));
create policy aisle_orders_update on public.aisle_orders
  for update to authenticated
  using (household_id = (select public.my_household_id()) and profile_id = (select auth.uid()))
  with check (household_id = (select public.my_household_id()) and profile_id = (select auth.uid()));

alter publication supabase_realtime add table public.aisle_orders;

-- Meal planner: the household's meals, each with optional ingredients, and a plan of which
-- meal is for dinner on which day. All three sync through the offline outbox like the lists do.

-- The household's meals ("Spag bol", "Chicken tacos").
create table public.meals (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  recipe_url text,
  is_favourite boolean not null default false,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at timestamptz not null default clock_timestamp()
);
create index meals_synced_idx on public.meals (household_id, synced_at);

-- What a meal needs. Each one points at the household's product catalogue, so pictures and
-- aisles carry over when it goes on the list. Pantry ones (salt, oil) start unticked.
create table public.meal_ingredients (
  id uuid primary key default gen_random_uuid(),
  household_id uuid not null references public.households (id) on delete cascade,
  meal_id uuid not null references public.meals (id) on delete cascade,
  product_id uuid references public.products (id) on delete set null,
  name text not null check (char_length(name) between 1 and 120),
  quantity numeric,
  unit text,
  is_pantry boolean not null default false,
  sort_order integer not null default 0,
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at timestamptz not null default clock_timestamp()
);
create index meal_ingredients_synced_idx on public.meal_ingredients (household_id, synced_at);
create index meal_ingredients_meal_idx on public.meal_ingredients (meal_id);

-- Dinner for one day. The id is "<household id>:<date>", so two phones planning the same day
-- offline write the same row and the newer one wins, rather than leaving two dinners.
-- kind: a meal, or leftovers / eating out / takeaway (nothing to buy); null = nothing planned.
-- added_item_ids: the list items added for this day's meal, so they can be offered for removal
-- if the meal changes.
create table public.meal_plan_days (
  id text primary key,
  household_id uuid not null references public.households (id) on delete cascade,
  day date not null,
  kind text check (kind in ('meal', 'leftovers', 'eating_out', 'takeaway')),
  meal_id uuid references public.meals (id) on delete set null,
  note text check (note is null or char_length(note) <= 200),
  added_item_ids uuid[] not null default '{}',
  ingredients_added_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  synced_at timestamptz not null default clock_timestamp(),
  constraint meal_plan_days_id_matches check (id = household_id::text || ':' || day::text),
  constraint meal_plan_days_one_per_day unique (household_id, day)
);
create index meal_plan_days_synced_idx on public.meal_plan_days (household_id, synced_at);

do $$
declare
  t text;
begin
  foreach t in array array['meals', 'meal_ingredients', 'meal_plan_days']
  loop
    execute format('create trigger %I before insert or update on public.%I
      for each row execute function public.clamp_timestamps()', '10_' || t || '_clamp', t);
    execute format('create trigger %I before update on public.%I
      for each row execute function public.last_write_wins()', '20_' || t || '_lww', t);
    execute format('create trigger %I before insert or update on public.%I
      for each row execute function public.stamp_synced_at()', '30_' || t || '_synced', t);

    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('create policy %I on public.%I for select to authenticated
      using (household_id = (select public.my_household_id()))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated
      with check (household_id = (select public.my_household_id()))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated
      using (household_id = (select public.my_household_id()))
      with check (household_id = (select public.my_household_id()))', t || '_update', t);
    execute format('alter publication supabase_realtime add table public.%I', t);
  end loop;
end;
$$;

-- An ingredient must belong to a meal (and a product) in the same household.
create or replace function public.meal_ingredient_same_household()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not exists (select 1 from public.meals m where m.id = new.meal_id and m.household_id = new.household_id) then
    raise exception 'Meal belongs to another household' using errcode = '42501';
  end if;
  if new.product_id is not null
     and not exists (select 1 from public.products p where p.id = new.product_id and p.household_id = new.household_id) then
    raise exception 'Product belongs to another household' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger "05_meal_ingredients_household" before insert or update on public.meal_ingredients
  for each row execute function public.meal_ingredient_same_household();

create or replace function public.meal_plan_day_same_household()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.meal_id is not null
     and not exists (select 1 from public.meals m where m.id = new.meal_id and m.household_id = new.household_id) then
    raise exception 'Meal belongs to another household' using errcode = '42501';
  end if;
  return new;
end;
$$;
create trigger "05_meal_plan_days_household" before insert or update on public.meal_plan_days
  for each row execute function public.meal_plan_day_same_household();

-- The 3pm "Tonight: ..." reminder is a personal choice, off unless switched on in Settings.
alter table public.profiles add column meal_reminder boolean not null default false;

-- Which reminders have gone, so each person gets at most one a day however often the job runs.
-- Only the server reads and writes it.
create table public.meal_reminders_sent (
  profile_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  sent_at timestamptz not null default now(),
  primary key (profile_id, day)
);
alter table public.meal_reminders_sent enable row level security;
revoke all on public.meal_reminders_sent from anon, authenticated;

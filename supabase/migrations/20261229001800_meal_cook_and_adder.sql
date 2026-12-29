-- Who's cooking each dinner (optional), and who put the dinner on the plan, shown like the
-- initials on list items. Both must be people in the same household.

alter table public.meal_plan_days
  add column cook_id uuid references public.profiles (id) on delete set null,
  add column added_by uuid references public.profiles (id) on delete set null;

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
  if new.cook_id is not null
     and not exists (select 1 from public.profiles p where p.id = new.cook_id and p.household_id = new.household_id) then
    raise exception 'Cook belongs to another household' using errcode = '42501';
  end if;
  if new.added_by is not null
     and not exists (select 1 from public.profiles p where p.id = new.added_by and p.household_id = new.household_id) then
    raise exception 'Planner belongs to another household' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Merging duplicate products (Carl, 31 Dec 2026). merge_products(keep, merged) points everything
-- that used the merged products (list items, purchases, meal ingredients, history, receipt lines)
-- at the kept one, carries over staple, purchase counts, barcode and picture where the kept one
-- lacks them, and hides the merged products (deleted_at). Every change bumps updated_at so
-- phones pick it up. Callers can only merge products of their own household.
create or replace function public.merge_products(keep uuid, merged uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  house uuid;
  keep_name text;
  t constant timestamptz := now();
begin
  merged := array_remove(merged, keep);
  if coalesce(array_length(merged, 1), 0) = 0 then
    return;
  end if;

  select household_id, name into house, keep_name
  from public.products where id = keep and deleted_at is null;
  if house is null then
    raise exception 'Product to keep not found';
  end if;
  if auth.uid() is not null
     and house is distinct from (select household_id from public.profiles where id = auth.uid()) then
    raise exception 'Not your household';
  end if;
  if (select count(*) from public.products
      where id = any(merged) and household_id = house and deleted_at is null) <> array_length(merged, 1) then
    raise exception 'Products to merge not found';
  end if;

  update public.list_items set product_id = keep, updated_at = t where product_id = any(merged);
  update public.purchases set product_id = keep, updated_at = t where product_id = any(merged);
  update public.meal_ingredients set product_id = keep, name = keep_name, updated_at = t where product_id = any(merged);
  update public.item_events set product_id = keep, updated_at = t where product_id = any(merged);
  update public.receipt_lines set product_id = keep where product_id = any(merged);

  update public.products p
  set is_staple = p.is_staple or exists (select 1 from public.products m where m.id = any(merged) and m.is_staple),
      times_bought = p.times_bought + coalesce((select sum(m.times_bought) from public.products m where m.id = any(merged)), 0),
      last_bought_at = greatest(p.last_bought_at, (select max(m.last_bought_at) from public.products m where m.id = any(merged))),
      barcode = coalesce(p.barcode, (select m.barcode from public.products m where m.id = any(merged) and m.barcode is not null limit 1)),
      updated_at = t
  where p.id = keep;

  -- A picture from a merged product, only when the kept one has none.
  update public.products p
  set image_path = m.image_path, image_source = m.image_source, image_source_url = m.image_source_url, off_code = coalesce(p.off_code, m.off_code)
  from (select image_path, image_source, image_source_url, off_code from public.products
        where id = any(merged) and image_path is not null
        order by array_position(merged, id) limit 1) m
  where p.id = keep and p.image_path is null;

  update public.products set deleted_at = t, updated_at = t where id = any(merged);
end;
$$;

revoke all on function public.merge_products(uuid, uuid[]) from public, anon;
grant execute on function public.merge_products(uuid, uuid[]) to authenticated, service_role;

-- The eight pairs Carl approved on 31 Dec 2026, kept one first. Skipped if already merged.
do $$
declare
  pair uuid[];
begin
  foreach pair slice 1 in array array[
    ['344ddbe4-7d66-488c-813a-b137cf30f726', 'c8df50a4-2afc-4661-89ff-1b5118a843d3'], -- Mushrooms <- Mushroom
    ['db3159b9-e03f-402d-ac27-d7b462f725a1', '123a4837-c246-4f9f-990c-1801e9db19df'], -- Orange juice <- Orange Juice
    ['1766d0ba-5b18-4514-8ed8-adc4e28636e2', '22a238fb-e426-483a-b303-2ad3c13bb349'], -- Celsius <- Celcius
    ['bcd70491-7e3c-48aa-ba25-f8acd11911c7', '895a0ab9-21f5-41ab-8779-335dd772f3e1'], -- Yogurt <- Yogurts
    ['8d51fd1b-bf82-43d7-b9f7-b205eab801a1', '9afc606c-c1e7-4a1b-a218-6a0a774226d2'], -- Sultana bran <- Sultana Bran
    ['e5c326ea-3a55-44f9-941a-c4889fdcc93d', 'aa4eff87-f5a8-4c02-bf5a-27848f14146a'], -- Pizza base <- Pizza bases
    ['31faa20b-0d90-4a95-8e39-603ef0db96bb', '53a4cfd3-d0d1-47d9-819f-851c32a2d6f9'], -- Bread wonder wholemeal <- Bread - wonder white wholemeal
    ['baa58d56-66f3-45b9-bf2f-4413931c0919', '97638959-4efa-4c18-89e4-da96f20fe498']  -- Sour cream <- Small sour cream
  ]::uuid[][] loop
    if exists (select 1 from public.products where id = pair[1] and deleted_at is null)
       and exists (select 1 from public.products where id = pair[2] and deleted_at is null) then
      perform public.merge_products(pair[1], array[pair[2]]);
    end if;
  end loop;
end;
$$;

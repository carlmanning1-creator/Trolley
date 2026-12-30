-- Carl asked (30 Dec 2026) to merge the household's three tomato products into one:
-- "Tomatos" and "Tomato" fold into "Tomatoes" (the staple). Everything that pointed at them
-- (list items, purchases, meal ingredients, history, receipt lines) now points at "Tomatoes",
-- so history and Running low keep every purchase. The two extra products are hidden
-- (deleted_at), not removed. Each change bumps updated_at so phones pick it up.
do $$
declare
  keep constant uuid := 'aa579aa7-f5e0-4e17-aff2-8a547837f9ab';
  gone constant uuid[] := array['e8be97df-090d-4283-b44a-f02aa7b786b5', '276ab08f-88e1-427d-85d5-b90a78e62ff1']::uuid[];
  t constant timestamptz := now();
begin
  -- Only if all three still exist in the same household as expected.
  if (select count(*) from public.products
      where id = any(gone || keep) and deleted_at is null
        and household_id = (select household_id from public.products where id = keep)) <> 3 then
    raise notice 'Tomato products not as expected; nothing merged';
    return;
  end if;

  update public.list_items set product_id = keep, updated_at = t where product_id = any(gone);
  update public.purchases set product_id = keep, updated_at = t where product_id = any(gone);
  update public.meal_ingredients set product_id = keep, name = 'Tomatoes', updated_at = t where product_id = any(gone);
  update public.item_events set product_id = keep, updated_at = t where product_id = any(gone);
  update public.receipt_lines set product_id = keep where product_id = any(gone);

  update public.products p
  set times_bought = p.times_bought + coalesce((select sum(times_bought) from public.products where id = any(gone)), 0),
      last_bought_at = greatest(p.last_bought_at, (select max(last_bought_at) from public.products where id = any(gone))),
      updated_at = t
  where p.id = keep;

  update public.products set deleted_at = t, updated_at = t where id = any(gone);
end;
$$;

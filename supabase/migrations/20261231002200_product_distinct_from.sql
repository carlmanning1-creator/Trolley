-- "They're different" on Tidy up products (31 Dec 2026): each product remembers the products
-- someone said are not the same thing, so that pair is never suggested for merging again.
alter table public.products add column if not exists distinct_from uuid[] not null default '{}';

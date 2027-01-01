-- A recipe photo or screenshot kept on a meal (Jan 2027), for checking ingredients and
-- following the cooking steps. Stored in the household's folder of the product-images bucket.
alter table public.meals add column if not exists recipe_image_path text;

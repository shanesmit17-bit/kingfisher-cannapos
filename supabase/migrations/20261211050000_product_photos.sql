-- Product photos (Shane, 11 Dec): snap or upload a photo per product, shown on product cards, stock and checkout.
-- Photos are shrunk on the device (max 1024 px JPEG) and stored in a public "product-images" bucket under <org id>/.
-- Product photos aren't personal data, so a public bucket keeps them fast to load; only managers/owners can write.

alter table public.products
  add column image_path text check (image_path is null or image_path ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}-[0-9]+\.jpg$');

create or replace function public.set_product_image(p_product_id uuid, p_path text)
returns void language plpgsql security definer set search_path = public
as $$
declare v_org uuid := public.my_org_id();
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can change product photos'; end if;
  if not exists (select 1 from public.products where id = p_product_id and organisation_id = v_org) then raise exception 'Product not found'; end if;
  if p_path is not null and (split_part(p_path, '/', 1) <> v_org::text or split_part(p_path, '/', 2) not like p_product_id::text || '-%') then
    raise exception 'That photo doesn''t belong to this product';
  end if;
  update public.products set image_path = p_path where id = p_product_id;
end $$;
revoke all on function public.set_product_image(uuid, text) from public, anon;
grant execute on function public.set_product_image(uuid, text) to authenticated;

-- find_products also returns the photo.
drop function public.find_products(uuid, text, uuid);
create function public.find_products(p_shop_id uuid, p_query text, p_category_id uuid)
returns table (id uuid, name text, brand text, strain text, strain_type text, category_id uuid, category_name text, sell_by public.sell_by,
               size_label text, price_cents bigint, thc_pct numeric, cbd_pct numeric, on_hand numeric, low_stock_at numeric, matched_code boolean,
               image_path text)
language plpgsql stable security definer set search_path = public
as $$
declare v_org uuid := public.my_org_id(); v_q text := trim(coalesce(p_query, ''));
begin
  if v_org is null or not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  return query
    with hits as (
      select distinct c.product_id, true as by_code from public.product_codes c
       where v_q <> '' and c.organisation_id = v_org and c.code in (v_q, upper(v_q))
    ), stock as (
      select s.product_id, s.on_hand from public.shop_stock(p_shop_id) s
    )
    select p.id, p.name, p.brand, p.strain, p.strain_type, p.category_id, cat.name, p.sell_by, p.size_label, p.price_cents,
           p.thc_pct, p.cbd_pct, coalesce(st.on_hand, 0), p.low_stock_at, h.by_code is not null, p.image_path
      from public.products p
      join public.categories cat on cat.id = p.category_id
      left join hits h on h.product_id = p.id
      left join stock st on st.product_id = p.id
     where p.organisation_id = v_org and p.archived_at is null and p.active
       and (p_category_id is null or p.category_id = p_category_id)
       and (v_q = '' or h.product_id is not null
            or p.name ilike '%' || v_q || '%' or p.brand ilike '%' || v_q || '%' or p.strain ilike '%' || v_q || '%')
     order by (h.product_id is not null) desc, cat.sort, p.name
     limit 200;
end $$;
revoke all on function public.find_products(uuid, text, uuid) from public, anon;
grant execute on function public.find_products(uuid, text, uuid) to authenticated;

-- Storage bucket + write rules (skipped where there is no storage schema, e.g. the local test database).
do $do$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('product-images', 'product-images', true, 2097152, array['image/jpeg'])
    on conflict (id) do update set public = true, file_size_limit = 2097152, allowed_mime_types = array['image/jpeg'];

    execute $p$create policy product_images_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'product-images' and public.is_manager_or_owner() and (storage.foldername(name))[1] = public.my_org_id()::text)$p$;
    execute $p$create policy product_images_update on storage.objects for update to authenticated
      using (bucket_id = 'product-images' and public.is_manager_or_owner() and (storage.foldername(name))[1] = public.my_org_id()::text)$p$;
    execute $p$create policy product_images_delete on storage.objects for delete to authenticated
      using (bucket_id = 'product-images' and public.is_manager_or_owner() and (storage.foldername(name))[1] = public.my_org_id()::text)$p$;
  end if;
end $do$;

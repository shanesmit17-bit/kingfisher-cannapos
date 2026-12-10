-- KingFisher CannaPOS · Stage 3: Products and stock
-- One catalogue per business (every product type), many barcodes/QR codes per product,
-- suppliers, stock batches (each with supplier and cost price) and an append-only stock ledger.
-- Quantities: grams to 3 decimals for weighed products, whole numbers for unit products.
-- Money: whole cents. Prices include VAT. Cost prices are only visible to managers and owners.

create type public.sell_by as enum ('gram', 'unit');
create type public.stock_reason as enum ('receive', 'sale', 'refund', 'count', 'waste', 'correction', 'transfer_in', 'transfer_out');

-- ───────────────────────── Tables ─────────────────────────
create table public.categories (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  name             text not null check (length(trim(name)) between 2 and 40),
  sell_by          public.sell_by not null default 'unit',
  counts_to_limit  boolean not null default false,     -- counts towards a member's gram limit
  icon             text not null default 'box',
  sort             int not null default 100,
  archived_at      timestamptz,
  unique (organisation_id, name)
);

create table public.suppliers (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  name             text not null check (length(trim(name)) between 2 and 120),
  contact_name     text,
  phone            text,
  email            text,
  notes            text check (notes is null or length(notes) <= 1000),
  created_at       timestamptz not null default now(),
  archived_at      timestamptz,
  unique (organisation_id, name)
);

create table public.products (
  id                  uuid primary key default gen_random_uuid(),
  organisation_id     uuid not null references public.organisations(id),
  category_id         uuid not null references public.categories(id),
  name                text not null check (length(trim(name)) between 2 and 80),
  brand               text,
  strain              text,
  strain_type         text check (strain_type is null or strain_type in ('indica', 'sativa', 'hybrid', 'cbd')),
  thc_pct             numeric(5,2) check (thc_pct is null or thc_pct between 0 and 100),
  cbd_pct             numeric(5,2) check (cbd_pct is null or cbd_pct between 0 and 100),
  size_label          text check (size_label is null or length(size_label) <= 30),   -- e.g. "1 ml", "10 mg", "King size"
  sell_by             public.sell_by not null,
  price_cents         bigint not null check (price_cents >= 0),                     -- per gram or per unit, VAT included
  vat_rate            numeric(4,2) not null default 15 check (vat_rate between 0 and 50),
  counts_to_limit     boolean not null default false,
  grams_per_unit      numeric(8,3) check (grams_per_unit is null or grams_per_unit > 0), -- e.g. pre-roll 1 g, for limits
  low_stock_at        numeric(12,3) check (low_stock_at is null or low_stock_at >= 0),
  description         text check (description is null or length(description) <= 1000),
  active              boolean not null default true,
  created_at          timestamptz not null default now(),
  created_by          uuid references public.staff(id),
  archived_at         timestamptz
);
create index products_org_idx on public.products (organisation_id, category_id) where archived_at is null;
create index products_name_idx on public.products (organisation_id, lower(name));

create table public.product_codes (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  product_id       uuid not null references public.products(id),
  code             text not null check (length(code) between 4 and 64 and code !~ '\s'),
  kind             text not null check (kind in ('barcode', 'qr', 'label')),
  created_at       timestamptz not null default now(),
  unique (organisation_id, code)
);
create index product_codes_product_idx on public.product_codes (product_id);

create table public.stock_batches (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  product_id       uuid not null references public.products(id),
  supplier_id      uuid not null references public.suppliers(id),
  batch_code       text not null check (length(trim(batch_code)) between 1 and 40),
  cost_cents       bigint not null check (cost_cents >= 0),     -- per gram or per unit, as delivered
  received_qty     numeric(12,3) not null check (received_qty > 0),
  expiry_date      date,
  received_at      timestamptz not null default now(),
  received_by      uuid references public.staff(id),
  notes            text check (notes is null or length(notes) <= 500)
);
create index stock_batches_shop_product_idx on public.stock_batches (shop_id, product_id);

-- The stock ledger: quantities are never overwritten, every change is a new line.
create table public.stock_moves (
  id               bigint generated always as identity primary key,
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  product_id       uuid not null references public.products(id),
  batch_id         uuid not null references public.stock_batches(id),
  qty_delta        numeric(12,3) not null check (qty_delta <> 0),
  reason           public.stock_reason not null,
  note             text check (note is null or length(note) <= 300),
  sale_id          uuid,                                          -- linked in Stage 4
  created_by       uuid references public.staff(id),
  created_at       timestamptz not null default now()
);
create index stock_moves_batch_idx on public.stock_moves (batch_id);
create index stock_moves_shop_time_idx on public.stock_moves (shop_id, created_at desc);

create trigger stock_moves_no_update before update or delete on public.stock_moves
  for each row execute function public.audit_log_is_append_only();

create trigger audit_categories    after insert or update or delete on public.categories    for each row execute function public.audit_row();
create trigger audit_suppliers     after insert or update or delete on public.suppliers     for each row execute function public.audit_row();
create trigger audit_products      after insert or update or delete on public.products      for each row execute function public.audit_row();
create trigger audit_product_codes after insert or update or delete on public.product_codes for each row execute function public.audit_row();
create trigger audit_stock_batches after insert or update or delete on public.stock_batches for each row execute function public.audit_row();

-- ───────────────────────── Default categories ─────────────────────────
create or replace function public.seed_categories(p_org uuid)
returns void language sql security definer set search_path = public
as $$
  insert into public.categories (organisation_id, name, sell_by, counts_to_limit, icon, sort) values
    (p_org, 'Flower',              'gram', true,  'flower',      10),
    (p_org, 'Pre-rolls',           'unit', true,  'preroll',     20),
    (p_org, 'Edibles',             'unit', false, 'edible',      30),
    (p_org, 'Vapes',               'unit', false, 'vape',        40),
    (p_org, 'Vape refills',        'unit', false, 'cartridge',   50),
    (p_org, 'Concentrates',        'gram', true,  'concentrate', 60),
    (p_org, 'THC oil',             'unit', false, 'oil',         70),
    (p_org, 'CBD',                 'unit', false, 'cbd',         80),
    (p_org, 'Glass',               'unit', false, 'glass',       90),
    (p_org, 'Accessories',         'unit', false, 'accessory',  100)
  on conflict (organisation_id, name) do nothing
$$;
revoke execute on function public.seed_categories(uuid) from public, anon, authenticated;

create or replace function public.seed_categories_for_new_org()
returns trigger language plpgsql security definer set search_path = public
as $$ begin perform public.seed_categories(new.id); return new; end $$;
create trigger organisations_seed_categories after insert on public.organisations
  for each row execute function public.seed_categories_for_new_org();

select public.seed_categories(id) from public.organisations;

-- ───────────────────────── Row-level security ─────────────────────────
alter table public.categories    enable row level security;
alter table public.suppliers     enable row level security;
alter table public.products      enable row level security;
alter table public.product_codes enable row level security;
alter table public.stock_batches enable row level security;
alter table public.stock_moves   enable row level security;

create policy categories_read on public.categories for select to authenticated
  using (organisation_id = public.my_org_id() and public.session_ok());
create policy products_read on public.products for select to authenticated
  using (organisation_id = public.my_org_id() and public.session_ok());
create policy product_codes_read on public.product_codes for select to authenticated
  using (organisation_id = public.my_org_id() and public.session_ok());
-- Suppliers, batches (cost prices) and the ledger: managers and owners only.
create policy suppliers_read on public.suppliers for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner());
create policy batches_read on public.stock_batches for select to authenticated
  using (public.is_manager_or_owner() and public.can_access_shop(shop_id));
create policy moves_read on public.stock_moves for select to authenticated
  using (public.is_manager_or_owner() and public.can_access_shop(shop_id));

revoke all on public.categories, public.suppliers, public.products, public.product_codes, public.stock_batches, public.stock_moves from anon, authenticated;
grant select on public.categories, public.suppliers, public.products, public.product_codes, public.stock_batches, public.stock_moves to authenticated;
grant all on public.categories, public.suppliers, public.products, public.product_codes, public.stock_batches, public.stock_moves to service_role;

-- ───────────────────────── Helpers ─────────────────────────
create or replace function private.require_lead() returns public.staff
language plpgsql stable security definer set search_path = public
as $$
declare v public.staff := public.current_staff();
begin
  if v.id is null or not public.is_manager_or_owner() then
    raise exception 'Only a verified manager or owner can do this';
  end if;
  perform set_config('app.actor_staff_id', v.id::text, true);
  return v;
end $$;
revoke all on function private.require_lead() from public, anon, authenticated;

create or replace function private.check_qty(p_sell_by public.sell_by, p_qty numeric) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_sell_by = 'unit' and p_qty <> trunc(p_qty) then raise exception 'Unit products are counted in whole numbers'; end if;
end $$;
revoke all on function private.check_qty(public.sell_by, numeric) from public, anon, authenticated;

-- ───────────────────────── Catalogue actions ─────────────────────────

create or replace function public.save_category(p_id uuid, p_name text, p_sell_by public.sell_by, p_counts_to_limit boolean, p_archived boolean)
returns public.categories
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v public.categories;
begin
  if p_id is null then
    insert into public.categories (organisation_id, name, sell_by, counts_to_limit, sort)
    values (v_me.organisation_id, trim(p_name), p_sell_by, coalesce(p_counts_to_limit, false),
            coalesce((select max(sort) + 10 from public.categories where organisation_id = v_me.organisation_id), 10))
    returning * into v;
  else
    update public.categories set name = trim(p_name), sell_by = p_sell_by, counts_to_limit = coalesce(p_counts_to_limit, false),
           archived_at = case when p_archived then coalesce(archived_at, now()) else null end
     where id = p_id and organisation_id = v_me.organisation_id returning * into v;
    if v.id is null then raise exception 'Category not found'; end if;
  end if;
  return v;
end $$;

create or replace function public.save_supplier(p_id uuid, p_name text, p_contact_name text, p_phone text, p_email text, p_notes text, p_archived boolean)
returns public.suppliers
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v public.suppliers;
begin
  if p_id is null then
    insert into public.suppliers (organisation_id, name, contact_name, phone, email, notes)
    values (v_me.organisation_id, trim(p_name), nullif(trim(p_contact_name), ''), public.norm_phone(p_phone), nullif(lower(trim(p_email)), ''), nullif(trim(p_notes), ''))
    returning * into v;
  else
    update public.suppliers set name = trim(p_name), contact_name = nullif(trim(p_contact_name), ''), phone = public.norm_phone(p_phone),
           email = nullif(lower(trim(p_email)), ''), notes = nullif(trim(p_notes), ''),
           archived_at = case when p_archived then coalesce(archived_at, now()) else null end
     where id = p_id and organisation_id = v_me.organisation_id returning * into v;
    if v.id is null then raise exception 'Supplier not found'; end if;
  end if;
  return v;
end $$;

-- Create or update a product. p jsonb keys match the products columns; p_codes are barcodes/QR codes to keep.
-- Every product also gets a CannaPOS label code (KFP-XXXXXXXX) for printing QR labels.
create or replace function public.save_product(p_id uuid, p jsonb, p_codes text[])
returns public.products
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := private.require_lead();
  v public.products;
  v_cat public.categories;
  v_code text;
  v_clash text;
begin
  select * into v_cat from public.categories where id = (p ->> 'category_id')::uuid and organisation_id = v_me.organisation_id;
  if v_cat.id is null then raise exception 'Choose a category'; end if;

  if p_id is null then
    insert into public.products (organisation_id, category_id, name, brand, strain, strain_type, thc_pct, cbd_pct, size_label, sell_by,
                                 price_cents, vat_rate, counts_to_limit, grams_per_unit, low_stock_at, description, created_by)
    values (v_me.organisation_id, v_cat.id, trim(p ->> 'name'), nullif(trim(p ->> 'brand'), ''), nullif(trim(p ->> 'strain'), ''),
            nullif(p ->> 'strain_type', ''), (p ->> 'thc_pct')::numeric, (p ->> 'cbd_pct')::numeric, nullif(trim(p ->> 'size_label'), ''),
            coalesce((p ->> 'sell_by')::public.sell_by, v_cat.sell_by), (p ->> 'price_cents')::bigint, coalesce((p ->> 'vat_rate')::numeric, 15),
            coalesce((p ->> 'counts_to_limit')::boolean, v_cat.counts_to_limit), (p ->> 'grams_per_unit')::numeric,
            (p ->> 'low_stock_at')::numeric, nullif(trim(p ->> 'description'), ''), v_me.id)
    returning * into v;
    insert into public.product_codes (organisation_id, product_id, code, kind)
    values (v_me.organisation_id, v.id, 'KFP-' || upper(substr(encode(extensions.gen_random_bytes(5), 'hex'), 1, 8)), 'label');
  else
    select * into v from public.products where id = p_id and organisation_id = v_me.organisation_id for update;
    if v.id is null then raise exception 'Product not found'; end if;
    if v.sell_by <> coalesce((p ->> 'sell_by')::public.sell_by, v.sell_by) and exists (select 1 from public.stock_batches where product_id = v.id) then
      raise exception 'This product already has stock, so it can''t switch between grams and units. Make a new product instead.';
    end if;
    update public.products set
      category_id = v_cat.id, name = trim(p ->> 'name'), brand = nullif(trim(p ->> 'brand'), ''), strain = nullif(trim(p ->> 'strain'), ''),
      strain_type = nullif(p ->> 'strain_type', ''), thc_pct = (p ->> 'thc_pct')::numeric, cbd_pct = (p ->> 'cbd_pct')::numeric,
      size_label = nullif(trim(p ->> 'size_label'), ''), sell_by = coalesce((p ->> 'sell_by')::public.sell_by, sell_by),
      price_cents = (p ->> 'price_cents')::bigint, vat_rate = coalesce((p ->> 'vat_rate')::numeric, vat_rate),
      counts_to_limit = coalesce((p ->> 'counts_to_limit')::boolean, counts_to_limit), grams_per_unit = (p ->> 'grams_per_unit')::numeric,
      low_stock_at = (p ->> 'low_stock_at')::numeric, description = nullif(trim(p ->> 'description'), ''),
      active = coalesce((p ->> 'active')::boolean, active)
    where id = v.id returning * into v;
  end if;

  if p_codes is not null then
    -- Remove scanned codes no longer listed (label codes stay), then add new ones.
    delete from public.product_codes where product_id = v.id and kind <> 'label' and not (code = any (p_codes));
    foreach v_code in array p_codes loop
      v_code := trim(v_code);
      continue when v_code = '' or exists (select 1 from public.product_codes where product_id = v.id and code = v_code);
      select pr.name into v_clash from public.product_codes c join public.products pr on pr.id = c.product_id
       where c.organisation_id = v_me.organisation_id and c.code = v_code;
      if v_clash is not null then raise exception 'Code % is already used by %', v_code, v_clash; end if;
      insert into public.product_codes (organisation_id, product_id, code, kind)
      values (v_me.organisation_id, v.id, v_code, case when v_code ~ '^[0-9]{8,14}$' then 'barcode' else 'qr' end);
    end loop;
  end if;
  return v;
end $$;

create or replace function public.archive_product(p_id uuid, p_archived boolean)
returns public.products
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v public.products;
begin
  update public.products set archived_at = case when p_archived then coalesce(archived_at, now()) else null end,
         active = not p_archived
   where id = p_id and organisation_id = v_me.organisation_id returning * into v;
  if v.id is null then raise exception 'Product not found'; end if;
  return v;
end $$;

-- ───────────────────────── Stock ─────────────────────────

-- Live stock per product for a shop (no cost prices, so budtenders can use it too).
create or replace function public.shop_stock(p_shop_id uuid)
returns table (product_id uuid, on_hand numeric, batches int, next_expiry date)
language sql stable security definer set search_path = public
as $$
  select b.product_id, coalesce(sum(m.qty), 0), count(*) filter (where coalesce(m.qty, 0) > 0)::int,
         min(b.expiry_date) filter (where coalesce(m.qty, 0) > 0)
    from public.stock_batches b
    left join lateral (select sum(qty_delta) qty from public.stock_moves where batch_id = b.id) m on true
   where b.shop_id = p_shop_id and public.can_access_shop(p_shop_id)
   group by b.product_id
$$;

-- Batches with what's left in each (managers/owners: includes cost and supplier).
create or replace function public.shop_batches(p_shop_id uuid, p_product_id uuid)
returns table (id uuid, product_id uuid, supplier_id uuid, supplier_name text, batch_code text, cost_cents bigint,
               received_qty numeric, on_hand numeric, expiry_date date, received_at timestamptz, received_by_name text)
language sql stable security definer set search_path = public
as $$
  select b.id, b.product_id, b.supplier_id, s.name, b.batch_code, b.cost_cents, b.received_qty,
         coalesce((select sum(qty_delta) from public.stock_moves where batch_id = b.id), 0),
         b.expiry_date, b.received_at, st.full_name
    from public.stock_batches b
    join public.suppliers s on s.id = b.supplier_id
    left join public.staff st on st.id = b.received_by
   where b.shop_id = p_shop_id and (p_product_id is null or b.product_id = p_product_id)
     and public.is_manager_or_owner() and public.can_access_shop(p_shop_id)
   order by b.received_at desc
$$;

-- A delivery: creates the batch and its first ledger line.
create or replace function public.receive_stock(p_shop_id uuid, p_product_id uuid, p_supplier_id uuid, p_batch_code text,
                                                p_qty numeric, p_cost_cents bigint, p_expiry date, p_note text)
returns public.stock_batches
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v_p public.products; v_b public.stock_batches;
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  select * into v_p from public.products where id = p_product_id and organisation_id = v_me.organisation_id and archived_at is null;
  if v_p.id is null then raise exception 'Product not found'; end if;
  if not exists (select 1 from public.suppliers where id = p_supplier_id and organisation_id = v_me.organisation_id and archived_at is null) then
    raise exception 'Choose a supplier';
  end if;
  if coalesce(p_qty, 0) <= 0 then raise exception 'Enter how much arrived'; end if;
  perform private.check_qty(v_p.sell_by, p_qty);
  if coalesce(p_cost_cents, -1) < 0 then raise exception 'Enter the cost price'; end if;

  insert into public.stock_batches (organisation_id, shop_id, product_id, supplier_id, batch_code, cost_cents, received_qty, expiry_date, received_by, notes)
  values (v_me.organisation_id, p_shop_id, v_p.id, p_supplier_id, upper(trim(p_batch_code)), p_cost_cents, p_qty, p_expiry, v_me.id, nullif(trim(p_note), ''))
  returning * into v_b;
  insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, created_by)
  values (v_me.organisation_id, p_shop_id, v_p.id, v_b.id, p_qty, 'receive', nullif(trim(p_note), ''), v_me.id);
  return v_b;
end $$;

-- Waste, correction or a stock count. For a count, p_qty is what is physically on the shelf; otherwise it is the change.
create or replace function public.adjust_stock(p_batch_id uuid, p_reason public.stock_reason, p_qty numeric, p_note text)
returns numeric
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v_b public.stock_batches; v_p public.products; v_now numeric; v_delta numeric;
begin
  select * into v_b from public.stock_batches where id = p_batch_id and organisation_id = v_me.organisation_id for update;
  if v_b.id is null or not public.can_access_shop(v_b.shop_id) then raise exception 'Batch not found'; end if;
  if p_reason not in ('waste', 'correction', 'count') then raise exception 'Choose waste, correction or count'; end if;
  if length(trim(coalesce(p_note, ''))) < 3 then raise exception 'Give a short reason'; end if;
  select * into v_p from public.products where id = v_b.product_id;
  select coalesce(sum(qty_delta), 0) into v_now from public.stock_moves where batch_id = v_b.id;

  v_delta := case p_reason when 'count' then p_qty - v_now when 'waste' then -abs(p_qty) else p_qty end;
  perform private.check_qty(v_p.sell_by, abs(coalesce(p_qty, 0)));
  if p_reason = 'count' and p_qty < 0 then raise exception 'A count cannot be negative'; end if;
  if v_now + v_delta < 0 then raise exception 'Only % left in this batch', v_now; end if;
  if v_delta = 0 then return v_now; end if;

  insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, created_by)
  values (v_me.organisation_id, v_b.shop_id, v_b.product_id, v_b.id, v_delta, p_reason, left(trim(p_note), 300), v_me.id);
  return v_now + v_delta;
end $$;

-- Find products for a shop by name, brand, strain, barcode/QR/label code. Returns price and stock, never cost.
create or replace function public.find_products(p_shop_id uuid, p_query text, p_category_id uuid)
returns table (id uuid, name text, brand text, strain text, strain_type text, category_id uuid, category_name text, sell_by public.sell_by,
               size_label text, price_cents bigint, thc_pct numeric, cbd_pct numeric, on_hand numeric, low_stock_at numeric, matched_code boolean)
language plpgsql stable security definer set search_path = public
as $$
declare v_org uuid := public.my_org_id(); v_q text := trim(coalesce(p_query, ''));
begin
  if v_org is null or not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  return query
    with hits as (
      select c.product_id, true as by_code from public.product_codes c
       where v_q <> '' and c.organisation_id = v_org and c.code = upper(v_q) or (c.organisation_id = v_org and c.code = v_q)
    ), stock as (
      select s.product_id, s.on_hand from public.shop_stock(p_shop_id) s
    )
    select p.id, p.name, p.brand, p.strain, p.strain_type, p.category_id, cat.name, p.sell_by, p.size_label, p.price_cents,
           p.thc_pct, p.cbd_pct, coalesce(st.on_hand, 0), p.low_stock_at, h.by_code is not null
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

-- ───────────────────────── Function privileges ─────────────────────────
revoke execute on function
  public.save_category(uuid, text, public.sell_by, boolean, boolean),
  public.save_supplier(uuid, text, text, text, text, text, boolean),
  public.save_product(uuid, jsonb, text[]), public.archive_product(uuid, boolean),
  public.shop_stock(uuid), public.shop_batches(uuid, uuid),
  public.receive_stock(uuid, uuid, uuid, text, numeric, bigint, date, text),
  public.adjust_stock(uuid, public.stock_reason, numeric, text),
  public.find_products(uuid, text, uuid),
  public.seed_categories_for_new_org()
from public, anon;
grant execute on function
  public.save_category(uuid, text, public.sell_by, boolean, boolean),
  public.save_supplier(uuid, text, text, text, text, text, boolean),
  public.save_product(uuid, jsonb, text[]), public.archive_product(uuid, boolean),
  public.shop_stock(uuid), public.shop_batches(uuid, uuid),
  public.receive_stock(uuid, uuid, uuid, text, numeric, bigint, date, text),
  public.adjust_stock(uuid, public.stock_reason, numeric, text),
  public.find_products(uuid, text, uuid)
to authenticated;
grant usage, select on all sequences in schema public to service_role;

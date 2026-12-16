-- Bug list 2 (Shane, 16-17 Dec 2026). Add-only: nothing is renamed or dropped.
--   A2  Licence console: a licence whose owner already works inside a business is "set up"; clear the stray suspension.
--   B   Receive stock: several lines at once from a purchase order, a supplier or "Other"; sell price typed at receive;
--       market products show in Inventory (they were hidden because they start "not on sale"); partial deliveries need a reason.
--   C1  Fuller cash-up: card and on-account totals counted against the system, differences wait for manager approval.
--   C2  On account at checkout: remaining balance and last purchase.
-- Every new table has row-level security (each shop sees only its own rows) and every rule is checked in the database.

-- ───────────────────────── A2: licence status ─────────────────────────

-- The business an owner already works in, when the licence itself was never "set up" (e.g. the investor joined the KingFisher business).
create or replace function private.licence_joined_org(l public.licences) returns uuid
language sql stable security definer set search_path = public as $$
  select s.organisation_id
    from public.staff s left join auth.users u on u.id = s.user_id
   where l.organisation_id is null and s.active and s.role = 'owner'
     and lower(coalesce(u.email, s.email)) = lower(l.owner_email)
   limit 1
$$;
revoke all on function private.licence_joined_org(public.licences) from public, anon, authenticated;

create or replace function private.licence_state(l public.licences) returns text
language sql stable as $$
  select case
    when l.suspended_at is not null then 'suspended'
    when l.organisation_id is null and private.licence_joined_org(l) is null then 'invited'
    when l.ends_at is not null and l.ends_at <= now() then 'overdue'
    when l.ends_at is not null and l.ends_at <= now() + interval '14 days' then 'due_soon'
    else 'active' end
$$;

create or replace function public.console_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_platform_admin();
  return jsonb_build_object(
    'clients', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'licence_no', l.licence_no, 'business_name', l.business_name, 'owner_email', l.owner_email, 'package', l.package,
        'shops_allowed', l.shops_allowed, 'starts_at', l.starts_at, 'ends_at', l.ends_at, 'state', private.licence_state(l),
        'suspended_reason', l.suspended_reason, 'organisation', o.name,
        'joined', l.organisation_id is null and eo.id is not null,
        'shops', (select count(*) from public.shops s where s.organisation_id = eo.id and s.archived_at is null),
        'staff', (select count(*) from public.staff s where s.organisation_id = eo.id and s.active),
        'last_sale_at', (select max(created_at) from public.sales s where s.organisation_id = eo.id)
      ) order by l.licence_no)
        from public.licences l
        cross join lateral (select coalesce(l.organisation_id, private.licence_joined_org(l)) as id) eo
        left join public.organisations o on o.id = eo.id), '[]'::jsonb),
    'income', coalesce((
      select jsonb_agg(jsonb_build_object('month', m, 'amount_cents', amt) order by m desc) from (
        select to_char(at at time zone 'Africa/Johannesburg', 'YYYY-MM') m, sum(amount_cents) amt
          from public.licence_events where amount_cents is not null and at > now() - interval '13 months' group by 1) x), '[]'::jsonb)
  );
end $$;

create or replace function public.console_client(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l public.licences; v_org uuid;
begin
  perform private.require_platform_admin();
  select * into l from public.licences where id = p_id;
  if l.id is null then raise exception 'Licence not found'; end if;
  v_org := coalesce(l.organisation_id, private.licence_joined_org(l));
  return to_jsonb(l) || jsonb_build_object(
    'state', private.licence_state(l),
    'joined', l.organisation_id is null and v_org is not null,
    'organisation_id', v_org,
    'organisation', (select name from public.organisations where id = v_org),
    'shops', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'code', code, 'archived', archived_at is not null) order by name)
                         from public.shops where organisation_id = v_org), '[]'::jsonb),
    'staff', coalesce((select jsonb_object_agg(role, n) from (select role, count(*) n from public.staff where organisation_id = v_org and active group by role) x), '{}'::jsonb),
    'owners', coalesce((select jsonb_agg(jsonb_build_object('name', full_name, 'email', email, 'phone', phone)) from public.staff
                          where organisation_id = v_org and role = 'owner' and active), '[]'::jsonb),
    'last_active_at', (select max(pr.last_seen_at) from public.staff_presence pr join public.staff s on s.id = pr.staff_id
                        left join auth.users u on u.id = s.user_id where lower(coalesce(u.email, s.email)) = lower(l.owner_email)),
    'last_sale_at', (select max(created_at) from public.sales where organisation_id = v_org),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.at desc) from public.licence_events e where e.licence_id = l.id), '[]'::jsonb)
  );
end $$;

-- Data fix: a suspension with no reason on a licence whose owner already works inside a business was a leftover of the 14 Dec test reset.
do $do$
declare l public.licences;
begin
  for l in select * from public.licences
            where suspended_at is not null and coalesce(trim(suspended_reason), '') = '' and organisation_id is null
              and private.licence_joined_org(licences) is not null loop
    update public.licences set suspended_at = null, suspended_reason = null where id = l.id;
    insert into public.licence_events (licence_id, action, package, detail)
    values (l.id, 'restore', l.package, 'Cleared by KingFisher: no reason was recorded, and this owner already works inside a business');
  end loop;
end $do$;

-- ───────────────────────── Photos for market products ─────────────────────────

-- A market product keeps the supplier's photo (the market-photos bucket) until the shop uploads its own.
alter table public.products add column if not exists market_photo text;
update public.products p set market_photo = ml.photos[1]
  from public.market_listings ml where p.market_listing_id = ml.id and p.market_photo is null and p.image_path is null and ml.photos[1] is not null;

create or replace function private.market_shop_product(p_org uuid, p_staff uuid, l public.market_listings, p_brand text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; c record; v_cat uuid;
begin
  select id into v from public.products where organisation_id = p_org and market_listing_id = l.id and archived_at is null limit 1;
  if v is not null then return v; end if;
  select * into c from private.category_rows() where name = l.category;
  select id into v_cat from public.categories where organisation_id = p_org and lower(name) = lower(l.category) and archived_at is null;
  if v_cat is null then
    update public.categories set archived_at = null where organisation_id = p_org and lower(name) = lower(l.category) returning id into v_cat;
  end if;
  if v_cat is null then
    insert into public.categories (organisation_id, name, sell_by, counts_to_limit, icon, sort)
    values (p_org, c.name, c.sell_by, c.lim, c.icon, coalesce((select max(sort) from public.categories where organisation_id = p_org), 0) + 10)
    returning id into v_cat;
  end if;
  insert into public.products (organisation_id, category_id, name, brand, strain, strain_type, thc_pct, cbd_pct, size_label, sell_by, price_cents,
                               counts_to_limit, grams_per_unit, description, active, created_by, market_listing_id, market_photo)
  values (p_org, v_cat, l.name, coalesce(l.brand, p_brand), l.strain, l.strain_type, l.thc_pct, l.cbd_pct, l.size_label, l.sell_by, 0,
          c.lim, case when c.lim and l.sell_by = 'unit' then coalesce(l.grams_per_unit, 1) end, left(l.description, 1000), false, p_staff, l.id, l.photos[1])
  returning id into v;
  return v;
end $$;
revoke all on function private.market_shop_product(uuid, uuid, public.market_listings, text) from public, anon, authenticated;

-- ───────────────────────── Inventory shows every product, also the ones not on sale yet ─────────────────────────

-- Same as find_products but without the "on sale" filter, so a delivery of a new market product is visible straight away.
-- A photo from the market shows as "market:<path>" until the shop uploads its own.
create or replace function public.inventory_products(p_shop_id uuid, p_query text, p_category_id uuid)
returns table (id uuid, name text, brand text, strain text, strain_type text, category_id uuid, category_name text, sell_by public.sell_by,
               size_label text, price_cents bigint, thc_pct numeric, cbd_pct numeric, on_hand numeric, low_stock_at numeric, matched_code boolean,
               image_path text, active boolean)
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
           p.thc_pct, p.cbd_pct, coalesce(st.on_hand, 0), p.low_stock_at, h.by_code is not null,
           coalesce(p.image_path, case when p.market_photo is not null then 'market:' || p.market_photo end), p.active
      from public.products p
      join public.categories cat on cat.id = p.category_id
      left join hits h on h.product_id = p.id
      left join stock st on st.product_id = p.id
     where p.organisation_id = v_org and p.archived_at is null
       and (p_category_id is null or p.category_id = p_category_id)
       and (v_q = '' or h.product_id is not null
            or p.name ilike '%' || v_q || '%' or p.brand ilike '%' || v_q || '%' or p.strain ilike '%' || v_q || '%')
     order by (h.product_id is not null) desc, cat.sort, p.name
     limit 300;
end $$;
revoke all on function public.inventory_products(uuid, text, uuid) from public, anon;
grant execute on function public.inventory_products(uuid, text, uuid) to authenticated;

-- The till list also shows the supplier's photo for a market product that has been priced.
create or replace function public.find_products(p_shop_id uuid, p_query text, p_category_id uuid)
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
           p.thc_pct, p.cbd_pct, coalesce(st.on_hand, 0), p.low_stock_at, h.by_code is not null,
           coalesce(p.image_path, case when p.market_photo is not null then 'market:' || p.market_photo end)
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

-- ───────────────────────── B: deliveries ─────────────────────────

-- One row per delivery you receive (a purchase order, a supplier, or "Other"). Several lines belong to one delivery.
create table public.stock_receipts (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  po_id            uuid references public.purchase_orders(id),
  supplier_id      uuid not null references public.suppliers(id),
  source           text not null check (source in ('po', 'supplier', 'other')),
  other_text       text check (other_text is null or length(other_text) <= 120),
  delivery_note    text check (delivery_note is null or length(delivery_note) <= 500),
  closed_order     boolean not null default false,
  keep_open_reason text check (keep_open_reason is null or length(keep_open_reason) <= 300),
  received_by      uuid references public.staff(id),
  received_at      timestamptz not null default now()
);
create index stock_receipts_po_idx on public.stock_receipts (po_id, received_at desc) where po_id is not null;
create index stock_receipts_shop_idx on public.stock_receipts (shop_id, received_at desc);
alter table public.stock_batches add column if not exists receipt_id uuid references public.stock_receipts(id);

create trigger stock_receipts_no_change before update or delete on public.stock_receipts for each row execute function private.append_only();
create trigger audit_stock_receipts after insert on public.stock_receipts for each row execute function public.audit_row();
create trigger licence_guard before insert or update or delete on public.stock_receipts for each row execute function private.enforce_licence();
alter table public.stock_receipts enable row level security;
create policy stock_receipts_read on public.stock_receipts for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner() and public.can_access_shop(shop_id));
revoke all on public.stock_receipts from anon, authenticated;
grant select on public.stock_receipts to authenticated;
grant all on public.stock_receipts to service_role;

-- The "Other" source is one plain supplier record per business; what was typed goes on the delivery.
create or replace function private.other_supplier(p_org uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid;
begin
  select id into v from public.suppliers where organisation_id = p_org and name = 'Other (no supplier)';
  if v is null then
    insert into public.suppliers (organisation_id, name, notes) values (p_org, 'Other (no supplier)', 'Used for deliveries from a source that is not a supplier')
    returning id into v;
  else
    update public.suppliers set archived_at = null where id = v and archived_at is not null;
  end if;
  return v;
end $$;
revoke all on function private.other_supplier(uuid) from public, anon, authenticated;

-- A delivery row never changes, so how an order ended (closed, or kept open and why) is its own small table.
create table public.po_outcomes (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  po_id            uuid not null references public.purchase_orders(id),
  receipt_id       uuid references public.stock_receipts(id),
  outcome          text not null check (outcome in ('closed', 'kept_open')),
  reason           text check (reason is null or length(reason) <= 300),
  created_by       uuid references public.staff(id),
  created_at       timestamptz not null default now(),
  check (outcome <> 'kept_open' or length(trim(coalesce(reason, ''))) >= 3)
);
create index po_outcomes_po_idx on public.po_outcomes (po_id, created_at desc);
create trigger po_outcomes_no_change before update or delete on public.po_outcomes for each row execute function private.append_only();
create trigger audit_po_outcomes after insert on public.po_outcomes for each row execute function public.audit_row();
create trigger licence_guard before insert or update or delete on public.po_outcomes for each row execute function private.enforce_licence();
alter table public.po_outcomes enable row level security;
create policy po_outcomes_read on public.po_outcomes for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner()
         and exists (select 1 from public.purchase_orders o where o.id = po_id and public.can_access_shop(o.shop_id)));
revoke all on public.po_outcomes from anon, authenticated;
grant select on public.po_outcomes to authenticated;
grant all on public.po_outcomes to service_role;

-- receive_delivery writes the outcome (closed or kept open with its reason) next to the delivery.
create or replace function private.record_po_outcome() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  -- Fired by the purchase order status change made inside receive_delivery.
  if new.status in ('received', 'part_received') and old.status in ('sent', 'part_received')
     and current_setting('app.receiving_receipt', true) is not null and current_setting('app.receiving_receipt', true) <> '' then
    insert into public.po_outcomes (organisation_id, po_id, receipt_id, outcome, reason, created_by)
    values (new.organisation_id, new.id, nullif(current_setting('app.receiving_receipt', true), '')::uuid,
            case when new.status = 'received' then 'closed' else 'kept_open' end,
            nullif(current_setting('app.receiving_reason', true), ''), nullif(current_setting('app.actor_staff_id', true), '')::uuid);
  end if;
  return new;
end $$;
revoke all on function private.record_po_outcome() from public, anon, authenticated;
create trigger po_outcome_on_receive after update of status on public.purchase_orders
  for each row execute function private.record_po_outcome();

-- Receive a delivery with several lines at once.
-- p_lines: [{po_line_id | product_id, batch_code, qty, cost_cents, sell_cents?, expiry?}]
-- A purchase order delivery (p_po_id): the supplier comes from the order. Otherwise a supplier (p_supplier_id) or free text (p_other_text).
-- The selling price is typed here: it is required for a product that is not on sale yet, and it switches the product on.
-- When items are still outstanding on an order, the receiver closes the order or keeps it open with a reason.
create or replace function public.receive_delivery(p_shop_id uuid, p_po_id uuid, p_supplier_id uuid, p_other_text text, p_lines jsonb,
                                                   p_delivery_note text default null, p_close boolean default false, p_keep_open_reason text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := private.require_lead(); v_po public.purchase_orders; v_sup uuid; v_src text; v_other text := nullif(trim(p_other_text), '');
  v_rec public.stock_receipts; v_line jsonb; v_pl public.purchase_order_lines; v_prod uuid; v_p public.products; v_b public.stock_batches;
  v_qty numeric; v_sell bigint; v_n int := 0; v_outstanding boolean; v_status public.po_status; v_note text; v_reason text := nullif(trim(coalesce(p_keep_open_reason, '')), '');
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one item that arrived'; end if;
  if jsonb_array_length(p_lines) > 60 then raise exception 'Too many lines in one delivery'; end if;
  if length(coalesce(p_delivery_note, '')) > 500 then raise exception 'The delivery note is too long'; end if;

  if p_po_id is not null then
    select * into v_po from public.purchase_orders where id = p_po_id and organisation_id = v_me.organisation_id for update;
    if v_po.id is null or v_po.shop_id <> p_shop_id then raise exception 'Order not found'; end if;
    if v_po.status not in ('sent', 'part_received') then raise exception 'Only a sent order can be received'; end if;
    v_sup := v_po.supplier_id; v_src := 'po';
  elsif p_supplier_id is not null then
    if not exists (select 1 from public.suppliers where id = p_supplier_id and organisation_id = v_me.organisation_id and archived_at is null) then raise exception 'Choose a supplier'; end if;
    v_sup := p_supplier_id; v_src := 'supplier';
  elsif v_other is not null and length(v_other) >= 2 then
    v_sup := private.other_supplier(v_me.organisation_id); v_src := 'other';
  else
    raise exception 'Say where this delivery came from: an order, a supplier or Other';
  end if;
  v_note := concat_ws(' · ', case when v_src = 'po' then v_po.po_no end, case when v_src = 'other' then 'From: ' || v_other end, nullif(trim(p_delivery_note), ''));

  insert into public.stock_receipts (organisation_id, shop_id, po_id, supplier_id, source, other_text, delivery_note, closed_order, keep_open_reason, received_by)
  values (v_me.organisation_id, p_shop_id, p_po_id, v_sup, v_src, case when v_src = 'other' then left(v_other, 120) end, nullif(trim(p_delivery_note), ''),
          coalesce(p_close, false), v_reason, v_me.id)
  returning * into v_rec;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::numeric, 0);
    if v_qty <= 0 then raise exception 'Enter how much arrived on every line'; end if;
    if v_src = 'po' then
      select * into v_pl from public.purchase_order_lines where id = (v_line ->> 'po_line_id')::uuid and po_id = v_po.id;
      if v_pl.id is null then raise exception 'That item is not on this order'; end if;
      v_prod := v_pl.product_id;
    else
      v_prod := (v_line ->> 'product_id')::uuid;
      v_pl := null;
    end if;
    select * into v_p from public.products where id = v_prod and organisation_id = v_me.organisation_id and archived_at is null;
    if v_p.id is null then raise exception 'Product not found'; end if;
    if length(trim(coalesce(v_line ->> 'batch_code', ''))) < 1 then raise exception 'Enter the batch or lot number of %', v_p.name; end if;

    v_sell := nullif(v_line ->> 'sell_cents', '')::bigint;
    -- null = leave the price alone; anything typed must be a real price.
    if v_sell is not null and v_sell <= 0 then raise exception 'Enter a selling price above R0 for %', v_p.name; end if;
    if (not v_p.active or v_p.price_cents = 0) and coalesce(v_sell, 0) <= 0 then
      raise exception 'Enter the selling price of % (it is not on sale yet)', v_p.name;
    end if;

    v_b := public.receive_stock(p_shop_id, v_p.id, v_sup, v_line ->> 'batch_code', v_qty, (v_line ->> 'cost_cents')::bigint,
                                nullif(v_line ->> 'expiry', '')::date, v_note);
    update public.stock_batches set receipt_id = v_rec.id, po_line_id = v_pl.id where id = v_b.id;
    if v_pl.id is not null then
      update public.purchase_order_lines set received_qty = received_qty + v_qty where id = v_pl.id;
    end if;
    if v_sell is not null and (not v_p.active or v_p.price_cents is distinct from v_sell) then
      update public.products set price_cents = v_sell, active = true where id = v_p.id;
    end if;
    v_n := v_n + 1;
  end loop;

  if v_src = 'po' then
    v_outstanding := exists (select 1 from public.purchase_order_lines where po_id = v_po.id and received_qty < qty);
    if v_outstanding and not p_close and length(coalesce(v_reason, '')) < 3 then
      raise exception 'Something is still outstanding. Close the order, or say why it stays open';
    end if;
    v_status := case when v_outstanding and not p_close then 'part_received'::public.po_status else 'received'::public.po_status end;
    perform set_config('app.receiving_receipt', v_rec.id::text, true);
    perform set_config('app.receiving_reason', coalesce(v_reason, ''), true);
    update public.purchase_orders set status = v_status, closed_at = case when v_status = 'received' then now() else null end where id = v_po.id returning * into v_po;
    perform set_config('app.receiving_receipt', '', true);
    perform set_config('app.receiving_reason', '', true);
  end if;

  return jsonb_build_object('receipt_id', v_rec.id, 'lines', v_n, 'po_status', v_po.status, 'po_no', v_po.po_no, 'closed', coalesce(v_po.status = 'received', false));
end $$;
revoke all on function public.receive_delivery(uuid, uuid, uuid, text, jsonb, text, boolean, text) from public, anon;
grant execute on function public.receive_delivery(uuid, uuid, uuid, text, jsonb, text, boolean, text) to authenticated;

-- Everything the order page shows about its deliveries and how it ended.
create or replace function public.po_history(p_po_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare o public.purchase_orders;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see orders'; end if;
  select * into o from public.purchase_orders where id = p_po_id and organisation_id = public.my_org_id();
  if o.id is null or not public.can_access_shop(o.shop_id) then raise exception 'Order not found'; end if;
  return jsonb_build_object(
    'ordered_at', coalesce(o.sent_at, o.created_at), 'ordered_by', (select full_name from public.staff where id = o.created_by),
    'expected_date', o.expected_date, 'closed_at', o.closed_at,
    'receipts', coalesce((select jsonb_agg(x order by x.received_at desc) from (
        select r.id, r.received_at, st.full_name as received_by, r.delivery_note,
               (select out.outcome from public.po_outcomes out where out.receipt_id = r.id limit 1) as outcome,
               (select out.reason from public.po_outcomes out where out.receipt_id = r.id limit 1) as reason,
               coalesce((select jsonb_agg(jsonb_build_object('name', p.name, 'sell_by', p.sell_by, 'qty', b.received_qty, 'batch', b.batch_code, 'cost_cents', b.cost_cents) order by p.name)
                           from public.stock_batches b join public.products p on p.id = b.product_id where b.receipt_id = r.id), '[]'::jsonb) as lines
          from public.stock_receipts r left join public.staff st on st.id = r.received_by where r.po_id = o.id) x), '[]'::jsonb));
end $$;
revoke all on function public.po_history(uuid) from public, anon;
grant execute on function public.po_history(uuid) to authenticated;

-- ───────────────────────── C1: fuller cash-up ─────────────────────────

alter table public.cash_ups
  add column if not exists card_counted_cents bigint check (card_counted_cents is null or card_counted_cents >= 0),
  add column if not exists account_counted_cents bigint check (account_counted_cents is null or account_counted_cents >= 0),
  add column if not exists card_variance_cents bigint,
  add column if not exists account_variance_cents bigint;

-- Who approved a cash-up that had a difference (cash_ups itself is append-only, so the approval is its own row).
create table public.cash_up_approvals (
  cash_up_id       uuid primary key references public.cash_ups(id),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  approved_by      uuid not null references public.staff(id),
  approved_at      timestamptz not null default now(),
  method           text not null check (method in ('signin', 'pin'))
);
create trigger cash_up_approvals_no_change before update or delete on public.cash_up_approvals for each row execute function private.append_only();
create trigger audit_cash_up_approvals after insert on public.cash_up_approvals for each row execute function public.audit_row();
create trigger licence_guard before insert or update or delete on public.cash_up_approvals for each row execute function private.enforce_licence();
alter table public.cash_up_approvals enable row level security;
create policy cash_up_approvals_read on public.cash_up_approvals for select to authenticated
  using (organisation_id = public.my_org_id() and public.can_access_shop(shop_id));
revoke all on public.cash_up_approvals from anon, authenticated;
grant select on public.cash_up_approvals to authenticated;
grant all on public.cash_up_approvals to service_role;

-- balanced | pending | approved | old (cash-ups from before the fuller cash-up have nothing to approve)
create or replace function private.cash_up_status(c public.cash_ups) returns text
language sql stable security definer set search_path = public as $$
  select case
    when c.card_counted_cents is null then 'old'
    when c.variance_cents = 0 and coalesce(c.card_variance_cents, 0) = 0 and coalesce(c.account_variance_cents, 0) = 0 then 'balanced'
    when exists (select 1 from public.cash_up_approvals a where a.cash_up_id = c.id) then 'approved'
    else 'pending' end
$$;
revoke all on function private.cash_up_status(public.cash_ups) from public, anon, authenticated;

-- Cash counted, card total from the machine's batch, on-account total. Any difference makes the cash-up wait for approval.
create or replace function public.cash_up_till(p_till_id uuid, p_float_cents bigint, p_counted_cash_cents bigint, p_card_counted_cents bigint,
                                               p_account_counted_cents bigint, p_notes text)
returns public.cash_ups
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_t public.tills; v_sum jsonb; v_c public.cash_ups; v_expected bigint; v_card bigint; v_acc bigint;
        v_card_sys bigint; v_acc_sys bigint;
begin
  select * into v_t from public.tills where id = p_till_id for update;
  if v_t.id is null or not public.can_access_shop(v_t.shop_id) or not public.session_ok() then raise exception 'Till not found'; end if;
  if coalesce(p_counted_cash_cents, -1) < 0 then raise exception 'Enter the cash counted in the drawer'; end if;
  v_sum := public.till_summary(v_t.id);
  v_card_sys := (v_sum ->> 'card_cents')::bigint; v_acc_sys := (v_sum ->> 'account_cents')::bigint;
  -- Left blank is fine only when the system has nothing there either.
  v_card := coalesce(p_card_counted_cents, case when v_card_sys = 0 then 0 end);
  v_acc := coalesce(p_account_counted_cents, case when v_acc_sys = 0 then 0 end);
  if v_card is null or v_card < 0 then raise exception 'Enter the total from the card machine (Yoco batch)'; end if;
  if v_acc is null or v_acc < 0 then raise exception 'Enter the on-account total you counted'; end if;
  v_expected := coalesce(p_float_cents, 0) + (v_sum ->> 'cash_cents')::bigint - (v_sum ->> 'cash_refunds_cents')::bigint;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.cash_ups (organisation_id, shop_id, till_id, staff_id, period_start, float_cents, expected_cash_cents, counted_cash_cents,
                               variance_cents, card_cents, account_cents, sales_count, sales_cents, refunds_cents, notes,
                               card_counted_cents, account_counted_cents, card_variance_cents, account_variance_cents)
  values (v_me.organisation_id, v_t.shop_id, v_t.id, v_me.id, (v_sum ->> 'since')::timestamptz, coalesce(p_float_cents, 0), v_expected,
          p_counted_cash_cents, p_counted_cash_cents - v_expected, v_card_sys, v_acc_sys,
          (v_sum ->> 'sales_count')::int, (v_sum ->> 'sales_cents')::bigint, (v_sum ->> 'refunds_cents')::bigint, nullif(trim(p_notes), ''),
          v_card, v_acc, v_card - v_card_sys, v_acc - v_acc_sys)
  returning * into v_c;
  return v_c;
end $$;

-- An old screen that still sends only the cash count: allowed only when there is no card or account money to count.
create or replace function public.cash_up_till(p_till_id uuid, p_float_cents bigint, p_counted_cash_cents bigint, p_notes text)
returns public.cash_ups
language sql security definer set search_path = public
as $$ select * from public.cash_up_till(p_till_id, p_float_cents, p_counted_cash_cents, null::bigint, null::bigint, p_notes) $$;

-- Approve a cash-up with a difference. A manager or owner signed in just approves; at a till, a manager or owner types their staff ID and PIN.
create or replace function public.approve_cash_up(p_id uuid, p_staff_code text default null, p_pin text default null)
returns jsonb
language plpgsql security definer set search_path = public, extensions
as $$
declare v_me public.staff := public.current_staff(); c public.cash_ups; v_app public.staff; v_pin public.staff_pins; v_method text;
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into c from public.cash_ups where id = p_id and organisation_id = v_me.organisation_id for update;
  if c.id is null or not public.can_access_shop(c.shop_id) then raise exception 'Cash-up not found'; end if;
  if private.cash_up_status(c) <> 'pending' then raise exception 'This cash-up does not need approval'; end if;

  if public.is_manager_or_owner() then
    v_app := v_me; v_method := 'signin';
  else
    select * into v_app from public.staff
     where staff_code = upper(trim(coalesce(p_staff_code, ''))) and active and organisation_id = v_me.organisation_id
       and (role = 'owner' or (role = 'manager' and shop_id = c.shop_id));
    if v_app.id is null then raise exception 'Staff ID or PIN is wrong'; end if;
    select * into v_pin from public.staff_pins where staff_id = v_app.id for update;
    if v_pin.staff_id is null then raise exception 'This manager has no PIN yet. Set one in Users & access'; end if;
    if v_pin.locked_until is not null and v_pin.locked_until > now() then raise exception 'Too many wrong PINs. Try again in 15 minutes'; end if;
    if v_pin.locked_until is not null then
      update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = v_app.id;
      v_pin.failed_attempts := 0;
    end if;
    if v_pin.pin_hash is distinct from extensions.crypt(coalesce(p_pin, ''), v_pin.pin_hash) then
      update public.staff_pins set failed_attempts = v_pin.failed_attempts + 1,
             locked_until = case when v_pin.failed_attempts + 1 >= 5 then now() + interval '15 minutes' end where staff_id = v_app.id;
      insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, after)
      values (v_me.organisation_id, c.shop_id, v_me.id, 'APPROVER_PIN_FAILED', jsonb_build_object('cash_up_id', c.id));
      -- Return (not raise) so the counter and the audit row are kept: five wrong tries lock the PIN.
      return jsonb_build_object('ok', false, 'error', 'Staff ID or PIN is wrong');
    end if;
    update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = v_app.id;
    v_method := 'pin';
  end if;

  perform set_config('app.actor_staff_id', v_app.id::text, true);
  insert into public.cash_up_approvals (cash_up_id, organisation_id, shop_id, approved_by, method) values (c.id, c.organisation_id, c.shop_id, v_app.id, v_method);
  return jsonb_build_object('ok', true, 'approved_by', v_app.full_name, 'method', v_method);
end $$;

-- Cash-ups with everything needed to read them: till, who, all totals, differences, approval.
-- p_till_id narrows to one till; p_pending_only lists the ones waiting for approval across the shops this person can see.
create or replace function public.cash_up_list(p_till_id uuid default null, p_pending_only boolean default false, p_limit int default 40)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_org uuid := public.my_org_id();
begin
  if v_org is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if p_pending_only and not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see approvals'; end if;
  return coalesce((select jsonb_agg(x order by x.period_end desc) from (
    select c.id, c.period_start, c.period_end, t.name as till_name, st.full_name as by_name, c.float_cents, c.expected_cash_cents, c.counted_cash_cents,
           c.variance_cents, c.card_cents, c.card_counted_cents, c.card_variance_cents, c.account_cents, c.account_counted_cents, c.account_variance_cents,
           c.sales_count, c.sales_cents, c.refunds_cents, c.notes, private.cash_up_status(c) as status,
           ap.full_name as approved_by_name, a.approved_at, a.method as approved_method, sh.name as shop_name
      from public.cash_ups c
      join public.tills t on t.id = c.till_id
      join public.shops sh on sh.id = c.shop_id
      left join public.staff st on st.id = c.staff_id
      left join public.cash_up_approvals a on a.cash_up_id = c.id
      left join public.staff ap on ap.id = a.approved_by
     where c.organisation_id = v_org and public.can_access_shop(c.shop_id)
       and (p_till_id is null or c.till_id = p_till_id)
       and (not p_pending_only or private.cash_up_status(c) = 'pending')
     order by c.period_end desc limit least(greatest(coalesce(p_limit, 40), 1), 200)) x), '[]'::jsonb);
end $$;

revoke all on function public.cash_up_till(uuid, bigint, bigint, bigint, bigint, text), public.cash_up_till(uuid, bigint, bigint, text),
  public.approve_cash_up(uuid, text, text), public.cash_up_list(uuid, boolean, int) from public, anon;
grant execute on function public.cash_up_till(uuid, bigint, bigint, bigint, bigint, text), public.cash_up_till(uuid, bigint, bigint, text),
  public.approve_cash_up(uuid, text, text), public.cash_up_list(uuid, boolean, int) to authenticated;

-- ───────────────────────── C2: On account at checkout ─────────────────────────

-- Adds the last purchase (the last one put on the account, otherwise the last sale) to the account state.
create or replace function public.member_account_state(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a public.member_accounts; v_bal bigint; v_sale public.sales; v_on_account boolean := true; v_last jsonb;
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into a from public.member_accounts where member_id = p_member_id and organisation_id = public.my_org_id();
  if a.member_id is null then return jsonb_build_object('exists', false, 'active', false); end if;
  v_bal := private.tab_balance(p_member_id);
  select s.* into v_sale from public.sales s
   where s.member_id = p_member_id and s.organisation_id = a.organisation_id and s.status = 'completed' and public.can_access_shop(s.shop_id)
     and exists (select 1 from public.sale_payments sp where sp.sale_id = s.id and sp.method = 'account')
   order by coalesce(s.offline_at, s.created_at) desc limit 1;
  if v_sale.id is null then
    v_on_account := false;
    select s.* into v_sale from public.sales s
     where s.member_id = p_member_id and s.organisation_id = a.organisation_id and s.status = 'completed' and public.can_access_shop(s.shop_id)
     order by coalesce(s.offline_at, s.created_at) desc limit 1;
  end if;
  if v_sale.id is not null then
    v_last := jsonb_build_object('at', coalesce(v_sale.offline_at, v_sale.created_at), 'sale_no', v_sale.sale_no, 'on_account', v_on_account,
      'amount_cents', case when v_on_account then (select coalesce(sum(sp.amount_cents), 0) from public.sale_payments sp where sp.sale_id = v_sale.id and sp.method = 'account') else v_sale.total_cents end,
      'item', (select l.name from public.sale_lines l where l.sale_id = v_sale.id order by l.line_cents desc, l.name limit 1),
      'more_items', greatest((select count(*) from public.sale_lines l where l.sale_id = v_sale.id) - 1, 0));
  end if;
  return jsonb_build_object('exists', true, 'active', a.status = 'active', 'status', a.status, 'reason', a.status_reason,
    'limit_cents', a.limit_cents, 'balance_cents', v_bal, 'available_cents', greatest(a.limit_cents - v_bal, 0),
    'opened_at', a.opened_at, 'status_changed_at', a.status_changed_at, 'last_purchase', v_last);
end $$;
revoke all on function public.member_account_state(uuid) from public, anon;
grant execute on function public.member_account_state(uuid) to authenticated;

-- ───────────────────────── The test-business wipe knows the newer tables ─────────────────────────
-- (receipts, order outcomes, cash-up approvals, and the member accounts / shift log from earlier phases)
create or replace function private.wipe_business(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  steps text[] := array[
    'delete from public.support_tickets where organisation_id = $1',
    'delete from public.market_messages where po_id in (select id from public.purchase_orders where organisation_id = $1)',
    'delete from public.market_ratings where organisation_id = $1',
    'delete from public.refund_lines where refund_id in (select id from public.refunds where organisation_id = $1)',
    'delete from public.refunds where organisation_id = $1',
    'delete from public.sale_payments where sale_id in (select id from public.sales where organisation_id = $1)',
    'delete from public.loyalty_points where organisation_id = $1',
    'delete from public.account_payments where organisation_id = $1',
    'delete from public.sale_lines where sale_id in (select id from public.sales where organisation_id = $1)',
    'delete from public.sales where organisation_id = $1',
    'delete from public.cash_up_approvals where organisation_id = $1',
    'delete from public.cash_ups where organisation_id = $1',
    'delete from public.stock_take_lines where take_id in (select id from public.stock_takes where organisation_id = $1)',
    'delete from public.stock_takes where organisation_id = $1',
    'delete from public.stock_moves where organisation_id = $1',
    'delete from public.po_outcomes where organisation_id = $1',
    'delete from public.stock_receipts where organisation_id = $1',
    'delete from public.stock_batches where organisation_id = $1',
    'delete from public.purchase_order_lines where organisation_id = $1',
    'delete from public.purchase_orders where organisation_id = $1',
    'delete from public.product_codes where organisation_id = $1',
    'delete from public.products where organisation_id = $1',
    'delete from public.categories where organisation_id = $1',
    'delete from public.suppliers where organisation_id = $1',
    'delete from public.retention_queue where member_id in (select id from public.members where organisation_id = $1)',
    'delete from public.member_consents where organisation_id = $1',
    'delete from public.member_identity where organisation_id = $1',
    'delete from public.member_accounts where organisation_id = $1',
    'delete from public.members where organisation_id = $1',
    'delete from public.imports where organisation_id = $1',
    'delete from public.staff_presence where organisation_id = $1',
    'delete from public.staff_pins where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.staff_rights where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.staff_till_binding where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.till_secrets where till_id in (select t.id from public.tills t join public.shops s on s.id = t.shop_id where s.organisation_id = $1)',
    'delete from public.tills where shop_id in (select id from public.shops where organisation_id = $1)',
    'delete from public.platform_admins where user_id in (select user_id from public.staff where organisation_id = $1 and user_id is not null)',
    'delete from public.staff_shifts where organisation_id = $1',
    'delete from public.staff where organisation_id = $1',
    'delete from public.shops where organisation_id = $1',
    'delete from public.subscriptions where licence_id in (select id from public.licences where organisation_id = $1)',
    'delete from public.billing_invoices where licence_id in (select id from public.licences where organisation_id = $1)',
    'delete from public.licence_events where licence_id in (select id from public.licences where organisation_id = $1)',
    'delete from public.licences where organisation_id = $1',
    'delete from public.audit_log where organisation_id = $1',
    'delete from public.organisations where id = $1'];
  done boolean[] := array_fill(false, array[cardinality(steps)]);
  v_pass int := 0; v_progress boolean; i int; v_left text; v_err text; v_found int;
begin
  perform set_config('kingfisher.wipe', 'on', true);
  loop
    v_pass := v_pass + 1; v_progress := false;
    for i in 1 .. cardinality(steps) loop
      continue when done[i];
      begin
        execute steps[i] using p_org;
        done[i] := true; v_progress := true;
      exception when foreign_key_violation then v_err := sqlerrm;   -- a row elsewhere still points here: try again next pass
      end;
    end loop;
    exit when not v_progress or v_pass > 12 or not (false = any(done));
  end loop;
  perform set_config('kingfisher.wipe', '', true);
  if false = any(done) then
    raise exception 'The test business could not be wiped completely (%). Nothing was deleted.', v_err;
  end if;
  -- Anything that still names this business means a table was added later without being listed above: stop.
  for v_left in
    select c.table_name from information_schema.columns c join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
     where c.table_schema = 'public' and c.column_name = 'organisation_id'
  loop
    v_found := null;
    execute format('select 1 from public.%I where organisation_id = $1 limit 1', v_left) using p_org into v_found;
    if v_found is not null then raise exception 'The test business still has rows in %. Nothing was deleted.', v_left; end if;
  end loop;
end $$;
revoke all on function private.wipe_business(uuid) from public, anon, authenticated;

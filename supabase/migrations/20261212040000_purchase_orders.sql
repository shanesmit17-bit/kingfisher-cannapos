-- Phase E: purchase orders and supplier pages.
-- Two new tables (orders + their lines). Receiving an order line reuses receive_stock, so every
-- delivery still lands in stock_batches + the stock ledger exactly like a walk-in delivery.
-- No owner approval step (Shane, 11 Dec): any manager or owner can draft, send and receive.

create type public.po_status as enum ('draft', 'sent', 'part_received', 'received', 'cancelled');

create table public.purchase_orders (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  supplier_id      uuid not null references public.suppliers(id),
  po_no            text not null,
  status           public.po_status not null default 'draft',
  note             text check (note is null or length(note) <= 500),
  expected_date    date,
  created_by       uuid references public.staff(id),
  created_at       timestamptz not null default now(),
  sent_at          timestamptz,
  closed_at        timestamptz,
  unique (organisation_id, po_no)
);
create index purchase_orders_shop_idx on public.purchase_orders (shop_id, created_at desc);
create index purchase_orders_supplier_idx on public.purchase_orders (supplier_id);

create table public.purchase_order_lines (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  po_id            uuid not null references public.purchase_orders(id) on delete cascade,
  product_id       uuid not null references public.products(id),
  qty              numeric(12,3) not null check (qty > 0),
  cost_cents       bigint not null check (cost_cents >= 0),   -- per gram or per unit, as ordered
  received_qty     numeric(12,3) not null default 0 check (received_qty >= 0),
  unique (po_id, product_id)
);

-- A delivery batch remembers which order line it came in on (null for walk-in deliveries).
alter table public.stock_batches add column po_line_id uuid references public.purchase_order_lines(id);
create index stock_batches_po_line_idx on public.stock_batches (po_line_id) where po_line_id is not null;

create trigger audit_purchase_orders after insert or update or delete on public.purchase_orders for each row execute function public.audit_row();
create trigger audit_purchase_order_lines after insert or update or delete on public.purchase_order_lines for each row execute function public.audit_row();
create trigger licence_guard before insert or update or delete on public.purchase_orders for each row execute function private.enforce_licence();
create trigger licence_guard before insert or update or delete on public.purchase_order_lines for each row execute function private.enforce_licence();

alter table public.purchase_orders enable row level security;
alter table public.purchase_order_lines enable row level security;
create policy po_read on public.purchase_orders for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner() and public.can_access_shop(shop_id));
create policy po_lines_read on public.purchase_order_lines for select to authenticated
  using (exists (select 1 from public.purchase_orders o where o.id = po_id
                  and o.organisation_id = public.my_org_id() and public.is_manager_or_owner() and public.can_access_shop(o.shop_id)));
revoke all on public.purchase_orders, public.purchase_order_lines from anon, authenticated;
grant select on public.purchase_orders, public.purchase_order_lines to authenticated;
grant all on public.purchase_orders, public.purchase_order_lines to service_role;

-- ───────────────────────── Actions ─────────────────────────

-- Create or update a draft order. Lines are replaced as a whole: [{product_id, qty, cost_cents}].
create or replace function public.save_po(p_id uuid, p_shop_id uuid, p_supplier_id uuid, p_note text, p_expected date, p_lines jsonb)
returns public.purchase_orders
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v public.purchase_orders; v_line jsonb; v_p public.products; v_next int;
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if not exists (select 1 from public.suppliers where id = p_supplier_id and organisation_id = v_me.organisation_id and archived_at is null) then
    raise exception 'Choose a supplier';
  end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one product'; end if;
  if jsonb_array_length(p_lines) > 200 then raise exception 'Too many lines on one order'; end if;

  if p_id is null then
    perform pg_advisory_xact_lock(hashtextextended(v_me.organisation_id::text || ':po', 0));
    select coalesce(max(substring(po_no from 4)::int), 0) + 1 into v_next
      from public.purchase_orders where organisation_id = v_me.organisation_id;
    insert into public.purchase_orders (organisation_id, shop_id, supplier_id, po_no, note, expected_date, created_by)
    values (v_me.organisation_id, p_shop_id, p_supplier_id, 'PO-' || lpad(v_next::text, 5, '0'), nullif(trim(p_note), ''), p_expected, v_me.id)
    returning * into v;
  else
    select * into v from public.purchase_orders where id = p_id and organisation_id = v_me.organisation_id for update;
    if v.id is null or not public.can_access_shop(v.shop_id) then raise exception 'Order not found'; end if;
    if v.status <> 'draft' then raise exception 'Only a draft order can be changed'; end if;
    update public.purchase_orders set shop_id = p_shop_id, supplier_id = p_supplier_id, note = nullif(trim(p_note), ''), expected_date = p_expected
     where id = v.id returning * into v;
    delete from public.purchase_order_lines where po_id = v.id;
  end if;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    select * into v_p from public.products where id = (v_line ->> 'product_id')::uuid and organisation_id = v_me.organisation_id and archived_at is null;
    if v_p.id is null then raise exception 'Product not found'; end if;
    if coalesce((v_line ->> 'qty')::numeric, 0) <= 0 then raise exception 'Enter how much of % to order', v_p.name; end if;
    perform private.check_qty(v_p.sell_by, (v_line ->> 'qty')::numeric);
    if coalesce((v_line ->> 'cost_cents')::bigint, -1) < 0 then raise exception 'Enter the cost price of %', v_p.name; end if;
    insert into public.purchase_order_lines (organisation_id, po_id, product_id, qty, cost_cents)
    values (v_me.organisation_id, v.id, v_p.id, (v_line ->> 'qty')::numeric, (v_line ->> 'cost_cents')::bigint)
    on conflict (po_id, product_id) do update set qty = purchase_order_lines.qty + excluded.qty;
  end loop;
  return v;
end $$;

-- send: draft -> sent.  cancel: draft/sent -> cancelled.  close: part received -> received (supplier delivered short).
create or replace function public.set_po_status(p_id uuid, p_action text)
returns public.purchase_orders
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v public.purchase_orders;
begin
  select * into v from public.purchase_orders where id = p_id and organisation_id = v_me.organisation_id for update;
  if v.id is null or not public.can_access_shop(v.shop_id) then raise exception 'Order not found'; end if;
  if p_action = 'send' then
    if v.status <> 'draft' then raise exception 'This order was already sent'; end if;
    if not exists (select 1 from public.purchase_order_lines where po_id = v.id) then raise exception 'Add at least one product'; end if;
    update public.purchase_orders set status = 'sent', sent_at = now() where id = v.id returning * into v;
  elsif p_action = 'cancel' then
    if v.status not in ('draft', 'sent') then raise exception 'Only an order with nothing received yet can be cancelled'; end if;
    update public.purchase_orders set status = 'cancelled', closed_at = now() where id = v.id returning * into v;
  elsif p_action = 'close' then
    if v.status <> 'part_received' then raise exception 'Only a part-received order can be closed short'; end if;
    update public.purchase_orders set status = 'received', closed_at = now() where id = v.id returning * into v;
  else
    raise exception 'Unknown action';
  end if;
  return v;
end $$;

-- Receive (part of) one order line: a normal delivery through receive_stock, then the order is updated.
create or replace function public.receive_po_line(p_line_id uuid, p_batch_code text, p_qty numeric, p_cost_cents bigint, p_expiry date)
returns public.purchase_orders
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v_l public.purchase_order_lines; v public.purchase_orders; v_b public.stock_batches;
begin
  select * into v_l from public.purchase_order_lines where id = p_line_id and organisation_id = v_me.organisation_id;
  if v_l.id is null then raise exception 'Order line not found'; end if;
  select * into v from public.purchase_orders where id = v_l.po_id for update;
  if not public.can_access_shop(v.shop_id) then raise exception 'Order not found'; end if;
  if v.status not in ('sent', 'part_received') then raise exception 'Only a sent order can be received'; end if;

  v_b := public.receive_stock(v.shop_id, v_l.product_id, v.supplier_id, p_batch_code, p_qty, coalesce(p_cost_cents, v_l.cost_cents), p_expiry, v.po_no);
  update public.stock_batches set po_line_id = v_l.id where id = v_b.id;
  update public.purchase_order_lines set received_qty = received_qty + p_qty where id = v_l.id;

  update public.purchase_orders
     set status = case when exists (select 1 from public.purchase_order_lines where po_id = v.id and received_qty < qty)
                       then 'part_received'::public.po_status else 'received'::public.po_status end,
         closed_at = case when exists (select 1 from public.purchase_order_lines where po_id = v.id and received_qty < qty) then null else now() end
   where id = v.id returning * into v;
  return v;
end $$;

-- ───────────────────────── Reads ─────────────────────────

-- Products at or below their reorder level in a shop, with a suggested quantity and the last cost paid.
create or replace function public.po_suggestions(p_shop_id uuid, p_supplier_id uuid)
returns table (product_id uuid, name text, sell_by public.sell_by, on_hand numeric, low_stock_at numeric,
               suggested_qty numeric, last_cost_cents bigint, from_supplier boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can order stock'; end if;
  return query
  select p.id, p.name, p.sell_by, coalesce(s.on_hand, 0), p.low_stock_at,
         greatest(ceil(p.low_stock_at * 3 - coalesce(s.on_hand, 0)), 1),
         coalesce(ls.cost_cents, la.cost_cents),
         ls.cost_cents is not null
    from public.products p
    left join public.shop_stock(p_shop_id) s on s.product_id = p.id
    left join lateral (select b.cost_cents from public.stock_batches b
                        where b.product_id = p.id and b.supplier_id = p_supplier_id order by b.received_at desc limit 1) ls on true
    left join lateral (select b.cost_cents from public.stock_batches b
                        where b.product_id = p.id order by b.received_at desc limit 1) la on true
   where p.organisation_id = public.my_org_id() and p.archived_at is null
     and p.low_stock_at is not null and coalesce(s.on_hand, 0) <= p.low_stock_at
   order by (ls.cost_cents is not null) desc, coalesce(s.on_hand, 0) / nullif(p.low_stock_at, 0) nulls first, p.name;
end $$;

-- One supplier: figures, what they supply, recent deliveries and orders (only shops this person can see).
create or replace function public.supplier_overview(p_supplier_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v public.suppliers;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see suppliers'; end if;
  select * into v from public.suppliers where id = p_supplier_id and organisation_id = public.my_org_id();
  if v.id is null then raise exception 'Supplier not found'; end if;
  return (
    with b as (select b.*, round(b.received_qty * b.cost_cents)::bigint as value_cents
                 from public.stock_batches b where b.supplier_id = v.id and public.can_access_shop(b.shop_id)),
         o as (select * from public.purchase_orders where supplier_id = v.id and public.can_access_shop(shop_id))
    select jsonb_build_object(
      'supplier', to_jsonb(v),
      'totals', jsonb_build_object(
        'spent_cents', coalesce((select sum(value_cents) from b), 0),
        'spent_90d_cents', coalesce((select sum(value_cents) from b where received_at >= now() - interval '90 days'), 0),
        'deliveries', (select count(*) from b),
        'last_delivery', (select max(received_at) from b),
        'open_orders', (select count(*) from o where status in ('sent', 'part_received')),
        'lead_days', (select round(avg(extract(epoch from closed_at - sent_at) / 86400)::numeric, 1)
                        from o where status = 'received' and sent_at is not null and closed_at is not null)),
      'products', coalesce((select jsonb_agg(x order by x.spent_cents desc) from (
          select p.id, p.name, p.sell_by, count(*) as deliveries, sum(b.received_qty) as qty, sum(b.value_cents) as spent_cents,
                 (array_agg(b.cost_cents order by b.received_at desc))[1] as last_cost_cents, max(b.received_at) as last_at
            from b join public.products p on p.id = b.product_id group by p.id, p.name, p.sell_by) x), '[]'::jsonb),
      'deliveries', coalesce((select jsonb_agg(x order by x.received_at desc) from (
          select b.id, b.received_at, b.batch_code, b.received_qty, b.cost_cents, b.value_cents, b.expiry_date,
                 p.name as product_name, p.sell_by, sh.name as shop_name, po.po_no
            from b join public.products p on p.id = b.product_id join public.shops sh on sh.id = b.shop_id
            left join public.purchase_order_lines l on l.id = b.po_line_id left join public.purchase_orders po on po.id = l.po_id
           order by b.received_at desc limit 25) x), '[]'::jsonb),
      'orders', coalesce((select jsonb_agg(x order by x.created_at desc) from (
          select o.id, o.po_no, o.status, o.created_at, o.sent_at, o.closed_at,
                 (select coalesce(sum(round(qty * cost_cents)), 0) from public.purchase_order_lines where po_id = o.id)::bigint as total_cents
            from o order by o.created_at desc limit 10) x), '[]'::jsonb)));
end $$;

-- All suppliers with spend over the last 90 days, for "who you buy from most".
create or replace function public.suppliers_summary()
returns table (supplier_id uuid, spent_90d_cents bigint, deliveries_90d int, last_delivery timestamptz, open_orders int)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see suppliers'; end if;
  return query
  select s.id,
         coalesce((select round(sum(b.received_qty * b.cost_cents)) from public.stock_batches b
                    where b.supplier_id = s.id and b.received_at >= now() - interval '90 days' and public.can_access_shop(b.shop_id)), 0)::bigint,
         (select count(*) from public.stock_batches b
           where b.supplier_id = s.id and b.received_at >= now() - interval '90 days' and public.can_access_shop(b.shop_id))::int,
         (select max(b.received_at) from public.stock_batches b where b.supplier_id = s.id and public.can_access_shop(b.shop_id)),
         (select count(*) from public.purchase_orders o
           where o.supplier_id = s.id and o.status in ('sent', 'part_received') and public.can_access_shop(o.shop_id))::int
    from public.suppliers s
   where s.organisation_id = public.my_org_id();
end $$;

revoke all on function public.save_po(uuid, uuid, uuid, text, date, jsonb) from public, anon;
revoke all on function public.set_po_status(uuid, text) from public, anon;
revoke all on function public.receive_po_line(uuid, text, numeric, bigint, date) from public, anon;
revoke all on function public.po_suggestions(uuid, uuid) from public, anon;
revoke all on function public.supplier_overview(uuid) from public, anon;
revoke all on function public.suppliers_summary() from public, anon;
grant execute on function public.save_po(uuid, uuid, uuid, text, date, jsonb) to authenticated;
grant execute on function public.set_po_status(uuid, text) to authenticated;
grant execute on function public.receive_po_line(uuid, text, numeric, bigint, date) to authenticated;
grant execute on function public.po_suggestions(uuid, uuid) to authenticated;
grant execute on function public.supplier_overview(uuid) to authenticated;
grant execute on function public.suppliers_summary() to authenticated;

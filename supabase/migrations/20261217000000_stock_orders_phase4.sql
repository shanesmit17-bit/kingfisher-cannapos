-- Phase 4 (bug list 4.1, 4.2, 4.7 to 4.9). Add-only.
-- 4.1 Stock movements also return category, supplier and the product's current quantity.
--     inventory_batch_info gives the inventory list its batch and supplier summary.
-- 4.2 A blank batch number is refused with a clear message (it was already required by the form and a check).
-- 4.9 Purchase orders remember whether the request reached the supplier. Until email is switched on, it stays "not sent".

create or replace function public.stock_movements(p_shop_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can see stock movements'; end if;
  if p_to <= p_from or p_to - p_from > interval '93 days' then raise exception 'Choose a shorter period'; end if;
  return (
    with run as (   -- running stock per product in this shop, over all history, so "before" is right
      select m.*, sum(m.qty_delta) over (partition by m.product_id order by m.created_at, m.id) as after_qty
        from public.stock_moves m where m.shop_id = p_shop_id),
    p as (select * from run where created_at >= p_from and created_at < p_to)
    select jsonb_build_object(
      'totals', jsonb_build_object(
        'in_grams',     coalesce((select sum(qty_delta) from p join public.products pr on pr.id = p.product_id where reason = 'receive' and pr.sell_by = 'gram'), 0),
        'in_units',     coalesce((select sum(qty_delta) from p join public.products pr on pr.id = p.product_id where reason = 'receive' and pr.sell_by = 'unit'), 0),
        'in_value_cents', coalesce((select round(sum(p.qty_delta * b.cost_cents)) from p join public.stock_batches b on b.id = p.batch_id where reason = 'receive'), 0),
        'in_count',     (select count(*) from p where reason = 'receive'),
        'sold_grams',   coalesce((select -sum(qty_delta) from p join public.products pr on pr.id = p.product_id where reason in ('sale', 'refund') and pr.sell_by = 'gram'), 0),
        'sold_units',   coalesce((select -sum(qty_delta) from p join public.products pr on pr.id = p.product_id where reason in ('sale', 'refund') and pr.sell_by = 'unit'), 0),
        'adjust_grams', coalesce((select sum(qty_delta) from p join public.products pr on pr.id = p.product_id where reason in ('waste', 'correction', 'count') and pr.sell_by = 'gram'), 0),
        'adjust_units', coalesce((select sum(qty_delta) from p join public.products pr on pr.id = p.product_id where reason in ('waste', 'correction', 'count') and pr.sell_by = 'unit'), 0),
        'adjust_value_cents', coalesce((select round(sum(p.qty_delta * b.cost_cents)) from p join public.stock_batches b on b.id = p.batch_id where reason in ('waste', 'correction', 'count')), 0),
        'transfer_grams', coalesce((select sum(qty_delta) from p join public.products pr on pr.id = p.product_id where reason in ('transfer_in', 'transfer_out') and pr.sell_by = 'gram'), 0),
        'net_grams',    coalesce((select sum(qty_delta) from p join public.products pr on pr.id = p.product_id where pr.sell_by = 'gram'), 0),
        'net_units',    coalesce((select sum(qty_delta) from p join public.products pr on pr.id = p.product_id where pr.sell_by = 'unit'), 0),
        'moves',        (select count(*) from p)),
      'moves', coalesce((select jsonb_agg(x order by x.created_at desc, x.id desc) from (
          select p.id, p.product_id, p.created_at, p.reason, p.reason_code, p.note, p.qty_delta, p.after_qty - p.qty_delta as before_qty, p.after_qty,
                 pr.name as product_name, pr.sell_by, b.batch_code, cat.name as category_name, sup.name as supplier_name,
                 (select coalesce(sum(m2.qty_delta), 0) from public.stock_moves m2 where m2.shop_id = p_shop_id and m2.product_id = p.product_id) as current_qty, round(p.qty_delta * b.cost_cents)::bigint as value_cents,
                 st.full_name as staff_name, s.sale_no
            from p
            join public.products pr on pr.id = p.product_id
            join public.stock_batches b on b.id = p.batch_id
            left join public.categories cat on cat.id = pr.category_id
            left join public.suppliers sup on sup.id = b.supplier_id
            left join public.staff st on st.id = p.created_by
            left join public.sales s on s.id = p.sale_id
           order by p.created_at desc, p.id desc limit 400) x), '[]'::jsonb),
      'flags', jsonb_build_object(
        'count_gaps', coalesce((select jsonb_agg(g order by g.qty) from (
            select pr.name, pr.sell_by, sum(p.qty_delta) as qty from p join public.products pr on pr.id = p.product_id
             where p.reason = 'count' and p.qty_delta < 0 group by pr.name, pr.sell_by order by sum(p.qty_delta) limit 5) g), '[]'::jsonb),
        'expiring', coalesce((select jsonb_agg(e order by e.expiry_date) from (
            select pr.name, b.batch_code, b.expiry_date, pr.sell_by, x.left_qty
              from public.stock_batches b
              join public.products pr on pr.id = b.product_id
              cross join lateral (select coalesce(sum(qty_delta), 0) as left_qty from public.stock_moves m where m.batch_id = b.id) x
             where b.shop_id = p_shop_id and x.left_qty > 0 and b.expiry_date is not null and b.expiry_date <= current_date + 30
             order by b.expiry_date limit 5) e), '[]'::jsonb))
    )
  );
end $$;

create or replace function public.inventory_batch_info(p_shop_id uuid)
returns table (product_id uuid, batches_in_stock int, latest_batch text, suppliers text)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can see this'; end if;
  return query
  with b as (
    select b.id, b.product_id, b.batch_code, b.received_at, s.name as supplier,
           coalesce((select sum(qty_delta) from public.stock_moves m where m.batch_id = b.id), 0) as left_qty
      from public.stock_batches b join public.suppliers s on s.id = b.supplier_id
     where b.shop_id = p_shop_id)
  select b.product_id,
         (count(*) filter (where b.left_qty > 0))::int,
         (array_agg(b.batch_code order by b.received_at desc))[1],
         string_agg(distinct b.supplier, ', ')
    from b group by b.product_id;
end $$;
revoke all on function public.inventory_batch_info(uuid) from public, anon;
grant execute on function public.inventory_batch_info(uuid) to authenticated;

create or replace function private.require_batch_code()
returns trigger language plpgsql set search_path = public as $$
begin
  if length(trim(coalesce(new.batch_code, ''))) < 1 then raise exception 'Enter the batch or lot number from the label'; end if;
  return new;
end $$;
revoke all on function private.require_batch_code() from public, anon, authenticated;
drop trigger if exists stock_batches_need_code on public.stock_batches;
create trigger stock_batches_need_code before insert on public.stock_batches
  for each row execute function private.require_batch_code();

-- 4.9 Did the request reach the supplier?
alter table public.purchase_orders
  add column if not exists request_status text not null default 'not_sent' check (request_status in ('not_sent', 'sent', 'failed')),
  add column if not exists request_sent_at timestamptz,
  add column if not exists request_error text;

-- What the send-request function needs to write the email. Same access as the order itself.
create or replace function public.po_request_info(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_me public.staff := private.require_lead(); v public.purchase_orders;
begin
  select * into v from public.purchase_orders where id = p_id and organisation_id = v_me.organisation_id;
  if v.id is null or not public.can_access_shop(v.shop_id) then raise exception 'Order not found'; end if;
  if v.status not in ('sent', 'part_received') then raise exception 'Send the order first'; end if;
  return jsonb_build_object(
    'po_id', v.id, 'po_no', v.po_no, 'note', v.note, 'expected_date', v.expected_date,
    'shop_name', (select name from public.shops where id = v.shop_id),
    'shop_email', (select email from public.shops where id = v.shop_id),
    'supplier_name', (select name from public.suppliers where id = v.supplier_id),
    'supplier_email', (select email from public.suppliers where id = v.supplier_id),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('name', p.name, 'sell_by', p.sell_by, 'qty', l.qty, 'cost_cents', l.cost_cents) order by p.name)
                         from public.purchase_order_lines l join public.products p on p.id = l.product_id where l.po_id = v.id), '[]'::jsonb));
end $$;
revoke all on function public.po_request_info(uuid) from public, anon;
grant execute on function public.po_request_info(uuid) to authenticated;

-- Written by the send-request function (service role) after it tries to send.
create or replace function public.po_request_result(p_id uuid, p_ok boolean, p_error text)
returns void language sql security definer set search_path = public as $$
  update public.purchase_orders
     set request_status = case when p_ok then 'sent' else 'failed' end,
         request_sent_at = case when p_ok then now() else request_sent_at end,
         request_error = case when p_ok then null else left(coalesce(p_error, 'Not sent'), 300) end
   where id = p_id;
$$;
revoke all on function public.po_request_result(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.po_request_result(uuid, boolean, text) to service_role;

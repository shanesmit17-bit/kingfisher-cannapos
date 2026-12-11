-- Restructure Phase B (11 Dec 2026): inventory and the stock movements ledger.
-- Extends what exists, no parallel tables:
--   * stock_moves gets an optional reason_code (damaged, expired, lost, samples, recount, supplier_return, other)
--   * adjust_stock() takes that code (old 4-argument calls keep working through the default)
--   * two read-only functions for the new screens, managers/owners only, shops they can access

alter table public.stock_moves add column if not exists reason_code text
  check (reason_code is null or reason_code in ('damaged', 'expired', 'lost', 'samples', 'recount', 'supplier_return', 'other'));

-- Same rules as before, plus the reason code. Replaced (not overloaded) so there is one adjust_stock.
drop function if exists public.adjust_stock(uuid, public.stock_reason, numeric, text);
create function public.adjust_stock(p_batch_id uuid, p_reason public.stock_reason, p_qty numeric, p_note text, p_reason_code text default null)
returns numeric
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v_b public.stock_batches; v_p public.products; v_now numeric; v_delta numeric; v_code text := nullif(trim(coalesce(p_reason_code, '')), '');
begin
  select * into v_b from public.stock_batches where id = p_batch_id and organisation_id = v_me.organisation_id for update;
  if v_b.id is null or not public.can_access_shop(v_b.shop_id) then raise exception 'Batch not found'; end if;
  if p_reason not in ('waste', 'correction', 'count') then raise exception 'Choose waste, correction or count'; end if;
  if v_code is not null and v_code not in ('damaged', 'expired', 'lost', 'samples', 'recount', 'supplier_return', 'other') then raise exception 'Unknown reason'; end if;
  if p_reason = 'waste' and v_code = 'recount' then raise exception 'A recount is a stock count, not waste'; end if;
  -- A chosen reason is enough on its own; free text is needed only without one (or for "other").
  if (v_code is null or v_code = 'other') and length(trim(coalesce(p_note, ''))) < 3 then raise exception 'Give a short reason'; end if;
  select * into v_p from public.products where id = v_b.product_id;
  select coalesce(sum(qty_delta), 0) into v_now from public.stock_moves where batch_id = v_b.id;

  v_delta := case p_reason when 'count' then p_qty - v_now when 'waste' then -abs(p_qty) else p_qty end;
  perform private.check_qty(v_p.sell_by, abs(coalesce(p_qty, 0)));
  if p_reason = 'count' and p_qty < 0 then raise exception 'A count cannot be negative'; end if;
  if v_now + v_delta < 0 then raise exception 'Only % left in this batch', v_now; end if;
  if v_delta = 0 then return v_now; end if;

  insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, reason_code, note, created_by)
  values (v_me.organisation_id, v_b.shop_id, v_b.product_id, v_b.id, v_delta, p_reason, v_code, nullif(left(trim(coalesce(p_note, '')), 300), ''), v_me.id);
  return v_now + v_delta;
end $$;

-- Inventory screen: per product value at cost, sold in the last 30 days, next expiry and days of cover.
create or replace function public.inventory_insights(p_shop_id uuid)
returns table (product_id uuid, on_hand numeric, value_cents bigint, sold_30d numeric, next_expiry date, days_cover numeric)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can see stock value'; end if;
  return query
  with b as (
    select b.product_id, b.cost_cents, b.expiry_date, coalesce((select sum(qty_delta) from public.stock_moves m where m.batch_id = b.id), 0) as left_qty
      from public.stock_batches b
     where b.shop_id = p_shop_id),
  s as (
    select m.product_id, -sum(m.qty_delta) as sold
      from public.stock_moves m
     where m.shop_id = p_shop_id and m.reason in ('sale', 'refund') and m.created_at >= now() - interval '30 days'
     group by m.product_id)
  select b.product_id,
         sum(b.left_qty),
         round(sum(greatest(b.left_qty, 0) * b.cost_cents))::bigint,
         coalesce(max(s.sold), 0),
         min(b.expiry_date) filter (where b.left_qty > 0),
         case when coalesce(max(s.sold), 0) > 0 then round(sum(b.left_qty) / (max(s.sold) / 30.0), 1) end
    from b left join s on s.product_id = b.product_id
   group by b.product_id;
end $$;

-- Stock movements screen: totals for the period, every movement with before/after, and a short "needs a look" list.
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
                 pr.name as product_name, pr.sell_by, b.batch_code, round(p.qty_delta * b.cost_cents)::bigint as value_cents,
                 st.full_name as staff_name, s.sale_no
            from p
            join public.products pr on pr.id = p.product_id
            join public.stock_batches b on b.id = p.batch_id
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

revoke all on function public.adjust_stock(uuid, public.stock_reason, numeric, text, text) from public, anon;
grant execute on function public.adjust_stock(uuid, public.stock_reason, numeric, text, text) to authenticated;
revoke all on function public.inventory_insights(uuid) from public, anon;
grant execute on function public.inventory_insights(uuid) to authenticated;
revoke all on function public.stock_movements(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.stock_movements(uuid, timestamptz, timestamptz) to authenticated;

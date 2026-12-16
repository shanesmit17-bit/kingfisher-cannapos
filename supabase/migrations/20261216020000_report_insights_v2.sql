-- Phase 3 (bug list 3.1, 3.2). Read-only report change.
-- 3.1 Needs attention: products with no reorder level were never listed. Now out-of-stock products that have had
--     stock at this shop are listed too, as well as products at or below their reorder level.
-- 3.2 Adds payments per budtender (cash / card / account / points) for the per-budtender report.
create or replace function public.sales_report_insights(p_shop_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_shop public.shops;
  v_len  interval;
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can see reports'; end if;
  if p_to <= p_from or p_to - p_from > interval '62 days' then raise exception 'Choose a shorter period'; end if;
  select * into v_shop from public.shops where id = p_shop_id;
  v_len := p_to - p_from;
  return (
    with s as (select id, created_at, total_cents, staff_id from public.sales
                where shop_id = p_shop_id and status = 'completed' and created_at >= p_from and created_at < p_to),
         ps as (select id, created_at, total_cents from public.sales
                where shop_id = p_shop_id and status = 'completed' and created_at >= p_from - v_len and created_at < p_from),
         pr as (select amount_cents from public.refunds where shop_id = p_shop_id and created_at >= p_from - v_len and created_at < p_from)
    select jsonb_build_object(
      'timezone', v_shop.timezone,
      'by_hour', coalesce((select jsonb_agg(jsonb_build_object('hour', h, 'sales_cents', c, 'sales_count', n) order by h) from (
          select extract(hour from created_at at time zone v_shop.timezone)::int as h, sum(total_cents) as c, count(*) as n from s group by 1) x), '[]'::jsonb),
      'prev_by_hour', coalesce((select jsonb_agg(jsonb_build_object('hour', h, 'sales_cents', c) order by h) from (
          select extract(hour from created_at at time zone v_shop.timezone)::int as h, sum(total_cents) as c from ps group by 1) x), '[]'::jsonb),
      'by_day', coalesce((select jsonb_agg(jsonb_build_object('day', d, 'sales_cents', c, 'sales_count', n) order by d) from (
          select (created_at at time zone v_shop.timezone)::date as d, sum(total_cents) as c, count(*) as n from s group by 1) x), '[]'::jsonb),
      'payments', coalesce((select jsonb_agg(jsonb_build_object('method', m, 'amount_cents', c, 'sales_count', n) order by c desc) from (
          select p.method::text as m, sum(p.amount_cents) as c, count(distinct p.sale_id) as n
            from public.sale_payments p join s on s.id = p.sale_id group by p.method) x), '[]'::jsonb),
      'split_sales', (select count(*) from (select p.sale_id from public.sale_payments p join s on s.id = p.sale_id
                                             group by p.sale_id having count(distinct p.method) > 1) y),
      'prev', jsonb_build_object(
          'sales_count', (select count(*) from ps),
          'sales_cents', (select coalesce(sum(total_cents), 0) from ps),
          'refunds_cents', (select coalesce(sum(amount_cents), 0) from pr),
          'grams_sold', (select coalesce(sum(l.qty), 0) from public.sale_lines l join ps on ps.id = l.sale_id where l.sell_by = 'gram')),
      'low_stock', coalesce((select jsonb_agg(x order by x.on_hand) from (
          select p.id as product_id, p.name, p.sell_by, coalesce(st.on_hand, 0) as on_hand, coalesce(p.low_stock_at, 0) as low_stock_at
            from public.products p
            left join public.shop_stock(p_shop_id) st on st.product_id = p.id
           where p.organisation_id = v_shop.organisation_id and p.archived_at is null and p.active
             and ((p.low_stock_at is not null and coalesce(st.on_hand, 0) <= p.low_stock_at)
                  or (coalesce(st.on_hand, 0) <= 0 and exists (select 1 from public.stock_batches sb where sb.product_id = p.id and sb.shop_id = p_shop_id)))
           order by coalesce(st.on_hand, 0) limit 6) x), '[]'::jsonb),
      'low_stock_count', (select count(*) from public.products p
            left join public.shop_stock(p_shop_id) st on st.product_id = p.id
           where p.organisation_id = v_shop.organisation_id and p.archived_at is null and p.active
             and ((p.low_stock_at is not null and coalesce(st.on_hand, 0) <= p.low_stock_at)
                  or (coalesce(st.on_hand, 0) <= 0 and exists (select 1 from public.stock_batches sb where sb.product_id = p.id and sb.shop_id = p_shop_id)))),
      'staff_payments', coalesce((select jsonb_agg(jsonb_build_object('staff_id', staff_id, 'method', m, 'amount_cents', c, 'sales_count', n)) from (
          select s2.staff_id, p.method::text as m, sum(p.amount_cents) as c, count(distinct p.sale_id) as n
            from public.sale_payments p join s s2 on s2.id = p.sale_id group by s2.staff_id, p.method) x), '[]'::jsonb),
      'pending_members', (select count(*) from public.members m where m.organisation_id = v_shop.organisation_id and m.status = 'pending'),
      'offline_flagged', (select count(*) from public.sales x where x.shop_id = p_shop_id and x.offline_flags is not null
                            and x.created_at >= p_from and x.created_at < p_to)
    )
  );
end $$;

revoke all on function public.sales_report_insights(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.sales_report_insights(uuid, timestamptz, timestamptz) to authenticated;

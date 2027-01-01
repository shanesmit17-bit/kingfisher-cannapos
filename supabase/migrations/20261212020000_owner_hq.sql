-- Restructure Phase C (11 Dec 2026): Owner HQ dashboard across all branches.
-- One read-only function feeds the HQ dashboard; the launcher's workspace_overview() now reads from it too,
-- so branch figures are calculated in one place. Managers/owners only, shops they can access.
-- Periods are rolling and compared with the period just before:
--   today = since midnight (shop time) vs the same time last week; week = 7 days; month = 30 days; year = 365 days.

create or replace function public.hq_dashboard(p_period text default 'today')
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_days int := case p_period when 'today' then 1 when 'week' then 7 when 'month' then 30 when 'year' then 365 end;
  v_buckets int := case p_period when 'year' then 12 when 'month' then 30 else 7 end;
  v_step interval := case p_period when 'year' then interval '1 month' else interval '1 day' end;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see this'; end if;
  if v_days is null then raise exception 'Choose today, week, month or year'; end if;
  return (
    with sh as (
      select s.id, s.name, s.code, s.timezone,
             date_trunc('day', now() at time zone s.timezone) as local_day   -- shop-local midnight (no zone)
        from public.shops s
       where s.organisation_id = public.my_org_id() and s.archived_at is null and public.can_access_shop(s.id)),
    win as (
      select sh.*,
             case when v_days = 1 then sh.local_day at time zone sh.timezone else now() - make_interval(days => v_days) end as cur_from,
             case when v_days = 1 then (sh.local_day at time zone sh.timezone) - interval '7 days' else now() - make_interval(days => 2 * v_days) end as prev_from,
             case when v_days = 1 then now() - interval '7 days' else now() - make_interval(days => v_days) end as prev_to
        from sh),
    cur as (
      select w.id, count(x.id) as n, coalesce(sum(x.total_cents), 0) as gross, count(distinct x.member_id) as m
        from win w left join public.sales x on x.shop_id = w.id and x.status = 'completed' and x.created_at >= w.cur_from
       group by w.id),
    ref as (
      select w.id, coalesce(sum(r.amount_cents), 0) as c
        from win w left join public.refunds r on r.shop_id = w.id and r.created_at >= w.cur_from
       group by w.id),
    prev as (
      select w.id, count(x.id) as n, coalesce(sum(x.total_cents), 0) as gross
        from win w left join public.sales x on x.shop_id = w.id and x.status = 'completed' and x.created_at >= w.prev_from and x.created_at < w.prev_to
       group by w.id),
    prevref as (
      select w.id, coalesce(sum(r.amount_cents), 0) as c
        from win w left join public.refunds r on r.shop_id = w.id and r.created_at >= w.prev_from and r.created_at < w.prev_to
       group by w.id),
    -- trend: one point per day (per month for "year"), oldest first, in shop time
    b as (
      select w.id, g.i, (date_trunc(case when p_period = 'year' then 'month' else 'day' end, w.local_day) - (v_buckets - 1 - g.i) * v_step) as b_from
        from win w cross join generate_series(0, v_buckets - 1) g(i)),
    tr as (
      select b.id, b.i, coalesce(sum(x.total_cents), 0) as c
        from b left join win w on w.id = b.id
        left join public.sales x on x.shop_id = b.id and x.status = 'completed'
         and x.created_at >= (b.b_from at time zone w.timezone) and x.created_at < ((b.b_from + v_step) at time zone w.timezone)
       group by b.id, b.i),
    rows as (
      select w.id, w.name, w.code, cur.n, cur.gross, cur.m, cur.gross - ref.c as net, prev.n as prev_n, prev.gross - prevref.c as prev_net, prev.gross as prev_gross,
             (select jsonb_agg(tr.c order by tr.i) from tr where tr.id = w.id) as trend
        from win w join cur using (id) join ref using (id) join prev using (id) join prevref using (id))
    select jsonb_build_object(
      'period', p_period,
      'totals', jsonb_build_object(
        'net_cents',       (select coalesce(sum(net), 0) from rows),
        'prev_net_cents',  (select coalesce(sum(prev_net), 0) from rows),
        'sales_count',     (select coalesce(sum(n), 0) from rows),
        'prev_sales_count',(select coalesce(sum(prev_n), 0) from rows),
        'members_served',  (select count(distinct x.member_id) from public.sales x join win w on w.id = x.shop_id
                             where x.status = 'completed' and x.created_at >= w.cur_from),
        'new_members',     (select count(*) from public.members m where m.organisation_id = public.my_org_id()
                             and m.created_at >= (select min(cur_from) from win)),
        'trend',           coalesce((select jsonb_agg(t.c order by t.i) from (select i, sum(c) as c from tr group by i) t), '[]'::jsonb)),
      'shops', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'code', code,
                 'sales_cents', gross, 'net_cents', net, 'sales_count', n, 'members_served', m,
                 'prev_cents', prev_gross, 'prev_net_cents', prev_net, 'trend', trend) order by net desc, name) from rows), '[]'::jsonb),
      'attention', jsonb_build_object(
        'low_stock', (select count(*) from win w cross join lateral (
                        select 1 from public.products p left join public.shop_stock(w.id) st on st.product_id = p.id
                         where p.organisation_id = public.my_org_id() and p.archived_at is null and p.active
                           and p.low_stock_at is not null and coalesce(st.on_hand, 0) <= p.low_stock_at) x),
        'pending_members', (select count(*) from public.members m where m.organisation_id = public.my_org_id() and m.status = 'pending'),
        'cash_short', coalesce((select jsonb_agg(c order by c.variance_cents) from (
            select w.name as shop_name, cu.variance_cents, cu.period_end
              from public.cash_ups cu join win w on w.id = cu.shop_id
             where cu.variance_cents < 0 and cu.period_end >= now() - interval '7 days'
             order by cu.variance_cents limit 3) c), '[]'::jsonb),
        'offline_flagged', (select count(*) from public.sales x join win w on w.id = x.shop_id
                             where x.offline_flags is not null and cardinality(x.offline_flags) > 0 and x.created_at >= now() - interval '7 days'))
    )
  );
end $$;

-- Launcher keeps its shape, but now reads today's branch figures from hq_dashboard().
create or replace function public.workspace_overview()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v jsonb;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see this'; end if;
  v := public.hq_dashboard('today');
  return jsonb_build_object(
    'shops', coalesce((select jsonb_agg(jsonb_build_object('id', s ->> 'id', 'name', s ->> 'name', 'code', s ->> 'code',
               'sales_cents', (s ->> 'sales_cents')::bigint, 'sales_count', (s ->> 'sales_count')::int,
               'members_served', (s ->> 'members_served')::int, 'last_week_cents', (s ->> 'prev_cents')::bigint)
               order by (s ->> 'sales_cents')::bigint desc, s ->> 'name') from jsonb_array_elements(v -> 'shops') s), '[]'::jsonb),
    'pending_members', (v -> 'attention' ->> 'pending_members')::int,
    'staff_active', (select count(*) from public.staff st where st.organisation_id = public.my_org_id() and st.active));
end $$;

revoke all on function public.hq_dashboard(text) from public, anon;
grant execute on function public.hq_dashboard(text) to authenticated;

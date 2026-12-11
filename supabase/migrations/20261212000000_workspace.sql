-- Restructure Phase A (11 Dec 2026): figures for the workspace launcher and the new shop "Today" page.
-- Read-only. Same access rule as the reports: managers and owners, only for shops they can access.
-- "Today" is counted in each shop's own time zone.

-- Launcher: today's sales per branch the caller can see, plus a few counts.
create or replace function public.workspace_overview()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see this'; end if;
  return (
    with sh as (
      select s.id, s.name, s.code, s.timezone,
             (date_trunc('day', now() at time zone s.timezone) at time zone s.timezone) as day_start
        from public.shops s
       where s.organisation_id = public.my_org_id() and s.archived_at is null and public.can_access_shop(s.id)),
    t as (
      select sh.id, count(x.id) as n, coalesce(sum(x.total_cents), 0) as c, count(distinct x.member_id) as m
        from sh left join public.sales x on x.shop_id = sh.id and x.status = 'completed' and x.created_at >= sh.day_start
       group by sh.id),
    lw as (
      select sh.id, coalesce(sum(x.total_cents), 0) as c
        from sh left join public.sales x on x.shop_id = sh.id and x.status = 'completed'
         and x.created_at >= sh.day_start - interval '7 days' and x.created_at < now() - interval '7 days'
       group by sh.id)
    select jsonb_build_object(
      'shops', coalesce((select jsonb_agg(jsonb_build_object('id', sh.id, 'name', sh.name, 'code', sh.code,
                 'sales_cents', t.c, 'sales_count', t.n, 'members_served', t.m, 'last_week_cents', lw.c) order by t.c desc, sh.name)
                 from sh join t on t.id = sh.id join lw on lw.id = sh.id), '[]'::jsonb),
      'pending_members', (select count(*) from public.members m where m.organisation_id = public.my_org_id() and m.status = 'pending'),
      'staff_active', (select count(*) from public.staff st where st.organisation_id = public.my_org_id() and st.active)
    )
  );
end $$;

-- Shop "Today": today's figures, the latest sales and what is running low.
create or replace function public.shop_today(p_shop_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_shop  public.shops;
  v_start timestamptz;
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can see this'; end if;
  select * into v_shop from public.shops where id = p_shop_id;
  v_start := date_trunc('day', now() at time zone v_shop.timezone) at time zone v_shop.timezone;
  return (
    with s as (select * from public.sales where shop_id = p_shop_id and status = 'completed' and created_at >= v_start)
    select jsonb_build_object(
      'timezone', v_shop.timezone,
      'sales_cents', (select coalesce(sum(total_cents), 0) from s),
      'sales_count', (select count(*) from s),
      'members_served', (select count(distinct member_id) from s),
      'last_week_cents', (select coalesce(sum(total_cents), 0) from public.sales
                           where shop_id = p_shop_id and status = 'completed'
                             and created_at >= v_start - interval '7 days' and created_at < now() - interval '7 days'),
      'grams_sold', (select coalesce(sum(l.qty - l.refunded_qty), 0) from public.sale_lines l join s on s.id = l.sale_id where l.sell_by = 'gram'),
      'by_hour', coalesce((select jsonb_agg(c order by h) from (
          select extract(hour from created_at at time zone v_shop.timezone)::int as h, sum(total_cents) as c from s group by 1) x), '[]'::jsonb),
      'members_active', (select count(*) from public.members m where m.organisation_id = v_shop.organisation_id and m.status = 'active'),
      'members_new', (select count(*) from public.members m where m.organisation_id = v_shop.organisation_id and m.created_at >= v_start),
      'pending_members', (select count(*) from public.members m where m.organisation_id = v_shop.organisation_id and m.status = 'pending'),
      'recent', coalesce((select jsonb_agg(r order by r.created_at desc) from (
          select s.sale_no, s.total_cents, s.created_at,
                 st.full_name as staff_name,
                 case when m.id is null then null else m.first_name || ' ' || left(m.last_name, 1) || '.' end as member_name,
                 (select l.name from public.sale_lines l where l.sale_id = s.id order by l.line_cents desc limit 1) as top_item,
                 (select count(*) from public.sale_lines l where l.sale_id = s.id) as lines,
                 (select string_agg(distinct p.method::text, '+') from public.sale_payments p where p.sale_id = s.id) as paid_by
            from s join public.staff st on st.id = s.staff_id left join public.members m on m.id = s.member_id
           order by s.created_at desc limit 6) r), '[]'::jsonb),
      'low_stock', coalesce((select jsonb_agg(x order by x.on_hand) from (
          select p.id as product_id, p.name, p.sell_by, coalesce(st.on_hand, 0) as on_hand, p.low_stock_at
            from public.products p
            left join public.shop_stock(p_shop_id) st on st.product_id = p.id
           where p.organisation_id = v_shop.organisation_id and p.archived_at is null and p.active
             and p.low_stock_at is not null and coalesce(st.on_hand, 0) <= p.low_stock_at
           order by coalesce(st.on_hand, 0) limit 5) x), '[]'::jsonb),
      'low_stock_count', (select count(*) from public.products p
            left join public.shop_stock(p_shop_id) st on st.product_id = p.id
           where p.organisation_id = v_shop.organisation_id and p.archived_at is null and p.active
             and p.low_stock_at is not null and coalesce(st.on_hand, 0) <= p.low_stock_at)
    )
  );
end $$;

revoke all on function public.workspace_overview() from public, anon;
grant execute on function public.workspace_overview() to authenticated;
revoke all on function public.shop_today(uuid) from public, anon;
grant execute on function public.shop_today(uuid) to authenticated;

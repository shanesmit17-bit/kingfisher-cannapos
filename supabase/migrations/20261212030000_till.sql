-- Restructure Phase D (11 Dec 2026): two small read-only lookups for the new budtender till.
-- Selling, limits, receipts, voids, refunds and offline mode are unchanged.

-- "Now serving" card: last visit, average basket and what the member usually buys (last 90 days).
-- Any signed-in staff member of the same business (budtenders sell to members), like member_allowance().
create or replace function public.member_usuals(p_member_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null or not public.session_ok() then raise exception 'Member not found'; end if;
  return (
    with s as (select id, total_cents, created_at from public.sales
                where member_id = v_m.id and status = 'completed' and created_at >= now() - interval '90 days')
    select jsonb_build_object(
      'visits', (select count(*) from s),
      'last_visit', (select max(created_at) from s),
      'avg_basket_cents', (select round(avg(total_cents))::bigint from s),
      'usuals', coalesce((select jsonb_agg(u order by u.times desc, u.name) from (
          select l.product_id, p.name, count(distinct l.sale_id) as times
            from public.sale_lines l join s on s.id = l.sale_id
            join public.products p on p.id = l.product_id and p.archived_at is null and p.active
           group by l.product_id, p.name
           order by count(distinct l.sale_id) desc, p.name limit 4) u), '[]'::jsonb))
  );
end $$;

-- Top bar: what the signed-in staff member has sold today (shop time of their till's shop, else their shop).
create or replace function public.my_shift_sales(p_shop_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_tz text; v_from timestamptz;
begin
  if v_me.id is null or not public.session_ok() or not public.can_access_shop(p_shop_id) then raise exception 'Not allowed'; end if;
  select timezone into v_tz from public.shops where id = p_shop_id;
  v_from := date_trunc('day', now() at time zone coalesce(v_tz, 'Africa/Johannesburg')) at time zone coalesce(v_tz, 'Africa/Johannesburg');
  return (select jsonb_build_object('sales_count', count(*), 'sales_cents', coalesce(sum(total_cents), 0))
            from public.sales where staff_id = v_me.id and shop_id = p_shop_id and status = 'completed' and created_at >= v_from);
end $$;

revoke all on function public.member_usuals(uuid) from public, anon;
grant execute on function public.member_usuals(uuid) to authenticated;
revoke all on function public.my_shift_sales(uuid) from public, anon;
grant execute on function public.my_shift_sales(uuid) to authenticated;

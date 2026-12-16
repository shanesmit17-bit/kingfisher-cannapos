-- Phase 5 (bug list 5.1 to 5.5). Add-only.
-- 5.1 Stock adjustments, waste, corrections, stock-take counts, deliveries and transfers are now written to the
--     audit log by the database itself (sales and refunds already have their own records, so they are left out).
--     The audit log stays append-only (existing trigger); nobody can edit or delete entries.
-- 5.2 stock_take_history: who started, submitted and approved each stock take, when, and what differed.
-- 5.4 staff_activity: one person's audit entries, for managers and owners.

drop trigger if exists audit_stock_moves on public.stock_moves;
create trigger audit_stock_moves after insert on public.stock_moves
  for each row when (new.reason not in ('sale', 'refund'))
  execute function public.audit_row();

create or replace function public.stock_take_history(p_shop_id uuid)
returns table (take_id uuid, status public.stock_take_status, category_name text, note text,
               started_by_name text, started_at timestamptz, submitted_by_name text, submitted_at timestamptz,
               approved_by_name text, closed_at timestamptz,
               products_counted int, products_differing int, net_difference numeric)
language plpgsql stable security definer set search_path = public
as $$
declare v_lead boolean := public.is_manager_or_owner();
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'Not allowed'; end if;
  return query
  select t.id, t.status, c.name, t.note, s1.full_name, t.started_at, s2.full_name, t.submitted_at,
         case when t.status = 'approved' then s3.full_name end, t.closed_at,
         (select count(*)::int from public.stock_take_lines l where l.take_id = t.id),
         case when v_lead then (select count(*)::int from public.stock_take_lines l where l.take_id = t.id and l.counted_qty <> l.system_qty) end,
         case when v_lead then (select coalesce(sum(l.counted_qty - l.system_qty), 0) from public.stock_take_lines l where l.take_id = t.id) end
    from public.stock_takes t
    left join public.categories c on c.id = t.category_id
    left join public.staff s1 on s1.id = t.started_by
    left join public.staff s2 on s2.id = t.submitted_by
    left join public.staff s3 on s3.id = t.closed_by
   where t.shop_id = p_shop_id and t.organisation_id = public.my_org_id()
   order by t.started_at desc limit 30;
end $$;
revoke all on function public.stock_take_history(uuid) from public, anon;
grant execute on function public.stock_take_history(uuid) to authenticated;

create or replace function public.staff_activity(p_staff_id uuid, p_limit int default 150)
returns table (id bigint, created_at timestamptz, action text, table_name text, record_id text, shop_name text, before jsonb, after jsonb)
language plpgsql stable security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_t public.staff;
begin
  if v_me.id is null or not public.session_ok() or v_me.role not in ('owner', 'manager') then raise exception 'Only a manager or owner can see this'; end if;
  select * into v_t from public.staff where staff.id = p_staff_id and organisation_id = v_me.organisation_id;
  if v_t.id is null then raise exception 'Person not found'; end if;
  if v_me.role = 'manager' and v_t.shop_id is distinct from v_me.shop_id then raise exception 'Managers can only see people at their own shop'; end if;
  return query
  select a.id, a.created_at, a.action, a.table_name, a.record_id, sh.name, a.before, a.after
    from public.audit_log a left join public.shops sh on sh.id = a.shop_id
   where a.actor_staff_id = p_staff_id and a.organisation_id = v_me.organisation_id
     and not (a.table_name = 'tills' and a.action = 'UPDATE' and (a.after - 'last_seen_at') = (a.before - 'last_seen_at'))
   order by a.created_at desc, a.id desc
   limit greatest(1, least(coalesce(p_limit, 150), 500));
end $$;
revoke all on function public.staff_activity(uuid, int) from public, anon;
grant execute on function public.staff_activity(uuid, int) to authenticated;

-- 5.5 Member profile: totals and recent purchases. Managers and owners of the member's shop only.
create or replace function public.member_purchases(p_member_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null or not public.session_ok() then raise exception 'Member not found'; end if;
  if not (public.is_manager_or_owner() and public.can_access_shop(v_m.home_shop_id)) then raise exception 'Only a manager or owner can see purchases'; end if;
  return (
    with s as (select * from public.sales where member_id = v_m.id and status = 'completed')
    select jsonb_build_object(
      'visits', (select count(*) from s),
      'spent_cents', (select coalesce(sum(total_cents), 0) from s),
      'average_cents', (select coalesce(round(avg(total_cents)), 0) from s),
      'first_at', (select min(created_at) from s),
      'last_at', (select max(created_at) from s),
      'recent', coalesce((select jsonb_agg(x order by x.created_at desc) from (
          select s2.id, s2.sale_no, s2.created_at, s2.total_cents,
                 (select string_agg(distinct p.method::text, ' + ') from public.sale_payments p where p.sale_id = s2.id) as paid_by,
                 (select count(*) from public.sale_lines l where l.sale_id = s2.id) as items
            from s s2 order by s2.created_at desc limit 15) x), '[]'::jsonb));
  );
end $$;
revoke all on function public.member_purchases(uuid) from public, anon;
grant execute on function public.member_purchases(uuid) to authenticated;

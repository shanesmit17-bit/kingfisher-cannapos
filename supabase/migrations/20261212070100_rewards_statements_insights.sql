-- Phase 2 (12 Dec 2026): CannaPOS Rewards, member statements and HQ insights.
--
-- Rewards: members earn points on what they spend and can pay with them at the till.
--   * Settings live on the business (organisations), owner only. Off until the owner switches it on.
--   * Every point that comes or goes is one row in loyalty_points (append-only), so the balance is a sum and
--     the history explains itself.
--   * Paying with points is a normal payment (method 'points') inside create_sale: a trigger on sale_payments
--     checks the balance and books the points, so a failed sale books nothing.
--   * Points are earned when create_sale finalises the sale (its totals update), on the part NOT paid with points.
--   * Voids hand everything back; refunds take back earned points in proportion, and a refund to points
--     credits the member.
-- Statements: one member's purchases, refunds, tab and points for any period (printable).
-- HQ insights: best sellers, category mix, budtender leaderboard, busiest hours, member loyalty, money owed.

-- ───────────── Settings ─────────────
alter table public.organisations
  add column loyalty_on             boolean not null default false,
  add column loyalty_spend_cents    integer not null default 1000 check (loyalty_spend_cents between 100 and 100000),  -- spend this to earn 1 point
  add column loyalty_point_cents    integer not null default 10   check (loyalty_point_cents between 1 and 1000),     -- 1 point pays this much
  add column loyalty_min_points     integer not null default 100  check (loyalty_min_points between 0 and 100000),    -- points can be used from here
  add column loyalty_welcome_points integer not null default 0    check (loyalty_welcome_points between 0 and 10000); -- given on approval

-- ───────────── Points ledger ─────────────
create type public.points_kind as enum ('earn', 'redeem', 'unearn', 'refund', 'void', 'welcome', 'adjust');

create table public.loyalty_points (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  member_id        uuid not null references public.members(id),
  shop_id          uuid references public.shops(id),
  sale_id          uuid references public.sales(id),
  refund_id        uuid references public.refunds(id),
  staff_id         uuid references public.staff(id),
  kind             public.points_kind not null,
  points           integer not null check (points <> 0),
  note             text check (note is null or length(note) <= 200),
  created_at       timestamptz not null default now()
);
create index loyalty_points_member_idx on public.loyalty_points (member_id, created_at desc);
create index loyalty_points_org_idx on public.loyalty_points (organisation_id, created_at desc);
create index loyalty_points_sale_idx on public.loyalty_points (sale_id) where sale_id is not null;

create or replace function private.points_locked() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Points history cannot be changed or deleted';
end $$;
revoke all on function private.points_locked() from public, anon, authenticated;
create trigger loyalty_points_no_change before update or delete on public.loyalty_points for each row execute function private.points_locked();
create trigger audit_loyalty_points after insert on public.loyalty_points for each row execute function public.audit_row();
create trigger licence_guard before insert or update or delete on public.loyalty_points for each row execute function private.enforce_licence();

alter table public.loyalty_points enable row level security;
create policy loyalty_points_read on public.loyalty_points for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner());
revoke all on public.loyalty_points from anon, authenticated;
grant select on public.loyalty_points to authenticated;
grant all on public.loyalty_points to service_role;

create or replace function private.points_balance(p_member_id uuid) returns integer
language sql stable security definer set search_path = public
as $$ select coalesce(sum(points), 0)::int from public.loyalty_points where member_id = p_member_id $$;
revoke all on function private.points_balance(uuid) from public, anon, authenticated;

-- ───────────── Paying with points (inside create_sale) ─────────────
create or replace function private.points_on_payment() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_s public.sales; v_o public.organisations; v_pts int; v_bal int;
begin
  if new.method::text <> 'points' then return new; end if;
  select * into v_s from public.sales where id = new.sale_id;
  if v_s.member_id is null then raise exception 'Paying with points needs a member'; end if;
  if v_s.offline_at is not null then raise exception 'Paying with points needs the internet'; end if;
  select * into v_o from public.organisations where id = v_s.organisation_id;
  if not v_o.loyalty_on then raise exception 'Rewards are switched off for this business'; end if;
  v_pts := ceil(new.amount_cents::numeric / v_o.loyalty_point_cents)::int;
  v_bal := private.points_balance(v_s.member_id);
  if v_bal < v_o.loyalty_min_points then raise exception 'Points can be used from % points. This member has %.', v_o.loyalty_min_points, v_bal; end if;
  if v_bal < v_pts then
    raise exception 'Not enough points: % points (R %) available', v_bal, to_char(v_bal * v_o.loyalty_point_cents / 100.0, 'FM999999990.00');
  end if;
  insert into public.loyalty_points (organisation_id, member_id, shop_id, sale_id, staff_id, kind, points)
  values (v_s.organisation_id, v_s.member_id, v_s.shop_id, v_s.id, v_s.staff_id, 'redeem', -v_pts);
  return new;
end $$;
revoke all on function private.points_on_payment() from public, anon, authenticated;
create trigger sale_payments_points before insert on public.sale_payments for each row execute function private.points_on_payment();

-- ───────────── Earning (when create_sale writes the final totals) ─────────────
create or replace function private.points_on_sale() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_o public.organisations; v_base bigint; v_pts int;
begin
  if new.member_id is null or new.status <> 'completed' then return null; end if;
  if exists (select 1 from public.loyalty_points where sale_id = new.id and kind = 'earn') then return null; end if;
  select * into v_o from public.organisations where id = new.organisation_id;
  if not v_o.loyalty_on then return null; end if;
  select new.total_cents - coalesce(sum(amount_cents), 0) into v_base from public.sale_payments where sale_id = new.id and method::text = 'points';
  v_pts := floor(v_base::numeric / v_o.loyalty_spend_cents)::int;
  if v_pts > 0 then
    insert into public.loyalty_points (organisation_id, member_id, shop_id, sale_id, staff_id, kind, points)
    values (new.organisation_id, new.member_id, new.shop_id, new.id, new.staff_id, 'earn', v_pts);
  end if;
  return null;
end $$;
revoke all on function private.points_on_sale() from public, anon, authenticated;
create trigger sales_points_earn after update of total_cents on public.sales
  for each row when (old.total_cents = 0 and new.total_cents > 0) execute function private.points_on_sale();

-- A void hands back whatever the sale did to the member's points.
create or replace function private.points_on_void() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_net int;
begin
  if new.member_id is null then return null; end if;
  select coalesce(sum(points), 0) into v_net from public.loyalty_points where sale_id = new.id;
  if v_net <> 0 then
    insert into public.loyalty_points (organisation_id, member_id, shop_id, sale_id, staff_id, kind, points, note)
    values (new.organisation_id, new.member_id, new.shop_id, new.id, new.voided_by, 'void', -v_net, 'Sale voided');
  end if;
  return null;
end $$;
revoke all on function private.points_on_void() from public, anon, authenticated;
create trigger sales_points_void after update of status on public.sales
  for each row when (old.status <> 'voided' and new.status = 'voided') execute function private.points_on_void();

-- A refund takes back earned points in proportion (all refunds so far, so rounding never drifts),
-- and a refund paid out as points credits the member.
create or replace function private.points_on_refund() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_s public.sales; v_o public.organisations; v_earned int; v_back int; v_refunded bigint; v_due int; v_pts int;
begin
  select * into v_s from public.sales where id = new.sale_id;
  if v_s.member_id is null then
    if new.method::text = 'points' then raise exception 'Only member sales can be refunded as points'; end if;
    return null;
  end if;
  select * into v_o from public.organisations where id = v_s.organisation_id;
  select coalesce(sum(points), 0) into v_earned from public.loyalty_points where sale_id = v_s.id and kind = 'earn';
  if v_earned > 0 and v_s.total_cents > 0 then
    select coalesce(-sum(points), 0) into v_back from public.loyalty_points where sale_id = v_s.id and kind = 'unearn';
    select coalesce(sum(amount_cents), 0) into v_refunded from public.refunds where sale_id = v_s.id;
    v_due := least(v_earned, floor(v_earned * least(v_refunded, v_s.total_cents)::numeric / v_s.total_cents)::int) - v_back;
    if v_due > 0 then
      insert into public.loyalty_points (organisation_id, member_id, shop_id, sale_id, refund_id, staff_id, kind, points, note)
      values (v_s.organisation_id, v_s.member_id, new.shop_id, v_s.id, new.id, new.staff_id, 'unearn', -v_due, 'Refund');
    end if;
  end if;
  if new.method::text = 'points' then
    v_pts := floor(new.amount_cents::numeric / v_o.loyalty_point_cents)::int;
    if v_pts > 0 then
      insert into public.loyalty_points (organisation_id, member_id, shop_id, sale_id, refund_id, staff_id, kind, points, note)
      values (v_s.organisation_id, v_s.member_id, new.shop_id, v_s.id, new.id, new.staff_id, 'refund', v_pts, left(new.reason, 200));
    end if;
  end if;
  return null;
end $$;
revoke all on function private.points_on_refund() from public, anon, authenticated;
create trigger refunds_points after insert on public.refunds for each row execute function private.points_on_refund();

-- Welcome points when a member is approved (once per member).
create or replace function private.points_welcome() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_o public.organisations;
begin
  select * into v_o from public.organisations where id = new.organisation_id;
  if not v_o.loyalty_on or v_o.loyalty_welcome_points <= 0 then return null; end if;
  if exists (select 1 from public.loyalty_points where member_id = new.id and kind = 'welcome') then return null; end if;
  insert into public.loyalty_points (organisation_id, member_id, shop_id, staff_id, kind, points, note)
  values (new.organisation_id, new.id, new.home_shop_id, new.approved_by, 'welcome', v_o.loyalty_welcome_points, 'Welcome to rewards');
  return null;
end $$;
revoke all on function private.points_welcome() from public, anon, authenticated;
create trigger members_points_welcome after update of status on public.members
  for each row when (old.status = 'pending' and new.status = 'active') execute function private.points_welcome();

-- create_sale: accept 'points' as a payment method (the trigger above does the checking).
do $do$
declare f record;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'create_sale'
              and p.prosrc like '%not in (''cash'', ''card'', ''account'')%' loop
    execute replace(pg_get_functiondef(f.oid), 'not in (''cash'', ''card'', ''account'')', 'not in (''cash'', ''card'', ''account'', ''points'')');
  end loop;
  if not exists (select 1 from pg_proc where proname = 'create_sale' and prosrc like '%''account'', ''points''%') then
    raise exception 'create_sale was not updated for points';
  end if;
end $do$;

-- ───────────── Rewards functions ─────────────
-- A member's points: balance, what it is worth, and the history. Any signed-in staff (the till shows it).
create or replace function public.member_points(p_member_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_m public.members; v_o public.organisations; v_bal int;
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null then raise exception 'Member not found'; end if;
  select * into v_o from public.organisations where id = v_m.organisation_id;
  v_bal := private.points_balance(v_m.id);
  return jsonb_build_object(
    'member_id', v_m.id, 'on', v_o.loyalty_on, 'balance', v_bal,
    'value_cents', v_bal * v_o.loyalty_point_cents,
    'point_cents', v_o.loyalty_point_cents, 'spend_cents', v_o.loyalty_spend_cents, 'min_points', v_o.loyalty_min_points,
    'can_redeem', v_o.loyalty_on and v_bal > 0 and v_bal >= v_o.loyalty_min_points,
    'lifetime', (select coalesce(sum(points), 0) from public.loyalty_points where member_id = v_m.id and kind in ('earn', 'welcome')),
    'lines', coalesce((select jsonb_agg(x order by x.at desc) from (
        select l.created_at as at, l.kind, l.points, s.sale_no as ref, sh.name as shop_name, st.full_name as staff_name, l.note,
               sum(l.points) over (order by l.created_at, l.id) as running
          from public.loyalty_points l
          left join public.sales s on s.id = l.sale_id
          left join public.shops sh on sh.id = l.shop_id
          left join public.staff st on st.id = l.staff_id
         where l.member_id = v_m.id
         order by l.created_at desc limit 60) x), '[]'::jsonb));
end $$;

-- Owner: switch rewards on/off and set the rates.
create or replace function public.set_loyalty(p_on boolean, p_spend_cents integer, p_point_cents integer, p_min_points integer, p_welcome_points integer)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff();
begin
  if not public.is_owner() then raise exception 'Only the owner can change rewards'; end if;
  if p_spend_cents is null or p_spend_cents not between 100 and 100000 then raise exception 'Points per rand: choose between R1 and R1 000 per point'; end if;
  if p_point_cents is null or p_point_cents not between 1 and 1000 then raise exception 'A point must be worth between 1c and R10'; end if;
  if p_point_cents * 2 > p_spend_cents then raise exception 'That gives away more than half of every sale. Lower the point value.'; end if;
  if p_min_points is null or p_min_points not between 0 and 100000 then raise exception 'Choose a minimum between 0 and 100 000 points'; end if;
  if p_welcome_points is null or p_welcome_points not between 0 and 10000 then raise exception 'Welcome points: 0 to 10 000'; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.organisations set loyalty_on = coalesce(p_on, false), loyalty_spend_cents = p_spend_cents, loyalty_point_cents = p_point_cents,
         loyalty_min_points = p_min_points, loyalty_welcome_points = p_welcome_points
   where id = v_me.organisation_id;
  return public.loyalty_overview();
end $$;

-- Managers and owners: give or take points by hand (a goodwill gesture, a correction). Always with a reason.
create or replace function public.adjust_points(p_member_id uuid, p_points integer, p_note text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_m public.members; v_bal int;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can adjust points'; end if;
  select * into v_m from public.members where id = p_member_id and organisation_id = v_me.organisation_id for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if coalesce(p_points, 0) = 0 or abs(p_points) > 100000 then raise exception 'Enter the points to add or take off'; end if;
  if length(trim(coalesce(p_note, ''))) < 3 then raise exception 'Give a reason'; end if;
  v_bal := private.points_balance(v_m.id);
  if v_bal + p_points < 0 then raise exception 'That takes off more than the member has (% points)', v_bal; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.loyalty_points (organisation_id, member_id, shop_id, staff_id, kind, points, note)
  values (v_me.organisation_id, v_m.id, coalesce(v_me.shop_id, v_m.home_shop_id), v_me.id, 'adjust', p_points, left(trim(p_note), 200));
  return public.member_points(v_m.id);
end $$;

-- The Rewards page: settings, what is owed in points, last 30 days, top members.
create or replace function public.loyalty_overview()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_o public.organisations;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see rewards'; end if;
  select * into v_o from public.organisations where id = public.my_org_id();
  return (
    with bal as (select member_id, sum(points)::int as b from public.loyalty_points where organisation_id = v_o.id group by member_id),
         recent as (select * from public.loyalty_points where organisation_id = v_o.id and created_at >= now() - interval '30 days')
    select jsonb_build_object(
      'settings', jsonb_build_object('on', v_o.loyalty_on, 'spend_cents', v_o.loyalty_spend_cents, 'point_cents', v_o.loyalty_point_cents,
                                     'min_points', v_o.loyalty_min_points, 'welcome_points', v_o.loyalty_welcome_points),
      'can_edit', public.is_owner(),
      'outstanding', (select coalesce(sum(b), 0) from bal),
      'outstanding_cents', (select coalesce(sum(b), 0) from bal) * v_o.loyalty_point_cents,
      'members_with_points', (select count(*) from bal where b > 0),
      'earned_30d', (select coalesce(sum(points), 0) from recent where kind in ('earn', 'welcome')),
      'redeemed_30d', (select coalesce(-sum(points), 0) from recent where kind = 'redeem'),
      'redeemed_30d_cents', (select coalesce(sum(sp.amount_cents), 0) from public.sale_payments sp join public.sales s on s.id = sp.sale_id
                              where s.organisation_id = v_o.id and s.status = 'completed' and sp.method::text = 'points' and s.created_at >= now() - interval '30 days'),
      'top', coalesce((select jsonb_agg(x order by x.balance desc) from (
          select m.id, m.member_no, m.first_name || ' ' || m.last_name as name, bal.b as balance, bal.b * v_o.loyalty_point_cents as value_cents,
                 m.last_visit_at
            from bal join public.members m on m.id = bal.member_id
           where bal.b > 0 order by bal.b desc limit 10) x), '[]'::jsonb),
      'recent', coalesce((select jsonb_agg(x order by x.at desc) from (
          select l.created_at as at, l.kind, l.points, m.member_no, m.first_name || ' ' || m.last_name as name, s.sale_no as ref, l.note
            from public.loyalty_points l join public.members m on m.id = l.member_id left join public.sales s on s.id = l.sale_id
           where l.organisation_id = v_o.id order by l.created_at desc limit 15) x), '[]'::jsonb)));
end $$;

-- ───────────── Member statement ─────────────
-- One member, one period (dates in the member's home-shop time): purchases, refunds, tab and points,
-- with opening and closing balances. Any signed-in staff (members ask at the counter).
create or replace function public.member_statement(p_member_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_m public.members; v_tz text; v_from timestamptz; v_to timestamptz; v_o public.organisations;
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null then raise exception 'Member not found'; end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'Choose a start and end date'; end if;
  if p_to - p_from > 400 then raise exception 'Choose a period of up to a year'; end if;
  select timezone into v_tz from public.shops where id = v_m.home_shop_id;
  select * into v_o from public.organisations where id = v_m.organisation_id;
  v_from := p_from::timestamp at time zone v_tz;
  v_to := (p_to + 1)::timestamp at time zone v_tz;
  return (
    with s as (select x.*, coalesce(x.offline_at, x.created_at) as at from public.sales x
                where x.member_id = v_m.id and x.status = 'completed' and coalesce(x.offline_at, x.created_at) >= v_from and coalesce(x.offline_at, x.created_at) < v_to),
         r as (select x.*, y.sale_no from public.refunds x join public.sales y on y.id = x.sale_id
                where y.member_id = v_m.id and x.created_at >= v_from and x.created_at < v_to),
         t as (select * from private.tab_lines(v_m.id)),
         p as (select * from public.loyalty_points where member_id = v_m.id)
    select jsonb_build_object(
      'member', jsonb_build_object('id', v_m.id, 'member_no', v_m.member_no, 'name', v_m.first_name || ' ' || v_m.last_name,
                                   'phone', v_m.phone, 'email', v_m.email, 'since', v_m.created_at,
                                   'home_shop', (select name from public.shops where id = v_m.home_shop_id)),
      'business', v_o.name,
      'from', p_from, 'to', p_to, 'timezone', v_tz,
      'purchases', coalesce((select jsonb_agg(z order by z.at) from (
          select s.id, s.at, s.sale_no, sh.name as shop_name, s.total_cents, s.limit_grams,
                 (select string_agg(l.name || case when l.sell_by = 'gram' then ' ' || trim(to_char(l.qty, 'FM9999990.##')) || ' g'
                                                   else ' ×' || trim(to_char(l.qty, 'FM9999990')) end, ', ' order by l.name)
                    from public.sale_lines l where l.sale_id = s.id) as items,
                 (select string_agg(distinct sp.method::text, ' + ') from public.sale_payments sp where sp.sale_id = s.id) as paid_by,
                 (select coalesce(sum(points), 0) from p where p.sale_id = s.id and p.kind = 'earn') as points
            from s join public.shops sh on sh.id = s.shop_id) z), '[]'::jsonb),
      'refunds', coalesce((select jsonb_agg(jsonb_build_object('at', r.created_at, 'sale_no', r.sale_no, 'amount_cents', r.amount_cents, 'method', r.method) order by r.created_at) from r), '[]'::jsonb),
      'totals', jsonb_build_object(
          'spent_cents', (select coalesce(sum(total_cents), 0) from s),
          'refunded_cents', (select coalesce(sum(amount_cents), 0) from r),
          'visits', (select count(distinct (at at time zone v_tz)::date) from s),
          'sales', (select count(*) from s),
          'grams', (select coalesce(sum(limit_grams), 0) from s)),
      'tab', jsonb_build_object(
          'opening_cents', (select coalesce(sum(amount_cents), 0) from t where at < v_from),
          'charged_cents', (select coalesce(sum(amount_cents), 0) from t where at >= v_from and at < v_to and amount_cents > 0),
          'paid_cents', (select coalesce(-sum(amount_cents), 0) from t where at >= v_from and at < v_to and amount_cents < 0),
          'closing_cents', (select coalesce(sum(amount_cents), 0) from t where at < v_to)),
      'points', jsonb_build_object(
          'on', v_o.loyalty_on, 'point_cents', v_o.loyalty_point_cents,
          'opening', (select coalesce(sum(points), 0) from p where created_at < v_from),
          'added', (select coalesce(sum(points), 0) from p where created_at >= v_from and created_at < v_to and points > 0),
          'used', (select coalesce(-sum(points), 0) from p where created_at >= v_from and created_at < v_to and points < 0),
          'closing', (select coalesce(sum(points), 0) from p where created_at < v_to))));
end $$;

-- ───────────── HQ insights ─────────────
-- Owner HQ, below the leaderboard: what sells, who sells it, when it is busy, how loyal members are,
-- and money still owed (tabs, points). Same periods and shop access as hq_dashboard.
create or replace function public.hq_insights(p_period text default 'today')
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_days int := case p_period when 'today' then 1 when 'week' then 7 when 'month' then 30 when 'year' then 365 end;
  v_o public.organisations;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see this'; end if;
  if v_days is null then raise exception 'Choose today, week, month or year'; end if;
  select * into v_o from public.organisations where id = public.my_org_id();
  return (
    with win as (
      select s.id, s.name, s.timezone,
             case when v_days = 1 then date_trunc('day', now() at time zone s.timezone) at time zone s.timezone
                  else now() - make_interval(days => v_days) end as cur_from
        from public.shops s
       where s.organisation_id = v_o.id and s.archived_at is null and public.can_access_shop(s.id)),
    s as (select x.*, w.timezone, w.name as shop_name, w.cur_from from public.sales x join win w on w.id = x.shop_id
           where x.status = 'completed' and x.created_at >= w.cur_from),
    l as (select l.*, (l.line_cents * (l.qty - l.refunded_qty) / l.qty)::bigint as net_cents from public.sale_lines l join s on s.id = l.sale_id where l.qty > 0),
    prod as (select l.product_id, max(p.name) as name, max(p.sell_by::text) as sell_by, sum(l.qty - l.refunded_qty) as qty, sum(l.net_cents) as cents
               from l join public.products p on p.id = l.product_id group by l.product_id),
    cat as (select c.name, sum(l.net_cents) as cents
              from l join public.products p on p.id = l.product_id join public.categories c on c.id = p.category_id group by c.name),
    who as (select s.staff_id, count(*) as n, sum(s.total_cents) as cents from s group by s.staff_id),
    mem as (select s.member_id, count(*) as n, sum(s.total_cents) as cents, min(s.cur_from) as cur_from from s where s.member_id is not null group by s.member_id),
    tabs as (select private.tab_balance(m.id) as b from public.members m
              where m.organisation_id = v_o.id
                and exists (select 1 from public.sales x join public.sale_payments sp on sp.sale_id = x.id where x.member_id = m.id and sp.method = 'account')),
    pts as (select coalesce(sum(points), 0) as b from public.loyalty_points where organisation_id = v_o.id)
    select jsonb_build_object(
      'period', p_period,
      'top_products', coalesce((select jsonb_agg(jsonb_build_object('id', product_id, 'name', name, 'sell_by', sell_by, 'qty', qty, 'cents', cents) order by cents desc)
                                 from (select * from prod where cents > 0 order by cents desc limit 6) x), '[]'::jsonb),
      'categories', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'cents', cents) order by cents desc) from cat where cents > 0), '[]'::jsonb),
      'budtenders', coalesce((select jsonb_agg(jsonb_build_object('id', st.id, 'name', st.full_name, 'role', st.role, 'shop', sh.name,
                                 'sales', who.n, 'cents', who.cents, 'avg_cents', who.cents / greatest(who.n, 1)) order by who.cents desc)
                                 from (select * from who order by cents desc limit 6) who
                                 join public.staff st on st.id = who.staff_id left join public.shops sh on sh.id = st.shop_id), '[]'::jsonb),
      -- busiest times: ISO weekday (1 = Monday) × hour, in each shop's own time
      'heat', coalesce((select jsonb_agg(jsonb_build_object('d', d, 'h', h, 'n', n)) from (
                 select extract(isodow from created_at at time zone timezone)::int as d, extract(hour from created_at at time zone timezone)::int as h, count(*) as n
                   from s group by 1, 2) x), '[]'::jsonb),
      'members', jsonb_build_object(
          'buyers', (select count(*) from mem),
          'returning', (select count(*) from mem where exists (select 1 from public.sales y where y.member_id = mem.member_id and y.status = 'completed' and y.created_at < mem.cur_from)),
          'visits_per_member', (select round(avg(n), 1) from mem),
          'spend_per_member_cents', (select coalesce(round(avg(cents)), 0) from mem),
          'walk_in_sales', (select count(*) from s where member_id is null)),
      'owed', jsonb_build_object(
          'tabs_cents', (select coalesce(sum(b), 0) from tabs where b > 0),
          'tabs_count', (select count(*) from tabs where b > 0),
          'points_on', v_o.loyalty_on,
          'points', (select b from pts),
          'points_cents', (select b from pts) * v_o.loyalty_point_cents,
          'points_paid_cents', (select coalesce(sum(sp.amount_cents), 0) from public.sale_payments sp join s on s.id = sp.sale_id where sp.method::text = 'points'))));
end $$;

revoke all on function public.member_points(uuid) from public, anon;
revoke all on function public.set_loyalty(boolean, integer, integer, integer, integer) from public, anon;
revoke all on function public.adjust_points(uuid, integer, text) from public, anon;
revoke all on function public.loyalty_overview() from public, anon;
revoke all on function public.member_statement(uuid, date, date) from public, anon;
revoke all on function public.hq_insights(text) from public, anon;
grant execute on function public.member_points(uuid) to authenticated;
grant execute on function public.set_loyalty(boolean, integer, integer, integer, integer) to authenticated;
grant execute on function public.adjust_points(uuid, integer, text) to authenticated;
grant execute on function public.loyalty_overview() to authenticated;
grant execute on function public.member_statement(uuid, date, date) to authenticated;
grant execute on function public.hq_insights(text) to authenticated;

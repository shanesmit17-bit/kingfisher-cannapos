-- Gap fixes after the restructure (Shane, 12 Dec):
-- 1. Member tabs: on-account sales already land in sale_payments (method 'account'); this adds the money coming
--    back (account_payments), the balance, a statement and the list of open tabs. Cash/card paid on a tab
--    counts in that till's cash-up through till_summary, so cash_up_till needs no change.
-- 2. Member numbers no longer get cut off after 99 999 members.

create table public.account_payments (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  till_id          uuid not null references public.tills(id),
  member_id        uuid not null references public.members(id),
  staff_id         uuid not null references public.staff(id),
  method           public.pay_method not null check (method in ('cash', 'card')),
  amount_cents     bigint not null check (amount_cents > 0),
  note             text check (note is null or length(note) <= 200),
  created_at       timestamptz not null default now()
);
create index account_payments_member_idx on public.account_payments (member_id, created_at desc);
create index account_payments_till_idx on public.account_payments (till_id, created_at);

create or replace function private.append_only() returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'Payments cannot be changed or deleted';
end $$;
revoke all on function private.append_only() from public, anon, authenticated;
create trigger account_payments_no_change before update or delete on public.account_payments for each row execute function private.append_only();
create trigger audit_account_payments after insert on public.account_payments for each row execute function public.audit_row();
create trigger licence_guard before insert or update or delete on public.account_payments for each row execute function private.enforce_licence();

alter table public.account_payments enable row level security;
create policy account_payments_read on public.account_payments for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner());
revoke all on public.account_payments from anon, authenticated;
grant select on public.account_payments to authenticated;
grant all on public.account_payments to service_role;

-- Every money movement on a member's tab: + on-account sale, − refund to account, − payment.
create or replace function private.tab_lines(p_member_id uuid)
returns table (at timestamptz, kind text, ref text, amount_cents bigint, method public.pay_method, shop_name text, staff_name text)
language sql stable security definer set search_path = public
as $$
  select s.created_at, 'sale', s.sale_no, sp.amount_cents, sp.method, sh.name, st.full_name
    from public.sale_payments sp join public.sales s on s.id = sp.sale_id
    join public.shops sh on sh.id = s.shop_id left join public.staff st on st.id = s.staff_id
   where s.member_id = p_member_id and sp.method = 'account' and s.status = 'completed'
  union all
  select r.created_at, 'refund', s.sale_no, -r.amount_cents, r.method, sh.name, st.full_name
    from public.refunds r join public.sales s on s.id = r.sale_id
    join public.shops sh on sh.id = r.shop_id left join public.staff st on st.id = r.staff_id
   where s.member_id = p_member_id and r.method = 'account'
  union all
  select p.created_at, 'payment', null, -p.amount_cents, p.method, sh.name, st.full_name
    from public.account_payments p join public.shops sh on sh.id = p.shop_id left join public.staff st on st.id = p.staff_id
   where p.member_id = p_member_id
$$;
revoke all on function private.tab_lines(uuid) from public, anon, authenticated;

create or replace function private.tab_balance(p_member_id uuid) returns bigint
language sql stable security definer set search_path = public
as $$ select coalesce(sum(amount_cents), 0)::bigint from private.tab_lines(p_member_id) $$;
revoke all on function private.tab_balance(uuid) from public, anon, authenticated;

-- A member's tab: balance and statement (newest first, with the running balance). Any signed-in staff of the business.
create or replace function public.member_account(p_member_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_m public.members;
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null then raise exception 'Member not found'; end if;
  return (
    with l as (select *, sum(amount_cents) over (order by at, kind, ref) as running from private.tab_lines(v_m.id))
    select jsonb_build_object(
      'member_id', v_m.id, 'member_no', v_m.member_no, 'name', v_m.first_name || ' ' || v_m.last_name,
      'balance_cents', coalesce((select sum(amount_cents) from l), 0),
      'charged_cents', coalesce((select sum(amount_cents) from l where kind = 'sale'), 0),
      'paid_cents', coalesce((select -sum(amount_cents) from l where kind <> 'sale'), 0),
      'oldest_unpaid', (select min(at) from l where kind = 'sale' and running > 0),
      'lines', coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc) from (select * from l order by at desc limit 200) x), '[]'::jsonb)));
end $$;

-- Take a payment on a tab at a till. Cash goes into that till's cash-up.
create or replace function public.pay_account(p_till_id uuid, p_member_id uuid, p_method public.pay_method, p_amount_cents bigint, p_note text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_t public.tills; v_m public.members; v_bal bigint; v_p public.account_payments;
begin
  v_t := private.check_till(p_till_id);
  select * into v_m from public.members where id = p_member_id and organisation_id = v_me.organisation_id for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if p_method not in ('cash', 'card') then raise exception 'Take a tab payment in cash or by card'; end if;
  if coalesce(p_amount_cents, 0) <= 0 then raise exception 'Enter the amount paid'; end if;
  v_bal := private.tab_balance(v_m.id);
  if v_bal <= 0 then raise exception 'This member has nothing on their tab'; end if;
  if p_amount_cents > v_bal then raise exception 'That is more than the tab (R %)', to_char(v_bal / 100.0, 'FM999999990.00'); end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.account_payments (organisation_id, shop_id, till_id, member_id, staff_id, method, amount_cents, note)
  values (v_me.organisation_id, v_t.shop_id, v_t.id, v_m.id, v_me.id, p_method, p_amount_cents, nullif(trim(p_note), ''))
  returning * into v_p;
  return jsonb_build_object('payment_id', v_p.id, 'balance_cents', v_bal - p_amount_cents);
end $$;

-- Open tabs across the business, biggest first (managers and owners).
create or replace function public.member_tabs()
returns table (member_id uuid, member_no text, name text, phone text, balance_cents bigint, last_charge_at timestamptz, last_payment_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see all tabs'; end if;
  return query
  with ids as (
    select distinct s.member_id from public.sales s join public.sale_payments sp on sp.sale_id = s.id
     where s.organisation_id = public.my_org_id() and sp.method = 'account' and s.member_id is not null)
  select m.id, m.member_no, m.first_name || ' ' || m.last_name, m.phone, b.bal,
         (select max(at) from private.tab_lines(m.id) t where t.kind = 'sale'),
         (select max(at) from private.tab_lines(m.id) t where t.kind = 'payment')
    from ids join public.members m on m.id = ids.member_id
    cross join lateral (select private.tab_balance(m.id) as bal) b
   where b.bal <> 0
   order by b.bal desc;
end $$;

-- Cash-up: tab payments taken on this till count as cash or card taken.
create or replace function public.till_summary(p_till_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_t public.tills; v_since timestamptz;
begin
  select * into v_t from public.tills where id = p_till_id;
  if v_t.id is null or not public.can_access_shop(v_t.shop_id) then raise exception 'Till not found'; end if;
  select coalesce(max(period_end), v_t.registered_at) into v_since from public.cash_ups where till_id = v_t.id;
  return (
    with s as (select * from public.sales where till_id = v_t.id and created_at > v_since and status = 'completed'),
         p as (select sp.* from public.sale_payments sp join s on s.id = sp.sale_id),
         r as (select * from public.refunds where till_id = v_t.id and created_at > v_since),
         t as (select * from public.account_payments where till_id = v_t.id and created_at > v_since)
    select jsonb_build_object(
      'till_id', v_t.id, 'till_name', v_t.name, 'since', v_since,
      'sales_count', (select count(*) from s),
      'sales_cents', (select coalesce(sum(total_cents), 0) from s),
      'vat_cents', (select coalesce(sum(vat_cents), 0) from s),
      'cash_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'cash') + (select coalesce(sum(amount_cents), 0) from t where method = 'cash'),
      'card_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'card') + (select coalesce(sum(amount_cents), 0) from t where method = 'card'),
      'account_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'account'),
      'tab_cash_cents', (select coalesce(sum(amount_cents), 0) from t where method = 'cash'),
      'tab_card_cents', (select coalesce(sum(amount_cents), 0) from t where method = 'card'),
      'tab_payments', (select count(*) from t),
      'cash_refunds_cents', (select coalesce(sum(amount_cents), 0) from r where method = 'cash'),
      'refunds_cents', (select coalesce(sum(amount_cents), 0) from r),
      'voids_count', (select count(*) from public.sales where till_id = v_t.id and voided_at > v_since),
      'last_sale_at', (select max(created_at) from s))
  );
end $$;

revoke all on function public.member_account(uuid) from public, anon;
revoke all on function public.pay_account(uuid, uuid, public.pay_method, bigint, text) from public, anon;
revoke all on function public.member_tabs() from public, anon;
grant execute on function public.member_account(uuid) to authenticated;
grant execute on function public.pay_account(uuid, uuid, public.pay_method, bigint, text) to authenticated;
grant execute on function public.member_tabs() to authenticated;

-- ───────── Member numbers: lpad(…, 5) would cut 123456 down to 12345 ─────────
create or replace function private.pad_member_no(n bigint) returns text
language sql immutable set search_path = '' as $$ select case when n >= 100000 then n::text else lpad(n::text, 5, '0') end $$;

do $do$
declare f record; v_def text;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prosrc like '%lpad(nextval(''public.member_no_seq'')::text, 5, ''0'')%' loop
    v_def := replace(pg_get_functiondef(f.oid), 'lpad(nextval(''public.member_no_seq'')::text, 5, ''0'')', 'private.pad_member_no(nextval(''public.member_no_seq''))');
    execute v_def;
  end loop;
end $do$;

-- Phase 6 (bug list 6.1): Member accounts (tabs) with a credit limit. Add-only.
-- Shane's rules: limit per member up to R5 000, balance paid at month end, one missed payment suspends the account.
-- Owners and managers open accounts, change limits and reactivate suspended accounts (Shane, 16 Dec).
-- Every On account sale is checked by the database: account active AND balance + sale within the limit.
-- Every change is written to the audit log by the database (audit_row).

create table public.member_accounts (
  member_id         uuid primary key references public.members(id),
  organisation_id   uuid not null references public.organisations(id),
  limit_cents       bigint not null check (limit_cents between 1 and 500000),
  status            text not null default 'active' check (status in ('active', 'suspended')),
  status_reason     text check (status_reason is null or length(status_reason) <= 200),
  opened_by         uuid references public.staff(id),
  opened_at         timestamptz not null default now(),
  status_changed_by uuid references public.staff(id),
  status_changed_at timestamptz not null default now()
);
create index member_accounts_org_idx on public.member_accounts (organisation_id, status);

create trigger audit_member_accounts after insert or update on public.member_accounts for each row execute function public.audit_row();
create trigger licence_guard before insert or update or delete on public.member_accounts for each row execute function private.enforce_licence();

alter table public.member_accounts enable row level security;
create policy member_accounts_read on public.member_accounts for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner());
revoke all on public.member_accounts from anon, authenticated;
grant select on public.member_accounts to authenticated;
grant all on public.member_accounts to service_role;

-- Members who already owed money keep working: an active account at the maximum limit.
insert into public.member_accounts (member_id, organisation_id, limit_cents, status_reason)
select m.id, m.organisation_id, 500000, 'Existing tab'
  from public.members m where m.account_active
on conflict do nothing;

-- The server-side rule for every On account payment (replaces the Phase 2 check).
create or replace function private.require_active_account()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_member uuid; a public.member_accounts; v_bal bigint;
begin
  if new.method <> 'account' then return new; end if;
  select s.member_id into v_member from public.sales s where s.id = new.sale_id;
  select * into a from public.member_accounts where member_id = v_member for update;
  if a.member_id is null or a.status <> 'active' then raise exception 'This member does not have an active account'; end if;
  v_bal := private.tab_balance(v_member);
  if v_bal + new.amount_cents > a.limit_cents then
    raise exception 'Over the account limit: limit R %, already owes R %', to_char(a.limit_cents / 100.0, 'FM999999990.00'), to_char(greatest(v_bal, 0) / 100.0, 'FM999999990.00');
  end if;
  return new;
end $$;

create or replace function public.member_account_active(p_member_id uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  return coalesce((select status = 'active' from public.member_accounts where member_id = p_member_id and organisation_id = public.my_org_id()), false);
end $$;

-- What the till and the member profile show: is there an account, what is the limit, what can still be spent.
create or replace function public.member_account_state(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare a public.member_accounts; v_bal bigint;
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into a from public.member_accounts where member_id = p_member_id and organisation_id = public.my_org_id();
  if a.member_id is null then return jsonb_build_object('exists', false, 'active', false); end if;
  v_bal := private.tab_balance(p_member_id);
  return jsonb_build_object('exists', true, 'active', a.status = 'active', 'status', a.status, 'reason', a.status_reason,
    'limit_cents', a.limit_cents, 'balance_cents', v_bal, 'available_cents', greatest(a.limit_cents - v_bal, 0),
    'opened_at', a.opened_at, 'status_changed_at', a.status_changed_at);
end $$;
revoke all on function public.member_account_active(uuid), public.member_account_state(uuid) from public, anon;
grant execute on function public.member_account_active(uuid), public.member_account_state(uuid) to authenticated;

-- Open an account for an existing, active member. Owners and managers.
create or replace function public.open_member_account(p_member_id uuid, p_limit_cents bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_me public.staff := private.require_lead(); v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = v_me.organisation_id;
  if v_m.id is null or not public.can_access_shop(v_m.home_shop_id) then raise exception 'Member not found'; end if;
  if exists (select 1 from public.member_accounts where member_id = v_m.id) then raise exception 'This member already has an account'; end if;
  if v_m.status <> 'active' then raise exception 'Only an approved, active member can have an account'; end if;
  if coalesce(p_limit_cents, 0) < 100 or p_limit_cents > 500000 then raise exception 'The limit must be between R1 and R5 000'; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.member_accounts (member_id, organisation_id, limit_cents, opened_by, status_changed_by) values (v_m.id, v_me.organisation_id, p_limit_cents, v_me.id, v_me.id);
  return public.member_account_state(v_m.id);
end $$;

-- Change the limit, suspend, or reactivate. Owners and managers.
create or replace function public.update_member_account(p_member_id uuid, p_limit_cents bigint, p_status text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_me public.staff := private.require_lead(); a public.member_accounts; v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = v_me.organisation_id;
  if v_m.id is null or not public.can_access_shop(v_m.home_shop_id) then raise exception 'Member not found'; end if;
  select * into a from public.member_accounts where member_id = v_m.id for update;
  if a.member_id is null then raise exception 'This member has no account yet'; end if;
  if p_status not in ('active', 'suspended') then raise exception 'Unknown status'; end if;
  if coalesce(p_limit_cents, 0) < 100 or p_limit_cents > 500000 then raise exception 'The limit must be between R1 and R5 000'; end if;
  if p_status = 'suspended' and a.status = 'active' and length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a reason for suspending'; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.member_accounts set limit_cents = p_limit_cents, status = p_status,
         status_reason = case when p_status = 'suspended' then left(trim(coalesce(nullif(trim(p_reason), ''), a.status_reason)), 200) else null end,
         status_changed_by = case when p_status <> a.status then v_me.id else status_changed_by end,
         status_changed_at = case when p_status <> a.status then now() else status_changed_at end
   where member_id = v_m.id;
  return public.member_account_state(v_m.id);
end $$;
revoke all on function public.open_member_account(uuid, bigint), public.update_member_account(uuid, bigint, text, text) from public, anon;
grant execute on function public.open_member_account(uuid, bigint), public.update_member_account(uuid, bigint, text, text) to authenticated;

-- Month end: any active account that still owes money from before this month, and has not paid it, is suspended.
-- Runs nightly but acts only on the 1st (South African date). p_today lets tests run it for any day.
create or replace function private.suspend_overdue_accounts(p_today date default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_today date := coalesce(p_today, (now() at time zone 'Africa/Johannesburg')::date); v_start timestamptz; a record; v_prior bigint; v_paid bigint; v_n int := 0;
begin
  if p_today is null and extract(day from v_today) <> 1 then return 0; end if;
  v_start := date_trunc('month', v_today)::timestamp at time zone 'Africa/Johannesburg';
  for a in select * from public.member_accounts where status = 'active' loop
    select coalesce(sum(amount_cents) filter (where at < v_start), 0), -coalesce(sum(amount_cents) filter (where at >= v_start and kind <> 'sale'), 0)
      into v_prior, v_paid from private.tab_lines(a.member_id);
    if v_prior - v_paid > 0 then
      update public.member_accounts set status = 'suspended', status_reason = 'Missed month-end payment', status_changed_at = now(), status_changed_by = null where member_id = a.member_id;
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end $$;
revoke all on function private.suspend_overdue_accounts(date) from public, anon, authenticated;

do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('member-accounts-month-end', '30 22 * * *', 'select private.suspend_overdue_accounts()');  -- 00:30 South Africa
exception when others then
  raise notice 'pg_cron not available here; month-end suspension not scheduled (%)', sqlerrm;
end $$;

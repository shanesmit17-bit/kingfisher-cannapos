-- Phase 2 (bug list 2.1, 2.2). Add-only.
-- 2.1 Every NEW sale needs a member (compliance). Old member-less sales stay as they are, so this is a
--     trigger on insert, not a NOT NULL rule.
-- 2.2 "On account" is only allowed for a member whose account is active. Member Tabs (Phase 6) will switch
--     accounts on; until then members.account_active is false, except members who already owe something.

alter table public.members add column if not exists account_active boolean not null default false;

update public.members m set account_active = true
 where not account_active and private.tab_balance(m.id) <> 0;

create or replace function private.require_sale_member()
returns trigger language plpgsql set search_path = public as $$
begin
  -- A sale saved offline already happened at the till, so it is kept (and flagged) instead of lost.
  if new.member_id is null and new.offline_at is null then
    raise exception 'Choose the member first. A sale needs a registered member.';
  end if;
  return new;
end $$;
revoke all on function private.require_sale_member() from public, anon, authenticated;
drop trigger if exists sales_require_member on public.sales;
create trigger sales_require_member before insert on public.sales
  for each row execute function private.require_sale_member();

create or replace function private.require_active_account()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.method = 'account' and not coalesce((
       select m.account_active from public.sales s join public.members m on m.id = s.member_id where s.id = new.sale_id), false) then
    raise exception 'This member does not have an active account';
  end if;
  return new;
end $$;
revoke all on function private.require_active_account() from public, anon, authenticated;
drop trigger if exists sale_payments_account_active on public.sale_payments;
create trigger sale_payments_account_active before insert on public.sale_payments
  for each row execute function private.require_active_account();

-- The till asks this to decide whether to show the On account option.
create or replace function public.member_account_active(p_member_id uuid)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  return coalesce((select account_active from public.members where id = p_member_id and organisation_id = public.my_org_id()), false);
end $$;
revoke all on function public.member_account_active(uuid) from public, anon;
grant execute on function public.member_account_active(uuid) to authenticated;

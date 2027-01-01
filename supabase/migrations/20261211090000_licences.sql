-- Licences & KingFisher Console (Shane, 10 Dec 2026; docs/LICENSING.md).
-- Manual and simple: a client pays Shane's invoice, Shane grants a licence in the console, the owner gets an invite.
-- No payment gateway, no prices stored. Nothing locks by itself: an ended licence shows "overdue" and keeps working;
-- only Shane's Suspend locks a business (view and export only). Data is never deleted.
-- The console shows business-level data only, never members (POPIA).

create type public.licence_package as enum ('trial', 'monthly', 'yearly', 'lifetime');

-- KingFisher system admins (Shane). Not shop staff.
create table public.platform_admins (
  user_id  uuid primary key references auth.users(id),
  added_at timestamptz not null default now()
);

create table public.licences (
  id               uuid primary key default gen_random_uuid(),
  licence_no       int generated always as identity unique,
  organisation_id  uuid unique references public.organisations(id),       -- null until the owner sets up
  owner_email      text not null check (owner_email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and length(owner_email) <= 254),
  business_name    text not null check (length(trim(business_name)) between 2 and 120),
  package          public.licence_package not null,
  shops_allowed    int not null default 1 check (shops_allowed between 1 and 500),
  starts_at        timestamptz not null default now(),
  ends_at          timestamptz,                                           -- null = lifetime
  suspended_at     timestamptz,
  suspended_reason text check (suspended_reason is null or length(suspended_reason) <= 300),
  notes            text check (notes is null or length(notes) <= 1000),
  created_by       uuid references auth.users(id),
  created_at       timestamptz not null default now(),
  check ((package = 'lifetime') = (ends_at is null))
);
-- One unused licence per email at a time.
create unique index licences_unused_email_idx on public.licences (lower(owner_email)) where organisation_id is null;

-- What happened to each licence, and the income log (amounts Shane typed in from his own invoices).
create table public.licence_events (
  id           uuid primary key default gen_random_uuid(),
  licence_id   uuid not null references public.licences(id),
  action       text not null check (action in ('grant','extend','change_package','change_shops','suspend','restore','change_email','resend_invite','set_up','payment','note')),
  package      public.licence_package,
  detail       text check (detail is null or length(detail) <= 300),
  amount_cents bigint check (amount_cents is null or amount_cents >= 0),
  invoice_ref  text check (invoice_ref is null or length(invoice_ref) <= 60),
  payment_ref  text check (payment_ref is null or length(payment_ref) <= 60),
  note         text check (note is null or length(note) <= 500),
  ends_at      timestamptz,
  actor        uuid references auth.users(id),
  at           timestamptz not null default now()
);
create index licence_events_licence_idx on public.licence_events (licence_id, at desc);
create trigger licence_events_locked before update or delete on public.licence_events for each row execute function public.audit_log_is_append_only();

alter table public.platform_admins enable row level security;
alter table public.licences enable row level security;
alter table public.licence_events enable row level security;
revoke all on public.platform_admins, public.licences, public.licence_events from anon, authenticated;
grant all on public.platform_admins, public.licences, public.licence_events to service_role;
-- No direct access for app users at all: everything goes through the functions below.

-- ───────────── helpers ─────────────
create or replace function private.licence_period(p public.licence_package) returns interval
language sql immutable as $$
  select case p when 'trial' then interval '14 days' when 'monthly' then interval '1 month' when 'yearly' then interval '12 months' end
$$;

create or replace function private.licence_state(l public.licences) returns text
language sql stable as $$
  select case
    when l.suspended_at is not null then 'suspended'
    when l.organisation_id is null then 'invited'
    when l.ends_at is not null and l.ends_at <= now() then 'overdue'
    when l.ends_at is not null and l.ends_at <= now() + interval '14 days' then 'due_soon'
    else 'active' end
$$;

-- False only when the business's licence is suspended. (No licence row = allowed, e.g. during the migration.)
create or replace function private.licence_ok(p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.licences where organisation_id = p_org and suspended_at is not null)
$$;
revoke all on function private.licence_period(public.licence_package), private.licence_state(public.licences), private.licence_ok(uuid) from public, anon, authenticated;

-- Shane, with two-step (or the testing-mode switch his own business has on).
create or replace function public.is_platform_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid())
     and (coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
          or exists (select 1 from public.staff s join public.organisations o on o.id = s.organisation_id
                      where s.user_id = auth.uid() and s.active and not o.mfa_required))
$$;

create or replace function private.require_platform_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_platform_admin() then raise exception 'Only the KingFisher system admin can do this'; end if;
end $$;
revoke all on function private.require_platform_admin() from public, anon, authenticated;

-- ───────────── enforcement: a suspended business can look, not change ─────────────
-- One trigger on every business table covers every way of writing (functions, direct writes) for signed-in users.
-- Service-role jobs (edge functions, scheduled retention) check the licence themselves or are housekeeping.
create or replace function private.enforce_licence() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(coalesce(new, old)); v_org uuid;
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  if r ? 'organisation_id' then v_org := (r ->> 'organisation_id')::uuid;
  elsif r ? 'shop_id' then select organisation_id into v_org from public.shops where id = (r ->> 'shop_id')::uuid;
  elsif r ? 'take_id' then select organisation_id into v_org from public.stock_takes where id = (r ->> 'take_id')::uuid;
  elsif r ? 'staff_id' then select organisation_id into v_org from public.staff where id = (r ->> 'staff_id')::uuid;
  end if;
  if v_org is not null and not private.licence_ok(v_org) then
    raise exception 'This business''s CannaPOS licence is suspended: you can view and export, but not make changes. Please contact KingFisher.';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function private.enforce_licence() from public, anon, authenticated;

do $do$
declare t text;
begin
  foreach t in array array['cash_ups','categories','member_consents','member_identity','members','product_codes','products','refunds',
                           'sales','shops','staff','stock_batches','stock_moves','stock_takes','stock_take_lines','suppliers','tills','staff_rights','staff_pins'] loop
    execute format('create trigger licence_guard before insert or update or delete on public.%I for each row execute function private.enforce_licence()', t);
  end loop;
end $do$;

-- Shops count against the licence (adding a shop, or bringing an archived one back).
create or replace function private.enforce_shop_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_lic public.licences; v_count int;
begin
  if new.archived_at is not null or (tg_op = 'UPDATE' and old.archived_at is null) then return new; end if;
  select * into v_lic from public.licences where organisation_id = new.organisation_id for update;
  if v_lic.id is null then return new; end if;
  select count(*) into v_count from public.shops where organisation_id = new.organisation_id and archived_at is null and id <> new.id;
  if v_count >= v_lic.shops_allowed then
    raise exception 'Your CannaPOS licence covers % shop%. Ask KingFisher to add more.', v_lic.shops_allowed, case when v_lic.shops_allowed = 1 then '' else 's' end;
  end if;
  return new;
end $$;
revoke all on function private.enforce_shop_limit() from public, anon, authenticated;
create trigger licence_shop_limit before insert or update of archived_at on public.shops for each row execute function private.enforce_shop_limit();

-- ───────────── set-up: only emails with a licence can start a business ─────────────
create or replace function public.can_set_up() returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null
     and not exists (select 1 from public.staff where user_id = auth.uid())
     and exists (select 1 from public.licences l join auth.users u on lower(u.email) = lower(l.owner_email)
                  where u.id = auth.uid() and l.organisation_id is null and l.suspended_at is null)
$$;
revoke all on function public.can_set_up() from public, anon;
grant execute on function public.can_set_up() to authenticated;

create or replace function public.bootstrap_organisation(p_org_name text, p_shop_name text, p_shop_code text, p_owner_name text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_org uuid; v_email text; v_lic public.licences;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select email into v_email from auth.users where id = auth.uid();
  perform pg_advisory_xact_lock(hashtext(lower(coalesce(v_email, ''))));
  if exists (select 1 from public.staff where user_id = auth.uid()) then raise exception 'This account already belongs to a business'; end if;
  select * into v_lic from public.licences
   where lower(owner_email) = lower(v_email) and organisation_id is null and suspended_at is null for update;
  if v_lic.id is null then raise exception 'There is no CannaPOS licence for this email yet. KingFisher sets that up for you.'; end if;
  insert into public.organisations (name) values (trim(p_org_name)) returning id into v_org;
  update public.licences set organisation_id = v_org where id = v_lic.id;
  insert into public.licence_events (licence_id, action, detail, actor) values (v_lic.id, 'set_up', left(trim(p_org_name), 300), auth.uid());
  insert into public.shops (organisation_id, name, code) values (v_org, trim(p_shop_name), upper(trim(p_shop_code)));
  insert into public.staff (user_id, organisation_id, shop_id, staff_code, full_name, role, email)
  values (auth.uid(), v_org, null, 'OWN-' || lpad(nextval('public.staff_code_seq')::text, 4, '0'), trim(p_owner_name), 'owner', v_email);
  return v_org;
end $$;

-- Staff can't be added with an email that is waiting to set up its own business (staff-admin asks first).
create or replace function public.licence_email_reserved(p_email text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.licences where lower(owner_email) = lower(trim(p_email)) and organisation_id is null)
$$;
revoke all on function public.licence_email_reserved(text) from public, anon, authenticated;
grant execute on function public.licence_email_reserved(text) to service_role;

-- For the shop's own screens: the banner and the lock. Status and dates only.
create or replace function public.my_licence() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('licence_no', l.licence_no, 'package', l.package, 'state', private.licence_state(l), 'ends_at', l.ends_at,
                            'shops_allowed', l.shops_allowed, 'suspended_reason', l.suspended_reason)
    from public.licences l where l.organisation_id = public.my_org_id()
$$;
create or replace function public.my_licence_ok() returns boolean
language sql stable security definer set search_path = public as $$ select private.licence_ok(public.my_org_id()) $$;
revoke all on function public.my_licence(), public.my_licence_ok() from public, anon;
grant execute on function public.my_licence(), public.my_licence_ok() to authenticated;

create or replace function public.pin_login_check(p_staff_code text, p_pin text, p_till_id uuid, p_till_secret text)
returns table (ok boolean, login_email text, message text)
language plpgsql security definer set search_path = public, extensions
as $$
declare v_till public.tills; v_staff public.staff; v_pin public.staff_pins;
begin
  select t.* into v_till from public.tills t join public.till_secrets ts on ts.till_id = t.id
  where t.id = p_till_id and t.revoked_at is null
    and ts.secret_hash = encode(extensions.digest(coalesce(p_till_secret, ''), 'sha256'), 'hex');
  if v_till.id is null then
    return query select false, null::text, 'This device is not a registered till';
    return;
  end if;

  -- A suspended licence closes the tills (owners and managers can still sign in to view and export).
  if not private.licence_ok((select organisation_id from public.shops where id = v_till.shop_id)) then
    return query select false, null::text, 'This shop''s CannaPOS licence is suspended. Ask your manager.';
    return;
  end if;

  select * into v_staff from public.staff where staff_code = upper(trim(p_staff_code)) and active;
  if v_staff.id is null or v_staff.role <> 'budtender' or v_staff.shop_id <> v_till.shop_id then
    return query select false, null::text, 'Staff ID or PIN is wrong';
    return;
  end if;

  select * into v_pin from public.staff_pins where staff_id = v_staff.id for update;
  if v_pin.staff_id is null then
    return query select false, null::text, 'No PIN set. Ask a manager';
    return;
  end if;
  if v_pin.locked_until is not null and v_pin.locked_until > now() then
    return query select false, null::text, 'Too many wrong PINs. Try again in 15 minutes or ask a manager';
    return;
  end if;
  -- A finished lock starts a fresh window of 5 tries.
  if v_pin.locked_until is not null then
    update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = v_staff.id;
    v_pin.failed_attempts := 0;
  end if;

  if v_pin.pin_hash = extensions.crypt(p_pin, v_pin.pin_hash) then
    update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = v_staff.id;
    update public.tills set last_seen_at = now() where id = v_till.id;
    insert into public.staff_till_binding (staff_id, till_id) values (v_staff.id, v_till.id)
      on conflict (staff_id) do update set till_id = excluded.till_id, bound_at = now();
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, after)
    values (v_staff.organisation_id, v_till.shop_id, v_staff.id, 'PIN_ACCEPTED', jsonb_build_object('till_id', v_till.id));
    return query select true, (select email from auth.users where id = v_staff.user_id)::text, 'ok';
  else
    update public.staff_pins
      set failed_attempts = v_pin.failed_attempts + 1,
          locked_until = case when v_pin.failed_attempts + 1 >= 5 then now() + interval '15 minutes' end
      where staff_id = v_staff.id;
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, after)
    values (v_staff.organisation_id, v_till.shop_id, v_staff.id, 'PIN_FAILED', jsonb_build_object('till_id', v_till.id));
    return query select false, null::text, 'Staff ID or PIN is wrong';
  end if;
end $$;


-- ───────────── the console (Shane only) ─────────────
create or replace function public.console_overview() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_platform_admin();
  return jsonb_build_object(
    'clients', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'licence_no', l.licence_no, 'business_name', l.business_name, 'owner_email', l.owner_email, 'package', l.package,
        'shops_allowed', l.shops_allowed, 'starts_at', l.starts_at, 'ends_at', l.ends_at, 'state', private.licence_state(l),
        'suspended_reason', l.suspended_reason, 'organisation', o.name,
        'shops', (select count(*) from public.shops s where s.organisation_id = l.organisation_id and s.archived_at is null),
        'staff', (select count(*) from public.staff s where s.organisation_id = l.organisation_id and s.active),
        'last_sale_at', (select max(created_at) from public.sales s where s.organisation_id = l.organisation_id)
      ) order by l.licence_no) from public.licences l left join public.organisations o on o.id = l.organisation_id), '[]'::jsonb),
    'income', coalesce((
      select jsonb_agg(jsonb_build_object('month', m, 'amount_cents', amt) order by m desc) from (
        select to_char(at at time zone 'Africa/Johannesburg', 'YYYY-MM') m, sum(amount_cents) amt
          from public.licence_events where amount_cents is not null and at > now() - interval '13 months' group by 1) x), '[]'::jsonb)
  );
end $$;

create or replace function public.console_client(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l public.licences;
begin
  perform private.require_platform_admin();
  select * into l from public.licences where id = p_id;
  if l.id is null then raise exception 'Licence not found'; end if;
  return to_jsonb(l) || jsonb_build_object(
    'state', private.licence_state(l),
    'organisation', (select name from public.organisations where id = l.organisation_id),
    'shops', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'code', code, 'archived', archived_at is not null) order by name)
                         from public.shops where organisation_id = l.organisation_id), '[]'::jsonb),
    'staff', coalesce((select jsonb_object_agg(role, n) from (select role, count(*) n from public.staff where organisation_id = l.organisation_id and active group by role) x), '{}'::jsonb),
    'owners', coalesce((select jsonb_agg(jsonb_build_object('name', full_name, 'email', email, 'phone', phone)) from public.staff
                          where organisation_id = l.organisation_id and role = 'owner' and active), '[]'::jsonb),
    'last_sale_at', (select max(created_at) from public.sales where organisation_id = l.organisation_id),
    'events', coalesce((select jsonb_agg(to_jsonb(e) order by e.at desc) from public.licence_events e where e.licence_id = l.id), '[]'::jsonb)
  );
end $$;

-- p: { email, business_name, package, shops_allowed, starts_at?, amount_cents?, invoice_ref?, payment_ref?, note? }
create or replace function public.console_grant(p jsonb) returns public.licences
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(trim(p ->> 'email')); v_pkg public.licence_package := (p ->> 'package')::public.licence_package;
        v_start timestamptz := coalesce(nullif(p ->> 'starts_at', '')::timestamptz, now()); l public.licences;
begin
  perform private.require_platform_admin();
  if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter the owner''s email'; end if;
  perform pg_advisory_xact_lock(hashtext(v_email));
  if exists (select 1 from public.staff s left join auth.users u on u.id = s.user_id where lower(coalesce(u.email, s.email)) = v_email) then
    raise exception 'That email already belongs to a business in CannaPOS. Use another email, or add shops to that business''s licence.';
  end if;
  if exists (select 1 from public.licences where lower(owner_email) = v_email and organisation_id is null) then
    raise exception 'That email already has a licence waiting to be set up';
  end if;
  insert into public.licences (owner_email, business_name, package, shops_allowed, starts_at, ends_at, notes, created_by)
  values (v_email, trim(p ->> 'business_name'), v_pkg, coalesce((p ->> 'shops_allowed')::int, 1), v_start,
          case when v_pkg = 'lifetime' then null else v_start + private.licence_period(v_pkg) end, nullif(trim(p ->> 'note'), ''), auth.uid())
  returning * into l;
  insert into public.licence_events (licence_id, action, package, amount_cents, invoice_ref, payment_ref, note, ends_at, actor)
  values (l.id, 'grant', v_pkg, nullif(p ->> 'amount_cents', '')::bigint, nullif(trim(p ->> 'invoice_ref'), ''), nullif(trim(p ->> 'payment_ref'), ''),
          nullif(trim(p ->> 'note'), ''), l.ends_at, auth.uid());
  return l;
end $$;

-- p_action: extend {periods?} | change_package {package} | change_shops {shops_allowed} | suspend {reason} | restore
--           | change_email {email} | resend_invite | payment | note. Every action can carry amount_cents, invoice_ref, payment_ref, note.
create or replace function public.console_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb) returns public.licences
language plpgsql security definer set search_path = public as $$
declare l public.licences; v_pkg public.licence_package; v_n int; v_detail text; v_email text; v_active int;
begin
  perform private.require_platform_admin();
  select * into l from public.licences where id = p_id for update;
  if l.id is null then raise exception 'Licence not found'; end if;
  case p_action
    when 'extend' then
      if l.package = 'lifetime' then raise exception 'A lifetime licence doesn''t end'; end if;
      v_n := coalesce((p ->> 'periods')::int, 1);
      if v_n not between 1 and 36 then raise exception 'Extend by 1 to 36 periods'; end if;
      update public.licences set ends_at = greatest(coalesce(ends_at, now()), now()) + private.licence_period(package) * v_n where id = l.id returning * into l;
      v_detail := v_n || ' × ' || l.package;
    when 'change_package' then
      v_pkg := (p ->> 'package')::public.licence_package;
      if v_pkg is null or v_pkg = l.package then raise exception 'Choose a different package'; end if;
      update public.licences set package = v_pkg,
             ends_at = case when v_pkg = 'lifetime' then null
                            when l.package = 'lifetime' then now() + private.licence_period(v_pkg)
                            else greatest(coalesce(ends_at, now()), now()) + private.licence_period(v_pkg) end
       where id = l.id returning * into l;
      v_detail := 'to ' || v_pkg;
    when 'change_shops' then
      v_n := (p ->> 'shops_allowed')::int;
      select count(*) into v_active from public.shops where organisation_id = l.organisation_id and archived_at is null;
      if v_n is null or v_n < 1 then raise exception 'At least 1 shop'; end if;
      if v_n < v_active then raise exception 'This business has % open shops. They archive one first, then lower the number.', v_active; end if;
      v_detail := l.shops_allowed || ' → ' || v_n;
      update public.licences set shops_allowed = v_n where id = l.id returning * into l;
    when 'suspend' then
      if l.suspended_at is not null then raise exception 'Already suspended'; end if;
      if length(trim(coalesce(p ->> 'reason', ''))) < 3 then raise exception 'Give a reason (the owner sees it)'; end if;
      update public.licences set suspended_at = now(), suspended_reason = trim(p ->> 'reason') where id = l.id returning * into l;
      v_detail := l.suspended_reason;
    when 'restore' then
      if l.suspended_at is null then raise exception 'Not suspended'; end if;
      update public.licences set suspended_at = null, suspended_reason = null where id = l.id returning * into l;
    when 'change_email' then
      if l.organisation_id is not null then raise exception 'This business is set up already: change the owner''s sign-in under Users & access'; end if;
      v_email := lower(trim(p ->> 'email'));
      if v_email is null or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Enter a valid email'; end if;
      perform pg_advisory_xact_lock(hashtext(v_email));
      if exists (select 1 from public.staff s left join auth.users u on u.id = s.user_id where lower(coalesce(u.email, s.email)) = v_email)
         or exists (select 1 from public.licences where lower(owner_email) = v_email and organisation_id is null and id <> l.id) then
        raise exception 'That email is already in use';
      end if;
      v_detail := l.owner_email || ' → ' || v_email;
      update public.licences set owner_email = v_email where id = l.id returning * into l;
    when 'resend_invite' then
      if l.organisation_id is not null then raise exception 'This business is set up already'; end if;
    when 'payment' then
      if nullif(p ->> 'amount_cents', '') is null then raise exception 'Enter the amount'; end if;
    when 'note' then
      if length(trim(coalesce(p ->> 'note', ''))) = 0 then raise exception 'Write the note'; end if;
    else raise exception 'Unknown action';
  end case;
  insert into public.licence_events (licence_id, action, package, detail, amount_cents, invoice_ref, payment_ref, note, ends_at, actor)
  values (l.id, p_action, l.package, left(v_detail, 300), nullif(p ->> 'amount_cents', '')::bigint, nullif(trim(p ->> 'invoice_ref'), ''),
          nullif(trim(p ->> 'payment_ref'), ''), nullif(trim(p ->> 'note'), ''), l.ends_at, auth.uid());
  return l;
end $$;

revoke all on function public.is_platform_admin(), public.console_overview(), public.console_client(uuid), public.console_grant(jsonb),
  public.console_action(uuid, text, jsonb) from public, anon;
grant execute on function public.is_platform_admin(), public.console_overview(), public.console_client(uuid), public.console_grant(jsonb),
  public.console_action(uuid, text, jsonb) to authenticated;

-- ───────────── Green Street becomes licence #1 ─────────────
-- The founding super user is the KingFisher system admin.
insert into public.platform_admins (user_id)
select user_id from public.staff where is_superuser and user_id is not null on conflict do nothing;

insert into public.licences (organisation_id, owner_email, business_name, package, shops_allowed, notes)
select o.id,
       lower(coalesce((select coalesce(u.email, s.email) from public.staff s left join auth.users u on u.id = s.user_id
                        where s.organisation_id = o.id and s.role = 'owner' order by s.is_superuser desc, s.created_at limit 1), 'owner@example.com')),
       o.name, 'lifetime', greatest((select count(*) from public.shops where organisation_id = o.id and archived_at is null)::int, 10),
       'Founding licence. Set the real package and number of shops in the console.'
  from public.organisations o order by o.created_at;
insert into public.licence_events (licence_id, action, package, note)
select id, 'grant', package, 'Founding licence (existing business when licences started)' from public.licences;

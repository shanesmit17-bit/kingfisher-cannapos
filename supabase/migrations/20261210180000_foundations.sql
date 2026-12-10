-- KingFisher CannaPOS · Stage 1: Foundations
-- Organisations, shops, tills, staff, roles, delegated rights, audit log and row-level security.
-- Rules: every row belongs to an organisation (and usually a shop); nothing is hard-deleted;
-- secrets (PIN and till hashes) live in tables no app user can read; every change is audited.

create extension if not exists pgcrypto with schema extensions;

-- ───────────────────────── Types ─────────────────────────
create type public.app_role as enum ('owner', 'manager', 'budtender', 'support');
create type public.staff_right as enum ('approve_members');

-- ───────────────────────── Tables ─────────────────────────
create table public.organisations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (length(trim(name)) between 2 and 120),
  created_at  timestamptz not null default now()
);

create table public.shops (
  id              uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  name            text not null check (length(trim(name)) between 2 and 120),
  code            text not null check (code ~ '^[A-Z]{2,4}$'),
  address         text,
  vat_number      text check (vat_number is null or vat_number ~ '^4[0-9]{9}$'),
  timezone        text not null default 'Africa/Johannesburg',
  created_at      timestamptz not null default now(),
  archived_at     timestamptz,
  unique (organisation_id, code)
);

create sequence public.staff_code_seq start 1;

create table public.staff (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid unique references auth.users(id) on delete set null,
  organisation_id uuid not null references public.organisations(id),
  shop_id         uuid references public.shops(id),          -- null = all shops (owner)
  staff_code      text not null unique,                       -- e.g. GS-0007
  full_name       text not null check (length(trim(full_name)) between 2 and 120),
  role            public.app_role not null,
  email           text,                                       -- real email for owner/manager only
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  created_by      uuid references public.staff(id),
  check (role = 'owner' or shop_id is not null)
);
create index staff_org_idx on public.staff (organisation_id);
create index staff_shop_idx on public.staff (shop_id);

-- PIN hashes are kept apart from staff so no app user can ever read them.
create table public.staff_pins (
  staff_id         uuid primary key references public.staff(id),
  pin_hash         text not null,
  failed_attempts  int not null default 0,
  locked_until     timestamptz,
  updated_at       timestamptz not null default now()
);

create table public.staff_rights (
  id          uuid primary key default gen_random_uuid(),
  staff_id    uuid not null references public.staff(id),
  "right"     public.staff_right not null,
  granted_by  uuid not null references public.staff(id),
  granted_at  timestamptz not null default now(),
  revoked_by  uuid references public.staff(id),
  revoked_at  timestamptz
);
create unique index staff_rights_one_active on public.staff_rights (staff_id, "right") where revoked_at is null;

create table public.tills (
  id             uuid primary key default gen_random_uuid(),
  shop_id        uuid not null references public.shops(id),
  name           text not null check (length(trim(name)) between 1 and 60),
  registered_by  uuid not null references public.staff(id),
  registered_at  timestamptz not null default now(),
  last_seen_at   timestamptz,
  revoked_at     timestamptz,
  revoked_by     uuid references public.staff(id)
);
create index tills_shop_idx on public.tills (shop_id);

create table public.till_secrets (
  till_id      uuid primary key references public.tills(id),
  secret_hash  text not null
);

create table public.audit_log (
  id               bigint generated always as identity primary key,
  organisation_id  uuid,
  shop_id          uuid,
  actor_staff_id   uuid,
  actor_user_id    uuid,
  action           text not null,          -- INSERT / UPDATE / DELETE / or a named event
  table_name       text,
  record_id        text,
  before           jsonb,
  after            jsonb,
  created_at       timestamptz not null default now()
);
create index audit_org_time_idx on public.audit_log (organisation_id, created_at desc);
create index audit_shop_time_idx on public.audit_log (shop_id, created_at desc);

-- ───────────────────────── Helper functions ─────────────────────────
-- All helpers are SECURITY DEFINER with a fixed search_path so RLS policies can call them safely.

create or replace function public.current_staff()
returns public.staff
language sql stable security definer set search_path = public
as $$
  select s.* from public.staff s
  where s.user_id = auth.uid() and s.active
  limit 1
$$;

-- Managers and owners must have passed two-step verification (aal2). Budtenders sign in by PIN on a registered till.
create or replace function public.session_ok()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.staff s
    where s.user_id = auth.uid() and s.active
      and (s.role = 'budtender' or coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2')
  )
$$;

create or replace function public.my_org_id()
returns uuid language sql stable security definer set search_path = public
as $$ select (public.current_staff()).organisation_id $$;

create or replace function public.my_role()
returns public.app_role language sql stable security definer set search_path = public
as $$ select (public.current_staff()).role $$;

create or replace function public.my_shop_id()
returns uuid language sql stable security definer set search_path = public
as $$ select (public.current_staff()).shop_id $$;

create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = public
as $$ select public.session_ok() and public.my_role() = 'owner' $$;

create or replace function public.is_manager_or_owner()
returns boolean language sql stable security definer set search_path = public
as $$ select public.session_ok() and public.my_role() in ('owner', 'manager') $$;

create or replace function public.can_access_shop(p_shop_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select public.session_ok() and exists (
    select 1 from public.shops sh
    where sh.id = p_shop_id
      and sh.organisation_id = public.my_org_id()
      and (public.my_role() = 'owner' or sh.id = public.my_shop_id())
  )
$$;

-- Does the signed-in staff member hold a right, either through their role or a grant from the owner?
create or replace function public.has_right(p_right public.staff_right)
returns boolean language sql stable security definer set search_path = public
as $$
  select public.session_ok() and (
    public.my_role() in ('owner', 'manager')
    or exists (
      select 1 from public.staff_rights r
      where r.staff_id = (public.current_staff()).id and r."right" = p_right and r.revoked_at is null
    )
  )
$$;

-- ───────────────────────── Audit trail ─────────────────────────
create or replace function public.audit_row()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_actor_staff uuid := nullif(current_setting('app.actor_staff_id', true), '')::uuid;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_org uuid;
  v_shop uuid;
begin
  if v_actor_staff is null then
    v_actor_staff := (public.current_staff()).id;
  end if;
  v_shop := nullif(v_row ->> 'shop_id', '')::uuid;
  v_org := coalesce(
    nullif(v_row ->> 'organisation_id', '')::uuid,
    (select organisation_id from public.shops where id = v_shop),
    (select organisation_id from public.staff where id = nullif(v_row ->> 'staff_id', '')::uuid),
    case when tg_table_name = 'organisations' then (v_row ->> 'id')::uuid end
  );
  insert into public.audit_log (organisation_id, shop_id, actor_staff_id, actor_user_id, action, table_name, record_id, before, after)
  values (v_org, v_shop, v_actor_staff, auth.uid(), tg_op, tg_table_name, v_row ->> 'id', v_old, v_new);
  return coalesce(new, old);
end $$;

create trigger audit_organisations after insert or update or delete on public.organisations for each row execute function public.audit_row();
create trigger audit_shops        after insert or update or delete on public.shops        for each row execute function public.audit_row();
create trigger audit_staff        after insert or update or delete on public.staff        for each row execute function public.audit_row();
create trigger audit_staff_rights after insert or update or delete on public.staff_rights for each row execute function public.audit_row();
create trigger audit_tills        after insert or update or delete on public.tills        for each row execute function public.audit_row();

-- The audit log can never be changed or deleted, by anyone.
create or replace function public.audit_log_is_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'The audit log cannot be changed or deleted';
end $$;
create trigger audit_log_no_update before update or delete on public.audit_log
  for each row execute function public.audit_log_is_append_only();
create trigger audit_log_no_truncate before truncate on public.audit_log
  for each statement execute function public.audit_log_is_append_only();

-- Named events (sign-ins, failed PINs) go through this.
create or replace function public.log_event(p_action text, p_shop_id uuid, p_details jsonb)
returns void language plpgsql security definer set search_path = public
as $$
declare v_staff public.staff := public.current_staff();
begin
  if v_staff.id is null then raise exception 'Not signed in'; end if;
  if p_shop_id is not null and not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  insert into public.audit_log (organisation_id, shop_id, actor_staff_id, actor_user_id, action, after)
  values (v_staff.organisation_id, coalesce(p_shop_id, v_staff.shop_id), v_staff.id, auth.uid(), left(p_action, 60), p_details);
end $$;

-- ───────────────────────── Row-level security ─────────────────────────
alter table public.organisations enable row level security;
alter table public.shops         enable row level security;
alter table public.staff         enable row level security;
alter table public.staff_pins    enable row level security;   -- no policies: service role only
alter table public.staff_rights  enable row level security;
alter table public.tills         enable row level security;
alter table public.till_secrets  enable row level security;   -- no policies: service role only
alter table public.audit_log     enable row level security;

create policy org_read on public.organisations for select to authenticated
  using (id = public.my_org_id() and public.session_ok());
create policy org_owner_update on public.organisations for update to authenticated
  using (id = public.my_org_id() and public.is_owner()) with check (id = public.my_org_id());

create policy shops_read on public.shops for select to authenticated
  using (public.can_access_shop(id));
create policy shops_owner_insert on public.shops for insert to authenticated
  with check (organisation_id = public.my_org_id() and public.is_owner());
create policy shops_owner_update on public.shops for update to authenticated
  using (organisation_id = public.my_org_id() and public.is_owner())
  with check (organisation_id = public.my_org_id());

-- Everyone can read their own staff record (needed to finish two-step sign-in).
create policy staff_read_self on public.staff for select to authenticated
  using (user_id = auth.uid());
create policy staff_read_team on public.staff for select to authenticated
  using (
    organisation_id = public.my_org_id() and public.is_manager_or_owner()
    and (public.my_role() = 'owner' or shop_id = public.my_shop_id())
  );
-- Staff are created and changed only through the staff-admin function (service role), which audits the actor.

create policy rights_read on public.staff_rights for select to authenticated
  using (exists (
    select 1 from public.staff s where s.id = staff_rights.staff_id and (
      s.user_id = auth.uid()
      or (s.organisation_id = public.my_org_id() and public.is_manager_or_owner()
          and (public.my_role() = 'owner' or s.shop_id = public.my_shop_id()))
    )
  ));

create policy tills_read on public.tills for select to authenticated
  using (public.can_access_shop(shop_id));

create policy audit_read on public.audit_log for select to authenticated
  using (
    organisation_id = public.my_org_id() and public.is_manager_or_owner()
    and (public.my_role() = 'owner' or shop_id = public.my_shop_id())
  );

-- Lock the tables down further at the privilege level.
revoke all on public.staff_pins, public.till_secrets from anon, authenticated;
revoke insert, update, delete on public.audit_log from anon, authenticated;
revoke insert, update, delete on public.staff, public.staff_rights, public.tills from anon, authenticated;
revoke all on all tables in schema public from anon;

-- ───────────────────────── App actions (RPC) ─────────────────────────

-- First-time set-up: the very first signed-in user creates the business and becomes owner.
create or replace function public.bootstrap_organisation(p_org_name text, p_shop_name text, p_shop_code text, p_owner_name text)
returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_org uuid; v_shop uuid; v_email text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  perform pg_advisory_xact_lock(4242);
  if exists (select 1 from public.organisations) then
    raise exception 'This system is already set up';
  end if;
  select email into v_email from auth.users where id = auth.uid();
  insert into public.organisations (name) values (trim(p_org_name)) returning id into v_org;
  insert into public.shops (organisation_id, name, code) values (v_org, trim(p_shop_name), upper(trim(p_shop_code))) returning id into v_shop;
  insert into public.staff (user_id, organisation_id, shop_id, staff_code, full_name, role, email)
  values (auth.uid(), v_org, null, 'OWN-' || lpad(nextval('public.staff_code_seq')::text, 4, '0'), trim(p_owner_name), 'owner', v_email);
  return v_org;
end $$;

create or replace function public.is_system_set_up()
returns boolean language sql stable security definer set search_path = public
as $$ select exists (select 1 from public.organisations) $$;

-- Owner gives (or takes back) the member-approval right from a budtender.
create or replace function public.set_staff_right(p_staff_id uuid, p_right public.staff_right, p_enabled boolean)
returns void
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_target public.staff;
begin
  if not public.is_owner() then raise exception 'Only the owner can change staff rights'; end if;
  select * into v_target from public.staff where id = p_staff_id;
  if v_target.id is null or v_target.organisation_id <> v_me.organisation_id then raise exception 'Staff member not found'; end if;
  if v_target.role <> 'budtender' then raise exception 'Managers already have this right'; end if;
  if p_enabled then
    insert into public.staff_rights (staff_id, "right", granted_by) values (p_staff_id, p_right, v_me.id)
    on conflict (staff_id, "right") where revoked_at is null do nothing;
  else
    update public.staff_rights set revoked_at = now(), revoked_by = v_me.id
    where staff_id = p_staff_id and "right" = p_right and revoked_at is null;
  end if;
end $$;

-- A manager or owner registers this device as a till. The secret is returned once and only its hash is stored.
create or replace function public.register_till(p_shop_id uuid, p_name text)
returns table (till_id uuid, till_secret text)
language plpgsql security definer set search_path = public, extensions
as $$
declare v_id uuid; v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then
    raise exception 'Only a manager or owner of this shop can register a till';
  end if;
  insert into public.tills (shop_id, name, registered_by) values (p_shop_id, trim(p_name), (public.current_staff()).id) returning id into v_id;
  insert into public.till_secrets (till_id, secret_hash) values (v_id, encode(extensions.digest(v_secret, 'sha256'), 'hex'));
  return query select v_id, v_secret;
end $$;

create or replace function public.revoke_till(p_till_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare v_shop uuid;
begin
  select shop_id into v_shop from public.tills where id = p_till_id;
  if v_shop is null or not (public.is_manager_or_owner() and public.can_access_shop(v_shop)) then
    raise exception 'Till not found';
  end if;
  update public.tills set revoked_at = now(), revoked_by = (public.current_staff()).id where id = p_till_id and revoked_at is null;
end $$;

-- ───────────────────────── Service-only functions (edge functions) ─────────────────────────

-- Checks a till and a staff PIN. Locks the PIN for 15 minutes after 5 wrong tries. Returns the staff member's login email.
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

  if v_pin.pin_hash = extensions.crypt(p_pin, v_pin.pin_hash) then
    update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = v_staff.id;
    update public.tills set last_seen_at = now() where id = v_till.id;
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, after)
    values (v_staff.organisation_id, v_till.shop_id, v_staff.id, 'PIN_SIGN_IN', jsonb_build_object('till_id', v_till.id));
    return query select true, (select email from auth.users where id = v_staff.user_id)::text, 'ok';
  else
    update public.staff_pins
      set failed_attempts = failed_attempts + 1,
          locked_until = case when failed_attempts + 1 >= 5 then now() + interval '15 minutes' end
      where staff_id = v_staff.id;
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, after)
    values (v_staff.organisation_id, v_till.shop_id, v_staff.id, 'PIN_FAILED', jsonb_build_object('till_id', v_till.id));
    return query select false, null::text, 'Staff ID or PIN is wrong';
  end if;
end $$;

-- Creates a staff record on behalf of an owner/manager (called by the staff-admin edge function after it checks the caller).
create or replace function public.admin_create_staff(
  p_actor_staff_id uuid, p_user_id uuid, p_shop_id uuid, p_full_name text, p_role public.app_role, p_email text, p_pin text)
returns public.staff
language plpgsql security definer set search_path = public, extensions
as $$
declare v_actor public.staff; v_shop public.shops; v_row public.staff;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active;
  select * into v_shop from public.shops where id = p_shop_id;
  if v_actor.id is null or v_shop.id is null or v_shop.organisation_id <> v_actor.organisation_id then
    raise exception 'Not allowed';
  end if;
  if p_role not in ('manager', 'budtender') then raise exception 'Only managers and budtenders can be added'; end if;
  if v_actor.role = 'manager' and (p_role <> 'budtender' or v_actor.shop_id <> p_shop_id) then
    raise exception 'Managers can only add budtenders to their own shop';
  end if;
  if v_actor.role not in ('owner', 'manager') then raise exception 'Not allowed'; end if;
  if p_pin !~ '^[0-9]{6}$' then raise exception 'PIN must be 6 digits'; end if;

  perform set_config('app.actor_staff_id', v_actor.id::text, true);
  insert into public.staff (user_id, organisation_id, shop_id, staff_code, full_name, role, email, created_by)
  values (p_user_id, v_actor.organisation_id, p_shop_id,
          v_shop.code || '-' || lpad(nextval('public.staff_code_seq')::text, 4, '0'),
          trim(p_full_name), p_role, p_email, v_actor.id)
  returning * into v_row;
  insert into public.staff_pins (staff_id, pin_hash) values (v_row.id, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)));
  return v_row;
end $$;

create or replace function public.admin_update_staff(
  p_actor_staff_id uuid, p_staff_id uuid, p_active boolean, p_new_pin text)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare v_actor public.staff; v_target public.staff;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active;
  select * into v_target from public.staff where id = p_staff_id;
  if v_actor.id is null or v_target.id is null or v_target.organisation_id <> v_actor.organisation_id or v_target.role = 'owner' then
    raise exception 'Not allowed';
  end if;
  if v_actor.role = 'manager' and (v_target.role <> 'budtender' or v_target.shop_id <> v_actor.shop_id) then
    raise exception 'Not allowed';
  end if;
  if v_actor.role not in ('owner', 'manager') then raise exception 'Not allowed'; end if;
  perform set_config('app.actor_staff_id', v_actor.id::text, true);
  if p_active is not null then
    update public.staff set active = p_active where id = p_staff_id;
  end if;
  if p_new_pin is not null then
    if p_new_pin !~ '^[0-9]{6}$' then raise exception 'PIN must be 6 digits'; end if;
    insert into public.staff_pins (staff_id, pin_hash) values (p_staff_id, extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)))
    on conflict (staff_id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, record_id)
    values (v_target.organisation_id, v_target.shop_id, v_actor.id, 'PIN_RESET', v_target.id::text);
  end if;
end $$;

-- ───────────────────────── Function permissions ─────────────────────────
revoke execute on all functions in schema public from public, anon;
grant execute on function
  public.current_staff(), public.session_ok(), public.my_org_id(), public.my_role(), public.my_shop_id(),
  public.is_owner(), public.is_manager_or_owner(), public.can_access_shop(uuid), public.has_right(public.staff_right),
  public.log_event(text, uuid, jsonb), public.bootstrap_organisation(text, text, text, text), public.is_system_set_up(),
  public.set_staff_right(uuid, public.staff_right, boolean), public.register_till(uuid, text), public.revoke_till(uuid)
to authenticated;
revoke execute on function public.pin_login_check(text, text, uuid, text), public.admin_create_staff(uuid, uuid, uuid, text, public.app_role, text, text),
  public.admin_update_staff(uuid, uuid, boolean, text), public.audit_row(), public.audit_log_is_append_only()
from authenticated;
grant execute on function public.pin_login_check(text, text, uuid, text), public.admin_create_staff(uuid, uuid, uuid, text, public.app_role, text, text),
  public.admin_update_staff(uuid, uuid, boolean, text)
to service_role;

-- New functions in later migrations must opt in explicitly.
alter default privileges in schema public revoke execute on functions from public, anon;

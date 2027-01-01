-- Super users (Shane, 12 Dec): "grant access to the licensing portal to another email or user", "change the role of any
-- member to owner, manager or super user", "the main admin is always going to be me".
--
-- * Super user = an owner who can also open the KingFisher Console (licensing portal, billing, market, support).
--   staff.is_superuser marks it on the account; platform_admins is the Console access list (unchanged checks).
-- * Main admin = Shane. Exactly one. Only the main admin can make or remove super users, change other accounts'
--   roles and sign-in details (Users & access) and switch testing mode. Nobody can demote, switch off or remove
--   the main admin, and the main admin keeps super user and owner.
-- * Every change is written to the audit log.

alter table public.staff add column is_main_admin boolean not null default false;
create unique index staff_one_main_admin on public.staff ((true)) where is_main_admin;

-- Shane: the founding super user who already holds Console access.
update public.staff set is_main_admin = true
 where id = (select s.id from public.staff s join public.platform_admins a on a.user_id = s.user_id
              where s.is_superuser and s.active order by s.created_at limit 1);

alter table public.platform_admins add column added_by uuid references auth.users(id);

-- ───────────── guards (hold for every way of writing) ─────────────
create or replace function private.staff_super_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and old.is_main_admin then
    if not new.is_main_admin or not new.active or new.role <> 'owner' or not new.is_superuser then
      raise exception 'The main admin account can''t be demoted, switched off or removed';
    end if;
  end if;
  -- A super user is always an active owner: demoting or switching someone off takes the Console away too.
  if new.is_superuser and not new.is_main_admin and (new.role <> 'owner' or not new.active) then
    new.is_superuser := false;
  end if;
  return new;
end $$;
create trigger staff_super_rules before insert or update on public.staff
  for each row execute function private.staff_super_rules();

create or replace function private.staff_super_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.is_superuser and not new.is_superuser and new.user_id is not null then
    delete from public.platform_admins where user_id = new.user_id;
  end if;
  return null;
end $$;
create trigger staff_super_sync after update of is_superuser, role, active on public.staff
  for each row execute function private.staff_super_sync();

create or replace function private.platform_admin_keep_main() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.staff where user_id = old.user_id and is_main_admin) then
    raise exception 'The main admin keeps access to the licensing portal';
  end if;
  return old;
end $$;
create trigger platform_admin_keep_main before delete on public.platform_admins
  for each row execute function private.platform_admin_keep_main();
revoke all on function private.staff_super_rules(), private.staff_super_sync(), private.platform_admin_keep_main() from public, anon, authenticated;

-- ───────────── who is the main admin ─────────────
create or replace function public.is_main_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff s where s.user_id = auth.uid() and s.active and s.is_main_admin) and public.session_ok()
$$;
revoke all on function public.is_main_admin() from public, anon;
grant execute on function public.is_main_admin() to authenticated, service_role;

-- ───────────── make or remove a super user (main admin only) ─────────────
create or replace function public.set_super_user(p_staff_id uuid, p_on boolean) returns public.staff
language plpgsql security definer set search_path = public as $$
declare v_me public.staff := public.current_staff(); v_t public.staff; v_row public.staff;
begin
  if v_me.id is null or not public.is_main_admin() then raise exception 'Only the main admin can change super users'; end if;
  select * into v_t from public.staff where id = p_staff_id for update;
  if v_t.id is null or v_t.organisation_id <> v_me.organisation_id then raise exception 'Account not found'; end if;
  if v_t.is_main_admin then raise exception 'The main admin is always a super user'; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  if coalesce(p_on, false) then
    if not v_t.active then raise exception 'Switch the account on first'; end if;
    if v_t.user_id is null or v_t.role = 'budtender' or v_t.email is null then
      raise exception 'Give them a sign-in email first (make them a manager or owner)';
    end if;
    update public.staff set role = 'owner', shop_id = null, is_superuser = true where id = v_t.id returning * into v_row;
    insert into public.platform_admins (user_id, added_by) values (v_t.user_id, auth.uid())
    on conflict (user_id) do update set added_by = excluded.added_by;
    insert into public.audit_log (organisation_id, actor_staff_id, action, record_id)
    values (v_t.organisation_id, v_me.id, 'SUPER_USER_GRANTED', v_t.id::text);
  else
    update public.staff set is_superuser = false where id = v_t.id returning * into v_row;
    if v_t.user_id is not null then delete from public.platform_admins where user_id = v_t.user_id; end if;
    insert into public.audit_log (organisation_id, actor_staff_id, action, record_id)
    values (v_t.organisation_id, v_me.id, 'SUPER_USER_REMOVED', v_t.id::text);
  end if;
  return v_row;
end $$;
revoke all on function public.set_super_user(uuid, boolean) from public, anon;
grant execute on function public.set_super_user(uuid, boolean) to authenticated;

-- Service only (staff-admin "invite_super"): a new person, invited by email, straight in as a super user.
create or replace function public.admin_create_super_user(p_actor_staff_id uuid, p_user_id uuid, p_full_name text, p_email text)
returns public.staff
language plpgsql security definer set search_path = public as $$
declare v_actor public.staff; v_prefix text; v_row public.staff;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active and is_main_admin;
  if v_actor.id is null then raise exception 'Only the main admin can add super users'; end if;
  if length(trim(coalesce(p_full_name, ''))) < 2 or coalesce(p_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Check the name and email'; end if;
  v_prefix := coalesce((select code from public.shops where organisation_id = v_actor.organisation_id order by created_at limit 1), 'KF');
  perform set_config('app.actor_staff_id', v_actor.id::text, true);
  insert into public.staff (user_id, organisation_id, shop_id, staff_code, full_name, role, email, created_by, is_superuser)
  values (p_user_id, v_actor.organisation_id, null,
          v_prefix || '-' || (select case when length(n) < 4 then lpad(n, 4, '0') else n end from (select nextval('public.staff_code_seq')::text as n) x),
          trim(p_full_name), 'owner', lower(trim(p_email)), v_actor.id, true)
  returning * into v_row;
  insert into public.platform_admins (user_id, added_by) values (p_user_id, v_actor.user_id) on conflict (user_id) do nothing;
  insert into public.audit_log (organisation_id, actor_staff_id, action, record_id)
  values (v_actor.organisation_id, v_actor.id, 'SUPER_USER_INVITED', v_row.id::text);
  return v_row;
end $$;
revoke all on function public.admin_create_super_user(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_create_super_user(uuid, uuid, text, text) to service_role;

-- ───────────── powers that stay with the main admin ─────────────
create or replace function public.set_mfa_required(p_on boolean)
returns void language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not v_me.is_main_admin or not public.session_ok() then raise exception 'Only the main admin can change testing mode'; end if;
  update public.organisations set mfa_required = coalesce(p_on, true) where id = v_me.organisation_id;
  insert into public.audit_log (organisation_id, actor_staff_id, action, record_id)
  values (v_me.organisation_id, v_me.id, case when p_on then 'MFA_REQUIRED_ON' else 'MFA_REQUIRED_OFF' end, v_me.organisation_id::text);
end $$;

-- Users & access edits: main admin only (was: any super user).
create or replace function public.admin_super_update_staff(
  p_actor_staff_id uuid, p_staff_id uuid, p_full_name text, p_role public.app_role, p_shop_id uuid, p_email text, p_active boolean)
returns public.staff
language plpgsql security definer set search_path = public
as $$
declare v_actor public.staff; v_t public.staff; v_role public.app_role; v_shop uuid; v_row public.staff;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active and is_main_admin;
  select * into v_t from public.staff where id = p_staff_id for update;
  if v_actor.id is null or v_t.id is null or v_t.organisation_id <> v_actor.organisation_id then raise exception 'Not allowed'; end if;
  v_role := coalesce(p_role, v_t.role);
  if v_role = 'support' then raise exception 'Not allowed'; end if;
  if v_t.id = v_actor.id and (v_role <> 'owner' or p_active is false) then raise exception 'You can''t demote or switch off your own account'; end if;
  v_shop := case when v_role = 'owner' then null else coalesce(p_shop_id, v_t.shop_id) end;
  if v_role <> 'owner' and (v_shop is null or not exists (select 1 from public.shops where id = v_shop and organisation_id = v_actor.organisation_id and archived_at is null)) then
    raise exception 'Choose a shop';
  end if;
  if v_t.role = 'owner' and (v_role <> 'owner' or p_active is false) and not exists (
       select 1 from public.staff where organisation_id = v_t.organisation_id and role = 'owner' and active and id <> v_t.id) then
    raise exception 'The business needs at least one active owner';
  end if;
  if v_role in ('owner', 'manager') and coalesce(nullif(trim(p_email), ''), v_t.email) is null then
    raise exception 'Owners and managers need a real email address';
  end if;
  perform set_config('app.actor_staff_id', v_actor.id::text, true);
  update public.staff set
    full_name = coalesce(nullif(trim(p_full_name), ''), full_name),
    role = v_role, shop_id = v_shop,
    email = case when v_role = 'budtender' then null else coalesce(nullif(lower(trim(p_email)), ''), email) end,
    active = coalesce(p_active, active)
  where id = v_t.id returning * into v_row;
  if v_role <> v_t.role then
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, record_id)
    values (v_t.organisation_id, v_shop, v_actor.id, 'ROLE_CHANGED_' || upper(v_t.role::text) || '_TO_' || upper(v_role::text), v_t.id::text);
  end if;
  if v_t.is_superuser and not v_row.is_superuser then
    insert into public.audit_log (organisation_id, actor_staff_id, action, record_id)
    values (v_t.organisation_id, v_actor.id, 'SUPER_USER_REMOVED', v_t.id::text);
  end if;
  return v_row;
end $$;

-- PIN resets and switching owners on/off: main admin only (was: any super user).
create or replace function public.admin_update_staff(
  p_actor_staff_id uuid, p_staff_id uuid, p_active boolean, p_new_pin text)
returns void
language plpgsql security definer set search_path = public, extensions
as $$
declare v_actor public.staff; v_target public.staff;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active;
  select * into v_target from public.staff where id = p_staff_id;
  if v_actor.id is null or v_target.id is null or v_target.organisation_id <> v_actor.organisation_id then raise exception 'Not allowed'; end if;
  if v_target.role = 'owner' and not (v_actor.is_main_admin and p_active is null) then raise exception 'Not allowed'; end if;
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

-- Super user + testing mode (Shane, 11 Dec).
-- 1) Super user: the founding owner (Shane) can edit every account in the business: names, roles (owner/manager/
--    budtender), shops, login emails, passwords, PINs and authenticators. Changes go through the staff-admin function.
-- 2) Testing mode: the authenticator code can be switched off per business while testing. Default stays ON for new
--    businesses; Green Street is switched OFF now. Turn it back on before go-live (Users page).

alter table public.staff add column is_superuser boolean not null default false;
update public.staff set is_superuser = true where role = 'owner' and created_by is null;

alter table public.organisations add column mfa_required boolean not null default true;
update public.organisations set mfa_required = false;

create or replace function public.session_ok()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.staff s join public.organisations o on o.id = s.organisation_id
    where s.user_id = auth.uid() and s.active
      and (
        (s.role = 'budtender' and exists (
           select 1 from public.staff_till_binding b join public.tills t on t.id = b.till_id
            where b.staff_id = s.id and t.revoked_at is null and t.shop_id = s.shop_id))
        or (s.role <> 'budtender' and (coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2' or not o.mfa_required))
      )
  )
$$;

-- The app asks this before showing the authenticator screen.
create or replace function public.mfa_required()
returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((select o.mfa_required from public.staff s join public.organisations o on o.id = s.organisation_id
                    where s.user_id = auth.uid() and s.active), true)
$$;

create or replace function public.set_mfa_required(p_on boolean)
returns void language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not v_me.is_superuser or not public.session_ok() then raise exception 'Only the super user can change testing mode'; end if;
  update public.organisations set mfa_required = coalesce(p_on, true) where id = v_me.organisation_id;
  insert into public.audit_log (organisation_id, actor_staff_id, action, record_id)
  values (v_me.organisation_id, v_me.id, case when p_on then 'MFA_REQUIRED_ON' else 'MFA_REQUIRED_OFF' end, v_me.organisation_id::text);
end $$;

-- Service-only: the super user's account changes (called by staff-admin after it has checked the caller).
create or replace function public.admin_super_update_staff(
  p_actor_staff_id uuid, p_staff_id uuid, p_full_name text, p_role public.app_role, p_shop_id uuid, p_email text, p_active boolean)
returns public.staff
language plpgsql security definer set search_path = public
as $$
declare v_actor public.staff; v_t public.staff; v_role public.app_role; v_shop uuid; v_row public.staff;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active and is_superuser;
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
  return v_row;
end $$;

-- Super user may reset anyone's PIN (including owners); others keep the old rules.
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
  if v_target.role = 'owner' and not (v_actor.is_superuser and p_active is null) then raise exception 'Not allowed'; end if;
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

revoke all on function public.admin_super_update_staff(uuid, uuid, text, public.app_role, uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.admin_super_update_staff(uuid, uuid, text, public.app_role, uuid, text, boolean) to service_role;
revoke all on function public.mfa_required(), public.set_mfa_required(boolean) from public, anon;
grant execute on function public.mfa_required(), public.set_mfa_required(boolean) to authenticated;

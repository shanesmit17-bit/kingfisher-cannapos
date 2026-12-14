-- Purge a login (Shane, 14 Dec): the main admin removes an email from CannaPOS completely, so it can start again as a
-- first-time user. Unlike "Reset a test account" it is not limited to trial businesses:
--   * every staff record that uses the email, in any business (a record with sales or other history is kept as
--     "Removed account" with no login, email or rights; otherwise it is deleted);
--   * a business where this email is the only active owner is wiped completely (any licence, never the main admin's);
--   * KingFisher Market supplier logins (and the supplier itself when nobody else uses it and it has no orders);
--   * waiting licences, unfinished sign-ups and invite limits for the email.
-- The staff-admin function then deletes the sign-in itself. Typed email confirm, main admin only, audit logged.

create or replace function private.purge_plan(p_actor public.staff, p_email text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_user uuid; s record; v_people jsonb := '[]'; v_wipes jsonb := '[]'; v_sup jsonb := '[]'; v_lic int;
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then return jsonb_build_object('error', 'Type the email address of the login'); end if;
  select id into v_user from auth.users where lower(email) = v_email;
  if exists (select 1 from public.staff where is_main_admin and (user_id = v_user or lower(email) = v_email)) then
    return jsonb_build_object('error', 'The main admin can''t be purged');
  end if;
  for s in
    select st.*, o.name as business from public.staff st join public.organisations o on o.id = st.organisation_id
     where (v_user is not null and st.user_id = v_user) or lower(st.email) = v_email
  loop
    if s.organisation_id <> p_actor.organisation_id and s.role = 'owner'
       and not exists (select 1 from public.staff o2 where o2.organisation_id = s.organisation_id and o2.id <> s.id
                         and o2.role = 'owner' and o2.active and o2.user_id is distinct from v_user) then
      if not v_wipes @> jsonb_build_array(jsonb_build_object('organisation_id', s.organisation_id)) then
        v_wipes := v_wipes || jsonb_build_array(jsonb_build_object('organisation_id', s.organisation_id, 'business', s.business,
          'shops', (select count(*) from public.shops where organisation_id = s.organisation_id),
          'members', (select count(*) from public.members where organisation_id = s.organisation_id),
          'products', (select count(*) from public.products where organisation_id = s.organisation_id),
          'sales', (select count(*) from public.sales where organisation_id = s.organisation_id),
          'logins', (select count(*) from public.staff where organisation_id = s.organisation_id and user_id is not null)));
      end if;
    else
      v_people := v_people || jsonb_build_array(jsonb_build_object('staff_id', s.id, 'name', s.full_name, 'business', s.business));
    end if;
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('supplier_id', m.id, 'name', m.trading_name)), '[]') into v_sup
    from public.market_suppliers m
   where m.id in (select supplier_id from public.market_supplier_users where user_id = v_user) or lower(m.email) = v_email;
  select count(*) into v_lic from public.licences where organisation_id is null and lower(owner_email) = v_email;
  if v_user is null and jsonb_array_length(v_people) = 0 and jsonb_array_length(v_wipes) = 0
     and jsonb_array_length(v_sup) = 0 and v_lic = 0
     and not exists (select 1 from private.signup_attempts where lower(email) = v_email) then
    return jsonb_build_object('error', 'Nothing in CannaPOS uses that email. It can sign up already.');
  end if;
  return jsonb_build_object('email', v_email, 'confirm', v_email, 'has_login', v_user is not null,
    'people', v_people, 'businesses', v_wipes, 'suppliers', v_sup, 'waiting_licences', v_lic);
end $$;
revoke all on function private.purge_plan(public.staff, text) from public, anon, authenticated;

create or replace function public.admin_purge_preview(p_actor_staff_id uuid, p_email text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.staff;
begin
  select * into a from public.staff where id = p_actor_staff_id and active and is_main_admin;
  if a.id is null then raise exception 'Only the main admin can purge logins'; end if;
  return private.purge_plan(a, p_email);
end $$;
revoke all on function public.admin_purge_preview(uuid, text) from public, anon, authenticated;
grant execute on function public.admin_purge_preview(uuid, text) to service_role;

-- Returns the sign-ins the staff-admin function must delete, and the wiped businesses (for their files).
drop function if exists public.admin_purge_login(uuid, text, text);
-- p_expect_orgs: the businesses the main admin saw in the preview. If the scope changed since, nothing happens.
create or replace function public.admin_purge_login(p_actor_staff_id uuid, p_email text, p_confirm text, p_expect_orgs uuid[] default '{}')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a public.staff; plan jsonb; v_email text; x jsonb; t public.staff; v_users uuid[]; v_orgs uuid[] := '{}'; v_kept int := 0;
begin
  select * into a from public.staff where id = p_actor_staff_id and active and is_main_admin;
  if a.id is null then raise exception 'Only the main admin can purge logins'; end if;
  -- Same lock as business setup / licence grants, taken BEFORE the plan, so the plan can't go stale underneath us.
  perform pg_advisory_xact_lock(hashtext(lower(trim(coalesce(p_email, '')))));
  plan := private.purge_plan(a, p_email);
  if plan ? 'error' then raise exception '%', plan ->> 'error'; end if;
  v_email := plan ->> 'email';
  if lower(trim(coalesce(p_confirm, ''))) <> v_email then raise exception 'Type % exactly to confirm', v_email; end if;
  if (select coalesce(array_agg((b ->> 'organisation_id')::uuid order by b ->> 'organisation_id'), '{}') from jsonb_array_elements(plan -> 'businesses') b)
     is distinct from (select coalesce(array_agg(o order by o::text), '{}') from unnest(coalesce(p_expect_orgs, '{}')) o) then
    raise exception 'This account changed since you looked. Close and look it up again. Nothing was changed.';
  end if;
  select coalesce(array_agg(id), '{}') into v_users from auth.users where lower(email) = v_email;

  -- Whole businesses this email owns alone (their other logins go too).
  for x in select * from jsonb_array_elements(plan -> 'businesses') loop
    v_orgs := v_orgs || (x ->> 'organisation_id')::uuid;
    v_users := v_users || (select coalesce(array_agg(user_id), '{}') from public.staff
                            where organisation_id = (x ->> 'organisation_id')::uuid and user_id is not null);
    perform private.wipe_business((x ->> 'organisation_id')::uuid);
  end loop;

  -- The person in other businesses.
  for x in select * from jsonb_array_elements(plan -> 'people') loop
    select * into t from public.staff where id = (x ->> 'staff_id')::uuid for update;
    continue when t.id is null;
    delete from public.platform_admins where user_id = t.user_id;
    delete from public.staff_pins where staff_id = t.id;
    delete from public.staff_till_binding where staff_id = t.id;
    delete from public.staff_presence where staff_id = t.id;
    begin
      delete from public.staff_rights where staff_id = t.id;
      delete from public.staff where id = t.id;
    exception when foreign_key_violation then
      v_kept := v_kept + 1;
      update public.staff_rights set revoked_at = now(), revoked_by = a.id where staff_id = t.id and revoked_at is null;
      update public.staff set user_id = null, email = null, phone = null, full_name = 'Removed account',
                              is_superuser = false, active = false where id = t.id;
    end;
  end loop;

  -- KingFisher Market: unlink the login; remove the supplier too when nobody else uses it and it has no history.
  delete from public.market_supplier_users where user_id = any(v_users);
  for x in select * from jsonb_array_elements(plan -> 'suppliers') loop
    continue when exists (select 1 from public.market_supplier_users where supplier_id = (x ->> 'supplier_id')::uuid);
    begin
      delete from public.market_documents where supplier_id = (x ->> 'supplier_id')::uuid;
      delete from public.market_listings where supplier_id = (x ->> 'supplier_id')::uuid;
      delete from public.market_suppliers where id = (x ->> 'supplier_id')::uuid;
    exception when foreign_key_violation then
      -- Has orders: keep the record for the shops' history, free the email (it is required and unique).
      update public.market_suppliers set email = 'removed-' || id || '@removed.invalid', status = 'declined', review_note = 'Login purged'
       where id = (x ->> 'supplier_id')::uuid;
    end;
  end loop;

  -- Waiting licences, unfinished sign-ups, invite limits.
  perform set_config('kingfisher.wipe', 'on', true);
  delete from public.licence_events where licence_id in (select id from public.licences where organisation_id is null and lower(owner_email) = v_email);
  delete from public.subscriptions where licence_id in (select id from public.licences where organisation_id is null and lower(owner_email) = v_email);
  delete from public.billing_invoices where licence_id in (select id from public.licences where organisation_id is null and lower(owner_email) = v_email);
  delete from public.licences where organisation_id is null and lower(owner_email) = v_email;
  perform set_config('kingfisher.wipe', '', true);
  delete from private.signup_attempts where lower(email) = v_email;
  delete from public.platform_admins where user_id = any(v_users)
    and not exists (select 1 from public.staff s where s.user_id = platform_admins.user_id and s.is_main_admin);

  insert into public.audit_log (organisation_id, actor_staff_id, action, record_id, after)
  values (a.organisation_id, a.id, 'LOGIN_PURGED', v_email,
          jsonb_build_object('people', plan -> 'people', 'businesses', plan -> 'businesses', 'suppliers', plan -> 'suppliers',
                             'waiting_licences', plan -> 'waiting_licences', 'records_kept', v_kept));
  return jsonb_build_object('user_ids', to_jsonb(v_users), 'organisation_ids', to_jsonb(v_orgs), 'records_kept', v_kept);
end $$;
revoke all on function public.admin_purge_login(uuid, text, text, uuid[]) from public, anon, authenticated;
grant execute on function public.admin_purge_login(uuid, text, text, uuid[]) to service_role;

-- Fixes from the CodeRabbit review of Stages 1 and 2 (11 Dec 2026).

-- ── Budtender sessions are bound to the till they signed in on. Removing a till ends those sessions. ──
create table public.staff_till_binding (
  staff_id  uuid primary key references public.staff(id),
  till_id   uuid not null references public.tills(id),
  bound_at  timestamptz not null default now()
);
alter table public.staff_till_binding enable row level security;   -- no policies: functions only
revoke all on public.staff_till_binding from anon, authenticated;
grant all on public.staff_till_binding to service_role;

create or replace function public.session_ok()
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.staff s
    where s.user_id = auth.uid() and s.active
      and (
        (s.role = 'budtender' and exists (
           select 1 from public.staff_till_binding b join public.tills t on t.id = b.till_id
            where b.staff_id = s.id and t.revoked_at is null and t.shop_id = s.shop_id))
        or (s.role <> 'budtender' and coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2')
      )
  )
$$;

-- Switched-off staff can't read even their own record.
drop policy staff_read_self on public.staff;
create policy staff_read_self on public.staff for select to authenticated using (user_id = auth.uid() and active);

-- ── PIN check: binds the session to the till; a finished lock resets the try counter. ──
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

-- ── Staff codes keep growing past 9999 instead of being cut short. ──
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
          v_shop.code || '-' || (select case when length(n) < 4 then lpad(n, 4, '0') else n end from (select nextval('public.staff_code_seq')::text as n) x),
          trim(p_full_name), p_role, p_email, v_actor.id)
  returning * into v_row;
  insert into public.staff_pins (staff_id, pin_hash) values (v_row.id, extensions.crypt(p_pin, extensions.gen_salt('bf', 10)));
  return v_row;
end $$;

-- ── Audit: rights changes show up for the shop's manager too. ──
create or replace function public.audit_row()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  v_actor_staff uuid := nullif(current_setting('app.actor_staff_id', true), '')::uuid;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'id_number_enc' - 'id_number_hash' - 'qr_token' end;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'id_number_enc' - 'id_number_hash' - 'qr_token' end;
  v_row jsonb := coalesce(v_new, v_old);
  v_org uuid;
  v_shop uuid;
begin
  if v_actor_staff is null then
    v_actor_staff := (public.current_staff()).id;
  end if;
  v_shop := coalesce(nullif(v_row ->> 'shop_id', '')::uuid, nullif(v_row ->> 'home_shop_id', '')::uuid,
                     case when tg_table_name = 'staff_rights' then (select shop_id from public.staff where id = nullif(v_row ->> 'staff_id', '')::uuid) end);
  v_org := coalesce(
    nullif(v_row ->> 'organisation_id', '')::uuid,
    (select organisation_id from public.shops where id = v_shop),
    (select organisation_id from public.staff where id = nullif(v_row ->> 'staff_id', '')::uuid),
    case when tg_table_name = 'organisations' then (v_row ->> 'id')::uuid end
  );
  insert into public.audit_log (organisation_id, shop_id, actor_staff_id, actor_user_id, action, table_name, record_id, before, after)
  values (v_org, v_shop, v_actor_staff, auth.uid(), tg_op, tg_table_name, coalesce(v_row ->> 'id', v_row ->> 'member_id'), v_old, v_new);
  return coalesce(new, old);
end $$;

-- ── Named audit events are written only by the actions themselves, never directly by the app. ──
revoke execute on function public.log_event(text, uuid, jsonb) from authenticated;

-- ── The full ID number is never shown to app users (approvers see the ID photo). ──
drop function public.reveal_member_id_number(uuid);

-- ── Approval needs the signature on the LATEST consent (a retried sign-up must be signed again). ──
create or replace function public.approve_member(p_member_id uuid)
returns public.members
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_m public.members; v_i public.member_identity; v_sig boolean;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id() for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if not (public.has_right('approve_members') and public.can_access_shop(v_m.home_shop_id)) then
    raise exception 'You do not have the right to approve members';
  end if;
  if v_m.status <> 'pending' then raise exception 'Only pending members can be approved'; end if;
  if v_me.role = 'budtender' and v_m.created_by = v_me.id then
    raise exception 'Ask another approver: you signed this member up yourself';
  end if;
  select * into v_i from public.member_identity where member_id = v_m.id;
  select signature_path is not null into v_sig from public.member_consents where member_id = v_m.id order by agreed_at desc limit 1;
  if v_i.id_photo_path is null or v_i.selfie_path is null or not coalesce(v_sig, false) then
    raise exception 'The ID photo, selfie and signature are all needed before approval';
  end if;

  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.member_identity set verified_by = v_me.id, verified_at = now() where member_id = v_m.id;
  update public.members set status = 'active', approved_by = v_me.id, approved_at = now(), status_changed_at = now(), declined_reason = null
   where id = v_m.id returning * into v_m;
  return v_m;
end $$;

-- ── Sign-up: one per identity at a time; a resume can never touch an approved member. ──
create or replace function public.register_member(
  p_shop_id uuid, p_first_name text, p_last_name text, p_phone text, p_email text,
  p_id_type text, p_id_number text, p_date_of_birth date, p_id_country text,
  p_consent_version text, p_marketing_opt_in boolean
) returns public.members
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := public.current_staff();
  v_shop public.shops;
  v_num text := upper(regexp_replace(coalesce(p_id_number, ''), '\s', '', 'g'));
  v_dob date;
  v_hash text;
  v_existing public.members;
  v_member public.members;
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  select * into v_shop from public.shops where id = p_shop_id and archived_at is null;
  if v_shop.id is null then raise exception 'Shop not found'; end if;

  if p_id_type = 'sa_id' then
    v_dob := public.sa_id_birth_date(v_num);
    if v_dob is null then raise exception 'That SA ID number is not valid. Check the 13 digits.'; end if;
  elsif p_id_type = 'passport' then
    if v_num !~ '^[A-Z0-9]{6,12}$' then raise exception 'Enter the passport number as printed (6 to 12 letters or digits)'; end if;
    if p_date_of_birth is null then raise exception 'Enter the date of birth from the passport'; end if;
    if coalesce(trim(p_id_country), '') = '' then raise exception 'Enter the passport country'; end if;
    v_dob := p_date_of_birth;
  else
    raise exception 'Choose SA ID or passport';
  end if;
  if v_dob > (current_date - interval '18 years')::date then
    raise exception 'Members must be 18 or older';
  end if;
  if coalesce(trim(p_consent_version), '') = '' then raise exception 'The member must accept the privacy notice'; end if;

  v_hash := private.id_hash(v_me.organisation_id, p_id_type, v_num);
  -- One sign-up per identity at a time, so two tablets can't race each other.
  perform pg_advisory_xact_lock(hashtextextended(v_hash, 0));
  select m.* into v_existing from public.member_identity i join public.members m on m.id = i.member_id
   where i.organisation_id = v_me.organisation_id and i.id_number_hash = v_hash
   for update of m;
  if v_existing.id is not null then
    -- An unfinished sign-up (still pending) is picked up again instead of blocking the retry.
    if v_existing.status = 'pending' and public.can_access_shop(v_existing.home_shop_id) then
      perform set_config('app.actor_staff_id', v_me.id::text, true);
      update public.members set first_name = trim(p_first_name), last_name = trim(p_last_name),
             phone = public.norm_phone(p_phone), email = nullif(lower(trim(coalesce(p_email, ''))), '')
       where id = v_existing.id and status = 'pending' returning * into v_member;
      if v_member.id is null then raise exception 'This member was just approved or declined. Search for them instead.'; end if;
      insert into public.member_consents (member_id, organisation_id, version, popia_consent, marketing_opt_in, recorded_by)
      values (v_member.id, v_me.organisation_id, trim(p_consent_version), true, coalesce(p_marketing_opt_in, false), v_me.id);
      perform public.log_event('member.signup_resumed', v_member.home_shop_id, jsonb_build_object('member_id', v_member.id, 'member_no', v_member.member_no));
      return v_member;
    end if;
    raise exception 'This person is already a member (%, %). Search for them on the Members page instead.',
      v_existing.member_no, case v_existing.status when 'active' then 'active' when 'declined' then 'declined, ask a manager' else v_existing.status::text end;
  end if;

  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.members (organisation_id, home_shop_id, member_no, first_name, last_name, phone, email, date_of_birth, created_by)
  values (v_me.organisation_id, v_shop.id, v_shop.code || '-M' || lpad(nextval('public.member_no_seq')::text, 5, '0'),
          trim(p_first_name), trim(p_last_name), public.norm_phone(p_phone), nullif(lower(trim(coalesce(p_email, ''))), ''),
          v_dob, v_me.id)
  returning * into v_member;

  insert into public.member_identity (member_id, organisation_id, id_type, id_number_enc, id_number_hash, id_last4, id_country)
  values (v_member.id, v_me.organisation_id, p_id_type,
          extensions.pgp_sym_encrypt(v_num, private.vault_secret('member_id_key')),
          v_hash, right(v_num, 4), nullif(trim(coalesce(p_id_country, '')), ''));

  insert into public.member_consents (member_id, organisation_id, version, popia_consent, marketing_opt_in, recorded_by)
  values (v_member.id, v_me.organisation_id, trim(p_consent_version), true, coalesce(p_marketing_opt_in, false), v_me.id);

  return v_member;
end $$;

-- ── Member search finds every passport format that sign-up accepts. ──
create or replace function public.find_members(p_query text)
returns setof public.members
language plpgsql stable security definer set search_path = public
as $$
declare
  v_org uuid := public.my_org_id();
  v_q text := trim(coalesce(p_query, ''));
  v_digits text := regexp_replace(v_q, '[^0-9]', '', 'g');
begin
  if v_org is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if length(v_q) < 2 then return; end if;

  if v_q ~* '^KFM:[0-9a-f]{32}$' then
    return query select * from public.members where organisation_id = v_org and qr_token = lower(substr(v_q, 5));
    return;
  end if;

  -- Exact ID number (SA ID or passport) through the keyed hash, never by decrypting.
  if v_q ~ '^[0-9]{13}$' or (upper(regexp_replace(v_q, '\s', '', 'g')) ~ '^[A-Z0-9]{6,12}$' and v_q ~ '[0-9]') then
    return query
      select m.* from public.member_identity i join public.members m on m.id = i.member_id
       where i.organisation_id = v_org
         and i.id_number_hash in (private.id_hash(v_org, 'sa_id', v_q), private.id_hash(v_org, 'passport', upper(regexp_replace(v_q, '\s', '', 'g'))));
    if found then return; end if;
  end if;

  return query
    select * from public.members m
     where m.organisation_id = v_org
       and (
         m.member_no ilike v_q || '%'
         or (length(v_digits) >= 6 and m.phone like '%' || right(public.norm_phone(v_digits), 9) || '%')
         or (m.first_name || ' ' || m.last_name) ilike '%' || v_q || '%'
         or (m.last_name || ' ' || m.first_name) ilike '%' || v_q || '%'
       )
     order by (m.status = 'active') desc, m.last_name, m.first_name
     limit 25;
end $$;

-- ── Column-level grants really are column-level: drop the table-wide ones first. ──
revoke insert, update on public.organisations, public.shops from authenticated;
grant update (name) on public.organisations to authenticated;
grant insert (organisation_id, name, code, address, vat_number, timezone) on public.shops to authenticated;
grant update (name, address, vat_number, timezone, archived_at) on public.shops to authenticated;

-- ── New functions are not executable by everyone by default (for the migration role, every schema). ──
alter default privileges revoke execute on functions from public;

revoke execute on function public.session_ok(), public.pin_login_check(text, text, uuid, text),
  public.admin_create_staff(uuid, uuid, uuid, text, public.app_role, text, text), public.audit_row(),
  public.approve_member(uuid), public.register_member(uuid, text, text, text, text, text, text, date, text, text, boolean), public.find_members(text)
from public, anon;
grant execute on function public.session_ok(), public.approve_member(uuid),
  public.register_member(uuid, text, text, text, text, text, text, date, text, text, boolean), public.find_members(text) to authenticated;
revoke execute on function public.pin_login_check(text, text, uuid, text), public.admin_create_staff(uuid, uuid, uuid, text, public.app_role, text, text), public.audit_row() from authenticated;
grant execute on function public.pin_login_check(text, text, uuid, text), public.admin_create_staff(uuid, uuid, uuid, text, public.app_role, text, text) to service_role;

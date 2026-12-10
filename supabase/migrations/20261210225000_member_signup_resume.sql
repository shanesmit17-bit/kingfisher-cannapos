-- Stage 2 fix (from Shane's first test): retrying a sign-up with the same ID used to fail with
-- "already registered" because the first, unfinished attempt was still pending. Now it resumes that record.

-- Sign up a new member at a shop. Returns the new member row (status pending).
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
  select m.* into v_existing from public.member_identity i join public.members m on m.id = i.member_id
   where i.organisation_id = v_me.organisation_id and i.id_number_hash = v_hash;
  if v_existing.id is not null then
    -- An unfinished sign-up (still pending) is picked up again instead of blocking the retry.
    if v_existing.status = 'pending' and public.can_access_shop(v_existing.home_shop_id) then
      perform set_config('app.actor_staff_id', v_me.id::text, true);
      update public.members set first_name = trim(p_first_name), last_name = trim(p_last_name),
             phone = public.norm_phone(p_phone), email = nullif(lower(trim(coalesce(p_email, ''))), '')
       where id = v_existing.id returning * into v_member;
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


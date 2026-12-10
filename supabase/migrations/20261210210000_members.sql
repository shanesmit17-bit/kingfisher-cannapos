-- KingFisher CannaPOS · Stage 2: Members and ID verification
-- Members belong to the business (usable at every shop), with a home shop where they signed up.
-- ID numbers are encrypted (key in Supabase Vault) and only searchable through a keyed hash.
-- ID photo, selfie and signature live in a private storage bucket that only edge functions touch.
-- New members start "pending"; someone with the approve_members right activates them.

-- ───────────────────────── Private key handling ─────────────────────────
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- Two secrets in Vault: one encrypts ID numbers, one makes the search hash. Created once, never shown to the app.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'member_id_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'member_id_key', 'Encrypts member ID numbers');
  end if;
  if not exists (select 1 from vault.secrets where name = 'member_id_hash_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'member_id_hash_key', 'Keyed hash for member ID lookups');
  end if;
end $$;

create or replace function private.vault_secret(p_name text)
returns text language sql stable security definer set search_path = ''
as $$ select decrypted_secret from vault.decrypted_secrets where name = p_name limit 1 $$;
revoke all on function private.vault_secret(text) from public, anon, authenticated;

create or replace function private.id_hash(p_org uuid, p_id_type text, p_number text)
returns text language sql stable security definer set search_path = ''
as $$
  select encode(extensions.hmac(p_org::text || ':' || p_id_type || ':' || upper(regexp_replace(p_number, '\s', '', 'g')),
                                private.vault_secret('member_id_hash_key'), 'sha256'), 'hex')
$$;
revoke all on function private.id_hash(uuid, text, text) from public, anon, authenticated;

-- ───────────────────────── Validation helpers ─────────────────────────

-- South African ID: 13 digits, YYMMDD birth date, Luhn check digit. Returns the birth date, or null if invalid.
create or replace function public.sa_id_birth_date(p_id text)
returns date language plpgsql immutable set search_path = ''
as $$
declare
  v_sum int := 0; v_d int; v_i int; v_yy int; v_year int; v_date date;
begin
  if p_id is null or p_id !~ '^[0-9]{13}$' then return null; end if;
  -- Luhn
  for v_i in 1..13 loop
    v_d := substr(p_id, 14 - v_i, 1)::int;
    if v_i % 2 = 0 then v_d := v_d * 2; if v_d > 9 then v_d := v_d - 9; end if; end if;
    v_sum := v_sum + v_d;
  end loop;
  if v_sum % 10 <> 0 then return null; end if;
  -- Birth date with century inference (a future date means the 1900s)
  v_yy := substr(p_id, 1, 2)::int;
  v_year := 2000 + v_yy;
  if make_date(v_year, 1, 1) > current_date then v_year := 1900 + v_yy; end if;
  begin
    v_date := make_date(v_year, substr(p_id, 3, 2)::int, substr(p_id, 5, 2)::int);
  exception when others then return null;
  end;
  if v_date > current_date then v_date := v_date - interval '100 years'; end if;
  return v_date;
end $$;

-- Phone numbers are stored as digits in international form: 082 123 4567 → 27821234567.
create or replace function public.norm_phone(p_phone text)
returns text language sql immutable set search_path = ''
as $$
  select case
    when d = '' then null
    when d ~ '^0[0-9]{9}$' then '27' || substr(d, 2)
    else d end
  from (select regexp_replace(coalesce(p_phone, ''), '[^0-9]', '', 'g') as d) x
$$;

-- ───────────────────────── Tables ─────────────────────────
create type public.member_status as enum ('pending', 'active', 'declined', 'suspended', 'archived');

create sequence public.member_no_seq start 1;

create table public.members (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  home_shop_id     uuid not null references public.shops(id),
  member_no        text not null unique,                         -- e.g. GS-M00012
  first_name       text not null check (length(trim(first_name)) between 1 and 60),
  last_name        text not null check (length(trim(last_name)) between 1 and 60),
  phone            text check (phone is null or phone ~ '^[0-9]{9,15}$'),
  email            text check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  date_of_birth    date not null,
  status           public.member_status not null default 'pending',
  qr_token         text not null unique default encode(extensions.gen_random_bytes(16), 'hex'),
  daily_limit_g    numeric(8,2) check (daily_limit_g is null or daily_limit_g > 0),     -- null = unlimited
  monthly_limit_g  numeric(8,2) check (monthly_limit_g is null or monthly_limit_g > 0), -- null = unlimited
  notes            text check (notes is null or length(notes) <= 500),
  created_at       timestamptz not null default now(),
  created_by       uuid references public.staff(id),
  approved_at      timestamptz,
  approved_by      uuid references public.staff(id),
  declined_reason  text,
  status_changed_at timestamptz not null default now(),
  last_visit_at    timestamptz,
  archived_at      timestamptz
);
create index members_org_status_idx on public.members (organisation_id, status);
create index members_phone_idx on public.members (organisation_id, phone);
create index members_name_idx on public.members (organisation_id, lower(last_name), lower(first_name));

-- Identity evidence. No app user can read this table directly: only through the functions below.
create table public.member_identity (
  member_id        uuid primary key references public.members(id),
  organisation_id  uuid not null references public.organisations(id),
  id_type          text not null check (id_type in ('sa_id', 'passport')),
  id_number_enc    bytea not null,
  id_number_hash   text not null,
  id_last4         text not null,
  id_country       text,                                         -- passports only
  id_photo_path    text,
  selfie_path      text,
  verified_by      uuid references public.staff(id),
  verified_at      timestamptz,
  unique (organisation_id, id_number_hash)
);

create table public.member_consents (
  id               uuid primary key default gen_random_uuid(),
  member_id        uuid not null references public.members(id),
  organisation_id  uuid not null references public.organisations(id),
  version          text not null,
  popia_consent    boolean not null check (popia_consent),
  marketing_opt_in boolean not null default false,
  signature_path   text,
  agreed_at        timestamptz not null default now(),
  recorded_by      uuid references public.staff(id)
);
create index member_consents_member_idx on public.member_consents (member_id, agreed_at desc);

-- ───────────────────────── Audit (never log the secret columns) ─────────────────────────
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
  v_shop := coalesce(nullif(v_row ->> 'shop_id', '')::uuid, nullif(v_row ->> 'home_shop_id', '')::uuid);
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

create trigger audit_members         after insert or update or delete on public.members         for each row execute function public.audit_row();
create trigger audit_member_identity after insert or update or delete on public.member_identity for each row execute function public.audit_row();
create trigger audit_member_consents after insert or update or delete on public.member_consents for each row execute function public.audit_row();

-- ───────────────────────── Row-level security ─────────────────────────
alter table public.members         enable row level security;
alter table public.member_identity enable row level security;   -- no policies: functions only
alter table public.member_consents enable row level security;

-- Any signed-in staff member of the business can look up members (they shop at any branch).
create policy members_read on public.members for select to authenticated
  using (organisation_id = public.my_org_id() and public.session_ok());
create policy consents_read on public.member_consents for select to authenticated
  using (organisation_id = public.my_org_id() and public.session_ok());

revoke all on public.members, public.member_identity, public.member_consents from anon, authenticated;
grant select on public.members, public.member_consents to authenticated;
grant all on public.members, public.member_identity, public.member_consents to service_role;
grant usage, select on sequence public.member_no_seq to service_role;

-- ───────────────────────── App actions (RPC) ─────────────────────────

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
    raise exception 'This ID is already registered as member % (%)', v_existing.member_no, v_existing.status;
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

-- Find members by member number, phone, name, SA ID / passport number, or member QR ("KFM:<token>").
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
  if v_q ~ '^[0-9]{13}$' or upper(v_q) ~ '^[A-Z]{1,2}[0-9]{5,10}$' then
    return query
      select m.* from public.member_identity i join public.members m on m.id = i.member_id
       where i.organisation_id = v_org
         and i.id_number_hash in (private.id_hash(v_org, 'sa_id', v_q), private.id_hash(v_org, 'passport', v_q));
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

-- Everything the profile and approval screens need, without the ID number itself.
create or replace function public.member_profile(p_member_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare
  v_m public.members;
  v_i public.member_identity;
  v_c public.member_consents;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null or not public.session_ok() then raise exception 'Member not found'; end if;
  select * into v_i from public.member_identity where member_id = v_m.id;
  select * into v_c from public.member_consents where member_id = v_m.id order by agreed_at desc limit 1;
  return ((to_jsonb(v_m) - 'qr_token') || jsonb_build_object(
    'home_shop_name', (select name from public.shops where id = v_m.home_shop_id),
    'created_by_name', (select full_name from public.staff where id = v_m.created_by),
    'approved_by_name', (select full_name from public.staff where id = v_m.approved_by),
    'age', date_part('year', age(current_date, v_m.date_of_birth))::int,
    'id_type', v_i.id_type,
    'id_last4', v_i.id_last4,
    'id_country', v_i.id_country,
    'has_id_photo', v_i.id_photo_path is not null,
    'has_selfie', v_i.selfie_path is not null,
    'has_signature', v_c.signature_path is not null,
    'consent_version', v_c.version,
    'consent_at', v_c.agreed_at,
    'marketing_opt_in', coalesce(v_c.marketing_opt_in, false),
    'can_approve', public.has_right('approve_members') and public.can_access_shop(v_m.home_shop_id),
    'can_manage', public.is_manager_or_owner() and public.can_access_shop(v_m.home_shop_id)
  ))
    || case when v_m.status = 'active' then jsonb_build_object('qr_token', v_m.qr_token) else '{}'::jsonb end;
end $$;

-- Approvers only: show the full ID number (logged every time).
create or replace function public.reveal_member_id_number(p_member_id uuid)
returns text
language plpgsql security definer set search_path = public
as $$
declare v_m public.members; v_num text;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null then raise exception 'Member not found'; end if;
  if not (public.has_right('approve_members') and public.can_access_shop(v_m.home_shop_id)) then
    raise exception 'Only someone who can approve members may see the full ID number';
  end if;
  select extensions.pgp_sym_decrypt(id_number_enc, private.vault_secret('member_id_key')) into v_num
    from public.member_identity where member_id = v_m.id;
  perform public.log_event('member.id_number_viewed', v_m.home_shop_id, jsonb_build_object('member_id', v_m.id, 'member_no', v_m.member_no));
  return v_num;
end $$;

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
  select exists (select 1 from public.member_consents where member_id = v_m.id and signature_path is not null) into v_sig;
  if v_i.id_photo_path is null or v_i.selfie_path is null or not v_sig then
    raise exception 'The ID photo, selfie and signature are all needed before approval';
  end if;

  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.member_identity set verified_by = v_me.id, verified_at = now() where member_id = v_m.id;
  update public.members set status = 'active', approved_by = v_me.id, approved_at = now(), status_changed_at = now(), declined_reason = null
   where id = v_m.id returning * into v_m;
  return v_m;
end $$;

create or replace function public.decline_member(p_member_id uuid, p_reason text)
returns public.members
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id() for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if not (public.has_right('approve_members') and public.can_access_shop(v_m.home_shop_id)) then
    raise exception 'You do not have the right to approve members';
  end if;
  if v_m.status <> 'pending' then raise exception 'Only pending members can be declined'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a short reason'; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.members set status = 'declined', declined_reason = left(trim(p_reason), 300), status_changed_at = now()
   where id = v_m.id returning * into v_m;
  return v_m;
end $$;

-- Managers and owners: suspend, reactivate or archive a member.
create or replace function public.set_member_status(p_member_id uuid, p_status public.member_status, p_reason text)
returns public.members
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id() for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if not (public.is_manager_or_owner() and public.can_access_shop(v_m.home_shop_id)) then
    raise exception 'Only a manager or owner can change a member''s status';
  end if;
  if not ((v_m.status = 'active' and p_status in ('suspended', 'archived'))
       or (v_m.status = 'suspended' and p_status in ('active', 'archived'))
       or (v_m.status = 'archived' and p_status = 'active' and v_m.approved_at is not null)
       or (v_m.status = 'declined' and p_status = 'archived')) then
    raise exception 'A % member cannot be set to %', v_m.status, p_status;
  end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.members set status = p_status, status_changed_at = now(),
         archived_at = case when p_status = 'archived' then now() else null end
   where id = v_m.id returning * into v_m;
  perform public.log_event('member.status_changed', v_m.home_shop_id,
    jsonb_build_object('member_id', v_m.id, 'member_no', v_m.member_no, 'status', p_status, 'reason', left(trim(coalesce(p_reason, '')), 300)));
  return v_m;
end $$;

-- Managers and owners: purchase limits in grams (null = unlimited).
create or replace function public.set_member_limits(p_member_id uuid, p_daily_g numeric, p_monthly_g numeric)
returns public.members
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id() for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if not (public.is_manager_or_owner() and public.can_access_shop(v_m.home_shop_id)) then
    raise exception 'Only a manager or owner can set limits';
  end if;
  if p_daily_g is not null and p_monthly_g is not null and p_daily_g > p_monthly_g then
    raise exception 'The daily limit cannot be more than the monthly limit';
  end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.members set daily_limit_g = p_daily_g, monthly_limit_g = p_monthly_g where id = v_m.id returning * into v_m;
  return v_m;
end $$;

-- Staff can update contact details; managers/owners can also fix names.
create or replace function public.update_member_contact(p_member_id uuid, p_first_name text, p_last_name text, p_phone text, p_email text)
returns public.members
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id() for update;
  if v_m.id is null or not public.session_ok() then raise exception 'Member not found'; end if;
  if (trim(p_first_name) <> v_m.first_name or trim(p_last_name) <> v_m.last_name)
     and not (public.is_manager_or_owner() or v_m.status = 'pending') then
    raise exception 'Only a manager can change an approved member''s name';
  end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.members set first_name = trim(p_first_name), last_name = trim(p_last_name),
         phone = public.norm_phone(p_phone), email = nullif(lower(trim(coalesce(p_email, ''))), '')
   where id = v_m.id returning * into v_m;
  return v_m;
end $$;

-- Lost card: a new QR code makes the old one stop working.
create or replace function public.reissue_member_qr(p_member_id uuid)
returns text
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_m public.members;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id() for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if not (public.is_manager_or_owner() and public.can_access_shop(v_m.home_shop_id)) then
    raise exception 'Only a manager or owner can reissue a member card';
  end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.members set qr_token = encode(extensions.gen_random_bytes(16), 'hex') where id = v_m.id returning * into v_m;
  perform public.log_event('member.card_reissued', v_m.home_shop_id, jsonb_build_object('member_id', v_m.id, 'member_no', v_m.member_no));
  return v_m.qr_token;
end $$;

-- ───────────────────────── ID photos, selfies and signatures ─────────────────────────
-- Files are only ever written and read by the member-files edge function (service key).
-- These two functions let it check the caller's rights with the caller's own session.

-- Where should this upload go? Only while the member is pending, by staff of their shop.
create or replace function public.member_file_target(p_member_id uuid, p_kind text)
returns text
language plpgsql security definer set search_path = public
as $$
declare v_m public.members;
begin
  if p_kind not in ('id_photo', 'selfie', 'signature') then raise exception 'Unknown file type'; end if;
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null or not public.can_access_shop(v_m.home_shop_id) then raise exception 'Member not found'; end if;
  if v_m.status <> 'pending' then raise exception 'ID files can only be added while a member is pending'; end if;
  return v_m.organisation_id || '/' || v_m.id || '/' || p_kind || '-' || gen_random_uuid() || '.' ||
         case when p_kind = 'signature' then 'png' else 'jpg' end;
end $$;

-- Service only: record an uploaded file against the member (re-checks the actor).
create or replace function public.admin_attach_member_file(p_actor_staff_id uuid, p_member_id uuid, p_kind text, p_path text)
returns text
language plpgsql security definer set search_path = public
as $$
declare v_actor public.staff; v_m public.members; v_old text;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active;
  select * into v_m from public.members where id = p_member_id for update;
  if v_actor.id is null or v_m.id is null or v_m.organisation_id <> v_actor.organisation_id
     or not (v_actor.role = 'owner' or v_actor.shop_id = v_m.home_shop_id) then
    raise exception 'Not allowed';
  end if;
  if v_m.status <> 'pending' then raise exception 'ID files can only be added while a member is pending'; end if;
  if p_path !~ ('^' || v_m.organisation_id || '/' || v_m.id || '/' || p_kind || '-[0-9a-f-]{36}\.(jpg|png)$') then
    raise exception 'Bad file path';
  end if;
  perform set_config('app.actor_staff_id', v_actor.id::text, true);
  if p_kind = 'id_photo' then
    select id_photo_path into v_old from public.member_identity where member_id = v_m.id;
    update public.member_identity set id_photo_path = p_path where member_id = v_m.id;
  elsif p_kind = 'selfie' then
    select selfie_path into v_old from public.member_identity where member_id = v_m.id;
    update public.member_identity set selfie_path = p_path where member_id = v_m.id;
  elsif p_kind = 'signature' then
    select signature_path into v_old from public.member_consents where member_id = v_m.id order by agreed_at desc limit 1;
    update public.member_consents set signature_path = p_path
     where id = (select id from public.member_consents where member_id = v_m.id order by agreed_at desc limit 1);
  else
    raise exception 'Unknown file type';
  end if;
  return v_old;  -- the replaced file, which the edge function deletes
end $$;

-- Approvers (and managers/owners) viewing the ID evidence: returns the paths and logs the view.
create or replace function public.member_files_for_view(p_member_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_m public.members; v_i public.member_identity; v_sig text;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null then raise exception 'Member not found'; end if;
  if not (public.has_right('approve_members') and public.can_access_shop(v_m.home_shop_id)) then
    raise exception 'Only someone who can approve members may view ID documents';
  end if;
  select * into v_i from public.member_identity where member_id = v_m.id;
  select signature_path into v_sig from public.member_consents where member_id = v_m.id order by agreed_at desc limit 1;
  perform public.log_event('member.id_files_viewed', v_m.home_shop_id, jsonb_build_object('member_id', v_m.id, 'member_no', v_m.member_no));
  return jsonb_build_object('id_photo', v_i.id_photo_path, 'selfie', v_i.selfie_path, 'signature', v_sig);
end $$;

-- ───────────────────────── Function privileges ─────────────────────────
revoke execute on function
  public.sa_id_birth_date(text), public.norm_phone(text),
  public.register_member(uuid, text, text, text, text, text, text, date, text, text, boolean),
  public.find_members(text), public.member_profile(uuid), public.reveal_member_id_number(uuid),
  public.approve_member(uuid), public.decline_member(uuid, text),
  public.set_member_status(uuid, public.member_status, text), public.set_member_limits(uuid, numeric, numeric),
  public.update_member_contact(uuid, text, text, text, text), public.reissue_member_qr(uuid),
  public.member_file_target(uuid, text), public.member_files_for_view(uuid),
  public.admin_attach_member_file(uuid, uuid, text, text)
from public, anon;

grant execute on function
  public.sa_id_birth_date(text), public.norm_phone(text),
  public.register_member(uuid, text, text, text, text, text, text, date, text, text, boolean),
  public.find_members(text), public.member_profile(uuid), public.reveal_member_id_number(uuid),
  public.approve_member(uuid), public.decline_member(uuid, text),
  public.set_member_status(uuid, public.member_status, text), public.set_member_limits(uuid, numeric, numeric),
  public.update_member_contact(uuid, text, text, text, text), public.reissue_member_qr(uuid),
  public.member_file_target(uuid, text), public.member_files_for_view(uuid)
to authenticated;

revoke execute on function public.admin_attach_member_file(uuid, uuid, text, text) from authenticated;
grant execute on function public.admin_attach_member_file(uuid, uuid, text, text) to service_role;

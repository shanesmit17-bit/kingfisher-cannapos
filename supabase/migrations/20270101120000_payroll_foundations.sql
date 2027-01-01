-- Payroll, part 1 (Shane, 1 Jan 2027): settings, rates, holidays, pay details and the lock on pay screens.
-- Ships switched off (payroll_on = false): nothing changes for a shop until its owner turns it on.
-- Who sees pay: the owner (after typing their PIN) and the person being paid. Managers only if the owner allows it.
-- Every table here is closed to the app: all reading and writing goes through the functions, which check who is asking.
-- None of these tables use audit_row(): it copies whole rows into a log managers can read. See private.pay_event instead.

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'payroll_key') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'payroll_key', 'Encrypts staff ID, tax and bank numbers');
  end if;
end $$;

-- ───────────────────────── Rates and holidays (the same for every shop) ─────────────────────────
create table public.payroll_rates (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('income_tax', 'medical_credits', 'uif', 'sdl', 'minimum_wage', 'retail_wages', 'bcea_threshold', 'paye_non_standard', 'retirement')),
  effective_from  date not null,
  value           jsonb not null check (jsonb_typeof(value) = 'object'),
  source          text not null check (length(trim(source)) between 3 and 300),
  published_by    uuid references auth.users(id) on delete set null,
  published_name  text not null,
  created_at      timestamptz not null default clock_timestamp()
);
create index payroll_rates_kind_idx on public.payroll_rates (kind, effective_from desc, created_at desc);

create table public.public_holidays (
  day         date primary key,
  name        text not null check (length(trim(name)) between 2 and 80),
  created_at  timestamptz not null default now()
);

-- First versions, compared with the official pages on 1 January 2027. Amounts are in cents.
insert into public.payroll_rates (kind, effective_from, value, source, published_name) values
  ('income_tax', '2026-03-01', '{"tax_year":2027,"to":"2027-02-28",
     "brackets":[[0,0,18],[24510000,4411800,26],[38310000,7999800,31],[53020000,12559900,36],[69580000,18521500,39],[88700000,25978300,41],[187860000,66633900,45]],
     "rebates":[1782000,976500,324900]}', 'SARS, rates of tax for individuals, 2027 tax year', 'KingFisher'),
  ('medical_credits', '2026-03-01', '{"monthly":[37600,37600,25400]}', 'SARS, guide for employers in respect of employees'' tax (2027)', 'KingFisher'),
  ('uif', '2021-06-01', '{"pct":1,"cap_cents":1771200,"min_hours":24}', 'SARS, unemployment insurance fund', 'KingFisher'),
  ('sdl', '2001-04-01', '{"pct":1,"over_cents":50000000}', 'SARS, skills development levy', 'KingFisher'),
  ('minimum_wage', '2026-03-01', '{"hourly_cents":3023}', 'Government Gazette 54075, 3 February 2026', 'KingFisher'),
  ('bcea_threshold', '2026-05-01', '{"yearly_cents":26960090}', 'Basic Conditions of Employment Act earnings threshold, 1 May 2026', 'KingFisher'),
  ('paye_non_standard', '2026-03-01', '{"pct":25,"hours":22,"day_hours":5,"day_pay_cents":39400}', 'SARS, guide for employers in respect of employees'' tax (2027)', 'KingFisher'),
  ('retirement', '2026-03-01', '{"pct":27.5,"yearly_cents":43000000}', 'SARS, guide for employers in respect of employees'' tax (2027)', 'KingFisher'),
  -- Per hour: [more than 27 hours a week, 27 hours or less, 27 hours or less with a written clause 10 agreement]
  ('retail_wages', '2026-03-01', '{
    "A":{"general_assistant":[3023,3023,3553],"security_guard":[3023,3023,3611],"forklift_operator":[3023,3023,3858],"driver_light":[3023,3023,3935],
         "shop_assistant":[3023,3264,4083],"cashier":[3344,3462,4329],"driver_medium":[3635,3766,4707],"sales_assistant":[3936,4076,5094],
         "driver_heavy":[3956,4102,5125],"displayer":[4087,4234,5290],"driver_extra_heavy":[4348,4503,5631],"supervisor":[4842,5014,6270],
         "trainee_manager":[5230,5415,6770],"assistant_manager":[5692,5899,7375],"manager":[6243,6466,8082]},
    "B":{"general_assistant":[3023,3023,3317],"security_guard":[3023,3023,3611],"forklift_operator":[3023,3023,3341],"driver_light":[3023,3023,3428],
         "shop_assistant":[3023,3023,3610],"cashier":[3023,3023,3825],"driver_medium":[3023,3278,4099],"sales_assistant":[3468,4076,5094],
         "driver_heavy":[3762,3922,4904],"displayer":[3355,3492,4366],"driver_extra_heavy":[4137,4310,5389],"supervisor":[4209,4383,5481],
         "trainee_manager":[4500,4691,5863],"assistant_manager":[4956,5172,6466],"manager":[5375,5609,7010]}}',
    'Government Gazette 54075, 3 February 2026, sectoral determination 9', 'KingFisher');

insert into public.public_holidays (day, name) values
  ('2026-03-21', 'Human Rights Day'), ('2026-04-03', 'Good Friday'), ('2026-04-06', 'Family Day'), ('2026-04-27', 'Freedom Day'), ('2026-05-01', 'Workers'' Day'),
  ('2026-06-16', 'Youth Day'), ('2026-08-09', 'National Women''s Day'), ('2026-08-10', 'National Women''s Day (Monday)'), ('2026-09-24', 'Heritage Day'),
  ('2026-11-04', 'Election Day'), ('2026-12-16', 'Day of Reconciliation'), ('2026-12-25', 'Christmas Day'), ('2026-12-26', 'Day of Goodwill'),
  ('2027-01-01', 'New Year''s Day'), ('2027-03-21', 'Human Rights Day'), ('2027-03-22', 'Human Rights Day (Monday)'), ('2027-03-26', 'Good Friday'),
  ('2027-03-29', 'Family Day'), ('2027-04-27', 'Freedom Day'), ('2027-05-01', 'Workers'' Day'), ('2027-06-16', 'Youth Day'),
  ('2027-08-09', 'National Women''s Day'), ('2027-09-24', 'Heritage Day'), ('2027-12-16', 'Day of Reconciliation'), ('2027-12-25', 'Christmas Day'),
  ('2027-12-26', 'Day of Goodwill'), ('2027-12-27', 'Day of Goodwill (Monday)');

-- ───────────────────────── Pay details ─────────────────────────
create table public.pay_profiles (
  staff_id          uuid primary key references public.staff(id),
  organisation_id   uuid not null references public.organisations(id),
  on_payroll        boolean not null default true,
  legal_name        text check (legal_name is null or length(trim(legal_name)) between 2 and 120),
  job_title         text check (job_title is null or length(job_title) <= 80),
  birth_date        date,
  address           text check (address is null or length(address) <= 300),
  start_date        date not null,
  end_date          date check (end_date is null or end_date >= start_date),
  payslip_email     text check (payslip_email is null or payslip_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  single_employer   boolean not null default false,        -- signed declaration: works for nobody else (under 22 hours a week)
  overtime_agreed   boolean not null default false,
  commission_agreed boolean not null default false,
  premiums_off      boolean not null default false,        -- above the earnings threshold: overtime, Sunday and holiday rules off
  medical_members   int not null default 0 check (medical_members between 0 and 20),
  retirement_cents  bigint not null default 0 check (retirement_cents between 0 and 100000000),
  retirement_fund   text not null default 'provident' check (retirement_fund in ('pension', 'provident', 'annuity')),
  pay_method        text not null default 'eft' check (pay_method in ('eft', 'cash')),
  updated_at        timestamptz not null default now()
);
create index pay_profiles_org_idx on public.pay_profiles (organisation_id);

-- ID, tax and bank numbers: encrypted, only the last 4 digits readable.
create table public.pay_private (
  staff_id         uuid primary key references public.staff(id),
  organisation_id  uuid not null references public.organisations(id),
  id_type          text check (id_type is null or id_type in ('sa_id', 'passport')),
  id_enc           bytea, id_last4 text,
  tax_enc          bytea, tax_last4 text,
  bank_enc         bytea, bank_last4 text,
  bank_name        text check (bank_name is null or length(bank_name) <= 60),
  branch_code      text check (branch_code is null or branch_code ~ '^[0-9]{6}$'),
  account_type     text check (account_type is null or account_type in ('current', 'savings', 'transmission')),
  updated_at       timestamptz not null default now()
);

-- Pay terms. Every change is a new dated row; nothing is overwritten.
create table public.pay_terms (
  id                uuid primary key default gen_random_uuid(),
  staff_id          uuid not null references public.staff(id),
  organisation_id   uuid not null references public.organisations(id),
  effective_from    date not null,
  basis             text not null check (basis in ('monthly', 'hourly', 'commission')),
  rate_cents        bigint not null check (rate_cents between 0 and 100000000),
  commission_pct    numeric(5,2) not null default 0 check (commission_pct between 0 and 100),
  category_pcts     jsonb not null default '{}' check (jsonb_typeof(category_pcts) = 'object'),
  hours_week        numeric(4,2) not null check (hours_week between 1 and 45),
  normal_days       int[] not null check (cardinality(normal_days) between 1 and 7 and normal_days <@ array[1,2,3,4,5,6,7]),
  wage_grade        text not null,
  clause10          boolean not null default false,
  note              text check (note is null or length(note) <= 300),
  created_by        uuid references public.staff(id),
  created_at        timestamptz not null default clock_timestamp(),
  check (basis = 'commission' or rate_cents > 0),
  check (not clause10 or hours_week <= 27)
);
create index pay_terms_staff_idx on public.pay_terms (staff_id, effective_from desc, created_at desc);

-- Pay screens open for 10 minutes on one sign-in after the owner types their PIN.
create table public.pay_unlocks (
  session_id       text primary key,
  staff_id         uuid not null references public.staff(id) on delete cascade,
  organisation_id  uuid not null references public.organisations(id) on delete cascade,
  expires_at       timestamptz not null
);

-- ───────────────────────── Helpers ─────────────────────────
-- Pay entries in the audit log: never an amount, and no shop, so only the owner can read them.
create or replace function private.pay_event(p_org uuid, p_actor uuid, p_action text, p_record text, p_details jsonb default null)
returns void language sql security definer set search_path = public
as $$
  insert into public.audit_log (organisation_id, shop_id, actor_staff_id, actor_user_id, action, table_name, record_id, after)
  values (p_org, null, p_actor, auth.uid(), p_action, 'payroll', p_record, p_details)
$$;

create or replace function private.pay_member() returns public.staff
language plpgsql stable security definer set search_path = public
as $$
declare v public.staff := public.current_staff();
begin
  if v.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if not private.org_flag(v.organisation_id, 'payroll_on') then raise exception 'Payroll is switched off. The owner can switch it on in Business settings'; end if;
  return v;
end $$;

create or replace function private.pay_lead() returns public.staff
language plpgsql stable security definer set search_path = public
as $$
declare v public.staff := private.pay_member();
begin
  if v.role not in ('owner', 'manager') then raise exception 'Only a manager or owner can do this'; end if;
  return v;
end $$;

create or replace function private.pay_is_open() returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.pay_unlocks u join public.staff s on s.id = u.staff_id
                  where s.user_id = auth.uid() and s.active and s.role = 'owner'
                    and u.session_id = auth.jwt() ->> 'session_id' and u.expires_at > now())
$$;

-- Every function that shows or changes pay starts here: owner, payroll on, PIN typed in the last 10 minutes.
create or replace function private.pay_owner() returns public.staff
language plpgsql stable security definer set search_path = public
as $$
declare v public.staff := private.pay_member();
begin
  if v.role <> 'owner' then raise exception 'Only the owner can see pay'; end if;
  if not private.pay_is_open() then raise exception 'PAY_LOCKED: Type your PIN to open pay'; end if;
  return v;
end $$;

-- One change to a business's payroll at a time.
create or replace function private.pay_lock(p_org uuid) returns void
language sql security definer set search_path = public
as $$ select pg_advisory_xact_lock(hashtextextended('payroll:' || p_org::text, 0)) $$;

-- Checks a PIN with the same 5-tries lock as the till. Returns null when right, else what to tell them.
-- Callers return the message instead of raising, so the count of wrong tries is kept.
create or replace function private.pin_problem(p_staff_id uuid, p_pin text) returns text
language plpgsql security definer set search_path = public, extensions
as $$
declare v public.staff_pins; v_org uuid;
begin
  select * into v from public.staff_pins where staff_id = p_staff_id for update;
  if v.staff_id is null then return 'No PIN set yet. Get one under Staff first'; end if;
  if v.locked_until is not null and v.locked_until > now() then return 'Too many wrong PINs. Try again in 15 minutes'; end if;
  if v.locked_until is not null then v.failed_attempts := 0; end if;
  if v.pin_hash = extensions.crypt(coalesce(p_pin, ''), v.pin_hash) then
    update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = p_staff_id;
    return null;
  end if;
  update public.staff_pins set failed_attempts = v.failed_attempts + 1,
         locked_until = case when v.failed_attempts + 1 >= 5 then now() + interval '15 minutes' end where staff_id = p_staff_id;
  select organisation_id into v_org from public.staff where id = p_staff_id;
  perform private.pay_event(v_org, p_staff_id, 'PAY_PIN_FAILED', p_staff_id::text);
  return 'That PIN is wrong';
end $$;

create or replace function public.pay_unlock(p_pin text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v public.staff := private.pay_member(); v_bad text; v_sid text := auth.jwt() ->> 'session_id'; v_until timestamptz := now() + interval '10 minutes';
begin
  if v.role <> 'owner' then raise exception 'Only the owner can see pay'; end if;
  if v_sid is null then raise exception 'Sign in again first'; end if;
  v_bad := private.pin_problem(v.id, p_pin);
  if v_bad is not null then return jsonb_build_object('ok', false, 'error', v_bad); end if;
  delete from public.pay_unlocks where expires_at < now() or staff_id = v.id;
  insert into public.pay_unlocks (session_id, staff_id, organisation_id, expires_at) values (v_sid, v.id, v.organisation_id, v_until)
    on conflict (session_id) do update set staff_id = excluded.staff_id, organisation_id = excluded.organisation_id, expires_at = excluded.expires_at;
  perform private.pay_event(v.organisation_id, v.id, 'PAY_OPENED', v.id::text);
  return jsonb_build_object('ok', true, 'until', v_until);
end $$;

create or replace function public.pay_lock_now() returns void
language sql security definer set search_path = public
as $$ delete from public.pay_unlocks where staff_id = (public.current_staff()).id $$;

-- What the screens need before pay is opened. No amounts.
create or replace function public.pay_status() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v public.staff := public.current_staff(); v_on boolean;
begin
  if v.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  v_on := private.org_flag(v.organisation_id, 'payroll_on');
  return jsonb_build_object('on', v_on, 'open_until', case when v_on and v.role = 'owner' then
      (select expires_at from public.pay_unlocks where staff_id = v.id and session_id = auth.jwt() ->> 'session_id' and expires_at > now()) end,
    'two_step', public.mfa_required(), 'has_pin', exists (select 1 from public.staff_pins where staff_id = v.id),
    'managers_view', private.org_flag(v.organisation_id, 'managers_view_payslips'));
end $$;

-- A changed PIN closes pay straight away, so a reset can't be used to slip in beside the owner.
create or replace function private.close_pay_on_new_pin() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_org uuid;
begin
  delete from public.pay_unlocks where staff_id = new.staff_id returning organisation_id into v_org;
  if v_org is not null then perform private.pay_event(v_org, new.staff_id, 'PAY_CLOSED_NEW_PIN', new.staff_id::text); end if;
  return null;
end $$;
create trigger pay_close_on_new_pin after update of pin_hash on public.staff_pins
  for each row when (old.pin_hash is distinct from new.pin_hash) execute function private.close_pay_on_new_pin();

create or replace function private.pay_rate(p_kind text, p_day date) returns public.payroll_rates
language sql stable security definer set search_path = public
as $$
  select r from public.payroll_rates r where r.kind = p_kind and r.effective_from <= p_day
   order by r.effective_from desc, r.created_at desc limit 1
$$;

create or replace function private.terms_on(p_staff uuid, p_day date) returns public.pay_terms
language sql stable security definer set search_path = public
as $$
  select t from public.pay_terms t where t.staff_id = p_staff and t.effective_from <= p_day
   order by t.effective_from desc, t.created_at desc limit 1
$$;

-- Length of a normal working day, in minutes.
create or replace function private.day_minutes(t public.pay_terms) returns int
language sql immutable set search_path = ''
as $$ select round(t.hours_week * 60 / cardinality(t.normal_days))::int $$;

-- The lowest hourly wage allowed by law: the higher of the national minimum and the shop-worker table for the grade and area.
create or replace function private.min_wage(t public.pay_terms, p_day date) returns int
language plpgsql stable security definer set search_path = public
as $$
declare v_shop uuid; v_area text; v_nat int; v_tab int; r public.payroll_rates;
begin
  select shop_id into v_shop from public.staff where id = t.staff_id;
  v_area := case when v_shop is not null and (private.org_settings(t.organisation_id) -> 'area_a_shops') ? v_shop::text then 'A' else 'B' end;
  r := private.pay_rate('minimum_wage', p_day); v_nat := (r.value ->> 'hourly_cents')::int;
  r := private.pay_rate('retail_wages', p_day);
  v_tab := (r.value -> v_area -> t.wage_grade ->> (case when t.hours_week > 27 then 0 when t.clause10 then 2 else 1 end))::int;
  return greatest(v_nat, v_tab);
end $$;

-- Hourly wage in cents. A salary is turned into an hourly wage (× 12 ÷ 52 ÷ weekly hours), rounded up so nobody loses a cent.
-- Commission only: the legal minimum wage for the hours worked is always paid, with commission on top.
create or replace function private.hourly_cents(t public.pay_terms, p_day date) returns bigint
language sql stable security definer set search_path = public
as $$
  select case t.basis when 'hourly' then t.rate_cents
                      when 'monthly' then ceil(t.rate_cents * 12 / 52.0 / t.hours_week)::bigint
                      else greatest(t.rate_cents, private.min_wage(t, p_day)) end
$$;

-- ───────────────────────── Settings ─────────────────────────
create or replace function private.settings_defaults() returns jsonb
language sql immutable set search_path = ''
as $$
  select '{
    "members_only": false,
    "approval": "review",
    "require_id_photo": true, "require_selfie": true, "require_signature": true,
    "min_age": 18,
    "default_daily_limit_g": null, "default_monthly_limit_g": null,
    "member_prefix": null,
    "vat_registered": true, "vat_rate": 15,
    "receipt_header": null, "receipt_footer": null,
    "receipt_logo": true, "receipt_show_member": true, "receipt_show_batch": true,
    "idle_lock_minutes": 15,
    "archive_after_months": 24, "delete_ids_after_years": 5,
    "payroll_on": false, "pay_cycle": "monthly", "pay_day": 25,
    "pay_hours_week": 45, "pay_normal_days": [1, 2, 3, 4, 5], "meal_minutes": 60, "late_after_minutes": 10,
    "area_a_shops": [], "commission_on": false, "commission_pct": 1,
    "managers_view_payslips": false, "payslip_note": null, "paye_ref": null, "uif_ref": null, "sdl_on": false
  }'::jsonb
$$;

create or replace function public.business_settings() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v jsonb;
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  v := private.org_settings(public.my_org_id());
  -- Tax references and commission are the owner's business only.
  if not public.is_owner() then v := v - array['paye_ref', 'uif_ref', 'sdl_on', 'commission_pct', 'payslip_note']; end if;
  return v || jsonb_build_object('can_edit', public.is_owner());
end $$;

create or replace function private.check_pay_setting(k text, v jsonb, p_org uuid) returns void
language plpgsql stable security definer set search_path = public
as $$
declare n numeric := case when jsonb_typeof(v) = 'number' then (v #>> '{}')::numeric end; s text := v #>> '{}';
begin
  if k in ('payroll_on', 'commission_on', 'managers_view_payslips', 'sdl_on') then
    if jsonb_typeof(v) <> 'boolean' then raise exception '% must be on or off', k; end if;
  elsif k = 'pay_cycle' then
    if s is null or s not in ('monthly', 'fortnightly', 'weekly') then raise exception 'Pay cycle must be monthly, fortnightly or weekly'; end if;
    if s <> private.org_settings(p_org) ->> 'pay_cycle' and exists (select 1 from public.pay_runs where organisation_id = p_org and status = 'draft') then
      raise exception 'Finish or cancel the open pay run before you change the pay cycle'; end if;
  elsif k = 'pay_day' then
    if n is null or n not between 1 and 31 or n <> trunc(n) then raise exception 'Pay day must be a day from 1 to 31'; end if;
  elsif k = 'pay_hours_week' then
    if n is null or n not between 1 and 45 then raise exception 'Normal hours a week: 1 to 45 (the legal limit)'; end if;
  elsif k = 'pay_normal_days' then
    if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) not between 1 and 7 or not v <@ '[1,2,3,4,5,6,7]'::jsonb then raise exception 'Choose at least one normal working day'; end if;
  elsif k = 'meal_minutes' then
    if n is null or n not between 30 and 75 or n <> trunc(n) then raise exception 'Meal break: 30 to 75 minutes'; end if;
  elsif k = 'late_after_minutes' then
    if n is null or n not between 0 and 120 or n <> trunc(n) then raise exception 'Late after: 0 to 120 minutes'; end if;
  elsif k = 'area_a_shops' then
    if jsonb_typeof(v) <> 'array' or exists (select 1 from jsonb_array_elements_text(v) x where not exists (select 1 from public.shops sh where sh.id::text = x and sh.organisation_id = p_org)) then
      raise exception 'Choose the wage area for your own shops'; end if;
  elsif k = 'commission_pct' then
    if n is null or n not between 0 and 100 then raise exception 'Commission must be between 0 and 100%%'; end if;
  elsif k = 'payslip_note' then
    if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or length(s) > 200) then raise exception 'Payslip note: up to 200 characters'; end if;
  elsif k = 'paye_ref' then
    if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or s !~ '^7[0-9]{9}$') then raise exception 'The PAYE number is 10 digits and starts with 7'; end if;
  elsif k = 'uif_ref' then
    if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or s !~* '^U?[0-9]{7,9}(/[0-9])?$|^U[0-9]{9}$') then raise exception 'The UIF number looks wrong. Example: U123456789 or 1234567/8'; end if;
  end if;
end $$;

-- Same as before, plus the payroll settings.
create or replace function public.set_business_settings(p jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  v_me public.staff := public.current_staff();
  v_old jsonb; v_new jsonb; k text; v jsonb;
  v_bool text[] := array['members_only', 'require_id_photo', 'require_selfie', 'require_signature', 'vat_registered',
                         'receipt_logo', 'receipt_show_member', 'receipt_show_batch'];
  v_rate numeric;
begin
  if not public.is_owner() then raise exception 'Only the owner can change business settings'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'Nothing to save'; end if;
  v_old := private.org_settings(v_me.organisation_id);
  for k, v in select * from jsonb_each(p) loop
    if not (private.settings_defaults() ? k) then raise exception 'Unknown setting: %', k; end if;
    perform private.check_pay_setting(k, v, v_me.organisation_id);
    if k = any(v_bool) then
      if jsonb_typeof(v) <> 'boolean' then raise exception '% must be on or off', k; end if;
    elsif k = 'approval' then
      if v #>> '{}' not in ('review', 'instant') then raise exception 'Approval must be review or instant'; end if;
    elsif k = 'min_age' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 18 and 25 or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then
        raise exception 'Minimum age must be a whole number from 18 to 25'; end if;
    elsif k in ('default_daily_limit_g', 'default_monthly_limit_g') then
      if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric <= 0 or (v #>> '{}')::numeric > 100000) then
        raise exception 'Limits must be more than 0 g, or empty for no limit'; end if;
    elsif k = 'member_prefix' then
      if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^[A-Z]{2,5}$') then
        raise exception 'Member number letters: 2 to 5 capital letters, or empty for the shop code'; end if;
    elsif k = 'vat_rate' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 0 and 50 then raise exception 'VAT rate must be between 0 and 50%%'; end if;
    elsif k in ('receipt_header', 'receipt_footer') then
      if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 200) then raise exception 'Receipt texts: up to 200 characters'; end if;
    elsif k = 'idle_lock_minutes' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 2 and 60 then raise exception 'Screen lock: 2 to 60 minutes'; end if;
    elsif k = 'archive_after_months' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 6 and 120 then raise exception 'Archive inactive members after 6 to 120 months'; end if;
    elsif k = 'delete_ids_after_years' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 1 and 10 then raise exception 'Delete ID files after 1 to 10 years'; end if;
    end if;
  end loop;
  -- Keep only what differs from the defaults, so a later change of default reaches untouched businesses.
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_new
    from jsonb_each((select settings from public.organisations where id = v_me.organisation_id) || p) e
   where e.value is distinct from private.settings_defaults() -> e.key;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.organisations set settings = v_new where id = v_me.organisation_id;
  -- VAT changes reach every product (receipts and reports use the product's rate).
  v_rate := case when private.org_flag(v_me.organisation_id, 'vat_registered') then (private.org_settings(v_me.organisation_id) ->> 'vat_rate')::numeric else 0 end;
  if v_rate is distinct from (case when (v_old ->> 'vat_registered')::boolean then (v_old ->> 'vat_rate')::numeric else 0 end) then
    update public.products set vat_rate = v_rate where organisation_id = v_me.organisation_id and vat_rate <> v_rate;
  end if;
  perform public.log_event('business.settings_changed', null, jsonb_build_object('changed', p));
  return public.business_settings();
end $_$;

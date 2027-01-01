-- Payroll, part 3: advances and till shorts, pay runs, payslips, SARS figures and reports.
-- CannaPOS files nothing with SARS and pays nobody: it works out the figures.

create table public.pay_runs (
  id               uuid primary key default gen_random_uuid(),
  ref              uuid not null unique,
  organisation_id  uuid not null references public.organisations(id),
  run_no           text not null,
  kind             text not null check (kind in ('regular', 'bonus', 'final')),
  cycle            text not null check (cycle in ('monthly', 'fortnightly', 'weekly')),
  period_from      date not null,
  period_to        date not null,
  pay_date         date not null,
  status           text not null default 'draft' check (status in ('draft', 'approved', 'paid', 'cancelled')),
  rate_ids         jsonb not null default '{}',
  problems         jsonb not null default '[]',
  worked_out_at    timestamptz,
  accepted_reason  text,
  created_by       uuid not null references public.staff(id),
  created_at       timestamptz not null default now(),
  approved_by      uuid references public.staff(id),
  approved_at      timestamptz,
  cancelled_by     uuid references public.staff(id),
  cancelled_at     timestamptz,
  cancel_reason    text,
  unique (organisation_id, run_no),
  check (period_to >= period_from)
);
create index pay_runs_org_idx on public.pay_runs (organisation_id, pay_date desc);

create table public.pay_run_people (
  run_id            uuid not null references public.pay_runs(id),
  staff_id          uuid not null references public.staff(id),
  organisation_id   uuid not null references public.organisations(id),
  shop_id           uuid references public.shops(id),
  name              text not null,
  included          boolean not null default true,
  skip_reason       text,
  gross_cents       bigint not null default 0,
  annual_cents      bigint not null default 0,            -- bonus and leave paid out: taxed once, not times 12
  commission_cents  bigint not null default 0,
  commission_base   bigint not null default 0,            -- own sales without VAT, less refunds
  commission_carry  bigint not null default 0,            -- refunds still to come off a later run (0 or negative)
  retirement_cents  bigint not null default 0,
  taxable_cents     bigint not null default 0,
  paye_cents        bigint not null default 0,
  uif_base_cents    bigint not null default 0,
  uif_cents         bigint not null default 0,
  uif_employer_cents bigint not null default 0,
  sdl_cents         bigint not null default 0,
  deductions_cents  bigint not null default 0,            -- everything after PAYE and UIF
  net_cents         bigint not null default 0,
  minutes           jsonb not null default '{}',
  tax               jsonb not null default '{}',
  problems          jsonb not null default '[]',
  pay_method        text not null default 'eft',
  paid_at           timestamptz,
  paid_by           uuid references public.staff(id),
  primary key (run_id, staff_id)
);
create index pay_run_people_staff_idx on public.pay_run_people (staff_id);

-- Money owed back or taken off: advances, loans, till shorts, goods, court orders, medical aid, other.
create table public.pay_debts (
  id               uuid primary key default gen_random_uuid(),
  ref              uuid not null unique,
  organisation_id  uuid not null references public.organisations(id),
  staff_id         uuid not null references public.staff(id),
  kind             text not null check (kind in ('advance', 'loan', 'shortage', 'goods', 'court', 'medical', 'other')),
  status           text not null check (status in ('pending', 'active', 'written_off', 'stopped')),
  description      text check (description is null or length(description) <= 200),
  payee            text check (payee is null or length(payee) <= 120),
  amount_cents     bigint check (amount_cents is null or amount_cents between 1 and 1000000000),   -- null = every pay run until stopped
  per_pay_cents    bigint check (per_pay_cents is null or per_pay_cents between 1 and 1000000000), -- null = as much as allowed
  given_on         date not null,
  agreement_on     date,
  cash_up_id       uuid unique references public.cash_ups(id),
  shop_id          uuid references public.shops(id),
  heard_note       text,
  decided_by       uuid references public.staff(id),
  decided_at       timestamptz,
  decision_note    text,
  created_by       uuid references public.staff(id),
  created_at       timestamptz not null default now(),
  check (amount_cents is not null or per_pay_cents is not null)
);
create index pay_debts_staff_idx on public.pay_debts (staff_id);
create index pay_debts_org_idx on public.pay_debts (organisation_id, status);

create table public.pay_run_lines (
  id               uuid primary key default gen_random_uuid(),
  ref              uuid unique,                            -- set on lines typed in by the owner
  run_id           uuid not null references public.pay_runs(id),
  staff_id         uuid not null references public.staff(id),
  organisation_id  uuid not null references public.organisations(id),
  section          text not null check (section in ('earning', 'deduction')),
  code             text not null,
  sars_code        text,
  label            text not null check (length(label) between 2 and 120),
  qty              numeric(10,4),
  unit             text,
  rate_cents       numeric(14,2),
  amount_cents     bigint not null,
  debt_id          uuid references public.pay_debts(id),
  manual           boolean not null default false,
  sort             int not null default 100,
  created_by       uuid references public.staff(id),
  created_at       timestamptz not null default now(),
  foreign key (run_id, staff_id) references public.pay_run_people (run_id, staff_id)
);
create index pay_run_lines_run_idx on public.pay_run_lines (run_id, staff_id);
create index pay_run_lines_debt_idx on public.pay_run_lines (debt_id) where debt_id is not null;

-- The finished payslip, kept exactly as it was.
create table public.payslips (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  run_id           uuid not null references public.pay_runs(id),
  staff_id         uuid not null references public.staff(id),
  slip_no          text not null,
  pay_date         date not null,
  body             jsonb not null,
  created_at       timestamptz not null default now(),
  voided_at        timestamptz,
  unique (run_id, staff_id)
);
create index payslips_staff_idx on public.payslips (staff_id, pay_date desc);

create table public.payslip_emails (
  id               bigint generated always as identity primary key,
  organisation_id  uuid not null references public.organisations(id),
  payslip_id       uuid not null references public.payslips(id),
  sent_to          text not null,
  sent_by          uuid not null references public.staff(id),
  sent_at          timestamptz not null default now(),
  ok               boolean,
  error            text
);
create index payslip_emails_slip_idx on public.payslip_emails (payslip_id);

-- ───────────────────────── A locked run can't be changed ─────────────────────────
create or replace function private.pay_run_locked() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_status text;
begin
  if private.wiping() then return coalesce(new, old); end if;
  if tg_table_name = 'pay_runs' then
    if tg_op = 'DELETE' then raise exception 'Pay runs are never deleted'; end if;
    if old.status <> 'draft' and (to_jsonb(new) - array['status', 'cancelled_by', 'cancelled_at', 'cancel_reason'])
         is distinct from (to_jsonb(old) - array['status', 'cancelled_by', 'cancelled_at', 'cancel_reason']) then
      raise exception 'This pay run is locked. Add a correction to the next one'; end if;
    return new;
  end if;
  if tg_table_name = 'payslips' then
    if tg_op = 'UPDATE' and (to_jsonb(new) - 'voided_at') = (to_jsonb(old) - 'voided_at') and old.voided_at is null then return new; end if;
    raise exception 'A finished payslip can''t be changed';
  end if;
  select status into v_status from public.pay_runs where id = (to_jsonb(coalesce(new, old)) ->> 'run_id')::uuid;
  if v_status = 'draft' then return coalesce(new, old); end if;
  if tg_table_name = 'pay_run_people' and tg_op = 'UPDATE' and v_status in ('approved', 'paid')
     and (to_jsonb(new) - array['paid_at', 'paid_by']) = (to_jsonb(old) - array['paid_at', 'paid_by']) then return new; end if;
  raise exception 'This pay run is locked. Add a correction to the next one';
end $$;
create trigger pay_locked before update or delete on public.pay_runs for each row execute function private.pay_run_locked();
create trigger pay_locked before insert or update or delete on public.pay_run_people for each row execute function private.pay_run_locked();
create trigger pay_locked before insert or update or delete on public.pay_run_lines for each row execute function private.pay_run_locked();
create trigger pay_locked before update or delete on public.payslips for each row execute function private.pay_run_locked();

-- ───────────────────────── Till shorts ─────────────────────────
-- An approved cash-up with cash short becomes a pending item for the owner. Nothing comes off anyone's pay until the owner decides.
create or replace function private.short_to_owner() returns trigger
language plpgsql security definer set search_path = public
as $$
declare c public.cash_ups; s public.staff;
begin
  select * into c from public.cash_ups where id = new.cash_up_id;
  select * into s from public.staff where id = c.staff_id;
  if c.variance_cents < 0 and s.role <> 'owner' and private.org_flag(c.organisation_id, 'payroll_on') then
    insert into public.pay_debts (ref, organisation_id, staff_id, kind, status, description, amount_cents, given_on, cash_up_id, shop_id)
    values (c.id, c.organisation_id, c.staff_id, 'shortage', 'pending', 'Till short: ' || (select name from public.tills where id = c.till_id), -c.variance_cents,
            (c.period_end at time zone private.tz_of(c.shop_id))::date, c.id, c.shop_id)
    on conflict do nothing;
  end if;
  return null;
end $$;
create trigger pay_short_to_owner after insert on public.cash_up_approvals for each row execute function private.short_to_owner();

-- What is still to come off, counting locked runs only.
create or replace function private.debt_left(d public.pay_debts) returns bigint
language sql stable security definer set search_path = public
as $$
  select case when d.amount_cents is null then null else d.amount_cents - coalesce((select sum(l.amount_cents) from public.pay_run_lines l join public.pay_runs r on r.id = l.run_id
    where l.debt_id = d.id and r.status in ('approved', 'paid')), 0) end
$$;

create or replace function private.debt_json(d public.pay_debts) returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('id', d.id, 'staff_id', d.staff_id, 'name', s.full_name, 'kind', d.kind, 'status', case when d.status = 'active' and private.debt_left(d) <= 0 then 'done' else d.status end,
    'description', d.description, 'payee', d.payee, 'amount_cents', d.amount_cents, 'left_cents', private.debt_left(d), 'per_pay_cents', d.per_pay_cents, 'given_on', d.given_on,
    'agreement_on', d.agreement_on, 'heard_note', d.heard_note, 'shop', sh.name, 'till', t.name, 'cash_up_note', c.notes, 'cash_up_at', c.period_end, 'decided_by', b.full_name, 'decided_at', d.decided_at, 'decision_note', d.decision_note)
  from public.staff s left join public.shops sh on sh.id = d.shop_id left join public.cash_ups c on c.id = d.cash_up_id left join public.tills t on t.id = c.till_id left join public.staff b on b.id = d.decided_by
 where s.id = d.staff_id
$$;

create or replace function public.pay_debts_list() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_owner();
begin
  return coalesce((select jsonb_agg(private.debt_json(d) order by (d.status = 'pending') desc, d.created_at desc) from public.pay_debts d where d.organisation_id = me.organisation_id), '[]');
end $$;

create or replace function public.add_pay_debt(p jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); d public.pay_debts; v_kind text := p ->> 'kind'; v_ref uuid := (p ->> 'ref')::uuid;
begin
  if v_ref is null then raise exception 'Missing reference'; end if;
  perform private.pay_lock(me.organisation_id);
  select * into d from public.pay_debts where ref = v_ref and organisation_id = me.organisation_id;
  if d.id is not null then return private.debt_json(d); end if;
  if v_kind is null or v_kind not in ('advance', 'loan', 'goods', 'court', 'medical', 'other') then raise exception 'Choose what this is for'; end if;
  if not exists (select 1 from public.pay_profiles where staff_id = (p ->> 'staff_id')::uuid and organisation_id = me.organisation_id) then raise exception 'Add this person''s pay details first'; end if;
  if v_kind in ('advance', 'loan', 'goods') and coalesce((p ->> 'amount_cents')::bigint, 0) <= 0 then raise exception 'Enter the amount'; end if;
  if v_kind <> 'court' and nullif(p ->> 'agreement_on', '') is null then raise exception 'The law asks for a signed agreement before anything comes off pay. Enter its date'; end if;
  if v_kind = 'goods' and length(trim(coalesce(p ->> 'description', ''))) < 3 then raise exception 'Say what was bought and how many'; end if;
  if v_kind in ('court', 'medical') and length(trim(coalesce(p ->> 'payee', ''))) < 2 then raise exception 'Say who this must be paid to'; end if;
  insert into public.pay_debts (ref, organisation_id, staff_id, kind, status, description, payee, amount_cents, per_pay_cents, given_on, agreement_on, created_by)
  values (v_ref, me.organisation_id, (p ->> 'staff_id')::uuid, v_kind, 'active', nullif(trim(coalesce(p ->> 'description', '')), ''), nullif(trim(coalesce(p ->> 'payee', '')), ''),
          nullif(p ->> 'amount_cents', '')::bigint, nullif(p ->> 'per_pay_cents', '')::bigint, coalesce(nullif(p ->> 'given_on', '')::date, private.today_for(me.id)), nullif(p ->> 'agreement_on', '')::date, me.id) returning * into d;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_DEDUCTION_ADDED', d.staff_id::text, jsonb_build_object('kind', v_kind));
  return private.debt_json(d);
end $$;

-- The owner decides on a till short: 'deduct' (with the legal checks) or 'write_off'.
create or replace function public.decide_short(p_id uuid, p_action text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); d public.pay_debts; v_note text := trim(coalesce(p ->> 'note', ''));
begin
  perform private.pay_lock(me.organisation_id);
  select * into d from public.pay_debts where id = p_id and organisation_id = me.organisation_id and kind = 'shortage' for update;
  if d.id is null then raise exception 'Till short not found'; end if;
  if d.status <> 'pending' then raise exception 'This one was already decided'; end if;
  if length(v_note) < 3 then raise exception 'Give a short reason'; end if;
  if p_action = 'write_off' then
    update public.pay_debts set status = 'written_off', decided_by = me.id, decided_at = now(), decision_note = v_note where id = d.id returning * into d;
  elsif p_action = 'deduct' then
    if nullif(p ->> 'agreement_on', '') is null then raise exception 'Enter the date of the signed agreement'; end if;
    if (p ->> 'agreement_on')::date > private.today_for(me.id) then raise exception 'The agreement can''t be signed in the future'; end if;
    if length(trim(coalesce(p ->> 'heard_note', ''))) < 3 then raise exception 'Write down what they said when you asked them about it'; end if;
    if not coalesce((p ->> 'their_fault')::boolean, false) then raise exception 'You can only deduct a short that was their fault'; end if;
    if not exists (select 1 from public.pay_profiles where staff_id = d.staff_id) then raise exception 'Add this person''s pay details first'; end if;
    update public.pay_debts set status = 'active', agreement_on = (p ->> 'agreement_on')::date, heard_note = left(trim(p ->> 'heard_note'), 300),
      per_pay_cents = nullif(p ->> 'per_pay_cents', '')::bigint, decided_by = me.id, decided_at = now(), decision_note = v_note where id = d.id returning * into d;
  else raise exception 'Choose deduct or write off'; end if;
  perform private.pay_event(me.organisation_id, me.id, case when p_action = 'deduct' then 'SHORT_DEDUCT' else 'SHORT_WRITTEN_OFF' end, d.id::text);
  return private.debt_json(d);
end $$;

create or replace function public.stop_pay_debt(p_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); d public.pay_debts;
begin
  perform private.pay_lock(me.organisation_id);
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a short reason'; end if;
  update public.pay_debts set status = case when kind = 'shortage' then 'written_off' else 'stopped' end, decided_by = me.id, decided_at = now(), decision_note = trim(p_reason)
   where id = p_id and organisation_id = me.organisation_id and status = 'active' returning * into d;
  if d.id is null then raise exception 'This one is not active'; end if;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_DEDUCTION_STOPPED', d.staff_id::text);
  return private.debt_json(d);
end $$;

-- ───────────────────────── Tax ─────────────────────────
-- Tax for a whole year on an income, less the age rebates and medical credits. Cents in, cents out, never below zero.
create or replace function private.year_tax(p_income numeric, p_age int, p_medical int, p_tax jsonb, p_credits jsonb) returns numeric
language sql immutable set search_path = ''
as $$
  select greatest(0,
    coalesce((select (b ->> 1)::numeric + (greatest(p_income, 0) - (b ->> 0)::numeric) * (b ->> 2)::numeric / 100
       from jsonb_array_elements(p_tax -> 'brackets') b where (b ->> 0)::numeric <= greatest(p_income, 0) order by (b ->> 0)::numeric desc limit 1), 0)
    - (p_tax -> 'rebates' ->> 0)::numeric - case when p_age >= 65 then (p_tax -> 'rebates' ->> 1)::numeric else 0 end - case when p_age >= 75 then (p_tax -> 'rebates' ->> 2)::numeric else 0 end
    - 12 * (case when p_medical >= 1 then (p_credits -> 'monthly' ->> 0)::numeric else 0 end + case when p_medical >= 2 then (p_credits -> 'monthly' ->> 1)::numeric else 0 end
            + greatest(0, p_medical - 2) * (p_credits -> 'monthly' ->> 2)::numeric))
$$;

create or replace function private.cycle_count(p_cycle text) returns int
language sql immutable set search_path = ''
as $$ select case p_cycle when 'weekly' then 52 when 'fortnightly' then 26 else 12 end $$;

-- Own sales without VAT, less refunds and late voids, by commission rate. Uses the time a sale reached the server and the rate on the day of the sale.
create or replace function private.commission_lines(p_staff uuid, p_from date, p_to date) returns table (pct numeric, base_cents numeric)
language sql stable security definer set search_path = public
as $$
  with b as (select (p_from::timestamp at time zone z.tz) as a, ((p_to + 1)::timestamp at time zone z.tz) as z, z.tz
               from (select private.tz_of((select shop_id from public.staff where id = p_staff)) as tz) z),
  ev as (
    select l.product_id, s.created_at, (l.line_cents - l.vat_cents)::numeric as c from b join public.sales s on s.staff_id = p_staff and s.created_at >= b.a and s.created_at < b.z
      and (s.status <> 'voided' or s.voided_at >= b.z) join public.sale_lines l on l.sale_id = s.id
    union all
    select l.product_id, s.created_at, -(l.line_cents - l.vat_cents)::numeric from b join public.sales s on s.staff_id = p_staff and s.status = 'voided' and s.voided_at >= b.a and s.voided_at < b.z and s.created_at < b.a
      join public.sale_lines l on l.sale_id = s.id
    union all
    select l.product_id, s.created_at, -(r.amount_cents * (l.line_cents - l.vat_cents)::numeric / nullif(l.line_cents, 0))
      from b join public.refunds f on f.created_at >= b.a and f.created_at < b.z join public.sales s on s.id = f.sale_id and s.staff_id = p_staff
      join public.refund_lines r on r.refund_id = f.id join public.sale_lines l on l.id = r.sale_line_id),
  x as (select ev.c, private.terms_on(p_staff, (ev.created_at at time zone b.tz)::date) as t, p.category_id from ev cross join b join public.products p on p.id = ev.product_id)
  select coalesce(((x.t).category_pcts ->> x.category_id::text)::numeric, (x.t).commission_pct) as pct, sum(x.c) from x where (x.t).id is not null group by 1
$$;

-- ───────────────────────── Working out a run ─────────────────────────
create or replace function private.pay_line(r public.pay_runs, p_staff uuid, p_section text, p_code text, p_sars text, p_label text, p_qty numeric, p_unit text, p_rate numeric, p_amount numeric, p_sort int, p_debt uuid default null)
returns void language sql security definer set search_path = public
as $$
  insert into public.pay_run_lines (run_id, staff_id, organisation_id, section, code, sars_code, label, qty, unit, rate_cents, amount_cents, sort, debt_id)
  select r.id, p_staff, r.organisation_id, p_section, p_code, p_sars, p_label, p_qty, p_unit, p_rate, round(p_amount), p_sort, p_debt where round(p_amount) <> 0
$$;

-- Days a salary is spread over: the run itself, or the whole month, fortnight or week for a final pay.
create or replace function private.salary_base(r public.pay_runs, out a date, out b date)
language sql immutable set search_path = ''
as $$
  select r.period_from, case when r.kind <> 'final' then r.period_to when r.cycle = 'monthly' then (r.period_from + interval '1 month' - interval '1 day')::date
    when r.cycle = 'fortnightly' then r.period_from + 13 else r.period_from + 6 end
$$;

create or replace function private.pay_calc_person(r public.pay_runs, pp public.pay_run_people) returns void
language plpgsql security definer set search_path = public
as $$
declare
  s public.staff; p public.pay_profiles; t public.pay_terms; pv public.pay_private; cfg jsonb; n int := private.cycle_count(r.cycle); x record; d record; v_warn jsonb := '[]';
  v_tax jsonb; v_med jsonb; v_uif jsonb; v_sdl jsonb; v_ns jsonb; v_ret jsonb; v_taxto date; v_ty int;
  v_from date; v_to date; v_min int; v_salary numeric; v_base record;
  v_gross bigint; v_annual bigint; v_comm bigint := 0; v_cbase numeric := 0; v_camt numeric := 0; v_carry bigint := 0; v_ret_cents bigint; v_ret_ok numeric; v_reg numeric; v_annual_eq numeric; v_age int;
  v_paye numeric; v_bonus_tax numeric := 0; v_std boolean; v_ubase numeric; v_ucap numeric; v_used numeric; v_uif_cents bigint := 0; v_hours numeric; v_sdl_cents bigint := 0;
  v_net bigint; v_room bigint; v_take bigint; v_left bigint; v_loss bigint; v_ded bigint := 0; v_short bigint := 0; v_last bigint; v_minutes jsonb; v_adj bigint; v_worked int; v_ot_week numeric; v_yc jsonb; v_bal numeric; v_count int; v_day_avg numeric; v_lp record;
begin
  select * into s from public.staff where id = pp.staff_id;
  select * into p from public.pay_profiles where staff_id = pp.staff_id;
  select * into pv from public.pay_private where staff_id = pp.staff_id;
  cfg := private.org_settings(r.organisation_id);
  delete from public.pay_run_lines where run_id = r.id and staff_id = pp.staff_id and not manual;
  if not pp.included then
    update public.pay_run_people set gross_cents = 0, annual_cents = 0, commission_cents = 0, commission_base = 0, commission_carry = 0, retirement_cents = 0, taxable_cents = 0, paye_cents = 0, uif_base_cents = 0,
      uif_cents = 0, uif_employer_cents = 0, sdl_cents = 0, deductions_cents = 0, net_cents = 0, minutes = '{}', tax = '{}', problems = '[]' where run_id = r.id and staff_id = pp.staff_id;
    return;
  end if;
  v_from := greatest(r.period_from, p.start_date); v_to := least(r.period_to, coalesce(p.end_date, r.period_to));
  t := private.terms_on(pp.staff_id, v_to);
  v_tax := (private.pay_rate('income_tax', r.pay_date)).value; v_med := (private.pay_rate('medical_credits', r.pay_date)).value;
  v_uif := (private.pay_rate('uif', r.pay_date)).value; v_sdl := (private.pay_rate('sdl', r.pay_date)).value;
  v_ns := (private.pay_rate('paye_non_standard', r.pay_date)).value; v_ret := (private.pay_rate('retirement', r.pay_date)).value;
  v_taxto := (v_tax ->> 'to')::date; v_ty := (v_tax ->> 'tax_year')::int;

  if t.id is null then
    update public.pay_run_people set problems = jsonb_build_array(jsonb_build_object('level', 'red', 'text', 'No pay terms yet. Add them under Pay details')) where run_id = r.id and staff_id = pp.staff_id;
    return;
  end if;

  if r.kind <> 'bonus' then
    -- 1. Hours and salary.
    drop table if exists pg_temp.pay_td;
    create temp table pay_td on commit drop as select td.*, (private.terms_on(pp.staff_id, td.day)).basis as basis from private.time_days(pp.staff_id, v_from, v_to) td;

    -- Salary: whole when they worked the whole period, else per normal working day. Unpaid leave comes off here.
    select * into v_base from private.salary_base(r);
    for x in select tt.id, tt.rate_cents, round(tt.rate_cents * 12.0 / n) as per, sum(case when td.normal_day then 1 - case when td.leave_kind is not null and not td.leave_paid then td.leave_minutes::numeric / private.day_minutes(tt) else 0 end else 0 end) as got,
                    (select count(*) from generate_series(v_base.a, v_base.b, interval '1 day') g where extract(isodow from g)::int = any(tt.normal_days)) as of_days, min(td.day) as first_day
               from pay_td td join public.pay_terms tt on tt.id = td.terms_id where tt.basis = 'monthly' group by tt.id order by first_day loop
      perform private.pay_line(r, pp.staff_id, 'earning', 'salary', '3601', 'Salary', case when x.got < x.of_days then x.got end, case when x.got < x.of_days then 'days' end, null, x.per * least(1, x.got / nullif(x.of_days, 0)), 1);
    end loop;

    -- Hours, one line per kind of hour and rate.
    for x in select hourly as rate, basis, sum(ordinary) as ordinary, sum(topup) as topup, sum(overtime) as overtime, sum(holiday_off) as holiday_off, sum(night_hours) as night,
                    sum(case when leave_paid then leave_minutes else 0 end) as leave
               from pay_td where terms_id is not null group by hourly, basis order by hourly loop
      if x.basis <> 'monthly' then
        perform private.pay_line(r, pp.staff_id, 'earning', 'ordinary', '3601', 'Normal hours', x.ordinary / 60.0, 'hours', x.rate, x.ordinary * x.rate / 60.0, 2);
        perform private.pay_line(r, pp.staff_id, 'earning', 'topup', '3601', 'Short shift top-up (4 hours minimum)', x.topup / 60.0, 'hours', x.rate, x.topup * x.rate / 60.0, 3);
        perform private.pay_line(r, pp.staff_id, 'earning', 'holiday_off', '3601', 'Public holiday, not worked', x.holiday_off / 60.0, 'hours', x.rate, x.holiday_off * x.rate / 60.0, 7);
        perform private.pay_line(r, pp.staff_id, 'earning', 'leave', '3601', 'Paid leave', x.leave / 60.0, 'hours', x.rate, x.leave * x.rate / 60.0, 8);
      end if;
      perform private.pay_line(r, pp.staff_id, 'earning', 'overtime', '3607', 'Overtime (1.5 times)', x.overtime / 60.0, 'hours', x.rate * 1.5, x.overtime * x.rate * 1.5 / 60.0, 4);
      perform private.pay_line(r, pp.staff_id, 'earning', 'night', '3601', 'Night allowance (10%)', x.night, 'hours', round(x.rate * 0.1, 2), x.night * x.rate * 0.1, 9);
    end loop;
    -- Sundays: 2 or 1.5 times, and never less than a day's wage. A salary already holds the normal part of a Sunday that is a normal day.
    for x in select hourly as rate, sunday_times - case when basis = 'monthly' and sunday_times = 1.5 then 1 else 0 end as times, sunday_times, sum(sunday) as mins,
                    sum(greatest(0, case when basis = 'monthly' and sunday_times = 1.5 then 0 else private.day_minutes(private.terms_on(pp.staff_id, day)) * hourly / 60.0 - sunday * hourly * sunday_times / 60.0 end)) as short
               from pay_td where sunday > 0 group by 1, 2, 3 order by 3 loop
      perform private.pay_line(r, pp.staff_id, 'earning', 'sunday', '3601', format('Sunday hours (%s times)', trim(trailing '.' from trim(trailing '0' from x.sunday_times::text))) || case when x.times < 1 then ', extra part' else '' end,
        x.mins / 60.0, 'hours', x.rate * x.times, x.mins * x.rate * x.times / 60.0, 5);
      perform private.pay_line(r, pp.staff_id, 'earning', 'sunday_min', '3601', 'Sunday top-up to a day''s wage', null, null, null, x.short, 5);
    end loop;
    -- Public holidays worked. Normal day: at least double the day's wage (or double the hours if that is more). Other day: a day's wage plus the hours.
    for x in select day, hourly as rate, holiday as mins, holiday_normal, basis, private.day_minutes(private.terms_on(pp.staff_id, day)) as len from pay_td where holiday > 0 order by day loop
      if x.holiday_normal then
        perform private.pay_line(r, pp.staff_id, 'earning', 'holiday', '3601', 'Worked on a public holiday' || case when x.basis = 'monthly' then ', extra part' else '' end, x.mins / 60.0, 'hours',
          null, 2 * greatest(x.len, x.mins) * x.rate / 60.0 - case when x.basis = 'monthly' then x.len * x.rate / 60.0 else 0 end, 6);
      else
        perform private.pay_line(r, pp.staff_id, 'earning', 'holiday', '3601', 'Worked on a public holiday (day off)', x.mins / 60.0, 'hours', null, (x.len + x.mins) * x.rate / 60.0, 6);
      end if;
    end loop;

    -- 2. Commission.
    if (cfg ->> 'commission_on')::boolean then
      select coalesce(sum(commission_carry), 0) into v_carry from public.pay_run_people q where q.staff_id = pp.staff_id
         and q.run_id = (select rr.id from public.pay_runs rr join public.pay_run_people qq on qq.run_id = rr.id and qq.staff_id = pp.staff_id and qq.included
                          where rr.status in ('approved', 'paid') and rr.kind <> 'bonus' and rr.period_to < r.period_from order by rr.period_to desc limit 1);
      for x in select pct, base_cents from private.commission_lines(pp.staff_id, v_from, v_to) where pct > 0 order by pct loop
        v_cbase := v_cbase + x.base_cents; v_camt := v_camt + round(x.base_cents * x.pct / 100);
      end loop;
      v_camt := v_camt + v_carry;
      v_carry := least(0, v_camt);
      if v_camt > 0 then
        select count(*), max(pct) into v_count, v_take from private.commission_lines(pp.staff_id, v_from, v_to) where pct > 0;
        perform private.pay_line(r, pp.staff_id, 'earning', 'commission', '3606',
          format('Commission on sales of R %s (without VAT)', trim(to_char(v_cbase / 100.0, '999G999G990D00'))), null, null, null, v_camt, 10);
      end if;
      -- Leave is paid at what they normally earn: add the average commission a day of the last 13 weeks.
      select count(*) filter (where leave_paid) as days, sum(case when leave_paid then leave_minutes::numeric / nullif(private.day_minutes(private.terms_on(pp.staff_id, day)), 0) else 0 end) as part into v_lp from pay_td;
      if v_lp.days > 0 then
        select sum(q.commission_cents)::numeric / nullif(sum((select count(*) from generate_series(rr.period_from, rr.period_to, interval '1 day') g where extract(isodow from g)::int = any(t.normal_days))), 0) into v_day_avg
          from public.pay_run_people q join public.pay_runs rr on rr.id = q.run_id where q.staff_id = pp.staff_id and q.included and rr.kind = 'regular' and rr.status in ('approved', 'paid') and rr.period_to < r.period_from and rr.period_to >= r.period_from - 91;
        perform private.pay_line(r, pp.staff_id, 'earning', 'leave_average', '3601', 'Paid leave, average commission', v_lp.part, 'days', round(v_day_avg, 2), v_day_avg * v_lp.part, 8);
      end if;
    end if;
    if r.kind = 'final' then
      v_bal := greatest(0, coalesce(private.leave_balance(pp.staff_id, 'annual', v_to), 0));
      perform private.pay_line(r, pp.staff_id, 'earning', 'leave_out', '3605', 'Annual leave not taken', v_bal, 'days', round(private.day_minutes(t) * private.hourly_cents(t, v_to) / 60.0), v_bal * round(private.day_minutes(t) * private.hourly_cents(t, v_to) / 60.0), 12);
    end if;

    select jsonb_build_object('worked', sum(worked), 'ordinary', sum(ordinary + topup), 'overtime', sum(overtime), 'sunday', sum(sunday), 'holiday', sum(holiday), 'holiday_off', sum(holiday_off), 'night_hours', sum(night_hours),
      'leave', sum(leave_minutes)), sum(worked) into v_minutes, v_worked from pay_td;
    select max(w) / 60.0 into v_ot_week from (select sum(over_limit) as w from pay_td group by date_trunc('week', day::timestamp)) q;

    -- 3. Checks on hours and the minimum wage.
    if exists (select 1 from public.time_entries e where e.staff_id = pp.staff_id and e.status in ('open', 'missing') and private.shift_day(e.clock_in, null, private.tz_of(e.shop_id)) between v_from and v_to) then
      v_warn := v_warn || jsonb_build_object('level', 'red', 'text', 'A shift has no clock-out. Fix it on Timesheets'); end if;
    select count(*) into v_count from pay_td td where td.worked > 0 and not exists (select 1 from public.timesheet_days a where a.staff_id = pp.staff_id and a.day = td.day);
    if v_count > 0 then v_warn := v_warn || jsonb_build_object('level', 'red', 'text', format('%s day%s of hours not approved yet', v_count, case when v_count = 1 then '' else 's' end)); end if;
    if t.basis <> 'monthly' and coalesce(v_worked, 0) = 0 then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'No hours in this period'); end if;
    select td.day, td.hourly, private.min_wage(private.terms_on(pp.staff_id, td.day), td.day) as least_pay into x from pay_td td where td.terms_id is not null and (td.worked > 0 or td.normal_day)
      and td.hourly < private.min_wage(private.terms_on(pp.staff_id, td.day), td.day) order by td.day limit 1;
    if found then v_warn := v_warn || jsonb_build_object('level', 'red', 'text', format('Below the minimum wage: R %s an hour, the least for this job is R %s', to_char(x.hourly / 100.0, 'FM99990.00'), to_char(x.least_pay / 100.0, 'FM99990.00'))); end if;
    if exists (select 1 from pay_td where terms_id is null and (worked > 0 or day = v_from)) then v_warn := v_warn || jsonb_build_object('level', 'red', 'text', 'Pay terms start after this period does. Add terms from ' || to_char(v_from, 'FMDD Mon YYYY')); end if;
    if coalesce(v_ot_week, 0) > 10 then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'More than 10 hours of overtime in a week'); end if;
    if coalesce((v_minutes ->> 'overtime')::int, 0) > 0 and not p.overtime_agreed then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'Overtime without a signed overtime agreement'); end if;
    if v_camt > 0 and not p.commission_agreed then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'Commission without a signed commission agreement'); end if;
    for x in select k, private.leave_balance(pp.staff_id, k, v_to) as left_days from unnest(array['annual', 'sick', 'family']) k loop
      if x.left_days < 0 then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', format('%s leave is below zero (%s days)', initcap(x.k), x.left_days)); end if;
    end loop;
  end if;

  -- 4. Totals of everything earned, typed-in lines included.
  select coalesce(sum(amount_cents), 0), coalesce(sum(amount_cents) filter (where sars_code = '3605'), 0), coalesce(sum(amount_cents) filter (where sars_code = '3606'), 0)
    into v_gross, v_annual, v_comm from public.pay_run_lines where run_id = r.id and staff_id = pp.staff_id and section = 'earning';

  -- 5. Retirement fund: comes off before tax, up to the legal share.
  v_ret_cents := case when r.kind = 'bonus' then 0 else least(p.retirement_cents, greatest(0, v_gross)) end;
  v_ret_ok := least(v_ret_cents, greatest(0, v_gross) * (v_ret ->> 'pct')::numeric / 100, (v_ret ->> 'yearly_cents')::numeric / n);
  v_reg := greatest(0, v_gross - v_annual - v_ret_ok);

  -- 6. PAYE. Age is the age on the last day of the tax year.
  v_age := coalesce(extract(year from age(v_taxto + 1, p.birth_date))::int, 0);
  v_std := t.hours_week >= (v_ns ->> 'hours')::numeric or p.single_employer
           or (private.day_minutes(t) >= (v_ns ->> 'day_hours')::numeric * 60 and private.day_minutes(t) * private.hourly_cents(t, v_to) / 60.0 < (v_ns ->> 'day_pay_cents')::numeric);
  if v_std then
    v_annual_eq := v_reg * n;
    -- A bonus run on its own is taxed on top of their last normal pay.
    if r.kind = 'bonus' then
      select q.taxable_cents * n into v_annual_eq from public.pay_run_people q join public.pay_runs rr on rr.id = q.run_id where q.staff_id = pp.staff_id and q.included and rr.kind = 'regular' and rr.status in ('approved', 'paid')
        and rr.id <> r.id order by rr.pay_date desc limit 1;
      if v_annual_eq is null then
        v_annual_eq := case when t.basis = 'monthly' then t.rate_cents * 12 else private.hourly_cents(t, v_to) * t.hours_week * 52 end;
        v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'No earlier pay run, so the bonus tax uses their normal wage');
      end if;
      v_paye := round(private.year_tax(v_annual_eq + v_reg * n, v_age, p.medical_members, v_tax, v_med) / n) - round(private.year_tax(v_annual_eq, v_age, p.medical_members, v_tax, v_med) / n);
    else v_paye := round(private.year_tax(v_annual_eq, v_age, p.medical_members, v_tax, v_med) / n); end if;
    if v_annual > 0 then v_bonus_tax := round(private.year_tax(v_annual_eq + v_annual, v_age, p.medical_members, v_tax, v_med) - private.year_tax(v_annual_eq, v_age, p.medical_members, v_tax, v_med)); end if;
    v_paye := v_paye + v_bonus_tax;
  else
    v_paye := round((v_reg + greatest(0, v_annual)) * (v_ns ->> 'pct')::numeric / 100);
  end if;

  -- 7. UIF: not on commission, up to the monthly cap, counting other runs paid in the same month. Nothing under 24 hours a month.
  v_hours := case when t.basis = 'monthly' or r.kind = 'bonus' then t.hours_week * 52 / 12 else coalesce(v_worked, 0) / 60.0 * n / 12 end;
  if r.kind = 'final' then v_hours := greatest(v_hours, t.hours_week * 52 / 12); end if;
  v_ubase := 0;
  if v_hours >= (v_uif ->> 'min_hours')::numeric or (coalesce(v_worked, 0) = 0 and t.hours_week * 52 / 12 >= (v_uif ->> 'min_hours')::numeric) then
    select coalesce(sum(q.uif_base_cents), 0) into v_used from public.pay_run_people q join public.pay_runs rr on rr.id = q.run_id
     where q.staff_id = pp.staff_id and q.included and rr.id <> r.id and rr.status in ('approved', 'paid') and date_trunc('month', rr.pay_date) = date_trunc('month', r.pay_date);
    v_ucap := (v_uif ->> 'cap_cents')::numeric;
    v_ubase := least(greatest(0, v_gross - v_comm), case when r.kind = 'bonus' or n = 12 then greatest(0, v_ucap - v_used) else round(v_ucap * 12 / n) end);
  end if;
  v_uif_cents := round(v_ubase * (v_uif ->> 'pct')::numeric / 100);
  if (cfg ->> 'sdl_on')::boolean then v_sdl_cents := round(greatest(0, v_gross - v_ret_ok) * (v_sdl ->> 'pct')::numeric / 100); end if;

  select coalesce(sum(amount_cents), 0) into v_adj from public.pay_run_lines where run_id = r.id and staff_id = pp.staff_id and section = 'deduction' and code = 'paye_adjust';
  perform private.pay_line(r, pp.staff_id, 'deduction', 'paye', '4102', 'PAYE (income tax)', null, null, null, v_paye, 20);
  perform private.pay_line(r, pp.staff_id, 'deduction', 'uif', '4141', 'UIF (1%)', null, null, null, v_uif_cents, 21);
  v_net := v_gross - v_paye - v_adj - v_uif_cents;
  if v_ret_cents > 0 then
    v_take := least(v_ret_cents, greatest(0, v_net));
    perform private.pay_line(r, pp.staff_id, 'deduction', 'retirement', case p.retirement_fund when 'pension' then '4001' when 'annuity' then '4006' else '4003' end, 'Retirement fund', null, null, null, v_take, 23);
    v_ded := v_ded + v_take; v_net := v_net - v_take;
  end if;
  select v_net - coalesce(sum(amount_cents), 0), v_ded + coalesce(sum(amount_cents), 0) into v_net, v_ded from public.pay_run_lines where run_id = r.id and staff_id = pp.staff_id and section = 'deduction' and manual and code <> 'paye_adjust';

  -- 8. Money to come off, most important first. Till shorts never take more than a quarter of the pay. What doesn't fit stays owing.
  if r.kind <> 'bonus' then
    v_loss := floor(greatest(0, v_gross) * 0.25);
    for d in select dd.*, private.debt_left(dd) as owing from public.pay_debts dd where dd.staff_id = pp.staff_id and dd.status = 'active' and dd.given_on <= greatest(r.period_to, r.pay_date)
              order by array_position(array['court', 'medical', 'shortage', 'goods', 'advance', 'loan', 'other'], dd.kind), dd.given_on, dd.created_at loop
      v_left := coalesce(d.owing, d.per_pay_cents);
      if r.kind <> 'final' then v_left := least(v_left, coalesce(d.per_pay_cents, v_left)); end if;
      continue when v_left <= 0;
      v_room := greatest(0, v_net);
      if d.kind = 'shortage' then v_room := least(v_room, v_loss - v_short); end if;
      v_take := least(v_left, v_room);
      perform private.pay_line(r, pp.staff_id, 'deduction', d.kind, case when d.kind = 'medical' then '4005' end,
        case d.kind when 'advance' then 'Advance repayment' when 'loan' then 'Loan repayment' when 'shortage' then 'Till short' when 'goods' then 'Goods bought' when 'court' then 'Court order' when 'medical' then 'Medical aid' else 'Other' end
          || case when d.description is not null and d.kind <> 'shortage' then ': ' || left(d.description, 60) when d.kind = 'shortage' then ' ' || to_char(d.given_on, 'FMDD Mon') else '' end, null, null, null, v_take, 24, d.id);
      v_net := v_net - v_take; v_ded := v_ded + v_take;
      if d.kind = 'shortage' then v_short := v_short + v_take; end if;
      if v_take < v_left then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', case when d.kind = 'shortage' then 'Till short is over the 25% limit, so the rest carries over' else 'Not everything owed fits in this pay. The rest carries over' end); end if;
    end loop;
  end if;

  -- 9. Checks on the person.
  if v_net < 0 then v_warn := v_warn || jsonb_build_object('level', 'red', 'text', 'More comes off than they earned. Take a line out'); end if;
  if v_gross < 0 then v_warn := v_warn || jsonb_build_object('level', 'red', 'text', 'Pay is below zero'); end if;
  if p.pay_method = 'eft' and pv.bank_last4 is null then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'No bank details'); end if;
  if pv.tax_last4 is null then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'No tax number'); end if;
  if pv.id_last4 is null then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'No ID or passport number'); end if;
  if p.birth_date is null then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', 'No date of birth, so tax is worked out for someone under 65'); end if;
  if r.kind = 'regular' then
    select q.gross_cents into v_last from public.pay_run_people q join public.pay_runs rr on rr.id = q.run_id where q.staff_id = pp.staff_id and q.included and rr.kind = 'regular' and rr.status in ('approved', 'paid') and rr.period_to < r.period_from
     order by rr.period_to desc limit 1;
    if v_last > 0 and abs(v_gross - v_last) > v_last * 0.25 then v_warn := v_warn || jsonb_build_object('level', 'amber', 'text', format('Pay is %s%% %s than last time', round(abs(v_gross - v_last) * 100.0 / v_last), case when v_gross > v_last then 'higher' else 'lower' end)); end if;
    -- Last pay of the tax year: compare the tax taken with the tax due on what was really paid.
    if v_std and r.pay_date <= v_taxto and r.pay_date + (case r.cycle when 'monthly' then 28 when 'fortnightly' then 14 else 7 end) > v_taxto then
      select count(*) filter (where rr.kind = 'regular') + 1 as runs, coalesce(sum(q.taxable_cents), 0) + v_reg as reg, coalesce(sum(q.annual_cents), 0) + v_annual as ann, coalesce(sum(q.paye_cents), 0) + v_paye + v_adj as taken into x
        from public.pay_run_people q join public.pay_runs rr on rr.id = q.run_id where q.staff_id = pp.staff_id and q.included and rr.id <> r.id and rr.status in ('approved', 'paid') and rr.pay_date > v_taxto - interval '1 year' and rr.pay_date <= v_taxto;
      v_annual_eq := x.reg * n / least(n, x.runs);
      v_yc := jsonb_build_object('runs', x.runs, 'taken_cents', x.taken, 'due_cents', round(private.year_tax(v_annual_eq, v_age, p.medical_members, v_tax, v_med) * least(n, x.runs) / n
        + private.year_tax(v_annual_eq + x.ann, v_age, p.medical_members, v_tax, v_med) - private.year_tax(v_annual_eq, v_age, p.medical_members, v_tax, v_med)));
    end if;
  end if;

  update public.pay_run_people set gross_cents = v_gross, annual_cents = v_annual, commission_cents = v_comm, commission_base = round(v_cbase), commission_carry = v_carry, retirement_cents = v_ret_cents, taxable_cents = round(v_reg),
    paye_cents = v_paye + v_adj, uif_base_cents = v_ubase, uif_cents = v_uif_cents, uif_employer_cents = v_uif_cents, sdl_cents = v_sdl_cents, deductions_cents = v_ded, net_cents = v_net, minutes = coalesce(v_minutes, '{}'),
    tax = jsonb_strip_nulls(jsonb_build_object('tax_year', v_ty, 'flat', not v_std, 'bonus_tax_cents', v_bonus_tax, 'allowed_retirement_cents', round(v_ret_ok), 'year_check', v_yc)), problems = v_warn,
    pay_method = p.pay_method, name = coalesce(p.legal_name, s.full_name), shop_id = s.shop_id
   where run_id = r.id and staff_id = pp.staff_id;
end $$;

create or replace function private.pay_calc(p_run uuid) returns public.pay_runs
language plpgsql security definer set search_path = public
as $$
declare r public.pay_runs; pp public.pay_run_people; v_tax public.payroll_rates; v_ids jsonb; v_prob jsonb := '[]'; v_year numeric;
begin
  select * into r from public.pay_runs where id = p_run for update;
  if r.status <> 'draft' then raise exception 'This pay run is locked. Add a correction to the next one'; end if;
  perform private.close_forgotten();
  v_tax := private.pay_rate('income_tax', r.pay_date);
  if v_tax.id is null or r.pay_date > (v_tax.value ->> 'to')::date then
    v_prob := v_prob || jsonb_build_object('level', 'red', 'text', 'The new tax rates aren''t loaded yet. KingFisher loads them for every shop');
  end if;
  select jsonb_object_agg(k, (private.pay_rate(k, case when k in ('minimum_wage', 'retail_wages') then r.period_to else r.pay_date end)).id) into v_ids
    from unnest(array['income_tax', 'medical_credits', 'uif', 'sdl', 'minimum_wage', 'retail_wages', 'bcea_threshold', 'paye_non_standard', 'retirement']) k;
  if (private.pay_rate('minimum_wage', r.period_to)).effective_from < make_date(extract(year from r.period_to - interval '2 months')::int, 3, 1) then
    v_prob := v_prob || jsonb_build_object('level', 'amber', 'text', 'The new minimum wage isn''t loaded yet, so last year''s is used'); end if;
  if r.kind = 'regular' and r.period_to >= private.today_for(r.created_by) then v_prob := v_prob || jsonb_build_object('level', 'amber', 'text', 'This period isn''t finished yet. Hours still to come won''t be in it'); end if;
  for pp in select * from public.pay_run_people where run_id = p_run order by name loop perform private.pay_calc_person(r, pp); end loop;
  if not exists (select 1 from public.pay_run_people where run_id = p_run and included) then v_prob := v_prob || jsonb_build_object('level', 'red', 'text', 'Nobody is in this pay run'); end if;
  if not (private.org_settings(r.organisation_id) ->> 'sdl_on')::boolean and r.kind = 'regular' then
    select sum(gross_cents) * private.cycle_count(r.cycle) into v_year from public.pay_run_people where run_id = p_run and included;
    if v_year > ((private.pay_rate('sdl', r.pay_date)).value ->> 'over_cents')::numeric then
      v_prob := v_prob || jsonb_build_object('level', 'amber', 'text', 'Your wages are heading past R500 000 a year. Ask your accountant about SDL, then switch it on under Payroll settings'); end if;
  end if;
  update public.pay_runs set rate_ids = coalesce(v_ids, '{}'), problems = v_prob, worked_out_at = clock_timestamp() where id = p_run returning * into r;
  return r;
end $$;

-- ───────────────────────── Pay run actions (owner) ─────────────────────────
create or replace function private.run_for(p_run uuid, p_draft boolean) returns public.pay_runs
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs;
begin
  perform private.pay_lock(me.organisation_id);
  select * into r from public.pay_runs where id = p_run and organisation_id = me.organisation_id for update;
  if r.id is null then raise exception 'Pay run not found'; end if;
  if p_draft and r.status <> 'draft' then raise exception 'This pay run is locked. Add a correction to the next one'; end if;
  return r;
end $$;

create or replace function private.run_json(r public.pay_runs) returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('id', r.id, 'run_no', r.run_no, 'kind', r.kind, 'cycle', r.cycle, 'from', r.period_from, 'to', r.period_to, 'pay_date', r.pay_date, 'status', r.status, 'problems', r.problems,
    'worked_out_at', r.worked_out_at, 'accepted_reason', r.accepted_reason, 'approved_at', r.approved_at, 'approved_by', (select full_name from public.staff where id = r.approved_by), 'cancel_reason', r.cancel_reason,
    'totals', (select jsonb_build_object('people', count(*), 'paid', count(paid_at), 'gross', coalesce(sum(gross_cents), 0), 'paye', coalesce(sum(paye_cents), 0), 'uif', coalesce(sum(uif_cents), 0), 'uif_employer', coalesce(sum(uif_employer_cents), 0),
        'sdl', coalesce(sum(sdl_cents), 0), 'deductions', coalesce(sum(deductions_cents), 0), 'net', coalesce(sum(net_cents), 0), 'cost', coalesce(sum(gross_cents + uif_employer_cents + sdl_cents), 0))
       from public.pay_run_people where run_id = r.id and included))
$$;

create or replace function public.pay_run(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs;
begin
  select * into r from public.pay_runs where id = p_id and organisation_id = me.organisation_id;
  if r.id is null then raise exception 'Pay run not found'; end if;
  return private.run_json(r) || jsonb_build_object('people', coalesce((select jsonb_agg(jsonb_build_object('staff_id', p.staff_id, 'name', p.name, 'shop', sh.name, 'job', f.job_title, 'included', p.included, 'skip_reason', p.skip_reason,
      'gross', p.gross_cents, 'paye', p.paye_cents, 'uif', p.uif_cents, 'uif_employer', p.uif_employer_cents, 'sdl', p.sdl_cents, 'deductions', p.deductions_cents, 'net', p.net_cents, 'minutes', p.minutes, 'tax', p.tax, 'problems', p.problems,
      'pay_method', p.pay_method, 'paid_at', p.paid_at, 'slip_id', ps.id, 'email', f.payslip_email,
      'emailed_at', (select max(e.sent_at) from public.payslip_emails e where e.payslip_id = ps.id and e.ok),
      'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'section', l.section, 'code', l.code, 'label', l.label, 'qty', l.qty, 'unit', l.unit, 'rate', l.rate_cents, 'amount', l.amount_cents, 'manual', l.manual) order by l.section desc, l.sort, l.created_at, l.label)
                  from public.pay_run_lines l where l.run_id = r.id and l.staff_id = p.staff_id), '[]')) order by p.name)
    from public.pay_run_people p left join public.shops sh on sh.id = p.shop_id left join public.pay_profiles f on f.staff_id = p.staff_id left join public.payslips ps on ps.run_id = p.run_id and ps.staff_id = p.staff_id and ps.voided_at is null where p.run_id = r.id), '[]'));
end $$;

-- p: { ref, kind, from, to, pay_date, staff_ids? }. Regular runs take everyone on payroll; bonus and final runs take the people you choose.
create or replace function public.start_pay_run(p jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs; v_kind text := coalesce(p ->> 'kind', 'regular'); v_ref uuid := (p ->> 'ref')::uuid; v_cycle text; a date := (p ->> 'from')::date; b date := (p ->> 'to')::date; v_pay date := (p ->> 'pay_date')::date;
  v_staff uuid[]; f public.pay_profiles; v_len int;
begin
  if v_ref is null then raise exception 'Missing reference'; end if;
  perform private.pay_lock(me.organisation_id);
  select * into r from public.pay_runs where ref = v_ref and organisation_id = me.organisation_id;
  if r.id is not null then return private.run_json(r); end if;
  v_cycle := private.org_settings(me.organisation_id) ->> 'pay_cycle';
  select coalesce(array_agg(distinct x::uuid), '{}') into v_staff from jsonb_array_elements_text(coalesce(p -> 'staff_ids', '[]')) x;
  if exists (select 1 from public.pay_runs where organisation_id = me.organisation_id and status = 'draft') then raise exception 'There is already an open pay run. Finish it or cancel it first'; end if;
  if v_pay is null then raise exception 'Choose the pay day'; end if;
  if v_kind = 'bonus' then
    a := coalesce(a, v_pay); b := coalesce(b, v_pay);
    if cardinality(v_staff) = 0 then raise exception 'Choose who gets the bonus'; end if;
  elsif v_kind = 'final' then
    if cardinality(v_staff) <> 1 then raise exception 'Choose the person who is leaving'; end if;
    select * into f from public.pay_profiles where staff_id = v_staff[1] and organisation_id = me.organisation_id;
    if f.end_date is null then raise exception 'Enter their last day under Pay details first'; end if;
    b := f.end_date;
    a := greatest(f.start_date, coalesce((select max(q.period_to) + 1 from public.pay_runs q join public.pay_run_people w on w.run_id = q.id where w.staff_id = v_staff[1] and w.included and q.kind <> 'bonus' and q.status in ('approved', 'paid')),
         case when v_cycle = 'monthly' then date_trunc('month', b::timestamp)::date else date_trunc('week', b::timestamp)::date end));
    if a > b then raise exception 'This person is already paid up to their last day'; end if;
    if b - a > 45 then a := case when v_cycle = 'monthly' then date_trunc('month', b::timestamp)::date else date_trunc('week', b::timestamp)::date end; end if;
  elsif v_kind = 'regular' then
    if a is null or b is null then raise exception 'Choose the period'; end if;
    v_len := b - a + 1;
    if (v_cycle = 'weekly' and v_len <> 7) or (v_cycle = 'fortnightly' and v_len <> 14) or (v_cycle = 'monthly' and v_len not between 27 and 32) then
      raise exception 'You pay %, so the period must be %', v_cycle, case v_cycle when 'weekly' then '7 days' when 'fortnightly' then '14 days' else 'about a month' end; end if;
    if exists (select 1 from public.pay_runs where organisation_id = me.organisation_id and kind = 'regular' and status in ('approved', 'paid') and period_from <= b and period_to >= a) then raise exception 'Some of these days were already paid in another run'; end if;
  else raise exception 'Unknown kind of pay run'; end if;
  if b < a then raise exception 'The period ends before it starts'; end if;
  if v_pay not between a - 31 and b + 62 then raise exception 'The pay day is too far from the period'; end if;

  insert into public.pay_runs (ref, organisation_id, run_no, kind, cycle, period_from, period_to, pay_date, created_by)
  values (v_ref, me.organisation_id, 'PAY-' || to_char(v_pay, 'YYYY') || '-' || lpad((1 + (select count(*) from public.pay_runs where organisation_id = me.organisation_id and run_no like 'PAY-' || to_char(v_pay, 'YYYY') || '-%'))::text, 3, '0'),
          v_kind, v_cycle, a, b, v_pay, me.id) returning * into r;
  insert into public.pay_run_people (run_id, staff_id, organisation_id, shop_id, name)
  select r.id, s.id, me.organisation_id, s.shop_id, coalesce(f2.legal_name, s.full_name) from public.pay_profiles f2 join public.staff s on s.id = f2.staff_id
   where f2.organisation_id = me.organisation_id and f2.on_payroll and f2.start_date <= b and (f2.end_date is null or f2.end_date >= a or v_kind = 'bonus')
     and (v_kind = 'regular' or s.id = any(v_staff))
     -- Anyone with a final pay for these days is done.
     and (v_kind <> 'regular' or not exists (select 1 from public.pay_runs q join public.pay_run_people w on w.run_id = q.id where w.staff_id = s.id and w.included and q.kind = 'final' and q.status in ('approved', 'paid') and q.period_to >= a));
  if not found then raise exception 'Nobody is on payroll for this period yet. Add pay details first'; end if;
  r := private.pay_calc(r.id);
  perform private.pay_event(me.organisation_id, me.id, 'PAY_RUN_STARTED', r.run_no);
  return private.run_json(r);
end $$;

create or replace function public.rework_pay_run(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public
as $$ declare r public.pay_runs := private.run_for(p_id, true); begin perform private.pay_calc(r.id); return public.pay_run(r.id); end $$;

create or replace function public.set_run_person(p_id uuid, p_staff_id uuid, p_included boolean, p_reason text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r public.pay_runs := private.run_for(p_id, true);
begin
  if not p_included and length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why this person is left out'; end if;
  update public.pay_run_people set included = p_included, skip_reason = case when p_included then null else trim(p_reason) end where run_id = r.id and staff_id = p_staff_id;
  if not found then raise exception 'Person not found'; end if;
  perform private.pay_calc(r.id);
  return public.pay_run(r.id);
end $$;

-- Lines typed in by the owner. Money in: bonus, commission, allowance, notice, correction. Money out: deduction, paye_adjust.
create or replace function public.add_pay_line(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r public.pay_runs := private.run_for(p_id, true); v_code text := p ->> 'code'; v_amt bigint := (p ->> 'amount_cents')::bigint; v_sars text; v_ref uuid := (p ->> 'ref')::uuid; v_label text := trim(coalesce(p ->> 'label', ''));
begin
  if v_ref is null then raise exception 'Missing reference'; end if;
  if exists (select 1 from public.pay_run_lines where ref = v_ref) then return public.pay_run(r.id); end if;
  if v_code is null or v_code not in ('bonus', 'commission', 'allowance', 'notice', 'correction', 'deduction', 'paye_adjust') then raise exception 'Choose what this line is'; end if;
  if v_amt is null or v_amt = 0 or abs(v_amt) > 100000000 then raise exception 'Enter an amount'; end if;
  if v_amt < 0 and v_code not in ('correction', 'paye_adjust') then raise exception 'The amount must be more than zero'; end if;
  if v_code in ('deduction', 'correction') and length(v_label) < 3 then raise exception 'Say what this is for'; end if;
  if v_code = 'deduction' and nullif(p ->> 'agreement_on', '') is null then raise exception 'The law asks for a signed agreement before anything comes off pay. Enter its date'; end if;
  if not exists (select 1 from public.pay_run_people where run_id = r.id and staff_id = (p ->> 'staff_id')::uuid and included) then raise exception 'This person isn''t in the run'; end if;
  v_sars := case v_code when 'bonus' then '3605' when 'commission' then '3606' when 'allowance' then '3713' when 'paye_adjust' then '4102' when 'deduction' then null else '3601' end;
  insert into public.pay_run_lines (ref, run_id, staff_id, organisation_id, section, code, sars_code, label, amount_cents, manual, sort, created_by)
  values (v_ref, r.id, (p ->> 'staff_id')::uuid, r.organisation_id, case when v_code in ('deduction', 'paye_adjust') then 'deduction' else 'earning' end, v_code, v_sars,
          left(case when length(v_label) >= 3 then v_label else case v_code when 'bonus' then 'Bonus' when 'commission' then 'Commission' when 'allowance' then 'Allowance' when 'notice' then 'Notice pay' else 'Tax year check' end end, 120)
            || case when v_code = 'deduction' then ' (agreed ' || to_char((p ->> 'agreement_on')::date, 'FMDD Mon YYYY') || ')' else '' end,
          v_amt, true, case when v_code in ('deduction', 'paye_adjust') then 22 else 11 end, (public.current_staff()).id);
  perform private.pay_calc(r.id);
  return public.pay_run(r.id);
end $$;

create or replace function public.remove_pay_line(p_line_id uuid) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r public.pay_runs; v_run uuid;
begin
  select run_id into v_run from public.pay_run_lines where id = p_line_id and manual;
  if v_run is null then raise exception 'Line not found'; end if;
  r := private.run_for(v_run, true);
  delete from public.pay_run_lines where id = p_line_id and run_id = r.id;
  perform private.pay_calc(r.id);
  return public.pay_run(r.id);
end $$;

-- ───────────────────────── Payslips ─────────────────────────
create or replace function private.tax_year(d date) returns int
language sql immutable set search_path = ''
as $$ select extract(year from d)::int + case when extract(month from d) >= 3 then 1 else 0 end $$;

create or replace function private.slip_body(r public.pay_runs, p public.pay_run_people) returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('slip_no', r.run_no || '-' || s.staff_code, 'run_no', r.run_no, 'kind', r.kind, 'from', r.period_from, 'to', r.period_to, 'pay_date', r.pay_date,
    'employer', jsonb_build_object('name', coalesce(sh.legal_name, o.name), 'trading', coalesce(sh.name, o.name), 'address', coalesce(sh.address, (select address from public.shops where organisation_id = o.id and archived_at is null order by created_at limit 1)), 'paye_ref', cfg ->> 'paye_ref', 'uif_ref', cfg ->> 'uif_ref'),
    'employee', jsonb_build_object('name', p.name, 'staff_code', s.staff_code, 'job', coalesce(f.job_title, initcap(s.role::text)), 'address', f.address, 'start_date', f.start_date, 'end_date', f.end_date, 'id_last4', pv.id_last4, 'tax_last4', pv.tax_last4),
    'basis', t.basis, 'rate_cents', t.rate_cents, 'hourly_cents', private.hourly_cents(t, least(r.period_to, coalesce(f.end_date, r.period_to))), 'overtime_cents', round(private.hourly_cents(t, least(r.period_to, coalesce(f.end_date, r.period_to))) * 1.5),
    'minutes', p.minutes,
    'lines', coalesce((select jsonb_agg(jsonb_build_object('section', l.section, 'code', l.code, 'label', l.label, 'qty', l.qty, 'unit', l.unit, 'rate', l.rate_cents, 'amount', l.amount_cents) order by l.section desc, l.sort, l.created_at, l.label) from public.pay_run_lines l where l.run_id = r.id and l.staff_id = p.staff_id), '[]'),
    'gross', p.gross_cents, 'paye', p.paye_cents, 'uif', p.uif_cents, 'uif_employer', p.uif_employer_cents, 'sdl', p.sdl_cents, 'deductions', p.paye_cents + p.uif_cents + p.deductions_cents, 'net', p.net_cents, 'pay_method', p.pay_method, 'bank', case when p.pay_method = 'eft' and pv.bank_last4 is not null then pv.bank_name || ' ···· ' || pv.bank_last4 end,
    'ytd', (select jsonb_build_object('gross', coalesce(sum(q.gross_cents), 0) + p.gross_cents, 'paye', coalesce(sum(q.paye_cents), 0) + p.paye_cents, 'uif', coalesce(sum(q.uif_cents), 0) + p.uif_cents, 'net', coalesce(sum(q.net_cents), 0) + p.net_cents)
              from public.pay_run_people q join public.pay_runs rr on rr.id = q.run_id where q.staff_id = p.staff_id and q.included and rr.status in ('approved', 'paid') and rr.id <> r.id
               and rr.pay_date <= r.pay_date and private.tax_year(rr.pay_date) = private.tax_year(r.pay_date)),
    'tax_year', private.tax_year(r.pay_date), 'leave', private.leave_left(p.staff_id, r.period_to), 'note', cfg ->> 'payslip_note')
  from public.staff s join public.organisations o on o.id = s.organisation_id left join public.shops sh on sh.id = p.shop_id left join public.pay_profiles f on f.staff_id = s.id left join public.pay_private pv on pv.staff_id = s.id
  cross join lateral (select private.org_settings(o.id) as cfg) c cross join lateral (select (private.terms_on(s.id, least(r.period_to, coalesce(f.end_date, r.period_to)))).*) t
 where s.id = p.staff_id
$$;

-- What a payslip will look like, before approving.
create or replace function public.trial_payslip(p_id uuid, p_staff_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs; p public.pay_run_people; v jsonb;
begin
  select * into r from public.pay_runs where id = p_id and organisation_id = me.organisation_id;
  select * into p from public.pay_run_people where run_id = r.id and staff_id = p_staff_id and included;
  if p.run_id is null then raise exception 'Person not found in this run'; end if;
  select body into v from public.payslips where run_id = r.id and staff_id = p_staff_id and voided_at is null;
  return coalesce(v, private.slip_body(r, p) || '{"trial": true}');
end $$;

create or replace function public.approve_pay_run(p_id uuid, p_reason text, p_seen timestamptz) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs := private.run_for(p_id, false); v_before jsonb; v_red text; v_amber int;
begin
  if r.status <> 'draft' then raise exception 'This pay run was already approved or cancelled'; end if;
  select jsonb_object_agg(staff_id, jsonb_build_array(gross_cents, net_cents)) into v_before from public.pay_run_people where run_id = r.id;
  r := private.pay_calc(r.id);
  if v_before is distinct from (select jsonb_object_agg(staff_id, jsonb_build_array(gross_cents, net_cents)) from public.pay_run_people where run_id = r.id) then
    -- Keep the new figures, but make the owner look at them before anything is locked.
    return public.pay_run(r.id) || jsonb_build_object('changed', true);
  end if;
  select x into v_red from (select pr ->> 'text' as x from jsonb_array_elements(r.problems) pr where pr ->> 'level' = 'red'
    union all select p.name || ': ' || (pr ->> 'text') from public.pay_run_people p, jsonb_array_elements(p.problems) pr where p.run_id = r.id and p.included and pr ->> 'level' = 'red') q limit 1;
  if v_red is not null then raise exception 'Fix this first. %', v_red; end if;
  select (select count(*) from jsonb_array_elements(r.problems)) + (select count(*) from public.pay_run_people p, jsonb_array_elements(p.problems) where p.run_id = r.id and p.included) into v_amber;
  if v_amber > 0 and length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'There are warnings. Say why it is fine to go on'; end if;
  insert into public.payslips (organisation_id, run_id, staff_id, slip_no, pay_date, body)
  select r.organisation_id, r.id, p.staff_id, b ->> 'slip_no', r.pay_date, b from public.pay_run_people p cross join lateral (select private.slip_body(r, p) as b) x where p.run_id = r.id and p.included;
  update public.pay_runs set status = 'approved', approved_by = me.id, approved_at = now(), accepted_reason = nullif(trim(coalesce(p_reason, '')), '') where id = r.id returning * into r;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_RUN_APPROVED', r.run_no);
  return public.pay_run(r.id);
end $$;

create or replace function public.cancel_pay_run(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs := private.run_for(p_id, false);
begin
  if r.status not in ('draft', 'approved') then raise exception 'This pay run can''t be cancelled any more'; end if;
  if exists (select 1 from public.pay_run_people where run_id = r.id and paid_at is not null) then raise exception 'Someone in this run is already paid. Add a correction to the next one'; end if;
  -- Later runs were worked out on top of this one (tax, balances, commission): the newest goes first.
  if r.status = 'approved' and exists (select 1 from public.pay_runs q join public.pay_run_people a on a.run_id = q.id join public.pay_run_people b on b.run_id = r.id and b.staff_id = a.staff_id
       where q.status in ('approved', 'paid') and q.approved_at > r.approved_at) then raise exception 'Cancel the later pay run first'; end if;
  if r.status = 'approved' and length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why you are cancelling'; end if;
  update public.payslips set voided_at = now() where run_id = r.id and voided_at is null;
  update public.pay_runs set status = 'cancelled', cancelled_by = me.id, cancelled_at = now(), cancel_reason = nullif(trim(coalesce(p_reason, '')), '') where id = r.id;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_RUN_CANCELLED', r.run_no);
end $$;

create or replace function public.mark_paid(p_id uuid, p_staff_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs := private.run_for(p_id, false);
begin
  if r.status not in ('approved', 'paid') then raise exception 'Approve the run first'; end if;
  update public.pay_run_people set paid_at = now(), paid_by = me.id where run_id = r.id and included and paid_at is null and staff_id = any(p_staff_ids);
  if not exists (select 1 from public.pay_run_people where run_id = r.id and included and paid_at is null) then update public.pay_runs set status = 'paid' where id = r.id; end if;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_MARKED_PAID', r.run_no, jsonb_build_object('people', cardinality(p_staff_ids)));
  return public.pay_run(r.id);
end $$;

-- Who to pay, with full account numbers. Opening it is logged.
create or replace function public.pay_list(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, extensions
as $$
declare me public.staff := private.pay_owner(); r public.pay_runs;
begin
  select * into r from public.pay_runs where id = p_id and organisation_id = me.organisation_id and status in ('approved', 'paid');
  if r.id is null then raise exception 'Approve the run first'; end if;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_LIST_OPENED', r.run_no);
  return coalesce((select jsonb_agg(jsonb_build_object('staff_id', p.staff_id, 'name', p.name, 'method', p.pay_method, 'bank', v.bank_name, 'branch', v.branch_code, 'type', v.account_type,
      'account', case when p.pay_method = 'eft' and v.bank_enc is not null then extensions.pgp_sym_decrypt(v.bank_enc, private.vault_secret('payroll_key')) end, 'amount', p.net_cents, 'reference', r.run_no, 'paid_at', p.paid_at) order by p.name)
    from public.pay_run_people p left join public.pay_private v on v.staff_id = p.staff_id where p.run_id = r.id and p.included and p.net_cents > 0), '[]');
end $$;

-- A person's own payslips. Asks for their PIN every time.
create or replace function private.slips_of(p_staff uuid) returns jsonb
language sql stable security definer set search_path = public
as $$ select coalesce(jsonb_agg(jsonb_build_object('id', id, 'body', body) order by pay_date desc, created_at desc), '[]') from (select * from public.payslips where staff_id = p_staff and voided_at is null order by pay_date desc, created_at desc limit 36) x $$;

create or replace function public.my_payslips(p_pin text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_member(); v_bad text := private.pin_problem(me.id, p_pin);
begin
  if v_bad is not null then return jsonb_build_object('ok', false, 'error', v_bad); end if;
  return jsonb_build_object('ok', true, 'slips', private.slips_of(me.id));
end $$;

-- Payslips of someone else: the owner (pay open), or a manager with their PIN if the owner switched that on.
create or replace function public.staff_payslips(p_staff_id uuid, p_pin text default null) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); t public.staff; v_bad text;
begin
  select * into t from public.staff where id = p_staff_id and organisation_id = me.organisation_id;
  if me.role = 'owner' then perform private.pay_owner();
  elsif not private.org_flag(me.organisation_id, 'managers_view_payslips') then raise exception 'The owner hasn''t switched on payslip viewing for managers';
  else
    if t.role is distinct from 'budtender' or t.shop_id is distinct from me.shop_id then raise exception 'Managers can only see payslips of their own shop''s budtenders'; end if;
    v_bad := private.pin_problem(me.id, p_pin);
    if v_bad is not null then return jsonb_build_object('ok', false, 'error', v_bad); end if;
  end if;
  if t.id is null then raise exception 'Person not found'; end if;
  perform private.pay_event(me.organisation_id, me.id, 'PAYSLIPS_VIEWED', t.id::text);
  return jsonb_build_object('ok', true, 'name', t.full_name, 'slips', private.slips_of(t.id));
end $$;

-- Emailing a payslip: only to the person's own saved address, only when the owner presses send.
create or replace function public.payslip_email_info(p_slip_id uuid) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); ps public.payslips; v_to text; v_id bigint;
begin
  select * into ps from public.payslips where id = p_slip_id and organisation_id = me.organisation_id and voided_at is null;
  if ps.id is null then raise exception 'Payslip not found'; end if;
  select lower(payslip_email) into v_to from public.pay_profiles where staff_id = ps.staff_id;
  if v_to is null then raise exception 'No personal email saved for this person. Add it under Pay details'; end if;
  if exists (select 1 from public.shops where organisation_id = me.organisation_id and lower(email) = v_to) then raise exception 'That is a shop address. Save the person''s own email under Pay details'; end if;
  insert into public.payslip_emails (organisation_id, payslip_id, sent_to, sent_by) values (me.organisation_id, ps.id, v_to, me.id) returning id into v_id;
  return jsonb_build_object('log_id', v_id, 'to', v_to, 'body', ps.body);
end $$;

create or replace function public.payslip_email_result(p_log_id bigint, p_ok boolean, p_error text) returns void
language plpgsql security definer set search_path = public
as $$
declare x public.payslip_emails; v_no text;
begin
  update public.payslip_emails set ok = p_ok, error = left(p_error, 200) where id = p_log_id and ok is null returning * into x;
  if x.id is null then return; end if;
  select slip_no into v_no from public.payslips where id = x.payslip_id;
  perform private.pay_event(x.organisation_id, x.sent_by, case when p_ok then 'PAYSLIP_EMAILED' else 'PAYSLIP_EMAIL_FAILED' end, v_no);
end $$;

-- ───────────────────────── Pay details (owner) ─────────────────────────
create or replace function public.payroll_home() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); cfg jsonb := private.org_settings(me.organisation_id); v_last date; a date; b date; v_pay date; v_today date := private.today_for(me.id);
begin
  select max(period_to) into v_last from public.pay_runs where organisation_id = me.organisation_id and kind = 'regular' and status in ('approved', 'paid');
  if cfg ->> 'pay_cycle' = 'monthly' then
    a := coalesce(v_last + 1, date_trunc('month', v_today::timestamp)::date); b := (a + interval '1 month' - interval '1 day')::date;
    v_pay := least(date_trunc('month', b::timestamp)::date + (cfg ->> 'pay_day')::int - 1, (date_trunc('month', b::timestamp) + interval '1 month' - interval '1 day')::date);
    if v_pay < b - 10 then v_pay := b; end if;
  else
    a := coalesce(v_last + 1, date_trunc('week', v_today::timestamp)::date - case when cfg ->> 'pay_cycle' = 'weekly' then 7 else 14 end);
    b := a + case when cfg ->> 'pay_cycle' = 'weekly' then 6 else 13 end; v_pay := b;
  end if;
  return jsonb_build_object('next', jsonb_build_object('from', a, 'to', b, 'pay_date', v_pay), 'cycle', cfg ->> 'pay_cycle',
    'runs', coalesce((select jsonb_agg(private.run_json(r) order by r.created_at desc) from (select * from public.pay_runs where organisation_id = me.organisation_id order by created_at desc limit 40) r), '[]'),
    'shorts', (select count(*) from public.pay_debts where organisation_id = me.organisation_id and status = 'pending'),
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.full_name, 'role', s.role, 'shop', sh.name, 'active', s.active, 'on_payroll', coalesce(p.on_payroll, false), 'has_profile', p.staff_id is not null, 'job', p.job_title, 'end_date', p.end_date,
         'basis', (t.t).basis, 'rate_cents', (t.t).rate_cents, 'commission_pct', (t.t).commission_pct, 'hours_week', (t.t).hours_week, 'email', p.payslip_email,
         'missing', array_remove(array[case when p.staff_id is null then 'pay details' end, case when p.staff_id is not null and (t.t).id is null then 'pay terms' end, case when p.staff_id is not null and v.id_last4 is null then 'ID' end, case when p.staff_id is not null and v.tax_last4 is null then 'tax number' end,
            case when p.pay_method = 'eft' and v.bank_last4 is null then 'bank' end], null)) order by s.active desc, s.full_name)
       from public.staff s left join public.shops sh on sh.id = s.shop_id left join public.pay_profiles p on p.staff_id = s.id left join public.pay_private v on v.staff_id = s.id
       cross join lateral (select coalesce(private.terms_on(s.id, v_today), private.terms_on(s.id, v_today + 400)) as t) t where s.organisation_id = me.organisation_id and (s.active or p.staff_id is not null)), '[]'));
end $$;

create or replace function public.pay_person(p_staff_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); s public.staff; p public.pay_profiles; v public.pay_private; t public.pay_terms; v_today date;
begin
  select * into s from public.staff where id = p_staff_id and organisation_id = me.organisation_id;
  if s.id is null then raise exception 'Person not found'; end if;
  v_today := private.today_for(s.id);
  select * into p from public.pay_profiles where staff_id = s.id; select * into v from public.pay_private where staff_id = s.id; t := private.terms_on(s.id, v_today);
  return jsonb_build_object('id', s.id, 'name', s.full_name, 'role', s.role, 'staff_code', s.staff_code, 'shop', (select name from public.shops where id = s.shop_id), 'active', s.active,
    'profile', case when p.staff_id is not null then to_jsonb(p) - array['organisation_id', 'staff_id', 'updated_at'] end,
    'private', jsonb_build_object('id_type', v.id_type, 'id_last4', v.id_last4, 'tax_last4', v.tax_last4, 'bank_last4', v.bank_last4, 'bank_name', v.bank_name, 'branch_code', v.branch_code, 'account_type', v.account_type),
    'terms', coalesce((select jsonb_agg(to_jsonb(x) - array['organisation_id', 'staff_id', 'created_by'] || jsonb_build_object('by', b.full_name, 'now', x.id = t.id, 'min_cents', private.min_wage(x, greatest(x.effective_from, v_today)), 'hourly_cents', private.hourly_cents(x, greatest(x.effective_from, v_today))) order by x.effective_from desc, x.created_at desc)
       from public.pay_terms x left join public.staff b on b.id = x.created_by where x.staff_id = s.id), '[]'),
    'leave', private.leave_left(s.id, v_today), 'openings', coalesce((select jsonb_agg(jsonb_build_object('kind', kind, 'days', days, 'as_at', as_at)) from public.leave_openings where staff_id = s.id), '[]'),
    'debts', coalesce((select jsonb_agg(private.debt_json(d) order by d.created_at desc) from public.pay_debts d where d.staff_id = s.id), '[]'));
end $$;

create or replace function public.save_pay_profile(p_staff_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); s public.staff; v_new boolean;
begin
  perform private.pay_lock(me.organisation_id);
  select * into s from public.staff where id = p_staff_id and organisation_id = me.organisation_id;
  if s.id is null then raise exception 'Person not found'; end if;
  if nullif(p ->> 'start_date', '') is null then raise exception 'Enter the day they started'; end if;
  if nullif(p ->> 'birth_date', '') is not null and (p ->> 'birth_date')::date not between current_date - interval '100 years' and current_date - interval '15 years' then raise exception 'Check the date of birth'; end if;
  if nullif(p ->> 'payslip_email', '') is not null and exists (select 1 from public.shops where organisation_id = me.organisation_id and lower(email) = lower(trim(p ->> 'payslip_email'))) then raise exception 'That is a shop address. Payslips only go to the person''s own email'; end if;
  v_new := not exists (select 1 from public.pay_profiles where staff_id = s.id);
  insert into public.pay_profiles (staff_id, organisation_id, on_payroll, legal_name, job_title, birth_date, address, start_date, end_date, payslip_email, single_employer, overtime_agreed, commission_agreed, premiums_off, medical_members, retirement_cents, retirement_fund, pay_method)
  values (s.id, me.organisation_id, coalesce((p ->> 'on_payroll')::boolean, true), nullif(trim(p ->> 'legal_name'), ''), nullif(trim(p ->> 'job_title'), ''), nullif(p ->> 'birth_date', '')::date, nullif(trim(p ->> 'address'), ''), (p ->> 'start_date')::date, nullif(p ->> 'end_date', '')::date,
          nullif(lower(trim(p ->> 'payslip_email')), ''), coalesce((p ->> 'single_employer')::boolean, false), coalesce((p ->> 'overtime_agreed')::boolean, false), coalesce((p ->> 'commission_agreed')::boolean, false), coalesce((p ->> 'premiums_off')::boolean, false),
          coalesce((p ->> 'medical_members')::int, 0), coalesce((p ->> 'retirement_cents')::bigint, 0), coalesce(p ->> 'retirement_fund', 'provident'), coalesce(p ->> 'pay_method', 'eft'))
  on conflict (staff_id) do update set on_payroll = excluded.on_payroll, legal_name = excluded.legal_name, job_title = excluded.job_title, birth_date = excluded.birth_date, address = excluded.address, start_date = excluded.start_date, end_date = excluded.end_date,
    payslip_email = excluded.payslip_email, single_employer = excluded.single_employer, overtime_agreed = excluded.overtime_agreed, commission_agreed = excluded.commission_agreed, premiums_off = excluded.premiums_off, medical_members = excluded.medical_members,
    retirement_cents = excluded.retirement_cents, retirement_fund = excluded.retirement_fund, pay_method = excluded.pay_method, updated_at = now();
  perform private.pay_event(me.organisation_id, me.id, case when v_new then 'PAY_DETAILS_ADDED' else 'PAY_DETAILS_CHANGED' end, s.id::text);
  return public.pay_person(s.id);
end $$;

-- Numbers that are only ever shown as the last 4 digits. Empty = leave as it is.
create or replace function public.save_pay_private(p_staff_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions
as $$
declare me public.staff := private.pay_owner(); k text := private.vault_secret('payroll_key'); v_id text := upper(regexp_replace(coalesce(p ->> 'id_number', ''), '\s', '', 'g')); v_tax text := regexp_replace(coalesce(p ->> 'tax_number', ''), '\D', '', 'g'); v_bank text := regexp_replace(coalesce(p ->> 'account_number', ''), '\D', '', 'g');
  v_type text := coalesce(p ->> 'id_type', 'sa_id'); v_birth date;
begin
  if k is null then raise exception 'The payroll key is missing. Contact KingFisher'; end if;
  if not exists (select 1 from public.pay_profiles where staff_id = p_staff_id and organisation_id = me.organisation_id) then raise exception 'Save their pay details first'; end if;
  if v_id <> '' then
    if v_type = 'sa_id' then
      v_birth := public.sa_id_birth_date(v_id);
      if v_birth is null then raise exception 'That SA ID number isn''t right. Check the digits'; end if;
      update public.pay_profiles set birth_date = v_birth where staff_id = p_staff_id and birth_date is null;
    elsif v_id !~ '^[A-Z0-9]{5,20}$' then raise exception 'That passport number doesn''t look right'; end if;
  end if;
  if v_tax <> '' and v_tax !~ '^[01239][0-9]{9}$' then raise exception 'A tax number has 10 digits'; end if;
  if v_bank <> '' and length(v_bank) not between 6 and 16 then raise exception 'Check the account number'; end if;
  insert into public.pay_private (staff_id, organisation_id) values (p_staff_id, me.organisation_id) on conflict do nothing;
  update public.pay_private set
    id_type = case when v_id <> '' then v_type else id_type end, id_enc = case when v_id <> '' then extensions.pgp_sym_encrypt(v_id, k) else id_enc end, id_last4 = case when v_id <> '' then right(v_id, 4) else id_last4 end,
    tax_enc = case when v_tax <> '' then extensions.pgp_sym_encrypt(v_tax, k) else tax_enc end, tax_last4 = case when v_tax <> '' then right(v_tax, 4) else tax_last4 end,
    bank_enc = case when v_bank <> '' then extensions.pgp_sym_encrypt(v_bank, k) else bank_enc end, bank_last4 = case when v_bank <> '' then right(v_bank, 4) else bank_last4 end,
    bank_name = coalesce(nullif(trim(p ->> 'bank_name'), ''), bank_name), branch_code = coalesce(nullif(trim(p ->> 'branch_code'), ''), branch_code), account_type = coalesce(nullif(p ->> 'account_type', ''), account_type), updated_at = now()
   where staff_id = p_staff_id;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_NUMBERS_CHANGED', p_staff_id::text, jsonb_build_object('id', v_id <> '', 'tax', v_tax <> '', 'bank', v_bank <> ''));
  return public.pay_person(p_staff_id);
end $$;

create or replace function public.reveal_pay_number(p_staff_id uuid, p_which text) returns text
language plpgsql security definer set search_path = public, extensions
as $$
declare me public.staff := private.pay_owner(); v public.pay_private; x bytea;
begin
  select * into v from public.pay_private where staff_id = p_staff_id and organisation_id = me.organisation_id;
  x := case p_which when 'id' then v.id_enc when 'tax' then v.tax_enc when 'bank' then v.bank_enc end;
  if x is null then raise exception 'Nothing saved'; end if;
  perform private.pay_event(me.organisation_id, me.id, 'PAY_NUMBER_SHOWN', p_staff_id::text, jsonb_build_object('which', p_which));
  return extensions.pgp_sym_decrypt(x, private.vault_secret('payroll_key'));
end $$;

create or replace function public.add_pay_terms(p_staff_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); v_from date := nullif(p ->> 'effective_from', '')::date; x record; v_days int[]; v_cats jsonb := coalesce(p -> 'category_pcts', '{}');
begin
  perform private.pay_lock(me.organisation_id);
  if not exists (select 1 from public.pay_profiles where staff_id = p_staff_id and organisation_id = me.organisation_id) then raise exception 'Save their pay details first'; end if;
  if v_from is null then raise exception 'Choose the day this starts'; end if;
  if private.day_paid(p_staff_id, v_from, v_from) then raise exception 'That day is already paid. Choose a later date, or add a correction to the next pay run'; end if;
  if p ->> 'basis' is null or p ->> 'basis' not in ('monthly', 'hourly', 'commission') then raise exception 'Choose how they are paid'; end if;
  if p ->> 'basis' <> 'commission' and coalesce((p ->> 'rate_cents')::bigint, 0) <= 0 then raise exception 'Enter the amount'; end if;
  if p ->> 'basis' = 'commission' and coalesce((p ->> 'commission_pct')::numeric, 0) <= 0 then raise exception 'Enter the commission percentage'; end if;
  if (private.pay_rate('retail_wages', greatest(v_from, current_date))).value -> 'B' -> (p ->> 'wage_grade') is null then raise exception 'Choose the kind of job'; end if;
  if jsonb_array_length(coalesce(p -> 'normal_days', '[]')) = 0 then raise exception 'Choose their normal working days'; end if;
  if coalesce((p ->> 'hours_week')::numeric, 0) not between 1 and 45 then raise exception 'Hours a week: 1 to 45'; end if;
  if coalesce((p ->> 'clause10')::boolean, false) and (p ->> 'hours_week')::numeric > 27 then raise exception 'That agreement is only for people who work 27 hours a week or less'; end if;
  select array_agg(distinct d::int order by d::int) into v_days from jsonb_array_elements_text(p -> 'normal_days') d;
  if (p ->> 'hours_week')::numeric / cardinality(v_days) > (case when cardinality(v_days) <= 5 then 9 else 8 end) then
    raise exception 'That is more than % hours a day. Add a working day or lower the hours', case when cardinality(v_days) <= 5 then 9 else 8 end; end if;
  for x in select key, value from jsonb_each(v_cats) loop
    if jsonb_typeof(x.value) <> 'number' or (x.value #>> '{}')::numeric not between 0 and 100 or not exists (select 1 from public.categories where id::text = x.key and organisation_id = me.organisation_id) then raise exception 'Check the commission per category'; end if;
  end loop;
  insert into public.pay_terms (staff_id, organisation_id, effective_from, basis, rate_cents, commission_pct, category_pcts, hours_week, normal_days, wage_grade, clause10, note, created_by)
  values (p_staff_id, me.organisation_id, v_from, p ->> 'basis', coalesce((p ->> 'rate_cents')::bigint, 0), coalesce((p ->> 'commission_pct')::numeric, 0), v_cats, (p ->> 'hours_week')::numeric, v_days, p ->> 'wage_grade',
          coalesce((p ->> 'clause10')::boolean, false), nullif(trim(coalesce(p ->> 'note', '')), ''), me.id);
  perform private.pay_event(me.organisation_id, me.id, 'PAY_TERMS_ADDED', p_staff_id::text, jsonb_build_object('from', v_from));
  return public.pay_person(p_staff_id);
end $$;

-- ───────────────────────── SARS figures and reports ─────────────────────────
-- Figures for one calendar month, by pay day: PAYE, SDL, UIF and who was in it. Due on the 7th, or the last working day before it.
create or replace function public.emp201(p_month date) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); m date := date_trunc('month', p_month::timestamp)::date; v_due date := (date_trunc('month', p_month::timestamp) + interval '1 month')::date + 6; cfg jsonb := private.org_settings(me.organisation_id);
begin
  while extract(isodow from v_due) >= 6 or exists (select 1 from public.public_holidays where day = v_due) loop v_due := v_due - 1; end loop;
  return (with q as (select p.*, r.run_no, r.pay_date, r.period_from, r.period_to from public.pay_run_people p join public.pay_runs r on r.id = p.run_id
      where r.organisation_id = me.organisation_id and p.included and r.status in ('approved', 'paid') and r.pay_date >= m and r.pay_date < m + interval '1 month')
    select jsonb_build_object('month', m, 'due', v_due, 'paye_ref', cfg ->> 'paye_ref', 'uif_ref', cfg ->> 'uif_ref', 'sdl_on', (cfg ->> 'sdl_on')::boolean,
      'paye', coalesce(sum(paye_cents), 0), 'sdl', coalesce(sum(sdl_cents), 0), 'uif', coalesce(sum(uif_cents + uif_employer_cents), 0), 'total', coalesce(sum(paye_cents + sdl_cents + uif_cents + uif_employer_cents), 0), 'gross', coalesce(sum(gross_cents), 0),
      'runs', coalesce((select jsonb_agg(distinct run_no) from q), '[]'), 'open_run', exists (select 1 from public.pay_runs where organisation_id = me.organisation_id and status = 'draft' and pay_date >= m and pay_date < m + interval '1 month'),
      'people', coalesce((select jsonb_agg(x order by x ->> 'name') from (select jsonb_build_object('name', max(q2.name), 'id_last4', max(v.id_last4), 'minutes', sum(coalesce((q2.minutes ->> 'worked')::int, 0)), 'gross', sum(q2.gross_cents), 'uif_base', sum(q2.uif_base_cents),
            'uif', sum(q2.uif_cents + q2.uif_employer_cents), 'paye', sum(q2.paye_cents), 'start_date', max(f.start_date), 'end_date', max(f.end_date)) as x
          from q q2 left join public.pay_private v on v.staff_id = q2.staff_id left join public.pay_profiles f on f.staff_id = q2.staff_id group by q2.staff_id) y), '[]')) from q);
end $$;

-- Totals per person by SARS code for a tax year (March to February) or its first half.
create or replace function public.year_pack(p_tax_year int, p_half boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_owner(); a date := make_date(p_tax_year - 1, 3, 1); b date := case when p_half then make_date(p_tax_year - 1, 8, 31) else make_date(p_tax_year, 3, 1) - 1 end;
begin
  return (with q as (select p.* from public.pay_run_people p join public.pay_runs r on r.id = p.run_id where r.organisation_id = me.organisation_id and p.included and r.status in ('approved', 'paid') and r.pay_date between a and b),
    c as (select q.staff_id, l.sars_code as code, sum(l.amount_cents) as cents from q join public.pay_run_lines l on l.run_id = q.run_id and l.staff_id = q.staff_id where l.sars_code is not null and l.sars_code <> '4141' group by 1, 2
      union all select staff_id, '4141', sum(uif_cents + uif_employer_cents) from q group by 1 union all select staff_id, '4142', sum(sdl_cents) from q group by 1 having sum(sdl_cents) > 0
      union all select staff_id, '4149', sum(paye_cents + uif_cents + uif_employer_cents + sdl_cents) from q group by 1)
    select jsonb_build_object('tax_year', p_tax_year, 'half', p_half, 'from', a, 'to', b, 'codes', coalesce((select jsonb_agg(distinct code) from c), '[]'),
      'people', coalesce((select jsonb_agg(jsonb_build_object('name', coalesce(f.legal_name, s.full_name), 'staff_code', s.staff_code, 'id_last4', v.id_last4, 'tax_last4', v.tax_last4, 'start_date', f.start_date, 'end_date', f.end_date,
          'codes', (select jsonb_object_agg(code, cents) from c where c.staff_id = s.id)) order by coalesce(f.legal_name, s.full_name))
        from public.staff s left join public.pay_profiles f on f.staff_id = s.id left join public.pay_private v on v.staff_id = s.id where s.id in (select staff_id from q)), '[]')));
end $$;

-- Hours for managers; the wage cost only for an owner with pay open.
create or replace function public.payroll_report(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); v_money boolean := me.role = 'owner' and private.pay_is_open();
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then raise exception 'Choose up to a year'; end if;
  return jsonb_build_object('from', p_from, 'to', p_to, 'money', v_money,
    'people', coalesce((select jsonb_agg(x order by x ->> 'name') from (
        select jsonb_build_object('id', s.id, 'name', s.full_name, 'shop', sh.name, 'worked', sum(d.worked), 'overtime', sum(d.overtime), 'sunday', sum(d.sunday), 'holiday', sum(d.holiday),
            'leave_left', private.leave_balance(s.id, 'annual', least(p_to, current_date)),
            'late', (select count(*) from public.roster_shifts r where r.staff_id = s.id and r.published_at is not null and r.day between p_from and p_to
                      and (select min(e.clock_in) from public.time_entries e where e.staff_id = s.id and e.status <> 'void' and (e.clock_in at time zone private.tz_of(s.shop_id))::date = r.day)
                          > (r.day + r.start_time) at time zone private.tz_of(s.shop_id) + make_interval(mins => (private.org_settings(s.organisation_id) ->> 'late_after_minutes')::int)),
            'missed', (select count(*) from public.roster_shifts r where r.staff_id = s.id and r.published_at is not null and r.day between p_from and least(p_to, private.today_for(s.id) - 1)
                      and not exists (select 1 from public.time_entries e where e.staff_id = s.id and e.status <> 'void' and (e.clock_in at time zone private.tz_of(s.shop_id))::date = r.day)
                      and not exists (select 1 from public.leave_requests l where l.staff_id = s.id and l.status = 'approved' and r.day between l.from_day and l.to_day))) as x
          from public.staff s left join public.shops sh on sh.id = s.shop_id cross join lateral private.time_days(s.id, p_from, p_to) d
         where s.organisation_id = me.organisation_id and (me.role = 'owner' or s.shop_id = me.shop_id) and (s.active or exists (select 1 from public.time_entries e where e.staff_id = s.id)) group by s.id, sh.name) y), '[]'),
    'shops', case when v_money then coalesce((select jsonb_agg(jsonb_build_object('name', z.name, 'sales_cents', z.sales, 'wages_cents', z.wages) order by z.name) from (
        select sh.name, coalesce((select sum(total_cents - vat_cents) from public.sales x where x.shop_id = sh.id and x.status = 'completed' and x.created_at >= p_from::timestamp at time zone sh.timezone and x.created_at < (p_to + 1)::timestamp at time zone sh.timezone), 0)
            - coalesce((select sum(x.amount_cents * (sa.total_cents - sa.vat_cents)::numeric / nullif(sa.total_cents, 0)) from public.refunds x join public.sales sa on sa.id = x.sale_id where x.shop_id = sh.id and x.created_at >= p_from::timestamp at time zone sh.timezone and x.created_at < (p_to + 1)::timestamp at time zone sh.timezone), 0)::bigint as sales,
          coalesce((select sum(p.gross_cents + p.uif_employer_cents + p.sdl_cents) from public.pay_run_people p join public.pay_runs r on r.id = p.run_id where p.shop_id = sh.id and p.included and r.status in ('approved', 'paid') and r.period_to between p_from and p_to), 0) as wages
          from public.shops sh where sh.organisation_id = me.organisation_id and sh.archived_at is null) z), '[]') end,
    'head_office_cents', case when v_money then (select coalesce(sum(p.gross_cents + p.uif_employer_cents + p.sdl_cents), 0) from public.pay_run_people p join public.pay_runs r on r.id = p.run_id where p.organisation_id = me.organisation_id and p.shop_id is null and p.included and r.status in ('approved', 'paid') and r.period_to between p_from and p_to) end);
end $$;

-- Counts for the owner's dashboard. No names, no amounts, unless pay is open.
create or replace function public.payroll_attention() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := public.current_staff();
begin
  if me.id is null or not public.is_manager_or_owner() or not private.org_flag(me.organisation_id, 'payroll_on') then return jsonb_build_object('on', false); end if;
  return jsonb_build_object('on', true,
    'shorts', case when me.role = 'owner' then (select count(*) from public.pay_debts where organisation_id = me.organisation_id and status = 'pending') else 0 end,
    'leave', (select count(*) from public.leave_requests l join public.staff s on s.id = l.staff_id where l.organisation_id = me.organisation_id and l.status = 'pending' and private.may_approve(me, s)),
    'missing', (select count(*) from public.time_entries e join public.staff s on s.id = e.staff_id where e.organisation_id = me.organisation_id and e.status = 'missing' and private.may_approve(me, s)),
    'wages_pct', case when me.role = 'owner' and private.pay_is_open() then (select round(100.0 * w.wages / nullif(w.sales, 0), 1) from (
        select (select sum(gross_cents + uif_employer_cents + sdl_cents) from public.pay_run_people where run_id = r.id and included) as wages,
               (select sum(total_cents - vat_cents) from public.sales where organisation_id = me.organisation_id and status = 'completed' and created_at >= r.period_from::timestamptz and created_at < (r.period_to + 1)::timestamptz) as sales
          from public.pay_runs r where r.organisation_id = me.organisation_id and r.kind = 'regular' and r.status in ('approved', 'paid') order by r.period_to desc limit 1) w) end);
end $$;

-- ───────────────────────── KingFisher Console: rates and holidays for every shop ─────────────────────────
create or replace function public.console_payroll() returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_today date := (now() at time zone 'Africa/Johannesburg')::date; v_next date; v_rem text[] := '{}';
begin
  perform private.require_platform_admin();
  v_next := make_date(extract(year from v_today)::int + case when extract(month from v_today) >= 3 then 1 else 0 end, 3, 1);
  if v_today >= v_next - 28 then
    if not exists (select 1 from public.payroll_rates where kind = 'income_tax' and effective_from >= v_next) then v_rem := v_rem || format('Load the new income tax rates. They start on %s', to_char(v_next, 'FMDD Mon YYYY')); end if;
    if not exists (select 1 from public.payroll_rates where kind = 'minimum_wage' and effective_from >= v_next) then v_rem := v_rem || format('Load the new minimum wage and the shop-worker wage table. They usually start on %s', to_char(v_next, 'FMDD Mon YYYY')); end if;
  end if;
  if (private.pay_rate('income_tax', v_today)).value ->> 'to' < v_today::text then v_rem := v_rem || 'The income tax rates have run out. No shop can approve a pay run until the new ones are loaded'::text; end if;
  if extract(month from v_today) >= 4 and (private.pay_rate('bcea_threshold', v_today + 60)).effective_from < v_today - 330 then v_rem := v_rem || 'Check the earnings threshold. It usually changes in April or May'::text; end if;
  if extract(month from v_today) >= 11 and not exists (select 1 from public.public_holidays where extract(year from day) = extract(year from v_today) + 1) then v_rem := v_rem || 'Add next year''s public holidays'::text; end if;
  return jsonb_build_object('today', v_today, 'reminders', to_jsonb(v_rem),
    'rates', (select jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'from', effective_from, 'value', value, 'source', source, 'by', published_name, 'at', created_at, 'now', id = (private.pay_rate(kind, v_today)).id) order by kind, effective_from desc, created_at desc) from public.payroll_rates),
    'holidays', (select jsonb_agg(jsonb_build_object('day', day, 'name', name) order by day) from public.public_holidays where day >= v_today - 400));
end $$;

create or replace function private.check_rate(p_kind text, v jsonb, p_from date) returns void
language plpgsql immutable set search_path = ''
as $$
declare b jsonb; v_prev jsonb; v_n int := 0; a text; g text;
begin
  if jsonb_typeof(v) is distinct from 'object' then raise exception 'The values are not readable'; end if;
  if p_kind = 'income_tax' then
    if (v ->> 'tax_year')::int is distinct from extract(year from p_from)::int + 1 or (v ->> 'to')::date is distinct from make_date(extract(year from p_from)::int + 1, 3, 1) - 1 or extract(month from p_from) <> 3 or extract(day from p_from) <> 1 then
      raise exception 'Income tax rates run from 1 March to the end of February. Check the dates and the tax year'; end if;
    if jsonb_array_length(v -> 'rebates') is distinct from 3 or (v -> 'brackets' -> 0 ->> 0)::bigint is distinct from 0 then raise exception 'Check the brackets and the three rebates'; end if;
    -- Each bracket must start exactly where the one below it ends, or someone typed a digit wrong.
    for b in select * from jsonb_array_elements(v -> 'brackets') loop
      if v_n > 0 and abs((b ->> 1)::numeric - ((v_prev ->> 1)::numeric + ((b ->> 0)::numeric - (v_prev ->> 0)::numeric) * (v_prev ->> 2)::numeric / 100)) > 200 then raise exception 'Bracket % does not follow from the one before it. Check the amounts', v_n + 1; end if;
      if (b ->> 2)::numeric not between 1 and 60 then raise exception 'Check the percentage in bracket %', v_n + 1; end if;
      v_prev := b; v_n := v_n + 1;
    end loop;
  elsif p_kind = 'medical_credits' then if jsonb_array_length(v -> 'monthly') is distinct from 3 then raise exception 'Enter three monthly amounts'; end if;
  elsif p_kind = 'uif' then if coalesce((v ->> 'pct')::numeric, 0) not between 0.1 and 10 or coalesce((v ->> 'cap_cents')::bigint, 0) < 100000 or (v ->> 'min_hours') is null then raise exception 'Check the UIF values'; end if;
  elsif p_kind = 'sdl' then if coalesce((v ->> 'pct')::numeric, 0) not between 0.1 and 10 or (v ->> 'over_cents') is null then raise exception 'Check the SDL values'; end if;
  elsif p_kind = 'minimum_wage' then if coalesce((v ->> 'hourly_cents')::int, 0) not between 2000 and 20000 then raise exception 'Check the minimum wage'; end if;
  elsif p_kind = 'bcea_threshold' then if coalesce((v ->> 'yearly_cents')::bigint, 0) < 10000000 then raise exception 'Check the threshold'; end if;
  elsif p_kind = 'paye_non_standard' then if (v ->> 'pct') is null or (v ->> 'hours') is null or (v ->> 'day_hours') is null or (v ->> 'day_pay_cents') is null then raise exception 'Check the values'; end if;
  elsif p_kind = 'retirement' then if (v ->> 'pct') is null or (v ->> 'yearly_cents') is null then raise exception 'Check the values'; end if;
  elsif p_kind = 'retail_wages' then
    foreach a in array array['A', 'B'] loop
      foreach g in array array['general_assistant','security_guard','forklift_operator','driver_light','shop_assistant','cashier','driver_medium','sales_assistant','driver_heavy','displayer','driver_extra_heavy','supervisor','trainee_manager','assistant_manager','manager'] loop
        if jsonb_array_length(v -> a -> g) is distinct from 3 or exists (select 1 from jsonb_array_elements_text(v -> a -> g) n where n::int not between 2000 and 50000) then raise exception 'Area %: check %', a, replace(g, '_', ' '); end if;
      end loop;
    end loop;
  else raise exception 'Unknown kind of rate'; end if;
end $$;

create or replace function public.console_publish_rate(p_kind text, p_from date, p_value jsonb, p_source text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := public.current_staff();
begin
  perform private.require_platform_admin();
  if p_from is null then raise exception 'Choose the day these start'; end if;
  if length(trim(coalesce(p_source, ''))) < 3 then raise exception 'Say where the figures come from'; end if;
  perform private.check_rate(p_kind, p_value, p_from);
  insert into public.payroll_rates (kind, effective_from, value, source, published_by, published_name) values (p_kind, p_from, p_value, trim(p_source), auth.uid(), coalesce(me.full_name, 'KingFisher'));
  insert into public.audit_log (organisation_id, actor_staff_id, actor_user_id, action, record_id, after) values (me.organisation_id, me.id, auth.uid(), 'PAYROLL_RATE_PUBLISHED', p_kind, jsonb_build_object('from', p_from, 'source', p_source));
  return public.console_payroll();
end $$;

create or replace function public.console_holiday(p_day date, p_name text, p_remove boolean default false) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := public.current_staff();
begin
  perform private.require_platform_admin();
  if p_remove then
    if p_day < (now() at time zone 'Africa/Johannesburg')::date then raise exception 'A holiday that has passed stays, because pay was worked out with it'; end if;
    delete from public.public_holidays where day = p_day;
  else
    if p_day is null or length(trim(coalesce(p_name, ''))) < 2 then raise exception 'Enter a day and a name'; end if;
    insert into public.public_holidays (day, name) values (p_day, trim(p_name)) on conflict (day) do update set name = excluded.name;
  end if;
  insert into public.audit_log (organisation_id, actor_staff_id, actor_user_id, action, record_id, after) values (me.organisation_id, me.id, auth.uid(), case when p_remove then 'HOLIDAY_REMOVED' else 'HOLIDAY_ADDED' end, p_day::text, jsonb_build_object('name', p_name));
  return public.console_payroll();
end $$;

-- ───────────────────────── Keeping and deleting ─────────────────────────
-- Runs every hour: closes forgotten shifts. Five years after someone left: their ID, tax and bank numbers and clock records go.
create or replace function private.payroll_upkeep() returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_closed int; v_gone int; v_old int;
begin
  v_closed := private.close_forgotten();
  delete from public.pay_unlocks where expires_at < now();
  delete from public.pay_private v using public.pay_profiles p where p.staff_id = v.staff_id and p.end_date < current_date - interval '5 years'
     and not exists (select 1 from public.pay_run_people q join public.pay_runs r on r.id = q.run_id where q.staff_id = v.staff_id and r.pay_date > current_date - interval '5 years');
  get diagnostics v_gone = row_count;
  delete from public.time_entries e using public.pay_profiles p where p.staff_id = e.staff_id and p.end_date < current_date - interval '5 years' and e.clock_in < now() - interval '5 years';
  get diagnostics v_old = row_count;
  return jsonb_build_object('closed', v_closed, 'numbers_deleted', v_gone, 'clock_rows_deleted', v_old);
end $$;

-- Payroll tables are part of wiping a test business.
create or replace function private.wipe_business(p_org uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $_$
declare
  steps text[] := array[
    'delete from public.payslip_emails where organisation_id = $1',
    'delete from public.payslips where organisation_id = $1',
    'delete from public.pay_run_lines where organisation_id = $1',
    'delete from public.pay_run_people where organisation_id = $1',
    'delete from public.pay_debts where organisation_id = $1',
    'delete from public.pay_runs where organisation_id = $1',
    'delete from public.leave_requests where organisation_id = $1',
    'delete from public.leave_openings where organisation_id = $1',
    'delete from public.timesheet_days where organisation_id = $1',
    'delete from public.time_edits where organisation_id = $1',
    'delete from public.time_breaks where organisation_id = $1',
    'delete from public.time_entries where organisation_id = $1',
    'delete from public.roster_shifts where organisation_id = $1',
    'delete from public.pay_unlocks where organisation_id = $1',
    'delete from public.pay_terms where organisation_id = $1',
    'delete from public.pay_private where organisation_id = $1',
    'delete from public.pay_profiles where organisation_id = $1',
    'delete from public.support_tickets where organisation_id = $1',
    'delete from public.market_messages where po_id in (select id from public.purchase_orders where organisation_id = $1)',
    'delete from public.market_ratings where organisation_id = $1',
    'delete from public.refund_lines where refund_id in (select id from public.refunds where organisation_id = $1)',
    'delete from public.refunds where organisation_id = $1',
    'delete from public.sale_payments where sale_id in (select id from public.sales where organisation_id = $1)',
    'delete from public.loyalty_points where organisation_id = $1',
    'delete from public.account_payments where organisation_id = $1',
    'delete from public.sale_lines where sale_id in (select id from public.sales where organisation_id = $1)',
    'delete from public.sales where organisation_id = $1',
    'delete from public.cash_up_approvals where organisation_id = $1',
    'delete from public.cash_ups where organisation_id = $1',
    'delete from public.stock_take_lines where take_id in (select id from public.stock_takes where organisation_id = $1)',
    'delete from public.stock_takes where organisation_id = $1',
    'delete from public.stock_moves where organisation_id = $1',
    'delete from public.po_outcomes where organisation_id = $1',
    'delete from public.stock_receipts where organisation_id = $1',
    'delete from public.stock_batches where organisation_id = $1',
    'delete from public.purchase_order_lines where organisation_id = $1',
    'delete from public.purchase_orders where organisation_id = $1',
    'delete from public.product_codes where organisation_id = $1',
    'delete from public.products where organisation_id = $1',
    'delete from public.categories where organisation_id = $1',
    'delete from public.suppliers where organisation_id = $1',
    'delete from public.retention_queue where member_id in (select id from public.members where organisation_id = $1)',
    'delete from public.member_consents where organisation_id = $1',
    'delete from public.member_identity where organisation_id = $1',
    'delete from public.member_accounts where organisation_id = $1',
    'delete from public.members where organisation_id = $1',
    'delete from public.imports where organisation_id = $1',
    'delete from public.staff_presence where organisation_id = $1',
    'delete from public.staff_pins where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.staff_rights where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.staff_till_binding where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.till_secrets where till_id in (select t.id from public.tills t join public.shops s on s.id = t.shop_id where s.organisation_id = $1)',
    'delete from public.tills where shop_id in (select id from public.shops where organisation_id = $1)',
    'delete from public.platform_admins where user_id in (select user_id from public.staff where organisation_id = $1 and user_id is not null)',
    'delete from public.staff_shifts where organisation_id = $1',
    'delete from public.staff where organisation_id = $1',
    'delete from public.shops where organisation_id = $1',
    'delete from public.subscriptions where licence_id in (select id from public.licences where organisation_id = $1)',
    'delete from public.billing_invoices where licence_id in (select id from public.licences where organisation_id = $1)',
    'delete from public.licence_events where licence_id in (select id from public.licences where organisation_id = $1)',
    'delete from public.licences where organisation_id = $1',
    'delete from public.audit_log where organisation_id = $1',
    'delete from public.organisations where id = $1'];
  done boolean[] := array_fill(false, array[cardinality(steps)]);
  v_pass int := 0; v_progress boolean; i int; v_left text; v_err text; v_found int;
begin
  perform set_config('kingfisher.wipe', 'on', true);
  loop
    v_pass := v_pass + 1; v_progress := false;
    for i in 1 .. cardinality(steps) loop
      continue when done[i];
      begin
        execute steps[i] using p_org;
        done[i] := true; v_progress := true;
      exception when foreign_key_violation then v_err := sqlerrm;   -- a row elsewhere still points here: try again next pass
      end;
    end loop;
    exit when not v_progress or v_pass > 12 or not (false = any(done));
  end loop;
  perform set_config('kingfisher.wipe', '', true);
  if false = any(done) then
    raise exception 'The test business could not be wiped completely (%). Nothing was deleted.', v_err;
  end if;
  -- Anything that still names this business means a table was added later without being listed above: stop.
  for v_left in
    select c.table_name from information_schema.columns c join information_schema.tables t
      on t.table_schema = c.table_schema and t.table_name = c.table_name and t.table_type = 'BASE TABLE'
     where c.table_schema = 'public' and c.column_name = 'organisation_id'
  loop
    v_found := null;
    execute format('select 1 from public.%I where organisation_id = $1 limit 1', v_left) using p_org into v_found;
    if v_found is not null then raise exception 'The test business still has rows in %. Nothing was deleted.', v_left; end if;
  end loop;
end $_$;

-- ───────────────────────── Locking it all down ─────────────────────────
do $$
declare t text; f record;
begin
  -- No app user can read or write any payroll table directly.
  foreach t in array array['payroll_rates', 'public_holidays', 'pay_profiles', 'pay_private', 'pay_terms', 'pay_unlocks', 'time_entries', 'time_breaks', 'time_edits', 'timesheet_days', 'roster_shifts', 'leave_requests', 'leave_openings',
                           'pay_runs', 'pay_run_people', 'pay_run_lines', 'pay_debts', 'payslips', 'payslip_emails'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
  -- A suspended licence can look but not change.
  foreach t in array array['pay_profiles', 'pay_private', 'pay_terms', 'time_entries', 'time_breaks', 'timesheet_days', 'roster_shifts', 'leave_requests', 'leave_openings', 'pay_runs', 'pay_run_people', 'pay_run_lines', 'pay_debts', 'payslips'] loop
    execute format('create trigger licence_guard before insert or update or delete on public.%I for each row execute function private.enforce_licence()', t);
  end loop;
  -- Helpers are for other functions only.
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' loop
    execute format('revoke execute on function %s from public, anon', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'private' and p.proname in ('pay_event', 'pay_member', 'pay_lead', 'pay_is_open', 'pay_owner', 'pay_lock', 'pin_problem', 'close_pay_on_new_pin', 'pay_rate', 'terms_on', 'day_minutes', 'min_wage', 'hourly_cents', 'check_pay_setting',
              'tz_of', 'today_for', 'overlap_minutes', 'night_minutes', 'shift_day', 'entry_time', 'leave_days', 'time_days', 'close_forgotten', 'clock_state', 'clock_do', 'may_approve', 'time_target', 'day_paid', 'timesheet_person', 'shift_minutes', 'roster_target',
              'leave_balance', 'leave_json', 'leave_left', 'pay_run_locked', 'short_to_owner', 'debt_left', 'debt_json', 'year_tax', 'cycle_count', 'commission_lines', 'pay_line', 'salary_base', 'pay_calc_person', 'pay_calc', 'run_for', 'run_json', 'slip_body', 'tax_year',
              'slips_of', 'check_rate', 'payroll_upkeep', 'wipe_business') loop
    execute format('revoke execute on function %s from authenticated', f.sig);
  end loop;
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname in ('pay_unlock', 'pay_lock_now', 'pay_status', 'my_clock', 'save_time_entry', 'fill_normal_hours', 'void_time_entry', 'approve_hours', 'reopen_hours', 'timesheets', 'time_history', 'roster', 'save_roster_shift', 'delete_roster_shift', 'roster_week',
              'ask_leave', 'decide_leave', 'leave_board', 'set_leave_opening', 'my_time', 'pay_debts_list', 'add_pay_debt', 'decide_short', 'stop_pay_debt', 'pay_run', 'start_pay_run', 'rework_pay_run', 'set_run_person', 'add_pay_line', 'remove_pay_line', 'trial_payslip',
              'approve_pay_run', 'cancel_pay_run', 'mark_paid', 'pay_list', 'my_payslips', 'staff_payslips', 'payslip_email_info', 'payroll_home', 'pay_person', 'save_pay_profile', 'save_pay_private', 'reveal_pay_number', 'add_pay_terms', 'emp201', 'year_pack', 'payroll_report',
              'payroll_attention', 'console_payroll', 'console_publish_rate', 'console_holiday') loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end $$;
revoke execute on function public.staff_clock_check(text, text, uuid, text, text), public.payslip_email_result(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.staff_clock_check(text, text, uuid, text, text), public.payslip_email_result(bigint, boolean, text) to service_role;

do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('payroll-upkeep', '5 * * * *', 'select private.payroll_upkeep()');
exception when others then
  raise notice 'pg_cron not available here; payroll upkeep not scheduled (%)', sqlerrm;
end $$;

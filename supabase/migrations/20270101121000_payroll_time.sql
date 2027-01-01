-- Payroll, part 2: clocking in and out, roster, timesheets and leave.
-- Hours are kept in whole minutes. The server's clock decides, except for a break or clock-out made offline (flagged for a manager).

create table public.time_entries (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  staff_id         uuid not null references public.staff(id),
  clock_in         timestamptz not null,
  clock_out        timestamptz,
  status           text not null default 'open' check (status in ('open', 'done', 'missing', 'void')),
  source           text not null check (source in ('till', 'app', 'manager')),
  offline          boolean not null default false,
  edited           boolean not null default false,
  created_by       uuid not null references public.staff(id),
  created_at       timestamptz not null default now(),
  check (clock_out is null or clock_out > clock_in),
  check (status <> 'done' or clock_out is not null)
);
create unique index time_entries_one_open on public.time_entries (staff_id) where status = 'open';
create index time_entries_staff_idx on public.time_entries (staff_id, clock_in);
create index time_entries_shop_idx on public.time_entries (shop_id, clock_in);

create table public.time_breaks (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  entry_id         uuid not null references public.time_entries(id) on delete cascade,
  start_at         timestamptz not null,
  end_at           timestamptz,
  check (end_at is null or end_at >= start_at)
);
create unique index time_breaks_one_open on public.time_breaks (entry_id) where end_at is null;
create index time_breaks_entry_idx on public.time_breaks (entry_id);

-- Every change a manager makes to clocked time, with the original kept.
create table public.time_edits (
  id               bigint generated always as identity primary key,
  organisation_id  uuid not null references public.organisations(id),
  staff_id         uuid not null references public.staff(id),
  entry_id         uuid,
  day              date,
  action           text not null,
  reason           text not null check (length(trim(reason)) between 3 and 300),
  before           jsonb,
  after            jsonb,
  edited_by        uuid not null references public.staff(id),
  at               timestamptz not null default now()
);
create index time_edits_staff_idx on public.time_edits (staff_id, at desc);

-- A row here means the day is approved and locked.
create table public.timesheet_days (
  staff_id         uuid not null references public.staff(id),
  day              date not null,
  organisation_id  uuid not null references public.organisations(id),
  approved_by      uuid not null references public.staff(id),
  approved_at      timestamptz not null default now(),
  primary key (staff_id, day)
);

create table public.roster_shifts (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  staff_id         uuid not null references public.staff(id),
  day              date not null,
  start_time       time not null,
  end_time         time not null,                 -- earlier than the start = ends the next day
  break_minutes    int not null default 60 check (break_minutes between 0 and 180),
  published_at     timestamptz,
  created_by       uuid not null references public.staff(id),
  created_at       timestamptz not null default now(),
  check (start_time <> end_time)
);
create index roster_shop_day_idx on public.roster_shifts (shop_id, day);
create index roster_staff_day_idx on public.roster_shifts (staff_id, day);

create table public.leave_requests (
  id               uuid primary key default gen_random_uuid(),
  ref              uuid not null unique,
  organisation_id  uuid not null references public.organisations(id),
  staff_id         uuid not null references public.staff(id),
  kind             text not null check (kind in ('annual', 'sick', 'family', 'parental', 'unpaid', 'other')),
  from_day         date not null,
  to_day           date not null,
  half_day         boolean not null default false,
  note             text check (note is null or length(note) <= 200),
  doctor_note_on   date,                          -- a doctor's note was seen on this date. Never what it says.
  status           text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
  asked_by         uuid not null references public.staff(id),
  asked_at         timestamptz not null default now(),
  decided_by       uuid references public.staff(id),
  decided_at       timestamptz,
  check (to_day >= from_day and to_day - from_day <= 366),
  check (not half_day or from_day = to_day)
);
create index leave_staff_idx on public.leave_requests (staff_id, from_day);

-- What someone was still owed when they started on CannaPOS.
create table public.leave_openings (
  staff_id         uuid not null references public.staff(id),
  kind             text not null check (kind in ('annual', 'sick', 'family')),
  organisation_id  uuid not null references public.organisations(id),
  days             numeric(6,2) not null check (days between -60 and 400),
  as_at            date not null,
  set_by           uuid not null references public.staff(id),
  set_at           timestamptz not null default now(),
  primary key (staff_id, kind)
);

-- ───────────────────────── Working out time ─────────────────────────
create or replace function private.tz_of(p_shop uuid) returns text
language sql stable security definer set search_path = public
as $$ select coalesce((select timezone from public.shops where id = p_shop), 'Africa/Johannesburg') $$;

create or replace function private.today_for(p_staff uuid) returns date
language sql stable security definer set search_path = public
as $$ select (now() at time zone private.tz_of((select shop_id from public.staff where id = p_staff)))::date $$;

create or replace function private.overlap_minutes(a timestamptz, b timestamptz, c timestamptz, d timestamptz) returns numeric
language sql immutable set search_path = ''
as $$ select greatest(0, extract(epoch from least(b, d) - greatest(a, c)) / 60) $$;

-- Minutes of [a, b] that fall between 19:00 and 07:00 shop time.
create or replace function private.night_minutes(a timestamptz, b timestamptz, p_tz text) returns numeric
language sql stable set search_path = ''
as $$
  select coalesce(sum(private.overlap_minutes(a, b, (d::date + time '19:00') at time zone p_tz, (d::date + 1 + time '07:00') at time zone p_tz)), 0)
    from generate_series((a at time zone p_tz)::date - 1, (b at time zone p_tz)::date, interval '1 day') d
$$;

-- The day a shift belongs to: the day it started. If it runs past midnight and a Sunday or public holiday is involved,
-- the whole shift follows the day where most of it was worked.
create or replace function private.shift_day(a timestamptz, b timestamptz, p_tz text) returns date
language plpgsql stable security definer set search_path = public
as $$
declare d1 date := (a at time zone p_tz)::date; d2 date; m timestamptz;
begin
  if b is null then return d1; end if;
  d2 := (b at time zone p_tz)::date;
  if d2 = d1 then return d1; end if;
  m := (d1 + 1)::timestamp at time zone p_tz;
  if (extract(isodow from d1) = 7 or extract(isodow from d1 + 1) = 7 or exists (select 1 from public.public_holidays where day in (d1, d1 + 1)))
     and b - m > m - a then return d1 + 1; end if;
  return d1;
end $$;

-- Paid minutes of one finished shift. A break of 15 minutes or less is paid; a longer one is unpaid up to 75 minutes.
create or replace function private.entry_time(e public.time_entries, p_tz text, out day date, out worked int, out night int)
language plpgsql stable security definer set search_path = public
as $$
declare w numeric; n numeric; b record;
begin
  day := private.shift_day(e.clock_in, e.clock_out, p_tz);
  w := extract(epoch from e.clock_out - e.clock_in) / 60;
  n := private.night_minutes(e.clock_in, e.clock_out, p_tz);
  for b in select start_at as s, least(end_at, start_at + interval '75 minutes') as f from public.time_breaks
            where entry_id = e.id and end_at is not null and end_at - start_at > interval '15 minutes' loop
    w := w - extract(epoch from b.f - b.s) / 60;
    n := n - private.night_minutes(b.s, b.f, p_tz);
  end loop;
  worked := greatest(0, round(w))::int;
  night := greatest(0, round(n))::int;
end $$;

-- Approved leave, one row per normal working day. Public holidays don't use up leave.
create or replace function private.leave_days(p_staff uuid, p_from date, p_to date)
returns table (day date, kind text, part numeric, paid boolean)
language sql stable security definer set search_path = public
as $$
  select distinct on (d.day) d.day, l.kind, case when l.half_day then 0.5 else 1 end, l.kind in ('annual', 'sick', 'family')
    from public.leave_requests l
    cross join lateral (select g::date as day from generate_series(greatest(l.from_day, p_from), least(l.to_day, p_to), interval '1 day') g) d
    cross join lateral (select (private.terms_on(p_staff, d.day)).normal_days as nd) t
   where l.staff_id = p_staff and l.status = 'approved' and l.from_day <= p_to and l.to_day >= p_from
     and extract(isodow from d.day)::int = any(t.nd)
     and not exists (select 1 from public.public_holidays h where h.day = d.day)
   order by d.day, l.asked_at
$$;

-- The heart of it: each day's hours, split by how they must be paid (sectoral determination 9). One rate per hour, never two.
--   ordinary   normal hours, up to 9 a day (8 if they work more than 5 days) and the weekly limit
--   overtime   anything above either limit (1.5 times)
--   sunday     1.5 times if Sunday is a normal day for them, else 2 times; never less than a day's wage
--   holiday    worked on a public holiday; holiday_off = a normal day's pay for a holiday not worked
--   topup      a shift under 4 hours is paid as 4
--   night      started hours between 19:00 and 07:00 (10% extra)
create or replace function private.time_days(p_staff uuid, p_from date, p_to date)
returns table (day date, worked int, ordinary int, topup int, overtime int, sunday int, sunday_times numeric, holiday int, holiday_normal boolean,
               holiday_off int, night_hours int, leave_kind text, leave_minutes int, leave_paid boolean, normal_day boolean, over_limit int, hourly bigint, terms_id uuid)
language plpgsql stable security definer set search_path = public
as $$
declare
  p public.pay_profiles; t public.pay_terms; v_tz text; v_cap int; v_week int := 0; v_limit int; v_len int; d date; v_dow int;
  v_hol boolean; v_room int; v_work jsonb; v_night int; v_lv record; v_s public.staff;
begin
  select * into p from public.pay_profiles where staff_id = p_staff;
  select * into v_s from public.staff where id = p_staff;
  v_tz := private.tz_of(v_s.shop_id);
  v_limit := round((private.org_settings(v_s.organisation_id) ->> 'pay_hours_week')::numeric * 60);
  -- Worked minutes per day, for the whole first week too (the weekly limit needs them).
  select coalesce(jsonb_object_agg(x.day, jsonb_build_array(x.w, x.n)), '{}') into v_work from (
    select (c).day as day, sum((c).worked) as w, sum(ceil((c).night / 60.0)) as n
      from (select private.entry_time(e, private.tz_of(e.shop_id)) as c from public.time_entries e
             where e.staff_id = p_staff and e.status = 'done'
               and e.clock_in >= (p_from - 8)::timestamp at time zone v_tz and e.clock_in < (p_to + 2)::timestamp at time zone v_tz) y
     group by (c).day) x;
  for d in select g::date from generate_series(date_trunc('week', p_from::timestamp), p_to::timestamp, interval '1 day') g loop
    v_dow := extract(isodow from d)::int;
    if v_dow = 1 then v_week := 0; end if;
    t := private.terms_on(p_staff, d);
    day := d; worked := coalesce((v_work -> d::text ->> 0)::int, 0); v_night := coalesce((v_work -> d::text ->> 1)::int, 0);
    ordinary := 0; topup := 0; overtime := 0; sunday := 0; sunday_times := 0; holiday := 0; holiday_normal := false; holiday_off := 0; night_hours := 0;
    leave_kind := null; leave_minutes := 0; leave_paid := false; normal_day := false; over_limit := 0; hourly := 0; terms_id := t.id;
    if t.id is null then
      ordinary := worked;
    else
      v_len := private.day_minutes(t);
      v_cap := case when cardinality(t.normal_days) <= 5 then 540 else 480 end;
      hourly := private.hourly_cents(t, d);
      normal_day := v_dow = any(t.normal_days) and (p.start_date is null or d >= p.start_date) and (p.end_date is null or d <= p.end_date);
      v_hol := exists (select 1 from public.public_holidays h where h.day = d);
      v_room := greatest(0, v_limit - v_week);
      if not t.clause10 and not coalesce(p.premiums_off, false) then night_hours := v_night; end if;
      if coalesce(p.premiums_off, false) then
        ordinary := worked;
        if v_hol and normal_day and worked = 0 then holiday_off := v_len; end if;
      elsif v_hol then
        holiday_normal := normal_day;
        if worked > 0 then
          holiday := greatest(worked, 240);
          if normal_day then v_week := v_week + least(worked, v_cap); else over_limit := worked; end if;
        elsif normal_day then holiday_off := v_len; end if;
      elsif v_dow = 7 and worked > 0 and not t.clause10 then
        sunday := greatest(worked, 240);
        sunday_times := case when 7 = any(t.normal_days) then 1.5 else 2 end;
        if 7 = any(t.normal_days) then v_week := v_week + least(worked, v_cap); else over_limit := worked; end if;
      elsif worked > 0 then
        ordinary := least(worked, v_cap, v_room);
        overtime := worked - ordinary; over_limit := overtime;
        v_week := v_week + ordinary;
        if worked < 240 then topup := 240 - worked; end if;
      end if;
      select * into v_lv from private.leave_days(p_staff, d, d);
      if found then leave_kind := v_lv.kind; leave_minutes := round(v_len * v_lv.part); leave_paid := v_lv.paid and not (t.clause10 and v_lv.kind in ('sick', 'family')); end if;
    end if;
    if d >= p_from then return next; end if;
  end loop;
end $$;

-- A shift left open is closed as "missing clock-out" at 4 in the morning (if it is over 6 hours old) or after 14 hours. The end time is never guessed.
create or replace function private.close_forgotten(p_staff uuid default null) returns int
language plpgsql security definer set search_path = public
as $$
declare n int;
begin
  update public.time_entries e set status = 'missing'
   where e.status = 'open' and (p_staff is null or e.staff_id = p_staff)
     and (now() > e.clock_in + interval '14 hours'
          or (now() > e.clock_in + interval '6 hours'
              and now() >= ((e.clock_in at time zone private.tz_of(e.shop_id) - interval '4 hours')::date + 1 + time '04:00') at time zone private.tz_of(e.shop_id)));
  get diagnostics n = row_count;
  return n;
end $$;

-- ───────────────────────── Clock ─────────────────────────
create or replace function private.clock_state(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare e public.time_entries; b public.time_breaks; v_today date := private.today_for(p_staff); v_min int; s public.staff;
begin
  select * into s from public.staff where id = p_staff;
  select * into e from public.time_entries where staff_id = p_staff and status = 'open';
  if e.id is not null then select * into b from public.time_breaks where entry_id = e.id and end_at is null; end if;
  select coalesce(sum((private.entry_time(x, private.tz_of(x.shop_id))).worked), 0) into v_min from public.time_entries x
   where x.staff_id = p_staff and x.status = 'done' and private.shift_day(x.clock_in, x.clock_out, private.tz_of(x.shop_id)) = v_today;
  if e.id is not null then
    v_min := v_min + (select greatest(0, round(extract(epoch from now() - e.clock_in) / 60
      - coalesce((select sum(extract(epoch from least(coalesce(end_at, now()), start_at + interval '75 minutes') - start_at) / 60) from public.time_breaks
                   where entry_id = e.id and coalesce(end_at, now()) - start_at > interval '15 minutes'), 0)))::int);
  end if;
  return jsonb_build_object('state', case when e.id is null then 'out' when b.id is not null then 'break' else 'in' end,
    'name', s.full_name, 'since', coalesce(b.start_at, e.clock_in), 'clock_in', e.clock_in, 'minutes_today', v_min, 'now', now(),
    'missing', (select count(*) from public.time_entries where staff_id = p_staff and status = 'missing'),
    'next_shift', (select jsonb_build_object('day', r.day, 'start', to_char(r.start_time, 'HH24:MI'), 'end', to_char(r.end_time, 'HH24:MI'))
                     from public.roster_shifts r where r.staff_id = p_staff and r.published_at is not null and r.day >= v_today
                      and not (r.day = v_today and (e.id is not null or v_min > 0)) order by r.day, r.start_time limit 1));
end $$;

-- p_at is only given for a break or clock-out that was made while the internet was down.
create or replace function private.clock_do(p_staff uuid, p_shop uuid, p_action text, p_source text, p_at timestamptz default null) returns void
language plpgsql security definer set search_path = public
as $$
declare e public.time_entries; b public.time_breaks; v_at timestamptz := coalesce(p_at, now()); v_day date;
begin
  perform 1 from public.staff where id = p_staff for update;
  if p_action is null or p_action not in ('in', 'break', 'resume', 'out') then raise exception 'Unknown clock action'; end if;
  if p_at is not null and (p_action = 'in' or p_at > now() + interval '2 minutes' or p_at < now() - interval '3 days') then
    raise exception 'That offline time can''t be used. Ask a manager to fix it'; end if;
  v_at := least(v_at, now());
  perform private.close_forgotten(p_staff);
  select * into e from public.time_entries where staff_id = p_staff and status = 'open' for update;
  -- Sent late: the shift may have been closed as "missing" in the meantime.
  if e.id is null and p_at is not null then
    select * into e from public.time_entries where staff_id = p_staff and status = 'missing' and clock_in < p_at and clock_in > p_at - interval '14 hours'
       and not exists (select 1 from public.time_entries n where n.staff_id = p_staff and n.status <> 'void' and n.clock_in > time_entries.clock_in) order by clock_in desc limit 1 for update;
    if e.id is not null then
      v_day := private.shift_day(e.clock_in, p_at, private.tz_of(e.shop_id));
      if exists (select 1 from public.timesheet_days where staff_id = p_staff and day = v_day) then raise exception 'Those hours are already approved. Ask a manager'; end if;
    end if;
  end if;
  if p_action = 'in' then
    if e.id is not null then raise exception 'You are already clocked in'; end if;
    if exists (select 1 from public.time_entries where staff_id = p_staff and status = 'done' and clock_out > now()) then raise exception 'You already have hours for this time. Ask a manager'; end if;
    v_day := (now() at time zone private.tz_of(p_shop))::date;
    if exists (select 1 from public.timesheet_days where staff_id = p_staff and day = v_day) then raise exception 'Today''s hours are already approved. Ask a manager to reopen the day'; end if;
    insert into public.time_entries (organisation_id, shop_id, staff_id, clock_in, source, created_by)
    select organisation_id, p_shop, id, now(), p_source, id from public.staff where id = p_staff;
    return;
  end if;
  if e.id is null then raise exception 'You are not clocked in'; end if;
  if v_at <= e.clock_in then raise exception 'That is before you clocked in. Ask a manager to fix it'; end if;
  select * into b from public.time_breaks where entry_id = e.id and end_at is null for update;
  if p_action = 'break' then
    if b.id is not null then raise exception 'You are already on a break'; end if;
    insert into public.time_breaks (organisation_id, entry_id, start_at) values (e.organisation_id, e.id, v_at);
  elsif p_action = 'resume' then
    if b.id is null then raise exception 'You are not on a break'; end if;
    update public.time_breaks set end_at = greatest(v_at, start_at) where id = b.id;
  else
    if b.id is not null then update public.time_breaks set end_at = greatest(v_at, start_at) where id = b.id; end if;
    update public.time_entries set clock_out = v_at, status = 'done' where id = e.id;
  end if;
  if p_at is not null then update public.time_entries set offline = true where id = e.id; end if;
end $$;

-- The clock on a till. Checks the till and the PIN but never touches who is signed in to sell. Called by the staff-clock edge function.
create or replace function public.staff_clock_check(p_staff_code text, p_pin text, p_till_id uuid, p_till_secret text, p_action text) returns jsonb
language plpgsql security definer set search_path = public, extensions
as $$
declare v_till public.tills; s public.staff; v_bad text; v_org uuid;
begin
  select t.* into v_till from public.tills t join public.till_secrets ts on ts.till_id = t.id
   where t.id = p_till_id and t.revoked_at is null and ts.secret_hash = encode(extensions.digest(coalesce(p_till_secret, ''), 'sha256'), 'hex');
  if v_till.id is null then return jsonb_build_object('ok', false, 'error', 'This device is not a registered till'); end if;
  select organisation_id into v_org from public.shops where id = v_till.shop_id;
  if not private.licence_ok(v_org) then return jsonb_build_object('ok', false, 'error', 'This shop''s CannaPOS licence is suspended. Ask your manager.'); end if;
  if not private.org_flag(v_org, 'payroll_on') then return jsonb_build_object('ok', false, 'error', 'The staff clock is switched off'); end if;
  select * into s from public.staff where staff_code = upper(trim(p_staff_code)) and active and shop_id = v_till.shop_id and role in ('budtender', 'manager');
  if s.id is null then return jsonb_build_object('ok', false, 'error', 'Staff ID or PIN is wrong'); end if;
  v_bad := private.pin_problem(s.id, p_pin);
  if v_bad is not null then return jsonb_build_object('ok', false, 'error', case when v_bad = 'That PIN is wrong' then 'Staff ID or PIN is wrong' else v_bad end); end if;
  if coalesce(p_action, 'status') <> 'status' then
    begin
      perform private.clock_do(s.id, v_till.shop_id, p_action, 'till');
    exception when raise_exception then
      return private.clock_state(s.id) || jsonb_build_object('ok', false, 'error', sqlerrm);
    end;
  else perform private.close_forgotten(s.id); end if;
  return private.clock_state(s.id) || jsonb_build_object('ok', true);
end $$;

-- The signed-in person's own clock (owners and managers in the app, and anything a till saved while offline).
create or replace function public.my_clock(p_action text, p_shop_id uuid default null, p_at timestamptz default null) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v public.staff := private.pay_member(); v_shop uuid := coalesce(v.shop_id, p_shop_id);
begin
  if coalesce(p_action, 'status') <> 'status' then
    if v_shop is null or not public.can_access_shop(v_shop) then raise exception 'Choose a shop first'; end if;
    perform private.clock_do(v.id, v_shop, p_action, case when v.role = 'budtender' then 'till' else 'app' end, p_at);
  else perform private.close_forgotten(v.id); end if;
  return private.clock_state(v.id);
end $$;

-- ───────────────────────── Who may approve whose hours ─────────────────────────
-- Managers: budtenders of their own shop. Owners: everyone. Nobody their own, except a sole owner.
create or replace function private.may_approve(me public.staff, t public.staff) returns boolean
language sql stable security definer set search_path = public
as $$
  select t.id is not null and t.organisation_id = me.organisation_id and case
    when me.role = 'owner' then t.id <> me.id or not exists (select 1 from public.staff o where o.organisation_id = me.organisation_id and o.role = 'owner' and o.active and o.id <> me.id and o.user_id is not null)
    when me.role = 'manager' then t.role = 'budtender' and t.shop_id = me.shop_id and t.id <> me.id
    else false end
$$;

create or replace function private.time_target(p_staff uuid) returns public.staff
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); t public.staff;
begin
  select * into t from public.staff where id = p_staff and organisation_id = me.organisation_id;
  if t.id is null or (me.role = 'manager' and t.shop_id is distinct from me.shop_id) then raise exception 'Person not found'; end if;
  if not private.may_approve(me, t) then
    raise exception '%', case when t.id = me.id then 'You can''t change or approve your own hours. Ask the owner' else 'Only the owner can change this person''s hours' end; end if;
  return t;
end $$;

create or replace function private.day_paid(p_staff uuid, p_from date, p_to date) returns boolean
language plpgsql stable security definer set search_path = public
as $$
begin
  return exists (select 1 from public.pay_runs r join public.pay_run_people p on p.run_id = r.id
    where p.staff_id = p_staff and p.included and r.status in ('approved', 'paid') and r.kind <> 'bonus' and r.period_from <= p_to and r.period_to >= p_from);
end $$;

-- Add or fix a shift. p_breaks = [{"start": "...", "end": "..."}]. The original is kept in time_edits.
create or replace function public.save_time_entry(p_id uuid, p_staff_id uuid, p_in timestamptz, p_out timestamptz, p_breaks jsonb, p_reason text, p_shop_id uuid default null) returns uuid
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); t public.staff; e public.time_entries; v_old jsonb; v_id uuid := p_id; v_shop uuid; v_day date; v_old_day date; b jsonb; v_last timestamptz;
begin
  perform private.pay_lock(me.organisation_id);
  t := private.time_target(p_staff_id);
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why you are changing this'; end if;
  if p_in is null or p_out is null or p_out <= p_in then raise exception 'The end must be after the start'; end if;
  if p_out - p_in > interval '24 hours' then raise exception 'A shift can''t be longer than 24 hours'; end if;
  if p_out > now() + interval '2 minutes' then raise exception 'Hours can''t be in the future'; end if;
  if v_id is not null then
    select * into e from public.time_entries where id = v_id and staff_id = t.id and status <> 'void' for update;
    if e.id is null then raise exception 'Shift not found'; end if;
    v_shop := e.shop_id; v_old_day := private.shift_day(e.clock_in, e.clock_out, private.tz_of(v_shop));
    v_old := jsonb_build_object('in', e.clock_in, 'out', e.clock_out, 'status', e.status, 'breaks',
      (select coalesce(jsonb_agg(jsonb_build_object('start', start_at, 'end', end_at) order by start_at), '[]') from public.time_breaks where entry_id = e.id));
  else
    v_shop := coalesce(t.shop_id, p_shop_id);
    if v_shop is null or not public.can_access_shop(v_shop) then raise exception 'Choose a shop first'; end if;
  end if;
  v_day := private.shift_day(p_in, p_out, private.tz_of(v_shop));
  if exists (select 1 from public.timesheet_days where staff_id = t.id and day in (v_day, v_old_day)) then raise exception 'That day is approved and locked. Reopen it first'; end if;
  if private.day_paid(t.id, v_day, v_day) or (v_old_day is not null and private.day_paid(t.id, v_old_day, v_old_day)) then raise exception 'That day is already paid. Add a correction to the next pay run instead'; end if;
  if exists (select 1 from public.time_entries x where x.staff_id = t.id and x.status in ('done', 'open') and x.id is distinct from v_id
              and x.clock_in < p_out and coalesce(x.clock_out, now()) > p_in) then raise exception 'This overlaps another shift'; end if;
  if v_id is null then
    insert into public.time_entries (organisation_id, shop_id, staff_id, clock_in, clock_out, status, source, edited, created_by)
    values (me.organisation_id, v_shop, t.id, p_in, p_out, 'done', 'manager', true, me.id) returning id into v_id;
  else
    update public.time_entries set clock_in = p_in, clock_out = p_out, status = 'done', edited = true where id = v_id;
    delete from public.time_breaks where entry_id = v_id;
  end if;
  v_last := p_in;
  for b in select x from jsonb_array_elements(coalesce(p_breaks, '[]')) x order by x ->> 'start' loop
    if (b ->> 'start')::timestamptz < v_last or (b ->> 'end')::timestamptz <= (b ->> 'start')::timestamptz or (b ->> 'end')::timestamptz > p_out then
      raise exception 'Breaks must be inside the shift and not overlap'; end if;
    v_last := (b ->> 'end')::timestamptz;
    insert into public.time_breaks (organisation_id, entry_id, start_at, end_at) values (me.organisation_id, v_id, (b ->> 'start')::timestamptz, v_last);
  end loop;
  insert into public.time_edits (organisation_id, staff_id, entry_id, day, action, reason, before, after, edited_by)
  values (me.organisation_id, t.id, v_id, v_day, case when p_id is null then 'added' else 'changed' end, trim(p_reason), v_old,
          jsonb_build_object('in', p_in, 'out', p_out, 'breaks', coalesce(p_breaks, '[]')), me.id);
  return v_id;
end $$;

create or replace function public.void_time_entry(p_id uuid, p_reason text) returns void
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); e public.time_entries; v_day date;
begin
  perform private.pay_lock(me.organisation_id);
  select * into e from public.time_entries where id = p_id and organisation_id = me.organisation_id and status <> 'void' for update;
  if e.id is null then raise exception 'Shift not found'; end if;
  perform private.time_target(e.staff_id);
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why you are removing this'; end if;
  v_day := private.shift_day(e.clock_in, e.clock_out, private.tz_of(e.shop_id));
  if exists (select 1 from public.timesheet_days where staff_id = e.staff_id and day = v_day) then raise exception 'That day is approved and locked. Reopen it first'; end if;
  update public.time_entries set status = 'void', edited = true where id = e.id;
  insert into public.time_edits (organisation_id, staff_id, entry_id, day, action, reason, before, edited_by)
  values (me.organisation_id, e.staff_id, e.id, v_day, 'removed', trim(p_reason), jsonb_build_object('in', e.clock_in, 'out', e.clock_out, 'status', e.status), me.id);
end $$;

-- Fills in normal working hours for a stretch of days (a paper register, or a first month on CannaPOS).
-- Skips holidays, leave, days off and any day that already has hours. Nothing is approved by this.
create or replace function public.fill_normal_hours(p_staff_id uuid, p_from date, p_to date, p_start time, p_reason text, p_shop_id uuid default null) returns int
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); t public.staff; v_shop uuid; v_tz text; d date; k public.pay_terms; v_len int; v_meal int; v_in timestamptz; v_id uuid; n int := 0;
begin
  perform private.pay_lock(me.organisation_id);
  t := private.time_target(p_staff_id);
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why you are filling these in'; end if;
  if p_start is null or p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then raise exception 'Choose a start time and up to two months'; end if;
  v_shop := coalesce(t.shop_id, p_shop_id);
  if v_shop is null or not public.can_access_shop(v_shop) then raise exception 'Choose a shop first'; end if;
  v_tz := private.tz_of(v_shop);
  v_meal := (private.org_settings(me.organisation_id) ->> 'meal_minutes')::int;
  if private.terms_on(t.id, p_to) is null then raise exception 'The owner must add pay terms for this person first'; end if;
  for d in select x.day from private.time_days(t.id, p_from, p_to) x where x.normal_day and x.worked = 0 and x.leave_kind is null order by 1 loop
    continue when exists (select 1 from public.public_holidays h where h.day = d) or private.day_paid(t.id, d, d)
      or exists (select 1 from public.timesheet_days a where a.staff_id = t.id and a.day = d);
    k := private.terms_on(t.id, d); v_len := private.day_minutes(k); v_in := (d + p_start) at time zone v_tz;
    if v_len <= 300 then v_meal := 0; else v_meal := (private.org_settings(me.organisation_id) ->> 'meal_minutes')::int; end if;
    continue when v_in + make_interval(mins => v_len + v_meal) > now()
      or exists (select 1 from public.time_entries e where e.staff_id = t.id and e.status <> 'void' and e.clock_in < v_in + make_interval(mins => v_len + v_meal) and coalesce(e.clock_out, e.clock_in + interval '14 hours') > v_in);
    insert into public.time_entries (organisation_id, shop_id, staff_id, clock_in, clock_out, status, source, edited, created_by)
    values (me.organisation_id, v_shop, t.id, v_in, v_in + make_interval(mins => v_len + v_meal), 'done', 'manager', true, me.id) returning id into v_id;
    if v_meal > 0 then
      insert into public.time_breaks (organisation_id, entry_id, start_at, end_at) values (me.organisation_id, v_id, v_in + make_interval(mins => (v_len / 2)), v_in + make_interval(mins => (v_len / 2) + v_meal));
    end if;
    insert into public.time_edits (organisation_id, staff_id, entry_id, day, action, reason, after, edited_by)
    values (me.organisation_id, t.id, v_id, d, 'filled in', trim(p_reason), jsonb_build_object('in', v_in, 'minutes', v_len), me.id);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Approves every day with hours in the range and locks them. Refuses while a shift is open or has no clock-out.
create or replace function public.approve_hours(p_staff_id uuid, p_from date, p_to date) returns int
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); t public.staff; n int;
begin
  perform private.pay_lock(me.organisation_id);
  t := private.time_target(p_staff_id);
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then raise exception 'Choose up to two months'; end if;
  perform private.close_forgotten(t.id);
  if exists (select 1 from public.time_entries e where e.staff_id = t.id and e.status in ('open', 'missing')
              and private.shift_day(e.clock_in, null, private.tz_of(e.shop_id)) between p_from and p_to) then
    raise exception '% still has a shift without a clock-out. Fix it first', t.full_name; end if;
  insert into public.timesheet_days (staff_id, day, organisation_id, approved_by)
  select distinct t.id, private.shift_day(e.clock_in, e.clock_out, private.tz_of(e.shop_id)), me.organisation_id, me.id
    from public.time_entries e where e.staff_id = t.id and e.status = 'done'
     and private.shift_day(e.clock_in, e.clock_out, private.tz_of(e.shop_id)) between p_from and p_to
  on conflict (staff_id, day) do nothing;
  get diagnostics n = row_count;
  if n > 0 then perform private.pay_event(me.organisation_id, me.id, 'HOURS_APPROVED', t.id::text,
    jsonb_build_object('name', t.full_name, 'from', p_from, 'to', p_to, 'days', n) || case when t.id = me.id then '{"own_hours": true}'::jsonb else '{}' end); end if;
  return n;
end $$;

create or replace function public.reopen_hours(p_staff_id uuid, p_day date, p_reason text) returns void
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); t public.staff; v_by uuid;
begin
  perform private.pay_lock(me.organisation_id);
  if me.role <> 'owner' then raise exception 'Only the owner can reopen approved hours'; end if;
  t := private.time_target(p_staff_id);
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Say why you are reopening this day'; end if;
  if private.day_paid(t.id, p_day, p_day) then raise exception 'That day is already paid. Add a correction to the next pay run instead'; end if;
  delete from public.timesheet_days where staff_id = t.id and day = p_day returning approved_by into v_by;
  if v_by is null then raise exception 'That day isn''t approved'; end if;
  insert into public.time_edits (organisation_id, staff_id, day, action, reason, before, edited_by)
  values (me.organisation_id, t.id, p_day, 'reopened', trim(p_reason), jsonb_build_object('approved_by', v_by), me.id);
end $$;

-- ───────────────────────── Timesheets screen ─────────────────────────
create or replace function private.timesheet_person(s public.staff, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_tz text := private.tz_of(s.shop_id); v_late int := (private.org_settings(s.organisation_id) ->> 'late_after_minutes')::int; v_days jsonb; v_tot jsonb;
begin
  with td as (select * from private.time_days(s.id, p_from, p_to)),
  en as (select e.*, private.shift_day(e.clock_in, e.clock_out, private.tz_of(e.shop_id)) as day,
                coalesce((select jsonb_agg(jsonb_build_object('start', b.start_at, 'end', b.end_at) order by b.start_at) from public.time_breaks b where b.entry_id = e.id), '[]') as brk,
                (select max(b.end_at - b.start_at) from public.time_breaks b where b.entry_id = e.id) as longest
           from public.time_entries e where e.staff_id = s.id and e.status <> 'void' and e.clock_in >= (p_from - 2)::timestamp at time zone v_tz and e.clock_in < (p_to + 2)::timestamp at time zone v_tz),
  ro as (select r.day, min((r.day + r.start_time) at time zone v_tz) as starts, jsonb_agg(jsonb_build_object('start', to_char(r.start_time, 'HH24:MI'), 'end', to_char(r.end_time, 'HH24:MI')) order by r.start_time) as shifts
           from public.roster_shifts r where r.staff_id = s.id and r.published_at is not null and r.day between p_from and p_to group by r.day),
  x as (select td.*, ro.shifts, a.approved_at, ap.full_name as approved_name,
          (select jsonb_agg(jsonb_build_object('id', en.id, 'in', en.clock_in, 'out', en.clock_out, 'status', en.status, 'source', en.source, 'offline', en.offline, 'edited', en.edited, 'breaks', en.brk) order by en.clock_in) from en where en.day = td.day) as entries,
          (select jsonb_build_object('from', min(g.started_at), 'to', max(coalesce(g.ended_at, g.last_seen_at))) from public.staff_shifts g
            where g.staff_id = s.id and (g.started_at at time zone v_tz)::date = td.day having count(*) > 0) as till_log,
          array_remove(array[
            case when exists (select 1 from en where en.day = td.day and en.status = 'missing') then 'missing' end,
            case when exists (select 1 from en where en.day = td.day and en.status = 'open') then 'open' end,
            case when ro.starts is not null and (select min(clock_in) from en where en.day = td.day) > ro.starts + make_interval(mins => v_late) then 'late' end,
            case when ro.starts is not null and (select min(clock_in) from en where en.day = td.day) < ro.starts - interval '30 minutes' then 'early' end,
            case when ro.starts is not null and ro.starts < now() - interval '1 hour' and td.leave_kind is null and not exists (select 1 from en where en.day = td.day) then 'absent' end,
            case when exists (select 1 from en where en.day = td.day and en.status = 'done' and en.clock_out - en.clock_in > interval '5 hours'
                                and coalesce(en.longest, interval '0') < make_interval(mins => least(60, (private.org_settings(s.organisation_id) ->> 'meal_minutes')::int) - 1)) then 'no_break' end,
            case when td.worked > 720 then 'long' end,
            case when td.worked > 0 and td.leave_kind is not null then 'on_leave' end,
            case when exists (select 1 from en where en.day = td.day and en.edited) then 'edited' end,
            case when exists (select 1 from en where en.day = td.day and en.offline) then 'offline' end], null) as flags
        from td left join ro on ro.day = td.day left join public.timesheet_days a on a.staff_id = s.id and a.day = td.day left join public.staff ap on ap.id = a.approved_by)
  select jsonb_agg(jsonb_build_object('day', x.day, 'worked', x.worked, 'ordinary', x.ordinary + x.topup, 'overtime', x.overtime, 'sunday', x.sunday, 'holiday', x.holiday,
           'holiday_off', x.holiday_off, 'night_hours', x.night_hours, 'leave', x.leave_kind, 'rostered', x.shifts, 'entries', coalesce(x.entries, '[]'), 'till_log', x.till_log,
           'flags', to_jsonb(x.flags), 'approved_at', x.approved_at, 'approved_by', x.approved_name) order by x.day),
         jsonb_build_object('worked', sum(x.worked), 'ordinary', sum(x.ordinary + x.topup), 'overtime', sum(x.overtime), 'sunday', sum(x.sunday), 'holiday', sum(x.holiday), 'night_hours', sum(x.night_hours),
           'to_approve', count(*) filter (where x.worked > 0 and x.approved_at is null), 'problems', count(*) filter (where x.flags && array['missing']))
    into v_days, v_tot from x;
  return jsonb_build_object('staff_id', s.id, 'name', s.full_name, 'role', s.role, 'staff_code', s.staff_code, 'days', v_days, 'totals', v_tot);
end $$;

create or replace function public.timesheets(p_shop_id uuid, p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_lead();
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 41 then raise exception 'Choose up to six weeks'; end if;
  perform private.close_forgotten(s.id) from public.staff s where s.shop_id = p_shop_id or s.id = me.id;
  return jsonb_build_object('from', p_from, 'to', p_to, 'people', coalesce((
    select jsonb_agg(private.timesheet_person(s, p_from, p_to) || jsonb_build_object('can_approve', private.may_approve(me, s)) order by s.full_name)
      from public.staff s where s.organisation_id = me.organisation_id
       and (s.shop_id = p_shop_id or (s.role = 'owner' and me.role = 'owner' and (exists (select 1 from public.pay_profiles p where p.staff_id = s.id and p.on_payroll) or exists (select 1 from public.time_entries e where e.staff_id = s.id))))
       and (s.active or exists (select 1 from public.time_entries e where e.staff_id = s.id and e.clock_in >= p_from::timestamp at time zone private.tz_of(p_shop_id) and e.clock_in < (p_to + 1)::timestamp at time zone private.tz_of(p_shop_id)))), '[]'),
    'holidays', coalesce((select jsonb_object_agg(day, name) from public.public_holidays where day between p_from and p_to), '{}'));
end $$;

create or replace function public.time_history(p_staff_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); t public.staff;
begin
  select * into t from public.staff where id = p_staff_id and organisation_id = me.organisation_id and (me.role = 'owner' or shop_id = me.shop_id);
  if t.id is null then raise exception 'Person not found'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('day', x.day, 'action', x.action, 'reason', x.reason, 'before', x.before, 'after', x.after, 'by', b.full_name, 'at', x.at) order by x.at desc)
    from public.time_edits x join public.staff b on b.id = x.edited_by where x.staff_id = t.id and x.day between p_from and p_to), '[]');
end $$;

-- ───────────────────────── Roster ─────────────────────────
create or replace function private.shift_minutes(r public.roster_shifts) returns int
language sql immutable set search_path = ''
as $$ select (((extract(epoch from r.end_time - r.start_time) / 60)::int + 1440) % 1440) - r.break_minutes $$;

create or replace function public.roster(p_shop_id uuid, p_monday date) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_lead(); v_tz text := private.tz_of(p_shop_id); v_open boolean;
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if extract(isodow from p_monday) <> 1 then raise exception 'A roster week starts on a Monday'; end if;
  v_open := me.role = 'owner' and private.pay_is_open();
  return (with sh as (
      select r.*, private.shift_minutes(r) as mins, (r.day + r.start_time) at time zone v_tz as s_at,
             (r.day + r.end_time + case when r.end_time < r.start_time then interval '1 day' else interval '0' end) at time zone v_tz as e_at
        from public.roster_shifts r where r.shop_id = p_shop_id and r.day between p_monday - 1 and p_monday + 6),
    wk as (select * from sh where day >= p_monday),
    warn as (
      select w.staff_id, null::date as day, format('%s hours planned, more than 45', round(sum(w.mins) / 60.0, 1)) as text from wk w group by w.staff_id having sum(w.mins) between 2701 and 3300
      union all select w.staff_id, null, format('%s hours planned: more than 10 hours of overtime', round(sum(w.mins) / 60.0, 1)) from wk w group by w.staff_id having sum(w.mins) > 3300
      union all select w.staff_id, w.day, 'Longer than 12 hours' from wk w where w.mins > 720
      union all select b.staff_id, b.day, 'Less than 12 hours'' rest since the last shift' from wk b join sh a on a.staff_id = b.staff_id and a.id <> b.id and a.e_at <= b.s_at and b.s_at - a.e_at < interval '12 hours' and a.day <> b.day
      union all select w.staff_id, w.day, 'On approved leave' from wk w where exists (select 1 from public.leave_requests l where l.staff_id = w.staff_id and l.status = 'approved' and w.day between l.from_day and l.to_day)
      union all select w.staff_id, w.day, 'Public holiday: ' || h.name from wk w join public.public_holidays h on h.day = w.day)
    select jsonb_build_object('monday', p_monday,
      'staff', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.full_name, 'role', s.role, 'minutes', coalesce((select sum(mins) from wk where staff_id = s.id), 0)) order by s.role, s.full_name)
                          from public.staff s where s.shop_id = p_shop_id and s.active), '[]'),
      'shifts', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'staff_id', staff_id, 'day', day, 'start', to_char(start_time, 'HH24:MI'), 'end', to_char(end_time, 'HH24:MI'), 'break', break_minutes, 'minutes', mins, 'published', published_at is not null) order by day, start_time) from wk), '[]'),
      'warnings', coalesce((select jsonb_agg(jsonb_build_object('staff_id', staff_id, 'day', day, 'text', text)) from warn), '[]'),
      'leave', coalesce((select jsonb_agg(jsonb_build_object('staff_id', l.staff_id, 'from', l.from_day, 'to', l.to_day)) from public.leave_requests l join public.staff s on s.id = l.staff_id
                          where s.shop_id = p_shop_id and l.status = 'approved' and l.from_day <= p_monday + 6 and l.to_day >= p_monday), '[]'),
      'holidays', coalesce((select jsonb_object_agg(day, name) from public.public_holidays where day between p_monday and p_monday + 6), '{}'),
      'minutes', (select coalesce(sum(mins), 0) from wk),
      'cost_cents', case when v_open then (select coalesce(sum(round(wk.mins * private.hourly_cents(private.terms_on(wk.staff_id, wk.day), wk.day) / 60.0)), 0) from wk) end,
      'last_week_sales_cents', case when me.role = 'owner' then (select coalesce(sum(total_cents), 0) from public.sales where shop_id = p_shop_id and status = 'completed'
          and created_at >= (p_monday - 7)::timestamp at time zone v_tz and created_at < p_monday::timestamp at time zone v_tz) end));
end $$;

create or replace function private.roster_target(p_shop uuid, p_staff uuid) returns public.staff
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_lead();
begin
  if not public.can_access_shop(p_shop) then raise exception 'No access to this shop'; end if;
  if p_staff is not null and not exists (select 1 from public.staff where id = p_staff and shop_id = p_shop and active) then raise exception 'This person doesn''t work at this shop'; end if;
  return me;
end $$;

create or replace function public.save_roster_shift(p_id uuid, p_shop_id uuid, p_staff_id uuid, p_day date, p_start time, p_end time, p_break int) returns uuid
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.roster_target(p_shop_id, p_staff_id); v_id uuid := p_id; r public.roster_shifts;
begin
  if p_staff_id is null or p_day is null or p_start is null or p_end is null or p_start = p_end then raise exception 'Choose a person, a day and two different times'; end if;
  r.start_time := p_start; r.end_time := p_end; r.break_minutes := coalesce(p_break, 60);
  if private.shift_minutes(r) <= 0 then raise exception 'The break is longer than the shift'; end if;
  perform 1 from public.staff where id = p_staff_id for update;
  if exists (select 1 from public.roster_shifts x where x.staff_id = p_staff_id and x.id is distinct from p_id and x.day between p_day - 1 and p_day + 1
       and tsrange(x.day + x.start_time, x.day + x.end_time + case when x.end_time < x.start_time then interval '1 day' else interval '0' end)
        && tsrange(p_day + p_start, p_day + p_end + case when p_end < p_start then interval '1 day' else interval '0' end)) then raise exception 'This person already has a shift at that time'; end if;
  if v_id is null then
    insert into public.roster_shifts (organisation_id, shop_id, staff_id, day, start_time, end_time, break_minutes, created_by)
    values (me.organisation_id, p_shop_id, p_staff_id, p_day, p_start, p_end, r.break_minutes, me.id) returning id into v_id;
  else
    update public.roster_shifts set staff_id = p_staff_id, day = p_day, start_time = p_start, end_time = p_end, break_minutes = r.break_minutes, published_at = null
     where id = v_id and shop_id = p_shop_id returning id into v_id;
    if v_id is null then raise exception 'Shift not found'; end if;
  end if;
  return v_id;
end $$;

create or replace function public.delete_roster_shift(p_id uuid) returns void
language plpgsql security definer set search_path = public
as $$
declare v_shop uuid;
begin
  select shop_id into v_shop from public.roster_shifts where id = p_id;
  if v_shop is null then raise exception 'Shift not found'; end if;
  perform private.roster_target(v_shop, null);
  delete from public.roster_shifts where id = p_id;
end $$;

-- p_action: 'publish' shows the week to staff; 'copy' fills it from the week before (only people with nothing planned yet).
create or replace function public.roster_week(p_shop_id uuid, p_monday date, p_action text) returns int
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.roster_target(p_shop_id, null); n int;
begin
  if extract(isodow from p_monday) <> 1 then raise exception 'A roster week starts on a Monday'; end if;
  perform private.pay_lock(me.organisation_id);
  if p_action = 'publish' then
    update public.roster_shifts set published_at = now() where shop_id = p_shop_id and day between p_monday and p_monday + 6 and published_at is null;
  elsif p_action = 'copy' then
    insert into public.roster_shifts (organisation_id, shop_id, staff_id, day, start_time, end_time, break_minutes, created_by)
    select r.organisation_id, r.shop_id, r.staff_id, r.day + 7, r.start_time, r.end_time, r.break_minutes, me.id
      from public.roster_shifts r join public.staff s on s.id = r.staff_id and s.active and s.shop_id = p_shop_id
     where r.shop_id = p_shop_id and r.day between p_monday - 7 and p_monday - 1
       and not exists (select 1 from public.roster_shifts x where x.staff_id = r.staff_id and x.day between p_monday and p_monday + 6);
  else raise exception 'Unknown roster action'; end if;
  get diagnostics n = row_count;
  return n;
end $$;

-- ───────────────────────── Leave ─────────────────────────
-- Days left on a date, worked out from the start date, the days they work and what they took. Returns null where the law gives no right yet.
create or replace function private.leave_balance(p_staff uuid, p_kind text, p_day date) returns numeric
language plpgsql stable security definer set search_path = public
as $$
declare p public.pay_profiles; t public.pay_terms; o public.leave_openings; v_from date; v_dpw int; v_bal numeric; v_to date; v_cycle date;
begin
  select * into p from public.pay_profiles where staff_id = p_staff;
  t := private.terms_on(p_staff, p_day);
  if t.id is null then t := private.terms_on(p_staff, current_date + 366); end if;
  if p.staff_id is null or t.id is null then return null; end if;
  select * into o from public.leave_openings where staff_id = p_staff and kind = p_kind and as_at <= p_day;
  v_dpw := cardinality(t.normal_days);
  v_to := least(p_day, coalesce(p.end_date, p_day));
  if p_kind = 'annual' then
    v_from := greatest(p.start_date, coalesce(o.as_at, p.start_date));
    -- Three weeks a year (two with a clause 10 agreement), earned a little every day.
    v_bal := coalesce(o.days, 0) + greatest(0, v_to - v_from + 1) * (case when t.clause10 then 2 else 3 end) * v_dpw / 365.25
             - coalesce((select sum(part) from private.leave_days(p_staff, v_from, p_day) where kind = 'annual'), 0);
  elsif p_kind = 'sick' then
    if t.clause10 then return 0; end if;
    v_cycle := p.start_date;
    while v_cycle + interval '36 months' <= p_day loop v_cycle := (v_cycle + interval '36 months')::date; end loop;
    if o.as_at is not null and o.as_at >= v_cycle then
      v_bal := o.days - coalesce((select sum(part) from private.leave_days(p_staff, o.as_at, p_day) where kind = 'sick'), 0);
    elsif v_cycle = p.start_date and p_day < p.start_date + interval '6 months' then
      -- First 6 months: one day for every 26 worked.
      v_bal := floor((select count(distinct private.shift_day(e.clock_in, e.clock_out, private.tz_of(e.shop_id))) from public.time_entries e
                       where e.staff_id = p_staff and e.status = 'done' and e.clock_in < (p_day + 1)::timestamptz) / 26.0)
               - coalesce((select sum(part) from private.leave_days(p_staff, v_cycle, p_day) where kind = 'sick'), 0);
    else
      v_bal := v_dpw * 6 - coalesce((select sum(part) from private.leave_days(p_staff, v_cycle, p_day) where kind = 'sick'), 0);
    end if;
  elsif p_kind = 'family' then
    if t.clause10 or v_dpw < 4 or p_day < p.start_date + interval '4 months' then return 0; end if;
    v_cycle := p.start_date;
    while v_cycle + interval '12 months' <= p_day loop v_cycle := (v_cycle + interval '12 months')::date; end loop;
    if o.as_at is not null and o.as_at >= v_cycle then v_bal := o.days - coalesce((select sum(part) from private.leave_days(p_staff, o.as_at, p_day) where kind = 'family'), 0);
    else v_bal := 3 - coalesce((select sum(part) from private.leave_days(p_staff, v_cycle, p_day) where kind = 'family'), 0); end if;
  end if;
  return round(v_bal, 2);
end $$;

create or replace function private.leave_json(l public.leave_requests) returns jsonb
language sql stable security definer set search_path = public
as $$
  select jsonb_build_object('id', l.id, 'staff_id', l.staff_id, 'name', s.full_name, 'role', s.role, 'kind', l.kind, 'from', l.from_day, 'to', l.to_day, 'half_day', l.half_day, 'note', l.note,
    'doctor_note_on', l.doctor_note_on, 'status', l.status, 'asked_at', l.asked_at, 'decided_by', d.full_name, 'decided_at', l.decided_at,
    'days', (select coalesce(sum(case when l.half_day then 0.5 else 1 end), 0) from generate_series(l.from_day, l.to_day, interval '1 day') g
              where extract(isodow from g)::int = any(coalesce((private.terms_on(l.staff_id, g::date)).normal_days, array[1,2,3,4,5])) and not exists (select 1 from public.public_holidays h where h.day = g::date)))
  from public.staff s left join public.staff d on d.id = l.decided_by where s.id = l.staff_id
$$;

create or replace function public.ask_leave(p_ref uuid, p_staff_id uuid, p_kind text, p_from date, p_to date, p_half boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_member(); t public.staff; l public.leave_requests;
begin
  if p_ref is null then raise exception 'Missing reference'; end if;
  perform private.pay_lock(me.organisation_id);
  select * into l from public.leave_requests where ref = p_ref;
  if l.id is not null then
    if l.asked_by <> me.id then raise exception 'This was already sent'; end if;
    return private.leave_json(l); end if;
  if p_staff_id is null or p_staff_id = me.id then t := me; else t := private.time_target(p_staff_id); end if;
  if p_from is null or p_to is null or p_to < p_from then raise exception 'The last day must be on or after the first day'; end if;
  if p_from < private.today_for(t.id) - 90 then raise exception 'That is too long ago. Ask the owner'; end if;
  if exists (select 1 from public.leave_requests where staff_id = t.id and status in ('pending', 'approved') and from_day <= p_to and to_day >= p_from) then raise exception 'There is already leave for some of these days'; end if;
  -- Sick leave never keeps a note: health details don't belong here.
  insert into public.leave_requests (ref, organisation_id, staff_id, kind, from_day, to_day, half_day, note, asked_by)
  values (p_ref, me.organisation_id, t.id, p_kind, p_from, p_to, coalesce(p_half, false), case when p_kind in ('sick', 'family', 'parental') then null else nullif(trim(coalesce(p_note, '')), '') end, me.id) returning * into l;
  return private.leave_json(l);
end $$;

-- p_action: approve, decline, cancel (an approved one that didn't happen), doctor_note (seen today).
create or replace function public.decide_leave(p_id uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_member(); l public.leave_requests;
begin
  perform private.pay_lock(me.organisation_id);
  select * into l from public.leave_requests where id = p_id and organisation_id = me.organisation_id for update;
  if l.id is null then raise exception 'Leave not found'; end if;
  if p_action = 'cancel' and l.staff_id = me.id and l.status = 'pending' then
    update public.leave_requests set status = 'cancelled', decided_by = me.id, decided_at = now() where id = l.id returning * into l;
    return private.leave_json(l);
  end if;
  perform private.time_target(l.staff_id);
  if p_action = 'doctor_note' then update public.leave_requests set doctor_note_on = private.today_for(l.staff_id) where id = l.id returning * into l; return private.leave_json(l); end if;
  if private.day_paid(l.staff_id, l.from_day, l.to_day) then raise exception 'Some of these days are already paid. Add a correction to the next pay run instead'; end if;
  if p_action = 'approve' and l.status = 'pending' then l.status := 'approved';
  elsif p_action = 'decline' and l.status = 'pending' then l.status := 'declined';
  elsif p_action = 'cancel' and l.status = 'approved' then l.status := 'cancelled';
  else raise exception 'This request was already decided'; end if;
  update public.leave_requests set status = l.status, decided_by = me.id, decided_at = now() where id = l.id returning * into l;
  perform private.pay_event(me.organisation_id, me.id, 'LEAVE_' || upper(l.status), l.staff_id::text, jsonb_build_object('from', l.from_day, 'to', l.to_day));
  return private.leave_json(l);
end $$;

create or replace function private.leave_left(p_staff uuid, p_day date) returns jsonb
language sql stable security definer set search_path = public
as $$ select jsonb_build_object('annual', private.leave_balance(p_staff, 'annual', p_day), 'sick', private.leave_balance(p_staff, 'sick', p_day), 'family', private.leave_balance(p_staff, 'family', p_day)) $$;

create or replace function public.leave_board(p_shop_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare me public.staff := private.pay_lead();
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  return jsonb_build_object(
    'people', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.full_name, 'role', s.role, 'can_decide', private.may_approve(me, s), 'left', private.leave_left(s.id, private.today_for(s.id))) order by s.full_name)
       from public.staff s where s.organisation_id = me.organisation_id and s.active and (s.shop_id = p_shop_id or (me.role = 'owner' and s.role = 'owner' and exists (select 1 from public.pay_profiles p where p.staff_id = s.id and p.on_payroll)))), '[]'),
    'requests', coalesce((select jsonb_agg(private.leave_json(l) || jsonb_build_object('can_decide', private.may_approve(me, s)) order by (l.status = 'pending') desc, l.from_day desc)
       from public.leave_requests l join public.staff s on s.id = l.staff_id where l.organisation_id = me.organisation_id and (s.shop_id = p_shop_id or (me.role = 'owner' and s.role = 'owner')) and (l.status = 'pending' or l.to_day > current_date - 180)), '[]'));
end $$;

create or replace function public.set_leave_opening(p_staff_id uuid, p_kind text, p_days numeric, p_as_at date) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_member();
begin
  if me.role <> 'owner' then raise exception 'Only the owner can set this'; end if;
  if not exists (select 1 from public.staff where id = p_staff_id and organisation_id = me.organisation_id) then raise exception 'Person not found'; end if;
  insert into public.leave_openings (staff_id, kind, organisation_id, days, as_at, set_by) values (p_staff_id, p_kind, me.organisation_id, p_days, p_as_at, me.id)
    on conflict (staff_id, kind) do update set days = excluded.days, as_at = excluded.as_at, set_by = excluded.set_by, set_at = now();
  perform private.pay_event(me.organisation_id, me.id, 'LEAVE_OPENING_SET', p_staff_id::text, jsonb_build_object('kind', p_kind));
  return private.leave_left(p_staff_id, private.today_for(p_staff_id));
end $$;

-- The signed-in person's own hours, shifts and leave.
create or replace function public.my_time() returns jsonb
language plpgsql security definer set search_path = public
as $$
declare me public.staff := private.pay_member(); v_today date := private.today_for(me.id); v_mon date := date_trunc('week', v_today::timestamp)::date;
begin
  perform private.close_forgotten(me.id);
  return jsonb_build_object('clock', private.clock_state(me.id), 'week', private.timesheet_person(me, v_mon, v_mon + 6), 'last_week', private.timesheet_person(me, v_mon - 7, v_mon - 1),
    'shifts', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'start', to_char(start_time, 'HH24:MI'), 'end', to_char(end_time, 'HH24:MI'), 'break', break_minutes) order by day, start_time)
                         from public.roster_shifts where staff_id = me.id and published_at is not null and day between v_today and v_today + 21), '[]'),
    'leave', private.leave_left(me.id, v_today),
    'requests', coalesce((select jsonb_agg(private.leave_json(l) order by l.from_day desc) from public.leave_requests l where l.staff_id = me.id and (l.status = 'pending' or l.to_day > v_today - 120)), '[]'));
end $$;

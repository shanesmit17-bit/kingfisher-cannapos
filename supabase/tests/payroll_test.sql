-- Payroll tests: the worked example, the pay rules and who may see what. Uses its own business. Any failed check fails CI.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.same(got anyelement, want anyelement, what text) returns void language plpgsql as $$
begin if got is distinct from want then raise exception 'FAILED: % (got %, want %)', what, got, want; end if; end $$;
create or replace function pg_temp.as_user(uid text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false), set_config('request.jwt.claims', json_build_object('aal', 'aal2', 'session_id', uid)::text, false), null::void
$$;
create or replace function pg_temp.fails_with(stmt text, pat text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then if sqlerrm ilike pat then return true; end if; raise notice 'other error: %', sqlerrm; return false; end $$;
grant execute on all functions in schema pg_temp to public;

-- ───────────── A business with an owner, a manager and four budtenders ─────────────
insert into auth.users select ('00000000-0000-0000-0001-0000000000' || x)::uuid, 'pay' || x || '@example.com' from unnest(array['01','02','03','04','05','06','07']) x;
insert into auth.sessions select id, id from auth.users where id::text like '00000000-0000-0000-0001-%' on conflict do nothing;
insert into licences (owner_email, business_name, package, shops_allowed) values ('pay01@example.com', 'Pay Test', 'lifetime', 5), ('pay07@example.com', 'Other Pay', 'lifetime', 5);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0001-000000000007');
select public.bootstrap_organisation('Other Pay', 'Other Shop', 'OP', 'Other Owner');
select pg_temp.as_user('00000000-0000-0000-0001-000000000001');
select public.bootstrap_organisation('Pay Test', 'Pay Shop', 'PT', 'Pat Owner');
reset role;
select set_config('p.org', id::text, false) from organisations where name = 'Pay Test';
select set_config('p.shop', id::text, false) from shops where organisation_id = current_setting('p.org')::uuid;
select set_config('p.owner', id::text, false) from staff where organisation_id = current_setting('p.org')::uuid;
set role service_role;
select set_config('p.mgr', (public.admin_create_staff(current_setting('p.owner')::uuid, '00000000-0000-0000-0001-000000000002', current_setting('p.shop')::uuid, 'Max Manager', 'manager', 'pay02@example.com', '222222')).id::text, false);
select set_config('p.a', (public.admin_create_staff(current_setting('p.owner')::uuid, '00000000-0000-0000-0001-000000000003', current_setting('p.shop')::uuid, 'Ann Hourly', 'budtender', null, '333333')).id::text, false);
select set_config('p.b', (public.admin_create_staff(current_setting('p.owner')::uuid, '00000000-0000-0000-0001-000000000004', current_setting('p.shop')::uuid, 'Ben Hourly', 'budtender', null, '444444')).id::text, false);
select set_config('p.c', (public.admin_create_staff(current_setting('p.owner')::uuid, '00000000-0000-0000-0001-000000000005', current_setting('p.shop')::uuid, 'Cleo Salary', 'budtender', null, '555555')).id::text, false);
select set_config('p.d', (public.admin_create_staff(current_setting('p.owner')::uuid, '00000000-0000-0000-0001-000000000006', current_setting('p.shop')::uuid, 'Dan Parttime', 'budtender', null, '666666')).id::text, false);
select public.admin_update_staff(current_setting('p.owner')::uuid, current_setting('p.owner')::uuid, null, '111111');
reset role;
set role authenticated;
select set_config('p.till', till_id::text, false), set_config('p.secret', till_secret, false) from public.register_till(current_setting('p.shop')::uuid, 'Pay till');

-- ───────────── Off by default: nothing works, nothing shows ─────────────
select pg_temp.check(not (public.pay_status() ->> 'on')::boolean, 'payroll is off for a new business');
select pg_temp.check(pg_temp.fails_with($$select public.pay_unlock('111111')$$, '%switched off%'), 'off: pay can''t be opened');
select pg_temp.check((public.payroll_attention() ->> 'on') = 'false', 'off: no dashboard counts');
reset role; set role service_role;
select pg_temp.check((public.staff_clock_check((select staff_code from staff where id = current_setting('p.a')::uuid), '333333', current_setting('p.till')::uuid, current_setting('p.secret'), 'in') ->> 'error') like '%switched off%', 'off: no clock');
reset role; set role authenticated;
select public.set_business_settings('{"payroll_on": true, "commission_on": true, "paye_ref": "7123456789"}');
select pg_temp.check(pg_temp.fails_with($$select public.set_business_settings('{"pay_hours_week": 50}')$$, '%1 to 45%'), 'settings: no more than 45 hours');

-- ───────────── The PIN ─────────────
select pg_temp.check(pg_temp.fails_with($$select public.payroll_home()$$, 'PAY_LOCKED%'), 'pay is closed until the PIN is typed');
select pg_temp.check((public.pay_unlock('999999') ->> 'ok') = 'false', 'a wrong PIN does not open pay');
select pg_temp.check((public.pay_unlock('111111') ->> 'ok') = 'true', 'the right PIN opens pay');

select public.save_pay_profile(s::uuid, jsonb_build_object('start_date', '2026-06-01', 'birth_date', '1995-05-05', 'overtime_agreed', true, 'commission_agreed', true, 'payslip_email', 'person@example.com', 'job_title', 'Budtender'))
  from unnest(array[current_setting('p.a'), current_setting('p.b'), current_setting('p.c'), current_setting('p.d')]) s;
select pg_temp.check((public.add_pay_terms(current_setting('p.a')::uuid, '{"effective_from":"2026-06-01","basis":"hourly","rate_cents":4000,"commission_pct":1,"hours_week":45,"normal_days":[1,2,3,4,5],"wage_grade":"sales_assistant"}') -> 'terms' -> 0 ->> 'min_cents') = '3468', 'the legal minimum for the job is shown');
select public.add_pay_terms(current_setting('p.b')::uuid, '{"effective_from":"2026-06-01","basis":"hourly","rate_cents":3800,"hours_week":45,"normal_days":[1,2,3,4,5],"wage_grade":"cashier"}');
select public.add_pay_terms(current_setting('p.c')::uuid, '{"effective_from":"2026-06-01","basis":"monthly","rate_cents":1650000,"hours_week":45,"normal_days":[1,2,3,4,5],"wage_grade":"sales_assistant"}');
select public.add_pay_terms(current_setting('p.d')::uuid, '{"effective_from":"2026-06-01","basis":"hourly","rate_cents":4200,"hours_week":24,"normal_days":[1,2,3,4],"wage_grade":"sales_assistant"}');
select pg_temp.check(pg_temp.fails_with(format($$select public.save_pay_private(%L, '{"id_number":"9505055800086"}')$$, current_setting('p.a')), '%SA ID%'), 'a wrong ID number is refused');
select public.save_pay_private(current_setting('p.a')::uuid, '{"tax_number":"0123456789","account_number":"62001234567","bank_name":"FNB","branch_code":"250655","account_type":"current"}');
select pg_temp.same(public.reveal_pay_number(current_setting('p.a')::uuid, 'bank'), '62001234567'::text, 'the owner can show the account number');
reset role;
select pg_temp.check((select count(*) from audit_log where action = 'PAY_NUMBER_SHOWN' and organisation_id = current_setting('p.org')::uuid and shop_id is null) = 1, 'showing a number is logged where managers can''t read it');
select pg_temp.check((select bank_enc::text from pay_private where staff_id = current_setting('p.a')::uuid) not like '%62001234567%', 'the account number is stored encrypted');

-- ───────────── January 2027, the worked example ─────────────
create or replace function pg_temp.shift(p_staff text, p_in timestamp, p_out timestamp, p_meal boolean default true) returns void language plpgsql as $$
declare v uuid;
begin
  insert into time_entries (organisation_id, shop_id, staff_id, clock_in, clock_out, status, source, created_by)
  values (current_setting('p.org')::uuid, current_setting('p.shop')::uuid, p_staff::uuid, p_in at time zone 'Africa/Johannesburg', p_out at time zone 'Africa/Johannesburg', 'done', 'till', p_staff::uuid) returning id into v;
  if p_meal then insert into time_breaks (organisation_id, entry_id, start_at, end_at) values (current_setting('p.org')::uuid, v, (p_in + interval '4 hours') at time zone 'Africa/Johannesburg', (p_in + interval '5 hours') at time zone 'Africa/Johannesburg'); end if;
end $$;
select pg_temp.shift(s, d + time '08:00', d + time '18:00') from unnest(array[current_setting('p.a'), current_setting('p.b')]) s, generate_series('2027-01-04'::timestamp, '2027-01-29', interval '1 day') d where extract(isodow from d) <= 5;
select pg_temp.shift(current_setting('p.a'), '2027-01-16 08:00', '2027-01-16 14:00', false);
select pg_temp.shift(current_setting('p.a'), '2027-01-24 09:00', '2027-01-24 14:00', false);
select pg_temp.shift(current_setting('p.d'), d + time '09:00', d + time '16:00') from generate_series('2027-01-04'::timestamp, '2027-01-28', interval '1 day') d where extract(isodow from d) <= 4;
-- Own sales of R62 000 without VAT, after a voided one and one in February that must not count.
set role authenticated;
select set_config('p.cat', (select id::text from categories where organisation_id = current_setting('p.org')::uuid and name = 'Accessories'), false);
select set_config('p.prod', (public.save_product(null, jsonb_build_object('category_id', current_setting('p.cat'), 'name', 'Papers', 'price_cents', 2500, 'vat_rate', 15), null)).id::text, false);
select set_config('p.sup', (public.save_supplier(null, 'Paper Co', null, null, null, null, false)).id::text, false);
select set_config('p.batch', (public.receive_stock(current_setting('p.shop')::uuid, current_setting('p.prod')::uuid, current_setting('p.sup')::uuid, 'B1', 1000, 100, null, null)).id::text, false);
reset role;
create or replace function pg_temp.sale(p_staff text, p_at timestamptz, p_net bigint, p_void timestamptz default null) returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  insert into sales (id, organisation_id, shop_id, till_id, staff_id, sale_no, client_ref, total_cents, vat_cents, created_at, offline_at, status, voided_at)
  values (v, current_setting('p.org')::uuid, current_setting('p.shop')::uuid, current_setting('p.till')::uuid, p_staff::uuid, 'T-' || left(v::text, 8), v, round(p_net * 1.15), round(p_net * 0.15), p_at, p_at, case when p_void is null then 'completed' else 'voided' end::sale_status, p_void);
  insert into sale_lines (sale_id, product_id, batch_id, name, sell_by, qty, unit_price_cents, line_cents, vat_rate, vat_cents)
  values (v, current_setting('p.prod')::uuid, current_setting('p.batch')::uuid, 'Papers', 'unit', 1, round(p_net * 1.15), round(p_net * 1.15), 15, round(p_net * 0.15));
  return v;
end $$;
select set_config('p.sale', pg_temp.sale(current_setting('p.a'), '2027-01-31 23:30+02', 6200000)::text, false);
select pg_temp.sale(current_setting('p.a'), '2027-01-12 12:00+02', 100000, '2027-01-12 13:00+02');
select pg_temp.sale(current_setting('p.a'), '2027-02-01 00:30+02', 100000);

set role authenticated;
select set_config('p.run', public.start_pay_run('{"ref":"10000000-0000-0000-0000-000000000001","kind":"regular","from":"2027-01-01","to":"2027-01-31","pay_date":"2027-01-29"}') ->> 'id', false);
select pg_temp.check((public.start_pay_run('{"ref":"10000000-0000-0000-0000-000000000001"}') ->> 'id') = current_setting('p.run'), 'starting the same run twice gives the same run');
select pg_temp.check(public.pay_run(current_setting('p.run')::uuid) -> 'people' -> 0 -> 'problems' @> '[{"level":"red"}]', 'hours that are not approved stop the run');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_pay_run(%L, 'fine', now())$$, current_setting('p.run')), 'Fix this first%'), 'and the run can''t be approved');
select public.approve_hours(s::uuid, '2027-01-01', '2027-01-31') from unnest(array[current_setting('p.a'), current_setting('p.b'), current_setting('p.d')]) s;
select public.add_pay_debt(jsonb_build_object('ref', '20000000-0000-0000-0000-000000000001', 'staff_id', current_setting('p.a'), 'kind', 'advance', 'amount_cents', 50000, 'given_on', '2027-01-10', 'agreement_on', '2027-01-10'));
select pg_temp.check(pg_temp.fails_with(format($$select public.add_pay_debt(jsonb_build_object('ref', gen_random_uuid(), 'staff_id', %L, 'kind', 'loan', 'amount_cents', 50000))$$, current_setting('p.a')), '%signed agreement%'), 'no deduction without a signed agreement');
select public.add_pay_line(current_setting('p.run')::uuid, jsonb_build_object('ref', '30000000-0000-0000-0000-000000000001', 'staff_id', current_setting('p.b'), 'code', 'commission', 'amount_cents', 54000));
select public.rework_pay_run(current_setting('p.run')::uuid);
reset role;
create or replace function pg_temp.who(p_run text, p_staff text) returns jsonb language sql as $$ select x from jsonb_array_elements(public.pay_run(p_run::uuid) -> 'people') x where x ->> 'staff_id' = p_staff $$;
create or replace function pg_temp.sums(p_run text, p_staff text) returns text language sql as $$ select concat_ws(' ', w ->> 'gross', w ->> 'paye', w ->> 'uif', w ->> 'net') from pg_temp.who(p_run, p_staff) w $$;
create or replace function pg_temp.line(p_run text, p_staff text, p_code text) returns bigint language sql as $$ select sum((l ->> 'amount')::bigint)::bigint from jsonb_array_elements(pg_temp.who(p_run, p_staff) -> 'lines') l where l ->> 'code' = p_code $$;
grant execute on all functions in schema pg_temp to public;
set role authenticated;
select pg_temp.same(pg_temp.line(current_setting('p.run'), current_setting('p.a'), 'ordinary'), 720000::bigint, 'ordinary hours');
select pg_temp.same(pg_temp.line(current_setting('p.run'), current_setting('p.a'), 'holiday_off'), 36000::bigint, 'New Year''s Day, not worked');
select pg_temp.same(pg_temp.line(current_setting('p.run'), current_setting('p.a'), 'overtime'), 36000::bigint, 'overtime');
select pg_temp.same(pg_temp.line(current_setting('p.run'), current_setting('p.a'), 'sunday'), 40000::bigint, 'Sunday');
select pg_temp.same(pg_temp.line(current_setting('p.run'), current_setting('p.a'), 'commission'), 62000::bigint, 'commission without VAT, voids or February');
select pg_temp.same(pg_temp.sums(current_setting('p.run'), current_setting('p.a')), '894000 12420 8320 823260'::text, 'worked example, hourly with commission');
select pg_temp.same(pg_temp.sums(current_setting('p.run'), current_setting('p.b')), '772200 0 7182 765018'::text, 'worked example, no tax');
select pg_temp.same(pg_temp.sums(current_setting('p.run'), current_setting('p.c')), '1650000 148500 16500 1485000'::text, 'worked example, salary');
select pg_temp.same(pg_temp.sums(current_setting('p.run'), current_setting('p.d')), '403200 0 4032 399168'::text, 'worked example, part-time');
select pg_temp.same((select concat_ws(' ', t ->> 'gross', t ->> 'paye', t ->> 'uif', t ->> 'deductions', t ->> 'net') from (select public.pay_run(current_setting('p.run')::uuid) -> 'totals' as t) x), '3719400 160920 36034 50000 3472446'::text, 'run totals');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_pay_run(%L, '', now())$$, current_setting('p.run')), '%warnings%'), 'warnings need a reason');
select pg_temp.same(public.approve_pay_run(current_setting('p.run')::uuid, 'Test run', now()) ->> 'status', 'approved'::text, 'the owner approves');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_pay_run(%L, 'again', now())$$, current_setting('p.run')), '%already approved%'), 'approving twice does nothing');
select pg_temp.check(pg_temp.fails_with(format($$select public.add_pay_line(%L, jsonb_build_object('ref', gen_random_uuid(), 'staff_id', %L, 'code', 'bonus', 'amount_cents', 100))$$, current_setting('p.run'), current_setting('p.b')), '%locked%'), 'an approved run is locked');
select pg_temp.same((select concat_ws(' ', e ->> 'total', e ->> 'paye', e ->> 'uif', e ->> 'sdl', e ->> 'due') from public.emp201('2027-01-15') e), '232988 160920 72068 0 2027-02-05'::text, 'EMP201 figures and due date');
select pg_temp.same((select x -> 'codes' ->> '3601' from jsonb_array_elements(public.year_pack(2027) -> 'people') x where x ->> 'name' = 'Ann Hourly'), '796000'::text, 'year pack: normal income');
select pg_temp.same((select x -> 'codes' ->> '3607' from jsonb_array_elements(public.year_pack(2027) -> 'people') x where x ->> 'name' = 'Ann Hourly'), '36000'::text, 'year pack: overtime has its own code');
select pg_temp.check((public.pay_list(current_setting('p.run')::uuid) -> 0 ->> 'account') = '62001234567', 'the bank list has the full account number');
reset role;
select pg_temp.check(pg_temp.fails_with(format('update pay_run_lines set amount_cents = 1 where run_id = %L', current_setting('p.run')), '%locked%') and pg_temp.fails_with(format('update payslips set body = ''{}'' where run_id = %L', current_setting('p.run')), '%can''t be changed%')
   and pg_temp.fails_with(format('update pay_runs set pay_date = pay_date + 1 where id = %L', current_setting('p.run')), '%locked%'), 'a locked run refuses changes inside the database too');
set role authenticated;
select pg_temp.check(pg_temp.fails_with(format($$select public.add_pay_terms(%L, '{"effective_from":"2027-01-15","basis":"hourly","rate_cents":9000,"hours_week":45,"normal_days":[1],"wage_grade":"cashier"}')$$, current_setting('p.a')), '%already paid%'), 'pay terms can''t change inside a paid period');
select pg_temp.check(pg_temp.fails_with(format($$select public.reopen_hours(%L, '2027-01-04', 'mistake')$$, current_setting('p.a')), '%already paid%'), 'paid hours stay locked');

-- ───────────── Who sees what ─────────────
-- The manager, with viewing off and on.
select pg_temp.as_user('00000000-0000-0000-0001-000000000002');
select pg_temp.check(pg_temp.fails_with('select public.' || f, '%owner%'), 'a manager is refused: ' || f) from unnest(array['payroll_home()', 'pay_debts_list()', $$pay_unlock('222222')$$, $$emp201('2027-01-01')$$, 'year_pack(2027)',
  format('pay_run(%L)', current_setting('p.run')), format('pay_list(%L)', current_setting('p.run')), format('pay_person(%L)', current_setting('p.a')), format('reveal_pay_number(%L, ''id'')', current_setting('p.a')), format('save_pay_profile(%L, ''{}'')', current_setting('p.a')),
  format('add_pay_terms(%L, ''{}'')', current_setting('p.a')), format('approve_pay_run(%L, ''x'', now())', current_setting('p.run')), format('mark_paid(%L, ''{}'')', current_setting('p.run')), format('cancel_pay_run(%L, ''mine'')', current_setting('p.run')), format('trial_payslip(%L, %L)', current_setting('p.run'), current_setting('p.a')),
  'start_pay_run(''{}'')', 'add_pay_debt(''{}'')', format('decide_short(%L, ''write_off'', ''{}'')', current_setting('p.run')), format('payslip_email_info(%L)', current_setting('p.run')), format('staff_payslips(%L, ''222222'')', current_setting('p.a')), format('set_leave_opening(%L, ''annual'', 5, ''2027-01-01'')', current_setting('p.a'))]) f;
select pg_temp.check((public.payroll_report('2027-01-01', '2027-01-31') ->> 'money') = 'false' and public.payroll_report('2027-01-01', '2027-01-31')::text not like '%wages_cents%', 'a manager gets hours, never money');
select pg_temp.check(public.business_settings() ->> 'paye_ref' is null, 'a manager can''t see the tax reference');
select pg_temp.check(public.roster(current_setting('p.shop')::uuid, '2027-01-04') ->> 'cost_cents' is null, 'the roster shows a manager no cost');
select pg_temp.check((select count(*) from audit_log where table_name = 'payroll') = 0, 'payroll log entries are hidden from managers');
select pg_temp.check(pg_temp.fails_with('select * from public.' || t, '%permission denied%'), 'no direct reading: ' || t) from unnest(array['payroll_rates','public_holidays','pay_profiles','pay_private','pay_terms','pay_unlocks','time_entries','time_breaks','time_edits','timesheet_days','roster_shifts','leave_requests','leave_openings','pay_runs','pay_run_people','pay_run_lines','pay_debts','payslips','payslip_emails']) t;
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_hours(%L, '2027-01-01', '2027-01-31')$$, current_setting('p.mgr')), '%own hours%'), 'a manager can''t approve their own hours');
select pg_temp.as_user('00000000-0000-0000-0001-000000000001');
select public.set_business_settings('{"managers_view_payslips": true}');
select pg_temp.as_user('00000000-0000-0000-0001-000000000002');
select pg_temp.check((public.staff_payslips(current_setting('p.a')::uuid, '000000') ->> 'ok') = 'false', 'switched on, a manager still needs their PIN');
select pg_temp.same(jsonb_array_length(public.staff_payslips(current_setting('p.a')::uuid, '222222') -> 'slips'), 1, 'switched on, a manager sees a budtender''s payslip');
select pg_temp.check(pg_temp.fails_with(format($$select public.staff_payslips(%L, '222222')$$, current_setting('p.owner')), '%own shop%'), 'but never the owner''s');
select pg_temp.same(jsonb_array_length(public.my_payslips('222222') -> 'slips'), 0, 'a manager''s own list is their own only');

-- The budtender on the till: own payslip with a fresh PIN, and nothing else.
reset role; set role service_role;
select set_config('p.entry', coalesce(entry::text, ''), false) from public.pin_login_check((select staff_code from staff where id = current_setting('p.a')::uuid), '333333', current_setting('p.till')::uuid, current_setting('p.secret'));
reset role; set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0001-000000000003');
select public.claim_pin_session(current_setting('p.entry')::uuid);
select pg_temp.check((public.my_payslips('123123') ->> 'ok') = 'false', 'a payslip needs the right PIN');
select pg_temp.same(public.my_payslips('333333') -> 'slips' -> 0 -> 'body' ->> 'net', '823260'::text, 'a budtender sees their own payslip');
select pg_temp.same(public.my_payslips('333333') -> 'slips' -> 0 -> 'body' -> 'ytd' ->> 'gross', '894000'::text, 'with year to date');
select pg_temp.check(pg_temp.fails_with(format($$select public.staff_payslips(%L, '333333')$$, current_setting('p.b')), '%manager or owner%'), 'and nobody else''s');
select pg_temp.check(pg_temp.fails_with($$select public.timesheets(current_setting('p.shop')::uuid, '2027-01-01', '2027-01-31')$$, '%manager or owner%'), 'nor the timesheets');
select pg_temp.check(public.my_time() ? 'clock', 'my time works');

-- The clock on the till: another person clocks in without signing the seller out.
reset role; set role service_role;
select pg_temp.same(public.staff_clock_check((select staff_code from staff where id = current_setting('p.mgr')::uuid), '222222', current_setting('p.till')::uuid, current_setting('p.secret'), 'in') ->> 'state', 'in'::text, 'clock in');
select pg_temp.check((public.staff_clock_check((select staff_code from staff where id = current_setting('p.mgr')::uuid), '222222', current_setting('p.till')::uuid, current_setting('p.secret'), 'in') ->> 'error') like '%already clocked in%', 'not twice');
select pg_temp.same(public.staff_clock_check((select staff_code from staff where id = current_setting('p.mgr')::uuid), '222222', current_setting('p.till')::uuid, current_setting('p.secret'), 'break') ->> 'state', 'break'::text, 'break');
select pg_temp.check((public.staff_clock_check((select staff_code from staff where id = current_setting('p.mgr')::uuid), '222222', current_setting('p.till')::uuid, 'wrong', 'out') ->> 'ok') = 'false', 'an unknown device can''t clock anyone');
reset role; set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0001-000000000003');
select pg_temp.check(public.session_ok(), 'the person selling stays signed in');

-- Another business's owner gets nothing.
select pg_temp.as_user('00000000-0000-0000-0001-000000000007');
select public.set_business_settings('{"payroll_on": true}');
reset role; set role service_role;
select public.admin_update_staff(id, id, null, '777777') from staff where user_id = '00000000-0000-0000-0001-000000000007';
reset role; set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0001-000000000007');
select public.pay_unlock('777777');
select pg_temp.check(pg_temp.fails_with('select public.' || f, '%not found%') or pg_temp.fails_with('select public.' || f, '%No access%') or pg_temp.fails_with('select public.' || f, '%first%'), 'another business is refused: ' || f) from unnest(array[
  format('pay_run(%L)', current_setting('p.run')), format('pay_person(%L)', current_setting('p.a')), format('staff_payslips(%L)', current_setting('p.a')), format('pay_list(%L)', current_setting('p.run')), format('cancel_pay_run(%L, ''mine'')', current_setting('p.run')),
  format('add_pay_terms(%L, ''{}'')', current_setting('p.a')), format('save_pay_profile(%L, ''{}'')', current_setting('p.a')), format('timesheets(%L, ''2027-01-01'', ''2027-01-31'')', current_setting('p.shop')), format('save_time_entry(null, %L, now() - interval ''2 hours'', now(), ''[]'', ''test'')', current_setting('p.a'))]) f;
select pg_temp.check((public.payroll_home() ->> 'runs') = '[]', 'another business sees no runs');
select pg_temp.check(pg_temp.fails_with('select public.console_payroll()', '%%'), 'an owner can''t open the rates console');

-- ───────────── Till shorts wait for the owner ─────────────
reset role;
insert into cash_ups (id, organisation_id, shop_id, till_id, staff_id, period_start, period_end, expected_cash_cents, counted_cash_cents, variance_cents, card_cents, account_cents, sales_count, sales_cents, refunds_cents)
values ('40000000-0000-0000-0000-000000000001', current_setting('p.org')::uuid, current_setting('p.shop')::uuid, current_setting('p.till')::uuid, current_setting('p.b')::uuid, '2027-02-02 08:00+02', '2027-02-02 18:00+02', 500000, 200000, -300000, 0, 0, 1, 1, 0);
insert into cash_up_approvals (cash_up_id, organisation_id, shop_id, approved_by, method) select '40000000-0000-0000-0000-000000000001', current_setting('p.org')::uuid, current_setting('p.shop')::uuid, current_setting('p.mgr')::uuid, (select coalesce(min(m), 'screen') from (select (regexp_matches(pg_get_constraintdef(oid), '''([a-z_]+)''', 'g'))[1] as m from pg_constraint where conrelid = 'cash_up_approvals'::regclass and contype = 'c') x);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0001-000000000001');
select pg_temp.same((public.payroll_attention() ->> 'shorts'), '1'::text, 'an approved short waits for the owner');
select set_config('p.short', public.pay_debts_list() -> 0 ->> 'id', false);

-- ───────────── February: rules one by one ─────────────
reset role;
-- B: a 46-hour week over 5 days, a 3-hour Saturday (paid as 4), a Sunday night shift, sick leave.
select pg_temp.shift(current_setting('p.b'), '2027-02-01 08:00', '2027-02-01 19:00');                                                       -- 10 h: 9 normal, 1 overtime
select pg_temp.shift(current_setting('p.b'), d + time '08:00', d + time '18:00') from generate_series('2027-02-02'::timestamp, '2027-02-05', interval '1 day') d;
select pg_temp.same((select concat_ws(' ', sum(ordinary), sum(overtime)) from private.time_days(current_setting('p.b')::uuid, '2027-02-01', '2027-02-07')), '2700 60'::text, '46 hours in 5 days: 45 normal and 1 overtime');
select pg_temp.shift(current_setting('p.b'), '2027-02-09 08:00', '2027-02-09 11:00', false);
select pg_temp.same((select concat_ws(' ', ordinary, topup) from private.time_days(current_setting('p.b')::uuid, '2027-02-09', '2027-02-09')), '180 60'::text, '3 hours are paid as 4');
-- Saturday 22:00 to Sunday 06:00: most of it is Sunday, so all of it is.
select pg_temp.shift(current_setting('p.b'), '2027-02-13 22:00', '2027-02-14 06:00', false);
select pg_temp.same((select concat_ws(' ', day, sunday, sunday_times, night_hours) from private.time_days(current_setting('p.b')::uuid, '2027-02-13', '2027-02-14') where worked > 0), '2027-02-14 480 2 8'::text, 'a shift over midnight follows the day with most of it');
-- Friday 22:00 to Saturday 06:00 stays on Friday.
select pg_temp.shift(current_setting('p.b'), '2027-02-19 22:00', '2027-02-20 06:00', false);
select pg_temp.same((select day::text from private.time_days(current_setting('p.b')::uuid, '2027-02-19', '2027-02-20') where worked > 0), '2027-02-19'::text, 'an ordinary night shift stays on the day it started');
-- The Sunday minimum: 4 hours on a Sunday at 2 times (8) is less than a day's wage (9).
select pg_temp.shift(current_setting('p.a'), '2027-02-07 09:00', '2027-02-07 13:00', false);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0001-000000000001');
select pg_temp.check(pg_temp.fails_with(format($$select public.decide_short(%L, 'deduct', '{"note":"short"}')$$, current_setting('p.short')), '%signed agreement%'), 'deducting needs the agreement');
select pg_temp.check(pg_temp.fails_with(format($$select public.decide_short(%L, 'deduct', '{"note":"short","agreement_on":"2026-06-01","heard_note":"said sorry"}')$$, current_setting('p.short')), '%their fault%'), 'and that it was their fault');
reset role;
-- A refund in February of January's sale comes off February's commission.
insert into refunds (id, organisation_id, shop_id, till_id, sale_id, staff_id, method, amount_cents, reason, created_at) values ('50000000-0000-0000-0000-000000000001', current_setting('p.org')::uuid, current_setting('p.shop')::uuid, current_setting('p.till')::uuid, current_setting('p.sale')::uuid, current_setting('p.mgr')::uuid, 'card', 230000, 'returned', '2027-02-10 10:00+02');
insert into refund_lines (refund_id, sale_line_id, qty, amount_cents) select '50000000-0000-0000-0000-000000000001', id, 0.1, 230000 from sale_lines where sale_id = current_setting('p.sale')::uuid;
set role authenticated;
select public.approve_hours(s::uuid, '2027-02-01', '2027-02-28') from unnest(array[current_setting('p.a'), current_setting('p.b')]) s;
select set_config('p.feb', public.start_pay_run('{"ref":"10000000-0000-0000-0000-000000000002","kind":"regular","from":"2027-02-01","to":"2027-02-28","pay_date":"2027-02-26"}') ->> 'id', false);
select pg_temp.same(coalesce(pg_temp.line(current_setting('p.feb'), current_setting('p.b'), 'shortage'), 0), 0::bigint, 'a short that is not decided never touches pay');
select pg_temp.same(public.decide_short(current_setting('p.short')::uuid, 'deduct', jsonb_build_object('note', 'agreed', 'agreement_on', '2026-06-01', 'heard_note', 'Gave wrong change', 'their_fault', true)) ->> 'status', 'active'::text, 'the owner approves the deduction');
select pg_temp.check(pg_temp.fails_with(format($$select public.decide_short(%L, 'write_off', '{"note":"changed"}')$$, current_setting('p.short')), '%already decided%'), 'a decision is made once');
select public.rework_pay_run(current_setting('p.feb')::uuid);
select pg_temp.same(pg_temp.line(current_setting('p.feb'), current_setting('p.b'), 'shortage'), floor((pg_temp.who(current_setting('p.feb'), current_setting('p.b')) ->> 'gross')::bigint * 0.25)::bigint, 'a short takes no more than a quarter of the pay');
select pg_temp.same(pg_temp.line(current_setting('p.feb'), current_setting('p.b'), 'night'), round(16 * 3800 * 0.1)::bigint, 'night allowance');
select pg_temp.same(pg_temp.line(current_setting('p.feb'), current_setting('p.a'), 'sunday') + pg_temp.line(current_setting('p.feb'), current_setting('p.a'), 'sunday_min'), 36000::bigint, 'a short Sunday pays at least a day''s wage');
select pg_temp.check(pg_temp.line(current_setting('p.feb'), current_setting('p.a'), 'commission') is null, 'refunds never make commission negative');
select pg_temp.check(pg_temp.who(current_setting('p.feb'), current_setting('p.c')) -> 'tax' ? 'year_check', 'the last run of the tax year shows the yearly check');
reset role;
select pg_temp.same((select commission_carry from pay_run_people where run_id = current_setting('p.feb')::uuid and staff_id = current_setting('p.a')::uuid), -1000::bigint, 'what is left comes off later commission');

-- Cancelling: only while nobody is paid, and it voids the payslips.
set role authenticated;
select public.approve_pay_run(current_setting('p.feb')::uuid, 'Test run', now());
select pg_temp.check(pg_temp.fails_with(format($$select public.cancel_pay_run(%L, 'oops')$$, current_setting('p.run')), '%later pay run%'), 'the newest run is cancelled first');
select public.cancel_pay_run(current_setting('p.feb')::uuid, 'Wrong month');
select public.mark_paid(current_setting('p.run')::uuid, array[current_setting('p.a')::uuid]);
select pg_temp.check(pg_temp.fails_with(format($$select public.cancel_pay_run(%L, 'oops')$$, current_setting('p.run')), '%already paid%'), 'a paid run can''t be cancelled');
select pg_temp.same(public.mark_paid(current_setting('p.run')::uuid, array[current_setting('p.b')::uuid, current_setting('p.c')::uuid, current_setting('p.d')::uuid]) ->> 'status', 'paid'::text, 'everyone paid finishes the run');

-- March: a raise, and no tax rates yet.
select public.add_pay_terms(current_setting('p.c')::uuid, '{"effective_from":"2027-03-16","basis":"monthly","rate_cents":2000000,"hours_week":45,"normal_days":[1,2,3,4,5],"wage_grade":"sales_assistant"}');
select set_config('p.mar', public.start_pay_run('{"ref":"10000000-0000-0000-0000-000000000003","kind":"regular","from":"2027-03-01","to":"2027-03-31","pay_date":"2027-03-25"}') ->> 'id', false);
select pg_temp.check(public.pay_run(current_setting('p.mar')::uuid) -> 'problems' @> '[{"level":"red"}]', 'no new tax rates: the run stops');
select pg_temp.same(pg_temp.line(current_setting('p.mar'), current_setting('p.c'), 'salary'), (round(1650000 * 11 / 23.0) + round(2000000 * 12 / 23.0))::bigint, 'a raise in the middle of the month is split by working days');
select public.cancel_pay_run(current_setting('p.mar')::uuid, null);

-- A bonus run on its own.
select set_config('p.bonus', public.start_pay_run(jsonb_build_object('ref', '10000000-0000-0000-0000-000000000004', 'kind', 'bonus', 'pay_date', '2027-02-15', 'staff_ids', jsonb_build_array(current_setting('p.c')))) ->> 'id', false);
select public.add_pay_line(current_setting('p.bonus')::uuid, jsonb_build_object('ref', gen_random_uuid(), 'staff_id', current_setting('p.c'), 'code', 'bonus', 'amount_cents', 1650000));
-- R198 000 a year is taxed at 18%; the bonus takes it to R214 500, still 18%.
select pg_temp.same((pg_temp.who(current_setting('p.bonus'), current_setting('p.c')) ->> 'paye')::bigint, 297000::bigint, 'a bonus is taxed on top of the year');
select public.cancel_pay_run(current_setting('p.bonus')::uuid, null);

-- A changed PIN closes pay. Wrong tries lock it.
reset role; set role service_role;
select public.admin_update_staff(current_setting('p.owner')::uuid, current_setting('p.owner')::uuid, null, '121212');
reset role; set role authenticated;
select pg_temp.check(pg_temp.fails_with($$select public.payroll_home()$$, 'PAY_LOCKED%'), 'a new PIN closes pay');
select public.pay_unlock('000000') from generate_series(1, 5);
select pg_temp.check((public.pay_unlock('121212') ->> 'error') like 'Too many%', 'five wrong PINs lock it');
reset role;

-- ───────────── Tax sums ─────────────
create or replace function pg_temp.tax(p_year_rand numeric, p_age int default 30, p_med int default 0) returns numeric language sql as $$ select round(private.year_tax(p_year_rand * 100, p_age, p_med, (private.pay_rate('income_tax', '2027-01-01')).value, (private.pay_rate('medical_credits', '2027-01-01')).value)) $$;
select pg_temp.same(pg_temp.tax(99000), 0::numeric, 'R99 000 a year: no tax');
select pg_temp.same(pg_temp.tax(153250, 65), 0::numeric, 'R153 250 at 65: no tax');
select pg_temp.same(pg_temp.tax(171300, 75), 0::numeric, 'R171 300 at 75: no tax');
select pg_temp.same(pg_temp.tax(r), (t - 17820) * 100, 'bracket edge R' || r) from (values (245100::numeric, 44118::numeric), (383100, 79998), (530200, 125599), (695800, 185215), (887000, 259783), (1878600, 666339)) v(r, t);
select pg_temp.same(pg_temp.tax(245200), (44118 + 26 - 17820)::numeric * 100, 'just over the first bracket');
select pg_temp.same(pg_temp.tax(200000, 30, 3), (36000 - 17820 - 12 * 1006)::numeric * 100, 'medical credits for three people');
select pg_temp.check(pg_temp.fails_with($$select private.check_rate('income_tax', jsonb_set((private.pay_rate('income_tax', '2027-01-01')).value || '{"tax_year":2028,"to":"2028-02-29"}', '{brackets,2,1}', '8999800'), '2027-03-01')$$, '%does not follow%'), 'a mistyped bracket is caught');
select private.check_rate(kind, value, effective_from) from payroll_rates;

-- Every payroll function is closed to people who aren't signed in.
select pg_temp.check(not has_function_privilege('anon', p.oid, 'execute'), 'not for strangers: ' || p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname in ('public', 'private') and (p.proname ~ 'pay|slip|emp201|year_pack|hours|roster|leave|clock|time_entry|timesheet|my_time|decide_short|emp201|fill_' ) and p.proname not in ('payment_due');
select pg_temp.check(not has_function_privilege('authenticated', 'public.staff_clock_check(text,text,uuid,text,text)', 'execute') and not has_function_privilege('authenticated', 'private.pay_calc(uuid)', 'execute'), 'inner functions are closed to the app');
select private.payroll_upkeep();
select private.wipe_business(current_setting('p.org')::uuid);
select pg_temp.check(not exists (select 1 from pay_runs where organisation_id = current_setting('p.org')::uuid) and not exists (select 1 from organisations where id = current_setting('p.org')::uuid), 'wiping a test business takes its payroll along');
select 'ALL PAYROLL TESTS PASSED' as result;

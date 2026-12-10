-- Security tests for the Stage 1 foundations. Any failed check raises an error and fails CI.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.as_user(uid text, aal text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false), set_config('request.jwt.claims', json_build_object('aal', aal)::text, false), null::void
$$;
create or replace function pg_temp.fails(stmt text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return true; end $$;

insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1','owner@example.com'),
  ('00000000-0000-0000-0000-0000000000b1','bt@staff.example'),
  ('00000000-0000-0000-0000-0000000000c1','mgr@example.com'),
  ('00000000-0000-0000-0000-0000000000d1','stranger@example.com');

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
select pg_temp.check(public.bootstrap_organisation('Green Street Holdings','Green Street Brits','GS','Owner') is not null, 'owner can set up');
select pg_temp.check(pg_temp.fails($$select public.bootstrap_organisation('X','Y','XY','Z')$$), 'set-up only once');
select pg_temp.check((select count(*) from organisations) = 0, 'owner without two-step sees no business data');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((select count(*) from organisations) = 1, 'owner with two-step sees business');
reset role;

set role service_role;
select set_config('t.owner', (select id::text from staff where role = 'owner'), false);
select set_config('t.shop', (select id::text from shops limit 1), false);
select pg_temp.check((public.admin_create_staff(current_setting('t.owner')::uuid, '00000000-0000-0000-0000-0000000000b1', current_setting('t.shop')::uuid, 'Thandi', 'budtender', null, '123456')).staff_code like 'GS-%', 'owner adds budtender');
select public.admin_create_staff(current_setting('t.owner')::uuid, '00000000-0000-0000-0000-0000000000c1', current_setting('t.shop')::uuid, 'Mia', 'manager', 'mgr@example.com', '654321');
select set_config('t.bud', (select id::text from staff where role = 'budtender'), false);
select set_config('t.bud_code', (select staff_code from staff where role = 'budtender'), false);
reset role;

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select set_config('t.till', till_id::text, false), set_config('t.secret', till_secret, false) from public.register_till(current_setting('t.shop')::uuid, 'Till 01');
select public.set_staff_right(current_setting('t.bud')::uuid, 'approve_members', true);
select pg_temp.check(pg_temp.fails('select * from staff_pins'), 'PIN hashes unreadable');
select pg_temp.check(pg_temp.fails('select * from till_secrets'), 'till secrets unreadable');
select pg_temp.check(pg_temp.fails($$insert into staff (organisation_id, staff_code, full_name, role) values (gen_random_uuid(), 'X-1', 'Hack', 'owner')$$), 'no direct staff inserts');
reset role;

set role service_role;
select pg_temp.check((select ok from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.till')::uuid, current_setting('t.secret'))), 'right PIN on registered till works');
select pg_temp.check(not (select ok from public.pin_login_check(current_setting('t.bud_code'), '000000', current_setting('t.till')::uuid, current_setting('t.secret'))), 'wrong PIN fails');
select pg_temp.check(not (select ok from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.till')::uuid, repeat('0', 64))), 'unregistered device fails');
reset role;

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(public.has_right('approve_members'), 'granted budtender can approve');
select pg_temp.check((select count(*) from staff) = 1, 'budtender sees only themselves');
select pg_temp.check((select count(*) from audit_log) = 0, 'budtender cannot read audit log');
select pg_temp.check(pg_temp.fails(format($$select public.set_staff_right(%L, 'approve_members', false)$$, current_setting('t.bud'))), 'budtender cannot change rights');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal1');
select pg_temp.check((select count(*) from audit_log) = 0, 'manager without two-step sees no audit');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((select count(*) from staff) = 2, 'manager sees own shop staff');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check((select count(*) from staff) + (select count(*) from shops) + (select count(*) from audit_log) = 0, 'stranger sees nothing');
reset role;

select pg_temp.check(pg_temp.fails('update audit_log set action = $$x$$'), 'audit log cannot be edited');
select pg_temp.check(pg_temp.fails('delete from audit_log'), 'audit log cannot be deleted');

set role service_role;
select public.pin_login_check(current_setting('t.bud_code'), '111111', current_setting('t.till')::uuid, current_setting('t.secret')) from generate_series(1, 4);
select pg_temp.check((select message from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.till')::uuid, current_setting('t.secret'))) like 'Too many%', 'PIN locks after 5 wrong tries');
reset role;

select 'ALL SECURITY TESTS PASSED' as result;

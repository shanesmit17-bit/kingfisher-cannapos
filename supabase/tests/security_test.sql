-- Security tests for the Stage 1 foundations. Any failed check raises an error and fails CI.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.as_user(uid text, aal text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false), set_config('request.jwt.claims', json_build_object('aal', aal)::text, false), null::void
$$;
create or replace function pg_temp.fails(stmt text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return true; end $$;
create or replace function pg_temp.fails_with(stmt text, pat text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return sqlerrm ilike pat; end $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.as_user(text, text), pg_temp.fails(text), pg_temp.fails_with(text, text) to public;

insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1','owner@example.com'),
  ('00000000-0000-0000-0000-0000000000b1','bt@staff.example'),
  ('00000000-0000-0000-0000-0000000000c1','mgr@example.com'),
  ('00000000-0000-0000-0000-0000000000d1','stranger@example.com'),
  ('00000000-0000-0000-0000-0000000000e1','second@example.com');

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
select pg_temp.check(public.bootstrap_organisation('Green Street Holdings','Green Street Brits','GS','Owner') is not null, 'owner can set up');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1', 'aal1');
select pg_temp.check(pg_temp.fails_with($$select public.bootstrap_organisation('Second Business','Second Shop','SB','Second Owner')$$, '%already set up%'), 'set-up only once');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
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


-- ───────────── Stage 2: members ─────────────
select pg_temp.check(public.sa_id_birth_date('8001015009087') = '1980-01-01', 'valid SA ID gives birth date');
select pg_temp.check(public.sa_id_birth_date('8001015009088') is null, 'bad SA ID check digit rejected');
select pg_temp.check(public.norm_phone('082 123 4567') = '27821234567', 'phone normalised');

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select set_config('t.m1', (public.register_member(current_setting('t.shop')::uuid, 'Lebo', 'Mokoena', '082 123 4567', null,
  'sa_id', '8001015009087', null, null, 'privacy-v1', false)).id::text, false);
select pg_temp.check((select status from members where id = current_setting('t.m1')::uuid) = 'pending', 'new member is pending');
select pg_temp.check((select member_no from members where id = current_setting('t.m1')::uuid) like 'GS-M%', 'member number uses shop code');
select pg_temp.check((public.register_member(current_setting('t.shop')::uuid, 'Lebo', 'Mokoena', '082 123 4567', null, 'sa_id', '8001015009087', null, null, 'privacy-v1', false)).id = current_setting('t.m1')::uuid, 'retry of unfinished sign-up resumes the same member');
select pg_temp.check((select count(*) from members) = 1, 'retry does not create a second member');
select pg_temp.check(pg_temp.fails_with(format($$select public.register_member(current_setting('t.shop')::uuid, 'Kid', 'Young', null, null, 'passport', 'A1234567', %L, 'Botswana', 'privacy-v1', false)$$, (current_date - interval '17 years')::date), '%18 or older%'), 'under 18 blocked');
select pg_temp.check(pg_temp.fails('select * from member_identity'), 'ID vault unreadable');
select pg_temp.check((select count(*) from public.find_members('8001015009087')) = 1, 'find by ID number');
select pg_temp.check((select count(*) from public.find_members('0821234567')) = 1, 'find by phone');
select pg_temp.check((select count(*) from public.find_members('lebo')) = 1, 'find by name');
select pg_temp.check((public.member_profile(current_setting('t.m1')::uuid)) ->> 'id_last4' = '9087', 'profile shows last 4 only');
select pg_temp.check(not (public.member_profile(current_setting('t.m1')::uuid) ? 'qr_token'), 'pending member has no card yet');
select pg_temp.check(pg_temp.fails(format($$select public.approve_member(%L)$$, current_setting('t.m1'))), 'cannot approve without ID files');
select pg_temp.check(pg_temp.fails(format($$select public.set_member_limits(%L, 5, 50)$$, current_setting('t.m1'))), 'budtender cannot set limits');
select pg_temp.check(public.member_file_target(current_setting('t.m1')::uuid, 'id_photo') like '%/id_photo-%.jpg', 'upload path issued');
select pg_temp.check(pg_temp.fails('select public.log_event($$PIN_ACCEPTED$$, null, null)'), 'app cannot write fake audit events');
select pg_temp.check(pg_temp.fails('select public.reveal_member_id_number(gen_random_uuid())'), 'full ID number cannot be revealed');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_member(%L)$$, current_setting('t.m1')), '%ID photo, selfie and signature%'), 'approver cannot approve without ID files');
reset role;
select pg_temp.check((select count(*) from audit_log where table_name = 'member_identity' and after::text like '%id_number%') = 0, 'ID number never written to audit log');

set role service_role;
select public.admin_attach_member_file(current_setting('t.bud')::uuid, current_setting('t.m1')::uuid, k,
  (select organisation_id::text from members where id = current_setting('t.m1')::uuid) || '/' || current_setting('t.m1') || '/' || k || '-' || gen_random_uuid() || case when k = 'signature' then '.png' else '.jpg' end)
from unnest(array['id_photo', 'selfie', 'signature']) k;
select pg_temp.check(pg_temp.fails(format($$select public.admin_attach_member_file(%L, %L, 'selfie', '../../etc/passwd')$$, current_setting('t.bud'), current_setting('t.m1'))), 'bad file path rejected');
reset role;

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_member(%L)$$, current_setting('t.m1')), '%signed this member up yourself%'), 'budtender cannot approve own sign-up');
-- A retried sign-up adds a new, unsigned consent: approval must wait for the new signature.
select public.register_member(current_setting('t.shop')::uuid, 'Lebo', 'Mokoena', '082 123 4567', null, 'sa_id', '8001015009087', null, null, 'privacy-v1', false);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_member(%L)$$, current_setting('t.m1')), '%signature%'), 'old signature does not count after a retry');
reset role;
set role service_role;
select public.admin_attach_member_file(current_setting('t.bud')::uuid, current_setting('t.m1')::uuid, 'signature',
  (select organisation_id::text from members where id = current_setting('t.m1')::uuid) || '/' || current_setting('t.m1') || '/signature-' || gen_random_uuid() || '.png');
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal1');
select pg_temp.check(pg_temp.fails(format($$select public.member_files_for_view(%L)$$, current_setting('t.m1'))), 'manager without two-step cannot see ID files');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((public.member_files_for_view(current_setting('t.m1')::uuid)) ->> 'selfie' is not null, 'approver gets file paths');
select pg_temp.check((public.approve_member(current_setting('t.m1')::uuid)).status = 'active', 'manager approves member');
select pg_temp.check((public.set_member_limits(current_setting('t.m1')::uuid, 5, 50)).daily_limit_g = 5, 'manager sets limits');
select pg_temp.check((select count(*) from public.find_members('KFM:' || (select qr_token from members where id = current_setting('t.m1')::uuid))) = 1, 'find by member QR');
select pg_temp.check(pg_temp.fails(format($$select public.member_file_target(%L, 'selfie')$$, current_setting('t.m1'))), 'no file changes after approval');
select pg_temp.check(pg_temp.fails($$select public.register_member(current_setting('t.shop')::uuid, 'Dup', 'Person', null, null, 'sa_id', '8001015009087', null, null, 'privacy-v1', false)$$), 'duplicate of an active member blocked');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check((select count(*) from members) = 0, 'stranger sees no members');
select pg_temp.check(pg_temp.fails('select public.find_members($$lebo$$)'), 'stranger cannot search');
reset role;
select pg_temp.check((select count(*) from audit_log where action = 'member.id_files_viewed') = 1, 'every ID view is logged');


-- ───────────── Presence ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select public.staff_heartbeat(current_setting('t.till')::uuid);
select pg_temp.check((select count(*) from staff_presence) = 0, 'budtender cannot see presence');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((select count(*) from staff_presence where signed_out_at is null and till_id is not null) = 1, 'manager sees budtender signed in on till');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select public.staff_signed_out();
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((select count(*) from staff_presence where signed_out_at is not null) = 1, 'sign-out recorded');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check((select count(*) from staff_presence) = 0, 'stranger sees no presence');
reset role;


-- ───────────── Stage 3: products and stock ─────────────
select pg_temp.check((select count(*) from categories) = 10, 'default categories seeded');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select set_config('t.flower', (select id::text from categories where name = 'Flower'), false);
select set_config('t.papers', (select id::text from categories where name = 'Accessories'), false);
select set_config('t.sup', (public.save_supplier(null, 'Cape Growers', 'Sipho', '0821112222', null, null, false)).id::text, false);
select set_config('t.p1', (public.save_product(null, jsonb_build_object('category_id', current_setting('t.flower'), 'name', 'Durban Poison', 'price_cents', 12000, 'strain_type', 'sativa'), array['6001234567890'])).id::text, false);
select set_config('t.p2', (public.save_product(null, jsonb_build_object('category_id', current_setting('t.papers'), 'name', 'King-size papers', 'price_cents', 2500), null)).id::text, false);
select pg_temp.check((select sell_by from products where id = current_setting('t.p1')::uuid) = 'gram', 'flower sold by gram from category');
select pg_temp.check((select count(*) from product_codes where product_id = current_setting('t.p1')::uuid) = 2, 'barcode plus label code');
select pg_temp.check(pg_temp.fails(format($$select public.save_product(null, jsonb_build_object('category_id', %L, 'name', 'Clash', 'price_cents', 1), array['6001234567890'])$$, current_setting('t.papers'))), 'duplicate barcode blocked');
select set_config('t.b1', (public.receive_stock(current_setting('t.shop')::uuid, current_setting('t.p1')::uuid, current_setting('t.sup')::uuid, 'dp-001', 412.5, 4500, null, 'first delivery')).id::text, false);
select pg_temp.check(pg_temp.fails(format($$select public.receive_stock(%L, %L, %L, 'p-1', 2.5, 800, null, null)$$, current_setting('t.shop'), current_setting('t.p2'), current_setting('t.sup'))), 'unit product needs whole numbers');
select public.receive_stock(current_setting('t.shop')::uuid, current_setting('t.p2')::uuid, current_setting('t.sup')::uuid, 'P-1', 50, 800, null, null);
select pg_temp.check(public.adjust_stock(current_setting('t.b1')::uuid, 'waste', 2.5, 'dropped on floor') = 410, 'waste reduces stock');
select pg_temp.check(public.adjust_stock(current_setting('t.b1')::uuid, 'count', 409, 'weekly count') = 409, 'count sets stock to what was counted');
select pg_temp.check(pg_temp.fails(format($$select public.adjust_stock(%L, 'waste', 1000, 'too much')$$, current_setting('t.b1'))), 'stock cannot go below zero');
select pg_temp.check((select on_hand from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.p1')::uuid) = 409, 'shop stock adds up');
reset role;
select pg_temp.check(pg_temp.fails('update stock_moves set qty_delta = 1'), 'stock ledger cannot be edited');

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check((select count(*) from products) = 2, 'budtender sees products');
select pg_temp.check((select count(*) from stock_batches) + (select count(*) from suppliers) + (select count(*) from stock_moves) = 0, 'budtender cannot see cost prices or suppliers');
select pg_temp.check((select count(*) from public.find_products(current_setting('t.shop')::uuid, '6001234567890', null)) = 1, 'find product by barcode');
select pg_temp.check((select on_hand from public.find_products(current_setting('t.shop')::uuid, 'durban', null)) = 409, 'find product by name with stock');
select pg_temp.check(pg_temp.fails(format($$select public.receive_stock(%L, %L, %L, 'x', 1, 1, null, null)$$, current_setting('t.shop'), current_setting('t.p2'), current_setting('t.sup'))), 'budtender cannot receive stock');
select pg_temp.check(pg_temp.fails(format($$select public.save_product(%L, jsonb_build_object('category_id', %L, 'name', 'Hack', 'price_cents', 1), null)$$, current_setting('t.p1'), current_setting('t.flower'))), 'budtender cannot change prices');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check((select count(*) from products) + (select count(*) from categories) = 0, 'stranger sees no catalogue');
reset role;


-- ───────────── Review fixes ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(pg_temp.fails($$update shops set code = 'ZZ'$$), 'shop code cannot be changed directly');
reset role;
-- PIN: after a lock has run out, one wrong PIN doesn't lock again.
update staff_pins set locked_until = now() - interval '1 minute';
set role service_role;
select public.pin_login_check(current_setting('t.bud_code'), '111111', current_setting('t.till')::uuid, current_setting('t.secret'));
select pg_temp.check((select ok from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.till')::uuid, current_setting('t.secret'))), 'one slip after a lock does not lock again');
reset role;
-- Removing a till ends sessions on it.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(public.session_ok(), 'budtender session works on live till');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select public.revoke_till(current_setting('t.till')::uuid);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(not public.session_ok(), 'removing the till ends the budtender session');
select pg_temp.check((select count(*) from products) = 0, 'budtender on a removed till sees nothing');
reset role;


-- ───────────── Retention ─────────────
update members set last_visit_at = now() - interval '25 months' where id = current_setting('t.m1')::uuid;
select pg_temp.check((private.run_member_retention() ->> 'archived')::int = 1, 'inactive members archived after 24 months');
update members set status_changed_at = now() - interval '6 years' where id = current_setting('t.m1')::uuid;
select pg_temp.check((private.run_member_retention() ->> 'files_queued')::int >= 3, 'ID files queued for deletion after 5 years');

select 'ALL SECURITY TESTS PASSED' as result;

-- Security tests for the Stage 1 foundations. Any failed check raises an error and fails CI.
\set ON_ERROR_STOP 1
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if; end $$;
create or replace function pg_temp.as_user(uid text, aal text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', uid, false), set_config('request.jwt.claims', json_build_object('aal', aal, 'session_id', uid)::text, false), null::void
$$;
create or replace function pg_temp.fails(stmt text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return true; end $$;
create or replace function pg_temp.fails_with(stmt text, pat text) returns boolean language plpgsql as $$
begin execute stmt; return false; exception when others then return sqlerrm ilike pat; end $$;
grant execute on function pg_temp.check(boolean, text), pg_temp.as_user(text, text), pg_temp.fails(text), pg_temp.fails_with(text, text) to public;

-- Every test user has one sign-in (session id = user id). Budtenders claim their PIN entry with it, like the till does.
create function pg_temp.sign_in() returns trigger language plpgsql as $$
begin insert into auth.sessions values (new.id, new.id); return null; end $$;
create trigger test_sign_in after insert on auth.users for each row execute function pg_temp.sign_in();

insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1','owner@example.com'),
  ('00000000-0000-0000-0000-0000000000b1','bt@staff.example'),
  ('00000000-0000-0000-0000-0000000000c1','mgr@example.com'),
  ('00000000-0000-0000-0000-0000000000d1','stranger@example.com'),
  ('00000000-0000-0000-0000-0000000000e1','second@example.com'),
  ('00000000-0000-0000-0000-0000000000f1','admin@kingfisher.example');
-- Shane (system admin) has granted the first business a licence.
insert into platform_admins (user_id) values ('00000000-0000-0000-0000-0000000000f1');
insert into licences (owner_email, business_name, package, shops_allowed) values ('owner@example.com', 'Green Street Holdings', 'lifetime', 5);

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
select pg_temp.check(public.bootstrap_organisation('Green Street Holdings','Green Street Brits','GS','Owner') is not null, 'owner can set up');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1', 'aal1');
select pg_temp.check(pg_temp.fails_with($$select public.bootstrap_organisation('Second Business','Second Shop','SB','Second Owner')$$, '%no CannaPOS licence%'), 'no set-up without a licence');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
select pg_temp.check((select count(*) from organisations) = 0, 'owner without two-step sees no business data');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((select count(*) from organisations) = 1, 'owner with two-step sees business');
reset role;

set role service_role;
select set_config('t.owner', (select id::text from staff where role = 'owner'), false);
select set_config('t.shop', (select id::text from shops limit 1), false);
select pg_temp.check((public.admin_create_staff(current_setting('t.owner')::uuid, '00000000-0000-0000-0000-0000000000b1', current_setting('t.shop')::uuid, 'Thandi', 'budtender', null, '123456')).staff_code ~ '^GS[0-9]{2}$', 'owner adds budtender');
select public.admin_create_staff(current_setting('t.owner')::uuid, '00000000-0000-0000-0000-0000000000c1', current_setting('t.shop')::uuid, 'Mia', 'manager', 'mgr@example.com', '654321');
select set_config('t.bud', (select id::text from staff where role = 'budtender'), false);
select set_config('t.bud_code', (select staff_code from staff where role = 'budtender'), false);
-- Same shape as isStaffCode in supabase/functions/_shared/staffCode.ts: a code outside it can't sign in on a till.
select pg_temp.check((select bool_and(staff_code ~ '^[A-Z]{2,4}-?[0-9]{2,10}$') from staff), 'every staff ID passes the till sign-in shape check');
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
select pg_temp.check(ok, 'the right PIN is accepted'), set_config('t.entry', coalesce(entry::text, ''), false) from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.till')::uuid, current_setting('t.secret'));
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(public.claim_pin_session(current_setting('t.entry')::uuid), 'right PIN on registered till works');
set role service_role;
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
select pg_temp.check(not exists (select 1 from pg_proc where proname = 'reveal_member_id_number'), 'full ID number cannot be revealed (function removed)');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_member(%L)$$, current_setting('t.m1')), '%Still needed%ID photo%'), 'approver cannot approve without ID files');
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
select pg_temp.check(pg_temp.fails_with(format($$select public.save_product(null, jsonb_build_object('category_id', %L, 'name', 'Joint', 'price_cents', 5000), null)$$,
  (select id from categories where name = 'Pre-rolls')), '%grams per unit%'), 'counted pre-roll needs grams per unit');
select pg_temp.check(pg_temp.fails_with(format($$select public.adjust_stock(%L, 'count', 1.0005, 'too precise')$$, current_setting('t.b1')), '%3 decimals%'), 'quantities limited to 3 decimals');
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
select pg_temp.check(ok, 'the right PIN is accepted'), set_config('t.entry', coalesce(entry::text, ''), false) from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.till')::uuid, current_setting('t.secret'));
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(public.claim_pin_session(current_setting('t.entry')::uuid), 'one slip after a lock does not lock again');
set role service_role;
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


-- ───────────── Stage 4: checkout ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select set_config('t.till2', till_id::text, false), set_config('t.secret2', till_secret, false) from public.register_till(current_setting('t.shop')::uuid, 'Till 02');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select set_config('t.b2', (public.receive_stock(current_setting('t.shop')::uuid, current_setting('t.p1')::uuid, current_setting('t.sup')::uuid, 'dp-002', 3, 4500, current_date + 30, null)).id::text, false);
reset role;
set role service_role;
select pg_temp.check(ok, 'the right PIN is accepted'), set_config('t.entry', coalesce(entry::text, ''), false) from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.till2')::uuid, current_setting('t.secret2'));
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(public.claim_pin_session(current_setting('t.entry')::uuid), 'budtender signs in on new till');
set role service_role;
reset role;

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 12000))))$$, current_setting('t.till2'), current_setting('t.p1')), '%member first%'), 'flower needs a member');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 4)), 'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 100))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p1')), '%must add up%'), 'payments must match total');
select pg_temp.check(pg_temp.fails(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 12000))))$$, current_setting('t.till'), current_setting('t.m1'), current_setting('t.p1'))), 'budtender cannot sell on another till');
select set_config('t.s1', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', '11111111-1111-1111-1111-111111111111', 'member_id', current_setting('t.m1'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p1'), 'qty', 4)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 48000, 'tendered_cents', 50000))))).id::text, false);
select pg_temp.check((select change_cents from sales where id = current_setting('t.s1')::uuid) = 2000, 'cash change worked out');
select pg_temp.check((select vat_cents from sales where id = current_setting('t.s1')::uuid) = 6261, 'VAT included in price');
select pg_temp.check((select string_agg(qty::text, ',' order by qty desc) from sale_lines where sale_id = current_setting('t.s1')::uuid) = '3.000,1.000', 'oldest-expiry batch used first');
select pg_temp.check((public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', '11111111-1111-1111-1111-111111111111', 'member_id', current_setting('t.m1'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p1'), 'qty', 4)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 48000))))).id = current_setting('t.s1')::uuid, 'same sale sent twice is recorded once');
select pg_temp.check((select count(*) from sales) = 1, 'only one sale stored');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L))$$, current_setting('t.till2'), current_setting('t.m1')), '%cart is empty%'), 'sale without lines rejected');
select pg_temp.check((select sum(line_cents) from sale_lines where sale_id = current_setting('t.s1')::uuid) = 48000, 'line priced once across batches');
select pg_temp.check((public.member_allowance(current_setting('t.m1')::uuid) ->> 'daily_left_g')::numeric = 1, 'allowance shows 1 g left today');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 2)), 'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 24000))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p1')), '%daily limit: 1%'), 'daily limit enforced');
select set_config('t.s2', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'member_id', current_setting('t.m1'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 2)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2000), jsonb_build_object('method', 'cash', 'amount_cents', 3000))))).id::text, false);
select pg_temp.check((select count(*) from sale_payments where sale_id = current_setting('t.s2')::uuid) = 2, 'split payment');
select pg_temp.check(jsonb_array_length(public.sale_receipt(current_setting('t.s1')::uuid) -> 'lines') = 2, 'receipt has lines with batches');
-- Phase D: till lookups (budtender at the till)
select pg_temp.check((public.member_usuals(current_setting('t.m1')::uuid) ->> 'visits')::int = 2, 'till: member visits counted');
select pg_temp.check((public.member_usuals(current_setting('t.m1')::uuid) -> 'usuals' -> 0 ->> 'name') = 'Durban Poison', 'till: usually buys');
select pg_temp.check((public.member_usuals(current_setting('t.m1')::uuid) ->> 'avg_basket_cents')::bigint = 26500, 'till: average basket');
select pg_temp.check((public.my_shift_sales(current_setting('t.shop')::uuid) ->> 'sales_count')::int = 2
  and (public.my_shift_sales(current_setting('t.shop')::uuid) ->> 'sales_cents')::bigint = 53000, 'till: shift sales for the signed-in budtender');
-- Voids and refunds: any signed-in staff, with a reason, no manager PIN.
select pg_temp.check(pg_temp.fails(format($$select public.void_sale(%L, '')$$, current_setting('t.s2'))), 'void needs a reason');
select pg_temp.check((public.void_sale(current_setting('t.s2')::uuid, 'Rang up wrong item')).status = 'voided', 'budtender voids a sale');
select pg_temp.check((select on_hand from public.find_products(current_setting('t.shop')::uuid, 'papers', null)) = 50, 'void puts stock back');
select pg_temp.check((public.refund_sale(current_setting('t.s1')::uuid, current_setting('t.till2')::uuid,
  jsonb_build_array(jsonb_build_object('sale_line_id', (select id from sale_lines where sale_id = current_setting('t.s1')::uuid and qty = 1), 'qty', 1, 'restock', true)),
  'cash', 'Member changed mind')).amount_cents = 12000, 'budtender refunds part of a sale');
select pg_temp.check(pg_temp.fails_with(format($$select public.refund_sale(%L, %L, jsonb_build_array(jsonb_build_object('sale_line_id', %L, 'qty', 1)), 'cash', 'again')$$,
  current_setting('t.s1'), current_setting('t.till2'), (select id from sale_lines where sale_id = current_setting('t.s1')::uuid and qty = 1)), '%can still be returned%'), 'cannot refund more than sold');
select pg_temp.check((public.member_allowance(current_setting('t.m1')::uuid) ->> 'today_g')::numeric = 3, 'refund gives grams back to the allowance');
select pg_temp.check(pg_temp.fails_with(format($$select public.void_sale(%L, 'try void')$$, current_setting('t.s1')), '%refunded already%'), 'no void after a partial refund');
select pg_temp.check((public.till_summary(current_setting('t.till2')::uuid) ->> 'cash_cents')::bigint = 48000, 'till summary counts cash of completed sales');
select pg_temp.check((public.cash_up_till(current_setting('t.till2')::uuid, 0, 36000, null, null, null, (public.till_summary(current_setting('t.till2')::uuid) ->> 'since')::timestamptz)).variance_cents = 0, 'cash-up balances (cash less cash refunds)');
select pg_temp.check((public.till_summary(current_setting('t.till2')::uuid) ->> 'sales_count')::int = 0, 'new period starts after cash-up');
select pg_temp.check(pg_temp.fails(format($$select public.sales_report(%L, now() - interval '1 day', now() + interval '1 day')$$, current_setting('t.shop'))), 'budtender cannot see reports');
select pg_temp.check(pg_temp.fails(format($$select public.sales_report_insights(%L, now() - interval '1 day', now() + interval '1 day')$$, current_setting('t.shop'))), 'budtender cannot see report insights');
select pg_temp.check(pg_temp.fails(format($$select public.shop_today(%L)$$, current_setting('t.shop'))), 'budtender cannot see shop today figures');
select pg_temp.check(pg_temp.fails('select public.workspace_overview()'), 'budtender cannot see the workspace overview');
select pg_temp.check(pg_temp.fails($$select public.hq_dashboard('today')$$), 'budtender cannot see the HQ dashboard');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select set_config('t.till3', till_id::text, false) from public.register_till(current_setting('t.shop')::uuid, 'Till 03');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', '11111111-1111-1111-1111-111111111111', 'lines', '[]'::jsonb))$$, current_setting('t.till3')), '%already used%'), 'a sale reference cannot be replayed from another till');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((public.sales_report(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day') -> 'by_staff') -> 0 ->> 'staff_name' = 'Thandi', 'report per budtender');
select set_config('t.ins', public.sales_report_insights(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day')::text, false);
select pg_temp.check((select sum((h ->> 'sales_cents')::bigint) from jsonb_array_elements(current_setting('t.ins')::jsonb -> 'by_hour') h)
  = (public.sales_report(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day') ->> 'sales_cents')::bigint, 'insights: sales by hour add up to the report total');
select pg_temp.check(jsonb_array_length(current_setting('t.ins')::jsonb -> 'payments') >= 1, 'insights: payment mix');
select pg_temp.check((current_setting('t.ins')::jsonb -> 'prev' ->> 'sales_count')::int = 0, 'insights: previous period is separate');
select pg_temp.check(pg_temp.fails(format($$select public.sales_report_insights(%L, now() - interval '100 days', now())$$, current_setting('t.shop'))), 'insights: period is capped');
select set_config('t.today', public.shop_today(current_setting('t.shop')::uuid)::text, false);
select pg_temp.check((current_setting('t.today')::jsonb ->> 'sales_count')::int
  = (public.sales_report(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day') ->> 'sales_count')::int, 'shop today: counts today''s sales');
select pg_temp.check(jsonb_array_length(current_setting('t.today')::jsonb -> 'recent') between 1 and 6, 'shop today: latest sales listed');
select pg_temp.check((select sum((x ->> 'sales_cents')::bigint) from jsonb_array_elements(public.workspace_overview() -> 'shops') x)
  = (current_setting('t.today')::jsonb ->> 'sales_cents')::bigint, 'workspace overview: branch totals match');
-- Phase C: Owner HQ dashboard
select set_config('t.hq', public.hq_dashboard('today')::text, false);
select pg_temp.check((current_setting('t.hq')::jsonb -> 'totals' ->> 'sales_count')::int = (current_setting('t.today')::jsonb ->> 'sales_count')::int, 'hq: today''s sales count matches the shop');
select pg_temp.check((current_setting('t.hq')::jsonb -> 'totals' ->> 'net_cents')::bigint
  = (public.sales_report(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day') ->> 'sales_cents')::bigint
  - (public.sales_report(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day') ->> 'refunds_cents')::bigint, 'hq: net sales = sales less refunds, same as reports');
select pg_temp.check((select sum((x ->> 'net_cents')::bigint) from jsonb_array_elements(current_setting('t.hq')::jsonb -> 'shops') x)
  = (current_setting('t.hq')::jsonb -> 'totals' ->> 'net_cents')::bigint, 'hq: leaderboard adds up to the total');
select pg_temp.check(jsonb_array_length(current_setting('t.hq')::jsonb -> 'totals' -> 'trend') = 7, 'hq: 7-point trend');
select pg_temp.check(jsonb_array_length(public.hq_dashboard('year') -> 'totals' -> 'trend') = 12, 'hq: year trend by month');
select pg_temp.check((public.hq_dashboard('month') -> 'totals' ->> 'net_cents')::bigint >= (current_setting('t.hq')::jsonb -> 'totals' ->> 'net_cents')::bigint, 'hq: month includes today');
select pg_temp.check((current_setting('t.hq')::jsonb -> 'attention' ->> 'pending_members') is not null, 'hq: attention list');
select pg_temp.check(pg_temp.fails($$select public.hq_dashboard('decade')$$), 'hq: unknown period refused');
-- Phase B: reason codes, inventory insights, stock movements ledger
select set_config('t.onhand0', (select on_hand::text from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.p1')::uuid), false);
select pg_temp.check(public.adjust_stock(current_setting('t.b1')::uuid, 'waste', 0.5, null, 'damaged') is not null, 'waste with a reason code needs no note');
select pg_temp.check((select reason_code from stock_moves order by created_at desc, id desc limit 1) = 'damaged', 'reason code stored on the move');
select pg_temp.check(pg_temp.fails_with(format($$select public.adjust_stock(%L, 'waste', 0.5, null, 'other')$$, current_setting('t.b1')), '%short reason%'), 'reason "other" needs a note');
select pg_temp.check(pg_temp.fails(format($$select public.adjust_stock(%L, 'waste', 0.5, null, 'nonsense')$$, current_setting('t.b1'))), 'unknown reason code refused');
select pg_temp.check(pg_temp.fails(format($$select public.adjust_stock(%L, 'waste', 0.5, null, null)$$, current_setting('t.b1'))), 'adjustment without code still needs a note');
select pg_temp.check(public.adjust_stock(current_setting('t.b1')::uuid, 'correction', 0.5, 'old style call') is not null, 'old 4-value call still works');
select pg_temp.check((select on_hand from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.p1')::uuid)
  = current_setting('t.onhand0')::numeric, 'waste then correction nets to zero');
select pg_temp.check((select on_hand from public.inventory_insights(current_setting('t.shop')::uuid) where product_id = current_setting('t.p1')::uuid)
  = current_setting('t.onhand0')::numeric, 'inventory insights: on hand matches shop stock');
select pg_temp.check((select sold_30d from public.inventory_insights(current_setting('t.shop')::uuid) where product_id = current_setting('t.p1')::uuid) > 0, 'inventory insights: sales in last 30 days');
select set_config('t.mv', public.stock_movements(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 hour')::text, false);
select pg_temp.check((select bool_and((m ->> 'after_qty')::numeric = (m ->> 'before_qty')::numeric + (m ->> 'qty_delta')::numeric)
  from jsonb_array_elements(current_setting('t.mv')::jsonb -> 'moves') m), 'ledger: after = before + change on every line');
select pg_temp.check((select (m ->> 'after_qty')::numeric from jsonb_array_elements(current_setting('t.mv')::jsonb -> 'moves') m
  where m ->> 'product_id' = current_setting('t.p1') order by m ->> 'created_at' desc limit 1) = current_setting('t.onhand0')::numeric, 'ledger: latest balance equals stock on hand');
select pg_temp.check((current_setting('t.mv')::jsonb -> 'totals' ->> 'moves')::int = jsonb_array_length(current_setting('t.mv')::jsonb -> 'moves'), 'ledger: totals count every move');
select pg_temp.check(pg_temp.fails(format($$select public.stock_movements(%L, now() - interval '200 days', now())$$, current_setting('t.shop'))), 'ledger: period is capped');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails(format($$select * from public.inventory_insights(%L)$$, current_setting('t.shop'))), 'budtender cannot see stock value');
select pg_temp.check(pg_temp.fails(format($$select public.stock_movements(%L, now() - interval '1 day', now())$$, current_setting('t.shop'))), 'budtender cannot see the stock ledger');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails(format($$select * from public.inventory_insights(%L)$$, current_setting('t.shop'))), 'stranger cannot see stock value');
select pg_temp.check(pg_temp.fails(format($$select public.stock_movements(%L, now() - interval '1 day', now())$$, current_setting('t.shop'))), 'stranger cannot see the stock ledger');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check((select count(*) from sales) + (select count(*) from refunds) + (select count(*) from cash_ups) = 0, 'stranger sees no sales');
select pg_temp.check(pg_temp.fails(format($$select public.sales_report_insights(%L, now() - interval '1 day', now() + interval '1 day')$$, current_setting('t.shop'))), 'stranger cannot see report insights');
select pg_temp.check(pg_temp.fails(format($$select public.shop_today(%L)$$, current_setting('t.shop'))), 'stranger cannot see shop today figures');
select pg_temp.check(pg_temp.fails($$select public.hq_dashboard('today')$$), 'stranger cannot see the HQ dashboard');
select pg_temp.check(pg_temp.fails(format($$select public.member_usuals(%L)$$, current_setting('t.m1'))), 'stranger cannot see member usuals');
select pg_temp.check(pg_temp.fails(format($$select public.my_shift_sales(%L)$$, current_setting('t.shop'))), 'stranger cannot see shift sales of another business');
reset role;
select pg_temp.check(pg_temp.fails('delete from sales'), 'sales cannot be deleted');
select pg_temp.check(pg_temp.fails('update sales set total_cents = 1'), 'sale totals cannot be changed later');
select pg_temp.check(pg_temp.fails('update refunds set amount_cents = 1'), 'refunds cannot be edited');

-- ───────────── Shop hub ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
update shops set phone = '021 555 9999' where id = current_setting('t.shop')::uuid;
select pg_temp.check(not exists (select 1 from shops where phone is not null), 'manager cannot edit shop details');
select public.set_staff_phone(current_setting('t.bud')::uuid, '082 555 0000');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_staff_phone(%L, '082 555 0001')$$, current_setting('t.owner')), '%not found%'), 'manager cannot change the owner''s phone');
select public.rename_till(current_setting('t.till2')::uuid, 'Front counter tablet');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
update shops set phone = '021 555 1234', instagram = 'https://instagram.com/greenstreet', opening_hours = '{"mon":"09:00-18:00"}' where id = current_setting('t.shop')::uuid;
select pg_temp.check((select phone from shops where id = current_setting('t.shop')::uuid) = '021 555 1234', 'owner edits shop contact details');
select pg_temp.check(pg_temp.fails(format($$update shops set instagram = 'not a link' where id = %L$$, current_setting('t.shop'))), 'social links must be web links');
select pg_temp.check(pg_temp.fails(format($$update shops set archived_at = now() where id = %L$$, current_setting('t.shop'))), 'archive only through the function');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_shop_archived(%L, true)$$, current_setting('t.shop')), '%only open shop%'), 'cannot archive the only open shop');
insert into shops (organisation_id, name, code) values (public.my_org_id(), 'Second Street', 'SS');
select public.set_shop_archived((select id from shops where code = 'SS'), true);
select pg_temp.check((select archived_at is not null from shops where code = 'SS'), 'owner archives an empty shop');
select public.set_shop_archived((select id from shops where code = 'SS'), false);
select pg_temp.check((select archived_at is null from shops where code = 'SS'), 'owner restores a shop');
reset role;
insert into staff (organisation_id, shop_id, staff_code, full_name, role) values ((select organisation_id from shops where code = 'SS'), (select id from shops where code = 'SS'), 'GS-0990', 'Second Street Bud', 'budtender');
set role authenticated;
select pg_temp.check(pg_temp.fails_with($$select public.set_shop_archived((select id from shops where code = 'SS'), true)$$, '%staff first%'), 'archive: a shop with active staff needs them moved or switched off');
select public.set_shop_archived((select id from shops where code = 'SS'), true, true);
select pg_temp.check((select archived_at is not null from shops where code = 'SS') and (select not active from staff where full_name = 'Second Street Bud'), 'archive: owner archives and switches the shop''s staff off in one step');
select public.set_shop_archived((select id from shops where code = 'SS'), false);
select pg_temp.check((select name from tills where id = current_setting('t.till2')::uuid) = 'Front counter tablet', 'manager renames a till');
select pg_temp.check((select phone from staff where id = current_setting('t.bud')::uuid) = '082 555 0000', 'manager sets a budtender''s phone');
reset role;


-- ───────────── Product photos ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select public.set_product_image(current_setting('t.p1')::uuid, (select organisation_id::text from products where id = current_setting('t.p1')::uuid) || '/' || current_setting('t.p1') || '-1700000000000.jpg');
select pg_temp.check((select image_path from public.find_products(current_setting('t.shop')::uuid, 'Durban', null) limit 1) like '%.jpg', 'manager sets a product photo, checkout search returns it');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_product_image(%L, '00000000-0000-0000-0000-000000000000/x-1.jpg')$$, current_setting('t.p1')), '%belong%'), 'photo path must be this org and product');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_product_image(%L, null)$$, current_setting('t.p1')), '%manager or owner%'), 'budtender cannot change product photos');
reset role;

-- ───────────── Super user + testing mode ─────────────
-- (the migration marks existing founding owners and switches existing businesses to testing mode; repeat it for this test business)
update staff set is_superuser = true where role = 'owner' and created_by is null;
update staff set is_main_admin = true where role = 'owner' and created_by is null;
update organisations set mfa_required = false;
select pg_temp.check((select is_superuser from staff where id = current_setting('t.owner')::uuid), 'founding owner is the super user');
select pg_temp.check(not (select is_superuser from staff where role = 'manager' limit 1), 'manager is not a super user');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
select pg_temp.check(public.session_ok() and not public.mfa_required(), 'testing mode: owner works without the authenticator');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal1');
select pg_temp.check(pg_temp.fails_with('select public.set_mfa_required(false)', '%main admin%'), 'only the main admin changes testing mode');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal1');
select public.set_mfa_required(true);
select pg_temp.check(not public.session_ok() and public.mfa_required(), 'with the authenticator back on, aal1 is refused');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select public.set_mfa_required(false);
reset role;
select pg_temp.check(pg_temp.fails($$select public.admin_super_update_staff(null, null, null, null, null, null, null)$$) , 'super update needs a super user');
set role authenticated;
select pg_temp.check(pg_temp.fails($$select public.admin_super_update_staff(null, null, null, null, null, null, null)$$), 'app users cannot call super update');
reset role;
set role service_role;
select pg_temp.check((public.admin_super_update_staff(current_setting('t.owner')::uuid, current_setting('t.bud')::uuid, 'Thandi M', 'manager', null, 'thandi@example.com', null)).role = 'manager', 'super user promotes a budtender to manager');
select pg_temp.check(pg_temp.fails_with(format($$select public.admin_super_update_staff(%L, %L, null, 'manager', null, null, null)$$, current_setting('t.owner'), current_setting('t.owner')), '%own account%'), 'super user cannot demote themselves');
select pg_temp.check((public.admin_super_update_staff(current_setting('t.owner')::uuid, current_setting('t.bud')::uuid, 'Thandi', 'budtender', null, null, null)).email is null, 'back to budtender clears the email');
select public.admin_update_staff(current_setting('t.owner')::uuid, current_setting('t.owner')::uuid, null, '111222');
select pg_temp.check(exists (select 1 from audit_log where action = 'PIN_RESET' and record_id = current_setting('t.owner')), 'super user resets an owner PIN');
reset role;

-- ───────────── Stock take ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select set_config('t.st', (public.start_stock_take(current_setting('t.shop')::uuid, null, 'Friday count')).id::text, false);
select pg_temp.check(pg_temp.fails_with(format($$select public.start_stock_take(%L, null, null)$$, current_setting('t.shop')), '%already open%'), 'one open stock take per shop');
select set_config('t.onhand', (select on_hand::text from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.p1')::uuid), false);
select public.count_stock_take_line(current_setting('t.st')::uuid, current_setting('t.p1')::uuid, current_setting('t.onhand')::numeric - 2, 'two short');
select pg_temp.check((select system_qty is null and counted_qty = current_setting('t.onhand')::numeric - 2 from public.stock_take_sheet(current_setting('t.st')::uuid) where product_id = current_setting('t.p1')::uuid), 'budtender counts blind');
select pg_temp.check(pg_temp.fails(format($$select * from stock_take_lines where take_id = %L$$, current_setting('t.st'))), 'lines not readable directly');
select public.submit_stock_take(current_setting('t.st')::uuid, false);
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_stock_take(%L)$$, current_setting('t.st')), '%manager or owner%'), 'budtender cannot approve');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((select system_qty from public.stock_take_sheet(current_setting('t.st')::uuid) where product_id = current_setting('t.p1')::uuid) = current_setting('t.onhand')::numeric, 'manager sees expected');
select pg_temp.check((public.approve_stock_take(current_setting('t.st')::uuid) ->> 'changed')::int = 1, 'manager approves');
select pg_temp.check((select on_hand from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.p1')::uuid) = current_setting('t.onhand')::numeric - 2, 'stock corrected to the count');
select pg_temp.check(pg_temp.fails_with(format($$select public.count_stock_take_line(%L, %L, 1, null)$$, current_setting('t.st'), current_setting('t.p1')), '%no longer open%'), 'closed stock take cannot be changed');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails(format($$select * from public.stock_take_sheet(%L)$$, current_setting('t.st'))), 'stranger cannot see a stock take');
reset role;

-- ───────────── Phase E: purchase orders + suppliers ─────────────
update products set low_stock_at = 1000 where id = current_setting('t.p2')::uuid;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((select count(*) from public.po_suggestions(current_setting('t.shop')::uuid, current_setting('t.sup')::uuid) where product_id = current_setting('t.p2')::uuid and from_supplier and last_cost_cents = 800) = 1, 'po: low stock suggested with last cost');
select set_config('t.po', (public.save_po(null, current_setting('t.shop')::uuid, current_setting('t.sup')::uuid, 'Weekly order', null,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p1'), 'qty', 100, 'cost_cents', 4500),
                    jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 20, 'cost_cents', 800)))).id::text, false);
select pg_temp.check((select po_no from purchase_orders where id = current_setting('t.po')::uuid) = 'PO-00001' and (select status from purchase_orders where id = current_setting('t.po')::uuid) = 'draft', 'po: numbered draft');
select pg_temp.check(pg_temp.fails_with(format($$select public.save_po(null, %L, %L, null, null, jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1.5, 'cost_cents', 1)))$$,
  current_setting('t.shop'), current_setting('t.sup'), current_setting('t.p2')), '%whole numbers%'), 'po: unit products ordered in whole numbers');
select pg_temp.check(pg_temp.fails_with(format($$select public.receive_po_line(%L, 'X1', 1, null, null)$$, (select id from purchase_order_lines where po_id = current_setting('t.po')::uuid limit 1)), '%sent order%'), 'po: draft cannot be received');
select public.set_po_status(current_setting('t.po')::uuid, 'send');
select pg_temp.check(pg_temp.fails_with(format($$select public.save_po(%L, %L, %L, null, null, '[{"product_id":"%s","qty":1,"cost_cents":1}]')$$,
  current_setting('t.po'), current_setting('t.shop'), current_setting('t.sup'), current_setting('t.p2')), '%draft%'), 'po: sent order is locked');
select set_config('t.onhand2', (select on_hand::text from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.p2')::uuid), false);
select pg_temp.check((public.receive_po_line((select id from purchase_order_lines where po_id = current_setting('t.po')::uuid and product_id = current_setting('t.p2')::uuid), 'p-2', 20, null, null)).status = 'part_received', 'po: part received');
select pg_temp.check((select on_hand from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.p2')::uuid) = current_setting('t.onhand2')::numeric + 20, 'po: receiving adds stock');
select pg_temp.check((select note from stock_moves where batch_id = (select id from stock_batches where batch_code = 'P-2')) = 'PO-00001', 'po: ledger shows the order number');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_po_status(%L, 'cancel')$$, current_setting('t.po')), '%nothing received%'), 'po: part received cannot be cancelled');
select pg_temp.check((public.receive_po_line((select id from purchase_order_lines where po_id = current_setting('t.po')::uuid and product_id = current_setting('t.p1')::uuid), 'dp-po1', 60, 4400, null)).status = 'part_received', 'po: short delivery stays open');
select pg_temp.check((public.set_po_status(current_setting('t.po')::uuid, 'close')).status = 'received', 'po: close short');
select pg_temp.check((public.supplier_overview(current_setting('t.sup')::uuid) -> 'totals' ->> 'deliveries')::int >= 4
  and (public.supplier_overview(current_setting('t.sup')::uuid) -> 'deliveries' -> 0 ->> 'po_no') = 'PO-00001', 'po: supplier page lists deliveries with order');
select pg_temp.check((select spent_90d_cents from public.suppliers_summary() where supplier_id = current_setting('t.sup')::uuid) >= 60 * 4400 + 20 * 800, 'po: supplier spend');
select set_config('t.po2', (public.save_po(null, current_setting('t.shop')::uuid, current_setting('t.sup')::uuid, null, null,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 5, 'cost_cents', 800)))).id::text, false);
select pg_temp.check((public.set_po_status(current_setting('t.po2')::uuid, 'cancel')).status = 'cancelled' and (select po_no from purchase_orders where id = current_setting('t.po2')::uuid) = 'PO-00002', 'po: next number and cancel');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check((select count(*) from purchase_orders) + (select count(*) from purchase_order_lines) = 0, 'po: budtender cannot see orders');
select pg_temp.check(pg_temp.fails(format($$select public.save_po(null, %L, %L, null, null, '[{"product_id":"%s","qty":1,"cost_cents":1}]')$$, current_setting('t.shop'), current_setting('t.sup'), current_setting('t.p2'))), 'po: budtender cannot order');
select pg_temp.check(pg_temp.fails(format($$select public.supplier_overview(%L)$$, current_setting('t.sup'))), 'po: budtender cannot see supplier figures');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check((select count(*) from purchase_orders) = 0, 'po: stranger sees no orders');
select pg_temp.check(pg_temp.fails(format($$select public.set_po_status(%L, 'send')$$, current_setting('t.po2'))), 'po: stranger cannot change orders');
select pg_temp.check(pg_temp.fails(format($$select * from public.po_suggestions(%L, %L)$$, current_setting('t.shop'), current_setting('t.sup'))), 'po: stranger cannot see suggestions');
reset role;
select pg_temp.check(pg_temp.fails($$insert into purchase_orders (organisation_id, shop_id, supplier_id, po_no) select organisation_id, id, null, 'X' from shops limit 1$$), 'po: no direct writes needed');

-- ───────────── Member tabs ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'account', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%active account%'), 'account: on-account sale refused while the member has no active account');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.p2')), '%member%'), 'member: a sale without a member is refused');
reset role;
update members set account_active = true where id = current_setting('t.m1')::uuid;
insert into member_accounts (member_id, organisation_id, limit_cents) select id, organisation_id, 10000 from members where id = current_setting('t.m1')::uuid;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select set_config('t.tabsale', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'member_id', current_setting('t.m1'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 2)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'account', 'amount_cents', 5000))))).id::text, false);
select pg_temp.check((public.member_account(current_setting('t.m1')::uuid) ->> 'balance_cents')::bigint = 5000, 'tab: on-account sale adds to the tab');
select pg_temp.check(pg_temp.fails_with(format($$select public.pay_account(%L, %L, 'cash', 6000, null)$$, current_setting('t.till2'), current_setting('t.m1')), '%more than the tab%'), 'tab: cannot pay more than owed');
select pg_temp.check(pg_temp.fails_with(format($$select public.pay_account(%L, %L, 'account', 100, null)$$, current_setting('t.till2'), current_setting('t.m1')), '%cash or by card%'), 'tab: cannot pay a tab on account');

-- ───────────── Phase 6: member accounts ─────────────
reset role;
select pg_temp.check((select count(*) from audit_log where table_name = 'member_accounts') >= 1, 'accounts: opening is in the audit log');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.update_member_account(%L, 500100, 'active', null)$$, current_setting('t.m1')), '%R5 000%'), 'accounts: limit above R5 000 refused');
select pg_temp.check(pg_temp.fails_with(format($$select public.open_member_account(%L, 1000)$$, current_setting('t.m1')), '%already has an account%'), 'accounts: cannot open twice');
select pg_temp.check((public.update_member_account(current_setting('t.m1')::uuid, 100, 'active', null) ->> 'limit_cents')::bigint = 100, 'accounts: owner changes the limit');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'account', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%account limit%'), 'accounts: sale over the limit blocked');
select pg_temp.check(pg_temp.fails_with(format($$select public.update_member_account(%L, 100, 'suspended', '')$$, current_setting('t.m1')), '%reason%'), 'accounts: suspending needs a reason');
select pg_temp.check((public.update_member_account(current_setting('t.m1')::uuid, 500000, 'suspended', 'Test') ->> 'active')::boolean = false, 'accounts: suspended');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'account', 'amount_cents', 100))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%active account%'), 'accounts: suspended account cannot buy on account');
select pg_temp.check((public.update_member_account(current_setting('t.m1')::uuid, 500000, 'active', null) ->> 'active')::boolean, 'accounts: owner reactivates');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails(format($$select public.open_member_account(%L, 1000)$$, current_setting('t.m1'))), 'accounts: a budtender cannot open accounts');
reset role;
select private.suspend_overdue_accounts('2999-01-01');
select pg_temp.check((select (private.tab_balance(member_id) > 0) = (status = 'suspended') from member_accounts where member_id = current_setting('t.m1')::uuid), 'accounts: month end suspends an unpaid account');
update member_accounts set status = 'active', status_reason = null where member_id = current_setting('t.m1')::uuid;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');

select pg_temp.check((public.pay_account(current_setting('t.till2')::uuid, current_setting('t.m1')::uuid, 'cash', 2000, 'part payment') ->> 'balance_cents')::bigint = 3000, 'tab: part payment');
select pg_temp.check((public.till_summary(current_setting('t.till2')::uuid) ->> 'tab_cash_cents')::bigint = 2000, 'tab: cash paid counts in the till cash-up');
select pg_temp.check(jsonb_array_length(public.member_account(current_setting('t.m1')::uuid) -> 'lines') = 2, 'tab: statement lines');
select pg_temp.check(pg_temp.fails(format($$select public.pay_account(%L, %L, 'cash', 100, null)$$, current_setting('t.till'), current_setting('t.m1'))), 'tab: budtender cannot take payment on another till');
select pg_temp.check(pg_temp.fails('select * from public.member_tabs()'), 'tab: budtender cannot list all tabs');
select pg_temp.check((select count(*) from account_payments) = 0, 'tab: budtender cannot read payments table');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((select balance_cents from public.member_tabs() where member_id = current_setting('t.m1')::uuid) = 3000, 'tab: manager sees open tabs');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails(format($$select public.member_account(%L)$$, current_setting('t.m1'))), 'tab: stranger cannot see a tab');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select public.pay_account(current_setting('t.till2')::uuid, current_setting('t.m1')::uuid, 'card', 3000, null);
select pg_temp.check(pg_temp.fails_with(format($$select public.pay_account(%L, %L, 'cash', 100, null)$$, current_setting('t.till2'), current_setting('t.m1')), '%nothing on their tab%'), 'tab: settled tab');
reset role;
select pg_temp.check(pg_temp.fails('delete from account_payments'), 'tab: payments cannot be deleted');
select pg_temp.check(private.pad_member_no(123456) = '123456' and private.pad_member_no(12) = '00012', 'member numbers never cut off');
select pg_temp.check((select count(*) from pg_proc where prosrc like '%lpad(nextval(''public.member_no_seq'')::text, 5%') = 0, 'all member sign-up functions use the new numbering');

-- ───────────── Hardware settings ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((public.set_till_hardware(current_setting('t.till2')::uuid, '{"scale":{"enabled":true,"protocol":"cas"},"drawer":{"enabled":true}}')).hardware -> 'scale' ->> 'protocol' = 'cas', 'hardware: manager saves till hardware');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_till_hardware(%L, '{"rocket":{}}')$$, current_setting('t.till2')), '%Unknown hardware%'), 'hardware: unknown devices refused');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check((select hardware -> 'drawer' ->> 'enabled' from tills where id = current_setting('t.till2')::uuid) = 'true', 'hardware: till reads its settings');
select pg_temp.check(pg_temp.fails(format($$select public.set_till_hardware(%L, '{}')$$, current_setting('t.till2'))), 'hardware: budtender cannot change hardware');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails(format($$select public.set_till_hardware(%L, '{}')$$, current_setting('t.till2'))), 'hardware: stranger cannot change hardware');
reset role;

-- ───────────── Rewards, statements, HQ insights ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with('select public.set_loyalty(true, 1000, 10, 100, 50)', '%Only the owner%'), 'rewards: manager cannot change settings');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(pg_temp.fails_with('select public.set_loyalty(true, 1000, 600, 100, 50)', '%more than half%'), 'rewards: silly rates refused');
select pg_temp.check((public.set_loyalty(true, 1000, 10, 100, 50) -> 'settings' ->> 'on')::boolean, 'rewards: owner switches rewards on');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select set_config('t.r0', (public.member_points(current_setting('t.m1')::uuid) ->> 'balance'), false);
select set_config('t.rs1', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'member_id', current_setting('t.m1'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 4)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 10000))))).id::text, false);
select pg_temp.check((public.member_points(current_setting('t.m1')::uuid) ->> 'balance')::int = current_setting('t.r0')::int + 10, 'rewards: R100 earns 10 points');
select pg_temp.check(pg_temp.fails('select public.adjust_points(''' || current_setting('t.m1') || ''', 200, ''gift'')'), 'rewards: budtender cannot adjust points');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'points', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%can be used from 100%'), 'rewards: minimum before points can be used');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.adjust_points(%L, -100000, 'oops')$$, current_setting('t.m1')), '%more than the member has%'), 'rewards: balance never below zero');
select pg_temp.check((public.adjust_points(current_setting('t.m1')::uuid, 200, 'Launch gift') ->> 'balance')::int = current_setting('t.r0')::int + 210, 'rewards: manager adds points with a reason');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 10)), 'payments', jsonb_build_array(jsonb_build_object('method', 'points', 'amount_cents', 25000))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%Not enough points%'), 'rewards: cannot spend more points than held');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'points', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.p2')), '%member%'), 'rewards: walk-ins cannot pay with points');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'offline_at', now(), 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'points', 'amount_cents', 1000), jsonb_build_object('method', 'cash', 'amount_cents', 1500))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%needs the internet%'), 'rewards: no points offline');
select set_config('t.rs2', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'member_id', current_setting('t.m1'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 2)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'points', 'amount_cents', 2000), jsonb_build_object('method', 'cash', 'amount_cents', 3000))))).id::text, false);
select pg_temp.check((public.member_points(current_setting('t.m1')::uuid) ->> 'balance')::int = current_setting('t.r0')::int + 210 - 200 + 3, 'rewards: pay R20 with 200 points, earn only on the R30 cash');
select pg_temp.check((public.till_summary(current_setting('t.till2')::uuid) ->> 'cash_cents')::bigint >= 3000, 'rewards: points never count as cash in the cash-up');
select public.void_sale(current_setting('t.rs2')::uuid, 'Member changed mind');
select pg_temp.check((public.member_points(current_setting('t.m1')::uuid) ->> 'balance')::int = current_setting('t.r0')::int + 210, 'rewards: a void hands the points back');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select public.refund_sale(current_setting('t.rs1')::uuid, current_setting('t.till2')::uuid,
  (select jsonb_build_array(jsonb_build_object('sale_line_id', id, 'qty', 2)) from sale_lines where sale_id = current_setting('t.rs1')::uuid limit 1), 'points', 'Wrong papers');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check((public.member_points(current_setting('t.m1')::uuid) ->> 'balance')::int = current_setting('t.r0')::int + 210 - 5 + 500, 'rewards: refund takes back half the earned points and pays R50 as points');
select pg_temp.check((select count(*) from loyalty_points) = 0, 'rewards: budtender cannot read the points table');
select set_config('t.stmt', public.member_statement(current_setting('t.m1')::uuid, current_date - 1, current_date + 1)::text, false);
select pg_temp.check(jsonb_array_length(current_setting('t.stmt')::jsonb -> 'purchases') >= 2 and (current_setting('t.stmt')::jsonb -> 'points' ->> 'closing')::int = (public.member_points(current_setting('t.m1')::uuid) ->> 'balance')::int, 'statement: purchases and points add up');
select pg_temp.check((current_setting('t.stmt')::jsonb -> 'tab' ->> 'closing_cents')::bigint = 0, 'statement: settled tab closes at zero');
select pg_temp.check(pg_temp.fails_with(format($$select public.member_statement(%L, current_date, current_date - 5)$$, current_setting('t.m1')), '%start and end%'), 'statement: dates must make sense');
select pg_temp.check(pg_temp.fails('select public.hq_insights(''week'')'), 'insights: budtender cannot see HQ insights');
select pg_temp.check(pg_temp.fails('select public.loyalty_overview()'), 'rewards: budtender cannot see the rewards page');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select set_config('t.ins', public.hq_insights('week')::text, false);
select pg_temp.check(jsonb_array_length(current_setting('t.ins')::jsonb -> 'top_products') >= 1 and jsonb_array_length(current_setting('t.ins')::jsonb -> 'heat') >= 1, 'insights: best sellers and busy hours');
select pg_temp.check((current_setting('t.ins')::jsonb -> 'owed' ->> 'points')::int >= 705, 'insights: points owed to members');
select pg_temp.check((public.loyalty_overview() ->> 'members_with_points')::int >= 1, 'rewards: manager sees the rewards page');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails(format($$select public.member_points(%L)$$, current_setting('t.m1'))), 'rewards: stranger cannot see points');
select pg_temp.check(pg_temp.fails(format($$select public.member_statement(%L, current_date, current_date)$$, current_setting('t.m1'))), 'statement: stranger cannot see a statement');
reset role;
select pg_temp.check(pg_temp.fails('delete from loyalty_points'), 'rewards: points history cannot be deleted');
update members set status = 'pending' where id = current_setting('t.m1')::uuid;
update members set status = 'active' where id = current_setting('t.m1')::uuid;
select pg_temp.check((select points from loyalty_points where member_id = current_setting('t.m1')::uuid and kind = 'welcome') = 50, 'rewards: welcome points on approval');
update members set status = 'pending' where id = current_setting('t.m1')::uuid;
update members set status = 'active' where id = current_setting('t.m1')::uuid;
select pg_temp.check((select count(*) from loyalty_points where member_id = current_setting('t.m1')::uuid and kind = 'welcome') = 1, 'rewards: welcome points only once');
update organisations set loyalty_on = false;

-- ───────────── Business settings (works for any shop) ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with($$select public.set_business_settings('{"members_only": true}')$$, '%Only the owner%'), 'settings: manager cannot change business settings');
select pg_temp.check((public.business_settings() ->> 'min_age')::int = 18 and not (public.business_settings() ->> 'can_edit')::boolean, 'settings: defaults are how it always worked');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(pg_temp.fails_with($$select public.set_business_settings('{"rocket": 1}')$$, '%Unknown setting%'), 'settings: unknown settings refused');
select pg_temp.check(pg_temp.fails_with($$select public.set_business_settings('{"min_age": 16}')$$, '%18 to 25%'), 'settings: minimum age never under 18');
select pg_temp.check(pg_temp.fails_with($$select public.set_business_settings('{"member_prefix": "k1"}')$$, '%capital letters%'), 'settings: member letters checked');
select pg_temp.check((public.set_business_settings('{"members_only": true, "member_prefix": "KFC", "min_age": 21, "default_daily_limit_g": 10, "approval": "instant", "require_selfie": false, "vat_registered": false}') ->> 'members_only')::boolean, 'settings: owner saves settings');
select pg_temp.check((select settings ? 'members_only' and not settings ? 'require_id_photo' from organisations where id = (select organisation_id from staff where user_id = '00000000-0000-0000-0000-0000000000a1')), 'settings: only changes are stored');
select pg_temp.check((select vat_rate from products where id = current_setting('t.p2')::uuid) = 0, 'settings: not VAT registered sets products to 0%');
select set_config('t.pv', (public.save_product(null, jsonb_build_object('category_id', current_setting('t.papers'), 'name', 'Hemp wick', 'price_cents', 3000, 'vat_rate', 15), null)).id::text, false);
select pg_temp.check((select vat_rate from products where id = current_setting('t.pv')::uuid) = 0, 'settings: new products follow the business VAT');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check((public.business_settings() ->> 'idle_lock_minutes')::int = 15, 'settings: till can read settings');
select pg_temp.check(pg_temp.fails(format($$select public.set_business_settings('{"members_only": false}')$$)), 'settings: budtender cannot change settings');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.p2')), '%member%'), 'settings: members-only refuses walk-ins');
select set_config('t.os3', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'offline_at', now() - interval '5 minutes',
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))).id::text, false);
select pg_temp.check((select offline_flags @> array['no_member'] from sales where id = current_setting('t.os3')::uuid), 'settings: offline walk-in in a members-only shop is kept and flagged');
select pg_temp.check(pg_temp.fails_with(format($$select public.register_member(%L, 'Young', 'Adult', null, null, 'passport', 'ZX998877', %L, 'Lesotho', 'privacy-v1', false)$$, current_setting('t.shop'), (current_date - interval '19 years')::date), '%21 or older%'), 'settings: business minimum age');
select set_config('t.mnew', (public.register_member(current_setting('t.shop')::uuid, 'Nomsa', 'Dube', null, null, 'passport', 'ZX998878', (current_date - interval '30 years')::date, 'Lesotho', 'privacy-v1', false)).id::text, false);
select pg_temp.check((select member_no like 'KFC-M%' and status = 'active' and daily_limit_g = 10 from members where id = current_setting('t.mnew')::uuid), 'settings: own member letters, default limit, instant approval');
select pg_temp.check(pg_temp.fails('select public.add_starter_categories(array[''Seeds''])'), 'settings: budtender cannot add categories');
select pg_temp.check((select count(*) from public.category_catalogue()) >= 20, 'settings: category catalogue for every kind of shop');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(public.add_starter_categories(array['Seeds', 'Topicals', 'Flower']) = 2, 'settings: starter categories added once');
select pg_temp.check((select added from public.category_catalogue() where name = 'Seeds'), 'settings: catalogue shows what is added');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select public.set_business_settings('{"vat_registered": true, "members_only": false, "approval": "review", "member_prefix": null, "min_age": 18, "default_daily_limit_g": null, "require_selfie": true}');
select pg_temp.check((select vat_rate from products where id = current_setting('t.p2')::uuid) = 15, 'settings: VAT back on restores 15%');
select pg_temp.check((select settings = '{}'::jsonb from organisations where id = (select organisation_id from staff where user_id = '00000000-0000-0000-0000-0000000000a1')), 'settings: back to defaults stores nothing');
reset role;
select pg_temp.check((private.run_member_retention() ->> 'archived') is not null, 'settings: privacy clean-up runs with business periods');

-- ───────────── Self-setup and imports (step 2) ─────────────
reset role;
select pg_temp.check((public.self_signup_trial('New@Shop.co.za', 'Leaf & Co', 'ip1') ->> 'status') = 'new', 'signup: public sign-up creates a trial licence');
select pg_temp.check((select package = 'trial' and shops_allowed = 1 and ends_at between now() + interval '13 days' and now() + interval '15 days' from licences where owner_email = 'new@shop.co.za'), 'signup: 14-day trial, one shop');
select pg_temp.check((public.self_signup_trial('new@shop.co.za', 'Leaf & Co', 'ip1') ->> 'status') = 'resend', 'signup: signing up again resends the invite');
select pg_temp.check((public.self_signup_trial('owner@example.com', 'Again', 'ip2') ->> 'error') like '%already uses CannaPOS%', 'signup: email already in a business refused');
select pg_temp.check((public.self_signup_trial('bad-email', 'X Shop', 'ip2') ->> 'error') like '%valid email%', 'signup: bad email refused');
select public.self_signup_trial('a' || g || '@spam.test', 'Spam Shop', 'ip3') from generate_series(1, 5) g;
select pg_temp.check((public.self_signup_trial('z@spam.test', 'Spam Shop', 'ip3') ->> 'error') like '%Too many%', 'signup: rate limit per connection');
select set_config('t.selfsign', (select count(*) from licences where notes = 'Self sign-up')::text, false);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
select pg_temp.check(pg_temp.fails($$select public.self_signup_trial('x@y.co', 'Shop X', 'ip9')$$), 'signup: app users cannot call the trial function');
select pg_temp.check(pg_temp.fails('select * from private.signup_attempts'), 'signup: attempts are private');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((public.setup_status() ->> 'needs_wizard')::boolean and (public.setup_status() -> 'counts' ->> 'products')::int >= 2, 'setup: new business owner gets the wizard, with counts');
select pg_temp.check((public.save_setup_step('business') -> 'progress') ? 'business', 'setup: progress saved per step');
select pg_temp.check(pg_temp.fails_with($$select public.save_setup_step('launch_rocket')$$, '%Unknown%'), 'setup: unknown step refused');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with($$select public.save_setup_step('finish')$$, '%Only the owner%'), 'setup: manager cannot finish the setup');
select pg_temp.check(not (public.setup_status() ->> 'needs_wizard')::boolean, 'setup: only the owner sees the wizard');

-- products import: preview first, nothing saved
select set_config('t.prows', $j$[
  {"name": "Gelato 41", "category": "Flower", "sell_by": "grams", "price": "R 150,00", "strain_type": "Hybrid", "thc": "24", "barcode": "6009988776655", "qty": "120.5", "cost": "60", "supplier": "Highveld Farms"},
  {"name": "Choc chip cookie", "category": "Gummies", "sell_by": "each", "price": "45", "size": "10 mg", "qty": "30"},
  {"name": "Durban Poison", "category": "Flower", "price": "120"},
  {"name": "Gelato 41", "category": "Flower", "price": "150"},
  {"name": "Broken", "category": "Flower", "price": "abc", "thc": "140"},
  {"name": "Half rolls", "category": "Accessories", "sell_by": "unit", "price": "5", "qty": "2.5"}
]$j$, false);
select set_config('t.prev', public.import_products(current_setting('t.prows')::jsonb, 'stock.xlsx', current_setting('t.shop')::uuid, false)::text, false);
select pg_temp.check((current_setting('t.prev')::jsonb ->> 'new')::int = 2 and (current_setting('t.prev')::jsonb ->> 'duplicate')::int = 2 and (current_setting('t.prev')::jsonb ->> 'error')::int = 2, 'import: preview counts new, duplicates and errors');
select pg_temp.check((current_setting('t.prev')::jsonb -> 'rows' -> 4 ->> 'message') like '%Price%THC%', 'import: error says what is wrong');
select pg_temp.check((current_setting('t.prev')::jsonb -> 'rows' -> 1 ->> 'message') like '%New category: Gummies%', 'import: new category is shown');
select pg_temp.check(not exists (select 1 from products where name = 'Gelato 41'), 'import: preview saves nothing');
select pg_temp.check(pg_temp.fails_with(format($$select public.import_products(%L, 'stock.xlsx', %L, true)$$, current_setting('t.prows'), current_setting('t.shop')), '%rows in red%'), 'import: cannot save while rows are red');
select set_config('t.prows2', (select jsonb_agg(e) from jsonb_array_elements(current_setting('t.prows')::jsonb) with ordinality x(e, n) where n not in (5, 6))::text, false);
select set_config('t.pimp', (public.import_products(current_setting('t.prows2')::jsonb, 'stock.xlsx', current_setting('t.shop')::uuid, true) ->> 'import_id'), false);
select pg_temp.check((select price_cents = 15000 and strain_type = 'hybrid' and sell_by = 'gram' and import_id is not null from products where name = 'Gelato 41'), 'import: product saved with price in cents');
select pg_temp.check((select count(*) from products where import_id = current_setting('t.pimp')::uuid) = 2 and exists (select 1 from categories where name = 'Gummies'), 'import: duplicates skipped, new category made');
select pg_temp.check((select sum(s.on_hand) from public.shop_stock(current_setting('t.shop')::uuid) s join products p on p.id = s.product_id where p.import_id = current_setting('t.pimp')::uuid) = 150.5, 'import: opening stock received');
select pg_temp.check(exists (select 1 from suppliers where name = 'Highveld Farms') and exists (select 1 from suppliers where name = 'Opening stock'), 'import: suppliers found or made');
select pg_temp.check(exists (select 1 from product_codes where code = '6009988776655'), 'import: barcode saved');

-- stock import
select set_config('t.sprev', public.import_stock('[{"barcode": "6009988776655", "qty": "50", "cost": "55"}, {"name": "durban poison", "qty": "10"}, {"name": "Ghost product", "qty": "4"}, {"name": "Choc chip cookie", "size": "10 mg", "qty": "1.5"}]'::jsonb, 'count.csv', current_setting('t.shop')::uuid, false)::text, false);
select pg_temp.check((current_setting('t.sprev')::jsonb ->> 'new')::int = 2 and (current_setting('t.sprev')::jsonb ->> 'error')::int = 2, 'import: stock rows matched by barcode or name');
select set_config('t.simp', (public.import_stock('[{"barcode": "6009988776655", "qty": "50", "cost": "55"}]'::jsonb, 'count.csv', current_setting('t.shop')::uuid, true) ->> 'import_id'), false);

-- members import
select set_config('t.mrows', $j$[
  {"first_name": "Zola", "last_name": "Nkosi", "id_number": "9202204720083", "phone": "073 555 1234", "old_number": "OLD-77", "daily_limit": "15"},
  {"first_name": "Pieter", "last_name": "Botha", "date_of_birth": "1985-03-02", "email": "pieter@mail.co.za"},
  {"first_name": "Lebo", "last_name": "Mokoena", "phone": "082 123 4567", "date_of_birth": "1980-01-01"},
  {"first_name": "Zola", "last_name": "Nkosi", "id_number": "9202204720083"},
  {"first_name": "Kid", "last_name": "Young", "date_of_birth": "2015-01-01"},
  {"first_name": "No", "last_name": "Birthday"}
]$j$, false);
select set_config('t.mprev', public.import_members(current_setting('t.mrows')::jsonb, 'members.csv', current_setting('t.shop')::uuid, false)::text, false);
select pg_temp.check((current_setting('t.mprev')::jsonb ->> 'new')::int = 2 and (current_setting('t.mprev')::jsonb ->> 'duplicate')::int = 2 and (current_setting('t.mprev')::jsonb ->> 'error')::int = 2, 'import: member preview finds duplicates, under-age and missing birthday');
select set_config('t.mimp', (public.import_members((select jsonb_agg(e) from jsonb_array_elements(current_setting('t.mrows')::jsonb) with ordinality x(e, n) where n < 5), 'members.csv', current_setting('t.shop')::uuid, true) ->> 'import_id'), false);
select pg_temp.check((select count(*) from members where import_id = current_setting('t.mimp')::uuid and status = 'active' and id_check_due) = 2, 'import: members active, check ID on first visit');
select pg_temp.check((select date_of_birth = '1992-02-20' and daily_limit_g = 15 and notes like '%OLD-77%' and member_no like 'GS-M%' from members where first_name = 'Zola'), 'import: birthday from ID, limit and old number kept');
select set_config('t.mz', (select id::text from members where first_name = 'Zola'), false);
select set_config('t.mp', (select id::text from members where first_name = 'Pieter'), false);
select pg_temp.check(not exists (select 1 from loyalty_points where member_id = current_setting('t.mz')::uuid), 'import: no welcome points for imported members');

-- first visit: check ID
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.confirm_member_id(%L, 'sa_id', '8001015009087', null, 'privacy-v1', false)$$, current_setting('t.mz')), '%doesn''t match%'), 'check ID: number must match the one on file');
select pg_temp.check(not (public.confirm_member_id(current_setting('t.mz')::uuid, 'sa_id', '9202204720083', null, 'privacy-v1', true)).id_check_due, 'check ID: budtender confirms the ID');
select pg_temp.check(exists (select 1 from member_consents where member_id = current_setting('t.mz')::uuid), 'check ID: privacy notice recorded');
select pg_temp.check(pg_temp.fails_with(format($$select public.confirm_member_id(%L, 'sa_id', '8001015009087', null, 'privacy-v1', false)$$, current_setting('t.mp')), '%another member%'), 'check ID: someone else''s ID refused');
select pg_temp.check(pg_temp.fails($$select public.import_members('[{"first_name":"A","last_name":"B","date_of_birth":"1990-01-01"}]', 'x.csv', current_setting('t.shop')::uuid, false)$$), 'import: budtender cannot import');
select pg_temp.check(pg_temp.fails('select * from public.imports_list()'), 'import: budtender cannot see imports');

-- undo
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails(format($$select public.undo_import(%L)$$, current_setting('t.mimp'))), 'undo: outsiders cannot undo');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((select count(*) from public.imports_list()) = 3, 'undo: imports listed');
select pg_temp.check((public.undo_import(current_setting('t.mimp')::uuid) ->> 'archived')::int = 1, 'undo: member who already visited is archived, not deleted');
select pg_temp.check(not exists (select 1 from members where id = current_setting('t.mp')::uuid) and (select status from members where id = current_setting('t.mz')::uuid) = 'archived', 'undo: untouched member removed');
select pg_temp.check(pg_temp.fails_with(format($$select public.undo_import(%L)$$, current_setting('t.mimp')), '%already%'), 'undo: only once');
select public.undo_import(current_setting('t.simp')::uuid);
select public.undo_import(current_setting('t.pimp')::uuid);
select pg_temp.check((select count(*) from products where import_id = current_setting('t.pimp')::uuid and archived_at is null) = 0, 'undo: imported products archived');
select pg_temp.check(coalesce((select sum(s.on_hand) from public.shop_stock(current_setting('t.shop')::uuid) s join products p on p.id = s.product_id where p.import_id = current_setting('t.pimp')::uuid), 0) = 0, 'undo: imported stock taken off the shelf');
select pg_temp.check((public.import_products('[{"name": "Gelato 41", "category": "Flower", "price": "150"}]'::jsonb, 'again.csv', null, false) ->> 'new')::int = 1, 'undo: the same file can be imported again');
select pg_temp.check(not (public.save_setup_step('finish') ->> 'needs_wizard')::boolean, 'setup: owner finishes the wizard');
reset role;

-- ───────────── Offline mode ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select set_config('t.snap', public.offline_snapshot(current_setting('t.till2')::uuid)::text, false);
select pg_temp.check(jsonb_array_length(current_setting('t.snap')::jsonb -> 'products') >= 2, 'snapshot has products');
select pg_temp.check(exists (select 1 from jsonb_array_elements(current_setting('t.snap')::jsonb -> 'members') m where m ->> 'id' = current_setting('t.m1') and (m ->> 'today_g')::numeric = 3), 'snapshot has members with today''s grams');
select pg_temp.check(current_setting('t.snap') !~* 'id_number|date_of_birth|id_last4|selfie', 'snapshot never carries ID details');
select pg_temp.check(pg_temp.fails(format($$select public.offline_snapshot(%L)$$, current_setting('t.till'))), 'budtender cannot pull another till''s snapshot');
select set_config('t.os1', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'member_id', current_setting('t.m1'),
  'offline_at', now() - interval '2 hours',
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p1'), 'qty', 500, 'unit_price_cents', 12000)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 6000000))))).id::text, false);
select pg_temp.check((select offline_flags @> array['over_limit','stock_short'] and offline_at is not null from sales where id = current_setting('t.os1')::uuid), 'offline sale over stock and limit is kept and flagged');
select pg_temp.check((select sum(qty) from sale_lines where sale_id = current_setting('t.os1')::uuid) = 500, 'offline sale books every gram');
select set_config('t.os2', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(),
  'offline_at', now() - interval '1 hour',
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1, 'unit_price_cents', 2000)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2000))))).id::text, false);
select pg_temp.check((select total_cents = 2000 and offline_flags = array['after_cash_up', 'price_changed'] from sales where id = current_setting('t.os2')::uuid), 'offline sale keeps the cached price, and is flagged for that and for the cash-up it missed');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'offline_at', now() - interval '20 days', 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.p2')), '%impossible time%'), 'offline time sanity check');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'offline_at', now(), 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'account', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%need the internet%'), 'no on-account sales offline');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1, 'unit_price_cents', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 1))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2')), '%must add up%'), 'online sales ignore a price sent by the till');
reset role; -- the budtender can't read stock moves
select set_config('t.hs', (select coalesce(sum(m.qty_delta), 0)::text from stock_moves m join shops h on h.id = m.shop_id join tills t on t.shop_id = h.id where t.id = current_setting('t.till2')::uuid and m.product_id = current_setting('t.p2')::uuid), false);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', gen_random_uuid(), 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1), jsonb_build_object('product_id', %L, 'qty', %s)), 'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 1))))$$, current_setting('t.till2'), current_setting('t.m1'), current_setting('t.p2'), current_setting('t.p2'), greatest(current_setting('t.hs')::numeric, 1)::int), '%in stock%'), 'the same product on two lines cannot sell more than there is');
-- A budtender can't put a sale under someone else's name; a manager can send one that was left behind.
select set_config('t.os4', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(),
  'offline_at', now() - interval '30 minutes', 'sold_by', current_setting('t.owner'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1, 'unit_price_cents', 2500)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))).id::text, false);
select pg_temp.check((select staff_id::text = current_setting('t.bud') from sales where id = current_setting('t.os4')::uuid), 'a budtender''s offline sale is always their own');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select set_config('t.os5', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(),
  'offline_at', now() - interval '30 minutes', 'sold_by', current_setting('t.bud'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1, 'unit_price_cents', 2500)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))).id::text, false);
select pg_temp.check((select staff_id::text = current_setting('t.bud') from sales where id = current_setting('t.os5')::uuid), 'a manager sends a left-behind offline sale under the seller''s name');
select pg_temp.check(exists (select 1 from audit_log where action = 'sale.sent_for_staff' and after ->> 'sale_id' = current_setting('t.os5')), 'sending someone else''s offline sale is in the audit log');
select pg_temp.check((select staff_id::text = current_setting('t.owner') from public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(),
  'offline_at', now() - interval '30 minutes', 'sold_by', gen_random_uuid(),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1, 'unit_price_cents', 2500)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))), 'an unknown seller falls back to the manager');
-- A sale whose connection dropped: found if it was saved, otherwise its reference is closed for good.
select pg_temp.check((public.settle_sale(current_setting('t.till2')::uuid, (select client_ref from sales where id = current_setting('t.os5')::uuid)) ->> 'id') = current_setting('t.os5'), 'a dropped sale that was saved is found');
select set_config('t.gone', gen_random_uuid()::text, false);
select pg_temp.check(public.settle_sale(current_setting('t.till2')::uuid, current_setting('t.gone')::uuid) is null, 'a dropped sale that never arrived is not found');
select pg_temp.check(pg_temp.fails_with(format($$select public.create_sale(jsonb_build_object('till_id', %L, 'client_ref', %L, 'member_id', %L, 'lines', jsonb_build_array(jsonb_build_object('product_id', %L, 'qty', 1)), 'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))$$, current_setting('t.till2'), current_setting('t.gone'), current_setting('t.m1'), current_setting('t.p2')), '%was cancelled%'), 'and can no longer turn up later');
-- (Closing it on one till never closes it for another.)
select set_config('t.other_ref', gen_random_uuid()::text, false);
select public.settle_sale(current_setting('t.till3')::uuid, current_setting('t.other_ref')::uuid);
select pg_temp.check((public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', current_setting('t.other_ref'), 'member_id', current_setting('t.m1'),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 2500))))).id is not null, 'a till cannot close another till''s reference');
select pg_temp.check(pg_temp.fails('select * from private.cancelled_sales'), 'closed references are not readable');
-- The sale stays on the till (drawer) that made it, whichever till of the shop sends it.
begin;
create function pg_temp.left_behind(p_from uuid) returns public.sales language sql as $f$
  select public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(),
    'offline_at', now() - interval '30 minutes', 'sold_till', p_from, 'sold_by', current_setting('t.bud'),
    'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1, 'unit_price_cents', 2500)),
    'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 2500)))) $f$;
select set_config('t.oldtill', till_id::text, true) from public.register_till(current_setting('t.shop')::uuid, 'Earlier till');
reset role;
update public.tills set registered_at = now() - interval '1 day' where id = current_setting('t.oldtill')::uuid;  -- one transaction = one timestamp
set local role authenticated;
select set_config('t.os6', (pg_temp.left_behind(current_setting('t.oldtill')::uuid)).id::text, true);
select pg_temp.check((select till_id::text = current_setting('t.oldtill') from sales where id = current_setting('t.os6')::uuid), 'a left-behind sale stays on the till that took the money');
select pg_temp.check((public.till_summary(current_setting('t.oldtill')::uuid) ->> 'cash_cents')::bigint = 2500, 'and its cash is expected in that till''s drawer');
select pg_temp.check((public.sale_receipt(current_setting('t.os6')::uuid) -> 'lines' -> 0 ->> 'refunded_cents')::bigint = 0, 'receipt: nothing paid back yet');
select public.refund_sale(current_setting('t.os6')::uuid, current_setting('t.till2')::uuid,
  jsonb_build_array(jsonb_build_object('sale_line_id', (select id from sale_lines where sale_id = current_setting('t.os6')::uuid), 'qty', 1)), 'cash', 'brought back');
select pg_temp.check((public.sale_receipt(current_setting('t.os6')::uuid) -> 'lines' -> 0 ->> 'refunded_cents')::bigint = 2500, 'receipt: says what was paid back per line');
select public.delete_till(current_setting('t.oldtill')::uuid);
select pg_temp.check((pg_temp.left_behind(current_setting('t.oldtill')::uuid)).till_id::text = current_setting('t.till2'), 'a removed till can''t be cashed up, so its sale counts on the till sending it');
reset role;
insert into public.shops (organisation_id, code, name) select organisation_id, 'ZZQX', 'Other shop' from public.shops where id = current_setting('t.shop')::uuid;
insert into public.tills (shop_id, name, registered_by) select id, 'Other', current_setting('t.owner')::uuid from public.shops where code = 'ZZQX';
select set_config('t.fartill', (select t.id::text from public.tills t join public.shops s on s.id = t.shop_id where s.code = 'ZZQX'), true);
set local role authenticated;
reset role;
update public.staff set shop_id = (select id from public.shops where code = 'ZZQX') where id = current_setting('t.bud')::uuid;
set local role authenticated;
select pg_temp.check((pg_temp.left_behind(current_setting('t.till2')::uuid)).staff_id::text = current_setting('t.bud'), 'a seller who has moved shops keeps the sales they made here');
reset role;
delete from public.staff_shifts where staff_id = current_setting('t.bud')::uuid;
set local role authenticated;
select pg_temp.check((pg_temp.left_behind(current_setting('t.till2')::uuid)).staff_id::text = current_setting('t.owner'), 'someone who never worked at this shop can''t be named as the seller');
select pg_temp.check(pg_temp.fails_with('select pg_temp.left_behind(current_setting(''t.fartill'')::uuid)', '%made at another shop%'), 'a sale from another shop is never booked here');
rollback;
reset role;

-- ───────────── Licences & KingFisher Console ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(not public.is_platform_admin(), 'a shop owner is not the system admin');
select pg_temp.check(pg_temp.fails('select public.console_overview()'), 'owner cannot open the console');
select pg_temp.check(pg_temp.fails('select * from licences'), 'licences not readable directly');
select pg_temp.check(public.my_licence() ->> 'state' = 'active', 'owner sees own licence status');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal1');
select pg_temp.check(pg_temp.fails('select public.console_overview()'), 'console needs two-step');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select pg_temp.check(jsonb_array_length(public.console_overview() -> 'clients') = 1 + current_setting('t.selfsign')::int, 'admin sees clients (incl. self sign-ups)');
select pg_temp.check(pg_temp.fails_with($$select public.console_grant('{"email":"owner@example.com","business_name":"Again","package":"monthly"}')$$, '%already belongs%'), 'cannot grant an email already in a business');
select set_config('t.lic2', (public.console_grant('{"email":"Second@Example.com","business_name":"Second Business","package":"monthly","shops_allowed":1,"amount_cents":150000,"invoice_ref":"INV-002"}')).id::text, false);
select pg_temp.check(pg_temp.fails_with($$select public.console_grant('{"email":"second@example.com","business_name":"Dup","package":"trial"}')$$, '%waiting%'), 'one waiting licence per email');
select pg_temp.check((public.console_client(current_setting('t.lic2')::uuid) ->> 'state') = 'invited', 'new licence waits for set-up');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1', 'aal2');
select pg_temp.check(public.can_set_up(), 'licensed email may set up');
select set_config('t.org2', public.bootstrap_organisation('Second Business','Second Shop','SB','Second Owner')::text, false);
select pg_temp.check(not public.can_set_up(), 'licence used once');
select pg_temp.check((select count(*) from organisations) = 1, 'second owner sees only own business');
select pg_temp.check(pg_temp.fails_with($$insert into shops (organisation_id, name, code) values (current_setting('t.org2')::uuid, 'Shop Two', 'SC')$$, '%covers 1 shop%'), 'shop count limited by licence');
select set_config('t.sup2', (public.save_supplier(null, 'Second Supplier', null, null, null, null, false)).id::text, false);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select pg_temp.check((public.console_action(current_setting('t.lic2')::uuid, 'extend', '{"periods":2,"amount_cents":300000}')).ends_at > now() + interval '2 months', 'extend adds periods');
select pg_temp.check(pg_temp.fails_with(format($$select public.console_action(%L, 'suspend', '{}')$$, current_setting('t.lic2')), '%reason%'), 'suspend needs a reason');
select public.console_action(current_setting('t.lic2')::uuid, 'suspend', '{"reason":"Invoice INV-002 unpaid"}');
select pg_temp.check(jsonb_array_length(public.console_overview() -> 'income') >= 1, 'income log per month');
select pg_temp.check(public.console_client(current_setting('t.lic2')::uuid)::text !~* 'member_no|first_name|id_number', 'console shows no member data');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1', 'aal2');
select pg_temp.check(public.my_licence() ->> 'state' = 'suspended' and not public.my_licence_ok(), 'owner sees suspension');
select pg_temp.check(pg_temp.fails_with($$select public.save_supplier(null, 'Blocked Supplier', null, null, null, null, false)$$, '%suspended%'), 'suspended business cannot change data');
select pg_temp.check((select count(*) from suppliers) = 1, 'suspended business can still view');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((public.save_supplier(null, 'Other Biz Supplier', null, null, null, null, false)).id is not null, 'other businesses unaffected');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select public.console_action(current_setting('t.lic2')::uuid, 'restore', '{}');
select public.console_action(current_setting('t.lic2')::uuid, 'change_shops', '{"shops_allowed":2}');
select pg_temp.check(pg_temp.fails_with(format($$select public.console_action(%L, 'change_email', '{"email":"x@example.com"}')$$, current_setting('t.lic2')), '%set up already%'), 'owner email of a set-up business changes elsewhere');
select pg_temp.check((public.console_action(current_setting('t.lic2')::uuid, 'change_package', '{"package":"lifetime"}')).ends_at is null, 'lifetime has no end');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1', 'aal2');
select pg_temp.check((public.save_supplier(null, 'Back In Business', null, null, null, null, false)).id is not null, 'restored business can change data');
reset role;
select pg_temp.check(pg_temp.fails('delete from licence_events'), 'licence history cannot be deleted');

-- ───────────── Billing (step 3) ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(pg_temp.fails_with($$select public.choose_plan('monthly')$$, '%lifetime%'), 'billing: lifetime licence has nothing to pay');
select pg_temp.check(pg_temp.fails($$select public.console_billing()$$), 'billing: owners cannot open the KingFisher billing console');
select pg_temp.check(pg_temp.fails($$select * from billing_invoices$$) and pg_temp.fails($$select * from subscriptions$$), 'billing: tables not readable directly');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select public.console_action(current_setting('t.lic2')::uuid, 'change_package', '{"package":"monthly"}');
select pg_temp.check(jsonb_array_length(public.console_billing() -> 'missing') >= 4, 'billing: console lists the placeholders still to fill in');
select pg_temp.check(pg_temp.fails_with($$select public.console_billing_save('{"config":{"public_key":"sk_live_abc"}}')$$, '%SECRET%'), 'billing: secret keys refused in settings');
select pg_temp.check(pg_temp.fails_with($$select public.console_billing_save('{"config":{"vat_number":"123"}}')$$, '%VAT%'), 'billing: VAT number checked');
select public.console_billing_save('{"config":{"bank_name":"FNB","bank_account_no":"62000000000","vat_registered":true,"vat_number":"4000000001"},"plans":[{"code":"monthly","name":"Monthly","period":"monthly","price_cents":115000,"sort":1}]}');
select pg_temp.check((public.console_billing() -> 'config' ->> 'bank_name') = 'FNB' and (public.console_billing() -> 'plans' -> 0 ->> 'price_cents')::bigint = 115000, 'billing: Shane fills in details and prices');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails($$select public.my_billing()$$), 'billing: managers cannot see billing');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1', 'aal2');
select pg_temp.check((public.my_billing() -> 'pay' ->> 'online')::boolean = false and (public.my_billing() -> 'pay' -> 'eft' ->> 'bank') = 'FNB', 'billing: card off until provider set, EFT details shown');
select set_config('t.inv1', (public.choose_plan('monthly', 2) ->> 'invoice_id'), false);
select pg_temp.check((public.billing_invoice(current_setting('t.inv1')::uuid) ->> 'amount_cents')::bigint = 230000
  and (public.billing_invoice(current_setting('t.inv1')::uuid) ->> 'vat_cents')::bigint = 30000, 'billing: invoice = price per shop × shops, VAT part shown');
select set_config('t.inv1no', public.billing_invoice(current_setting('t.inv1')::uuid) ->> 'invoice_no', false);
select pg_temp.check(pg_temp.fails($$select public.billing_payment('{"event_id":"e1","invoice_no":"x","amount_cents":1}')$$), 'billing: owners cannot fake a payment');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.billing_invoice(%L)$$, current_setting('t.inv1')), '%not found%'), 'billing: other businesses cannot see the invoice');
reset role;
select set_config('t.end0', (select ends_at::text from licences where id = current_setting('t.lic2')::uuid), false);
select pg_temp.check(pg_temp.fails_with(format($$select public.billing_payment('{"event_id":"ev-1","invoice_no":"%s","amount_cents":1000}')$$, current_setting('t.inv1no')), '%Paid%'), 'billing: underpayment refused');
select pg_temp.check((public.billing_payment(jsonb_build_object('event_id', 'ev-2', 'invoice_no', current_setting('t.inv1no'), 'amount_cents', 230000, 'ref', 'PSK123', 'card_brand', 'visa', 'card_last4', '4242', 'authorization', 'AUTH_x')) ->> 'status') = 'paid', 'billing: card payment marks the invoice paid');
select pg_temp.check((public.billing_payment(jsonb_build_object('event_id', 'ev-2', 'invoice_no', current_setting('t.inv1no'), 'amount_cents', 230000)) ->> 'status') = 'duplicate', 'billing: the same webhook twice counts once');
select pg_temp.check((select ends_at > current_setting('t.end0')::timestamptz and shops_allowed = 2 and package = 'monthly' from licences where id = current_setting('t.lic2')::uuid), 'billing: payment extends the licence and sets the shops');
select pg_temp.check(exists (select 1 from licence_events where licence_id = current_setting('t.lic2')::uuid and action = 'payment' and amount_cents = 230000), 'billing: payment lands in the income log');
select pg_temp.check((select status = 'active' and card_last4 = '4242' from subscriptions where licence_id = current_setting('t.lic2')::uuid), 'billing: subscription active with card on file');
-- Renewal: the period ends, the invoice is made, the card fails, grace, pause, pay, reopen.
update licences set ends_at = now() + interval '2 days' where id = current_setting('t.lic2')::uuid;
select pg_temp.check((private.run_billing() ->> 'invoices')::int = 1, 'billing: renewal invoice 7 days before the end');
select pg_temp.check((private.run_billing() ->> 'invoices')::int = 0, 'billing: only one renewal invoice');
select pg_temp.check((select count(*) from public.billing_due_charges()) = 0, 'billing: card not charged early');
update billing_invoices set period_start = now() where licence_id = current_setting('t.lic2')::uuid and status = 'open';
select pg_temp.check((select count(*) from public.billing_due_charges()) = 1, 'billing: saved card charged on the renewal day');
select set_config('t.inv2no', (select invoice_no from billing_invoices where licence_id = current_setting('t.lic2')::uuid and status = 'open'), false);
select set_config('t.inv2', (select id::text from billing_invoices where invoice_no = current_setting('t.inv2no')), false);
select public.billing_payment_failed(jsonb_build_object('event_id', 'ev-3', 'invoice_no', current_setting('t.inv2no'), 'reason', 'Insufficient funds'));
select pg_temp.check((select status = 'active' and grace_until is null from subscriptions where licence_id = current_setting('t.lic2')::uuid)
  and (select status = 'failed' and attempts = 1 from billing_invoices where invoice_no = current_setting('t.inv2no')), 'billing: a card declined before the licence ends is recorded, without starting the grace period');
select public.billing_payment_failed(jsonb_build_object('event_id', 'ev-3-new', 'old_event_id', 'ev-3', 'invoice_no', current_setting('t.inv2no'), 'reason', 'Insufficient funds'));
select pg_temp.check((select attempts = 1 from billing_invoices where invoice_no = current_setting('t.inv2no')), 'billing: a decline stored under its old number and sent again counts once');
update licences set ends_at = now() - interval '1 hour' where id = current_setting('t.lic2')::uuid;
select pg_temp.check((private.run_billing() ->> 'past_due')::int = 1, 'billing: an unpaid licence that ended is past due');
select pg_temp.check((select status = 'past_due' and grace_until > now() from subscriptions where licence_id = current_setting('t.lic2')::uuid), 'billing: the grace period starts when the licence has ended');
update subscriptions set status = 'active', grace_until = null where licence_id = current_setting('t.lic2')::uuid;
select public.billing_payment_failed(jsonb_build_object('event_id', 'ev-3b', 'invoice_no', current_setting('t.inv2no'), 'reason', 'Insufficient funds'));
select pg_temp.check((select status = 'past_due' and grace_until > now() from subscriptions where licence_id = current_setting('t.lic2')::uuid), 'billing: a card declined after the licence ended starts the grace period');
update licences set ends_at = now() - interval '10 days' where id = current_setting('t.lic2')::uuid;
update subscriptions set grace_until = now() - interval '1 day' where licence_id = current_setting('t.lic2')::uuid;
select pg_temp.check((private.run_billing() ->> 'paused')::int = 1, 'billing: paused after the grace period');
select pg_temp.check((select suspended_at is not null from licences where id = current_setting('t.lic2')::uuid), 'billing: pause uses the licence suspend');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1', 'aal2');
select pg_temp.check((public.my_licence() ->> 'open_invoice')::boolean and (public.my_billing() -> 'open_invoice') is not null, 'billing: paused owner still sees the invoice to pay');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.console_invoice_action(%L, 'mark_paid', '{}')$$, current_setting('t.inv2')::uuid), '%reference%'), 'billing: EFT needs a reference');
select pg_temp.check((public.console_invoice_action(current_setting('t.inv2')::uuid, 'mark_paid', '{"ref":"EFT 2026-12-20"}') ->> 'status') = 'paid', 'billing: Shane marks an EFT payment');
select pg_temp.check((public.console_billing() -> 'totals' ->> 'mrr_cents')::bigint = 230000, 'billing: monthly income total');
reset role;
select pg_temp.check((select suspended_at is null and ends_at > now() from licences where id = current_setting('t.lic2')::uuid)
  and (select status from subscriptions where licence_id = current_setting('t.lic2')::uuid) = 'active', 'billing: payment reopens the business automatically');
-- A trial that ends without a plan pauses after the grace too; Shane's manual pauses are never lifted by a payment.
select pg_temp.check((select count(*) from licences where package = 'trial' and organisation_id is null) >= 1 and (private.run_billing() ->> 'paused')::int = 0, 'billing: sign-ups not yet set up are left alone');
select pg_temp.check((select package from licences where licence_no = 1) = 'lifetime' and (select suspended_at is null from licences where licence_no = 1), 'billing: lifetime licences untouched');

-- ───────────── KingFisher Market (step 4) ─────────────
reset role;
insert into auth.users values ('00000000-0000-0000-0000-0000000000a2', 'grower@farm.example'), ('00000000-0000-0000-0000-0000000000a3', 'glass@gear.example');
set role service_role;
select pg_temp.check((public.supplier_signup('{"email":"mgr@example.com","trading_name":"Sneaky","contact_name":"Mia","accept":true}', 'ip-m') ->> 'error') like '%shop%', 'market: a shop login cannot also be a supplier');
select pg_temp.check((public.supplier_signup('{"email":"grower@farm.example","trading_name":"Highveld Farms","contact_name":"Sipho"}', 'ip-m') ->> 'error') like '%terms%', 'market: supplier must accept the terms');
select pg_temp.check((public.supplier_signup('{"email":"grower@farm.example","trading_name":"Highveld Farms","contact_name":"Sipho","province":"Gauteng","supply_types":["Flower","Pre-rolls","Seeds"],"accept":true}', 'ip-m') ->> 'status') = 'new', 'market: supplier signs up free');
select pg_temp.check((select supply_types = array['Flower','Pre-rolls'] and status = 'pending' and province = 'Gauteng' from market_suppliers where email = 'grower@farm.example'), 'market: pending, no seeds or clones');
select pg_temp.check((public.supplier_signup('{"email":"GROWER@farm.example","trading_name":"Highveld Farms","contact_name":"Sipho","accept":true}', 'ip-m') ->> 'status') = 'resend', 'market: signing up twice resends the invite');
select public.supplier_signup('{"email":"glass@gear.example","trading_name":"Glass & Grind","contact_name":"Raj","supply_types":["Glass"],"accept":true}', 'ip-m2');
reset role;

set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(public.supplier_session() is null and pg_temp.fails($$select public.claim_supplier('X')$$), 'market: shop owners are not suppliers');
select pg_temp.check(pg_temp.fails($$select public.supplier_home()$$) and pg_temp.fails($$select public.console_market()$$), 'market: shop owner has no supplier portal or console');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', 'aal1');
select pg_temp.check((public.supplier_session() ->> 'claim')::boolean, 'market: invited supplier can claim the account');
select pg_temp.check((public.claim_supplier('Sipho Dlamini') ->> 'status') = 'pending', 'market: claimed, waiting for review');
select set_config('t.ms1', public.my_supplier_id()::text, false);
select pg_temp.check(pg_temp.fails_with($$select public.save_listing('{"category":"Seeds","name":"Autoflower seeds","price_cents":5000}')$$, '%seeds and clones%'), 'market: seeds refused');
select pg_temp.check(pg_temp.fails_with(format($$select public.save_listing('{"category":"Flower","name":"Gelato","price_cents":4500,"photos":["%s/00000000-0000-0000-0000-000000000000-1.jpg"]}')$$, gen_random_uuid()), '%photo%'), 'market: another supplier''s photo refused');
select pg_temp.check(pg_temp.fails_with($$select public.save_listing('{"category":"Pre-rolls","name":"House pre-roll","price_cents":2500}')$$, '%grams%'), 'market: pre-rolls need grams per item for member limits');
select set_config('t.ml1', (public.save_listing(jsonb_build_object('category', 'Flower', 'name', 'Gelato #41', 'strain', 'Gelato', 'strain_type', 'hybrid', 'thc_pct', 24.5,
  'grow_method', 'indoor', 'lab_tested', true, 'description', 'Dense, frosty indoor flower.', 'price_cents', 4500, 'min_qty', 100, 'step_qty', 50, 'qty_available', 1000,
  'photos', jsonb_build_array(current_setting('t.ms1') || '/00000000-0000-0000-0000-000000000001-1.jpg', current_setting('t.ms1') || '/00000000-0000-0000-0000-000000000002-2.jpg'),
  'details', '[{"label":"Terpenes","value":"Limonene, caryophyllene"},{"label":"","value":"dropped"}]'::jsonb)) ->> 'id'), false);
select pg_temp.check((public.supplier_listing(current_setting('t.ml1')::uuid) -> 'photos' ->> 1) like '%-2.jpg' and jsonb_array_length(public.supplier_listing(current_setting('t.ml1')::uuid) -> 'details') = 1
  and (public.supplier_listing(current_setting('t.ml1')::uuid) ->> 'sell_by') = 'gram', 'market: listing keeps photos and product info');
select set_config('t.ml2', (public.save_listing('{"category":"Pre-rolls","name":"House pre-roll 1 g","grams_per_unit":1,"price_cents":2500,"min_qty":10,"step_qty":10,"qty_available":100}') ->> 'id'), false);
select pg_temp.check(pg_temp.fails_with(format($$select public.listing_action(%L, 'set_qty', 2.5)$$, current_setting('t.ml2')), '%whole numbers%'), 'market: unit stock in whole numbers');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(jsonb_array_length(public.market_browse() -> 'listings') = 0, 'market: pending suppliers are not on the market yet');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select pg_temp.check((public.console_market() -> 'totals' ->> 'pending')::int = 2, 'market: KingFisher sees applications to review');
select public.console_market_action(current_setting('t.ms1')::uuid, 'approve');
select pg_temp.check(pg_temp.fails_with(format($$select public.console_market_action(%L, 'verify')$$, current_setting('t.ms1')), '%document%'), 'market: Verified only after a document is checked');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', 'aal1');
select public.claim_supplier('Raj Pillay');
select set_config('t.ms2', public.my_supplier_id()::text, false);
select public.supplier_save_profile('{"min_order_cents":100000,"delivers_to":["Gauteng","Mars"],"province":"Western Cape"}');
select pg_temp.check((public.supplier_home() -> 'supplier' -> 'delivers_to') = '["Gauteng"]'::jsonb, 'market: only real provinces kept');
select set_config('t.ml3', (public.save_listing('{"category":"Glass","name":"Beaker bong 30 cm","price_cents":30000,"qty_available":5}') ->> 'id'), false);
select public.supplier_add_document('cipc', current_setting('t.ms2') || '/cipc.pdf', 'CIPC certificate.pdf');
select pg_temp.check(pg_temp.fails_with($$select public.supplier_add_document('id', 'someone-else/id.pdf', 'x.pdf')$$, '%belong%'), 'market: documents only in your own folder');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select public.console_market_action(current_setting('t.ms2')::uuid, 'approve');
select public.console_market_action(current_setting('t.ms2')::uuid, 'doc', jsonb_build_object('doc_id', (public.console_market_supplier(current_setting('t.ms2')::uuid) -> 'documents' -> 0 ->> 'id'), 'status', 'approved'));
select pg_temp.check((public.console_market_action(current_setting('t.ms2')::uuid, 'verify') -> 'supplier' ->> 'verified')::boolean, 'market: checked documents earn KingFisher Verified');

-- Shops browse and order (no approval, no spend limit).
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails($$select public.market_browse()$$), 'market: budtenders don''t see the market');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(jsonb_array_length(public.market_browse() -> 'listings') = 3, 'market: approved suppliers'' listings show');
select pg_temp.check(jsonb_array_length(public.market_browse('{"verified":true}') -> 'listings') = 1 and jsonb_array_length(public.market_browse('{"q":"gelato"}') -> 'listings') = 1
  and jsonb_array_length(public.market_browse('{"province":"Gauteng"}') -> 'listings') = 3, 'market: search and filters');
select pg_temp.check((public.market_listing(current_setting('t.ml1')::uuid) -> 'supplier' ->> 'trading_name') = 'Highveld Farms', 'market: product page with supplier card');
select pg_temp.check(pg_temp.fails_with(format($$select public.market_place_order(%L, '[{"listing_id":"%s","qty":120}]')$$, current_setting('t.shop'), current_setting('t.ml1')), '%steps%'), 'market: order steps');
select pg_temp.check(pg_temp.fails_with(format($$select public.market_place_order(%L, '[{"listing_id":"%s","qty":50}]')$$, current_setting('t.shop'), current_setting('t.ml1')), '%smallest%'), 'market: minimum quantity');
select pg_temp.check(pg_temp.fails_with(format($$select public.market_place_order(%L, '[{"listing_id":"%s","qty":2000}]')$$, current_setting('t.shop'), current_setting('t.ml1')), '%left%'), 'market: cannot order more than the supplier has');
select pg_temp.check(pg_temp.fails_with(format($$select public.market_place_order(%L, '[{"listing_id":"%s","qty":1}]')$$, current_setting('t.shop'), current_setting('t.ml3')), '%minimum order%'), 'market: supplier minimum order value');
select set_config('t.mo', public.market_place_order(current_setting('t.shop')::uuid,
  jsonb_build_array(jsonb_build_object('listing_id', current_setting('t.ml1'), 'qty', 150), jsonb_build_object('listing_id', current_setting('t.ml2'), 'qty', 20)), 'Deliver before Friday')::text, false);
select pg_temp.check(jsonb_array_length(current_setting('t.mo')::jsonb) = 1 and (current_setting('t.mo')::jsonb -> 0 ->> 'total_cents')::bigint = 150 * 4500 + 20 * 2500, 'market: one order per supplier, totals right');
select set_config('t.mpo', current_setting('t.mo')::jsonb -> 0 ->> 'po_id', false);
select pg_temp.check((select status = 'sent' and market_status = 'placed' and po_no like 'PO-%' from purchase_orders where id = current_setting('t.mpo')::uuid), 'market: the order is a sent purchase order');
select pg_temp.check((select count(*) from products where market_listing_id is not null and not active and price_cents = 0) = 2, 'market: new products wait for a selling price before the till sells them');
select pg_temp.check((select count(*) from suppliers where market_supplier_id = current_setting('t.ms1')::uuid) = 1, 'market: supplier added to the shop''s suppliers');
select pg_temp.check(pg_temp.fails_with(format($$select public.receive_po_line(%L, 'MK1', 150, null, null)$$, (select id from purchase_order_lines where po_id = current_setting('t.mpo')::uuid and listing_id = current_setting('t.ml1')::uuid)), '%accept%'), 'market: wait for the supplier to accept');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', 'aal1');
select pg_temp.check(pg_temp.fails(format($$select public.supplier_order(%L)$$, current_setting('t.mpo'))) and jsonb_array_length(public.supplier_orders('all')) = 0, 'market: suppliers only see their own orders');
select pg_temp.check((select count(*) from purchase_orders) = 0 and pg_temp.fails($$select * from market_listings$$), 'market: suppliers cannot read shop tables');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', 'aal1');
select pg_temp.check((public.supplier_home() -> 'orders' ->> 'new')::int = 1 and (public.supplier_order(current_setting('t.mpo')::uuid) -> 'shop' ->> 'name') = 'Green Street Brits', 'market: supplier sees the new order and the shop');
select public.market_message(current_setting('t.mpo')::uuid, 'Can deliver Thursday morning');
select pg_temp.check((public.supplier_order_action(current_setting('t.mpo')::uuid, 'accept') ->> 'market_status') = 'accepted', 'market: supplier accepts');
reset role;
select pg_temp.check((select qty_available from market_listings where id = current_setting('t.ml1')::uuid) = 850 and (select qty_available from market_listings where id = current_setting('t.ml2')::uuid) = 80, 'market: accepting takes the stock off the listing');
select pg_temp.check((select commission_cents from purchase_orders where id = current_setting('t.mpo')::uuid) = 0, 'market: commission built in at 0%');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_po_status(%L, 'cancel')$$, current_setting('t.mpo')), '%already accepted%'), 'market: accepted order cannot be cancelled by the shop');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', 'aal1');
select public.supplier_order_action(current_setting('t.mpo')::uuid, 'dispatch', '{"waybill":"TCG123456"}');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((public.market_order(current_setting('t.mpo')::uuid) ->> 'waybill') = 'TCG123456' and jsonb_array_length(public.market_order(current_setting('t.mpo')::uuid) -> 'messages') = 1, 'market: shop sees dispatch and messages');
select pg_temp.check(pg_temp.fails_with(format($$select public.market_rate(%L, '{"stars":5}')$$, current_setting('t.mpo')), '%arrived%'), 'market: rate only after it arrived');
select set_config('t.mp1', (select product_id::text from purchase_order_lines where po_id = current_setting('t.mpo')::uuid and listing_id = current_setting('t.ml1')::uuid), false);
select public.receive_po_line((select id from purchase_order_lines where po_id = current_setting('t.mpo')::uuid and listing_id = current_setting('t.ml1')::uuid), 'HF-0412', 150, null, null);
select pg_temp.check((public.receive_po_line((select id from purchase_order_lines where po_id = current_setting('t.mpo')::uuid and listing_id = current_setting('t.ml2')::uuid), 'HF-PR1', 20, null, null)).status = 'received', 'market: received with the normal order receiving');
select pg_temp.check((select market_status = 'delivered' and delivered_at is not null from purchase_orders where id = current_setting('t.mpo')::uuid), 'market: marked delivered for the supplier');
select pg_temp.check((select on_hand from public.shop_stock(current_setting('t.shop')::uuid) where product_id = current_setting('t.mp1')::uuid) = 150
  and (select cost_cents from stock_batches where batch_code = 'HF-0412') = 4500, 'market: stock and cost price land in inventory');
select pg_temp.check((public.market_rate(current_setting('t.mpo')::uuid, '{"stars":5,"quality":5,"comment":"Top quality, on time"}') -> 'rating' ->> 'stars')::int = 5, 'market: shop rates the supplier');
select pg_temp.check((public.market_supplier(current_setting('t.ms1')::uuid) -> 'supplier' -> 'rating' ->> 'avg')::numeric = 5, 'market: rating on the supplier page');
select set_config('t.mpo2', public.market_place_order(current_setting('t.shop')::uuid, jsonb_build_array(jsonb_build_object('listing_id', current_setting('t.ml2'), 'qty', 30))) -> 0 ->> 'po_id', false);
select set_config('t.mpo3', public.market_place_order(current_setting('t.shop')::uuid, jsonb_build_array(jsonb_build_object('listing_id', current_setting('t.ml2'), 'qty', 10))) -> 0 ->> 'po_id', false);
select pg_temp.check((public.set_po_status(current_setting('t.mpo3')::uuid, 'cancel')).market_status = 'cancelled', 'market: shop can cancel before the supplier accepts');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', 'aal1');
select pg_temp.check(pg_temp.fails_with(format($$select public.supplier_order_action(%L, 'decline')$$, current_setting('t.mpo2')), '%why%'), 'market: declining needs a reason');
select pg_temp.check((public.supplier_order_action(current_setting('t.mpo2')::uuid, 'decline', '{"note":"Out until next harvest"}') ->> 'status') = 'cancelled', 'market: declined order closes the purchase order');
select public.listing_action(current_setting('t.ml2')::uuid, 'sold_out');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check((select bool_and((x ->> 'sold_out')::boolean) from jsonb_array_elements(public.market_browse() -> 'listings') x where x ->> 'id' = current_setting('t.ml2'))
  and jsonb_array_length(public.market_browse('{"in_stock":true}') -> 'listings') = 2, 'market: sold out by itself at 0');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails($$select public.market_browse()$$) and pg_temp.fails(format($$select public.market_order(%L)$$, current_setting('t.mpo')))
  and pg_temp.fails(format($$select public.market_message(%L, 'hi')$$, current_setting('t.mpo'))), 'market: strangers see nothing');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select public.console_market_action(current_setting('t.ms1')::uuid, 'suspend', '{"note":"Test pause"}');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2', 'aal1');
select pg_temp.check(pg_temp.fails_with($$select public.save_listing('{"category":"Flower","name":"New one","price_cents":100}')$$, '%paused%'), 'market: a paused supplier cannot list');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(jsonb_array_length(public.market_browse() -> 'listings') = 1, 'market: a paused supplier disappears from the market');
reset role;

-- ───────────── Support (step 5) ─────────────
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails_with($$select public.report_problem('{"subject":"Hi","body":"x"}')$$, '%title%'), 'support: needs a title');
select pg_temp.check(pg_temp.fails_with($$select public.report_problem('{"subject":"Printer","body":"x","screenshot_path":"someone-else/00000000-0000-0000-0000-000000000000.jpg"}')$$, '%Screenshot%'), 'support: only your own screenshot');
select set_config('t.sup1', (public.report_problem(jsonb_build_object('kind', 'problem', 'subject', 'Till froze on pay', 'body', 'Tapped Pay and nothing happened.',
  'page_path', '/checkout', 'device', jsonb_build_object('browser', 'Chrome 131', 'screen', '1280x800'),
  'screenshot_path', '00000000-0000-0000-0000-0000000000b1/11111111-2222-3333-4444-555555555555.jpg')) ->> 'id'), false);
select pg_temp.check((public.my_support_ticket(current_setting('t.sup1')::uuid) ->> 'ticket_no') like 'SUP-0000%'
  and (public.my_support_ticket(current_setting('t.sup1')::uuid) ->> 'reporter_role') = 'budtender'
  and (public.my_support_ticket(current_setting('t.sup1')::uuid) ->> 'shop') is not null, 'support: budtender reports a problem from the till');
select pg_temp.check(jsonb_array_length(public.my_support_tickets()) = 1, 'support: sees own requests');
select pg_temp.check(pg_temp.fails('select * from support_tickets') and pg_temp.fails('select public.console_support()'), 'support: no direct reads, no inbox');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(jsonb_array_length(public.my_support_tickets()) = 0 and pg_temp.fails(format($$select public.my_support_ticket(%L)$$, current_setting('t.sup1')))
  and pg_temp.fails(format($$select public.support_reply(%L, 'me too')$$, current_setting('t.sup1'))), 'support: other users (even the owner) cannot read or answer it');
select pg_temp.check(pg_temp.fails('select public.console_support()'), 'support: a shop owner has no support inbox');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal1');
select pg_temp.check(pg_temp.fails_with($$select public.report_problem('{"subject":"Spam spam","body":"x"}')$$, '%CannaPOS users%'), 'support: strangers cannot send requests');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3', 'aal1');
select pg_temp.check((public.report_problem('{"kind":"question","subject":"How do I add photos?","body":"Where is the camera button?"}') ->> 'reporter_role') = 'supplier', 'support: market suppliers can ask too');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal1');
select pg_temp.check(pg_temp.fails('select public.console_support()'), 'support: inbox needs two-step');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1', 'aal2');
select pg_temp.check((public.console_support() -> 'totals' ->> 'unread')::int = 2, 'support: KingFisher sees new requests');
select pg_temp.check((public.console_support_ticket(current_setting('t.sup1')::uuid) ->> 'email') is not null
  and (public.console_support_ticket(current_setting('t.sup1')::uuid) -> 'device' ->> 'browser') = 'Chrome 131', 'support: admin sees who and on what device');
select pg_temp.check((public.console_support_action(current_setting('t.sup1')::uuid, 'reply', '{"body":"Thanks, fixed in the next update."}') ->> 'status') = 'answered', 'support: reply marks it answered');
select pg_temp.check(pg_temp.fails_with(format($$select public.console_support_action(%L, 'status', '{"status":"lost"}')$$, current_setting('t.sup1')), '%Unknown%'), 'support: bad status refused');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check((public.my_support_tickets() -> 0 ->> 'unread')::boolean, 'support: reporter sees an unread reply');
select pg_temp.check(jsonb_array_length(public.my_support_ticket(current_setting('t.sup1')::uuid) -> 'messages') = 1, 'support: reporter reads the reply');
select pg_temp.check(not (public.my_support_tickets() -> 0 ->> 'unread')::boolean, 'support: reading it clears the badge');
select pg_temp.check((public.support_reply(current_setting('t.sup1')::uuid, 'Still happens on till 2') ->> 'status') = 'open', 'support: answering reopens it');
select pg_temp.check((public.support_reply(current_setting('t.sup1')::uuid, '', true) ->> 'status') = 'closed', 'support: reporter closes it as sorted');
reset role;

-- ───────────── Super users (main admin grants the licensing portal) ─────────────
insert into auth.users values ('00000000-0000-0000-0000-0000000000a4','investor@example.com');
insert into platform_admins (user_id) values ('00000000-0000-0000-0000-0000000000a1') on conflict do nothing;
select set_config('t.mgr', (select id::text from staff where user_id = '00000000-0000-0000-0000-0000000000c1'), false);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(public.is_main_admin(), 'super: Shane is the main admin');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_super_user(%L, true)$$, current_setting('t.bud')), '%sign-in email%'), 'super: a budtender needs a sign-in email first');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_super_user(%L, false)$$, current_setting('t.owner')), '%always%'), 'super: the main admin stays a super user');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(not public.is_main_admin() and not public.is_platform_admin(), 'super: a manager has no portal');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_super_user(%L, true)$$, current_setting('t.mgr')), '%main admin%'), 'super: only the main admin makes super users');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((select is_superuser and role = 'owner' and shop_id is null from public.set_super_user(current_setting('t.mgr')::uuid, true)), 'super: main admin makes the manager a super user (owner)');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(public.is_platform_admin() and (public.console_overview() -> 'clients') is not null, 'super: a super user opens the licensing portal');
select pg_temp.check(pg_temp.fails_with(format($$select public.set_super_user(%L, false)$$, current_setting('t.mgr')), '%main admin%'), 'super: a super user cannot change super users');
select pg_temp.check(pg_temp.fails_with('select public.set_mfa_required(true)', '%main admin%'), 'super: testing mode stays with the main admin');
reset role;
set role service_role;
select pg_temp.check(pg_temp.fails_with(format($$select public.admin_super_update_staff(%L, %L, null, 'budtender', %L, null, null)$$, current_setting('t.mgr'), current_setting('t.owner'), current_setting('t.shop')), '%Not allowed%'), 'super: a super user cannot edit other accounts');
select pg_temp.check(pg_temp.fails_with(format($$select public.admin_create_super_user(%L, '00000000-0000-0000-0000-0000000000a4', 'Investor', 'investor@example.com')$$, current_setting('t.mgr')), '%main admin%'), 'super: only the main admin invites super users');
select set_config('t.inv', (public.admin_create_super_user(current_setting('t.owner')::uuid, '00000000-0000-0000-0000-0000000000a4', 'Investor', 'Investor@Example.com')).id::text, false);
select pg_temp.check((select is_superuser and role = 'owner' and email = 'investor@example.com' and staff_code ~ '^OWN[0-9]{2}$' from staff where id = current_setting('t.inv')::uuid), 'super: invited by email straight in as a super user');
select pg_temp.check((public.admin_super_update_staff(current_setting('t.owner')::uuid, current_setting('t.mgr')::uuid, null, 'manager', current_setting('t.shop')::uuid, null, null)).is_superuser = false, 'super: making them a manager again removes super user');
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(not public.is_platform_admin() and pg_temp.fails('select public.console_overview()'), 'super: removed super user loses the portal at once');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a4', 'aal2');
select pg_temp.check(public.is_platform_admin() and not public.is_main_admin(), 'super: the investor opens the portal, is not main admin');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select public.set_super_user(current_setting('t.inv')::uuid, false);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a4', 'aal2');
select pg_temp.check(not public.is_platform_admin(), 'super: main admin takes the portal away again');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select public.set_super_user(current_setting('t.inv')::uuid, true);
reset role;
select pg_temp.check(pg_temp.fails_with(format($$update staff set active = false where id = %L$$, current_setting('t.owner')), '%main admin%'), 'super: main admin cannot be switched off');
select pg_temp.check(pg_temp.fails_with(format($$update staff set role = 'manager' where id = %L$$, current_setting('t.owner')), '%main admin%'), 'super: main admin cannot be demoted');
select pg_temp.check(pg_temp.fails_with($$delete from platform_admins where user_id = '00000000-0000-0000-0000-0000000000a1'$$, '%main admin%'), 'super: main admin keeps the portal');
select pg_temp.check(pg_temp.fails($$update staff set is_main_admin = true where id = current_setting('t.inv')::uuid$$), 'super: there is only one main admin');
update staff set active = false where id = current_setting('t.inv')::uuid;
select pg_temp.check(not exists (select 1 from platform_admins where user_id = '00000000-0000-0000-0000-0000000000a4'), 'super: switching a super user off removes the portal');
select pg_temp.check((select count(*) from audit_log where action in ('SUPER_USER_GRANTED', 'SUPER_USER_REMOVED', 'SUPER_USER_INVITED')) >= 5, 'super: every change is logged');

-- ───────────── Testing mode for every business + Reset account ─────────────
insert into auth.users values ('00000000-0000-0000-0000-0000000000a5','trial@example.com');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select public.set_mfa_required(false);
reset role;
select pg_temp.check(not exists (select 1 from organisations where mfa_required), 'testmode: the switch covers every business');
set role service_role;
select pg_temp.check((public.self_signup_trial('trial@example.com', 'Trial Shop', 'ipT') ->> 'status') = 'new', 'reset: a test business signs up');
reset role;
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a5', 'aal1');
select set_config('t.torg', public.bootstrap_organisation('Trial Shop', 'Trial Branch', 'TS', 'Trial Owner')::text, false);
reset role;
select pg_temp.check((select not mfa_required from organisations where id = current_setting('t.torg')::uuid), 'testmode: a brand-new business starts in testing mode (no authenticator page)');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a5', 'aal1');
select public.add_starter_categories(array['Flower']);
select set_config('t.tprod', (public.save_product(null, jsonb_build_object('category_id', (select id from categories where organisation_id = current_setting('t.torg')::uuid limit 1), 'name', 'Test Bud', 'price_cents', 9000), null)).id::text, false);
select public.receive_stock((select id from shops where organisation_id = current_setting('t.torg')::uuid), current_setting('t.tprod')::uuid, (public.save_supplier(null, 'Test Grower', 'Tom', '0820000000', null, null, false)).id, 'TB-1', 20, 4000, null, 'test');
reset role;
select pg_temp.check((select count(*) from stock_moves where organisation_id = current_setting('t.torg')::uuid) > 0 and (select count(*) from audit_log where organisation_id = current_setting('t.torg')::uuid) > 0, 'reset: the test business has stock and history');

set role service_role;
select pg_temp.check((public.admin_reset_preview(current_setting('t.owner')::uuid, current_setting('t.owner')::uuid, null) ->> 'error') like '%main admin%', 'reset: the main admin can never be reset');
select pg_temp.check(pg_temp.fails_with(format($$select public.admin_reset_preview(%L, %L, null)$$, current_setting('t.mgr'), current_setting('t.inv')), '%main admin%'), 'reset: only the main admin resets accounts');
select pg_temp.check((public.admin_reset_preview(current_setting('t.owner')::uuid, current_setting('t.inv')::uuid, null) ->> 'confirm') = 'investor@example.com', 'reset: preview asks to type the email');
select pg_temp.check(pg_temp.fails_with(format($$select public.admin_reset_account(%L, %L, null, 'yes')$$, current_setting('t.owner'), current_setting('t.inv')), '%exactly%'), 'reset: nothing happens without the typed email');
select set_config('t.r1', public.admin_reset_account(current_setting('t.owner')::uuid, current_setting('t.inv')::uuid, null, ' Investor@Example.com ')::text, false);
select pg_temp.check((current_setting('t.r1')::jsonb -> 'user_ids') ? '00000000-0000-0000-0000-0000000000a4', 'reset: the login is handed over for deletion');
select pg_temp.check(not exists (select 1 from staff where user_id = '00000000-0000-0000-0000-0000000000a4' or lower(email) = 'investor@example.com'), 'reset: the person is gone from the business');
select pg_temp.check(not exists (select 1 from platform_admins where user_id = '00000000-0000-0000-0000-0000000000a4'), 'reset: no licensing portal left');
select pg_temp.check((public.self_signup_trial('investor@example.com', 'Investor Shop', 'ipI') ->> 'status') = 'new', 'reset: the same email can sign up from scratch');
select pg_temp.check((public.admin_reset_preview(current_setting('t.owner')::uuid, null, 'investor@example.com') ->> 'scope') = 'login', 'reset: an unfinished sign-up can be reset too');
select public.admin_reset_account(current_setting('t.owner')::uuid, null, 'investor@example.com', 'investor@example.com');
select pg_temp.check(not exists (select 1 from licences where owner_email = 'investor@example.com'), 'reset: the unfinished sign-up is gone');

select pg_temp.check((public.admin_reset_preview(current_setting('t.owner')::uuid, null, 'trial@example.com') ->> 'scope') = 'business', 'reset: a trial business login wipes that test business');
select pg_temp.check((public.admin_reset_preview(current_setting('t.owner')::uuid, null, 'owner@example.com') ->> 'error') like '%main admin%', 'reset: the main admin is refused by email too');
select pg_temp.check((public.admin_reset_preview(current_setting('t.owner')::uuid, null, 'second@example.com') ->> 'error') like '%Only trial%', 'reset: a paying or licensed client can never be wiped');
select set_config('t.r2', public.admin_reset_account(current_setting('t.owner')::uuid, null, 'trial@example.com', 'TRIAL@example.com')::text, false);
reset role;
select pg_temp.check((current_setting('t.r2')::jsonb -> 'user_ids') ? '00000000-0000-0000-0000-0000000000a5', 'reset: every login of the test business is handed over');
select pg_temp.check(not exists (select 1 from organisations where id = current_setting('t.torg')::uuid)
   and not exists (select 1 from licences where owner_email = 'trial@example.com')
   and not exists (select 1 from stock_moves where organisation_id = current_setting('t.torg')::uuid)
   and not exists (select 1 from audit_log where organisation_id = current_setting('t.torg')::uuid)
   and not exists (select 1 from products where organisation_id = current_setting('t.torg')::uuid), 'reset: the test business is wiped completely');
select pg_temp.check(pg_temp.fails_with('delete from audit_log', '%cannot be changed%') and pg_temp.fails_with('delete from stock_moves', '%cannot be changed%'), 'reset: append-only guards are back after the wipe');
select pg_temp.check(pg_temp.fails_with('delete from sales', '%cannot be deleted%'), 'reset: sales stay undeletable');
set role service_role;
select pg_temp.check((public.self_signup_trial('trial@example.com', 'Trial Shop', 'ipT2') ->> 'status') = 'new', 'reset: the test owner can sign up again');
select pg_temp.check((public.admin_reset_preview(current_setting('t.owner')::uuid, null, 'nobody@example.com') ->> 'error') like '%can sign up already%', 'reset: unknown email explained');
reset role;
select pg_temp.check((select count(*) from audit_log where action in ('ACCOUNT_RESET', 'TEST_BUSINESS_WIPED')) >= 3, 'reset: every reset is logged');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select public.set_mfa_required(true);
reset role;
select pg_temp.check(not exists (select 1 from organisations where not mfa_required), 'testmode: switching it off again covers every business');

-- ───────────── Retention ─────────────
update members set last_visit_at = now() - interval '25 months', status_changed_at = now() - interval '26 months' where id = current_setting('t.m1')::uuid;
select pg_temp.check((private.run_member_retention() ->> 'archived')::int = 1, 'inactive members archived after 24 months');
update members set status_changed_at = now() - interval '6 years' where id = current_setting('t.m1')::uuid;
select pg_temp.check((private.run_member_retention() ->> 'files_queued')::int >= 3, 'ID files queued for deletion after 5 years');

-- ───────────── Phase 3 reports ─────────────
reset role;
select pg_temp.check((select count(*) from staff_shifts) >= 1, 'signin: heartbeat starts a shift in the log');
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((select count(*) from public.signin_report(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day')) >= 1, 'signin: owner sees the sign-in report');
select pg_temp.check((public.sales_report_insights(current_setting('t.shop')::uuid, now() - interval '1 day', now() + interval '1 day') -> 'staff_payments') is not null, 'report: payments per budtender are included');
reset role;

-- ───────────── Bug list 2 ─────────────
-- A2: an owner who already works inside a business counts as set up; an unknown email still waits for set-up.
reset role;
insert into licences (owner_email, business_name, package, shops_allowed) values ('owner@example.com', 'Spare licence', 'lifetime', 1), ('nobody@example.com', 'Nobody', 'lifetime', 1);
select pg_temp.check((select private.licence_state(l) from licences l where business_name = 'Spare licence') = 'active', 'licence: an owner already inside a business is not "waiting for set-up"');
select pg_temp.check((select private.licence_state(l) from licences l where business_name = 'Nobody') = 'invited', 'licence: an unknown email still waits for set-up');
update licences set suspended_at = now(), suspended_reason = 'Unpaid' where business_name = 'Nobody';
select pg_temp.check((select private.licence_state(l) from licences l where business_name = 'Nobody') = 'suspended', 'licence: a suspension with a reason still shows');

-- B: a new market-style product (not on sale yet) is visible in Inventory, and needs its selling price when received.
insert into products (organisation_id, category_id, name, sell_by, price_cents, counts_to_limit, active)
  select organisation_id, category_id, 'Gorilla Glue', sell_by, 0, counts_to_limit, false from products where id = current_setting('t.p1')::uuid;
select set_config('t.gg', (select id::text from products where name = 'Gorilla Glue'), false);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((select count(*) from public.inventory_products(current_setting('t.shop')::uuid, 'gorilla', null)) = 1, 'receive: a product that is not on sale yet shows in Inventory');
select pg_temp.check((select count(*) from public.find_products(current_setting('t.shop')::uuid, 'gorilla', null)) = 0, 'receive: ...but not at the till');
select pg_temp.check(pg_temp.fails_with(format($$select public.receive_delivery(%L, null, %L, null, jsonb_build_array(jsonb_build_object('product_id', %L, 'batch_code', 'GG-1', 'qty', 200, 'cost_cents', 3000)))$$,
  current_setting('t.shop'), current_setting('t.sup'), current_setting('t.gg')), '%selling price%'), 'receive: a new product needs its selling price');
select pg_temp.check((public.receive_delivery(current_setting('t.shop')::uuid, null, current_setting('t.sup')::uuid, null,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.gg'), 'batch_code', 'GG-1', 'qty', 200, 'cost_cents', 3000, 'sell_cents', 6500),
                    jsonb_build_object('product_id', current_setting('t.p2'), 'batch_code', 'MX-1', 'qty', 4, 'cost_cents', 500)), 'Invoice 77') ->> 'lines')::int = 2, 'receive: several lines in one delivery');
select pg_temp.check((select price_cents = 6500 and active from products where id = current_setting('t.gg')::uuid), 'receive: the typed selling price switches the product on');
select pg_temp.check((select on_hand from public.find_products(current_setting('t.shop')::uuid, 'gorilla', null)) = 200, 'receive: stock is in and it sells at the till');
select pg_temp.check((select count(*) from stock_batches where receipt_id is not null) = 2 and (select count(*) from stock_receipts) = 1, 'receive: both lines belong to one delivery');
select pg_temp.check((public.receive_delivery(current_setting('t.shop')::uuid, null, null, 'Mate at the market',
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'batch_code', 'OT-1', 'qty', 3, 'cost_cents', 500))) ->> 'lines')::int = 1, 'receive: "Other" with free text');
select pg_temp.check((select count(*) from suppliers where name = 'Other (no supplier)') = 1 and (select other_text from stock_receipts where source = 'other') = 'Mate at the market', 'receive: Other keeps what was typed');
select pg_temp.check(pg_temp.fails_with(format($$select public.receive_delivery(%L, null, null, null, jsonb_build_array(jsonb_build_object('product_id', %L, 'batch_code', 'X', 'qty', 1, 'cost_cents', 1)))$$, current_setting('t.shop'), current_setting('t.p2')), '%where this delivery came from%'), 'receive: a source is required');
-- an order delivered short: close it, or keep it open with a reason
select set_config('t.po3', (public.save_po(null, current_setting('t.shop')::uuid, current_setting('t.sup')::uuid, null, null,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p1'), 'qty', 10, 'cost_cents', 4500), jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 6, 'cost_cents', 800)))).id::text, false);
select public.set_po_status(current_setting('t.po3')::uuid, 'send');
select set_config('t.pl1', (select id::text from purchase_order_lines where po_id = current_setting('t.po3')::uuid and product_id = current_setting('t.p1')::uuid), false);
select set_config('t.pl2', (select id::text from purchase_order_lines where po_id = current_setting('t.po3')::uuid and product_id = current_setting('t.p2')::uuid), false);
select pg_temp.check(pg_temp.fails_with(format($$select public.receive_delivery(%L, %L, null, null, jsonb_build_array(jsonb_build_object('po_line_id', %L, 'batch_code', 'PO3-A', 'qty', 4, 'cost_cents', 4500)), 'Driver left', false, null)$$,
  current_setting('t.shop'), current_setting('t.po3'), current_setting('t.pl1')), '%still outstanding%'), 'order: a short delivery needs a reason to stay open (or be closed)');
select pg_temp.check((public.receive_delivery(current_setting('t.shop')::uuid, current_setting('t.po3')::uuid, null, null,
  jsonb_build_array(jsonb_build_object('po_line_id', current_setting('t.pl1'), 'batch_code', 'PO3-A', 'qty', 4, 'cost_cents', 4500)), 'Driver left', false, 'Rest comes Friday') ->> 'po_status') = 'part_received', 'order: kept open with a reason');
select pg_temp.check((select status from purchase_orders where id = current_setting('t.po3')::uuid) = 'part_received', 'order: part received');
select pg_temp.check((public.po_history(current_setting('t.po3')::uuid) -> 'receipts' -> 0 ->> 'reason') = 'Rest comes Friday'
  and (public.po_history(current_setting('t.po3')::uuid) -> 'receipts' -> 0 ->> 'received_by') is not null
  and (public.po_history(current_setting('t.po3')::uuid) -> 'receipts' -> 0 ->> 'delivery_note') = 'Driver left', 'order: history shows who, when, note and why it stayed open');
select pg_temp.check((public.receive_delivery(current_setting('t.shop')::uuid, current_setting('t.po3')::uuid, null, null,
  jsonb_build_array(jsonb_build_object('po_line_id', current_setting('t.pl1'), 'batch_code', 'PO3-B', 'qty', 6, 'cost_cents', 4500), jsonb_build_object('po_line_id', current_setting('t.pl2'), 'batch_code', 'PO3-C', 'qty', 2, 'cost_cents', 800)),
  null, true, null) ->> 'closed')::boolean, 'order: closed short');
select pg_temp.check((select closed_at is not null from purchase_orders where id = current_setting('t.po3')::uuid) and (select count(*) from po_outcomes where po_id = current_setting('t.po3')::uuid) = 2, 'order: outcomes are recorded');
select pg_temp.check(pg_temp.fails_with(format($$select public.receive_delivery(%L, %L, null, null, jsonb_build_array(jsonb_build_object('po_line_id', %L, 'batch_code', 'Z', 'qty', 1, 'cost_cents', 1)))$$, current_setting('t.shop'), current_setting('t.po3'), current_setting('t.pl1')), '%sent order%'), 'order: a closed order cannot be received again');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails(format($$select public.receive_delivery(%L, null, %L, null, jsonb_build_array(jsonb_build_object('product_id', %L, 'batch_code', 'B', 'qty', 1, 'cost_cents', 1)))$$, current_setting('t.shop'), current_setting('t.sup'), current_setting('t.p2'))), 'receive: a budtender cannot receive stock');
select pg_temp.check((select count(*) from stock_receipts) + (select count(*) from po_outcomes) = 0, 'receive: a budtender cannot read deliveries');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check((select count(*) from stock_receipts) = 0 and pg_temp.fails(format($$select public.po_history(%L)$$, current_setting('t.po3'))), 'receive: a stranger sees nothing');

-- Add product with its first stock, and no batch numbers (28 Dec).
reset role;
select set_config('t.cat', (select category_id::text from products where id = current_setting('t.p1')::uuid), false);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((public.receive_delivery(current_setting('t.shop')::uuid, null, current_setting('t.sup')::uuid, null,
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 2, 'cost_cents', 500)), 'No number') ->> 'lines')::int = 1, 'receive: works without a batch number');
select pg_temp.check((select batch_code like 'AUTO-%' from stock_batches where notes = 'No number'), 'receive: a hidden number is made up');
select set_config('t.np', public.add_product_with_stock('00000000-0000-0000-0000-00000000aa01', current_setting('t.shop')::uuid,
  jsonb_build_object('category_id', current_setting('t.cat'), 'name', 'Fresh Kush', 'sell_by', 'gram', 'price_cents', 9000), array['6009999000011'],
  jsonb_build_object('new_supplier', 'Fresh Farms', 'qty', 100.5, 'cost_cents', 4000, 'expiry', '2027-06-30', 'delivery_note', 'Inv 9'))::text, false);
select pg_temp.check((select on_hand from public.find_products(current_setting('t.shop')::uuid, 'fresh kush', null)) = 100.5, 'add product: its stock is in and it sells at the till');
select pg_temp.check((select b.cost_cents = 4000 and b.expiry_date = '2027-06-30' and b.notes = 'Inv 9' and s.name = 'Fresh Farms' and b.receipt_id is not null
  from stock_batches b join suppliers s on s.id = b.supplier_id where b.product_id = (current_setting('t.np')::jsonb ->> 'id')::uuid), 'add product: supplier, cost, expiry and note are kept');
select pg_temp.check(public.add_product_with_stock('00000000-0000-0000-0000-00000000aa01', current_setting('t.shop')::uuid, '{}', null, '{}') ->> 'id' = current_setting('t.np')::jsonb ->> 'id'
  and (select count(*) from products where name = 'Fresh Kush') = 1, 'add product: sent twice, saved once');
select pg_temp.check(pg_temp.fails_with(format($$select public.add_product_with_stock(gen_random_uuid(), %L, jsonb_build_object('category_id', %L, 'name', 'Half Saved', 'sell_by', 'unit', 'price_cents', 100, 'counts_to_limit', false), null, '{"new_supplier":"Half Farms","qty":1.5,"cost_cents":1}')$$,
  current_setting('t.shop'), current_setting('t.cat')), '%whole%')
  and (select count(*) from products where name = 'Half Saved') + (select count(*) from suppliers where name = 'Half Farms') = 0, 'add product: wrong stock saves nothing at all');
select set_config('t.np2', public.add_product_with_stock('00000000-0000-0000-0000-00000000aa02', current_setting('t.shop')::uuid,
  jsonb_build_object('category_id', current_setting('t.cat'), 'name', 'Later Haze', 'sell_by', 'gram', 'price_cents', 9000), null, null) ->> 'id', false);
select pg_temp.check((select count(*) from products where id = current_setting('t.np2')::uuid) = 1
  and (select count(*) from stock_batches where product_id = current_setting('t.np2')::uuid) = 0, 'add product: without stock only the product is saved');
select pg_temp.check(public.add_product_with_stock('00000000-0000-0000-0000-00000000aa02', current_setting('t.shop')::uuid, '{}', null, null) ->> 'id' = current_setting('t.np2')
  and (select count(*) from products where name = 'Later Haze') = 1, 'add product: without stock, sent twice, saved once');
select set_config('t.np3', public.add_product_with_stock('00000000-0000-0000-0000-00000000aa03', null,
  jsonb_build_object('category_id', current_setting('t.cat'), 'name', 'Shopless Haze', 'sell_by', 'gram', 'price_cents', 9000), null, null) ->> 'id', false);
select pg_temp.check(public.add_product_with_stock('00000000-0000-0000-0000-00000000aa03', null, '{}', null, null) ->> 'id' = current_setting('t.np3')
  and public.settle_once('00000000-0000-0000-0000-00000000aa03') -> 'result' ->> 'id' = current_setting('t.np3'), 'add product: without a shop, a retry gets the first answer');
select set_config('t.rc', public.receive_delivery(current_setting('t.shop')::uuid, null, null, repeat('x', 120),
  jsonb_build_array(jsonb_build_object('product_id', current_setting('t.np2'), 'qty', 1, 'cost_cents', 5)), repeat('n', 500)) ->> 'receipt_id', false);
select pg_temp.check((select length(delivery_note) from stock_receipts where id = current_setting('t.rc')::uuid) = 500
  and (select length(notes) from stock_batches where receipt_id = current_setting('t.rc')::uuid) = 500
  and (select length(m.note) from stock_moves m join stock_batches b on b.id = m.batch_id where b.receipt_id = current_setting('t.rc')::uuid) = 300, 'receive: a long note is kept on the receipt and does not stop the delivery');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check(pg_temp.fails(format($$select public.add_product_with_stock(gen_random_uuid(), %L, jsonb_build_object('category_id', %L, 'name', 'Sneaky', 'price_cents', 100), null, '{"other_text":"x1","qty":1,"cost_cents":1}')$$, current_setting('t.shop'), current_setting('t.cat'))), 'add product: a budtender cannot');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1', 'aal2');
select pg_temp.check(pg_temp.fails(format($$select public.add_product_with_stock(gen_random_uuid(), %L, jsonb_build_object('category_id', %L, 'name', 'Stranger', 'price_cents', 100), null, '{"other_text":"x1","qty":1,"cost_cents":1}')$$, current_setting('t.shop'), current_setting('t.cat'))), 'add product: another business cannot');
select pg_temp.check(pg_temp.fails($$select public.settle_once('00000000-0000-0000-0000-00000000aa03')$$), 'add product: another business cannot see the answer');

-- C1: card and on-account totals are counted too; a difference waits for a manager.
reset role;
select set_config('t.mgr_code', (select staff_code from staff where role = 'manager'), false);
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select set_config('t.cu', (public.cash_up_till(current_setting('t.till2')::uuid, 0,
  (s ->> 'cash_cents')::bigint - (s ->> 'cash_refunds_cents')::bigint, (s ->> 'card_cents')::bigint + 100, (s ->> 'account_cents')::bigint, 'Yoco batch was R1 over', (s ->> 'since')::timestamptz)).id::text,
  false) from (select public.till_summary(current_setting('t.till2')::uuid) as s) x;
select pg_temp.check((select (e ->> 'status') = 'pending' and (e ->> 'card_variance_cents')::bigint = 100 and (e ->> 'variance_cents')::bigint = 0
  from jsonb_array_elements(public.cash_up_list(current_setting('t.till2')::uuid)) e where e ->> 'id' = current_setting('t.cu')), 'cash-up: a card difference goes to pending approval');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_cash_up(%L)$$, current_setting('t.cu')), '%PIN is wrong%'), 'cash-up: a budtender cannot approve alone');
select pg_temp.check((public.approve_cash_up(current_setting('t.cu')::uuid, current_setting('t.mgr_code'), '000000') ->> 'ok') = 'false', 'cash-up: a wrong manager PIN is refused');
reset role;
select pg_temp.check(exists (select 1 from public.audit_log where action = 'APPROVER_PIN_FAILED'), 'cash-up: a wrong PIN attempt is kept in the audit log');
select pg_temp.check((select failed_attempts from public.staff_pins where staff_id = (select id from public.staff where staff_code = current_setting('t.mgr_code'))) = 1, 'cash-up: a wrong PIN attempt is counted toward the lock');
set role authenticated;
select pg_temp.check(pg_temp.fails(format($$select public.approve_cash_up(%L, %L, '123456')$$, current_setting('t.cu'), current_setting('t.bud_code'))), 'cash-up: a budtender cannot approve with their own PIN');
select pg_temp.check(pg_temp.fails('select public.cash_up_list(null, true)'), 'cash-up: a budtender cannot open the approvals list');
select pg_temp.check((public.approve_cash_up(current_setting('t.cu')::uuid, current_setting('t.mgr_code'), '654321') ->> 'approved_by') = 'Mia', 'cash-up: a manager approves on the spot with a PIN');
select pg_temp.check((select (e ->> 'status') = 'approved' and (e ->> 'approved_by_name') = 'Mia' and (e ->> 'approved_method') = 'pin'
  from jsonb_array_elements(public.cash_up_list(current_setting('t.till2')::uuid)) e where e ->> 'id' = current_setting('t.cu')), 'cash-up: the list shows who approved it');
select pg_temp.check(pg_temp.fails_with(format($$select public.approve_cash_up(%L, %L, '654321')$$, current_setting('t.cu'), current_setting('t.mgr_code')), '%does not need approval%'), 'cash-up: approved only once');
select public.cash_up_till(current_setting('t.till3')::uuid, 0, 0, null, null, null, (public.till_summary(current_setting('t.till3')::uuid) ->> 'since')::timestamptz);
select pg_temp.check((select (e ->> 'status') = 'balanced' from jsonb_array_elements(public.cash_up_list(current_setting('t.till3')::uuid)) e limit 1), 'cash-up: a balanced one needs no approval');
select set_config('t.cu2', (public.cash_up_till(current_setting('t.till3')::uuid, 0, 500, null, null, 'Found R5 extra', (public.till_summary(current_setting('t.till3')::uuid) ->> 'since')::timestamptz)).id::text, false);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((select count(*) from jsonb_array_elements(public.cash_up_list(null, true)) e) = 1, 'cash-up: the owner sees one cash-up waiting');
select pg_temp.check((public.approve_cash_up(current_setting('t.cu2')::uuid) ->> 'method') = 'signin', 'cash-up: a signed-in owner approves with one tap');
select pg_temp.check((select count(*) from jsonb_array_elements(public.cash_up_list(null, true)) e) = 0, 'cash-up: nothing waits any more');
select pg_temp.check((select count(*) from cash_up_approvals) = 2, 'cash-up: both approvals are kept');
reset role;
select pg_temp.check(pg_temp.fails('update cash_up_approvals set method = ''signin'''), 'cash-up: approvals cannot be edited');
select pg_temp.check(pg_temp.fails('delete from stock_receipts'), 'receive: deliveries cannot be deleted');

-- C2: On account shows the last purchase.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select pg_temp.check((public.member_account_state(current_setting('t.m1')::uuid) -> 'last_purchase' ->> 'on_account')::boolean
  and (public.member_account_state(current_setting('t.m1')::uuid) -> 'last_purchase' ->> 'item') is not null
  and (public.member_account_state(current_setting('t.m1')::uuid) -> 'last_purchase' ->> 'amount_cents')::bigint = 5000, 'account: the till can show the last purchase on account');
reset role;

-- ───────────── System check, batch B ─────────────
-- Only the session that claimed the latest PIN entry works.
create function pg_temp.pin(till text) returns uuid language sql as $$
  select entry from public.pin_login_check(current_setting('t.bud_code'), '123456', current_setting('t.' || till)::uuid, current_setting('t.' || replace(till, 'till', 'secret'))) $$;
create function pg_temp.as_session(s text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', false), set_config('request.jwt.claims', json_build_object('aal', 'aal1', 'session_id', s)::text, false), null::void $$;
grant execute on function pg_temp.as_session(text) to public;
-- b1 is the working session on Till 02. The PIN is entered again (entry A), and then once more (entry B).
select set_config('t.ea', pg_temp.pin('till2')::text, false);
set role authenticated;
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b1');
select pg_temp.check(not public.session_ok(), 'sign-in: a new PIN entry ends the older session at once');
select pg_temp.check((select count(*) from sales) = 0, 'sign-in: an older session sees no sales');
reset role;
select set_config('t.eb', pg_temp.pin('till2')::text, false);
insert into auth.sessions (id, user_id) values ('00000000-0000-0000-0000-0000000000b8', '00000000-0000-0000-0000-0000000000b1'), ('00000000-0000-0000-0000-0000000000b9', '00000000-0000-0000-0000-0000000000b1');
set role authenticated;
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b7');
select pg_temp.check(not public.claim_pin_session(current_setting('t.eb')::uuid), 'sign-in: a session that is already signed out cannot claim');
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b9');
select pg_temp.check(not public.session_ok(), 'sign-in: a session that claimed nothing is refused');
select pg_temp.check(public.claim_pin_session(current_setting('t.eb')::uuid), 'sign-in: the latest PIN entry can be claimed');
select pg_temp.check(public.session_ok(), 'sign-in: the session of the latest PIN entry works');
select pg_temp.check(public.claim_pin_session(current_setting('t.eb')::uuid), 'sign-in: claiming again after a dropped answer is fine');
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b8');
select pg_temp.check(not public.claim_pin_session(current_setting('t.ea')::uuid) and not public.session_ok(), 'sign-in: a slow sign-in from an earlier PIN entry is refused');
select pg_temp.check(not public.claim_pin_session(current_setting('t.eb')::uuid) and not public.session_ok(), 'sign-in: a PIN entry can be claimed by one session only');
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b9');
select pg_temp.check(public.session_ok(), 'sign-in: the slow sign-in did not disturb the working one');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(not public.claim_pin_session(current_setting('t.eb')::uuid), 'sign-in: someone else cannot claim a PIN entry');
reset role;
delete from auth.sessions where id = '00000000-0000-0000-0000-0000000000b9';
set role authenticated;
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b9');
select pg_temp.check(not public.session_ok(), 'sign-in: a signed-out session is refused');
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b8');
select pg_temp.check(not public.session_ok(), 'sign-in: an older session does not come back when the newer one signs out');
select set_config('request.jwt.claims', '{"aal":"aal1"}', false);
select pg_temp.check(not public.session_ok() and not public.claim_pin_session(current_setting('t.eb')::uuid), 'sign-in: a budtender token without a session is refused');
select pg_temp.check(pg_temp.fails($$select public.pin_login_check('X', '123456', gen_random_uuid(), 'x')$$), 'sign-in: the PIN check is not open to signed-in users');
set role anon;
select pg_temp.check(pg_temp.fails($$select public.claim_pin_session(gen_random_uuid())$$) and pg_temp.fails($$select public.pin_login_check('X', '123456', gen_random_uuid(), 'x')$$), 'sign-in: neither is open to visitors');
reset role;
delete from auth.sessions where id = '00000000-0000-0000-0000-0000000000b8';
select set_config('t.eb', pg_temp.pin('till2')::text, false);
set role authenticated;
select pg_temp.as_session('00000000-0000-0000-0000-0000000000b1');
select pg_temp.check(public.claim_pin_session(current_setting('t.eb')::uuid), 'sign-in: back to normal');
reset role;

-- Refunds go back the way the member paid; only a manager or owner can choose otherwise.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1', 'aal1');
select set_config('t.bs1', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'offline_at', now(),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 2, 'unit_price_cents', 2500)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 5000))))).id::text, false);
select set_config('t.bl1', (select id::text from sale_lines where sale_id = current_setting('t.bs1')::uuid limit 1), false);
select pg_temp.check(pg_temp.fails_with(format($$select public.refund_sale(%L, %L, jsonb_build_array(jsonb_build_object('sale_line_id', %L, 'qty', 1)), 'cash', 'changed mind')$$, current_setting('t.bs1'), current_setting('t.till2'), current_setting('t.bl1')), '%way it was paid%'), 'refund: a budtender cannot turn a card sale into cash');
select pg_temp.check((public.refund_sale(current_setting('t.bs1')::uuid, current_setting('t.till2')::uuid, jsonb_build_array(jsonb_build_object('sale_line_id', current_setting('t.bl1'), 'qty', 1)), 'card', 'changed mind')).amount_cents = 2500, 'refund: a budtender refunds a card sale to card');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check((public.refund_sale(current_setting('t.bs1')::uuid, current_setting('t.till2')::uuid, jsonb_build_array(jsonb_build_object('sale_line_id', current_setting('t.bl1'), 'qty', 1)), 'cash', 'card machine down')).method = 'cash', 'refund: the owner can choose cash');

-- Cash-up: figures from before someone else's cash-up are refused, and a late offline sale is flagged.
select set_config('t.since', public.till_summary(current_setting('t.till2')::uuid) ->> 'since', false);
select set_config('t.sum', public.till_summary(current_setting('t.till2')::uuid)::text, false);
select public.cash_up_till(current_setting('t.till2')::uuid, 0, 0, (current_setting('t.sum')::jsonb ->> 'card_cents')::bigint, (current_setting('t.sum')::jsonb ->> 'account_cents')::bigint, 'count', current_setting('t.since')::timestamptz);
select pg_temp.check(pg_temp.fails_with(format($$select public.cash_up_till(%L, 0, 0, 0, 0, 'again', %L::timestamptz)$$, current_setting('t.till2'), current_setting('t.since')), '%while you were counting%'), 'cash-up: a stale form is refused');
select pg_temp.check(pg_temp.fails_with(format($$select public.cash_up_till(%L, 0, 0, 0, 0, 'no start', null::timestamptz)$$, current_setting('t.till2')), '%out of date%')
  and pg_temp.fails_with(format($$select public.cash_up_till(%L, 0, 0, 0, 0, 'old page')$$, current_setting('t.till2')), '%out of date%')
  and pg_temp.fails_with(format($$select public.cash_up_till(%L, 0, 0, 'older page')$$, current_setting('t.till2')), '%out of date%'), 'cash-up: a page that does not say what it counted is asked to reload');
select set_config('t.late', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'offline_at', now() - interval '1 hour',
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 1, 'unit_price_cents', 2500)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount_cents', 2500))))).id::text, false);
select pg_temp.check((select 'after_cash_up' = any(offline_flags) from sales where id = current_setting('t.late')::uuid), 'cash-up: an offline sale from before the last count is flagged');
select pg_temp.check((public.till_summary(current_setting('t.till2')::uuid) ->> 'late_cash_cents')::bigint = 2500, 'cash-up: the next count shows that cash separately');
reset role;

-- Imported members: the age rule also counts when their ID is checked.
select set_config('t.kid', (select id::text from members where id = current_setting('t.m1')::uuid), false);
begin;
set local session_replication_role = replica;
update members set id_check_due = true, date_of_birth = (current_date - interval '17 years')::date where id = current_setting('t.kid')::uuid;
delete from member_identity where member_id = current_setting('t.kid')::uuid;
set local session_replication_role = origin;
set local role authenticated;
select pg_temp.check(pg_temp.fails_with(format($$select public.confirm_member_id(%L, 'passport', 'AB1234567', 'ZW', 'v1', false)$$, current_setting('t.kid')), '%or older%'), 'ID check: someone under the minimum age is refused');
rollback;

-- A member who was brought back isn't archived again the same night.
begin;
set local session_replication_role = replica;
update members set status = 'archived', archived_at = now(), status_changed_at = now() - interval '1 year', last_visit_at = now() - interval '5 years', approved_at = now() - interval '6 years' where id = current_setting('t.m1')::uuid;
set local session_replication_role = origin;
set local role authenticated;
select public.set_member_status(current_setting('t.m1')::uuid, 'active', 'came back');
reset role;
select private.run_member_retention();
select pg_temp.check((select status = 'active' from members where id = current_setting('t.m1')::uuid), 'retention: a reactivated member stays active');
rollback;

-- A till can't come back in a closed shop.
begin;
update tills set revoked_at = now() where id = current_setting('t.till3')::uuid;
update shops set archived_at = now() where id = (select shop_id from tills where id = current_setting('t.till3')::uuid);
set local role authenticated;
select pg_temp.check(pg_temp.fails_with(format($$select public.restore_till(%L)$$, current_setting('t.till3')), '%shop is closed%'), 'tills: no restore into a closed shop');
rollback;

-- ───────────── System check, batch C ─────────────
begin;
set local session_replication_role = replica;
insert into staff (organisation_id, shop_id, staff_code, full_name, role, active)
  select organisation_id, null, 'ZZ' || lpad(n::text, 2, '0'), 'Filler', 'owner', false from staff, generate_series(1, 99) n where id = current_setting('t.owner')::uuid;
set local session_replication_role = origin;
select pg_temp.check(private.next_staff_code('ZZ') = 'ZZ100', 'staff IDs: number 100 follows 99');
rollback;

begin;
insert into staff (organisation_id, shop_id, full_name, role, active) select organisation_id, shop_id, 'Old ' || n, 'budtender', false from staff, generate_series(1, 25) n where id = current_setting('t.bud')::uuid;
select pg_temp.check((select count(*) from staff where full_name like 'Old %') = 25, 'staff limit: people who are switched off do not count');
update staff set active = true where id in (select id from staff where full_name like 'Old %' limit (20 - (select count(*) from staff x where x.active and x.shop_id = (select shop_id from staff where id = current_setting('t.bud')::uuid))));
select pg_temp.check(pg_temp.fails_with($$update staff set active = true where id = (select id from staff where full_name like 'Old %' and not active limit 1)$$, '%20 active staff%'), 'staff limit: switching on number 21 is refused');
rollback;

set role service_role;
select public.admin_update_staff((select id from staff where staff_code = current_setting('t.mgr_code')), (select id from staff where staff_code = current_setting('t.mgr_code')), null, '654321');
select pg_temp.check(pg_temp.fails($$select public.admin_update_staff((select id from staff where staff_code = current_setting('t.mgr_code')), current_setting('t.owner')::uuid, null, '111111')$$), 'own PIN: a manager cannot set the owner''s PIN');
select pg_temp.check(pg_temp.fails($$select public.admin_update_staff((select id from staff where staff_code = current_setting('t.mgr_code')), (select id from staff where staff_code = current_setting('t.mgr_code')), false, null)$$), 'own PIN: a manager cannot switch themselves off');
reset role;

-- The same refund sent twice (lost answer, pressed again) happens once.
set role authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select set_config('t.cs1', (public.create_sale(jsonb_build_object('till_id', current_setting('t.till2'), 'client_ref', gen_random_uuid(), 'offline_at', now(),
  'lines', jsonb_build_array(jsonb_build_object('product_id', current_setting('t.p2'), 'qty', 3, 'unit_price_cents', 2500)),
  'payments', jsonb_build_array(jsonb_build_object('method', 'card', 'amount_cents', 7500))))).id::text, false);
select set_config('t.cl1', (select id::text from sale_lines where sale_id = current_setting('t.cs1')::uuid limit 1), false);
select set_config('t.cref', gen_random_uuid()::text, false);
select set_config('t.cr1', (public.refund_sale(current_setting('t.cref')::uuid, current_setting('t.cs1')::uuid, current_setting('t.till2')::uuid, jsonb_build_array(jsonb_build_object('sale_line_id', current_setting('t.cl1'), 'qty', 1)), 'card', 'changed mind')).id::text, false);
select pg_temp.check((public.refund_sale(current_setting('t.cref')::uuid, current_setting('t.cs1')::uuid, current_setting('t.till2')::uuid, jsonb_build_array(jsonb_build_object('sale_line_id', current_setting('t.cl1'), 'qty', 1)), 'card', 'changed mind')).id::text = current_setting('t.cr1'), 'send once: the second press returns the first refund');
select pg_temp.check((select count(*) from refunds where sale_id = current_setting('t.cs1')::uuid) = 1, 'send once: only one refund is recorded');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select pg_temp.check(pg_temp.fails_with(format($$select public.refund_sale(%L::uuid, %L::uuid, %L::uuid, '[]'::jsonb, 'card', 'x')$$, current_setting('t.cref'), current_setting('t.cs1'), current_setting('t.till2')), '%already sent%'), 'send once: someone else cannot reuse a reference');
select pg_temp.check((public.settle_once(current_setting('t.cref')::uuid) -> 'result' ->> 'id') = current_setting('t.cr1'), 'send once: a colleague can ask whether it went through');
-- Someone who may not see that shop hears that it went through, but not what it was. Same for the sender after a move.
reset role;
update private.sent_once set shop_id = gen_random_uuid() where ref = current_setting('t.cref')::uuid;
set role authenticated;
select pg_temp.check(public.settle_once(current_setting('t.cref')::uuid) = '{"done": true, "hidden": true}'::jsonb, 'send once: a saved answer from another shop stays hidden from a colleague');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1', 'aal2');
select pg_temp.check(public.settle_once(current_setting('t.cref')::uuid) = '{"done": true, "hidden": true}'::jsonb, 'send once: and from the sender without access to that shop');
select pg_temp.check(pg_temp.fails_with(format($$select public.refund_sale(%L::uuid, %L::uuid, %L::uuid, '[]'::jsonb, 'card', 'x')$$, current_setting('t.cref'), current_setting('t.cs1'), current_setting('t.till2')), '%already sent%'), 'send once: a retry does not show it either');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1', 'aal2');
select set_config('t.cref2', gen_random_uuid()::text, false);
select pg_temp.check(not (public.settle_once(current_setting('t.cref2')::uuid) ->> 'done')::boolean, 'send once: one that never arrived is not done');
select pg_temp.check(pg_temp.fails_with(format($$select public.refund_sale(%L::uuid, %L::uuid, %L::uuid, '[]'::jsonb, 'card', 'x')$$, current_setting('t.cref2'), current_setting('t.cs1'), current_setting('t.till2')), '%already sent%'), 'send once: after that answer it cannot turn up late');
select pg_temp.check(not (public.settle_once(current_setting('t.cref2')::uuid) ->> 'done')::boolean, 'send once: asking again gives the same answer');
select pg_temp.check(not has_function_privilege('anon', 'public.settle_once(uuid)', 'execute'), 'send once: not for people who are not signed in');
select pg_temp.check(pg_temp.fails('select * from private.sent_once'), 'send once: the list is not readable');
select pg_temp.check(not has_table_privilege('authenticated', 'public.audit_log', 'truncate'), 'nobody can empty the audit log');
reset role;

select 'ALL SECURITY TESTS PASSED' as result;

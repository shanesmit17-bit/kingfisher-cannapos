-- Testing mode for the whole platform + "Reset account" (Shane, 12 Dec).
-- 1) Testing mode (authenticator off) was per business, so a brand-new sign-up still landed on the authenticator page.
--    Now the main admin's switch covers EVERY business, and a new business starts with whatever the switch is.
-- 2) Reset account (main admin only): wipes a login so the same email can sign up again from scratch.
--    * Someone in the main admin's own business: their login goes; their staff record is deleted, or (if it already has
--      history such as sales or audit entries) kept as "Removed account" with no login, email or rights.
--    * A login that belongs to a TRIAL (test) business: the whole test business is wiped (shops, stock, members, sales,
--      logs, licence), with all of its logins. Paying or lifetime clients can never be wiped from here.
--    The append-only guards (audit log, sales, payments, points, stock ledger) step aside ONLY inside this wipe:
--    private.wiping() reads a transaction-local setting that only these database functions set.

-- ───────────── 1. Testing mode covers every business ─────────────
create or replace function private.platform_mfa_required() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select o.mfa_required from public.staff s join public.organisations o on o.id = s.organisation_id
                    where s.is_main_admin limit 1), true)
$$;
revoke all on function private.platform_mfa_required() from public, anon, authenticated;

create or replace function private.org_testing_mode() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.mfa_required := private.platform_mfa_required();
  return new;
end $$;
create trigger organisations_testing_mode before insert on public.organisations
  for each row execute function private.org_testing_mode();

update public.organisations set mfa_required = private.platform_mfa_required()
 where mfa_required is distinct from private.platform_mfa_required();

create or replace function public.set_mfa_required(p_on boolean)
returns void language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not v_me.is_main_admin or not public.session_ok() then raise exception 'Only the main admin can change testing mode'; end if;
  update public.organisations set mfa_required = coalesce(p_on, true) where mfa_required is distinct from coalesce(p_on, true);
  insert into public.audit_log (organisation_id, actor_staff_id, action, record_id)
  values (v_me.organisation_id, v_me.id, case when p_on then 'MFA_REQUIRED_ON' else 'MFA_REQUIRED_OFF' end, 'all businesses');
end $$;

-- ───────────── 2. Append-only guards step aside only during a wipe ─────────────
create or replace function private.wiping() returns boolean
language sql stable set search_path = '' as $$
  select coalesce(current_setting('kingfisher.wipe', true), '') = 'on'
$$;
revoke all on function private.wiping() from public, anon, authenticated;

create or replace function public.audit_log_is_append_only()
 returns trigger language plpgsql set search_path = public
as $$
begin
  if tg_op = 'DELETE' and private.wiping() then return old; end if;
  raise exception 'The audit log cannot be changed or deleted';
end $$;

create or replace function private.append_only()
 returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and private.wiping() then return old; end if;
  raise exception 'Payments cannot be changed or deleted';
end $$;

create or replace function private.points_locked()
 returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' and private.wiping() then return old; end if;
  raise exception 'Points history cannot be changed or deleted';
end $$;

create or replace function public.block_sale_change()
 returns trigger language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if private.wiping() then return old; end if;
    raise exception 'Sales records cannot be deleted';
  end if;
  -- create_sale fills in the totals in the same transaction that inserted the row (created_at = now()); after that they are fixed.
  if tg_table_name = 'sales' and old.created_at <> now()
     and (to_jsonb(new) - array['status','voided_at','voided_by','void_reason']) <> (to_jsonb(old) - array['status','voided_at','voided_by','void_reason']) then
    raise exception 'Sales cannot be changed; void or refund instead';
  end if;
  return new;
end $$;

-- A wiped test business leaves no audit rows behind (they would point at a business that no longer exists).
create or replace function public.audit_row()
 returns trigger language plpgsql security definer set search_path = public
as $$
declare
  v_actor_staff uuid := nullif(current_setting('app.actor_staff_id', true), '')::uuid;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'id_number_enc' - 'id_number_hash' - 'qr_token' end;
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'id_number_enc' - 'id_number_hash' - 'qr_token' end;
  v_row jsonb := coalesce(v_new, v_old);
  v_org uuid;
  v_shop uuid;
begin
  if tg_op = 'DELETE' and private.wiping() then return old; end if;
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

-- ───────────── 3. Find what a reset would touch ─────────────
-- Returns: scope person | business | login | none, the confirm text, names and counts. Never the main admin.
create or replace function private.reset_target(p_actor public.staff, p_staff_id uuid, p_email text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  t public.staff; v_user uuid; v_org public.organisations; l public.licences; v_paid boolean;
begin
  if p_staff_id is not null then
    select * into t from public.staff where id = p_staff_id;
    if t.id is null or t.organisation_id <> p_actor.organisation_id then return jsonb_build_object('error', 'Account not found'); end if;
  elsif v_email <> '' then
    select id into v_user from auth.users where lower(email) = v_email;
    select * into t from public.staff s
     where (v_user is not null and s.user_id = v_user) or lower(s.email) = v_email
     order by (s.user_id = v_user) desc nulls last, s.active desc limit 1;
  else
    return jsonb_build_object('error', 'Choose an account or type an email');
  end if;

  if t.id is not null then
    if t.is_main_admin then return jsonb_build_object('error', 'The main admin can''t be reset'); end if;
    v_user := coalesce(t.user_id, v_user);
    if v_email = '' then v_email := lower(coalesce((select email from auth.users where id = t.user_id), t.email, '')); end if;
    if t.organisation_id = p_actor.organisation_id then
      return jsonb_build_object('scope', 'person', 'staff_id', t.id, 'name', t.full_name, 'email', nullif(v_email, ''),
        'confirm', coalesce(nullif(v_email, ''), t.staff_code), 'business', (select name from public.organisations where id = t.organisation_id));
    end if;
    select * into v_org from public.organisations where id = t.organisation_id;
    select * into l from public.licences where organisation_id = v_org.id;
    v_paid := exists (select 1 from public.billing_invoices i where i.licence_id = l.id and i.status = 'paid');
    if l.id is null or l.package <> 'trial' or v_paid then
      return jsonb_build_object('error', format('%s belongs to %s, a %s client. Only trial (test) businesses can be wiped.',
        coalesce(nullif(v_email, ''), t.full_name), v_org.name, case when v_paid then 'paying' else coalesce(l.package::text || ' licence', 'unlicensed') end));
    end if;
    return jsonb_build_object('scope', 'business', 'organisation_id', v_org.id, 'business', v_org.name, 'name', t.full_name,
      'email', nullif(v_email, ''), 'confirm', coalesce(nullif(v_email, ''), t.staff_code),
      'counts', jsonb_build_object(
        'logins', (select count(*) from public.staff where organisation_id = v_org.id and user_id is not null),
        'shops', (select count(*) from public.shops where organisation_id = v_org.id),
        'products', (select count(*) from public.products where organisation_id = v_org.id),
        'members', (select count(*) from public.members where organisation_id = v_org.id),
        'sales', (select count(*) from public.sales where organisation_id = v_org.id)));
  end if;

  if exists (select 1 from public.market_supplier_users u where u.user_id = v_user) then
    return jsonb_build_object('error', 'That email is a KingFisher Market supplier login. Supplier logins can''t be reset here.');
  end if;
  if v_user is not null or exists (select 1 from public.licences where lower(owner_email) = v_email and organisation_id is null) then
    return jsonb_build_object('scope', 'login', 'email', v_email, 'confirm', v_email, 'name', v_email);
  end if;
  return jsonb_build_object('error', 'No account uses that email. It can sign up already.');
end $$;
revoke all on function private.reset_target(public.staff, uuid, text) from public, anon, authenticated;

create or replace function public.admin_reset_preview(p_actor_staff_id uuid, p_staff_id uuid, p_email text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare a public.staff;
begin
  select * into a from public.staff where id = p_actor_staff_id and active and is_main_admin;
  if a.id is null then raise exception 'Only the main admin can reset accounts'; end if;
  return private.reset_target(a, p_staff_id, p_email);
end $$;
revoke all on function public.admin_reset_preview(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.admin_reset_preview(uuid, uuid, text) to service_role;

-- ───────────── 4. The wipe of a whole test business ─────────────
-- Deletes in passes until nothing is left; any row it can't place fails the whole reset (nothing half-done).
create or replace function private.wipe_business(p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  steps text[] := array[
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
    'delete from public.cash_ups where organisation_id = $1',
    'delete from public.stock_take_lines where take_id in (select id from public.stock_takes where organisation_id = $1)',
    'delete from public.stock_takes where organisation_id = $1',
    'delete from public.stock_moves where organisation_id = $1',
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
    'delete from public.members where organisation_id = $1',
    'delete from public.imports where organisation_id = $1',
    'delete from public.staff_presence where organisation_id = $1',
    'delete from public.staff_pins where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.staff_rights where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.staff_till_binding where staff_id in (select id from public.staff where organisation_id = $1)',
    'delete from public.till_secrets where till_id in (select t.id from public.tills t join public.shops s on s.id = t.shop_id where s.organisation_id = $1)',
    'delete from public.tills where shop_id in (select id from public.shops where organisation_id = $1)',
    'delete from public.platform_admins where user_id in (select user_id from public.staff where organisation_id = $1 and user_id is not null)',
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
end $$;
revoke all on function private.wipe_business(uuid) from public, anon, authenticated;

-- ───────────── 5. Reset ─────────────
-- Returns the auth users the staff-admin function must delete, and the business id (for its files).
create or replace function public.admin_reset_account(p_actor_staff_id uuid, p_staff_id uuid, p_email text, p_confirm text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  a public.staff; tgt jsonb; v_scope text; t public.staff; v_users uuid[] := '{}'; v_emails text[] := '{}';
  v_org uuid; v_kept boolean := false;
begin
  select * into a from public.staff where id = p_actor_staff_id and active and is_main_admin;
  if a.id is null then raise exception 'Only the main admin can reset accounts'; end if;
  tgt := private.reset_target(a, p_staff_id, p_email);
  if tgt ? 'error' then raise exception '%', tgt ->> 'error'; end if;
  if lower(trim(coalesce(p_confirm, ''))) <> lower(tgt ->> 'confirm') then
    raise exception 'Type % exactly to confirm', tgt ->> 'confirm';
  end if;
  v_scope := tgt ->> 'scope';

  if v_scope = 'person' then
    select * into t from public.staff where id = (tgt ->> 'staff_id')::uuid for update;
    if t.user_id is not null then
      v_users := array[t.user_id];
      v_emails := array[(select lower(email) from auth.users where id = t.user_id)];
    end if;
    v_emails := v_emails || lower(t.email);
    delete from public.platform_admins where user_id = t.user_id;
    delete from public.staff_pins where staff_id = t.id;
    delete from public.staff_till_binding where staff_id = t.id;
    delete from public.staff_presence where staff_id = t.id;
    begin
      delete from public.staff_rights where staff_id = t.id;
      delete from public.staff where id = t.id;
    exception when foreign_key_violation then
      -- They already left a trail (sales, stock counts, audit entries...): keep the record, remove the person.
      v_kept := true;
      update public.staff_rights set revoked_at = now(), revoked_by = a.id where staff_id = t.id and revoked_at is null;
      update public.staff set user_id = null, email = null, phone = null, full_name = 'Removed account',
                              is_superuser = false, active = false where id = t.id;
    end;
  elsif v_scope = 'business' then
    v_org := (tgt ->> 'organisation_id')::uuid;
    select coalesce(array_agg(s.user_id) filter (where s.user_id is not null), '{}'),
           coalesce(array_agg(lower(coalesce(u.email, s.email))) filter (where coalesce(u.email, s.email) is not null), '{}')
      into v_users, v_emails
      from public.staff s left join auth.users u on u.id = s.user_id where s.organisation_id = v_org;
    v_emails := v_emails || (select coalesce(array_agg(lower(owner_email)), '{}') from public.licences where organisation_id = v_org);
    perform private.wipe_business(v_org);
  else
    select coalesce(array_agg(id), '{}') into v_users from auth.users where lower(email) = tgt ->> 'email';
    v_emails := array[tgt ->> 'email'];
  end if;

  -- Sign-ups that were never finished, and the invite limits, so the email can start again today.
  perform set_config('kingfisher.wipe', 'on', true);
  delete from public.licence_events where licence_id in
    (select id from public.licences where organisation_id is null and lower(owner_email) = any(v_emails));
  delete from public.licences where organisation_id is null and lower(owner_email) = any(v_emails);
  perform set_config('kingfisher.wipe', '', true);
  delete from private.signup_attempts where lower(email) = any(v_emails);
  delete from public.platform_admins where user_id = any(v_users)
    and not exists (select 1 from public.staff s where s.user_id = platform_admins.user_id and s.is_main_admin);

  insert into public.audit_log (organisation_id, actor_staff_id, action, record_id, after)
  values (a.organisation_id, a.id, case v_scope when 'business' then 'TEST_BUSINESS_WIPED' else 'ACCOUNT_RESET' end,
          coalesce(tgt ->> 'staff_id', tgt ->> 'organisation_id', tgt ->> 'email'),
          jsonb_build_object('scope', v_scope, 'name', tgt ->> 'name', 'email', tgt ->> 'email', 'business', tgt ->> 'business',
                             'counts', tgt -> 'counts', 'record_kept', v_kept));
  return jsonb_build_object('scope', v_scope, 'user_ids', to_jsonb(v_users), 'organisation_id', v_org, 'record_kept', v_kept);
end $$;
revoke all on function public.admin_reset_account(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.admin_reset_account(uuid, uuid, text, text) to service_role;

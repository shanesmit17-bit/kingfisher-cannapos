-- Fresh start for the real-world shop trial (Shane, 27 Dec): clears all test trading data from the main admin's business.
--   Goes:  members, products, stock, sales, refunds, cash-ups, stock takes, orders, suppliers, imports, points, shift and
--          change history, support tickets, market order messages and ratings, and the product photos, member ID files and
--          support screenshots. Sale and member numbers start again at 1.
--   Stays: the business and its settings, categories, shops, tills, staff with their logins, PINs and rights, licences, plans,
--          and KingFisher Market supplier accounts with their listings and documents.
-- A copy of every cleared table is kept in the locked schema backup_20261227 (files are not copied).
-- It runs once, and only while the test data is still the only data: new trading data stops it, and so does a late run.

-- 1. Files a reset leaves behind, in any bucket. The member-files function deletes them and then clears the row.
--    Its own table, so the function version that is live while this deploys can't tick a file off without deleting it.
create table public.file_cleanup (
  bucket     text not null,
  path       text not null,
  queued_at  timestamptz not null default now(),
  primary key (bucket, path)
);
alter table public.file_cleanup enable row level security;   -- no policies: service only
revoke all on public.file_cleanup from public, anon, authenticated;
grant all on public.file_cleanup to service_role;

-- 2. The reset.
do $$
declare
  v_org uuid; v_admin uuid; v_new bigint; v_left bigint; t text;
  v_counts jsonb := '{}';
  -- In delete order: rows that point at others go first.
  tables text[] := array[
    'support_messages', 'support_tickets', 'market_messages', 'market_ratings', 'refund_lines', 'loyalty_points', 'refunds',
    'sale_payments', 'account_payments', 'sale_lines', 'sales', 'cash_up_approvals', 'cash_ups', 'stock_take_lines',
    'stock_takes', 'stock_moves', 'po_outcomes', 'stock_batches', 'stock_receipts', 'purchase_order_lines', 'purchase_orders',
    'product_codes', 'products', 'suppliers', 'retention_queue', 'member_consents', 'member_identity', 'member_accounts',
    'members', 'imports', 'staff_shifts', 'staff_presence', 'audit_log'];
begin
  select organisation_id, id into v_org, v_admin from public.staff where is_main_admin;
  if v_org is null or now() not between '2026-12-27 13:00+00' and '2026-12-29 00:00+00' then
    raise notice 'Trial reset skipped: nothing to reset here';
    return;
  end if;

  -- Nobody may trade while this runs, and nothing entered after the reset was asked for may be lost.
  foreach t in array tables loop execute format('lock table public.%I in access exclusive mode', t); end loop;
  select count(*) into v_new from public.audit_log
   where created_at > '2026-12-27 13:28:45+00' and table_name = any(tables);
  if v_new > 0 or exists (select 1 from public.sales where created_at > '2026-12-27 13:28:45+00')
     -- counts added to a stock take that was already open leave no change-log entry
     or exists (select 1 from public.stock_take_lines where counted_at > '2026-12-27 13:28:45+00') then
    raise exception 'Trial reset stopped: new data was entered since it was asked for. Nothing was deleted.';
  end if;
  -- The reset clears whole tables, so it must be the only business here.
  if (select count(*) from public.organisations) <> 1 then
    raise exception 'Trial reset stopped: there is more than one business. Nothing was deleted.';
  end if;

  -- Safety copy, out of reach of the app.
  create schema backup_20261227;
  revoke all on schema backup_20261227 from public, anon, authenticated;
  foreach t in array tables loop
    execute format('create table backup_20261227.%I as table public.%I', t, t);
    execute format('select count(*) from public.%I', t) into v_left;
    if v_left > 0 and t <> 'audit_log' then v_counts := v_counts || jsonb_build_object(t, v_left); end if;
  end loop;

  create table backup_20261227.sent_once as table private.sent_once;
  create table backup_20261227.cancelled_sales as table private.cancelled_sales;

  perform set_config('kingfisher.wipe', 'on', true);
  foreach t in array tables loop execute format('delete from public.%I', t); end loop;
  delete from private.sent_once;
  delete from private.cancelled_sales;
  perform set_config('kingfisher.wipe', '', true);

  foreach t in array tables loop
    execute format('select count(*) from public.%I', t) into v_left;
    if v_left > 0 then raise exception 'Trial reset stopped: % still has rows. Nothing was deleted.', t; end if;
  end loop;

  alter sequence public.sale_no_seq restart with 1;
  alter sequence public.member_no_seq restart with 1;

  -- Files are removed through the storage service, never by SQL: queue them for the member-files clean-up.
  if to_regclass('storage.objects') is not null then
    insert into public.file_cleanup (bucket, path)
    select bucket_id, name from storage.objects
     where bucket_id in ('member-ids', 'product-images', 'support-shots');
  end if;

  insert into public.audit_log (organisation_id, actor_staff_id, action, record_id, after)
  values (v_org, v_admin, 'TRIAL_RESET', 'all shops', jsonb_build_object('cleared', v_counts, 'backup', 'backup_20261227'));
end $$;

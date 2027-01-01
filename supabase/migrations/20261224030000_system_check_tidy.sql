-- System check, batch C (24 Dec 2026): staff numbers, own PIN, send-once, market sorting, imports, billing records, tidy-ups.

create or replace function private.check_staff_room(p_shop_id uuid) returns void
language plpgsql security definer set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('staff_room:' || p_shop_id::text, 0));
  if (select count(*) from public.staff where shop_id = p_shop_id and active) >= 20 then
    raise exception 'This shop already has 20 active staff, which is the maximum';
  end if;
end $$;
revoke all on function private.check_staff_room(uuid) from public, anon, authenticated;
create or replace function private.staff_room_on_change() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  perform private.check_staff_room(new.shop_id);
  return new;
end $$;
revoke all on function private.staff_room_on_change() from public, anon, authenticated;
drop trigger if exists staff_room on public.staff;
create trigger staff_room before update of active, shop_id on public.staff for each row
  when (new.active and new.shop_id is not null and (not old.active or old.shop_id is distinct from new.shop_id))
  execute function private.staff_room_on_change();

-- Numbers past 99 keep all their digits (lpad cut 100 down to 10, so the search never ended).
CREATE OR REPLACE FUNCTION private.next_staff_code(p_prefix text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare n int := 1;
begin
  perform pg_advisory_xact_lock(hashtext('staff_code:' || p_prefix));
  loop
    exit when not exists (select 1 from public.staff where staff_code = p_prefix || lpad(n::text, greatest(2, length(n::text)), '0'));
    n := n + 1;
  end loop;
  return p_prefix || lpad(n::text, greatest(2, length(n::text)), '0');
end $function$;

-- Only active staff count towards the 20 per shop, also when someone is switched on again or moves shop.
CREATE OR REPLACE FUNCTION private.set_staff_code()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_prefix text;
begin
  if new.shop_id is not null then
    select upper(code) into v_prefix from public.shops where id = new.shop_id;
    perform private.check_staff_room(new.shop_id);
  end if;
  v_prefix := coalesce(v_prefix, 'OWN');
  new.staff_code := private.next_staff_code(v_prefix);
  return new;
end $function$;

-- Owners and managers can set their own PIN (used to approve cash-ups on the spot).
CREATE OR REPLACE FUNCTION public.admin_update_staff(p_actor_staff_id uuid, p_staff_id uuid, p_active boolean, p_new_pin text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_actor public.staff; v_target public.staff;
begin
  select * into v_actor from public.staff where id = p_actor_staff_id and active;
  select * into v_target from public.staff where id = p_staff_id;
  if v_actor.id is null or v_target.id is null or v_target.organisation_id <> v_actor.organisation_id then raise exception 'Not allowed'; end if;
  if v_target.role = 'owner' and not ((v_actor.is_main_admin or v_actor.id = v_target.id) and p_active is null) then raise exception 'Not allowed'; end if;
  if v_actor.role = 'manager' and not (v_actor.id = v_target.id and p_active is null) and (v_target.role <> 'budtender' or v_target.shop_id <> v_actor.shop_id) then
    raise exception 'Not allowed';
  end if;
  if v_actor.role not in ('owner', 'manager') then raise exception 'Not allowed'; end if;
  perform set_config('app.actor_staff_id', v_actor.id::text, true);
  if p_active is not null then
    update public.staff set active = p_active where id = p_staff_id;
  end if;
  if p_new_pin is not null then
    if p_new_pin !~ '^[0-9]{6}$' then raise exception 'PIN must be 6 digits'; end if;
    insert into public.staff_pins (staff_id, pin_hash) values (p_staff_id, extensions.crypt(p_new_pin, extensions.gen_salt('bf', 10)))
    on conflict (staff_id) do update set pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = null, updated_at = now();
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, record_id)
    values (v_target.organisation_id, v_target.shop_id, v_actor.id, 'PIN_RESET', v_target.id::text);
  end if;
end $function$;

-- The market sorts everything that matches, then shows the first 300.
CREATE OR REPLACE FUNCTION public.market_browse(p jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_q text := trim(coalesce(p ->> 'q', '')); v_cat text := nullif(p ->> 'category', ''); v_prov text := nullif(p ->> 'province', '');
        v_sup uuid := nullif(p ->> 'supplier_id', '')::uuid; v_ver boolean := coalesce((p ->> 'verified')::boolean, false);
        v_stock boolean := coalesce((p ->> 'in_stock')::boolean, false); v_sort text := coalesce(p ->> 'sort', 'new');
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can use the market'; end if;
  return jsonb_build_object(
    'listings', coalesce((select jsonb_agg(x.j order by
                   case when v_sort = 'price' then x.price_cents end asc nulls last,
                   case when v_sort = 'rating' then x.rating end desc nulls last,
                   x.sold_out, x.updated_at desc)
       from (select private.listing_json(l) || jsonb_build_object('supplier', s.trading_name, 'verified', s.verified_at is not null,
                       'province', s.province, 'rating', private.supplier_rating(s.id)) as j,
                    l.price_cents, l.qty_available < l.min_qty as sold_out, l.updated_at, (select avg(stars) from public.market_ratings r where r.supplier_id = s.id) as rating
               from public.market_listings l join public.market_suppliers s on s.id = l.supplier_id
              where s.status = 'approved' and l.status = 'live'
                and (v_cat is null or l.category = v_cat) and (v_sup is null or s.id = v_sup)
                and (v_prov is null or s.province = v_prov or v_prov = any(s.delivers_to))
                and (not v_ver or s.verified_at is not null) and (not v_stock or l.qty_available >= l.min_qty)
                and (v_q = '' or l.name ilike '%' || v_q || '%' or l.strain ilike '%' || v_q || '%' or l.brand ilike '%' || v_q || '%'
                     or s.trading_name ilike '%' || v_q || '%' or l.category ilike '%' || v_q || '%')
              order by case when v_sort = 'price' then l.price_cents end asc nulls last,
                       case when v_sort = 'rating' then (select avg(stars) from public.market_ratings r where r.supplier_id = s.id) end desc nulls last,
                       l.qty_available < l.min_qty, l.updated_at desc
              limit 300) x), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('name', c.category, 'count', c.n) order by c.n desc)
       from (select l.category, count(*) n from public.market_listings l join public.market_suppliers s on s.id = l.supplier_id
              where s.status = 'approved' and l.status = 'live' group by l.category) c), '[]'::jsonb),
    'suppliers', (select count(*) from public.market_suppliers where status = 'approved'));
end $function$;

-- Undoing a member import keeps (archives) members who have an account.
CREATE OR REPLACE FUNCTION public.undo_import(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_me public.staff := private.require_lead(); v public.imports; b record; n_removed int := 0; n_kept int := 0; n_products int := 0; n_batches int := 0;
begin
  select * into v from public.imports where id = p_id and organisation_id = v_me.organisation_id for update;
  if v.id is null then raise exception 'Import not found'; end if;
  if v.undone_at is not null then raise exception 'This import was undone already'; end if;
  if v.created_at < now() - interval '7 days' then raise exception 'Imports can be undone for 7 days. Change the records one by one instead.'; end if;
  if v.shop_id is not null and not public.can_access_shop(v.shop_id) then raise exception 'No access to this shop'; end if;

  if v.kind = 'members' then
    with touched as (
      select m.id from public.members m where m.import_id = v.id
         and (not m.id_check_due
           or exists (select 1 from public.sales s where s.member_id = m.id)
           or exists (select 1 from public.member_consents c where c.member_id = m.id)
           or exists (select 1 from public.loyalty_points l where l.member_id = m.id)
           or exists (select 1 from public.member_accounts ma where ma.member_id = m.id)
           or exists (select 1 from public.account_payments a where a.member_id = m.id)
           or exists (select 1 from public.retention_queue r where r.member_id = m.id)))
    update public.members set status = 'archived', archived_at = coalesce(archived_at, now()), status_changed_at = now()
     where id in (select id from touched);
    get diagnostics n_kept = row_count;
    delete from public.member_identity where member_id in (select id from public.members where import_id = v.id and status <> 'archived');
    delete from public.members where import_id = v.id and status <> 'archived';
    get diagnostics n_removed = row_count;
  else
    for b in select sb.id, sb.shop_id, sb.product_id, coalesce((select sum(qty_delta) from public.stock_moves m where m.batch_id = sb.id), 0) as left_qty
               from public.stock_batches sb where sb.import_id = v.id loop
      if b.left_qty > 0 then
        insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, reason_code, note, created_by)
        values (v_me.organisation_id, b.shop_id, b.product_id, b.id, -b.left_qty, 'correction', 'other', 'Import undone', v_me.id);
      end if;
      n_batches := n_batches + 1;
    end loop;
    update public.products set archived_at = coalesce(archived_at, now()), active = false where import_id = v.id;
    get diagnostics n_products = row_count;
  end if;

  update public.imports set undone_at = now(), undone_by = v_me.id,
         undo_note = case when n_kept > 0 then n_kept || ' members already used the shop, so they were archived instead' end
   where id = v.id returning * into v;
  perform public.log_event('import.undone', v.shop_id, jsonb_build_object('import_id', v.id, 'kind', v.kind,
    'removed', n_removed, 'archived', n_kept, 'products', n_products, 'batches', n_batches));
  return jsonb_build_object('removed', n_removed, 'archived', n_kept, 'products', n_products, 'batches', n_batches);
end $function$;

-- A card payment that lands on a cancelled invoice is recorded on it, so it can be refunded, instead of being retried forever.
CREATE OR REPLACE FUNCTION public.billing_payment(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if p ->> 'event_id' is null then raise exception 'event_id missing'; end if;
  insert into private.billing_events (event_id, kind, invoice_no, payload) values (p ->> 'event_id', 'paid', p ->> 'invoice_no', p - 'authorization')
  on conflict (event_id) do nothing;
  if not found then return jsonb_build_object('status', 'duplicate'); end if;
  update public.billing_invoices set last_error = left('Paid by card after it was cancelled (ref ' || coalesce(p ->> 'ref', '?') || '). Refund this payment.', 300)
   where invoice_no = p ->> 'invoice_no' and status = 'void';
  if found then return jsonb_build_object('status', 'paid_after_cancel', 'invoice_no', p ->> 'invoice_no'); end if;
  return private.apply_payment(p ->> 'invoice_no', (p ->> 'amount_cents')::bigint, 'card', p ->> 'ref', p ->> 'card_brand', p ->> 'card_last4', p ->> 'authorization', null);
end $function$;

-- A card declined before the licence has ended doesn't start the days of grace yet: the daily run does that when it ends.
create or replace function public.billing_payment_failed(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v public.billing_invoices;
begin
  -- Declines recorded before this update were stored under the card company's own number. The same one sent again still counts once.
  if exists (select 1 from private.billing_events where event_id = p ->> 'old_event_id') then return jsonb_build_object('status', 'duplicate'); end if;
  insert into private.billing_events (event_id, kind, invoice_no, payload) values (p ->> 'event_id', 'failed', p ->> 'invoice_no', p)
  on conflict (event_id) do nothing;
  if not found then return jsonb_build_object('status', 'duplicate'); end if;
  update public.billing_invoices set status = 'failed', attempts = attempts + 1, last_error = left(p ->> 'reason', 300)
   where invoice_no = p ->> 'invoice_no' and status in ('open', 'failed') returning * into v;
  if v.id is null then return jsonb_build_object('status', 'ignored'); end if;
  update public.subscriptions s set status = case when s.status = 'paused' then s.status else 'past_due' end,
         grace_until = coalesce(s.grace_until, now() + make_interval(days => (private.billing_cfg() ->> 'grace_days')::int)), updated_at = now()
    from public.licences l
   where s.licence_id = v.licence_id and l.id = s.licence_id and s.status <> 'cancelled'
     and not (s.status = 'active' and l.ends_at > now());
  return jsonb_build_object('status', 'failed', 'invoice_no', v.invoice_no);
end $$;

-- ───────────── Send once ─────────────
-- When the answer to a request gets lost, people press the button again. Each press carries a reference; the same
-- reference from the same person gets the first answer back instead of doing the work twice. Kept for 7 days.
create table private.sent_once (
  ref        uuid primary key,
  staff_id   uuid not null,
  shop_id    uuid, -- where it happened: only people who may see that shop get the answer back
  kind       text not null,
  result     jsonb not null,
  created_at timestamptz not null default now()
);
create index sent_once_created_idx on private.sent_once (created_at);
alter table private.sent_once enable row level security;
revoke all on private.sent_once from public, anon, authenticated;

create or replace function private.once_get(p_kind text, p_ref uuid) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v private.sent_once; v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if p_ref is null then raise exception 'Missing reference'; end if;
  perform pg_advisory_xact_lock(hashtextextended('once:' || p_ref::text, 0));
  select * into v from private.sent_once where ref = p_ref;
  if v.ref is null then return null; end if;
  if v.staff_id <> v_me.id or v.kind <> p_kind or not public.can_access_shop(v.shop_id) then raise exception 'This was already sent. Refresh and check before trying again.'; end if;
  return v.result;
end $$;
-- Did this one go through? "No" is final: it waits for one still being saved, and refuses the reference from then on.
create or replace function public.settle_once(p_ref uuid) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v private.sent_once; v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if p_ref is null then raise exception 'Missing reference'; end if;
  perform pg_advisory_xact_lock(hashtextextended('once:' || p_ref::text, 0));
  select * into v from private.sent_once where ref = p_ref;
  if v.ref is null then
    insert into private.sent_once (ref, staff_id, kind, result) values (p_ref, v_me.id, 'closed', 'null');
    return jsonb_build_object('done', false);
  end if;
  -- A colleague on the same till may finish what someone else started, but nobody from another business.
  if v.staff_id <> v_me.id and not exists (select 1 from public.staff s where s.id = v.staff_id and s.organisation_id = v_me.organisation_id) then
    raise exception 'This was already sent. Refresh and check before trying again.';
  end if;
  if v.kind = 'closed' then return jsonb_build_object('done', false); end if;
  if not public.can_access_shop(v.shop_id) then return jsonb_build_object('done', true, 'hidden', true); end if; -- moved to another shop since
  return jsonb_build_object('done', true, 'result', v.result);
end $$;
revoke all on function public.settle_once(uuid) from public, anon;
grant execute on function public.settle_once(uuid) to authenticated;
create or replace function private.once_put(p_kind text, p_ref uuid, p_shop_id uuid, p_result jsonb) returns void
language plpgsql security definer set search_path = public
as $$
begin
  delete from private.sent_once where created_at < now() - interval '7 days';
  insert into private.sent_once (ref, staff_id, shop_id, kind, result) values (p_ref, (public.current_staff()).id, p_shop_id, p_kind, p_result);
end $$;
revoke all on function private.once_get(text, uuid), private.once_put(text, uuid, uuid, jsonb) from public, anon, authenticated;

create or replace function public.refund_sale(p_ref uuid, p_sale_id uuid, p_till_id uuid, p_lines jsonb, p_method public.pay_method, p_reason text) returns public.refunds
language plpgsql security definer set search_path = public
as $$
declare v_done jsonb := private.once_get('refund', p_ref); v public.refunds;
begin
  if v_done is not null then return jsonb_populate_record(null::public.refunds, v_done); end if;
  v := public.refund_sale(p_sale_id, p_till_id, p_lines, p_method, p_reason);
  perform private.once_put('refund', p_ref, v.shop_id, to_jsonb(v));
  return v;
end $$;
create or replace function public.pay_account(p_ref uuid, p_till_id uuid, p_member_id uuid, p_method public.pay_method, p_amount_cents bigint, p_note text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v jsonb := private.once_get('pay_account', p_ref);
begin
  if v is not null then return v; end if;
  v := public.pay_account(p_till_id, p_member_id, p_method, p_amount_cents, p_note);
  perform private.once_put('pay_account', p_ref, (select t.shop_id from public.tills t where t.id = p_till_id), v);
  return v;
end $$;
create or replace function public.receive_delivery(p_ref uuid, p_shop_id uuid, p_po_id uuid, p_supplier_id uuid, p_other_text text, p_lines jsonb, p_delivery_note text, p_close boolean, p_keep_open_reason text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v jsonb := private.once_get('receive', p_ref);
begin
  if v is not null then return v; end if;
  v := public.receive_delivery(p_shop_id, p_po_id, p_supplier_id, p_other_text, p_lines, p_delivery_note, p_close, p_keep_open_reason);
  perform private.once_put('receive', p_ref, p_shop_id, v);
  return v;
end $$;
create or replace function public.market_place_order(p_ref uuid, p_shop_id uuid, p_items jsonb, p_note text) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v jsonb := private.once_get('market_order', p_ref);
begin
  if v is not null then return v; end if;
  v := public.market_place_order(p_shop_id, p_items, p_note);
  perform private.once_put('market_order', p_ref, p_shop_id, v);
  return v;
end $$;
revoke all on function public.refund_sale(uuid, uuid, uuid, jsonb, public.pay_method, text), public.pay_account(uuid, uuid, uuid, public.pay_method, bigint, text),
  public.receive_delivery(uuid, uuid, uuid, uuid, text, jsonb, text, boolean, text), public.market_place_order(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.refund_sale(uuid, uuid, uuid, jsonb, public.pay_method, text), public.pay_account(uuid, uuid, uuid, public.pay_method, bigint, text),
  public.receive_delivery(uuid, uuid, uuid, uuid, text, jsonb, text, boolean, text), public.market_place_order(uuid, uuid, jsonb, text) to authenticated;

-- ───────────── Tidy-ups ─────────────
revoke truncate on public.audit_log, public.organisations, public.shops, public.staff, public.staff_rights, public.tills from authenticated, anon;
alter function private.licence_state(public.licences) set search_path = '';
alter function private.licence_period(public.licence_package) set search_path = '';

-- Look up "who am I" once per query instead of once per row.
alter policy staff_read_self on public.staff using (user_id = (select auth.uid()) and active);
alter policy rights_read on public.staff_rights using (exists (
  select 1 from public.staff s where s.id = staff_rights.staff_id
     and (s.user_id = (select auth.uid()) or (s.organisation_id = public.my_org_id() and public.is_manager_or_owner()
          and (public.my_role() = 'owner' or s.shop_id = public.my_shop_id())))));

-- Links the app follows often (receipts, refunds, cash-ups, reports, stock) get an index.
create index if not exists refunds_sale_idx on public.refunds (sale_id);
create index if not exists refunds_till_time_idx on public.refunds (till_id, created_at);
create index if not exists refund_lines_refund_idx on public.refund_lines (refund_id);
create index if not exists refund_lines_line_idx on public.refund_lines (sale_line_id);
create index if not exists sale_lines_product_idx on public.sale_lines (product_id);
create index if not exists sale_lines_batch_idx on public.sale_lines (batch_id);
create index if not exists sales_staff_time_idx on public.sales (staff_id, created_at);
create index if not exists stock_moves_product_idx on public.stock_moves (product_id);
create index if not exists stock_batches_product_idx on public.stock_batches (product_id);
create index if not exists stock_batches_receipt_idx on public.stock_batches (receipt_id);
create index if not exists stock_batches_import_idx on public.stock_batches (import_id);
create index if not exists po_lines_product_idx on public.purchase_order_lines (product_id);
create index if not exists products_category_idx on public.products (category_id);
create index if not exists products_import_idx on public.products (import_id);
create index if not exists members_home_shop_idx on public.members (home_shop_id);
create index if not exists members_import_idx on public.members (import_id);
create index if not exists retention_queue_member_idx on public.retention_queue (member_id);

-- System check, batch B (24 Dec 2026): refunds, cash-up timing, till sign-ins, till races, ID age check, reactivated members.

-- Checks this person may use the till, then locks it until the transaction ends. Sales, refunds, tab payments and
-- cash-ups on one till therefore take turns, and nothing is ever stamped into a cash-up that didn't count it.
create or replace function private.lock_till(p_till_id uuid) returns public.tills
language plpgsql security definer set search_path = public
as $$
declare v public.tills;
begin
  v := private.check_till(p_till_id);
  perform 1 from public.tills where id = v.id for update;
  return private.check_till(p_till_id);   -- again: it may have been unpaired or moved while we waited
end $$;
revoke all on function private.lock_till(uuid) from public, anon, authenticated;

-- Sales are now stamped with the real time instead of the start of the transaction.
CREATE OR REPLACE FUNCTION public.block_sale_change()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
  if tg_op = 'DELETE' then
    if private.wiping() then return old; end if;
    raise exception 'Sales records cannot be deleted';
  end if;
  -- create_sale fills in the totals in the same transaction that inserted the row (created_at is after its start); after that they are fixed.
  if tg_table_name = 'sales' and old.created_at < now()
     and (to_jsonb(new) - array['status','voided_at','voided_by','void_reason']) <> (to_jsonb(old) - array['status','voided_at','voided_by','void_reason']) then
    raise exception 'Sales cannot be changed; void or refund instead';
  end if;
  return new;
end $function$;

-- A sale is stamped once it has the till, so it is in this cash-up or the next, never in neither.
CREATE OR REPLACE FUNCTION public.create_sale(p jsonb)
 RETURNS sales
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me public.staff := public.current_staff();
  v_till public.tills;
  v_shop public.shops;
  v_member public.members;
  v_sale public.sales;
  v_existing public.sales;
  v_line jsonb; v_pay jsonb;
  v_prod public.products;
  v_qty numeric; v_left numeric; v_take numeric; v_avail numeric;
  v_batch record;
  v_line_cents bigint; v_line_vat bigint; v_grams numeric;
  v_total bigint := 0; v_vat bigint := 0; v_limit_g numeric := 0; v_needs_member boolean := false;
  v_paid bigint := 0; v_cash_tendered bigint := 0; v_cash_amount bigint := 0; v_change bigint := 0;
  v_allow jsonb;
  v_lines jsonb := '[]'::jsonb;
  v_line_total bigint; v_line_alloc bigint;
  v_ref uuid := (p ->> 'client_ref')::uuid;
  -- Offline sales (load-shedding): the sale already happened at the counter, so it is recorded even if stock or
  -- limits no longer agree; those cases are flagged for a manager instead of refused.
  v_offline_at timestamptz := nullif(p ->> 'offline_at', '')::timestamptz;
  v_flags text[] := '{}';
  v_last_batch uuid;
  v_price bigint;
  v_batches uuid[];
  v_lead boolean;
  v_seller uuid;
  v_from public.tills;
begin
  v_till := private.check_till((p ->> 'till_id')::uuid);
  if v_ref is null then raise exception 'Missing sale reference'; end if;
  -- The same sale sent twice (e.g. a retry after a dropped connection) is only recorded once.
  -- Always the reference first, then the till: settle_sale takes them in that order too, so they can't block each other.
  perform pg_advisory_xact_lock(hashtextextended(v_ref::text, 0));
  v_lead := public.is_manager_or_owner();
  -- A manager may send offline sales made on an earlier till of this device. The money went into that till's drawer, so
  -- the sale stays on that till. A removed till can't be cashed up any more: its sales count on the till sending them.
  if v_offline_at is not null and v_lead and nullif(p ->> 'sold_till', '') is not null and (p ->> 'sold_till')::uuid <> v_till.id then
    select t.* into v_from from public.tills t join public.shops s on s.id = t.shop_id
     where t.id = (p ->> 'sold_till')::uuid and s.organisation_id = v_me.organisation_id for update of t;
    if v_from.id is not null and v_from.shop_id <> v_till.shop_id then
      raise exception 'This sale was made at another shop. Send it from a till there.';
    end if;
  end if;
  -- Whichever drawer this sale counts in is locked, so it can't land in the middle of that drawer's cash-up.
  if v_from.id is not null and v_from.revoked_at is null then v_till := v_from;
  else v_till := private.lock_till(v_till.id); end if;
  select * into v_shop from public.shops where id = v_till.shop_id;
  -- A manager may send the waiting offline sales of someone who isn't there any more. They stay under the seller's name.
  v_seller := v_me.id;
  if v_offline_at is not null and v_lead and nullif(p ->> 'sold_by', '') is not null then
    -- Only someone who works or worked at this shop can be named; otherwise the sale is under the sender.
    select st.id into v_seller from public.staff st
     where st.id = (p ->> 'sold_by')::uuid and st.organisation_id = v_me.organisation_id
       and (st.shop_id = v_till.shop_id or st.role = 'owner'
            or exists (select 1 from public.staff_shifts sh where sh.staff_id = st.id and sh.shop_id = v_till.shop_id));
    v_seller := coalesce(v_seller, v_me.id);
  end if;

  select * into v_existing from public.sales where client_ref = v_ref;
  if v_existing.id is not null then
    -- Only the same till may pick up its own earlier sale; anything else is a clash, and reveals nothing.
    -- (A manager sending offline sales left behind by an earlier till on this device may pick those up too.)
    if v_existing.organisation_id <> v_me.organisation_id
       or (v_existing.till_id <> v_till.id
           and not (v_offline_at is not null and v_lead and public.can_access_shop(v_existing.shop_id))) then
      raise exception 'This sale reference was already used. Start the sale again.';
    end if;
    return v_existing;
  end if;
  if exists (select 1 from private.cancelled_sales where ref = v_ref and till_id = v_till.id) then
    raise exception 'This sale was cancelled after its connection dropped. Start the sale again.';
  end if;

  if coalesce(jsonb_typeof(p -> 'lines'), '') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then raise exception 'The cart is empty'; end if;
  if jsonb_array_length(p -> 'lines') > 100 then raise exception 'Too many lines in one sale'; end if;

  if nullif(p ->> 'member_id', '') is not null then
    select * into v_member from public.members where id = (p ->> 'member_id')::uuid and organisation_id = v_me.organisation_id for update;
    if v_member.id is null then raise exception 'Member not found'; end if;
    if v_member.status <> 'active' then
      if v_offline_at is null then raise exception 'This member is % and cannot buy right now', v_member.status; end if;
      v_flags := v_flags || ('member_' || v_member.status::text)::text;
    end if;
  end if;

  perform set_config('app.actor_staff_id', v_me.id::text, true);
  if v_offline_at is not null and (v_offline_at > now() + interval '5 minutes' or v_offline_at < now() - interval '14 days') then
    raise exception 'This offline sale has an impossible time. Check the tablet''s date and time.';
  end if;
  -- Sent after the drawer it went into was counted: the money shows in the wrong cash-up, so tell the manager.
  if v_offline_at is not null and exists (select 1 from public.cash_ups where till_id = v_till.id and period_end > v_offline_at) then
    v_flags := v_flags || 'after_cash_up'::text;
  end if;
  insert into public.sales (organisation_id, shop_id, till_id, staff_id, member_id, sale_no, client_ref, total_cents, vat_cents, offline_at, created_at)
  values (v_me.organisation_id, v_shop.id, v_till.id, v_seller, v_member.id,
          v_shop.code || '-' || to_char(coalesce(v_offline_at, now()) at time zone v_shop.timezone, 'YYMMDD') || '-' || private.seq_no(nextval('public.sale_no_seq')),
          v_ref, 0, 0, v_offline_at, clock_timestamp())
  returning * into v_sale;
  if v_seller <> v_me.id then
    perform public.log_event('sale.sent_for_staff', v_shop.id, jsonb_build_object('sale_id', v_sale.id, 'sale_no', v_sale.sale_no, 'staff_id', v_seller));
  end if;

  -- Lock every batch this sale can draw from before counting, always in the same order. Two tills selling the last
  -- of something then take turns: the second one counts what is really left (and they can't block each other).
  v_batches := array(
    select b.id from public.stock_batches b
     where b.shop_id = v_shop.id
       and b.product_id in (select (x ->> 'product_id')::uuid from jsonb_array_elements(p -> 'lines') x)
     order by b.id for no key update);

  for v_line in select * from jsonb_array_elements(p -> 'lines') loop
    select * into v_prod from public.products
     where id = (v_line ->> 'product_id')::uuid and organisation_id = v_me.organisation_id
       and ((archived_at is null and active) or v_offline_at is not null);
    if v_prod.id is null then raise exception 'A product in the cart is no longer for sale'; end if;
    if v_prod.archived_at is not null or not v_prod.active then v_flags := v_flags || 'product_not_for_sale'::text; end if;
    v_qty := (v_line ->> 'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Enter a quantity for %', v_prod.name; end if;
    if v_prod.sell_by = 'unit' and v_qty <> trunc(v_qty) then raise exception '% is sold in whole units', v_prod.name; end if;
    if v_prod.sell_by = 'gram' then v_qty := round(v_qty, 2); end if;
    if v_prod.counts_to_limit then v_needs_member := true; end if;
    -- Offline, the till sold at the price it had cached. If the price changed since, keep what the member paid and flag it.
    v_price := v_prod.price_cents;
    if v_offline_at is not null and nullif(v_line ->> 'unit_price_cents', '') is not null
       and (v_line ->> 'unit_price_cents')::bigint <> v_prod.price_cents then
      if (v_line ->> 'unit_price_cents')::bigint < 0 then raise exception 'Invalid price'; end if;
      v_price := (v_line ->> 'unit_price_cents')::bigint;
      v_flags := v_flags || 'price_changed'::text;
    end if;

    -- Take stock from the oldest batches first.
    select coalesce(sum(q), 0) into v_avail from (
      select (select coalesce(sum(qty_delta), 0) from public.stock_moves m where m.batch_id = b.id) q
        from public.stock_batches b where b.id = any(v_batches) and b.product_id = v_prod.id) x where q > 0;
    if v_avail < v_qty and v_offline_at is not null then
      v_flags := v_flags || 'stock_short'::text;
    elsif v_avail < v_qty then
      raise exception 'Only % of % in stock', case when v_prod.sell_by = 'gram' then v_avail || ' g' else v_avail::int::text end, v_prod.name;
    end if;

    -- Price the whole line once (as the till shows it), then split those cents over the batches it comes from.
    v_line_total := round(v_qty * v_price);
    v_line_alloc := 0;
    v_left := v_qty;
    for v_batch in
      select b.id, b.batch_code, (select coalesce(sum(qty_delta), 0) from public.stock_moves m where m.batch_id = b.id) as on_hand
        from public.stock_batches b
       where b.id = any(v_batches) and b.product_id = v_prod.id
       order by b.expiry_date nulls last, b.received_at
    loop
      exit when v_left <= 0;
      continue when v_batch.on_hand <= 0;
      v_take := least(v_left, v_batch.on_hand);
      v_line_cents := case when v_left - v_take <= 0 then v_line_total - v_line_alloc else round(v_take * v_price) end;
      v_line_alloc := v_line_alloc + v_line_cents;
      v_line_vat := round(v_line_cents * v_prod.vat_rate / (100 + v_prod.vat_rate));
      v_grams := case when not v_prod.counts_to_limit then 0
                      when v_prod.sell_by = 'gram' then v_take
                      else v_take * coalesce(v_prod.grams_per_unit, 0) end;
      insert into public.sale_lines (sale_id, product_id, batch_id, name, sell_by, qty, unit_price_cents, line_cents, vat_rate, vat_cents, limit_grams)
      values (v_sale.id, v_prod.id, v_batch.id, v_prod.name || coalesce(' (' || v_prod.size_label || ')', ''), v_prod.sell_by,
              v_take, v_price, v_line_cents, v_prod.vat_rate, v_line_vat, v_grams);
      insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, sale_id, created_by)
      values (v_me.organisation_id, v_shop.id, v_prod.id, v_batch.id, -v_take, 'sale', v_sale.id, v_me.id);
      v_total := v_total + v_line_cents;
      v_vat := v_vat + v_line_vat;
      v_limit_g := v_limit_g + v_grams;
      v_left := v_left - v_take;
    end loop;
    if v_left > 0 and v_offline_at is null then raise exception 'Not enough % in stock', v_prod.name; end if;
    -- Offline and the shelf had more than the system knew: book the rest against the newest batch (it goes negative,
    -- and shows up in Stock for a manager to sort out with a count).
    if v_left > 0 and v_offline_at is not null then
      select id into v_last_batch from public.stock_batches where shop_id = v_shop.id and product_id = v_prod.id order by received_at desc limit 1;
      if v_last_batch is null then raise exception 'No stock was ever received for %. Receive it under Stock, then this offline sale can be saved.', v_prod.name; end if;
      v_line_cents := v_line_total - v_line_alloc;
      v_line_vat := round(v_line_cents * v_prod.vat_rate / (100 + v_prod.vat_rate));
      v_grams := case when not v_prod.counts_to_limit then 0 when v_prod.sell_by = 'gram' then v_left else v_left * coalesce(v_prod.grams_per_unit, 0) end;
      insert into public.sale_lines (sale_id, product_id, batch_id, name, sell_by, qty, unit_price_cents, line_cents, vat_rate, vat_cents, limit_grams)
      values (v_sale.id, v_prod.id, v_last_batch, v_prod.name || coalesce(' (' || v_prod.size_label || ')', ''), v_prod.sell_by,
              v_left, v_price, v_line_cents, v_prod.vat_rate, v_line_vat, v_grams);
      insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, sale_id, created_by)
      values (v_me.organisation_id, v_shop.id, v_prod.id, v_last_batch, -v_left, 'sale', 'Offline sale: more sold than the system had', v_sale.id, v_me.id);
      v_total := v_total + v_line_cents; v_vat := v_vat + v_line_vat; v_limit_g := v_limit_g + v_grams;
    end if;
  end loop;

  if v_member.id is null and private.org_flag(v_me.organisation_id, 'members_only') then
    if v_offline_at is null then raise exception 'This business sells to members only. Choose the member first.'; end if;
    v_flags := v_flags || 'no_member'::text;
  end if;
  if v_needs_member and v_member.id is null then raise exception 'Choose the member first: this sale has products that need a member'; end if;

  -- Member limits (only when set on the member). The allowance already counts this sale's lines.
  if v_member.id is not null and v_limit_g > 0 then
    v_allow := public.member_allowance(v_member.id);
    if v_offline_at is not null and (
         ((v_allow ->> 'daily_limit_g') is not null and (v_allow ->> 'today_g')::numeric > (v_allow ->> 'daily_limit_g')::numeric)
      or ((v_allow ->> 'monthly_limit_g') is not null and (v_allow ->> 'month_g')::numeric > (v_allow ->> 'monthly_limit_g')::numeric)) then
      v_flags := v_flags || 'over_limit'::text;
    elsif (v_allow ->> 'daily_limit_g') is not null and (v_allow ->> 'today_g')::numeric > (v_allow ->> 'daily_limit_g')::numeric then
      raise exception 'Over the daily limit: % g left today',
        greatest((v_allow ->> 'daily_limit_g')::numeric - (v_allow ->> 'today_g')::numeric + v_limit_g, 0);
    end if;
    if v_offline_at is null and (v_allow ->> 'monthly_limit_g') is not null and (v_allow ->> 'month_g')::numeric > (v_allow ->> 'monthly_limit_g')::numeric then
      raise exception 'Over the monthly limit: % g left this month',
        greatest((v_allow ->> 'monthly_limit_g')::numeric - (v_allow ->> 'month_g')::numeric + v_limit_g, 0);
    end if;
  end if;

  -- Payments: must cover the total exactly; cash may be over-tendered (change).
  if coalesce(jsonb_typeof(p -> 'payments'), '') <> 'array' then raise exception 'Choose how the member is paying'; end if;
  if jsonb_array_length(p -> 'payments') = 0 and v_total > 0 then raise exception 'Choose how the member is paying'; end if;
  for v_pay in select * from jsonb_array_elements(p -> 'payments') loop
    if (v_pay ->> 'method') not in ('cash', 'card', 'account', 'points') then raise exception 'Unknown payment method'; end if;
    if coalesce((v_pay ->> 'amount_cents')::bigint, 0) <= 0 then raise exception 'Each payment needs an amount'; end if;
    if (v_pay ->> 'method') = 'account' and v_offline_at is not null then raise exception 'On-account sales need the internet'; end if;
    if (v_pay ->> 'method') = 'account' and v_member.id is null then raise exception 'On-account sales need a member'; end if;
    if (v_pay ->> 'method') = 'cash' then
      v_cash_amount := v_cash_amount + (v_pay ->> 'amount_cents')::bigint;
      v_cash_tendered := v_cash_tendered + coalesce((v_pay ->> 'tendered_cents')::bigint, (v_pay ->> 'amount_cents')::bigint);
    end if;
    v_paid := v_paid + (v_pay ->> 'amount_cents')::bigint;
    insert into public.sale_payments (sale_id, method, amount_cents, tendered_cents)
    values (v_sale.id, (v_pay ->> 'method')::public.pay_method, (v_pay ->> 'amount_cents')::bigint,
            case when (v_pay ->> 'method') = 'cash' then coalesce((v_pay ->> 'tendered_cents')::bigint, (v_pay ->> 'amount_cents')::bigint) end);
  end loop;
  if v_paid <> v_total then raise exception 'Payments (R %) must add up to the total (R %)', to_char(v_paid / 100.0, 'FM999999990.00'), to_char(v_total / 100.0, 'FM999999990.00'); end if;
  if v_cash_tendered < v_cash_amount then raise exception 'Cash handed over is less than the cash amount'; end if;
  v_change := v_cash_tendered - v_cash_amount;

  update public.sales set total_cents = v_total, vat_cents = v_vat, change_cents = v_change, limit_grams = v_limit_g,
         offline_flags = case when cardinality(v_flags) > 0 then array(select distinct unnest(v_flags) order by 1) end
   where id = v_sale.id returning * into v_sale;
  if v_member.id is not null then update public.members set last_visit_at = now() where id = v_member.id; end if;
  return v_sale;
end $function$;

-- Refunds take turns with cash-ups, and go back the way the member paid unless a manager or owner decides otherwise.
CREATE OR REPLACE FUNCTION public.refund_sale(p_sale_id uuid, p_till_id uuid, p_lines jsonb, p_method pay_method, p_reason text)
 RETURNS refunds
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me public.staff := public.current_staff(); v_till public.tills; v_s public.sales; v_r public.refunds;
  v_in jsonb; v_l public.sale_lines; v_qty numeric; v_amount bigint; v_total bigint := 0;
begin
  v_till := private.check_till(p_till_id);
  select * into v_s from public.sales where id = p_sale_id for update;
  if v_s.id is null or v_s.shop_id <> v_till.shop_id then raise exception 'Sale not found at this shop'; end if;
  v_till := private.lock_till(p_till_id);
  if v_s.status = 'voided' then raise exception 'This sale was voided'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a short reason'; end if;
  if not public.is_manager_or_owner() and not exists (select 1 from public.sale_payments where sale_id = v_s.id and method = p_method)
     and exists (select 1 from public.sale_payments where sale_id = v_s.id) then
    raise exception 'Refund this the way it was paid. A manager or owner can choose another way.';
  end if;
  if p_method = 'account' and v_s.member_id is null then raise exception 'Only member sales can be refunded to account'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Choose what is being returned'; end if;

  if (select count(*) from jsonb_array_elements(p_lines)) <>
     (select count(distinct (e ->> 'sale_line_id')::uuid) from jsonb_array_elements(p_lines) e) then
    raise exception 'Each item can only be listed once';
  end if;

  -- Pass 1: check every line and price the refund before anything is written.
  for v_in in select * from jsonb_array_elements(p_lines) loop
    select * into v_l from public.sale_lines where id = (v_in ->> 'sale_line_id')::uuid and sale_id = v_s.id for update;
    if v_l.id is null then raise exception 'That item is not on this sale'; end if;
    v_qty := (v_in ->> 'qty')::numeric;
    if v_qty is null or v_qty <= 0 then continue; end if;
    if v_l.sell_by = 'unit' and v_qty <> trunc(v_qty) then raise exception 'Units are returned in whole numbers'; end if;
    if v_qty > v_l.qty - v_l.refunded_qty then raise exception 'Only % of % can still be returned', v_l.qty - v_l.refunded_qty, v_l.name; end if;
    v_total := v_total + private.refund_amount(v_l, v_qty);
  end loop;
  if not exists (select 1 from jsonb_array_elements(p_lines) e where coalesce((e ->> 'qty')::numeric, 0) > 0) then
    raise exception 'Choose what is being returned';
  end if;

  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.refunds (organisation_id, shop_id, till_id, sale_id, staff_id, method, amount_cents, reason, created_at)
  values (v_s.organisation_id, v_s.shop_id, v_till.id, v_s.id, v_me.id, p_method, v_total, left(trim(p_reason), 300), clock_timestamp())
  returning * into v_r;

  -- Pass 2: record the lines and put stock back (rows are already locked).
  for v_in in select * from jsonb_array_elements(p_lines) loop
    v_qty := (v_in ->> 'qty')::numeric;
    if v_qty is null or v_qty <= 0 then continue; end if;
    select * into v_l from public.sale_lines where id = (v_in ->> 'sale_line_id')::uuid;
    v_amount := private.refund_amount(v_l, v_qty);
    update public.sale_lines set refunded_qty = refunded_qty + v_qty where id = v_l.id;
    insert into public.refund_lines (refund_id, sale_line_id, qty, amount_cents, restocked)
    values (v_r.id, v_l.id, v_qty, v_amount, coalesce((v_in ->> 'restock')::boolean, true));
    if coalesce((v_in ->> 'restock')::boolean, true) then
      insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, sale_id, created_by)
      values (v_s.organisation_id, v_s.shop_id, v_l.product_id, v_l.batch_id, v_qty, 'refund', left(trim(p_reason), 200), v_s.id, v_me.id);
    end if;
  end loop;
  return v_r;
end $function$;

-- Tab payments take turns with cash-ups.
CREATE OR REPLACE FUNCTION public.pay_account(p_till_id uuid, p_member_id uuid, p_method pay_method, p_amount_cents bigint, p_note text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_me public.staff := public.current_staff(); v_t public.tills; v_m public.members; v_bal bigint; v_p public.account_payments;
begin
  v_t := private.lock_till(p_till_id);
  select * into v_m from public.members where id = p_member_id and organisation_id = v_me.organisation_id for update;
  if v_m.id is null then raise exception 'Member not found'; end if;
  if p_method not in ('cash', 'card') then raise exception 'Take a tab payment in cash or by card'; end if;
  if coalesce(p_amount_cents, 0) <= 0 then raise exception 'Enter the amount paid'; end if;
  v_bal := private.tab_balance(v_m.id);
  if v_bal <= 0 then raise exception 'This member has nothing on their tab'; end if;
  if p_amount_cents > v_bal then raise exception 'That is more than the tab (R %)', to_char(v_bal / 100.0, 'FM999999990.00'); end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.account_payments (organisation_id, shop_id, till_id, member_id, staff_id, method, amount_cents, note, created_at)
  values (v_me.organisation_id, v_t.shop_id, v_t.id, v_m.id, v_me.id, p_method, p_amount_cents, nullif(trim(p_note), ''), clock_timestamp())
  returning * into v_p;
  return jsonb_build_object('payment_id', v_p.id, 'balance_cents', v_bal - p_amount_cents);
end $function$;

-- The cash-up screen can see how much cash belongs to an earlier, already counted drawer.
CREATE OR REPLACE FUNCTION public.till_summary(p_till_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_t public.tills; v_since timestamptz;
begin
  select * into v_t from public.tills where id = p_till_id;
  if v_t.id is null or not public.can_access_shop(v_t.shop_id) then raise exception 'Till not found'; end if;
  select coalesce(max(period_end), v_t.registered_at) into v_since from public.cash_ups where till_id = v_t.id;
  return (
    with s as (select * from public.sales where till_id = v_t.id and created_at > v_since and status = 'completed'),
         p as (select sp.* from public.sale_payments sp join s on s.id = sp.sale_id),
         r as (select * from public.refunds where till_id = v_t.id and created_at > v_since),
         t as (select * from public.account_payments where till_id = v_t.id and created_at > v_since)
    select jsonb_build_object(
      'till_id', v_t.id, 'till_name', v_t.name, 'since', v_since,
      'sales_count', (select count(*) from s),
      'sales_cents', (select coalesce(sum(total_cents), 0) from s),
      'vat_cents', (select coalesce(sum(vat_cents), 0) from s),
      'cash_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'cash') + (select coalesce(sum(amount_cents), 0) from t where method = 'cash'),
      'card_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'card') + (select coalesce(sum(amount_cents), 0) from t where method = 'card'),
      'account_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'account'),
      'late_cash_cents', (select coalesce(sum(p.amount_cents), 0) from p join s on s.id = p.sale_id where p.method = 'cash' and 'after_cash_up' = any(s.offline_flags)),
      'tab_cash_cents', (select coalesce(sum(amount_cents), 0) from t where method = 'cash'),
      'tab_card_cents', (select coalesce(sum(amount_cents), 0) from t where method = 'card'),
      'tab_payments', (select count(*) from t),
      'cash_refunds_cents', (select coalesce(sum(amount_cents), 0) from r where method = 'cash'),
      'refunds_cents', (select coalesce(sum(amount_cents), 0) from r),
      'voids_count', (select count(*) from public.sales where till_id = v_t.id and voided_at > v_since),
      'last_sale_at', (select max(created_at) from s))
  );
end $function$;

-- p_since is the start of the period the person counted. If someone else cashed up meanwhile, the old figures are refused.
-- It is required: a page from before this update is asked to reload instead of saving figures nobody can check.
CREATE OR REPLACE FUNCTION public.cash_up_till(p_till_id uuid, p_float_cents bigint, p_counted_cash_cents bigint, p_card_counted_cents bigint, p_account_counted_cents bigint, p_notes text, p_since timestamptz)
 RETURNS cash_ups
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_me public.staff := public.current_staff(); v_t public.tills; v_sum jsonb; v_c public.cash_ups; v_expected bigint; v_card bigint; v_acc bigint;
        v_card_sys bigint; v_acc_sys bigint;
begin
  select * into v_t from public.tills where id = p_till_id for update;
  if v_t.id is null or not public.can_access_shop(v_t.shop_id) or not public.session_ok() then raise exception 'Till not found'; end if;
  if coalesce(p_counted_cash_cents, -1) < 0 then raise exception 'Enter the cash counted in the drawer'; end if;
  v_sum := public.till_summary(v_t.id);
  if p_since is null then raise exception 'This page is out of date. Reload it, then count again.'; end if;
  if p_since <> (v_sum ->> 'since')::timestamptz then
    raise exception 'This till was cashed up while you were counting. The figures are updated: check them and count again.';
  end if;
  v_card_sys := (v_sum ->> 'card_cents')::bigint; v_acc_sys := (v_sum ->> 'account_cents')::bigint;
  -- Left blank is fine only when the system has nothing there either.
  v_card := coalesce(p_card_counted_cents, case when v_card_sys = 0 then 0 end);
  v_acc := coalesce(p_account_counted_cents, case when v_acc_sys = 0 then 0 end);
  if v_card is null or v_card < 0 then raise exception 'Enter the total from the card machine (Yoco batch)'; end if;
  if v_acc is null or v_acc < 0 then raise exception 'Enter the on-account total you counted'; end if;
  v_expected := coalesce(p_float_cents, 0) + (v_sum ->> 'cash_cents')::bigint - (v_sum ->> 'cash_refunds_cents')::bigint;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.cash_ups (organisation_id, shop_id, till_id, staff_id, period_start, period_end, float_cents, expected_cash_cents, counted_cash_cents,
                               variance_cents, card_cents, account_cents, sales_count, sales_cents, refunds_cents, notes,
                               card_counted_cents, account_counted_cents, card_variance_cents, account_variance_cents)
  values (v_me.organisation_id, v_t.shop_id, v_t.id, v_me.id, (v_sum ->> 'since')::timestamptz, clock_timestamp(), coalesce(p_float_cents, 0), v_expected,
          p_counted_cash_cents, p_counted_cash_cents - v_expected, v_card_sys, v_acc_sys,
          (v_sum ->> 'sales_count')::int, (v_sum ->> 'sales_cents')::bigint, (v_sum ->> 'refunds_cents')::bigint, nullif(trim(p_notes), ''),
          v_card, v_acc, v_card - v_card_sys, v_acc - v_acc_sys)
  returning * into v_c;
  return v_c;
end $function$;

-- The two older forms stay only to give a page from before this update that message.
create or replace function public.cash_up_till(p_till_id uuid, p_float_cents bigint, p_counted_cash_cents bigint, p_card_counted_cents bigint, p_account_counted_cents bigint, p_notes text)
returns public.cash_ups language sql security definer set search_path = public
as $$ select * from public.cash_up_till(p_till_id, p_float_cents, p_counted_cash_cents, p_card_counted_cents, p_account_counted_cents, p_notes, null::timestamptz) $$;
revoke all on function public.cash_up_till(uuid, bigint, bigint, bigint, bigint, text, timestamptz) from public, anon;
grant execute on function public.cash_up_till(uuid, bigint, bigint, bigint, bigint, text, timestamptz) to authenticated;

-- Every budtender sign-in belongs to one PIN entry on one paired till. Each right PIN gets its own entry number; the
-- sign-in that follows claims it, once, and only that session works. A later PIN entry anywhere replaces it, so an old
-- tablet that is still open, a slow sign-in that was overtaken, or the device a till was paired to before all stop.
alter table public.staff_till_binding add column if not exists entry_id uuid, add column if not exists session_id uuid;

create or replace function public.claim_pin_session(p_entry uuid) returns boolean
language plpgsql security definer set search_path = ''
as $$
declare v_session uuid := nullif(auth.jwt() ->> 'session_id', '')::uuid;
begin
  if v_session is null or p_entry is null then return false; end if;
  update public.staff_till_binding b set session_id = v_session
    from public.staff s
   where s.id = b.staff_id and s.user_id = auth.uid() and s.active
     and b.entry_id = p_entry and (b.session_id is null or b.session_id = v_session)
     and exists (select 1 from auth.sessions a where a.id = v_session and a.user_id = auth.uid());   -- not signed out already
  return found;
end $$;
revoke all on function public.claim_pin_session(uuid) from public, anon;
grant execute on function public.claim_pin_session(uuid) to authenticated;

CREATE OR REPLACE FUNCTION public.session_ok()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1 from public.staff s join public.organisations o on o.id = s.organisation_id
    where s.user_id = auth.uid() and s.active
      and (
        (s.role = 'budtender' and exists (
           select 1 from public.staff_till_binding b join public.tills t on t.id = b.till_id
              join auth.sessions a on a.id = b.session_id and a.user_id = s.user_id   -- signed out: gone at once
            where b.staff_id = s.id and b.session_id::text = auth.jwt() ->> 'session_id'
              and t.revoked_at is null and t.shop_id = s.shop_id))
        or (s.role <> 'budtender' and (coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2' or not o.mfa_required))
      )
  )
$function$;

-- A PIN sign-in waits for an unpair, move or removal of the same till, then checks what is true after it.
drop function public.pin_login_check(text, text, uuid, text);
CREATE FUNCTION public.pin_login_check(p_staff_code text, p_pin text, p_till_id uuid, p_till_secret text)
 RETURNS TABLE(ok boolean, login_email text, message text, entry uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions'
AS $function$
declare v_entry uuid := gen_random_uuid(); v_till public.tills; v_staff public.staff; v_pin public.staff_pins;
begin
  perform 1 from public.tills where id = p_till_id for update;
  select t.* into v_till from public.tills t join public.till_secrets ts on ts.till_id = t.id
  where t.id = p_till_id and t.revoked_at is null
    and ts.secret_hash = encode(extensions.digest(coalesce(p_till_secret, ''), 'sha256'), 'hex');
  if v_till.id is null then
    return query select false, null::text, 'This device is not a registered till', null::uuid;
    return;
  end if;

  -- A suspended licence closes the tills (owners and managers can still sign in to view and export).
  if not private.licence_ok((select organisation_id from public.shops where id = v_till.shop_id)) then
    return query select false, null::text, 'This shop''s CannaPOS licence is suspended. Ask your manager.', null::uuid;
    return;
  end if;

  select * into v_staff from public.staff where staff_code = upper(trim(p_staff_code)) and active;
  if v_staff.id is null or v_staff.role <> 'budtender' or v_staff.shop_id <> v_till.shop_id then
    return query select false, null::text, 'Staff ID or PIN is wrong', null::uuid;
    return;
  end if;

  select * into v_pin from public.staff_pins where staff_id = v_staff.id for update;
  if v_pin.staff_id is null then
    return query select false, null::text, 'No PIN set. Ask a manager', null::uuid;
    return;
  end if;
  if v_pin.locked_until is not null and v_pin.locked_until > now() then
    return query select false, null::text, 'Too many wrong PINs. Try again in 15 minutes or ask a manager', null::uuid;
    return;
  end if;
  -- A finished lock starts a fresh window of 5 tries.
  if v_pin.locked_until is not null then
    update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = v_staff.id;
    v_pin.failed_attempts := 0;
  end if;

  if v_pin.pin_hash = extensions.crypt(p_pin, v_pin.pin_hash) then
    update public.staff_pins set failed_attempts = 0, locked_until = null where staff_id = v_staff.id;
    update public.tills set last_seen_at = now() where id = v_till.id;
    insert into public.staff_till_binding (staff_id, till_id, entry_id) values (v_staff.id, v_till.id, v_entry)
      on conflict (staff_id) do update set till_id = excluded.till_id, bound_at = clock_timestamp(),
        entry_id = excluded.entry_id, session_id = null;
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, after)
    values (v_staff.organisation_id, v_till.shop_id, v_staff.id, 'PIN_ACCEPTED', jsonb_build_object('till_id', v_till.id));
    return query select true, (select email from auth.users where id = v_staff.user_id)::text, 'ok', v_entry;
  else
    update public.staff_pins
      set failed_attempts = v_pin.failed_attempts + 1,
          locked_until = case when v_pin.failed_attempts + 1 >= 5 then now() + interval '15 minutes' end
      where staff_id = v_staff.id;
    insert into public.audit_log (organisation_id, shop_id, actor_staff_id, action, after)
    values (v_staff.organisation_id, v_till.shop_id, v_staff.id, 'PIN_FAILED', jsonb_build_object('till_id', v_till.id));
    return query select false, null::text, 'Staff ID or PIN is wrong', null::uuid;
  end if;
end $function$;
revoke all on function public.pin_login_check(text, text, uuid, text) from public, anon, authenticated;
grant execute on function public.pin_login_check(text, text, uuid, text) to service_role;

-- Hardware settings wait for a move of the same till.
CREATE OR REPLACE FUNCTION public.set_till_hardware(p_till_id uuid, p_config jsonb)
 RETURNS tills
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v public.tills := private.till_guard(p_till_id); k text;
begin
  if v.revoked_at is not null then raise exception 'Till not found'; end if;
  if jsonb_typeof(p_config) <> 'object' then raise exception 'Bad hardware settings'; end if;
  for k in select jsonb_object_keys(p_config) loop
    if k not in ('scanner', 'scale', 'receipt', 'drawer', 'label', 'card', 'display') then raise exception 'Unknown hardware: %', k; end if;
    if jsonb_typeof(p_config -> k) <> 'object' then raise exception 'Bad hardware settings for %', k; end if;
  end loop;
  perform set_config('app.actor_staff_id', (public.current_staff()).id::text, true);
  update public.tills set hardware = p_config where id = p_till_id returning * into v;
  return v;
end $function$;

-- A till can't come back in a shop that was closed.
CREATE OR REPLACE FUNCTION public.restore_till(p_till_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v public.tills := private.till_guard(p_till_id);
begin
  if exists (select 1 from public.shops where id = v.shop_id and archived_at is not null) then
    raise exception 'This till''s shop is closed. Reopen the shop first.';
  end if;
  delete from public.till_secrets where till_id = v.id;
  delete from public.staff_till_binding where till_id = v.id;
  update public.tills set revoked_at = null, revoked_by = null, paired_at = null where id = v.id;
end $function$;

-- Imported members meet the same age rule as everyone else when their ID is checked.
CREATE OR REPLACE FUNCTION public.confirm_member_id(p_member_id uuid, p_id_type text, p_id_number text, p_id_country text, p_consent_version text, p_marketing_opt_in boolean)
 RETURNS members
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me public.staff := public.current_staff(); v_m public.members; v_i public.member_identity;
  v_num text := upper(regexp_replace(coalesce(p_id_number, ''), '[\s-]', '', 'g')); v_hash text; v_dob date;
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into v_m from public.members where id = p_member_id and organisation_id = v_me.organisation_id for update;
  if v_m.id is null or not public.can_access_shop(v_m.home_shop_id) then raise exception 'Member not found'; end if;
  if not v_m.id_check_due then raise exception 'This member''s ID was checked already'; end if;
  if coalesce(trim(p_consent_version), '') = '' then raise exception 'The member must accept the privacy notice'; end if;
  if p_id_type = 'sa_id' then
    v_dob := public.sa_id_birth_date(v_num);
    if v_dob is null then raise exception 'That SA ID number is not valid. Check the 13 digits.'; end if;
  elsif p_id_type = 'passport' then
    if v_num !~ '^[A-Z0-9]{6,12}$' then raise exception 'Enter the passport number as printed (6 to 12 letters or digits)'; end if;
  else raise exception 'Choose SA ID or passport'; end if;
  if coalesce(v_dob, v_m.date_of_birth) > (current_date - make_interval(years => (private.org_settings(v_me.organisation_id) ->> 'min_age')::int))::date then
    raise exception 'Members must be % or older', private.org_settings(v_me.organisation_id) ->> 'min_age';
  end if;
  v_hash := private.id_hash(v_me.organisation_id, p_id_type, v_num);
  perform set_config('app.actor_staff_id', v_me.id::text, true);

  select * into v_i from public.member_identity where member_id = v_m.id;
  if v_i.member_id is not null then
    if v_i.id_number_hash <> v_hash then raise exception 'That ID number doesn''t match the one on file. Check the ID document.'; end if;
  else
    perform pg_advisory_xact_lock(hashtextextended(v_hash, 0));
    if exists (select 1 from public.member_identity where organisation_id = v_me.organisation_id and id_number_hash = v_hash) then
      raise exception 'This ID number belongs to another member. Search for them instead.';
    end if;
    if v_dob is not null and v_dob <> v_m.date_of_birth then
      update public.members set date_of_birth = v_dob where id = v_m.id;
    end if;
    insert into public.member_identity (member_id, organisation_id, id_type, id_number_enc, id_number_hash, id_last4, id_country, verified_by, verified_at)
    values (v_m.id, v_me.organisation_id, p_id_type, extensions.pgp_sym_encrypt(v_num, private.vault_secret('member_id_key')),
            v_hash, right(v_num, 4), case when p_id_type = 'passport' then nullif(trim(coalesce(p_id_country, '')), '') end, v_me.id, now());
  end if;
  update public.member_identity set verified_by = v_me.id, verified_at = now() where member_id = v_m.id;
  insert into public.member_consents (member_id, organisation_id, version, popia_consent, marketing_opt_in, recorded_by)
  values (v_m.id, v_me.organisation_id, trim(p_consent_version), true, coalesce(p_marketing_opt_in, false), v_me.id);
  update public.members set id_check_due = false where id = v_m.id returning * into v_m;
  perform public.log_event('member.id_checked', v_m.home_shop_id, jsonb_build_object('member_id', v_m.id, 'member_no', v_m.member_no));
  return v_m;
end $function$;

-- Bringing a member back starts their quiet period again, so the nightly clean-up doesn't archive them the next night.
CREATE OR REPLACE FUNCTION private.run_member_retention()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_archived int; v_queued int;
begin
  update public.members m set status = 'archived', archived_at = now(), status_changed_at = now()
   where m.status in ('active', 'suspended')
     and greatest(coalesce(m.last_visit_at, m.approved_at, m.created_at), case when m.status = 'active' then m.status_changed_at end)
         < now() - make_interval(months => (private.org_settings(m.organisation_id) ->> 'archive_after_months')::int);
  get diagnostics v_archived = row_count;

  insert into public.retention_queue (path, member_id, kind)
  select x.path, x.member_id, x.kind from (
    select i.id_photo_path as path, m.id as member_id, 'id_photo' as kind, m.status, m.status_changed_at, m.organisation_id
      from public.members m join public.member_identity i on i.member_id = m.id
    union all
    select i.selfie_path, m.id, 'selfie', m.status, m.status_changed_at, m.organisation_id
      from public.members m join public.member_identity i on i.member_id = m.id
    union all
    select c.signature_path, m.id, 'signature', m.status, m.status_changed_at, m.organisation_id
      from public.members m join public.member_consents c on c.member_id = m.id
  ) x
  where x.path is not null and x.status in ('archived', 'declined')
    and x.status_changed_at < now() - make_interval(years => (private.org_settings(x.organisation_id) ->> 'delete_ids_after_years')::int)
  on conflict (path) do nothing;
  get diagnostics v_queued = row_count;
  return jsonb_build_object('archived', v_archived, 'files_queued', v_queued);
end $function$;

-- System check, batch A (24 Dec 2026)
-- 1. create_sale locks the stock it sells before counting it, so two tills can never sell the same last item.
-- 2. A manager can send offline sales left behind by a budtender who no longer signs in; the seller and the till
--    (drawer) it was made on stay on the sale.
-- 3. The receipt says how much of each line was already refunded; market orders round per line, like the cart.
-- References the till gave up on after a dropped connection: a first try that arrives late is refused.
create table private.cancelled_sales (
  ref              uuid not null,
  till_id          uuid not null references public.tills(id) on delete cascade,
  organisation_id  uuid not null references public.organisations(id) on delete cascade,
  created_at       timestamptz not null default now(),
  primary key (ref, till_id) -- a till can only close its own references, never another till's or business's
);
create index cancelled_sales_till_idx on private.cancelled_sales (till_id);
create index cancelled_sales_org_idx on private.cancelled_sales (organisation_id);
alter table private.cancelled_sales enable row level security;
revoke all on private.cancelled_sales from public, anon, authenticated;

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
  v_lead := public.is_manager_or_owner();
  -- A manager may send offline sales made on an earlier till of this device. The money went into that till's drawer, so
  -- the sale stays on that till. A removed till can't be cashed up any more: its sales count on the till sending them.
  if v_offline_at is not null and v_lead and nullif(p ->> 'sold_till', '') is not null then
    select t.* into v_from from public.tills t join public.shops s on s.id = t.shop_id
     where t.id = (p ->> 'sold_till')::uuid and s.organisation_id = v_me.organisation_id;
    if v_from.id is not null and v_from.shop_id <> v_till.shop_id then
      raise exception 'This sale was made at another shop. Send it from a till there.';
    end if;
    if v_from.id is not null and v_from.revoked_at is null then v_till := v_from; end if;
  end if;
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

  -- The same sale sent twice (e.g. a retry after a dropped connection) is only recorded once.
  perform pg_advisory_xact_lock(hashtextextended(v_ref::text, 0));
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
  insert into public.sales (organisation_id, shop_id, till_id, staff_id, member_id, sale_no, client_ref, total_cents, vat_cents, offline_at)
  values (v_me.organisation_id, v_shop.id, v_till.id, v_seller, v_member.id,
          v_shop.code || '-' || to_char(coalesce(v_offline_at, now()) at time zone v_shop.timezone, 'YYMMDD') || '-' || private.seq_no(nextval('public.sale_no_seq')),
          v_ref, 0, 0, v_offline_at)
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


-- The receipt now also says what was really paid back per line, so the refund screen shows the exact amount.
create or replace function public.sale_receipt(p_sale_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_s public.sales;
begin
  select * into v_s from public.sales where id = p_sale_id;
  if v_s.id is null or not public.can_access_shop(v_s.shop_id) then raise exception 'Sale not found'; end if;
  return to_jsonb(v_s) || jsonb_build_object(
    'business', (select name from public.organisations where id = v_s.organisation_id),
    'shop', (select jsonb_build_object('name', name, 'address', address, 'vat_number', vat_number, 'timezone', timezone, 'phone', phone, 'legal_name', legal_name) from public.shops where id = v_s.shop_id),
    'till_name', (select name from public.tills where id = v_s.till_id),
    'staff_name', (select full_name from public.staff where id = v_s.staff_id),
    'voided_by_name', (select full_name from public.staff where id = v_s.voided_by),
    'member', (select jsonb_build_object('member_no', member_no, 'name', first_name || ' ' || last_name) from public.members where id = v_s.member_id),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'product_id', l.product_id, 'name', l.name, 'sell_by', l.sell_by, 'qty', l.qty,
                         'unit_price_cents', l.unit_price_cents, 'line_cents', l.line_cents, 'vat_rate', l.vat_rate, 'refunded_qty', l.refunded_qty,
                         'refunded_cents', (select coalesce(sum(rl.amount_cents), 0) from public.refund_lines rl where rl.sale_line_id = l.id),
                         'batch_code', b.batch_code) order by l.name, b.batch_code)
                       from public.sale_lines l join public.stock_batches b on b.id = l.batch_id where l.sale_id = v_s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'amount_cents', amount_cents, 'tendered_cents', tendered_cents))
                          from public.sale_payments where sale_id = v_s.id), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('amount_cents', r.amount_cents, 'method', r.method, 'reason', r.reason, 'created_at', r.created_at,
                          'staff_name', (select full_name from public.staff where id = r.staff_id)) order by r.created_at)
                         from public.refunds r where r.sale_id = v_s.id), '[]'::jsonb)
  );
end $$;

-- Each line is rounded to a whole cent, like the cart and the order itself.
create or replace function public.market_place_order(p_shop_id uuid, p_items jsonb, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := private.require_lead();
  v_it jsonb; l public.market_listings; s public.market_suppliers;
  v_sup uuid; v_lines jsonb; v_total numeric; v_qty numeric; v_po public.purchase_orders; v_out jsonb := '[]'::jsonb;
  v_shop_supplier uuid; v_product uuid;
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then raise exception 'Your cart is empty'; end if;
  if jsonb_array_length(p_items) > 200 then raise exception 'Too many items in one cart'; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  if exists (select 1 from jsonb_array_elements(p_items) i where not exists (select 1 from public.market_listings ml where ml.id = (i ->> 'listing_id')::uuid)) then
    raise exception 'Something in your cart is no longer on the market';
  end if;

  for v_sup in select distinct ml.supplier_id from jsonb_array_elements(p_items) i join public.market_listings ml on ml.id = (i ->> 'listing_id')::uuid loop
    select * into s from public.market_suppliers where id = v_sup;
    if s.status <> 'approved' then raise exception '% is not taking orders right now', s.trading_name; end if;
    v_shop_supplier := private.market_shop_supplier(v_me.organisation_id, s);
    v_lines := '[]'::jsonb; v_total := 0;
    for v_it in select i from jsonb_array_elements(p_items) i join public.market_listings ml on ml.id = (i ->> 'listing_id')::uuid where ml.supplier_id = v_sup loop
      select * into l from public.market_listings where id = (v_it ->> 'listing_id')::uuid;
      v_qty := coalesce((v_it ->> 'qty')::numeric, 0);
      if l.status <> 'live' then raise exception '% is no longer on the market', l.name; end if;
      if v_qty < l.min_qty then raise exception 'The smallest order of % is %', l.name, l.min_qty; end if;
      if mod((v_qty - l.min_qty) * 1000, l.step_qty * 1000) <> 0 then
        raise exception '% is sold in steps of %', l.name, l.step_qty;
      end if;
      perform private.check_qty(l.sell_by, v_qty);
      if v_qty > l.qty_available then raise exception 'Only % of % left', l.qty_available, l.name; end if;
      v_product := private.market_shop_product(v_me.organisation_id, v_me.id, l, s.trading_name);
      v_lines := v_lines || jsonb_build_object('product_id', v_product, 'qty', v_qty, 'cost_cents', l.price_cents, 'listing_id', l.id);
      v_total := v_total + round(v_qty * l.price_cents);
    end loop;
    if v_total < s.min_order_cents then
      raise exception '% has a minimum order of R%', s.trading_name, to_char(s.min_order_cents / 100.0, 'FM999G999G990D00');
    end if;
    v_po := public.save_po(null, p_shop_id, v_shop_supplier, coalesce(nullif(trim(p_note), ''), 'KingFisher Market order'), null, v_lines);
    v_po := public.set_po_status(v_po.id, 'send');
    update public.purchase_order_lines pl set listing_id = (x ->> 'listing_id')::uuid
      from jsonb_array_elements(v_lines) x where pl.po_id = v_po.id and pl.product_id = (x ->> 'product_id')::uuid;
    update public.purchase_orders set market_supplier_id = s.id, market_status = 'placed' where id = v_po.id returning * into v_po;
    v_out := v_out || jsonb_build_object('po_id', v_po.id, 'po_no', v_po.po_no, 'supplier', s.trading_name, 'total_cents', round(v_total));
  end loop;
  if jsonb_array_length(v_out) = 0 then raise exception 'Nothing in your cart is on the market any more'; end if;
  return v_out;
end $$;

-- The connection dropped while a sale was being sent: did it get through? Waits for a sale that is still being saved
-- (same lock as create_sale). If there is none, the reference is closed, so "no" stays "no" and the till can safely take
-- the payment again.
create or replace function public.settle_sale(p_till_id uuid, p_ref uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_till public.tills; v_me public.staff := public.current_staff(); v_s public.sales;
begin
  v_till := private.check_till(p_till_id);
  if p_ref is null then raise exception 'Missing sale reference'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_ref::text, 0));
  select * into v_s from public.sales where client_ref = p_ref;
  if v_s.id is not null then
    if v_s.till_id <> v_till.id then raise exception 'This sale reference was already used. Start the sale again.'; end if;
    return jsonb_build_object('id', v_s.id, 'sale_no', v_s.sale_no, 'total_cents', v_s.total_cents, 'change_cents', v_s.change_cents);
  end if;
  insert into private.cancelled_sales (ref, till_id, organisation_id) values (p_ref, v_till.id, v_me.organisation_id) on conflict do nothing;
  return null;
end $$;
revoke all on function public.settle_sale(uuid, uuid) from public, anon;
grant execute on function public.settle_sale(uuid, uuid) to authenticated;

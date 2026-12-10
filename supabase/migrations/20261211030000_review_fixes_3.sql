-- Second round of CodeRabbit fixes (checkout).

-- Sale numbers keep every digit once the counter passes 99999.
create or replace function private.seq_no(n bigint) returns text language sql immutable set search_path = '' as $$
  select lpad(n::text, greatest(5, length(n::text)), '0')
$$;
revoke all on function private.seq_no(bigint) from public, anon, authenticated;

-- A return of the last tiny bit of a line can be worth R0.00 once its value is fully refunded.
alter table public.refunds drop constraint if exists refunds_amount_cents_check;
alter table public.refunds add constraint refunds_amount_cents_check check (amount_cents >= 0);

-- What a part-return is worth: the rounded value of everything returned so far, less what was already refunded.
-- Never negative, and the last of a line always settles to exactly what was paid.
create or replace function private.refund_amount(l public.sale_lines, q numeric)
returns bigint language sql stable set search_path = public
as $$
  select greatest(0,
           case when l.refunded_qty + q >= l.qty then l.line_cents
                else round(l.line_cents * (l.refunded_qty + q) / l.qty)::bigint end
           - coalesce((select sum(rl.amount_cents) from public.refund_lines rl where rl.sale_line_id = l.id), 0)::bigint)
$$;
revoke all on function private.refund_amount(public.sale_lines, numeric) from public, anon, authenticated;

create or replace function public.create_sale(p jsonb)
returns public.sales
language plpgsql security definer set search_path = public
as $$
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
begin
  v_till := private.check_till((p ->> 'till_id')::uuid);
  select * into v_shop from public.shops where id = v_till.shop_id;
  if v_ref is null then raise exception 'Missing sale reference'; end if;

  -- The same sale sent twice (e.g. a retry after a dropped connection) is only recorded once.
  perform pg_advisory_xact_lock(hashtextextended(v_ref::text, 0));
  select * into v_existing from public.sales where client_ref = v_ref;
  if v_existing.id is not null then
    -- Only the same till may pick up its own earlier sale; anything else is a clash, and reveals nothing.
    if v_existing.till_id <> v_till.id or v_existing.organisation_id <> v_me.organisation_id then
      raise exception 'This sale reference was already used. Start the sale again.';
    end if;
    return v_existing;
  end if;

  if coalesce(jsonb_typeof(p -> 'lines'), '') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then raise exception 'The cart is empty'; end if;
  if jsonb_array_length(p -> 'lines') > 100 then raise exception 'Too many lines in one sale'; end if;

  if nullif(p ->> 'member_id', '') is not null then
    select * into v_member from public.members where id = (p ->> 'member_id')::uuid and organisation_id = v_me.organisation_id for update;
    if v_member.id is null then raise exception 'Member not found'; end if;
    if v_member.status <> 'active' then raise exception 'This member is % and cannot buy right now', v_member.status; end if;
  end if;

  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.sales (organisation_id, shop_id, till_id, staff_id, member_id, sale_no, client_ref, total_cents, vat_cents)
  values (v_me.organisation_id, v_shop.id, v_till.id, v_me.id, v_member.id,
          v_shop.code || '-' || to_char(now() at time zone v_shop.timezone, 'YYMMDD') || '-' || private.seq_no(nextval('public.sale_no_seq')),
          v_ref, 0, 0)
  returning * into v_sale;

  for v_line in select * from jsonb_array_elements(p -> 'lines') loop
    select * into v_prod from public.products
     where id = (v_line ->> 'product_id')::uuid and organisation_id = v_me.organisation_id and archived_at is null and active;
    if v_prod.id is null then raise exception 'A product in the cart is no longer for sale'; end if;
    v_qty := (v_line ->> 'qty')::numeric;
    if v_qty is null or v_qty <= 0 then raise exception 'Enter a quantity for %', v_prod.name; end if;
    if v_prod.sell_by = 'unit' and v_qty <> trunc(v_qty) then raise exception '% is sold in whole units', v_prod.name; end if;
    if v_prod.sell_by = 'gram' then v_qty := round(v_qty, 2); end if;
    if v_prod.counts_to_limit then v_needs_member := true; end if;

    -- Take stock from the oldest batches first.
    select coalesce(sum(q), 0) into v_avail from (
      select (select coalesce(sum(qty_delta), 0) from public.stock_moves m where m.batch_id = b.id) q
        from public.stock_batches b where b.shop_id = v_shop.id and b.product_id = v_prod.id) x where q > 0;
    if v_avail < v_qty then
      raise exception 'Only % of % in stock', case when v_prod.sell_by = 'gram' then v_avail || ' g' else v_avail::int::text end, v_prod.name;
    end if;

    -- Price the whole line once (as the till shows it), then split those cents over the batches it comes from.
    v_line_total := round(v_qty * v_prod.price_cents);
    v_line_alloc := 0;
    v_left := v_qty;
    for v_batch in
      select b.id, b.batch_code, (select coalesce(sum(qty_delta), 0) from public.stock_moves m where m.batch_id = b.id) as on_hand
        from public.stock_batches b
       where b.shop_id = v_shop.id and b.product_id = v_prod.id
       order by b.expiry_date nulls last, b.received_at
       for update of b
    loop
      exit when v_left <= 0;
      continue when v_batch.on_hand <= 0;
      v_take := least(v_left, v_batch.on_hand);
      v_line_cents := case when v_left - v_take <= 0 then v_line_total - v_line_alloc else round(v_take * v_prod.price_cents) end;
      v_line_alloc := v_line_alloc + v_line_cents;
      v_line_vat := round(v_line_cents * v_prod.vat_rate / (100 + v_prod.vat_rate));
      v_grams := case when not v_prod.counts_to_limit then 0
                      when v_prod.sell_by = 'gram' then v_take
                      else v_take * coalesce(v_prod.grams_per_unit, 0) end;
      insert into public.sale_lines (sale_id, product_id, batch_id, name, sell_by, qty, unit_price_cents, line_cents, vat_rate, vat_cents, limit_grams)
      values (v_sale.id, v_prod.id, v_batch.id, v_prod.name || coalesce(' (' || v_prod.size_label || ')', ''), v_prod.sell_by,
              v_take, v_prod.price_cents, v_line_cents, v_prod.vat_rate, v_line_vat, v_grams);
      insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, sale_id, created_by)
      values (v_me.organisation_id, v_shop.id, v_prod.id, v_batch.id, -v_take, 'sale', v_sale.id, v_me.id);
      v_total := v_total + v_line_cents;
      v_vat := v_vat + v_line_vat;
      v_limit_g := v_limit_g + v_grams;
      v_left := v_left - v_take;
    end loop;
  end loop;

  if v_needs_member and v_member.id is null then raise exception 'Choose the member first: this sale has products that need a member'; end if;

  -- Member limits (only when set on the member). The allowance already counts this sale's lines.
  if v_member.id is not null and v_limit_g > 0 then
    v_allow := public.member_allowance(v_member.id);
    if (v_allow ->> 'daily_limit_g') is not null and (v_allow ->> 'today_g')::numeric > (v_allow ->> 'daily_limit_g')::numeric then
      raise exception 'Over the daily limit: % g left today',
        greatest((v_allow ->> 'daily_limit_g')::numeric - (v_allow ->> 'today_g')::numeric + v_limit_g, 0);
    end if;
    if (v_allow ->> 'monthly_limit_g') is not null and (v_allow ->> 'month_g')::numeric > (v_allow ->> 'monthly_limit_g')::numeric then
      raise exception 'Over the monthly limit: % g left this month',
        greatest((v_allow ->> 'monthly_limit_g')::numeric - (v_allow ->> 'month_g')::numeric + v_limit_g, 0);
    end if;
  end if;

  -- Payments: must cover the total exactly; cash may be over-tendered (change).
  if coalesce(jsonb_typeof(p -> 'payments'), '') <> 'array' then raise exception 'Choose how the member is paying'; end if;
  if jsonb_array_length(p -> 'payments') = 0 and v_total > 0 then raise exception 'Choose how the member is paying'; end if;
  for v_pay in select * from jsonb_array_elements(p -> 'payments') loop
    if (v_pay ->> 'method') not in ('cash', 'card', 'account') then raise exception 'Unknown payment method'; end if;
    if coalesce((v_pay ->> 'amount_cents')::bigint, 0) <= 0 then raise exception 'Each payment needs an amount'; end if;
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

  update public.sales set total_cents = v_total, vat_cents = v_vat, change_cents = v_change, limit_grams = v_limit_g
   where id = v_sale.id returning * into v_sale;
  if v_member.id is not null then update public.members set last_visit_at = now() where id = v_member.id; end if;
  return v_sale;
end $$;

create or replace function public.void_sale(p_sale_id uuid, p_reason text)
returns public.sales
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_s public.sales; v_l record;
begin
  select * into v_s from public.sales where id = p_sale_id for update;
  if v_s.id is null or not public.can_access_shop(v_s.shop_id) or not public.session_ok() then raise exception 'Sale not found'; end if;
  if v_s.status = 'voided' then raise exception 'This sale is already voided'; end if;
  -- Same lock as cash-up, so a void and a cash-up on one till never overlap.
  perform 1 from public.tills where id = v_s.till_id for update;
  if exists (select 1 from public.refunds where sale_id = v_s.id) then raise exception 'Part of this sale was refunded already. Refund the rest instead.'; end if;
  if exists (select 1 from public.cash_ups where till_id = v_s.till_id and period_end >= v_s.created_at) then
    raise exception 'This till was cashed up after the sale. Use a refund instead.';
  end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a short reason'; end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  for v_l in select * from public.sale_lines where sale_id = v_s.id loop
    insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, sale_id, created_by)
    values (v_s.organisation_id, v_s.shop_id, v_l.product_id, v_l.batch_id, v_l.qty, 'refund', 'Void: ' || left(trim(p_reason), 200), v_s.id, v_me.id);
  end loop;
  update public.sales set status = 'voided', voided_at = now(), voided_by = v_me.id, void_reason = left(trim(p_reason), 300)
   where id = v_s.id returning * into v_s;
  return v_s;
end $$;

create or replace function public.refund_sale(p_sale_id uuid, p_till_id uuid, p_lines jsonb, p_method public.pay_method, p_reason text)
returns public.refunds
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := public.current_staff(); v_till public.tills; v_s public.sales; v_r public.refunds;
  v_in jsonb; v_l public.sale_lines; v_qty numeric; v_amount bigint; v_total bigint := 0;
begin
  v_till := private.check_till(p_till_id);
  select * into v_s from public.sales where id = p_sale_id for update;
  if v_s.id is null or v_s.shop_id <> v_till.shop_id then raise exception 'Sale not found at this shop'; end if;
  if v_s.status = 'voided' then raise exception 'This sale was voided'; end if;
  if length(trim(coalesce(p_reason, ''))) < 3 then raise exception 'Give a short reason'; end if;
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
  insert into public.refunds (organisation_id, shop_id, till_id, sale_id, staff_id, method, amount_cents, reason)
  values (v_s.organisation_id, v_s.shop_id, v_till.id, v_s.id, v_me.id, p_method, v_total, left(trim(p_reason), 300))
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
end $$;

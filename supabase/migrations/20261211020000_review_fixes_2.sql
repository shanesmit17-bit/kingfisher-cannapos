-- Fixes from the CodeRabbit review of Stages 3 and 4.

-- Quantities: whole numbers for unit products, at most 3 decimals for everything (the ledger keeps 3).
create or replace function private.check_qty(p_sell_by public.sell_by, p_qty numeric) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if p_sell_by = 'unit' and p_qty <> trunc(p_qty) then raise exception 'Unit products are counted in whole numbers'; end if;
  if p_qty <> round(p_qty, 3) then raise exception 'Use at most 3 decimals'; end if;
end $$;
revoke all on function private.check_qty(public.sell_by, numeric) from public, anon, authenticated;

-- A unit product that counts towards member limits must say how many grams one unit is,
-- otherwise it would count as 0 g and slip past the limit.
create or replace function private.products_limit_grams() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.sell_by = 'unit' and new.counts_to_limit and coalesce(new.grams_per_unit, 0) <= 0 then
    raise exception 'Enter the grams per unit so % counts correctly towards member limits', new.name;
  end if;
  return new;
end $$;
revoke all on function private.products_limit_grams() from public, anon, authenticated;
create trigger products_limit_grams before insert or update on public.products
  for each row execute function private.products_limit_grams();

create or replace function public.receive_stock(p_shop_id uuid, p_product_id uuid, p_supplier_id uuid, p_batch_code text,
                                                p_qty numeric, p_cost_cents bigint, p_expiry date, p_note text)
returns public.stock_batches
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v_p public.products; v_b public.stock_batches;
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  select * into v_p from public.products where id = p_product_id and organisation_id = v_me.organisation_id and archived_at is null
     for share;  -- a product edit (e.g. grams to units) waits until this delivery is saved
  if v_p.id is null then raise exception 'Product not found'; end if;
  if not exists (select 1 from public.suppliers where id = p_supplier_id and organisation_id = v_me.organisation_id and archived_at is null) then
    raise exception 'Choose a supplier';
  end if;
  if coalesce(p_qty, 0) <= 0 then raise exception 'Enter how much arrived'; end if;
  perform private.check_qty(v_p.sell_by, p_qty);
  if coalesce(p_cost_cents, -1) < 0 then raise exception 'Enter the cost price'; end if;

  insert into public.stock_batches (organisation_id, shop_id, product_id, supplier_id, batch_code, cost_cents, received_qty, expiry_date, received_by, notes)
  values (v_me.organisation_id, p_shop_id, v_p.id, p_supplier_id, upper(trim(p_batch_code)), p_cost_cents, p_qty, p_expiry, v_me.id, nullif(trim(p_note), ''))
  returning * into v_b;
  insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, created_by)
  values (v_me.organisation_id, p_shop_id, v_p.id, v_b.id, p_qty, 'receive', nullif(trim(p_note), ''), v_me.id);
  return v_b;
end $$;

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
  if v_existing.id is not null then return v_existing; end if;

  if jsonb_typeof(p -> 'lines') <> 'array' or jsonb_array_length(p -> 'lines') = 0 then raise exception 'The cart is empty'; end if;
  if jsonb_array_length(p -> 'lines') > 100 then raise exception 'Too many lines in one sale'; end if;

  if nullif(p ->> 'member_id', '') is not null then
    select * into v_member from public.members where id = (p ->> 'member_id')::uuid and organisation_id = v_me.organisation_id for update;
    if v_member.id is null then raise exception 'Member not found'; end if;
    if v_member.status <> 'active' then raise exception 'This member is % and cannot buy right now', v_member.status; end if;
  end if;

  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.sales (organisation_id, shop_id, till_id, staff_id, member_id, sale_no, client_ref, total_cents, vat_cents)
  values (v_me.organisation_id, v_shop.id, v_till.id, v_me.id, v_member.id,
          v_shop.code || '-' || to_char(now() at time zone v_shop.timezone, 'YYMMDD') || '-' || lpad(nextval('public.sale_no_seq')::text, 5, '0'),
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
  if jsonb_typeof(p -> 'payments') <> 'array' or jsonb_array_length(p -> 'payments') = 0 then raise exception 'Choose how the member is paying'; end if;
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

create or replace function public.sales_report(p_shop_id uuid, p_from timestamptz, p_to timestamptz)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can see reports'; end if;
  return (
    with s as (select * from public.sales where shop_id = p_shop_id and status = 'completed' and created_at >= p_from and created_at < p_to),
         r as (select * from public.refunds where shop_id = p_shop_id and created_at >= p_from and created_at < p_to)
    select jsonb_build_object(
      'sales_count', (select count(*) from s),
      'sales_cents', (select coalesce(sum(total_cents), 0) from s),
      'vat_cents', (select coalesce(sum(vat_cents), 0) from s),
      'refunds_cents', (select coalesce(sum(amount_cents), 0) from r),
      'grams_sold', (select coalesce(sum(l.qty), 0) from public.sale_lines l join s on s.id = l.sale_id where l.sell_by = 'gram'),
      'members_served', (select count(distinct member_id) from s),
      'by_till', coalesce((select jsonb_agg(x order by x.sales_cents desc) from (
          select t.id as till_id, t.name as till_name, count(s.*) as sales_count, coalesce(sum(s.total_cents), 0) as sales_cents
            from s join public.tills t on t.id = s.till_id group by t.id, t.name) x), '[]'::jsonb),
      'by_staff', coalesce((select jsonb_agg(x order by x.sales_cents desc) from (
          select st.id as staff_id, st.full_name as staff_name, st.role as role, count(s.*) as sales_count, coalesce(sum(s.total_cents), 0) as sales_cents,
                 round(avg(s.total_cents)) as average_cents
            from s join public.staff st on st.id = s.staff_id group by st.id, st.full_name, st.role) x), '[]'::jsonb),
      'top_products', coalesce((select jsonb_agg(x order by x.sales_cents desc) from (
          select l.name, l.sell_by, sum(l.qty - l.refunded_qty) as qty, sum(l.line_cents) as sales_cents
            from public.sale_lines l join s on s.id = l.sale_id group by l.name, l.sell_by order by sum(l.line_cents) desc limit 10) x), '[]'::jsonb)
    )
  );
end $$;

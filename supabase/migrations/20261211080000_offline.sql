-- Stage 5: Offline mode (load-shedding).
-- The till keeps a copy of products, prices, stock and members (never ID numbers) and can keep selling
-- with cash or card when the internet is down. Sales made offline are sent later through create_sale
-- with their real time (offline_at). The same client_ref is never recorded twice.
-- Offline sales already happened at the counter, so the server records them even when stock, limits,
-- prices or the member's status no longer agree, and flags them (offline_flags) for a manager to check.

alter table public.sales
  add column offline_at timestamptz,
  add column offline_flags text[];
create index sales_offline_flags_idx on public.sales (shop_id, created_at desc) where offline_flags is not null;

-- Limits count a sale at the time it was made at the counter, not when it reached the server.
create or replace function private.member_grams_since(p_member uuid, p_since timestamptz) returns numeric
language sql stable security definer set search_path = public
as $$
  select coalesce(sum(case when l.qty > 0 then l.limit_grams * (l.qty - l.refunded_qty) / l.qty else 0 end), 0)
    from public.sales s join public.sale_lines l on l.sale_id = s.id
   where s.member_id = p_member and s.status = 'completed' and coalesce(s.offline_at, s.created_at) >= p_since
$$;
revoke all on function private.member_grams_since(uuid, timestamptz) from public, anon, authenticated;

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
  -- Offline sales (load-shedding): the sale already happened at the counter, so it is recorded even if stock or
  -- limits no longer agree; those cases are flagged for a manager instead of refused.
  v_offline_at timestamptz := nullif(p ->> 'offline_at', '')::timestamptz;
  v_flags text[] := '{}';
  v_last_batch uuid;
  v_price bigint;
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
  values (v_me.organisation_id, v_shop.id, v_till.id, v_me.id, v_member.id,
          v_shop.code || '-' || to_char(coalesce(v_offline_at, now()) at time zone v_shop.timezone, 'YYMMDD') || '-' || private.seq_no(nextval('public.sale_no_seq')),
          v_ref, 0, 0, v_offline_at)
  returning * into v_sale;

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
        from public.stock_batches b where b.shop_id = v_shop.id and b.product_id = v_prod.id) x where q > 0;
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
       where b.shop_id = v_shop.id and b.product_id = v_prod.id
       order by b.expiry_date nulls last, b.received_at
       for update of b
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
    if (v_pay ->> 'method') not in ('cash', 'card', 'account') then raise exception 'Unknown payment method'; end if;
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
end $$;

-- Everything a till needs to keep selling without internet, for the shop the till belongs to.
-- Members: names, member number, phone, QR token, limits and what they bought today / this month.
-- Never ID numbers, dates of birth, emails or notes.
create or replace function public.offline_snapshot(p_till_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_till public.tills; v_shop public.shops; v_org uuid := public.my_org_id(); v_day timestamptz; v_month timestamptz;
begin
  v_till := private.check_till(p_till_id);
  select * into v_shop from public.shops where id = v_till.shop_id;
  v_day := date_trunc('day', now() at time zone v_shop.timezone) at time zone v_shop.timezone;
  v_month := date_trunc('month', now() at time zone v_shop.timezone) at time zone v_shop.timezone;
  return jsonb_build_object(
    'generated_at', now(),
    'till', jsonb_build_object('id', v_till.id, 'name', v_till.name, 'shop_id', v_shop.id),
    'business', (select name from public.organisations where id = v_org),
    'shop', jsonb_build_object('id', v_shop.id, 'code', v_shop.code, 'name', v_shop.name, 'address', v_shop.address, 'vat_number', v_shop.vat_number,
                               'timezone', v_shop.timezone, 'phone', v_shop.phone, 'legal_name', v_shop.legal_name),
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'name', p.name, 'brand', p.brand, 'strain', p.strain, 'strain_type', p.strain_type,
               'category_id', p.category_id, 'category_name', cat.name, 'sell_by', p.sell_by, 'size_label', p.size_label,
               'price_cents', p.price_cents, 'thc_pct', p.thc_pct, 'cbd_pct', p.cbd_pct, 'on_hand', coalesce(st.on_hand, 0),
               'low_stock_at', p.low_stock_at, 'image_path', p.image_path, 'counts_to_limit', p.counts_to_limit,
               'grams_per_unit', p.grams_per_unit, 'vat_rate', p.vat_rate) order by cat.sort, p.name)
        from public.products p
        join public.categories cat on cat.id = p.category_id
        left join public.shop_stock(v_shop.id) st on st.product_id = p.id
       where p.organisation_id = v_org and p.archived_at is null and p.active), '[]'::jsonb),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'sell_by', c.sell_by, 'counts_to_limit', c.counts_to_limit, 'icon', c.icon, 'sort', c.sort, 'archived_at', null) order by c.sort)
        from public.categories c where c.organisation_id = v_org and c.archived_at is null), '[]'::jsonb),
    'day', to_char(now() at time zone v_shop.timezone, 'YYYY-MM-DD'),
    'month', to_char(now() at time zone v_shop.timezone, 'YYYY-MM'),
    'codes', coalesce((
      select jsonb_agg(jsonb_build_object('code', c.code, 'product_id', c.product_id))
        from public.product_codes c join public.products p on p.id = c.product_id
       where c.organisation_id = v_org and p.archived_at is null and p.active), '[]'::jsonb),
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', m.id, 'member_no', m.member_no, 'first_name', m.first_name, 'last_name', m.last_name, 'phone', m.phone,
               'status', m.status, 'qr_token', m.qr_token, 'daily_limit_g', m.daily_limit_g, 'monthly_limit_g', m.monthly_limit_g,
               'today_g', coalesce(g.today_g, 0), 'month_g', coalesce(g.month_g, 0)) order by m.last_name, m.first_name)
        from public.members m
        left join lateral (
          select sum(case when l.qty > 0 and coalesce(s.offline_at, s.created_at) >= v_day then l.limit_grams * (l.qty - l.refunded_qty) / l.qty else 0 end) today_g,
                 sum(case when l.qty > 0 then l.limit_grams * (l.qty - l.refunded_qty) / l.qty else 0 end) month_g
            from public.sales s join public.sale_lines l on l.sale_id = s.id
           where s.member_id = m.id and s.status = 'completed' and coalesce(s.offline_at, s.created_at) >= v_month) g on true
       where m.organisation_id = v_org and m.status = 'active' and m.archived_at is null), '[]'::jsonb)
  );
end $$;
revoke all on function public.offline_snapshot(uuid) from public, anon;
grant execute on function public.offline_snapshot(uuid) to authenticated;

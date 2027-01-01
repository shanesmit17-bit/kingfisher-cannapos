-- KingFisher CannaPOS · Stage 4: Checkout
-- Sales with lines taken from stock batches (oldest first), split payments (cash, card, on account),
-- voids and refunds by any signed-in staff member with a reason (Shane, 11 Dec: no manager PIN),
-- member gram limits (when set), and end-of-day cash-ups per till.
-- Prices include VAT; all money in cents; the server works out every price, total and batch itself.

create type public.sale_status as enum ('completed', 'voided');
create type public.pay_method as enum ('cash', 'card', 'account');

create sequence public.sale_no_seq start 1;

create table public.sales (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  till_id          uuid not null references public.tills(id),
  staff_id         uuid not null references public.staff(id),
  member_id        uuid references public.members(id),
  sale_no          text not null unique,
  client_ref       uuid not null unique,              -- the till's own id for this sale: a retry never sells twice
  status           public.sale_status not null default 'completed',
  total_cents      bigint not null check (total_cents >= 0),
  vat_cents        bigint not null check (vat_cents >= 0),
  change_cents     bigint not null default 0 check (change_cents >= 0),
  limit_grams      numeric(10,3) not null default 0,  -- grams that count towards the member's limit
  created_at       timestamptz not null default now(),
  voided_at        timestamptz,
  voided_by        uuid references public.staff(id),
  void_reason      text
);
create index sales_shop_time_idx on public.sales (shop_id, created_at desc);
create index sales_member_time_idx on public.sales (member_id, created_at desc);
create index sales_till_time_idx on public.sales (till_id, created_at);

create table public.sale_lines (
  id               uuid primary key default gen_random_uuid(),
  sale_id          uuid not null references public.sales(id),
  product_id       uuid not null references public.products(id),
  batch_id         uuid not null references public.stock_batches(id),
  name             text not null,                      -- as sold (kept even if the product is renamed)
  sell_by          public.sell_by not null,
  qty              numeric(12,3) not null check (qty > 0),
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  line_cents       bigint not null check (line_cents >= 0),
  vat_rate         numeric(4,2) not null,
  vat_cents        bigint not null,
  limit_grams      numeric(10,3) not null default 0,
  refunded_qty     numeric(12,3) not null default 0 check (refunded_qty >= 0 and refunded_qty <= qty)
);
create index sale_lines_sale_idx on public.sale_lines (sale_id);

create table public.sale_payments (
  id               uuid primary key default gen_random_uuid(),
  sale_id          uuid not null references public.sales(id),
  method           public.pay_method not null,
  amount_cents     bigint not null check (amount_cents > 0),   -- what this payment covers of the total
  tendered_cents   bigint                                         -- cash handed over (cash only)
);
create index sale_payments_sale_idx on public.sale_payments (sale_id);

create table public.refunds (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  shop_id          uuid not null references public.shops(id),
  till_id          uuid not null references public.tills(id),
  sale_id          uuid not null references public.sales(id),
  staff_id         uuid not null references public.staff(id),
  method           public.pay_method not null,
  amount_cents     bigint not null check (amount_cents > 0),
  reason           text not null check (length(trim(reason)) >= 3),
  created_at       timestamptz not null default now()
);
create index refunds_shop_time_idx on public.refunds (shop_id, created_at desc);

create table public.refund_lines (
  id               uuid primary key default gen_random_uuid(),
  refund_id        uuid not null references public.refunds(id),
  sale_line_id     uuid not null references public.sale_lines(id),
  qty              numeric(12,3) not null check (qty > 0),
  amount_cents     bigint not null check (amount_cents >= 0),
  restocked        boolean not null default true
);

create table public.cash_ups (
  id                uuid primary key default gen_random_uuid(),
  organisation_id   uuid not null references public.organisations(id),
  shop_id           uuid not null references public.shops(id),
  till_id           uuid not null references public.tills(id),
  staff_id          uuid not null references public.staff(id),
  period_start      timestamptz not null,
  period_end        timestamptz not null default now(),
  float_cents       bigint not null default 0 check (float_cents >= 0),
  expected_cash_cents bigint not null,
  counted_cash_cents  bigint not null check (counted_cash_cents >= 0),
  variance_cents    bigint not null,
  card_cents        bigint not null,
  account_cents     bigint not null,
  sales_count       int not null,
  sales_cents       bigint not null,
  refunds_cents     bigint not null,
  notes             text check (notes is null or length(notes) <= 500)
);
create index cash_ups_till_time_idx on public.cash_ups (till_id, period_end desc);

create trigger audit_sales    after insert or update or delete on public.sales    for each row execute function public.audit_row();
create trigger audit_refunds  after insert or update or delete on public.refunds  for each row execute function public.audit_row();
create trigger audit_cash_ups after insert or update or delete on public.cash_ups for each row execute function public.audit_row();

-- Sales records are never edited or deleted (voids and refunds are new facts).
create or replace function public.block_sale_change() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then raise exception 'Sales records cannot be deleted'; end if;
  -- create_sale fills in the totals in the same transaction that inserted the row (created_at = now()); after that they are fixed.
  if tg_table_name = 'sales' and old.created_at <> now()
     and (to_jsonb(new) - array['status','voided_at','voided_by','void_reason']) <> (to_jsonb(old) - array['status','voided_at','voided_by','void_reason']) then
    raise exception 'Sales cannot be changed; void or refund instead';
  end if;
  return new;
end $$;
create trigger sales_locked before update or delete on public.sales for each row execute function public.block_sale_change();
create trigger sale_lines_no_delete before delete on public.sale_lines for each row execute function public.block_sale_change();
create trigger sale_payments_locked before update or delete on public.sale_payments for each row execute function public.audit_log_is_append_only();
create trigger refunds_locked before update or delete on public.refunds for each row execute function public.audit_log_is_append_only();
create trigger cash_ups_locked before update or delete on public.cash_ups for each row execute function public.audit_log_is_append_only();

-- ───────────────────────── Row-level security ─────────────────────────
alter table public.sales         enable row level security;
alter table public.sale_lines    enable row level security;
alter table public.sale_payments enable row level security;
alter table public.refunds       enable row level security;
alter table public.refund_lines  enable row level security;
alter table public.cash_ups      enable row level security;

create policy sales_read on public.sales for select to authenticated using (public.can_access_shop(shop_id));
create policy sale_lines_read on public.sale_lines for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id and public.can_access_shop(s.shop_id)));
create policy sale_payments_read on public.sale_payments for select to authenticated
  using (exists (select 1 from public.sales s where s.id = sale_id and public.can_access_shop(s.shop_id)));
create policy refunds_read on public.refunds for select to authenticated using (public.can_access_shop(shop_id));
create policy refund_lines_read on public.refund_lines for select to authenticated
  using (exists (select 1 from public.refunds r where r.id = refund_id and public.can_access_shop(r.shop_id)));
create policy cash_ups_read on public.cash_ups for select to authenticated using (public.can_access_shop(shop_id));

revoke all on public.sales, public.sale_lines, public.sale_payments, public.refunds, public.refund_lines, public.cash_ups from anon, authenticated;
grant select on public.sales, public.sale_lines, public.sale_payments, public.refunds, public.refund_lines, public.cash_ups to authenticated;
grant all on public.sales, public.sale_lines, public.sale_payments, public.refunds, public.refund_lines, public.cash_ups to service_role;

-- ───────────────────────── Helpers ─────────────────────────

-- The signed-in staff member may sell on this till (a budtender only on the till they signed in on).
create or replace function private.check_till(p_till_id uuid) returns public.tills
language plpgsql stable security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_t public.tills;
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into v_t from public.tills where id = p_till_id and revoked_at is null;
  if v_t.id is null or not public.can_access_shop(v_t.shop_id) then raise exception 'This device is not a registered till for your shop'; end if;
  if v_me.role = 'budtender' and not exists (select 1 from public.staff_till_binding where staff_id = v_me.id and till_id = v_t.id) then
    raise exception 'Sign in on this till with your PIN first';
  end if;
  return v_t;
end $$;
revoke all on function private.check_till(uuid) from public, anon, authenticated;

-- Grams a member has bought that count towards limits, since a moment in time (refunds taken off).
create or replace function private.member_grams_since(p_member uuid, p_since timestamptz) returns numeric
language sql stable security definer set search_path = public
as $$
  select coalesce(sum(case when l.qty > 0 then l.limit_grams * (l.qty - l.refunded_qty) / l.qty else 0 end), 0)
    from public.sales s join public.sale_lines l on l.sale_id = s.id
   where s.member_id = p_member and s.status = 'completed' and s.created_at >= p_since
$$;
revoke all on function private.member_grams_since(uuid, timestamptz) from public, anon, authenticated;

-- How much a member may still buy today and this month (null = no limit). Used by the till before payment.
create or replace function public.member_allowance(p_member_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_m public.members; v_tz text; v_day timestamptz; v_month timestamptz; v_d numeric; v_mo numeric;
begin
  select * into v_m from public.members where id = p_member_id and organisation_id = public.my_org_id();
  if v_m.id is null or not public.session_ok() then raise exception 'Member not found'; end if;
  select coalesce((select timezone from public.shops where id = v_m.home_shop_id), 'Africa/Johannesburg') into v_tz;
  v_day := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_month := date_trunc('month', now() at time zone v_tz) at time zone v_tz;
  v_d := private.member_grams_since(v_m.id, v_day);
  v_mo := private.member_grams_since(v_m.id, v_month);
  return jsonb_build_object(
    'status', v_m.status,
    'daily_limit_g', v_m.daily_limit_g, 'monthly_limit_g', v_m.monthly_limit_g,
    'today_g', v_d, 'month_g', v_mo,
    'daily_left_g', case when v_m.daily_limit_g is null then null else greatest(v_m.daily_limit_g - v_d, 0) end,
    'monthly_left_g', case when v_m.monthly_limit_g is null then null else greatest(v_m.monthly_limit_g - v_mo, 0) end);
end $$;

-- ───────────────────────── Sell ─────────────────────────
-- p: { till_id, member_id?, client_ref, lines: [{product_id, qty}], payments: [{method, amount_cents, tendered_cents?}] }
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
      v_line_cents := round(v_take * v_prod.price_cents);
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

-- Everything a receipt (or the sale screen) needs.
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
    'shop', (select jsonb_build_object('name', name, 'address', address, 'vat_number', vat_number, 'timezone', timezone) from public.shops where id = v_s.shop_id),
    'till_name', (select name from public.tills where id = v_s.till_id),
    'staff_name', (select full_name from public.staff where id = v_s.staff_id),
    'voided_by_name', (select full_name from public.staff where id = v_s.voided_by),
    'member', (select jsonb_build_object('member_no', member_no, 'name', first_name || ' ' || last_name) from public.members where id = v_s.member_id),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'product_id', l.product_id, 'name', l.name, 'sell_by', l.sell_by, 'qty', l.qty,
                         'unit_price_cents', l.unit_price_cents, 'line_cents', l.line_cents, 'vat_rate', l.vat_rate, 'refunded_qty', l.refunded_qty,
                         'batch_code', b.batch_code) order by l.name, b.batch_code)
                       from public.sale_lines l join public.stock_batches b on b.id = l.batch_id where l.sale_id = v_s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'amount_cents', amount_cents, 'tendered_cents', tendered_cents))
                          from public.sale_payments where sale_id = v_s.id), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('amount_cents', r.amount_cents, 'method', r.method, 'reason', r.reason, 'created_at', r.created_at,
                          'staff_name', (select full_name from public.staff where id = r.staff_id)) order by r.created_at)
                         from public.refunds r where r.sale_id = v_s.id), '[]'::jsonb)
  );
end $$;

-- Void a whole sale (any signed-in staff of the shop, with a reason). All stock goes back to its batches.
create or replace function public.void_sale(p_sale_id uuid, p_reason text)
returns public.sales
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_s public.sales; v_l record;
begin
  select * into v_s from public.sales where id = p_sale_id for update;
  if v_s.id is null or not public.can_access_shop(v_s.shop_id) or not public.session_ok() then raise exception 'Sale not found'; end if;
  if v_s.status = 'voided' then raise exception 'This sale is already voided'; end if;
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

-- Refund some or all of a sale (any signed-in staff of the shop, with a reason).
-- p_lines: [{sale_line_id, qty, restock}] ; money goes back by p_method on this till.
-- The refund value of part of a sale line; the last of a line takes the exact remainder so totals always match.
create or replace function private.refund_amount(l public.sale_lines, q numeric)
returns bigint language sql stable set search_path = public
as $$
  select case when q = l.qty - l.refunded_qty
              then l.line_cents - coalesce((select sum(rl.amount_cents) from public.refund_lines rl where rl.sale_line_id = l.id), 0)::bigint
              else round(l.line_cents * q / l.qty)::bigint end
$$;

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
     (select count(distinct e ->> 'sale_line_id') from jsonb_array_elements(p_lines) e) then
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
  if v_total <= 0 then raise exception 'Choose what is being returned'; end if;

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

-- ───────────────────────── Cash-up and reports ─────────────────────────

-- What the till should hold since its last cash-up.
create or replace function public.till_summary(p_till_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_t public.tills; v_since timestamptz;
begin
  select * into v_t from public.tills where id = p_till_id;
  if v_t.id is null or not public.can_access_shop(v_t.shop_id) then raise exception 'Till not found'; end if;
  select coalesce(max(period_end), v_t.registered_at) into v_since from public.cash_ups where till_id = v_t.id;
  return (
    with s as (select * from public.sales where till_id = v_t.id and created_at > v_since and status = 'completed'),
         p as (select sp.* from public.sale_payments sp join s on s.id = sp.sale_id),
         r as (select * from public.refunds where till_id = v_t.id and created_at > v_since)
    select jsonb_build_object(
      'till_id', v_t.id, 'till_name', v_t.name, 'since', v_since,
      'sales_count', (select count(*) from s),
      'sales_cents', (select coalesce(sum(total_cents), 0) from s),
      'vat_cents', (select coalesce(sum(vat_cents), 0) from s),
      'cash_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'cash'),
      'card_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'card'),
      'account_cents', (select coalesce(sum(amount_cents), 0) from p where method = 'account'),
      'cash_refunds_cents', (select coalesce(sum(amount_cents), 0) from r where method = 'cash'),
      'refunds_cents', (select coalesce(sum(amount_cents), 0) from r),
      'voids_count', (select count(*) from public.sales where till_id = v_t.id and voided_at > v_since),
      'last_sale_at', (select max(created_at) from s))
  );
end $$;

create or replace function public.cash_up_till(p_till_id uuid, p_float_cents bigint, p_counted_cash_cents bigint, p_notes text)
returns public.cash_ups
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_t public.tills; v_sum jsonb; v_c public.cash_ups; v_expected bigint;
begin
  select * into v_t from public.tills where id = p_till_id for update;
  if v_t.id is null or not public.can_access_shop(v_t.shop_id) or not public.session_ok() then raise exception 'Till not found'; end if;
  if coalesce(p_counted_cash_cents, -1) < 0 then raise exception 'Enter the cash counted in the drawer'; end if;
  v_sum := public.till_summary(v_t.id);
  v_expected := coalesce(p_float_cents, 0) + (v_sum ->> 'cash_cents')::bigint - (v_sum ->> 'cash_refunds_cents')::bigint;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.cash_ups (organisation_id, shop_id, till_id, staff_id, period_start, float_cents, expected_cash_cents, counted_cash_cents,
                               variance_cents, card_cents, account_cents, sales_count, sales_cents, refunds_cents, notes)
  values (v_me.organisation_id, v_t.shop_id, v_t.id, v_me.id, (v_sum ->> 'since')::timestamptz, coalesce(p_float_cents, 0), v_expected,
          p_counted_cash_cents, p_counted_cash_cents - v_expected, (v_sum ->> 'card_cents')::bigint, (v_sum ->> 'account_cents')::bigint,
          (v_sum ->> 'sales_count')::int, (v_sum ->> 'sales_cents')::bigint, (v_sum ->> 'refunds_cents')::bigint, nullif(trim(p_notes), ''))
  returning * into v_c;
  return v_c;
end $$;

-- Sales performance per till and per staff member for a shop and period (owners and managers).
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
          select t.name as till_name, count(s.*) as sales_count, coalesce(sum(s.total_cents), 0) as sales_cents
            from s join public.tills t on t.id = s.till_id group by t.name) x), '[]'::jsonb),
      'by_staff', coalesce((select jsonb_agg(x order by x.sales_cents desc) from (
          select st.full_name as staff_name, st.role as role, count(s.*) as sales_count, coalesce(sum(s.total_cents), 0) as sales_cents,
                 round(avg(s.total_cents)) as average_cents
            from s join public.staff st on st.id = s.staff_id group by st.full_name, st.role) x), '[]'::jsonb),
      'top_products', coalesce((select jsonb_agg(x order by x.sales_cents desc) from (
          select l.name, l.sell_by, sum(l.qty - l.refunded_qty) as qty, sum(l.line_cents) as sales_cents
            from public.sale_lines l join s on s.id = l.sale_id group by l.name, l.sell_by order by sum(l.line_cents) desc limit 10) x), '[]'::jsonb)
    )
  );
end $$;

-- ───────────────────────── Function privileges ─────────────────────────
revoke execute on function
  public.member_allowance(uuid), public.create_sale(jsonb), public.sale_receipt(uuid), public.void_sale(uuid, text),
  public.refund_sale(uuid, uuid, jsonb, public.pay_method, text), public.till_summary(uuid),
  public.cash_up_till(uuid, bigint, bigint, text), public.sales_report(uuid, timestamptz, timestamptz), public.block_sale_change()
from public, anon;
grant execute on function
  public.member_allowance(uuid), public.create_sale(jsonb), public.sale_receipt(uuid), public.void_sale(uuid, text),
  public.refund_sale(uuid, uuid, jsonb, public.pay_method, text), public.till_summary(uuid),
  public.cash_up_till(uuid, bigint, bigint, text), public.sales_report(uuid, timestamptz, timestamptz)
to authenticated;
grant usage, select on sequence public.sale_no_seq to service_role;

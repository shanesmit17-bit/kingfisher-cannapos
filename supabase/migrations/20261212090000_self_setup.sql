-- Step 2 of the road to launch: a new shop sets itself up.
--   * Self sign-up: a public form creates a 14-day trial licence (the edge function self-signup sends the invite).
--   * Setup wizard progress per business (existing businesses count as set up).
--   * Imports: members, products (with opening stock) and stock from a spreadsheet, checked first, undoable.
--   * Imported members are active straight away but marked "check ID on first visit".
-- Everything reuses what exists: licences + licence_events, save_product, receive_stock, the members tables and triggers.

-- ───────────── Self sign-up (trial licence) ─────────────
create table private.signup_attempts (
  id       bigint generated always as identity primary key,
  ip_hash  text not null,
  email    text not null,
  ok       boolean not null,
  at       timestamptz not null default now()
);
create index signup_attempts_ip_idx on private.signup_attempts (ip_hash, at);
create index signup_attempts_email_idx on private.signup_attempts (lower(email), at);

-- Called only by the self-signup edge function (service key). Returns { licence_id, status: new|resend } or { error }.
-- Errors are returned, not raised, so the attempt is still counted for the rate limit.
create or replace function public.self_signup_trial(p_email text, p_business text, p_ip_hash text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_name text := trim(coalesce(p_business, ''));
  v_ip text := coalesce(nullif(trim(p_ip_hash), ''), 'unknown');
  l public.licences;
  v_err text;
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then return jsonb_build_object('error', 'Enter a valid email address'); end if;
  if length(v_name) not between 2 and 120 then return jsonb_build_object('error', 'Enter your business name'); end if;
  perform pg_advisory_xact_lock(hashtext(v_email));

  if (select count(*) from private.signup_attempts where ip_hash = v_ip and at > now() - interval '1 hour') >= 5 then
    v_err := 'Too many sign-ups from this connection. Try again in an hour.';
  elsif (select count(*) from private.signup_attempts where lower(email) = v_email and at > now() - interval '1 day') >= 3 then
    v_err := 'We already sent this email a few invites today. Check your inbox (and spam folder).';
  elsif exists (select 1 from public.staff s left join auth.users u on u.id = s.user_id where lower(coalesce(u.email, s.email)) = v_email) then
    v_err := 'That email already uses CannaPOS. Sign in instead, or use another email.';
  end if;
  insert into private.signup_attempts (ip_hash, email, ok) values (v_ip, v_email, v_err is null);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;

  -- Signed up before but never finished: send the invite again (a suspended one stays stopped).
  select * into l from public.licences where lower(owner_email) = v_email and organisation_id is null;
  if l.id is not null then
    if l.suspended_at is not null then return jsonb_build_object('error', 'This sign-up was stopped. Contact KingFisher.'); end if;
    insert into public.licence_events (licence_id, action, package, note) values (l.id, 'resend_invite', l.package, 'Self sign-up: invite sent again');
    return jsonb_build_object('licence_id', l.id, 'status', 'resend');
  end if;

  insert into public.licences (owner_email, business_name, package, shops_allowed, ends_at, notes)
  values (v_email, v_name, 'trial', 1, now() + private.licence_period('trial'), 'Self sign-up')
  returning * into l;
  insert into public.licence_events (licence_id, action, package, note, ends_at)
  values (l.id, 'grant', 'trial', 'Self sign-up (14-day trial)', l.ends_at);
  return jsonb_build_object('licence_id', l.id, 'status', 'new');
end $$;
revoke all on function public.self_signup_trial(text, text, text) from public, anon, authenticated;
grant execute on function public.self_signup_trial(text, text, text) to service_role;

-- ───────────── Setup wizard progress ─────────────
alter table public.organisations
  add column setup_done_at timestamptz,
  add column setup_progress jsonb not null default '{}'::jsonb;
update public.organisations set setup_done_at = now();   -- businesses that exist today are set up already

create or replace function public.setup_status()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_o public.organisations; v_shop public.shops; l public.licences;
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  select * into v_o from public.organisations where id = v_me.organisation_id;
  select * into v_shop from public.shops where organisation_id = v_o.id and archived_at is null order by created_at limit 1;
  select * into l from public.licences where organisation_id = v_o.id;
  return jsonb_build_object(
    'done', v_o.setup_done_at is not null,
    'needs_wizard', v_o.setup_done_at is null and v_me.role = 'owner',
    'progress', v_o.setup_progress,
    'business_name', v_o.name,
    'shop', case when v_shop.id is not null then jsonb_build_object('id', v_shop.id, 'name', v_shop.name, 'code', v_shop.code,
              'vat_number', v_shop.vat_number, 'address', v_shop.address) end,
    'counts', jsonb_build_object(
      'categories', (select count(*) from public.categories where organisation_id = v_o.id and archived_at is null),
      'products', (select count(*) from public.products where organisation_id = v_o.id and archived_at is null),
      'members', (select count(*) from public.members where organisation_id = v_o.id),
      'staff', (select count(*) from public.staff where organisation_id = v_o.id),
      'tills', (select count(*) from public.tills t join public.shops s on s.id = t.shop_id where s.organisation_id = v_o.id),
      'imports', (select count(*) from public.imports where organisation_id = v_o.id and undone_at is null)),
    'trial_ends_at', case when l.package = 'trial' then l.ends_at end);
end $$;

-- Steps: business, questions, products, members, staff, till, practice, finish (finish ends the wizard), reopen.
create or replace function public.save_setup_step(p_step text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not public.session_ok() or v_me.role <> 'owner' then raise exception 'Only the owner can run the setup'; end if;
  if p_step not in ('business', 'questions', 'products', 'members', 'staff', 'till', 'practice', 'finish', 'reopen') then
    raise exception 'Unknown setup step';
  end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.organisations
     set setup_progress = case when p_step = 'reopen' then setup_progress else setup_progress || jsonb_build_object(p_step, now()) end,
         setup_done_at = case p_step when 'finish' then coalesce(setup_done_at, now()) when 'reopen' then null else setup_done_at end
   where id = v_me.organisation_id;
  if p_step in ('finish', 'reopen') then perform public.log_event('business.setup_' || p_step, null, '{}'::jsonb); end if;
  return public.setup_status();
end $$;

-- ───────────── Imports ─────────────
create type public.import_kind as enum ('members', 'products', 'stock');
create table public.imports (
  id               uuid primary key default gen_random_uuid(),
  organisation_id  uuid not null references public.organisations(id),
  kind             public.import_kind not null,
  shop_id          uuid references public.shops(id),
  file_name        text not null check (length(file_name) between 1 and 200),
  rows_added       int not null default 0,
  rows_skipped     int not null default 0,
  created_by       uuid references public.staff(id),
  created_at       timestamptz not null default now(),
  undone_at        timestamptz,
  undone_by        uuid references public.staff(id),
  undo_note        text
);
create index imports_org_idx on public.imports (organisation_id, created_at desc);
alter table public.imports enable row level security;
revoke all on public.imports from anon, authenticated;
grant all on public.imports to service_role;
create trigger audit_imports after insert or update or delete on public.imports for each row execute function public.audit_row();

alter table public.members add column import_id uuid references public.imports(id),
                           add column id_check_due boolean not null default false;
alter table public.products add column import_id uuid references public.imports(id);
alter table public.stock_batches add column import_id uuid references public.imports(id);

-- Imported members get no welcome points (they are not new to the shop).
drop trigger members_points_welcome_new on public.members;
create trigger members_points_welcome_new after insert on public.members
  for each row when (new.status = 'active' and new.import_id is null) execute function private.points_welcome();

-- Small parsers: blank = null, bad = the 'bad' marker so the row can say what's wrong.
create or replace function private.imp_txt(r jsonb, k text) returns text
language sql immutable set search_path = '' as $$ select nullif(trim(r ->> k), '') $$;
create or replace function private.imp_num(t text) returns numeric
language plpgsql immutable set search_path = '' as $$
begin
  if t is null then return null; end if;
  return replace(regexp_replace(t, '[R\s]', '', 'gi'), ',', '.')::numeric;
exception when others then return 'NaN'::numeric;
end $$;
create or replace function private.imp_date(t text) returns date
language plpgsql immutable set search_path = '' as $$
begin
  if t is null then return null; end if;
  return t::date;
exception when others then return 'infinity'::date;
end $$;
revoke all on function private.imp_txt(jsonb, text), private.imp_num(text), private.imp_date(text) from public, anon, authenticated;

create or replace function private.imp_start(p_kind public.import_kind, p_rows jsonb, p_file text, p_shop_id uuid, p_commit boolean)
returns public.staff
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead();
begin
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'The file has no rows'; end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'Up to 5000 rows at a time. Split the file and import the rest after.'; end if;
  if p_commit and length(trim(coalesce(p_file, ''))) = 0 then raise exception 'File name missing'; end if;
  if p_shop_id is not null and not (public.can_access_shop(p_shop_id) and exists (select 1 from public.shops where id = p_shop_id and archived_at is null)) then
    raise exception 'Choose a shop';
  end if;
  return v_me;
end $$;
revoke all on function private.imp_start(public.import_kind, jsonb, text, uuid, boolean) from public, anon, authenticated;

-- ── Products (optionally with opening stock for one shop) ──
-- Row keys: name, category, sell_by, price, brand, strain, strain_type, thc, cbd, size, barcode, low_stock, grams_per_unit,
--           qty, cost, batch, expiry, supplier.
-- Returns { rows: [{ row, status: new|duplicate|error, message, name }], new, duplicate, error, import_id }.
create or replace function public.import_products(p_rows jsonb, p_file text, p_shop_id uuid, p_commit boolean)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := private.imp_start('products', p_rows, p_file, p_shop_id, p_commit);
  r jsonb; i int := 0; v_out jsonb := '[]'::jsonb; v_status text; v_msg text[]; v_seen text[] := '{}'; v_codes text[] := '{}';
  v_name text; v_cat text; v_cat_row public.categories; v_sell text; v_price numeric; v_thc numeric; v_cbd numeric; v_low numeric; v_gpu numeric;
  v_code text; v_type text; v_qty numeric; v_cost numeric; v_exp date; v_key text; v_sup uuid; v_p public.products; v_b public.stock_batches;
  v_imp uuid; n_new int := 0; n_dup int := 0; n_err int := 0;
begin
  if p_commit then
    insert into public.imports (organisation_id, kind, shop_id, file_name, created_by)
    values (v_me.organisation_id, 'products', p_shop_id, left(trim(p_file), 200), v_me.id) returning id into v_imp;
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; v_status := 'new'; v_msg := '{}';
    v_name := private.imp_txt(r, 'name'); v_cat := private.imp_txt(r, 'category');
    v_price := private.imp_num(private.imp_txt(r, 'price')); v_thc := private.imp_num(private.imp_txt(r, 'thc'));
    v_cbd := private.imp_num(private.imp_txt(r, 'cbd')); v_low := private.imp_num(private.imp_txt(r, 'low_stock'));
    v_gpu := private.imp_num(private.imp_txt(r, 'grams_per_unit'));
    v_qty := private.imp_num(private.imp_txt(r, 'qty')); v_cost := private.imp_num(private.imp_txt(r, 'cost'));
    v_exp := private.imp_date(private.imp_txt(r, 'expiry')); v_code := replace(private.imp_txt(r, 'barcode'), ' ', '');
    v_sell := case lower(coalesce(private.imp_txt(r, 'sell_by'), ''))
                when '' then null when 'g' then 'gram' when 'gram' then 'gram' when 'grams' then 'gram' when 'weight' then 'gram' when 'per gram' then 'gram'
                when 'unit' then 'unit' when 'units' then 'unit' when 'each' then 'unit' when 'ea' then 'unit' when 'pc' then 'unit' when 'item' then 'unit'
                else 'bad' end;
    v_type := case lower(coalesce(private.imp_txt(r, 'strain_type'), ''))
                when '' then null when 'indica' then 'indica' when 'sativa' then 'sativa' when 'hybrid' then 'hybrid' when 'cbd' then 'cbd'
                when 'i' then 'indica' when 's' then 'sativa' when 'h' then 'hybrid' else 'bad' end;
    select * into v_cat_row from public.categories where organisation_id = v_me.organisation_id and lower(name) = lower(v_cat) and archived_at is null;

    if v_name is null or length(v_name) not between 2 and 80 then v_msg := v_msg || 'Name missing (2 to 80 letters)'::text; end if;
    if v_cat is null then v_msg := v_msg || 'Category missing'::text;
    elsif v_cat_row.id is null and length(v_cat) not between 2 and 40 then v_msg := v_msg || 'Category name too long'::text; end if;
    if v_price is null or v_price = 'NaN' or v_price < 0 then v_msg := v_msg || 'Price missing or not a number'::text; end if;
    if v_sell = 'bad' then v_msg := v_msg || 'Sold by must be grams or units'::text; end if;
    if v_type = 'bad' then v_msg := v_msg || 'Strain type must be indica, sativa, hybrid or CBD'::text; end if;
    if v_thc = 'NaN' or v_thc not between 0 and 100 then v_msg := v_msg || 'THC % must be 0 to 100'::text; end if;
    if v_cbd = 'NaN' or v_cbd not between 0 and 100 then v_msg := v_msg || 'CBD % must be 0 to 100'::text; end if;
    if v_low = 'NaN' or v_low < 0 then v_msg := v_msg || 'Low-stock level is not a number'::text; end if;
    if v_gpu = 'NaN' or v_gpu <= 0 then v_msg := v_msg || 'Grams per unit is not a number'::text; end if;
    if v_code is not null and length(v_code) not between 4 and 64 then v_msg := v_msg || 'Barcode must be 4 to 64 characters'::text; end if;
    if v_qty = 'NaN' or v_qty < 0 then v_msg := v_msg || 'Stock quantity is not a number'::text; end if;
    if v_cost = 'NaN' or v_cost < 0 then v_msg := v_msg || 'Cost price is not a number'::text; end if;
    if v_exp = 'infinity' then v_msg := v_msg || 'Expiry date not understood (use YYYY-MM-DD)'::text; end if;
    if coalesce(v_qty, 0) > 0 and p_shop_id is null then v_msg := v_msg || 'Choose the shop the stock is in'::text; end if;
    if coalesce(v_qty, 0) > 0 and coalesce(v_sell, v_cat_row.sell_by::text, 'unit') = 'unit' and v_qty <> trunc(v_qty) then
      v_msg := v_msg || 'Unit products are counted in whole numbers'::text;
    end if;
    if cardinality(v_msg) > 0 then v_status := 'error'; end if;

    if v_status = 'new' then
      v_key := lower(v_name) || '|' || lower(coalesce(private.imp_txt(r, 'size'), ''));
      if v_key = any (v_seen) or (v_code is not null and v_code = any (v_codes)) then
        v_status := 'duplicate'; v_msg := array['Same product appears earlier in this file'];
      elsif exists (select 1 from public.products where organisation_id = v_me.organisation_id and archived_at is null
                      and lower(name) = lower(v_name) and lower(coalesce(size_label, '')) = lower(coalesce(private.imp_txt(r, 'size'), ''))) then
        v_status := 'duplicate'; v_msg := array['Already in your products'];
      elsif v_code is not null and exists (select 1 from public.product_codes c join public.products p on p.id = c.product_id
                                            where c.organisation_id = v_me.organisation_id and c.code = v_code and p.archived_at is null) then
        v_status := 'duplicate'; v_msg := array['Barcode already used by another product'];
      end if;
      v_seen := v_seen || v_key; if v_code is not null then v_codes := v_codes || v_code; end if;
    end if;
    if v_status = 'new' and v_cat_row.id is null then v_msg := v_msg || ('New category: ' || v_cat); end if;
    if v_status = 'new' and coalesce(v_qty, 0) > 0 and v_cost is null then v_msg := v_msg || 'No cost price: stock value shows R0'::text; end if;

    if v_status = 'new' and p_commit then
      if v_cat_row.id is null then
        insert into public.categories (organisation_id, name, sell_by, counts_to_limit, icon)
        values (v_me.organisation_id, v_cat, coalesce(v_sell, 'unit')::public.sell_by, coalesce(v_sell, 'unit') = 'gram', 'box')
        on conflict (organisation_id, name) do update set archived_at = null
        returning * into v_cat_row;
      end if;
      v_p := public.save_product(null, jsonb_build_object(
        'category_id', v_cat_row.id, 'name', v_name, 'brand', private.imp_txt(r, 'brand'), 'strain', private.imp_txt(r, 'strain'),
        'strain_type', v_type, 'thc_pct', v_thc, 'cbd_pct', v_cbd, 'size_label', left(private.imp_txt(r, 'size'), 30), 'sell_by', v_sell,
        'price_cents', round(v_price * 100), 'low_stock_at', v_low, 'grams_per_unit', v_gpu,
        'description', left(private.imp_txt(r, 'description'), 1000)),
        case when v_code is not null then array[v_code] end);
      update public.products set import_id = v_imp where id = v_p.id;
      if coalesce(v_qty, 0) > 0 then
        v_sup := private.imp_supplier(v_me.organisation_id, private.imp_txt(r, 'supplier'));
        v_b := public.receive_stock(p_shop_id, v_p.id, v_sup, coalesce(left(private.imp_txt(r, 'batch'), 40), 'OPENING'),
                                    v_qty, round(coalesce(v_cost, 0) * 100)::bigint, v_exp, 'Opening stock (import)');
        update public.stock_batches set import_id = v_imp where id = v_b.id;
      end if;
    end if;

    if v_status = 'new' then n_new := n_new + 1; elsif v_status = 'duplicate' then n_dup := n_dup + 1; else n_err := n_err + 1; end if;
    v_out := v_out || jsonb_build_object('row', i, 'status', v_status, 'name', v_name, 'message', array_to_string(v_msg, '. '));
  end loop;
  if p_commit then
    if n_err > 0 then raise exception 'Fix the % rows in red first (or remove them from the file)', n_err; end if;
    update public.imports set rows_added = n_new, rows_skipped = n_dup where id = v_imp;
    perform public.log_event('import.products', p_shop_id, jsonb_build_object('import_id', v_imp, 'added', n_new, 'skipped', n_dup));
  end if;
  return jsonb_build_object('rows', v_out, 'new', n_new, 'duplicate', n_dup, 'error', n_err, 'import_id', v_imp);
end $$;

-- Supplier by name (made if new), or the business's "Opening stock" supplier.
create or replace function private.imp_supplier(p_org uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public
as $$
declare v_name text := coalesce(left(nullif(trim(p_name), ''), 120), 'Opening stock'); v_id uuid;
begin
  if length(v_name) < 2 then v_name := 'Opening stock'; end if;
  select id into v_id from public.suppliers where organisation_id = p_org and lower(name) = lower(v_name);
  if v_id is null then
    insert into public.suppliers (organisation_id, name, notes) values (p_org, v_name, 'Added by an import') returning id into v_id;
  else
    update public.suppliers set archived_at = null where id = v_id and archived_at is not null;
  end if;
  return v_id;
end $$;
revoke all on function private.imp_supplier(uuid, text) from public, anon, authenticated;

-- ── Stock for products that already exist (a delivery list or a stock count from the old system) ──
-- Row keys: barcode or name (+ size), qty, cost, batch, expiry, supplier.
create or replace function public.import_stock(p_rows jsonb, p_file text, p_shop_id uuid, p_commit boolean)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := private.imp_start('stock', p_rows, p_file, p_shop_id, p_commit);
  r jsonb; i int := 0; v_out jsonb := '[]'::jsonb; v_status text; v_msg text[];
  v_name text; v_code text; v_p public.products; v_qty numeric; v_cost numeric; v_exp date; v_sup uuid; v_b public.stock_batches;
  v_imp uuid; n_new int := 0; n_err int := 0;
begin
  if p_shop_id is null then raise exception 'Choose the shop the stock is in'; end if;
  if p_commit then
    insert into public.imports (organisation_id, kind, shop_id, file_name, created_by)
    values (v_me.organisation_id, 'stock', p_shop_id, left(trim(p_file), 200), v_me.id) returning id into v_imp;
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; v_status := 'new'; v_msg := '{}'; v_p := null;
    v_name := private.imp_txt(r, 'name'); v_code := replace(private.imp_txt(r, 'barcode'), ' ', '');
    v_qty := private.imp_num(private.imp_txt(r, 'qty')); v_cost := private.imp_num(private.imp_txt(r, 'cost'));
    v_exp := private.imp_date(private.imp_txt(r, 'expiry'));
    if v_code is not null then
      select p.* into v_p from public.product_codes c join public.products p on p.id = c.product_id
       where c.organisation_id = v_me.organisation_id and c.code = v_code and p.archived_at is null;
    end if;
    if v_p.id is null and v_name is not null then
      select * into v_p from public.products where organisation_id = v_me.organisation_id and archived_at is null and lower(name) = lower(v_name)
         and (private.imp_txt(r, 'size') is null or lower(coalesce(size_label, '')) = lower(private.imp_txt(r, 'size')))
       order by created_at limit 1;
    end if;
    if v_p.id is null then v_msg := v_msg || 'Product not found (import products first)'::text; end if;
    if v_qty is null or v_qty = 'NaN' or v_qty <= 0 then v_msg := v_msg || 'Quantity missing'::text;
    elsif v_p.id is not null and v_p.sell_by = 'unit' and v_qty <> trunc(v_qty) then v_msg := v_msg || 'Unit products are counted in whole numbers'::text; end if;
    if v_cost = 'NaN' or v_cost < 0 then v_msg := v_msg || 'Cost price is not a number'::text; end if;
    if v_exp = 'infinity' then v_msg := v_msg || 'Expiry date not understood (use YYYY-MM-DD)'::text; end if;
    if cardinality(v_msg) > 0 then v_status := 'error';
    elsif v_cost is null then v_msg := v_msg || 'No cost price: stock value shows R0'::text; end if;

    if v_status = 'new' and p_commit then
      v_sup := private.imp_supplier(v_me.organisation_id, private.imp_txt(r, 'supplier'));
      v_b := public.receive_stock(p_shop_id, v_p.id, v_sup, coalesce(left(private.imp_txt(r, 'batch'), 40), 'IMPORT'),
                                  v_qty, round(coalesce(v_cost, 0) * 100)::bigint, v_exp, 'Stock import');
      update public.stock_batches set import_id = v_imp where id = v_b.id;
    end if;
    if v_status = 'new' then n_new := n_new + 1; else n_err := n_err + 1; end if;
    v_out := v_out || jsonb_build_object('row', i, 'status', v_status, 'name', coalesce(v_p.name, v_name, v_code), 'message', array_to_string(v_msg, '. '));
  end loop;
  if p_commit then
    if n_err > 0 then raise exception 'Fix the % rows in red first (or remove them from the file)', n_err; end if;
    update public.imports set rows_added = n_new where id = v_imp;
    perform public.log_event('import.stock', p_shop_id, jsonb_build_object('import_id', v_imp, 'added', n_new));
  end if;
  return jsonb_build_object('rows', v_out, 'new', n_new, 'duplicate', 0, 'error', n_err, 'import_id', v_imp);
end $$;

-- ── Members ──
-- Row keys: first_name, last_name, id_number, id_country, date_of_birth, phone, email, old_number, daily_limit, monthly_limit, notes.
-- Imported members are active (the old shop already approved them) and flagged: check ID + privacy notice on the first visit.
create or replace function public.import_members(p_rows jsonb, p_file text, p_shop_id uuid, p_commit boolean)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := private.imp_start('members', p_rows, p_file, p_shop_id, p_commit);
  v_shop public.shops; v_age int := (private.org_settings(v_me.organisation_id) ->> 'min_age')::int;
  r jsonb; i int := 0; v_out jsonb := '[]'::jsonb; v_status text; v_msg text[];
  v_seen text[] := '{}'; v_first text; v_last text; v_num text; v_type text; v_dob date; v_dob_col date; v_phone text; v_email text;
  v_hash text; v_daily numeric; v_monthly numeric; v_key text; v_m public.members; v_note text;
  v_imp uuid; n_new int := 0; n_dup int := 0; n_err int := 0;
begin
  if p_shop_id is null then raise exception 'Choose the members'' home shop'; end if;
  select * into v_shop from public.shops where id = p_shop_id;
  if p_commit then
    insert into public.imports (organisation_id, kind, shop_id, file_name, created_by)
    values (v_me.organisation_id, 'members', p_shop_id, left(trim(p_file), 200), v_me.id) returning id into v_imp;
  end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    i := i + 1; v_status := 'new'; v_msg := '{}'; v_hash := null; v_dob := null; v_type := null;
    v_first := private.imp_txt(r, 'first_name'); v_last := private.imp_txt(r, 'last_name');
    v_num := upper(regexp_replace(coalesce(private.imp_txt(r, 'id_number'), ''), '[\s-]', '', 'g'));
    v_dob_col := private.imp_date(private.imp_txt(r, 'date_of_birth'));
    v_phone := public.norm_phone(private.imp_txt(r, 'phone'));
    v_email := lower(private.imp_txt(r, 'email'));
    v_daily := private.imp_num(private.imp_txt(r, 'daily_limit')); v_monthly := private.imp_num(private.imp_txt(r, 'monthly_limit'));

    if v_first is null or length(v_first) > 60 then v_msg := v_msg || 'First name missing'::text; end if;
    if v_last is null or length(v_last) > 60 then v_msg := v_msg || 'Surname missing'::text; end if;
    if v_num <> '' then
      if v_num ~ '^[0-9]{13}$' then
        v_type := 'sa_id'; v_dob := public.sa_id_birth_date(v_num);
        if v_dob is null then v_msg := v_msg || 'SA ID number is not valid'::text; end if;
      elsif v_num ~ '^[A-Z0-9]{6,12}$' then
        v_type := 'passport';
      else
        v_msg := v_msg || 'ID number not understood (13-digit SA ID or 6 to 12 character passport)'::text;
      end if;
    end if;
    if v_dob_col = 'infinity' then v_msg := v_msg || 'Date of birth not understood (use YYYY-MM-DD)'::text;
    else v_dob := coalesce(v_dob, v_dob_col); end if;
    if v_dob is null and v_dob_col is distinct from 'infinity' and v_type is distinct from 'sa_id' then v_msg := v_msg || 'Needs a date of birth or SA ID number'::text;
    elsif v_dob is not null and v_dob <> 'infinity' and v_dob > (current_date - make_interval(years => v_age))::date then
      v_msg := v_msg || ('Younger than ' || v_age)::text;
    end if;
    if private.imp_txt(r, 'phone') is not null and coalesce(v_phone, '') !~ '^[0-9]{9,15}$' then v_msg := v_msg || 'Phone number not understood'::text; end if;
    if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_msg := v_msg || 'Email not valid'::text; end if;
    if v_daily = 'NaN' or v_daily <= 0 then v_msg := v_msg || 'Daily limit is not a number'::text; end if;
    if v_monthly = 'NaN' or v_monthly <= 0 then v_msg := v_msg || 'Monthly limit is not a number'::text; end if;
    if cardinality(v_msg) > 0 then v_status := 'error'; end if;

    if v_status = 'new' then
      if v_type is not null then v_hash := private.id_hash(v_me.organisation_id, v_type, v_num); end if;
      v_key := coalesce(v_hash, lower(v_first || ' ' || v_last) || '|' || v_dob);
      if v_key = any (v_seen) or (v_phone is not null and ('p:' || v_phone) = any (v_seen)) then
        v_status := 'duplicate'; v_msg := array['Same person appears earlier in this file'];
      elsif v_hash is not null and exists (select 1 from public.member_identity where organisation_id = v_me.organisation_id and id_number_hash = v_hash) then
        v_status := 'duplicate'; v_msg := array['Already a member (same ID number)'];
      elsif exists (select 1 from public.members where organisation_id = v_me.organisation_id
                      and ((v_phone is not null and phone = v_phone)
                        or (lower(first_name) = lower(v_first) and lower(last_name) = lower(v_last) and date_of_birth = v_dob))) then
        v_status := 'duplicate'; v_msg := array['Already a member (same phone, or same name and birthday)'];
      end if;
      v_seen := v_seen || v_key; if v_phone is not null then v_seen := v_seen || ('p:' || v_phone); end if;
    end if;
    if v_status = 'new' and v_type is null then v_msg := v_msg || 'No ID number: captured on the first visit'::text; end if;

    if v_status = 'new' and p_commit then
      v_note := concat_ws('. ', 'Imported from ' || left(trim(p_file), 80),
                          case when private.imp_txt(r, 'old_number') is not null then 'Old number ' || left(private.imp_txt(r, 'old_number'), 30) end,
                          left(private.imp_txt(r, 'notes'), 300));
      insert into public.members (organisation_id, home_shop_id, member_no, first_name, last_name, phone, email, date_of_birth,
                                  status, daily_limit_g, monthly_limit_g, notes, created_by, approved_by, approved_at, import_id, id_check_due)
      values (v_me.organisation_id, v_shop.id, v_shop.code || '-M' || private.pad_member_no(nextval('public.member_no_seq')),
              v_first, v_last, v_phone, v_email, v_dob, 'active', v_daily, v_monthly, left(v_note, 500), v_me.id, v_me.id, now(), v_imp, true)
      returning * into v_m;
      if v_type is not null then
        insert into public.member_identity (member_id, organisation_id, id_type, id_number_enc, id_number_hash, id_last4, id_country)
        values (v_m.id, v_me.organisation_id, v_type, extensions.pgp_sym_encrypt(v_num, private.vault_secret('member_id_key')),
                v_hash, right(v_num, 4), case when v_type = 'passport' then left(private.imp_txt(r, 'id_country'), 60) end);
      end if;
    end if;

    if v_status = 'new' then n_new := n_new + 1; elsif v_status = 'duplicate' then n_dup := n_dup + 1; else n_err := n_err + 1; end if;
    v_out := v_out || jsonb_build_object('row', i, 'status', v_status, 'name', concat_ws(' ', v_first, v_last), 'message', array_to_string(v_msg, '. '));
  end loop;
  if p_commit then
    if n_err > 0 then raise exception 'Fix the % rows in red first (or remove them from the file)', n_err; end if;
    update public.imports set rows_added = n_new, rows_skipped = n_dup where id = v_imp;
    perform public.log_event('import.members', p_shop_id, jsonb_build_object('import_id', v_imp, 'added', n_new, 'skipped', n_dup));
  end if;
  return jsonb_build_object('rows', v_out, 'new', n_new, 'duplicate', n_dup, 'error', n_err, 'import_id', v_imp);
end $$;

-- ── Undo a whole import (within 7 days) ──
-- Members nobody has touched yet are removed; ones that already bought, signed or earned points are archived instead.
-- Products are archived; whatever stock of the import is still on the shelf is taken off with a correction (sold stays sold).
create or replace function public.undo_import(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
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
end $$;

create or replace function public.imports_list()
returns table (id uuid, kind public.import_kind, file_name text, shop_name text, rows_added int, rows_skipped int,
               created_by text, created_at timestamptz, undone_at timestamptz, undo_note text, can_undo boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see imports'; end if;
  return query
    select i.id, i.kind, i.file_name, s.name, i.rows_added, i.rows_skipped, st.full_name, i.created_at, i.undone_at, i.undo_note,
           i.undone_at is null and i.created_at >= now() - interval '7 days'
      from public.imports i left join public.shops s on s.id = i.shop_id left join public.staff st on st.id = i.created_by
     where i.organisation_id = public.my_org_id() and (i.shop_id is null or public.can_access_shop(i.shop_id))
     order by i.created_at desc limit 50;
end $$;

-- ── First visit of an imported member: check the ID and take the privacy notice ──
-- With an ID on file, the number shown must match it; without one, it is captured now (same checks as a sign-up).
create or replace function public.confirm_member_id(p_member_id uuid, p_id_type text, p_id_number text, p_id_country text,
                                                    p_consent_version text, p_marketing_opt_in boolean)
returns public.members
language plpgsql security definer set search_path = public
as $$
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
end $$;

revoke all on function public.setup_status(), public.save_setup_step(text), public.import_products(jsonb, text, uuid, boolean),
  public.import_stock(jsonb, text, uuid, boolean), public.import_members(jsonb, text, uuid, boolean), public.undo_import(uuid),
  public.imports_list(), public.confirm_member_id(uuid, text, text, text, text, boolean) from public, anon;
grant execute on function public.setup_status(), public.save_setup_step(text), public.import_products(jsonb, text, uuid, boolean),
  public.import_stock(jsonb, text, uuid, boolean), public.import_members(jsonb, text, uuid, boolean), public.undo_import(uuid),
  public.imports_list(), public.confirm_member_id(uuid, text, text, text, text, boolean) to authenticated;

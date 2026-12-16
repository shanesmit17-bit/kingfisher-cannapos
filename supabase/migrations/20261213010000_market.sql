-- Road to launch step 4: KingFisher Market (Shane, 12 Dec 2026).
-- A private B2B trade floor inside CannaPOS. Suppliers sign up free, list products (photos, info, price, stock);
-- owners and managers order from one cart that splits per supplier. NO owner approval, NO spend limits.
--
-- No spaghetti: a market order IS a purchase order. market_place_order() calls the existing save_po + set_po_status,
-- and the shop receives with the existing receive_po_line, so stock batches + the stock ledger work exactly as today.
-- The market only adds: who the supplier is (market_suppliers), what they sell (market_listings), the supplier's side
-- of the order (purchase_orders.market_status), messages and ratings.
--
-- Suppliers are their own accounts (not staff of any business). They only ever see their own listings and the
-- orders placed with them, never a shop's sales, members or other suppliers. Everything goes through functions;
-- the new tables are not readable directly by app users.
-- Commission is built in at 0% (Shane: free to list, commission later). No seeds or clones.

-- ───────────── One category list for shops and the market ─────────────
create or replace function private.category_rows()
returns table (name text, sell_by public.sell_by, lim boolean, icon text, grp text)
language sql immutable set search_path = public as $$
  select c.name, c.sell_by::public.sell_by, c.lim, c.icon, c.grp from (values
    ('Flower', 'gram', true, 'flower', 'Cannabis'), ('Pre-rolls', 'unit', true, 'preroll', 'Cannabis'),
    ('Hash', 'gram', true, 'concentrate', 'Cannabis'), ('Concentrates', 'gram', true, 'concentrate', 'Cannabis'),
    ('Edibles', 'unit', false, 'edible', 'Infused'), ('Drinks', 'unit', false, 'edible', 'Infused'),
    ('THC oil', 'unit', false, 'oil', 'Infused'), ('Tinctures', 'unit', false, 'oil', 'Infused'),
    ('Topicals', 'unit', false, 'cbd', 'Infused'), ('CBD', 'unit', false, 'cbd', 'Infused'),
    ('Vapes', 'unit', false, 'vape', 'Vape'), ('Vape refills', 'unit', false, 'cartridge', 'Vape'),
    ('Seeds', 'unit', false, 'box', 'Grow'), ('Clones', 'unit', false, 'flower', 'Grow'), ('Grow supplies', 'unit', false, 'box', 'Grow'),
    ('Glass', 'unit', false, 'glass', 'Gear'), ('Papers & wraps', 'unit', false, 'accessory', 'Gear'),
    ('Grinders', 'unit', false, 'accessory', 'Gear'), ('Accessories', 'unit', false, 'accessory', 'Gear'),
    ('Merchandise', 'unit', false, 'box', 'Gear')
  ) as c(name, sell_by, lim, icon, grp)
$$;
revoke all on function private.category_rows() from public, anon, authenticated;

create or replace function public.category_catalogue()
returns table (name text, sell_by public.sell_by, counts_to_limit boolean, icon text, grp text, added boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  return query
  select c.name, c.sell_by, c.lim, c.icon, c.grp,
         exists (select 1 from public.categories x where x.organisation_id = public.my_org_id() and lower(x.name) = lower(c.name) and x.archived_at is null)
    from private.category_rows() c;
end $$;

-- Market categories: everything except seeds and clones (Shane, 10 Dec).
create or replace function private.market_category(p_name text)
returns table (name text, sell_by public.sell_by, lim boolean, icon text, grp text)
language sql immutable set search_path = public as $$
  select * from private.category_rows() c where lower(c.name) = lower(trim(p_name)) and c.name not in ('Seeds', 'Clones')
$$;
revoke all on function private.market_category(text) from public, anon, authenticated;

-- ───────────── Tables ─────────────
create type public.supplier_status as enum ('pending', 'approved', 'declined', 'suspended');

create table public.market_suppliers (
  id               uuid primary key default gen_random_uuid(),
  trading_name     text not null check (length(trim(trading_name)) between 2 and 120),
  legal_name       text check (legal_name is null or length(legal_name) <= 160),
  business_type    text check (business_type is null or business_type in ('individual', 'sole_prop', 'pty_ltd', 'co_op', 'club', 'other')),
  reg_no           text check (reg_no is null or length(reg_no) <= 40),
  vat_no           text check (vat_no is null or vat_no ~ '^4[0-9]{9}$'),
  about            text check (about is null or length(about) <= 1500),
  logo_path        text,
  contact_name     text not null check (length(trim(contact_name)) between 2 and 120),
  email            text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone            text check (phone is null or length(phone) <= 30),
  whatsapp         text check (whatsapp is null or length(whatsapp) <= 30),
  website          text check (website is null or length(website) <= 200),
  instagram        text check (instagram is null or length(instagram) <= 200),
  province         text check (province is null or province in ('Eastern Cape', 'Free State', 'Gauteng', 'KwaZulu-Natal', 'Limpopo', 'Mpumalanga', 'North West', 'Northern Cape', 'Western Cape')),
  city             text check (city is null or length(city) <= 80),
  address          text check (address is null or length(address) <= 300),
  collection       boolean not null default false,
  delivers_to      text[] not null default '{}',
  delivery_note    text check (delivery_note is null or length(delivery_note) <= 300),
  supply_types     text[] not null default '{}',
  min_order_cents  bigint not null default 0 check (min_order_cents >= 0),
  lead_days        int not null default 2 check (lead_days between 0 and 60),
  payment_terms    text check (payment_terms is null or length(payment_terms) <= 200),
  status           public.supplier_status not null default 'pending',
  review_note      text check (review_note is null or length(review_note) <= 500),
  approved_at      timestamptz,
  verified_at      timestamptz,             -- KingFisher Verified: documents checked by KingFisher (never "compliant")
  commission_pct   numeric(5,2) check (commission_pct is null or commission_pct between 0 and 50),  -- null = the market default
  popia_consent_at timestamptz not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create unique index market_suppliers_email_key on public.market_suppliers (lower(email));
create index market_suppliers_status_idx on public.market_suppliers (status);

create table public.market_supplier_users (
  user_id      uuid primary key,
  supplier_id  uuid not null references public.market_suppliers(id),
  role         text not null default 'owner' check (role in ('owner', 'staff')),
  full_name    text not null check (length(trim(full_name)) between 2 and 120),
  created_at   timestamptz not null default now()
);
create index market_supplier_users_supplier_idx on public.market_supplier_users (supplier_id);

create table public.market_documents (
  id           uuid primary key default gen_random_uuid(),
  supplier_id  uuid not null references public.market_suppliers(id),
  kind         text not null check (kind in ('cipc', 'id', 'vat', 'permit', 'lab', 'bank', 'other')),
  file_path    text not null,
  file_name    text not null check (length(file_name) <= 200),
  status       text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  note         text check (note is null or length(note) <= 300),
  uploaded_at  timestamptz not null default now(),
  reviewed_at  timestamptz
);
create index market_documents_supplier_idx on public.market_documents (supplier_id);

create table public.market_listings (
  id              uuid primary key default gen_random_uuid(),
  supplier_id     uuid not null references public.market_suppliers(id),
  category        text not null,
  sell_by         public.sell_by not null,
  name            text not null check (length(trim(name)) between 2 and 80),
  brand           text check (brand is null or length(brand) <= 80),
  strain          text check (strain is null or length(strain) <= 80),
  strain_type     text check (strain_type is null or strain_type in ('indica', 'sativa', 'hybrid', 'cbd')),
  thc_pct         numeric(5,2) check (thc_pct is null or thc_pct between 0 and 100),
  cbd_pct         numeric(5,2) check (cbd_pct is null or cbd_pct between 0 and 100),
  size_label      text check (size_label is null or length(size_label) <= 30),
  grams_per_unit  numeric(8,3) check (grams_per_unit is null or grams_per_unit > 0),
  grow_method     text check (grow_method is null or grow_method in ('indoor', 'greenhouse', 'outdoor', 'hydro', 'living_soil')),
  lab_tested      boolean not null default false,
  harvest_date    date,
  batch_no        text check (batch_no is null or length(batch_no) <= 40),
  description     text check (description is null or length(description) <= 3000),
  details         jsonb not null default '[]'::jsonb check (jsonb_typeof(details) = 'array' and jsonb_array_length(details) <= 12),  -- [{label, value}]
  photos          text[] not null default '{}' check (cardinality(photos) <= 8),
  price_cents     bigint not null check (price_cents > 0),            -- per gram or per unit
  min_qty         numeric(12,3) not null default 1 check (min_qty > 0),
  step_qty        numeric(12,3) not null default 1 check (step_qty > 0),
  qty_available   numeric(12,3) not null default 0 check (qty_available >= 0),
  lead_days       int check (lead_days is null or lead_days between 0 and 60),
  status          text not null default 'live' check (status in ('live', 'paused', 'archived')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index market_listings_supplier_idx on public.market_listings (supplier_id, status);
create index market_listings_live_idx on public.market_listings (category) where status = 'live';

-- The supplier's side of an order lives on the purchase order itself.
alter table public.purchase_orders
  add column market_supplier_id uuid references public.market_suppliers(id),
  add column market_status text check (market_status is null or market_status in ('placed', 'accepted', 'declined', 'dispatched', 'delivered', 'cancelled')),
  add column supplier_note text check (supplier_note is null or length(supplier_note) <= 500),
  add column waybill text check (waybill is null or length(waybill) <= 80),
  add column accepted_at timestamptz,
  add column dispatched_at timestamptz,
  add column delivered_at timestamptz,
  add column commission_cents bigint not null default 0;
create index purchase_orders_market_idx on public.purchase_orders (market_supplier_id, created_at desc) where market_supplier_id is not null;
alter table public.purchase_order_lines add column listing_id uuid references public.market_listings(id);

-- A shop's own supplier record and products remember the market supplier / listing they came from.
alter table public.suppliers add column market_supplier_id uuid references public.market_suppliers(id);
create unique index suppliers_market_key on public.suppliers (organisation_id, market_supplier_id) where market_supplier_id is not null;
alter table public.products add column market_listing_id uuid references public.market_listings(id);
create index products_market_idx on public.products (organisation_id, market_listing_id) where market_listing_id is not null;

create table public.market_messages (
  id          bigint generated always as identity primary key,
  po_id       uuid not null references public.purchase_orders(id),
  from_side   text not null check (from_side in ('shop', 'supplier')),
  author_name text not null,
  body        text not null check (length(trim(body)) between 1 and 1000),
  created_at  timestamptz not null default now()
);
create index market_messages_po_idx on public.market_messages (po_id, created_at);

create table public.market_ratings (
  po_id           uuid primary key references public.purchase_orders(id),
  supplier_id     uuid not null references public.market_suppliers(id),
  organisation_id uuid not null references public.organisations(id),
  stars           smallint not null check (stars between 1 and 5),
  quality         smallint check (quality between 1 and 5),
  accuracy        smallint check (accuracy between 1 and 5),
  delivery        smallint check (delivery between 1 and 5),
  comment         text check (comment is null or length(comment) <= 500),
  created_by      uuid references public.staff(id),
  created_at      timestamptz not null default now()
);
create index market_ratings_supplier_idx on public.market_ratings (supplier_id);

create table private.market_config (
  id              boolean primary key default true check (id),
  commission_pct  numeric(5,2) not null default 0 check (commission_pct between 0 and 50),
  updated_at      timestamptz not null default now()
);
insert into private.market_config default values;

do $do$
declare t text;
begin
  foreach t in array array['market_suppliers', 'market_supplier_users', 'market_documents', 'market_listings', 'market_messages', 'market_ratings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $do$;
create trigger audit_market_ratings after insert or update or delete on public.market_ratings for each row execute function public.audit_row();

-- ───────────── Who is signed in ─────────────
create or replace function public.my_supplier_id() returns uuid
language sql stable security definer set search_path = public as $$
  select u.supplier_id from public.market_supplier_users u where u.user_id = auth.uid()
$$;
revoke all on function public.my_supplier_id() from public, anon;
grant execute on function public.my_supplier_id() to authenticated;

-- A supplier who may act: signed in, linked, not declined or suspended. Pending suppliers can already build listings.
create or replace function private.require_supplier(p_owner boolean default false)
returns public.market_suppliers
language plpgsql stable security definer set search_path = public as $$
declare u public.market_supplier_users; s public.market_suppliers;
begin
  select * into u from public.market_supplier_users where user_id = auth.uid();
  if u.user_id is null then raise exception 'Sign in with your supplier account'; end if;
  if p_owner and u.role <> 'owner' then raise exception 'Only the account owner can change this'; end if;
  select * into s from public.market_suppliers where id = u.supplier_id;
  if s.status = 'declined' then raise exception 'This supplier application was declined. Contact KingFisher.'; end if;
  if s.status = 'suspended' then raise exception 'This supplier account is paused by KingFisher. Contact KingFisher.'; end if;
  return s;
end $$;
revoke all on function private.require_supplier(boolean) from public, anon, authenticated;

create or replace function private.supplier_rating(p_supplier uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('avg', round(avg(stars)::numeric, 1), 'count', count(*)) from public.market_ratings where supplier_id = p_supplier
$$;
revoke all on function private.supplier_rating(uuid) from public, anon, authenticated;

-- Public supplier card (what shops see).
create or replace function private.supplier_card(s public.market_suppliers) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('id', s.id, 'trading_name', s.trading_name, 'about', s.about, 'logo_path', s.logo_path,
    'province', s.province, 'city', s.city, 'collection', s.collection, 'delivers_to', to_jsonb(s.delivers_to), 'delivery_note', s.delivery_note,
    'supply_types', to_jsonb(s.supply_types), 'min_order_cents', s.min_order_cents, 'lead_days', s.lead_days, 'payment_terms', s.payment_terms,
    'verified', s.verified_at is not null, 'since', s.approved_at, 'rating', private.supplier_rating(s.id),
    'contact_name', s.contact_name, 'phone', s.phone, 'whatsapp', s.whatsapp, 'email', s.email, 'website', s.website)
$$;
revoke all on function private.supplier_card(public.market_suppliers) from public, anon, authenticated;

create or replace function private.listing_json(l public.market_listings) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(l) - 'supplier_id' || jsonb_build_object('supplier_id', l.supplier_id, 'sold_out', l.qty_available < l.min_qty)
$$;
revoke all on function private.listing_json(public.market_listings) from public, anon, authenticated;

-- ───────────── Supplier sign-up (edge function self-signup, kind = supplier) ─────────────
create or replace function public.supplier_signup(p jsonb, p_ip_hash text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_email text := lower(trim(coalesce(p ->> 'email', '')));
  v_name text := trim(coalesce(p ->> 'trading_name', ''));
  v_contact text := trim(coalesce(p ->> 'contact_name', ''));
  v_ip text := coalesce(nullif(trim(p_ip_hash), ''), 'unknown');
  v_types text[];
  s public.market_suppliers;
  v_err text;
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then return jsonb_build_object('error', 'Enter a valid email address'); end if;
  if length(v_name) not between 2 and 120 then return jsonb_build_object('error', 'Enter your trading name'); end if;
  if length(v_contact) not between 2 and 120 then return jsonb_build_object('error', 'Enter the contact person''s name'); end if;
  if (p ->> 'accept') is distinct from 'true' then return jsonb_build_object('error', 'Accept the supplier terms and privacy notice first'); end if;
  select coalesce(array_agg(x), '{}') into v_types from jsonb_array_elements_text(coalesce(p -> 'supply_types', '[]')) x
   where exists (select 1 from private.market_category(x));
  perform pg_advisory_xact_lock(hashtext(v_email));

  if (select count(*) from private.signup_attempts where ip_hash = v_ip and at > now() - interval '1 hour') >= 5 then
    v_err := 'Too many sign-ups from this connection. Try again in an hour.';
  elsif (select count(*) from private.signup_attempts where lower(email) = v_email and at > now() - interval '1 day') >= 3 then
    v_err := 'We already sent this email a few invites today. Check your inbox (and spam folder).';
  elsif exists (select 1 from public.staff st left join auth.users u on u.id = st.user_id where lower(coalesce(u.email, st.email)) = v_email) then
    v_err := 'That email already runs a CannaPOS shop. Use a separate email for your supplier account.';
  end if;
  insert into private.signup_attempts (ip_hash, email, ok) values (v_ip, v_email, v_err is null);
  if v_err is not null then return jsonb_build_object('error', v_err); end if;

  select * into s from public.market_suppliers where lower(email) = v_email;
  if s.id is not null then
    if s.status in ('declined', 'suspended') then return jsonb_build_object('error', 'This supplier account is closed. Contact KingFisher.'); end if;
    return jsonb_build_object('supplier_id', s.id, 'status', 'resend');
  end if;
  insert into public.market_suppliers (trading_name, contact_name, email, phone, province, supply_types, popia_consent_at)
  values (v_name, v_contact, v_email, nullif(trim(p ->> 'phone'), ''),
          (select x from unnest(array['Eastern Cape', 'Free State', 'Gauteng', 'KwaZulu-Natal', 'Limpopo', 'Mpumalanga', 'North West', 'Northern Cape', 'Western Cape']) x where x = p ->> 'province'),
          v_types, now())
  returning * into s;
  return jsonb_build_object('supplier_id', s.id, 'status', 'new');
end $$;
revoke all on function public.supplier_signup(jsonb, text) from public, anon, authenticated;
grant execute on function public.supplier_signup(jsonb, text) to service_role;

-- After sign-in: is this a supplier account, or one that can claim a supplier sign-up?
create or replace function public.supplier_session()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare u public.market_supplier_users; s public.market_suppliers; v_email text;
begin
  if auth.uid() is null then return null; end if;
  select * into u from public.market_supplier_users where user_id = auth.uid();
  if u.user_id is not null then
    select * into s from public.market_suppliers where id = u.supplier_id;
    return jsonb_build_object('supplier_id', s.id, 'trading_name', s.trading_name, 'status', s.status, 'verified', s.verified_at is not null,
                              'role', u.role, 'full_name', u.full_name);
  end if;
  if exists (select 1 from public.staff where user_id = auth.uid()) then return null; end if;
  select email into v_email from auth.users where id = auth.uid();
  select * into s from public.market_suppliers m
   where lower(m.email) = lower(v_email) and m.status in ('pending', 'approved')
     and not exists (select 1 from public.market_supplier_users x where x.supplier_id = m.id);
  if s.id is null then return null; end if;
  return jsonb_build_object('claim', true, 'trading_name', s.trading_name, 'contact_name', s.contact_name);
end $$;

create or replace function public.claim_supplier(p_full_name text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare s public.market_suppliers; v_email text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if exists (select 1 from public.staff where user_id = auth.uid()) then raise exception 'This account belongs to a shop'; end if;
  if exists (select 1 from public.market_supplier_users where user_id = auth.uid()) then return public.supplier_session(); end if;
  select email into v_email from auth.users where id = auth.uid();
  select * into s from public.market_suppliers m where lower(m.email) = lower(v_email) and m.status in ('pending', 'approved') for update;
  if s.id is null or exists (select 1 from public.market_supplier_users x where x.supplier_id = s.id) then raise exception 'There is no supplier sign-up for this email'; end if;
  insert into public.market_supplier_users (user_id, supplier_id, role, full_name)
  values (auth.uid(), s.id, 'owner', coalesce(nullif(trim(p_full_name), ''), s.contact_name));
  return public.supplier_session();
end $$;

-- ───────────── Supplier portal ─────────────
create or replace function public.supplier_home()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare s public.market_suppliers;
begin
  select * into s from public.market_suppliers where id = public.my_supplier_id();
  if s.id is null then raise exception 'Sign in with your supplier account'; end if;
  return jsonb_build_object(
    'supplier', to_jsonb(s) || jsonb_build_object('verified', s.verified_at is not null, 'rating', private.supplier_rating(s.id)),
    'listings', jsonb_build_object(
      'live', (select count(*) from public.market_listings where supplier_id = s.id and status = 'live' and qty_available >= min_qty),
      'sold_out', (select count(*) from public.market_listings where supplier_id = s.id and status = 'live' and qty_available < min_qty),
      'paused', (select count(*) from public.market_listings where supplier_id = s.id and status = 'paused')),
    'orders', jsonb_build_object(
      'new', (select count(*) from public.purchase_orders where market_supplier_id = s.id and market_status = 'placed'),
      'to_send', (select count(*) from public.purchase_orders where market_supplier_id = s.id and market_status = 'accepted'),
      'sales_30d_cents', (select coalesce(sum(l.qty * l.cost_cents), 0)::bigint from public.purchase_orders o join public.purchase_order_lines l on l.po_id = o.id
                           where o.market_supplier_id = s.id and o.market_status in ('accepted', 'dispatched', 'delivered') and o.accepted_at > now() - interval '30 days'),
      'shops', (select count(distinct o.organisation_id) from public.purchase_orders o where o.market_supplier_id = s.id and o.market_status in ('accepted', 'dispatched', 'delivered'))),
    'recent', coalesce((select jsonb_agg(r order by r.created_at desc) from (
        select o.id, o.po_no, o.market_status, o.created_at, sh.name as shop, org.name as business,
               (select coalesce(sum(l.qty * l.cost_cents), 0)::bigint from public.purchase_order_lines l where l.po_id = o.id) as total_cents
          from public.purchase_orders o join public.shops sh on sh.id = o.shop_id join public.organisations org on org.id = o.organisation_id
         where o.market_supplier_id = s.id order by o.created_at desc limit 6) r), '[]'::jsonb),
    'documents', coalesce((select jsonb_agg(to_jsonb(d) order by d.uploaded_at desc) from public.market_documents d where d.supplier_id = s.id), '[]'::jsonb));
end $$;

create or replace function public.supplier_save_profile(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare s public.market_suppliers := private.require_supplier(true); v_types text[]; v_regions text[];
begin
  if p ? 'supply_types' then
    select coalesce(array_agg(x), '{}') into v_types from jsonb_array_elements_text(p -> 'supply_types') x where exists (select 1 from private.market_category(x));
  end if;
  if p ? 'delivers_to' then
    select coalesce(array_agg(x), '{}') into v_regions from jsonb_array_elements_text(p -> 'delivers_to') x
     where x in ('Eastern Cape', 'Free State', 'Gauteng', 'KwaZulu-Natal', 'Limpopo', 'Mpumalanga', 'North West', 'Northern Cape', 'Western Cape');
  end if;
  if p ? 'vat_no' and nullif(trim(p ->> 'vat_no'), '') is not null and trim(p ->> 'vat_no') !~ '^4[0-9]{9}$' then
    raise exception 'A South African VAT number is 10 digits and starts with 4';
  end if;
  update public.market_suppliers set
    trading_name = case when p ? 'trading_name' then trim(p ->> 'trading_name') else trading_name end,
    legal_name = case when p ? 'legal_name' then nullif(trim(p ->> 'legal_name'), '') else legal_name end,
    business_type = case when p ? 'business_type' then nullif(p ->> 'business_type', '') else business_type end,
    reg_no = case when p ? 'reg_no' then nullif(trim(p ->> 'reg_no'), '') else reg_no end,
    vat_no = case when p ? 'vat_no' then nullif(trim(p ->> 'vat_no'), '') else vat_no end,
    about = case when p ? 'about' then nullif(trim(p ->> 'about'), '') else about end,
    logo_path = case when p ? 'logo_path' then nullif(p ->> 'logo_path', '') else logo_path end,
    contact_name = case when p ? 'contact_name' then trim(p ->> 'contact_name') else contact_name end,
    phone = case when p ? 'phone' then nullif(trim(p ->> 'phone'), '') else phone end,
    whatsapp = case when p ? 'whatsapp' then nullif(trim(p ->> 'whatsapp'), '') else whatsapp end,
    website = case when p ? 'website' then nullif(trim(p ->> 'website'), '') else website end,
    instagram = case when p ? 'instagram' then nullif(trim(p ->> 'instagram'), '') else instagram end,
    province = case when p ? 'province' then nullif(p ->> 'province', '') else province end,
    city = case when p ? 'city' then nullif(trim(p ->> 'city'), '') else city end,
    address = case when p ? 'address' then nullif(trim(p ->> 'address'), '') else address end,
    collection = case when p ? 'collection' then coalesce((p ->> 'collection')::boolean, false) else collection end,
    delivers_to = coalesce(v_regions, delivers_to),
    delivery_note = case when p ? 'delivery_note' then nullif(trim(p ->> 'delivery_note'), '') else delivery_note end,
    supply_types = coalesce(v_types, supply_types),
    min_order_cents = case when p ? 'min_order_cents' then greatest(coalesce((p ->> 'min_order_cents')::bigint, 0), 0) else min_order_cents end,
    lead_days = case when p ? 'lead_days' then coalesce((p ->> 'lead_days')::int, 2) else lead_days end,
    payment_terms = case when p ? 'payment_terms' then nullif(trim(p ->> 'payment_terms'), '') else payment_terms end,
    updated_at = now()
  where id = s.id;
  if p ? 'logo_path' and nullif(p ->> 'logo_path', '') is not null and split_part(p ->> 'logo_path', '/', 1) <> s.id::text then
    raise exception 'That logo doesn''t belong to this supplier';
  end if;
  return public.supplier_home();
end $$;

-- Documents are optional: reviewed ones earn the free KingFisher Verified badge.
create or replace function public.supplier_add_document(p_kind text, p_path text, p_name text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare s public.market_suppliers := private.require_supplier(true);
begin
  if split_part(coalesce(p_path, ''), '/', 1) <> s.id::text then raise exception 'That file doesn''t belong to this supplier'; end if;
  if (select count(*) from public.market_documents where supplier_id = s.id) >= 30 then raise exception 'Up to 30 documents'; end if;
  insert into public.market_documents (supplier_id, kind, file_path, file_name) values (s.id, p_kind, p_path, left(coalesce(nullif(trim(p_name), ''), 'Document'), 200));
  return public.supplier_home();
end $$;

create or replace function public.supplier_listings()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_sup uuid := public.my_supplier_id();
begin
  if v_sup is null then raise exception 'Sign in with your supplier account'; end if;
  return coalesce((select jsonb_agg(private.listing_json(l) || jsonb_build_object(
            'ordered_30d', (select coalesce(sum(pl.qty), 0) from public.purchase_order_lines pl join public.purchase_orders o on o.id = pl.po_id
                             where pl.listing_id = l.id and o.market_status in ('accepted', 'dispatched', 'delivered') and o.accepted_at > now() - interval '30 days'))
          order by (l.status = 'archived'), l.updated_at desc)
     from public.market_listings l where l.supplier_id = v_sup), '[]'::jsonb);
end $$;

create or replace function public.supplier_listing(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare l public.market_listings;
begin
  select * into l from public.market_listings where id = p_id and supplier_id = public.my_supplier_id();
  if l.id is null then raise exception 'Listing not found'; end if;
  return private.listing_json(l);
end $$;

-- Add or edit a listing (photos and product info included). Photos are uploaded first to market-photos/<supplier>/.
create or replace function public.save_listing(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  s public.market_suppliers := private.require_supplier();
  l public.market_listings;
  c record;
  v_photos text[];
  v_details jsonb;
  v_id uuid := nullif(p ->> 'id', '')::uuid;
begin
  select * into c from private.market_category(p ->> 'category');
  if c.name is null then raise exception 'Choose a category (seeds and clones aren''t sold on the market)'; end if;
  select coalesce(array_agg(x), '{}') into v_photos from jsonb_array_elements_text(coalesce(p -> 'photos', '[]')) x;
  if cardinality(v_photos) > 8 then raise exception 'Up to 8 photos per listing'; end if;
  if exists (select 1 from unnest(v_photos) x where x !~ ('^' || s.id::text || '/[0-9a-f-]{36}-[0-9]+\.jpg$')) then
    raise exception 'A photo doesn''t belong to this supplier';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('label', left(trim(d ->> 'label'), 40), 'value', left(trim(d ->> 'value'), 200))), '[]'::jsonb) into v_details
    from jsonb_array_elements(coalesce(p -> 'details', '[]')) d where nullif(trim(d ->> 'label'), '') is not null and nullif(trim(d ->> 'value'), '') is not null;
  if jsonb_array_length(v_details) > 12 then raise exception 'Up to 12 extra details'; end if;
  if coalesce((p ->> 'price_cents')::bigint, 0) <= 0 then raise exception 'Enter your price'; end if;
  perform private.check_qty(c.sell_by, coalesce((p ->> 'qty_available')::numeric, 0));
  perform private.check_qty(c.sell_by, coalesce((p ->> 'min_qty')::numeric, 1));
  perform private.check_qty(c.sell_by, coalesce((p ->> 'step_qty')::numeric, 1));
  if c.sell_by = 'unit' and c.lim and coalesce((p ->> 'grams_per_unit')::numeric, 0) <= 0 then
    raise exception 'Enter how many grams of cannabis are in one % item (needed for member limits)', lower(c.name);
  end if;

  if v_id is null then
    if (select count(*) from public.market_listings where supplier_id = s.id and status <> 'archived') >= 500 then raise exception 'Up to 500 listings'; end if;
    insert into public.market_listings (supplier_id, category, sell_by, name, price_cents) values (s.id, c.name, c.sell_by, trim(p ->> 'name'), (p ->> 'price_cents')::bigint)
    returning * into l;
  else
    select * into l from public.market_listings where id = v_id and supplier_id = s.id for update;
    if l.id is null then raise exception 'Listing not found'; end if;
  end if;
  update public.market_listings set
    category = c.name, sell_by = c.sell_by, name = trim(p ->> 'name'),
    brand = nullif(trim(p ->> 'brand'), ''), strain = nullif(trim(p ->> 'strain'), ''), strain_type = nullif(p ->> 'strain_type', ''),
    thc_pct = nullif(p ->> 'thc_pct', '')::numeric, cbd_pct = nullif(p ->> 'cbd_pct', '')::numeric,
    size_label = nullif(trim(p ->> 'size_label'), ''), grams_per_unit = nullif(p ->> 'grams_per_unit', '')::numeric,
    grow_method = nullif(p ->> 'grow_method', ''), lab_tested = coalesce((p ->> 'lab_tested')::boolean, false),
    harvest_date = nullif(p ->> 'harvest_date', '')::date, batch_no = nullif(trim(p ->> 'batch_no'), ''),
    description = nullif(trim(p ->> 'description'), ''), details = v_details, photos = v_photos,
    price_cents = (p ->> 'price_cents')::bigint,
    min_qty = coalesce(nullif(p ->> 'min_qty', '')::numeric, 1), step_qty = coalesce(nullif(p ->> 'step_qty', '')::numeric, 1),
    qty_available = coalesce(nullif(p ->> 'qty_available', '')::numeric, 0),
    lead_days = nullif(p ->> 'lead_days', '')::int,
    status = case when l.status = 'archived' then 'live' else l.status end,
    updated_at = now()
  where id = l.id returning * into l;
  return private.listing_json(l);
end $$;

-- Quick actions: pause, resume, archive (= remove, kept for order history), sold_out, set_qty.
create or replace function public.listing_action(p_id uuid, p_action text, p_qty numeric default null)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare s public.market_suppliers := private.require_supplier(); l public.market_listings;
begin
  select * into l from public.market_listings where id = p_id and supplier_id = s.id for update;
  if l.id is null then raise exception 'Listing not found'; end if;
  if p_action = 'pause' then update public.market_listings set status = 'paused', updated_at = now() where id = l.id returning * into l;
  elsif p_action = 'resume' then update public.market_listings set status = 'live', updated_at = now() where id = l.id returning * into l;
  elsif p_action = 'archive' then update public.market_listings set status = 'archived', updated_at = now() where id = l.id returning * into l;
  elsif p_action = 'sold_out' then update public.market_listings set qty_available = 0, updated_at = now() where id = l.id returning * into l;
  elsif p_action = 'set_qty' then
    if coalesce(p_qty, -1) < 0 then raise exception 'Enter how much you have'; end if;
    perform private.check_qty(l.sell_by, p_qty);
    update public.market_listings set qty_available = p_qty, updated_at = now() where id = l.id returning * into l;
  else raise exception 'Unknown action';
  end if;
  return private.listing_json(l);
end $$;

-- ───────────── Orders: shared detail for both sides ─────────────
create or replace function private.market_order_json(o public.purchase_orders, p_side text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', o.id, 'po_no', o.po_no, 'status', o.status, 'market_status', o.market_status, 'note', o.note,
    'supplier_note', o.supplier_note, 'waybill', o.waybill, 'created_at', o.created_at, 'sent_at', o.sent_at,
    'accepted_at', o.accepted_at, 'dispatched_at', o.dispatched_at, 'delivered_at', o.delivered_at, 'closed_at', o.closed_at,
    'total_cents', (select coalesce(sum(round(l.qty * l.cost_cents)), 0)::bigint from public.purchase_order_lines l where l.po_id = o.id),
    'lines', coalesce((select jsonb_agg(jsonb_build_object('id', l.id, 'listing_id', l.listing_id, 'product_id', case when p_side = 'shop' then l.product_id end,
                         'name', coalesce(ml.name, pr.name), 'sell_by', coalesce(ml.sell_by, pr.sell_by), 'size_label', coalesce(ml.size_label, pr.size_label),
                         'photo', ml.photos[1], 'qty', l.qty, 'cost_cents', l.cost_cents, 'received_qty', l.received_qty,
                         'needs_price', p_side = 'shop' and not pr.active and pr.price_cents = 0) order by coalesce(ml.name, pr.name))
                  from public.purchase_order_lines l join public.products pr on pr.id = l.product_id left join public.market_listings ml on ml.id = l.listing_id
                 where l.po_id = o.id), '[]'::jsonb),
    'shop', (select jsonb_build_object('name', sh.name, 'business', org.name, 'address', sh.address, 'phone', sh.phone, 'email', sh.email,
                                       'ordered_by', (select full_name from public.staff where id = o.created_by))
               from public.shops sh join public.organisations org on org.id = sh.organisation_id where sh.id = o.shop_id),
    'supplier', (select private.supplier_card(s) from public.market_suppliers s where s.id = o.market_supplier_id),
    'messages', coalesce((select jsonb_agg(jsonb_build_object('from', m.from_side, 'author', m.author_name, 'body', m.body, 'at', m.created_at) order by m.created_at)
                            from public.market_messages m where m.po_id = o.id), '[]'::jsonb),
    'rating', (select to_jsonb(r) - 'organisation_id' - 'created_by' from public.market_ratings r where r.po_id = o.id))
$$;
revoke all on function private.market_order_json(public.purchase_orders, text) from public, anon, authenticated;

create or replace function public.supplier_orders(p_filter text default 'open')
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare v_sup uuid := public.my_supplier_id();
begin
  if v_sup is null then raise exception 'Sign in with your supplier account'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'po_no', o.po_no, 'market_status', o.market_status, 'created_at', o.created_at,
            'shop', sh.name, 'business', org.name, 'lines', (select count(*) from public.purchase_order_lines l where l.po_id = o.id),
            'total_cents', (select coalesce(sum(round(l.qty * l.cost_cents)), 0)::bigint from public.purchase_order_lines l where l.po_id = o.id))
          order by o.created_at desc)
     from public.purchase_orders o join public.shops sh on sh.id = o.shop_id join public.organisations org on org.id = o.organisation_id
    where o.market_supplier_id = v_sup
      and (p_filter = 'all' or (p_filter = 'open' and o.market_status in ('placed', 'accepted', 'dispatched'))
           or (p_filter = 'done' and o.market_status in ('delivered', 'declined', 'cancelled')))), '[]'::jsonb);
end $$;

create or replace function public.supplier_order(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare o public.purchase_orders;
begin
  select * into o from public.purchase_orders where id = p_id and market_supplier_id = public.my_supplier_id();
  if o.id is null then raise exception 'Order not found'; end if;
  return private.market_order_json(o, 'supplier');
end $$;

-- accept (takes the stock off the listing; at 0 it shows sold out by itself), decline (with a reason), dispatch.
create or replace function public.supplier_order_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare s public.market_suppliers := private.require_supplier(); o public.purchase_orders; r record; v_pct numeric;
begin
  select * into o from public.purchase_orders where id = p_id and market_supplier_id = s.id for update;
  if o.id is null then raise exception 'Order not found'; end if;
  if p_action = 'accept' then
    if o.market_status <> 'placed' then raise exception 'This order is no longer waiting for you'; end if;
    for r in select l.qty, ml.* from public.purchase_order_lines l join public.market_listings ml on ml.id = l.listing_id where l.po_id = o.id for update of ml loop
      if r.qty_available < r.qty then raise exception 'Not enough % left (% available). Update your stock or decline the order.', r.name, r.qty_available; end if;
      update public.market_listings set qty_available = qty_available - r.qty, updated_at = now() where id = r.id;
    end loop;
    v_pct := coalesce(s.commission_pct, (select commission_pct from private.market_config));
    update public.purchase_orders set market_status = 'accepted', accepted_at = now(), supplier_note = coalesce(nullif(trim(p ->> 'note'), ''), supplier_note),
           commission_cents = round((select coalesce(sum(l.qty * l.cost_cents), 0) from public.purchase_order_lines l where l.po_id = o.id) * v_pct / 100)
     where id = o.id returning * into o;
  elsif p_action = 'decline' then
    if o.market_status <> 'placed' then raise exception 'Only a new order can be declined. Message the shop instead.'; end if;
    if nullif(trim(p ->> 'note'), '') is null then raise exception 'Tell the shop why you can''t take the order'; end if;
    update public.purchase_orders set market_status = 'declined', supplier_note = trim(p ->> 'note'), status = 'cancelled', closed_at = now()
     where id = o.id returning * into o;
  elsif p_action = 'dispatch' then
    if o.market_status <> 'accepted' then raise exception 'Accept the order before sending it'; end if;
    update public.purchase_orders set market_status = 'dispatched', dispatched_at = now(), waybill = nullif(trim(p ->> 'waybill'), ''),
           supplier_note = coalesce(nullif(trim(p ->> 'note'), ''), supplier_note)
     where id = o.id returning * into o;
  else raise exception 'Unknown action';
  end if;
  return private.market_order_json(o, 'supplier');
end $$;

-- Market rules on the shared purchase order (both sides go through the existing PO functions).
create or replace function private.market_po_rules() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.market_supplier_id is null then return new; end if;
  if new.status = 'cancelled' and old.status <> 'cancelled' and new.market_status is not distinct from old.market_status then
    if old.market_status in ('accepted', 'dispatched') then
      raise exception 'The supplier already accepted this order. Send them a message to cancel it.';
    end if;
    new.market_status := 'cancelled';
  end if;
  if new.status in ('part_received', 'received') and old.status = 'sent' and old.market_status = 'placed' then
    raise exception 'Wait for the supplier to accept the order before receiving it';
  end if;
  if new.status = 'received' and old.status <> 'received' then
    new.market_status := 'delivered'; new.delivered_at := now();
  elsif new.status = 'part_received' and old.market_status = 'accepted' then
    new.market_status := 'dispatched'; new.dispatched_at := coalesce(old.dispatched_at, now());
  end if;
  return new;
end $$;
revoke all on function private.market_po_rules() from public, anon, authenticated;
create trigger market_po_rules before update on public.purchase_orders for each row execute function private.market_po_rules();

-- ───────────── Shop side (owners + managers; budtenders never see it) ─────────────
create or replace function public.market_browse(p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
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
              limit 300) x), '[]'::jsonb),
    'categories', coalesce((select jsonb_agg(jsonb_build_object('name', c.category, 'count', c.n) order by c.n desc)
       from (select l.category, count(*) n from public.market_listings l join public.market_suppliers s on s.id = l.supplier_id
              where s.status = 'approved' and l.status = 'live' group by l.category) c), '[]'::jsonb),
    'suppliers', (select count(*) from public.market_suppliers where status = 'approved'));
end $$;

create or replace function public.market_listing(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare l public.market_listings; s public.market_suppliers;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can use the market'; end if;
  select * into l from public.market_listings where id = p_id and status <> 'archived';
  select * into s from public.market_suppliers where id = l.supplier_id and status = 'approved';
  if l.id is null or s.id is null then raise exception 'This product is no longer on the market'; end if;
  return jsonb_build_object('listing', private.listing_json(l), 'supplier', private.supplier_card(s),
    'more', coalesce((select jsonb_agg(private.listing_json(x) order by x.updated_at desc) from (
               select * from public.market_listings where supplier_id = s.id and status = 'live' and id <> l.id order by updated_at desc limit 8) x), '[]'::jsonb),
    'my_product', (select jsonb_build_object('id', pr.id, 'name', pr.name) from public.products pr
                    where pr.organisation_id = public.my_org_id() and pr.market_listing_id = l.id and pr.archived_at is null limit 1),
    'last_ordered', (select max(o.created_at) from public.purchase_order_lines pl join public.purchase_orders o on o.id = pl.po_id
                      where pl.listing_id = l.id and o.organisation_id = public.my_org_id()));
end $$;

create or replace function public.market_supplier(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare s public.market_suppliers;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can use the market'; end if;
  select * into s from public.market_suppliers where id = p_id and status = 'approved';
  if s.id is null then raise exception 'Supplier not found'; end if;
  return jsonb_build_object('supplier', private.supplier_card(s),
    'listings', coalesce((select jsonb_agg(private.listing_json(l) order by l.qty_available < l.min_qty, l.category, l.name)
                            from public.market_listings l where l.supplier_id = s.id and l.status = 'live'), '[]'::jsonb),
    'reviews', coalesce((select jsonb_agg(jsonb_build_object('stars', r.stars, 'comment', r.comment, 'at', r.created_at) order by r.created_at desc)
                           from (select * from public.market_ratings where supplier_id = s.id and comment is not null order by created_at desc limit 10) r), '[]'::jsonb),
    'my_orders', (select count(*) from public.purchase_orders o where o.market_supplier_id = s.id and o.organisation_id = public.my_org_id()));
end $$;

-- The shop's own supplier record for a market supplier (made the first time they order).
create or replace function private.market_shop_supplier(p_org uuid, s public.market_suppliers) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; v_name text := left(s.trading_name, 120);
begin
  select id into v from public.suppliers where organisation_id = p_org and market_supplier_id = s.id;
  if v is not null then
    update public.suppliers set archived_at = null where id = v and archived_at is not null;
    return v;
  end if;
  select id into v from public.suppliers where organisation_id = p_org and lower(name) = lower(v_name) and market_supplier_id is null;
  if v is not null then
    update public.suppliers set market_supplier_id = s.id, archived_at = null where id = v;
    return v;
  end if;
  insert into public.suppliers (organisation_id, name, contact_name, phone, email, notes)
  values (p_org, v_name, s.contact_name, coalesce(s.phone, s.whatsapp), s.email, 'KingFisher Market supplier')
  returning id into v;
  update public.suppliers set market_supplier_id = s.id where id = v;
  return v;
end $$;
revoke all on function private.market_shop_supplier(uuid, public.market_suppliers) from public, anon, authenticated;

-- The shop's own product for a listing. A new one starts switched off (not on the till) until the shop sets its selling price.
create or replace function private.market_shop_product(p_org uuid, p_staff uuid, l public.market_listings, p_brand text) returns uuid
language plpgsql security definer set search_path = public as $$
declare v uuid; c record; v_cat uuid;
begin
  select id into v from public.products where organisation_id = p_org and market_listing_id = l.id and archived_at is null limit 1;
  if v is not null then return v; end if;
  select * into c from private.category_rows() where name = l.category;
  select id into v_cat from public.categories where organisation_id = p_org and lower(name) = lower(l.category) and archived_at is null;
  if v_cat is null then
    update public.categories set archived_at = null where organisation_id = p_org and lower(name) = lower(l.category) returning id into v_cat;
  end if;
  if v_cat is null then
    insert into public.categories (organisation_id, name, sell_by, counts_to_limit, icon, sort)
    values (p_org, c.name, c.sell_by, c.lim, c.icon, coalesce((select max(sort) from public.categories where organisation_id = p_org), 0) + 10)
    returning id into v_cat;
  end if;
  insert into public.products (organisation_id, category_id, name, brand, strain, strain_type, thc_pct, cbd_pct, size_label, sell_by, price_cents,
                               counts_to_limit, grams_per_unit, description, active, created_by, market_listing_id)
  values (p_org, v_cat, l.name, coalesce(l.brand, p_brand), l.strain, l.strain_type, l.thc_pct, l.cbd_pct, l.size_label, l.sell_by, 0,
          c.lim, case when c.lim and l.sell_by = 'unit' then coalesce(l.grams_per_unit, 1) end, left(l.description, 1000), false, p_staff, l.id)
  returning id into v;
  return v;
end $$;
revoke all on function private.market_shop_product(uuid, uuid, public.market_listings, text) from public, anon, authenticated;

-- One cart, one order per supplier. p_items = [{listing_id, qty}]. No approval and no spend limit (Shane).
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
      v_total := v_total + v_qty * l.price_cents;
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

-- The market side of one purchase order, for the shop's order page.
create or replace function public.market_order(p_po_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare o public.purchase_orders;
begin
  if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can see orders'; end if;
  select * into o from public.purchase_orders where id = p_po_id and organisation_id = public.my_org_id() and market_supplier_id is not null;
  if o.id is null or not public.can_access_shop(o.shop_id) then raise exception 'Order not found'; end if;
  return private.market_order_json(o, 'shop');
end $$;

-- Messages on an order, from either side.
create or replace function public.market_message(p_po_id uuid, p_body text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare o public.purchase_orders; v_me public.staff := public.current_staff(); v_sup uuid := public.my_supplier_id(); v_side text; v_name text;
begin
  select * into o from public.purchase_orders where id = p_po_id and market_supplier_id is not null;
  if o.id is null then raise exception 'Order not found'; end if;
  if v_sup is not null and o.market_supplier_id = v_sup then
    perform private.require_supplier();
    v_side := 'supplier'; v_name := (select trading_name from public.market_suppliers where id = v_sup);
  elsif v_me.id is not null and public.is_manager_or_owner() and o.organisation_id = v_me.organisation_id and public.can_access_shop(o.shop_id) then
    v_side := 'shop'; v_name := v_me.full_name || ' · ' || (select name from public.shops where id = o.shop_id);
  else
    raise exception 'Order not found';
  end if;
  if length(trim(coalesce(p_body, ''))) = 0 then raise exception 'Type a message'; end if;
  if (select count(*) from public.market_messages where po_id = o.id) >= 200 then raise exception 'This order has too many messages'; end if;
  insert into public.market_messages (po_id, from_side, author_name, body) values (o.id, v_side, v_name, left(trim(p_body), 1000));
  return private.market_order_json(o, v_side);
end $$;

-- Rate a supplier once the order arrived (only shops that received an order can rate).
create or replace function public.market_rate(p_po_id uuid, p jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); o public.purchase_orders;
begin
  select * into o from public.purchase_orders where id = p_po_id and organisation_id = v_me.organisation_id and market_supplier_id is not null;
  if o.id is null or not public.can_access_shop(o.shop_id) then raise exception 'Order not found'; end if;
  if o.status not in ('part_received', 'received') then raise exception 'Rate the supplier once the order has arrived'; end if;
  if coalesce((p ->> 'stars')::int, 0) not between 1 and 5 then raise exception 'Choose 1 to 5 stars'; end if;
  insert into public.market_ratings (po_id, supplier_id, organisation_id, stars, quality, accuracy, delivery, comment, created_by)
  values (o.id, o.market_supplier_id, o.organisation_id, (p ->> 'stars')::int, nullif(p ->> 'quality', '')::int, nullif(p ->> 'accuracy', '')::int,
          nullif(p ->> 'delivery', '')::int, nullif(trim(p ->> 'comment'), ''), v_me.id)
  on conflict (po_id) do update set stars = excluded.stars, quality = excluded.quality, accuracy = excluded.accuracy,
         delivery = excluded.delivery, comment = excluded.comment, created_at = now();
  return private.market_order_json(o, 'shop');
end $$;

-- ───────────── KingFisher Console: suppliers ─────────────
create or replace function public.console_market()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  perform private.require_platform_admin();
  return jsonb_build_object(
    'commission_pct', (select commission_pct from private.market_config),
    'totals', jsonb_build_object(
      'pending', (select count(*) from public.market_suppliers where status = 'pending'),
      'approved', (select count(*) from public.market_suppliers where status = 'approved'),
      'verified', (select count(*) from public.market_suppliers where verified_at is not null and status = 'approved'),
      'listings', (select count(*) from public.market_listings l join public.market_suppliers s on s.id = l.supplier_id where l.status = 'live' and s.status = 'approved'),
      'orders_30d', (select count(*) from public.purchase_orders where market_supplier_id is not null and created_at > now() - interval '30 days'),
      'gmv_30d_cents', (select coalesce(sum(l.qty * l.cost_cents), 0)::bigint from public.purchase_orders o join public.purchase_order_lines l on l.po_id = o.id
                         where o.market_status in ('accepted', 'dispatched', 'delivered') and o.accepted_at > now() - interval '30 days'),
      'commission_30d_cents', (select coalesce(sum(commission_cents), 0) from public.purchase_orders where market_status in ('accepted', 'dispatched', 'delivered') and accepted_at > now() - interval '30 days')),
    'suppliers', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'trading_name', s.trading_name, 'contact_name', s.contact_name, 'email', s.email,
                  'phone', s.phone, 'province', s.province, 'status', s.status, 'verified', s.verified_at is not null, 'created_at', s.created_at,
                  'supply_types', to_jsonb(s.supply_types), 'linked', exists (select 1 from public.market_supplier_users u where u.supplier_id = s.id),
                  'docs_pending', (select count(*) from public.market_documents d where d.supplier_id = s.id and d.status = 'pending'),
                  'listings', (select count(*) from public.market_listings l where l.supplier_id = s.id and l.status = 'live'),
                  'orders', (select count(*) from public.purchase_orders o where o.market_supplier_id = s.id),
                  'rating', private.supplier_rating(s.id))
                order by (s.status = 'pending') desc, s.created_at desc) from public.market_suppliers s), '[]'::jsonb));
end $$;

create or replace function public.console_market_supplier(p_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare s public.market_suppliers;
begin
  perform private.require_platform_admin();
  select * into s from public.market_suppliers where id = p_id;
  if s.id is null then raise exception 'Supplier not found'; end if;
  return jsonb_build_object('supplier', to_jsonb(s) || jsonb_build_object('verified', s.verified_at is not null, 'rating', private.supplier_rating(s.id)),
    'users', coalesce((select jsonb_agg(jsonb_build_object('full_name', u.full_name, 'role', u.role, 'since', u.created_at)) from public.market_supplier_users u where u.supplier_id = s.id), '[]'::jsonb),
    'documents', coalesce((select jsonb_agg(to_jsonb(d) order by d.uploaded_at desc) from public.market_documents d where d.supplier_id = s.id), '[]'::jsonb),
    'listings', coalesce((select jsonb_agg(private.listing_json(l) order by l.updated_at desc) from public.market_listings l where l.supplier_id = s.id and l.status <> 'archived'), '[]'::jsonb));
end $$;

-- approve | decline {note} | suspend {note} | reinstate | verify | unverify | doc {doc_id, status, note} | commission {pct|null} | default_commission {pct}
create or replace function public.console_market_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare s public.market_suppliers;
begin
  perform private.require_platform_admin();
  if p_action = 'default_commission' then
    if coalesce((p ->> 'pct')::numeric, -1) not between 0 and 50 then raise exception 'Commission: 0 to 50%%'; end if;
    update private.market_config set commission_pct = (p ->> 'pct')::numeric, updated_at = now();
    return public.console_market();
  end if;
  select * into s from public.market_suppliers where id = p_id for update;
  if s.id is null then raise exception 'Supplier not found'; end if;
  if p_action = 'approve' then
    update public.market_suppliers set status = 'approved', approved_at = coalesce(approved_at, now()), review_note = nullif(trim(p ->> 'note'), ''), updated_at = now() where id = s.id;
  elsif p_action in ('decline', 'suspend') then
    if nullif(trim(p ->> 'note'), '') is null then raise exception 'Add a short reason'; end if;
    update public.market_suppliers set status = case when p_action = 'decline' then 'declined'::public.supplier_status else 'suspended'::public.supplier_status end,
           review_note = trim(p ->> 'note'), updated_at = now() where id = s.id;
  elsif p_action = 'reinstate' then
    update public.market_suppliers set status = case when approved_at is null then 'pending'::public.supplier_status else 'approved'::public.supplier_status end, updated_at = now() where id = s.id;
  elsif p_action = 'verify' then
    if not exists (select 1 from public.market_documents where supplier_id = s.id and status = 'approved') then raise exception 'Approve at least one document first'; end if;
    update public.market_suppliers set verified_at = now(), updated_at = now() where id = s.id;
  elsif p_action = 'unverify' then
    update public.market_suppliers set verified_at = null, updated_at = now() where id = s.id;
  elsif p_action = 'doc' then
    if p ->> 'status' not in ('approved', 'rejected', 'pending') then raise exception 'Document: approved, rejected or pending'; end if;
    update public.market_documents set status = p ->> 'status', note = nullif(trim(p ->> 'note'), ''), reviewed_at = now()
     where id = (p ->> 'doc_id')::uuid and supplier_id = s.id;
    if not found then raise exception 'Document not found'; end if;
  elsif p_action = 'commission' then
    if p ->> 'pct' is not null and (p ->> 'pct')::numeric not between 0 and 50 then raise exception 'Commission: 0 to 50%%'; end if;
    update public.market_suppliers set commission_pct = (p ->> 'pct')::numeric, updated_at = now() where id = s.id;
  else raise exception 'Unknown action';
  end if;
  return public.console_market_supplier(s.id);
end $$;

do $do$
declare f text;
begin
  foreach f in array array[
    'public.supplier_session()', 'public.claim_supplier(text)', 'public.supplier_home()', 'public.supplier_save_profile(jsonb)',
    'public.supplier_add_document(text, text, text)', 'public.supplier_listings()', 'public.supplier_listing(uuid)', 'public.save_listing(jsonb)',
    'public.listing_action(uuid, text, numeric)', 'public.supplier_orders(text)', 'public.supplier_order(uuid)', 'public.supplier_order_action(uuid, text, jsonb)',
    'public.market_browse(jsonb)', 'public.market_listing(uuid)', 'public.market_supplier(uuid)', 'public.market_place_order(uuid, jsonb, text)',
    'public.market_order(uuid)', 'public.market_message(uuid, text)', 'public.market_rate(uuid, jsonb)',
    'public.console_market()', 'public.console_market_supplier(uuid)', 'public.console_market_action(uuid, text, jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $do$;

-- ───────────── Storage: listing photos (public, like product photos) and supplier documents (private) ─────────────
do $do$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('market-photos', 'market-photos', true, 2097152, array['image/jpeg'])
    on conflict (id) do update set public = true, file_size_limit = 2097152, allowed_mime_types = array['image/jpeg'];
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('supplier-docs', 'supplier-docs', false, 10485760, array['application/pdf', 'image/jpeg', 'image/png'])
    on conflict (id) do update set public = false, file_size_limit = 10485760, allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png'];

    execute $p$create policy market_photos_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'market-photos' and (storage.foldername(name))[1] = public.my_supplier_id()::text)$p$;
    execute $p$create policy market_photos_delete on storage.objects for delete to authenticated
      using (bucket_id = 'market-photos' and (storage.foldername(name))[1] = public.my_supplier_id()::text)$p$;
    execute $p$create policy supplier_docs_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'supplier-docs' and (storage.foldername(name))[1] = public.my_supplier_id()::text)$p$;
    execute $p$create policy supplier_docs_read on storage.objects for select to authenticated
      using (bucket_id = 'supplier-docs' and ((storage.foldername(name))[1] = public.my_supplier_id()::text or public.is_platform_admin()))$p$;
  end if;
end $do$;

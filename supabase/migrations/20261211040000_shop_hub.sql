-- Shop hub: fuller shop details (business, contact, hours, socials), archive/restore,
-- staff phone numbers, and renaming tills.

-- ───────────── Shop details ─────────────
alter table public.shops
  add column legal_name      text check (legal_name is null or length(trim(legal_name)) between 2 and 160),
  add column reg_number      text check (reg_number is null or length(trim(reg_number)) between 4 and 40),
  add column licence_number  text check (licence_number is null or length(trim(licence_number)) between 2 and 60),
  add column phone           text check (phone is null or phone ~ '^\+?[0-9 ()-]{9,20}$'),
  add column email           text check (email is null or email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  add column website         text check (website is null or website ~* '^https?://[^\s]{3,200}$'),
  add column facebook        text check (facebook is null or facebook ~* '^https?://[^\s]{3,200}$'),
  add column instagram       text check (instagram is null or instagram ~* '^https?://[^\s]{3,200}$'),
  add column tiktok          text check (tiktok is null or tiktok ~* '^https?://[^\s]{3,200}$'),
  add column whatsapp        text check (whatsapp is null or whatsapp ~ '^\+?[0-9 ()-]{9,20}$'),
  add column opening_hours   jsonb check (opening_hours is null or jsonb_typeof(opening_hours) = 'object'),
  add column archived_by     uuid references public.staff(id);

revoke insert, update on public.shops from authenticated;
grant insert (organisation_id, name, code, address, vat_number, timezone,
              legal_name, reg_number, licence_number, phone, email, website, facebook, instagram, tiktok, whatsapp, opening_hours)
  on public.shops to authenticated;
grant update (name, address, vat_number, timezone,
              legal_name, reg_number, licence_number, phone, email, website, facebook, instagram, tiktok, whatsapp, opening_hours)
  on public.shops to authenticated;

-- Archive / restore go through functions so the last open shop can't be closed and the actor is recorded.
create or replace function public.set_shop_archived(p_shop_id uuid, p_archived boolean)
returns void language plpgsql security definer set search_path = public
as $$
declare v_shop public.shops;
begin
  if not public.is_owner() then raise exception 'Only the owner can archive or restore a shop'; end if;
  select * into v_shop from public.shops where id = p_shop_id and organisation_id = public.my_org_id() for update;
  if v_shop.id is null then raise exception 'Shop not found'; end if;
  if p_archived then
    if v_shop.archived_at is not null then return; end if;
    if not exists (select 1 from public.shops where organisation_id = v_shop.organisation_id and archived_at is null and id <> v_shop.id) then
      raise exception 'You can''t archive your only open shop';
    end if;
    if exists (select 1 from public.staff where shop_id = v_shop.id and active) then
      raise exception 'Move or deactivate this shop''s staff first';
    end if;
    update public.tills set revoked_at = now(), revoked_by = (public.current_staff()).id where shop_id = v_shop.id and revoked_at is null;
    update public.shops set archived_at = now(), archived_by = (public.current_staff()).id where id = v_shop.id;
  else
    update public.shops set archived_at = null, archived_by = null where id = v_shop.id;
  end if;
end $$;

-- ───────────── Staff phone numbers ─────────────
alter table public.staff
  add column phone text check (phone is null or phone ~ '^\+?[0-9 ()-]{9,20}$');

-- Owner can set anyone's phone; a manager can set it for staff in their own shop (not the owner's).
create or replace function public.set_staff_phone(p_staff_id uuid, p_phone text)
returns void language plpgsql security definer set search_path = public
as $$
declare v_row public.staff; v_phone text := nullif(trim(coalesce(p_phone, '')), '');
begin
  select * into v_row from public.staff where id = p_staff_id and organisation_id = public.my_org_id();
  if v_row.id is null or not public.is_manager_or_owner()
     or (public.my_role() = 'manager' and (v_row.role = 'owner' or v_row.shop_id is distinct from public.my_shop_id())) then
    raise exception 'Staff member not found';
  end if;
  if v_phone is not null and v_phone !~ '^\+?[0-9 ()-]{9,20}$' then raise exception 'Enter a valid phone number'; end if;
  update public.staff set phone = v_phone where id = v_row.id;
end $$;

-- ───────────── Rename a till (device name) ─────────────
create or replace function public.rename_till(p_till_id uuid, p_name text)
returns void language plpgsql security definer set search_path = public
as $$
declare v_shop uuid; v_name text := trim(coalesce(p_name, ''));
begin
  select shop_id into v_shop from public.tills where id = p_till_id;
  if v_shop is null or not (public.is_manager_or_owner() and public.can_access_shop(v_shop)) then raise exception 'Till not found'; end if;
  if length(v_name) not between 1 and 60 then raise exception 'Give the till a name of up to 60 characters'; end if;
  update public.tills set name = v_name where id = p_till_id;
end $$;

revoke all on function public.set_shop_archived(uuid, boolean), public.set_staff_phone(uuid, text), public.rename_till(uuid, text) from public, anon;
grant execute on function public.set_shop_archived(uuid, boolean), public.set_staff_phone(uuid, text), public.rename_till(uuid, text) to authenticated;

-- Receipts also show the shop phone and registered company name.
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
                         'batch_code', b.batch_code) order by l.name, b.batch_code)
                       from public.sale_lines l join public.stock_batches b on b.id = l.batch_id where l.sale_id = v_s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'amount_cents', amount_cents, 'tendered_cents', tendered_cents))
                          from public.sale_payments where sale_id = v_s.id), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('amount_cents', r.amount_cents, 'method', r.method, 'reason', r.reason, 'created_at', r.created_at,
                          'staff_name', (select full_name from public.staff where id = r.staff_id)) order by r.created_at)
                         from public.refunds r where r.sale_id = v_s.id), '[]'::jsonb)
  );
end $$;

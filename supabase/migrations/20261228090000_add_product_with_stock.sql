-- Shane, 28 Dec: batch numbers are gone from the app, and Add product can book the first stock in too.
-- Every sale and stock movement still points at a stock_batches row (cost, supplier, expiry), so its code is now made up here.

-- A delivery without a number gets a hidden one instead of an error.
create or replace function private.require_batch_code()
returns trigger language plpgsql set search_path = public as $$
begin
  if length(trim(coalesce(new.batch_code, ''))) < 1 then
    new.batch_code := 'AUTO-' || upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
  end if;
  return new;
end $$;

-- Receive stock: same as before, without asking for a batch number.
CREATE OR REPLACE FUNCTION public.receive_delivery(p_shop_id uuid, p_po_id uuid, p_supplier_id uuid, p_other_text text, p_lines jsonb, p_delivery_note text DEFAULT NULL::text, p_close boolean DEFAULT false, p_keep_open_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_me public.staff := private.require_lead(); v_po public.purchase_orders; v_sup uuid; v_src text; v_other text := nullif(trim(p_other_text), '');
  v_rec public.stock_receipts; v_line jsonb; v_pl public.purchase_order_lines; v_prod uuid; v_p public.products; v_b public.stock_batches;
  v_qty numeric; v_sell bigint; v_n int := 0; v_outstanding boolean; v_status public.po_status; v_note text; v_reason text := nullif(trim(coalesce(p_keep_open_reason, '')), '');
begin
  if not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then raise exception 'Add at least one item that arrived'; end if;
  if jsonb_array_length(p_lines) > 60 then raise exception 'Too many lines in one delivery'; end if;
  if length(coalesce(p_delivery_note, '')) > 500 then raise exception 'The delivery note is too long'; end if;

  if p_po_id is not null then
    select * into v_po from public.purchase_orders where id = p_po_id and organisation_id = v_me.organisation_id for update;
    if v_po.id is null or v_po.shop_id <> p_shop_id then raise exception 'Order not found'; end if;
    if v_po.status not in ('sent', 'part_received') then raise exception 'Only a sent order can be received'; end if;
    v_sup := v_po.supplier_id; v_src := 'po';
  elsif p_supplier_id is not null then
    if not exists (select 1 from public.suppliers where id = p_supplier_id and organisation_id = v_me.organisation_id and archived_at is null) then raise exception 'Choose a supplier'; end if;
    v_sup := p_supplier_id; v_src := 'supplier';
  elsif v_other is not null and length(v_other) >= 2 then
    v_sup := private.other_supplier(v_me.organisation_id); v_src := 'other';
  else
    raise exception 'Say where this delivery came from: an order, a supplier or Other';
  end if;
  v_note := concat_ws(' · ', case when v_src = 'po' then v_po.po_no end, case when v_src = 'other' then 'From: ' || v_other end, nullif(trim(p_delivery_note), ''));

  insert into public.stock_receipts (organisation_id, shop_id, po_id, supplier_id, source, other_text, delivery_note, closed_order, keep_open_reason, received_by)
  values (v_me.organisation_id, p_shop_id, p_po_id, v_sup, v_src, case when v_src = 'other' then left(v_other, 120) end, nullif(trim(p_delivery_note), ''),
          coalesce(p_close, false), v_reason, v_me.id)
  returning * into v_rec;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    v_qty := coalesce((v_line ->> 'qty')::numeric, 0);
    if v_qty <= 0 then raise exception 'Enter how much arrived on every line'; end if;
    if v_src = 'po' then
      select * into v_pl from public.purchase_order_lines where id = (v_line ->> 'po_line_id')::uuid and po_id = v_po.id;
      if v_pl.id is null then raise exception 'That item is not on this order'; end if;
      v_prod := v_pl.product_id;
    else
      v_prod := (v_line ->> 'product_id')::uuid;
      v_pl := null;
    end if;
    select * into v_p from public.products where id = v_prod and organisation_id = v_me.organisation_id and archived_at is null;
    if v_p.id is null then raise exception 'Product not found'; end if;

    v_sell := nullif(v_line ->> 'sell_cents', '')::bigint;
    -- null = leave the price alone; anything typed must be a real price.
    if v_sell is not null and v_sell <= 0 then raise exception 'Enter a selling price above R0 for %', v_p.name; end if;
    if (not v_p.active or v_p.price_cents = 0) and coalesce(v_sell, 0) <= 0 then
      raise exception 'Enter the selling price of % (it is not on sale yet)', v_p.name;
    end if;

    v_b := public.receive_stock(p_shop_id, v_p.id, v_sup, v_line ->> 'batch_code', v_qty, (v_line ->> 'cost_cents')::bigint,
                                nullif(v_line ->> 'expiry', '')::date, v_note);
    update public.stock_batches set receipt_id = v_rec.id, po_line_id = v_pl.id where id = v_b.id;
    if v_pl.id is not null then
      update public.purchase_order_lines set received_qty = received_qty + v_qty where id = v_pl.id;
    end if;
    if v_sell is not null and (not v_p.active or v_p.price_cents is distinct from v_sell) then
      update public.products set price_cents = v_sell, active = true where id = v_p.id;
    end if;
    v_n := v_n + 1;
  end loop;

  if v_src = 'po' then
    v_outstanding := exists (select 1 from public.purchase_order_lines where po_id = v_po.id and received_qty < qty);
    if v_outstanding and not p_close and length(coalesce(v_reason, '')) < 3 then
      raise exception 'Something is still outstanding. Close the order, or say why it stays open';
    end if;
    v_status := case when v_outstanding and not p_close then 'part_received'::public.po_status else 'received'::public.po_status end;
    perform set_config('app.receiving_receipt', v_rec.id::text, true);
    perform set_config('app.receiving_reason', coalesce(v_reason, ''), true);
    update public.purchase_orders set status = v_status, closed_at = case when v_status = 'received' then now() else null end where id = v_po.id returning * into v_po;
    perform set_config('app.receiving_receipt', '', true);
    perform set_config('app.receiving_reason', '', true);
  end if;

  return jsonb_build_object('receipt_id', v_rec.id, 'lines', v_n, 'po_status', v_po.status, 'po_no', v_po.po_no, 'closed', coalesce(v_po.status = 'received', false));
end $function$;

-- Slips no longer carry the batch, so tills that still have the old page open stop printing it too.
CREATE OR REPLACE FUNCTION public.sale_receipt(p_sale_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
                         'refunded_cents', (select coalesce(sum(rl.amount_cents), 0) from public.refund_lines rl where rl.sale_line_id = l.id)) order by l.name, b.received_at)
                       from public.sale_lines l join public.stock_batches b on b.id = l.batch_id where l.sale_id = v_s.id), '[]'::jsonb),
    'payments', coalesce((select jsonb_agg(jsonb_build_object('method', method, 'amount_cents', amount_cents, 'tendered_cents', tendered_cents))
                          from public.sale_payments where sale_id = v_s.id), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object('amount_cents', r.amount_cents, 'method', r.method, 'reason', r.reason, 'created_at', r.created_at,
                          'staff_name', (select full_name from public.staff where id = r.staff_id)) order by r.created_at)
                         from public.refunds r where r.sale_id = v_s.id), '[]'::jsonb)
  );
end $function$;

-- Add product + its first stock in one go: both are saved, or neither. Sent again after a lost connection, it returns the first answer.
create function public.add_product_with_stock(p_ref uuid, p_shop_id uuid, p jsonb, p_codes text[], p_stock jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v jsonb := private.once_get('add_product', p_ref); v_p public.products; v_sup uuid := (p_stock ->> 'supplier_id')::uuid;
begin
  if v is not null then return v; end if;
  v_p := public.save_product(null, p, p_codes);
  if nullif(trim(p_stock ->> 'new_supplier'), '') is not null then
    v_sup := (public.save_supplier(null, p_stock ->> 'new_supplier', '', '', '', '', false)).id;
  end if;
  perform public.receive_delivery(p_shop_id, null::uuid, v_sup, p_stock ->> 'other_text',
    jsonb_build_array(jsonb_build_object('product_id', v_p.id, 'qty', p_stock -> 'qty', 'cost_cents', p_stock -> 'cost_cents', 'expiry', p_stock ->> 'expiry')),
    p_stock ->> 'delivery_note', false, null::text);
  v := to_jsonb(v_p);
  perform private.once_put('add_product', p_ref, p_shop_id, v);
  return v;
end $$;
revoke all on function public.add_product_with_stock(uuid, uuid, jsonb, text[], jsonb) from public, anon;
grant execute on function public.add_product_with_stock(uuid, uuid, jsonb, text[], jsonb) to authenticated;

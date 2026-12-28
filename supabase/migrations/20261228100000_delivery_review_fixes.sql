-- CodeRabbit's review of the batch number removal (PR 39/40).

-- A long delivery note no longer stops a delivery: the receipt keeps all of it, the copies on the stock lines are cut to what fits there.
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
  values (v_me.organisation_id, p_shop_id, v_p.id, p_supplier_id, upper(trim(p_batch_code)), p_cost_cents, p_qty, p_expiry, v_me.id, nullif(left(trim(p_note), 500), ''))
  returning * into v_b;
  insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, created_by)
  values (v_me.organisation_id, p_shop_id, v_p.id, v_b.id, p_qty, 'receive', nullif(left(trim(p_note), 300), ''), v_me.id);
  return v_b;
end $$;

-- Every new product goes through here, with or without first stock (p_stock null), so a lost answer never adds the same product twice.
create or replace function public.add_product_with_stock(p_ref uuid, p_shop_id uuid, p jsonb, p_codes text[], p_stock jsonb) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v jsonb := private.once_get('add_product', p_ref); v_p public.products; v_sup uuid := (p_stock ->> 'supplier_id')::uuid;
begin
  if v is not null then return v; end if;
  v_p := public.save_product(null, p, p_codes);
  if jsonb_typeof(p_stock) = 'object' then
    if nullif(trim(p_stock ->> 'new_supplier'), '') is not null then
      v_sup := (public.save_supplier(null, p_stock ->> 'new_supplier', '', '', '', '', false)).id;
    end if;
    perform public.receive_delivery(p_shop_id, null::uuid, v_sup, p_stock ->> 'other_text',
      jsonb_build_array(jsonb_build_object('product_id', v_p.id, 'qty', p_stock -> 'qty', 'cost_cents', p_stock -> 'cost_cents', 'expiry', p_stock ->> 'expiry')),
      p_stock ->> 'delivery_note', false, null::text);
  end if;
  v := to_jsonb(v_p);
  perform private.once_put('add_product', p_ref, p_shop_id, v);
  return v;
end $$;

-- A product added while no shop was known has no shop to check: its answer can still be given back to the same business.
create or replace function private.once_get(p_kind text, p_ref uuid) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v private.sent_once; v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if p_ref is null then raise exception 'Missing reference'; end if;
  perform pg_advisory_xact_lock(hashtextextended('once:' || p_ref::text, 0));
  select * into v from private.sent_once where ref = p_ref;
  if v.ref is null then return null; end if;
  if v.staff_id <> v_me.id or v.kind <> p_kind or not (public.can_access_shop(v.shop_id) or (v.kind = 'add_product' and v.shop_id is null)) then
    raise exception 'This was already sent. Refresh and check before trying again.';
  end if;
  return v.result;
end $$;
create or replace function public.settle_once(p_ref uuid) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare v private.sent_once; v_me public.staff := public.current_staff();
begin
  if v_me.id is null or not public.session_ok() then raise exception 'Sign in first'; end if;
  if p_ref is null then raise exception 'Missing reference'; end if;
  perform pg_advisory_xact_lock(hashtextextended('once:' || p_ref::text, 0));
  select * into v from private.sent_once where ref = p_ref;
  if v.ref is null then
    insert into private.sent_once (ref, staff_id, kind, result) values (p_ref, v_me.id, 'closed', 'null');
    return jsonb_build_object('done', false);
  end if;
  -- A colleague on the same till may finish what someone else started, but nobody from another business.
  if v.staff_id <> v_me.id and not exists (select 1 from public.staff s where s.id = v.staff_id and s.organisation_id = v_me.organisation_id) then
    raise exception 'This was already sent. Refresh and check before trying again.';
  end if;
  if v.kind = 'closed' then return jsonb_build_object('done', false); end if;
  if not (public.can_access_shop(v.shop_id) or (v.kind = 'add_product' and v.shop_id is null)) then return jsonb_build_object('done', true, 'hidden', true); end if; -- moved to another shop since
  return jsonb_build_object('done', true, 'result', v.result);
end $$;

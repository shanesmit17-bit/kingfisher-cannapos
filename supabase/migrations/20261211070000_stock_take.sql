-- Stock take (Shane, 11 Dec): owners, managers AND budtenders can start and count a stock take.
-- Flow: start (whole shop or one category) → count products (type or scan) → submit → a manager/owner reviews the
-- differences and approves → the stock ledger is corrected with 'count' lines. Nothing changes stock before approval.
-- Budtenders count "blind": they never see what the system expects, so counts are honest.
-- Sales can carry on during a count: each line remembers what the system said at the moment it was counted,
-- and approval applies only the difference found at that moment.

create type public.stock_take_status as enum ('counting', 'submitted', 'approved', 'cancelled');

create table public.stock_takes (
  id              uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  shop_id         uuid not null references public.shops(id),
  category_id     uuid references public.categories(id),          -- null = every product
  status          public.stock_take_status not null default 'counting',
  note            text check (note is null or length(note) <= 300),
  started_by      uuid not null references public.staff(id),
  started_at      timestamptz not null default now(),
  submitted_by    uuid references public.staff(id),
  submitted_at    timestamptz,
  closed_by       uuid references public.staff(id),
  closed_at       timestamptz
);
create unique index stock_takes_one_open on public.stock_takes (shop_id) where status in ('counting', 'submitted');
create index stock_takes_shop_time_idx on public.stock_takes (shop_id, started_at desc);

create table public.stock_take_lines (
  id              uuid primary key default gen_random_uuid(),
  take_id         uuid not null references public.stock_takes(id),
  product_id      uuid not null references public.products(id),
  counted_qty     numeric(12,3) not null check (counted_qty >= 0),
  system_qty      numeric(12,3) not null,                          -- what the system said when this was counted
  note            text check (note is null or length(note) <= 200),
  counted_by      uuid not null references public.staff(id),
  counted_at      timestamptz not null default now(),
  applied_delta   numeric(12,3),                                   -- filled in on approval
  apply_note      text,
  unique (take_id, product_id)
);

create trigger audit_stock_takes after insert or update or delete on public.stock_takes for each row execute function public.audit_row();

alter table public.stock_takes enable row level security;
alter table public.stock_take_lines enable row level security;
create policy stock_takes_read on public.stock_takes for select to authenticated using (public.can_access_shop(shop_id));
-- Lines are read through stock_take_sheet (which hides expected numbers from budtenders), so no direct read.
revoke all on public.stock_takes, public.stock_take_lines from anon, authenticated;
grant select on public.stock_takes to authenticated;
grant all on public.stock_takes, public.stock_take_lines to service_role;

create or replace function private.on_hand(p_shop_id uuid, p_product_id uuid) returns numeric
language sql stable security definer set search_path = public
as $$
  select coalesce(sum(m.qty_delta), 0) from public.stock_moves m join public.stock_batches b on b.id = m.batch_id
   where b.shop_id = p_shop_id and b.product_id = p_product_id
$$;
revoke all on function private.on_hand(uuid, uuid) from public, anon, authenticated;

create or replace function private.take_for(p_take_id uuid, p_lock boolean) returns public.stock_takes
language plpgsql security definer set search_path = public
as $$
declare v public.stock_takes;
begin
  if p_lock then select * into v from public.stock_takes where id = p_take_id for update;
  else select * into v from public.stock_takes where id = p_take_id; end if;
  if v.id is null or not public.session_ok() or not public.can_access_shop(v.shop_id) then raise exception 'Stock take not found'; end if;
  return v;
end $$;
revoke all on function private.take_for(uuid, boolean) from public, anon, authenticated;

-- Start a stock take (anyone signed in at the shop).
create or replace function public.start_stock_take(p_shop_id uuid, p_category_id uuid, p_note text)
returns public.stock_takes
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v public.stock_takes;
begin
  if v_me.id is null or not public.session_ok() or not public.can_access_shop(p_shop_id) then raise exception 'No access to this shop'; end if;
  if p_category_id is not null and not exists (select 1 from public.categories where id = p_category_id and organisation_id = v_me.organisation_id) then
    raise exception 'Category not found';
  end if;
  if exists (select 1 from public.stock_takes where shop_id = p_shop_id and status in ('counting', 'submitted')) then
    raise exception 'A stock take is already open for this shop. Finish or cancel it first.';
  end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  insert into public.stock_takes (organisation_id, shop_id, category_id, note, started_by)
  values (v_me.organisation_id, p_shop_id, p_category_id, nullif(trim(coalesce(p_note, '')), ''), v_me.id)
  returning * into v;
  return v;
end $$;

-- The count sheet: every product in scope, what was counted, and (managers/owners only) what the system expects.
create or replace function public.stock_take_sheet(p_take_id uuid)
returns table (product_id uuid, name text, category_id uuid, category_name text, sell_by public.sell_by, size_label text, image_path text,
               counted_qty numeric, counted_by_name text, counted_at timestamptz, note text,
               system_qty numeric, on_hand_now numeric, cost_cents bigint, applied_delta numeric, apply_note text)
language plpgsql stable security definer set search_path = public
as $$
declare v public.stock_takes := private.take_for(p_take_id, false); v_lead boolean := public.is_manager_or_owner();
begin
  return query
    select p.id, p.name, p.category_id, c.name, p.sell_by, p.size_label, p.image_path,
           l.counted_qty, st.full_name, l.counted_at, l.note,
           case when v_lead then l.system_qty end,
           case when v_lead then private.on_hand(v.shop_id, p.id) end,
           case when v_lead then (select b.cost_cents from public.stock_batches b where b.shop_id = v.shop_id and b.product_id = p.id order by b.received_at desc limit 1) end,
           l.applied_delta, l.apply_note
      from public.products p
      join public.categories c on c.id = p.category_id
      left join public.stock_take_lines l on l.take_id = v.id and l.product_id = p.id
      left join public.staff st on st.id = l.counted_by
     where p.organisation_id = v.organisation_id
       and (v.category_id is null or p.category_id = v.category_id)
       and ((p.archived_at is null and p.active) or l.id is not null)
     order by c.sort, p.name;
end $$;

-- Record (or correct) the count for one product.
create or replace function public.count_stock_take_line(p_take_id uuid, p_product_id uuid, p_qty numeric, p_note text)
returns void
language plpgsql security definer set search_path = public
as $$
declare v public.stock_takes := private.take_for(p_take_id, true); v_me public.staff := public.current_staff(); v_p public.products;
begin
  if v.status <> 'counting' then raise exception 'This stock take is no longer open for counting'; end if;
  select * into v_p from public.products where id = p_product_id and organisation_id = v.organisation_id;
  if v_p.id is null or (v.category_id is not null and v_p.category_id <> v.category_id) then raise exception 'That product isn''t part of this stock take'; end if;
  if p_qty is null then
    delete from public.stock_take_lines where take_id = v.id and product_id = v_p.id;  -- clear a mistaken count
    return;
  end if;
  if p_qty < 0 then raise exception 'A count cannot be negative'; end if;
  perform private.check_qty(v_p.sell_by, p_qty);
  insert into public.stock_take_lines (take_id, product_id, counted_qty, system_qty, note, counted_by)
  values (v.id, v_p.id, p_qty, private.on_hand(v.shop_id, v_p.id), nullif(trim(coalesce(p_note, '')), ''), v_me.id)
  on conflict (take_id, product_id) do update
    set counted_qty = excluded.counted_qty, system_qty = excluded.system_qty, note = excluded.note,
        counted_by = excluded.counted_by, counted_at = now();
end $$;

-- Hand in the count (anyone). A manager/owner can send it back for recounting.
create or replace function public.submit_stock_take(p_take_id uuid, p_reopen boolean)
returns void
language plpgsql security definer set search_path = public
as $$
declare v public.stock_takes := private.take_for(p_take_id, true); v_me public.staff := public.current_staff();
begin
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  if coalesce(p_reopen, false) then
    if not public.is_manager_or_owner() then raise exception 'Only a manager or owner can reopen a stock take'; end if;
    if v.status <> 'submitted' then raise exception 'Only a handed-in stock take can be reopened'; end if;
    update public.stock_takes set status = 'counting', submitted_by = null, submitted_at = null where id = v.id;
    return;
  end if;
  if v.status <> 'counting' then raise exception 'This stock take was already handed in'; end if;
  if not exists (select 1 from public.stock_take_lines where take_id = v.id) then raise exception 'Count at least one product first'; end if;
  update public.stock_takes set status = 'submitted', submitted_by = v_me.id, submitted_at = now() where id = v.id;
end $$;

-- Cancel: a manager/owner any time before approval; the person who started it while still counting.
create or replace function public.cancel_stock_take(p_take_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare v public.stock_takes := private.take_for(p_take_id, true); v_me public.staff := public.current_staff();
begin
  if v.status not in ('counting', 'submitted') then raise exception 'This stock take is already closed'; end if;
  if not (public.is_manager_or_owner() or (v.started_by = v_me.id and v.status = 'counting')) then
    raise exception 'Ask a manager to cancel this stock take';
  end if;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.stock_takes set status = 'cancelled', closed_by = v_me.id, closed_at = now() where id = v.id;
end $$;

-- Approve: correct the stock ledger for every counted product. Shortages come off the oldest batches first,
-- extra stock goes onto the newest batch. Products that were not counted stay as they are.
create or replace function public.approve_stock_take(p_take_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v public.stock_takes := private.take_for(p_take_id, true); v_me public.staff := private.require_lead();
  l record; b record; v_delta numeric; v_left numeric; v_take numeric; v_batch uuid;
  v_changed int := 0; v_skipped int := 0; v_note text;
begin
  if v.status not in ('counting', 'submitted') then raise exception 'This stock take is already closed'; end if;
  if not exists (select 1 from public.stock_take_lines where take_id = v.id) then raise exception 'Nothing was counted yet'; end if;
  v_note := 'Stock take ' || to_char(v.started_at at time zone 'Africa/Johannesburg', 'DD Mon YYYY');
  for l in select * from public.stock_take_lines where take_id = v.id order by counted_at for update loop
    v_delta := l.counted_qty - l.system_qty;
    if v_delta = 0 then
      update public.stock_take_lines set applied_delta = 0 where id = l.id;
      continue;
    end if;
    -- Lock this product's batches so a sale can't slip in between.
    perform 1 from public.stock_batches where shop_id = v.shop_id and product_id = l.product_id for update;
    if v_delta > 0 then
      select id into v_batch from public.stock_batches where shop_id = v.shop_id and product_id = l.product_id order by received_at desc limit 1;
      if v_batch is null then
        update public.stock_take_lines set applied_delta = 0, apply_note = 'No delivery recorded for this product yet: receive it under Stock' where id = l.id;
        v_skipped := v_skipped + 1;
        continue;
      end if;
      insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, created_by)
      values (v.organisation_id, v.shop_id, l.product_id, v_batch, v_delta, 'count', v_note, v_me.id);
      update public.stock_take_lines set applied_delta = v_delta where id = l.id;
    else
      v_left := -v_delta;
      for b in
        select sb.id, coalesce((select sum(qty_delta) from public.stock_moves where batch_id = sb.id), 0) as qty
          from public.stock_batches sb
         where sb.shop_id = v.shop_id and sb.product_id = l.product_id
         order by sb.expiry_date nulls last, sb.received_at
      loop
        exit when v_left <= 0;
        continue when b.qty <= 0;
        v_take := least(b.qty, v_left);
        insert into public.stock_moves (organisation_id, shop_id, product_id, batch_id, qty_delta, reason, note, created_by)
        values (v.organisation_id, v.shop_id, l.product_id, b.id, -v_take, 'count', v_note, v_me.id);
        v_left := v_left - v_take;
      end loop;
      update public.stock_take_lines set applied_delta = v_delta + v_left,
        apply_note = case when v_left > 0 then 'Stock was already lower by the time of approval' end
       where id = l.id;
    end if;
    v_changed := v_changed + 1;
  end loop;
  update public.stock_takes set status = 'approved', closed_by = v_me.id, closed_at = now(),
         submitted_by = coalesce(submitted_by, v_me.id), submitted_at = coalesce(submitted_at, now())
   where id = v.id;
  return jsonb_build_object('changed', v_changed - v_skipped, 'skipped', v_skipped,
                            'counted', (select count(*) from public.stock_take_lines where take_id = v.id));
end $$;

revoke all on function public.start_stock_take(uuid, uuid, text), public.stock_take_sheet(uuid), public.count_stock_take_line(uuid, uuid, numeric, text),
  public.submit_stock_take(uuid, boolean), public.cancel_stock_take(uuid), public.approve_stock_take(uuid) from public, anon;
grant execute on function public.start_stock_take(uuid, uuid, text), public.stock_take_sheet(uuid), public.count_stock_take_line(uuid, uuid, numeric, text),
  public.submit_stock_take(uuid, boolean), public.cancel_stock_take(uuid), public.approve_stock_take(uuid) to authenticated;

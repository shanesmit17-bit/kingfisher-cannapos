-- Tills menu: add a till without pairing, rename, move shop, pair / unpair a device, remove.
-- A device is "paired" when it holds the till secret; till_secrets keeps only its hash. paired_at shows the state in the menu.

alter table public.tills add column if not exists paired_at timestamptz;
-- Never cleared: once a device has been paired it may hold offline sales, so the till keeps its ID and shop for good.
alter table public.tills add column if not exists first_paired_at timestamptz;
update public.tills t set paired_at = t.registered_at
where t.paired_at is null and exists (select 1 from public.till_secrets s where s.till_id = t.id);
update public.tills set first_paired_at = coalesce(paired_at, registered_at) where first_paired_at is null and (paired_at is not null or last_seen_at is not null);

-- Same rule everywhere: a manager or owner who can access the till's shop. Locks the till row so changes to one till run in order.
create or replace function private.till_guard(p_till_id uuid)
returns public.tills language plpgsql security definer set search_path = public
as $$
declare v public.tills;
begin
  select * into v from public.tills where id = p_till_id for update;
  if v.id is null or not (public.is_manager_or_owner() and public.can_access_shop(v.shop_id)) then
    raise exception 'Till not found';
  end if;
  return v;
end $$;
revoke execute on function private.till_guard(uuid) from public, anon, authenticated;

-- register_till now also marks the till as paired.
create or replace function public.register_till(p_shop_id uuid, p_name text)
returns table (till_id uuid, till_secret text)
language plpgsql security definer set search_path = public, extensions
as $$
declare v_id uuid; v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then
    raise exception 'Only a manager or owner of this shop can register a till';
  end if;
  insert into public.tills (shop_id, name, registered_by, paired_at, first_paired_at) values (p_shop_id, trim(p_name), (public.current_staff()).id, now(), now()) returning id into v_id;
  insert into public.till_secrets (till_id, secret_hash) values (v_id, encode(extensions.digest(v_secret, 'sha256'), 'hex'));
  return query select v_id, v_secret;
end $$;

-- Add a till to the list without pairing a device yet.
create or replace function public.add_till(p_shop_id uuid, p_name text)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v_id uuid;
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then
    raise exception 'Only a manager or owner of this shop can add a till';
  end if;
  insert into public.tills (shop_id, name, registered_by) values (p_shop_id, trim(p_name), (public.current_staff()).id) returning id into v_id;
  return v_id;
end $$;

-- True when a till was ever paired or used: a device that held it may still have offline sales not sent yet,
-- or it has sales, refunds, cash-ups or tab payments. A used till keeps its ID and shop for good.
create or replace function private.till_has_history(p_till_id uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select exists (select 1 from public.tills where id = p_till_id and (last_seen_at is not null or paired_at is not null or first_paired_at is not null))
      or exists (select 1 from public.sales where till_id = p_till_id) or exists (select 1 from public.refunds where till_id = p_till_id)
      or exists (select 1 from public.cash_ups where till_id = p_till_id) or exists (select 1 from public.account_payments where till_id = p_till_id)
$$;
revoke execute on function private.till_has_history(uuid) from public, anon, authenticated;

-- Rename a till and/or move it to another shop. Only the owner moves tills, only tills with no history,
-- and a move unpairs the device (it re-pairs and picks up the new shop).
create or replace function public.update_till(p_till_id uuid, p_name text, p_shop_id uuid default null)
returns void language plpgsql security definer set search_path = public
as $$
declare v public.tills := private.till_guard(p_till_id);
begin
  if p_shop_id is not null and p_shop_id <> v.shop_id then
    if not (public.is_owner() and public.can_access_shop(p_shop_id)) then
      raise exception 'Only the owner can move a till to another shop';
    end if;
    if private.till_has_history(v.id) then
      raise exception 'This till has already been paired or used, so it stays with its shop. Add a new till in the other shop instead.';
    end if;
    delete from public.till_secrets where till_id = v.id;
    delete from public.staff_till_binding where till_id = v.id;
    update public.tills set name = trim(p_name), shop_id = p_shop_id, paired_at = null where id = v.id;
  else
    update public.tills set name = trim(p_name) where id = v.id;
  end if;
end $$;

-- Pair the device that calls this to an existing till. Any device paired before stops working at once.
create or replace function public.pair_till(p_till_id uuid)
returns text language plpgsql security definer set search_path = public, extensions
as $$
declare v public.tills := private.till_guard(p_till_id); v_secret text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  if v.revoked_at is not null then raise exception 'This till was removed. Restore it first.'; end if;
  insert into public.till_secrets (till_id, secret_hash) values (p_till_id, encode(extensions.digest(v_secret, 'sha256'), 'hex'))
  on conflict (till_id) do update set secret_hash = excluded.secret_hash;
  delete from public.staff_till_binding where till_id = p_till_id;   -- signs out anyone still on the old device
  update public.tills set paired_at = now(), first_paired_at = coalesce(first_paired_at, now()) where id = p_till_id;
  return v_secret;
end $$;

-- Unpair: the device on this till can no longer open it. The till itself stays in the list.
create or replace function public.unpair_till(p_till_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare v public.tills := private.till_guard(p_till_id);
begin
  delete from public.till_secrets where till_id = v.id;
  delete from public.staff_till_binding where till_id = v.id;
  update public.tills set paired_at = null where id = v.id;
end $$;

-- Remove a till. Never used: deleted. Used: hidden (removed) so old sales and cash-ups keep their till.
create or replace function public.delete_till(p_till_id uuid)
returns text language plpgsql security definer set search_path = public
as $$
declare v public.tills := private.till_guard(p_till_id);
begin
  delete from public.till_secrets where till_id = v.id;
  delete from public.staff_till_binding where till_id = v.id;
  if private.till_has_history(v.id) then
    update public.tills set revoked_at = coalesce(revoked_at, now()), revoked_by = coalesce(revoked_by, (public.current_staff()).id), paired_at = null where id = v.id;
    return 'removed';
  end if;
  delete from public.staff_presence where till_id = v.id;
  delete from public.tills where id = v.id;
  return 'deleted';
end $$;

-- Bring a removed till back, unpaired: any old device secret or session is cleared first.
create or replace function public.restore_till(p_till_id uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare v public.tills := private.till_guard(p_till_id);
begin
  delete from public.till_secrets where till_id = v.id;
  delete from public.staff_till_binding where till_id = v.id;
  update public.tills set revoked_at = null, revoked_by = null, paired_at = null where id = v.id;
end $$;

-- Called by any device on start-up (no sign-in needed): is my till pairing still valid?
-- Answers only 'ok' or 'gone', so it reveals nothing about tills the caller doesn't hold the secret for.
create or replace function public.till_check(p_till_id uuid, p_till_secret text)
returns text language sql stable security definer set search_path = public, extensions
as $$
  select case when exists (
    select 1 from public.tills t join public.till_secrets s on s.till_id = t.id
    where t.id = p_till_id and t.revoked_at is null
      and s.secret_hash = encode(extensions.digest(coalesce(p_till_secret, ''), 'sha256'), 'hex')
  ) then 'ok' else 'gone' end
$$;

revoke execute on function public.add_till(uuid, text), public.update_till(uuid, text, uuid), public.pair_till(uuid),
  public.unpair_till(uuid), public.delete_till(uuid), public.restore_till(uuid), public.till_check(uuid, text) from public, anon;
grant execute on function public.add_till(uuid, text), public.update_till(uuid, text, uuid), public.pair_till(uuid),
  public.unpair_till(uuid), public.delete_till(uuid), public.restore_till(uuid) to authenticated;
grant execute on function public.till_check(uuid, text) to anon, authenticated;

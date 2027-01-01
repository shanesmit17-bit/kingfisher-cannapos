-- Archive shop (Shane's test, 12 Dec): it refused shops that still had active staff, and the reason showed at the top
-- of the page, out of sight. Now the owner can switch that shop's staff off in the same step (they can be switched on
-- or moved later). Same function, one extra option; the only-open-shop rule stays.
drop function if exists public.set_shop_archived(uuid, boolean);
create or replace function public.set_shop_archived(p_shop_id uuid, p_archived boolean, p_staff_off boolean default false)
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
    if coalesce(p_staff_off, false) then
      update public.staff set active = false where shop_id = v_shop.id and active and not is_main_admin;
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
revoke all on function public.set_shop_archived(uuid, boolean, boolean) from public, anon;
grant execute on function public.set_shop_archived(uuid, boolean, boolean) to authenticated;

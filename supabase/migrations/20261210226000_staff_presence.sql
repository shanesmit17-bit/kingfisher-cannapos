-- Who is signed in right now (Shane, 10 Dec): owners and managers see which staff are on shift, on which till, and when
-- they were last active. The app sends a small "still here" signal every minute while someone is signed in.
-- Online = signed in and seen in the last 3 minutes (a closed browser drops off by itself).

create table public.staff_presence (
  staff_id        uuid primary key references public.staff(id),
  organisation_id uuid not null references public.organisations(id),
  shop_id         uuid references public.shops(id),
  till_id         uuid references public.tills(id),
  signed_in_at    timestamptz,
  last_seen_at    timestamptz,
  signed_out_at   timestamptz
);

alter table public.staff_presence enable row level security;
create policy presence_read on public.staff_presence for select to authenticated
  using (
    organisation_id = public.my_org_id() and public.is_manager_or_owner()
    and (public.my_role() = 'owner' or shop_id = public.my_shop_id())
  );
revoke all on public.staff_presence from anon, authenticated;
grant select on public.staff_presence to authenticated;
grant all on public.staff_presence to service_role;

-- Called by the app about once a minute while signed in. A new shift starts if they were signed out or gone 3+ minutes.
create or replace function public.staff_heartbeat(p_till_id uuid)
returns void
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff(); v_till uuid; v_p public.staff_presence;
begin
  if v_me.id is null or not public.session_ok() then return; end if;
  select id into v_till from public.tills t
   where t.id = p_till_id and t.revoked_at is null
     and t.shop_id in (select id from public.shops where organisation_id = v_me.organisation_id);
  select * into v_p from public.staff_presence where staff_id = v_me.id for update;
  if v_p.staff_id is null then
    insert into public.staff_presence (staff_id, organisation_id, shop_id, till_id, signed_in_at, last_seen_at)
    values (v_me.id, v_me.organisation_id, v_me.shop_id, v_till, now(), now());
  else
    update public.staff_presence set
      shop_id = v_me.shop_id, till_id = v_till, last_seen_at = now(),
      signed_in_at = case when signed_in_at is null or last_seen_at < now() - interval '3 minutes'
                               or (signed_out_at is not null and signed_out_at >= signed_in_at) then now() else signed_in_at end,
      signed_out_at = case when signed_out_at is not null and signed_out_at >= signed_in_at then null else signed_out_at end
    where staff_id = v_me.id;
  end if;
  if v_till is not null then update public.tills set last_seen_at = now() where id = v_till; end if;
end $$;

-- Called when someone signs out or the screen locks.
create or replace function public.staff_signed_out()
returns void
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := public.current_staff();
begin
  if v_me.id is null then return; end if;
  update public.staff_presence set signed_out_at = now(), last_seen_at = now() where staff_id = v_me.id;
end $$;

revoke execute on function public.staff_heartbeat(uuid), public.staff_signed_out() from public, anon;
grant execute on function public.staff_heartbeat(uuid), public.staff_signed_out() to authenticated;

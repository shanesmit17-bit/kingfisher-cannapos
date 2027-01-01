-- Phase 3 (bug list 3.3): sign-in (clock-in) report. Add-only.
-- staff_presence only keeps each person's latest state, so a shift log is added. It fills itself from the
-- existing heartbeat/sign-out calls (trigger), so no app change is needed for it to start recording.
-- History starts from the day this is deployed.

create table public.staff_shifts (
  id              uuid primary key default gen_random_uuid(),
  organisation_id uuid not null references public.organisations(id),
  shop_id         uuid references public.shops(id),
  till_id         uuid references public.tills(id),
  staff_id        uuid not null references public.staff(id),
  started_at      timestamptz not null,
  last_seen_at    timestamptz not null,
  ended_at        timestamptz
);
create index staff_shifts_shop_time_idx on public.staff_shifts (shop_id, started_at desc);
create index staff_shifts_staff_time_idx on public.staff_shifts (staff_id, started_at desc);

alter table public.staff_shifts enable row level security;
create policy staff_shifts_read on public.staff_shifts for select to authenticated
  using (organisation_id = public.my_org_id() and public.is_manager_or_owner()
         and (public.my_role() = 'owner' or shop_id = public.my_shop_id()));
revoke all on public.staff_shifts from anon, authenticated;
grant select on public.staff_shifts to authenticated;
grant all on public.staff_shifts to service_role;

create or replace function private.log_staff_shift()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_shop uuid;
begin
  if new.till_id is not null then select shop_id into v_shop from public.tills where id = new.till_id; end if;
  v_shop := coalesce(v_shop, new.shop_id);
  if tg_op = 'INSERT' or new.signed_in_at is distinct from old.signed_in_at then
    update public.staff_shifts set ended_at = coalesce(ended_at, case when tg_op = 'UPDATE' then least(old.last_seen_at, new.signed_in_at) end)
     where staff_id = new.staff_id and ended_at is null;
    insert into public.staff_shifts (organisation_id, shop_id, till_id, staff_id, started_at, last_seen_at)
    values (new.organisation_id, v_shop, new.till_id, new.staff_id, coalesce(new.signed_in_at, now()), coalesce(new.last_seen_at, now()));
  else
    update public.staff_shifts set
        last_seen_at = coalesce(new.last_seen_at, last_seen_at),
        till_id = coalesce(new.till_id, till_id),
        shop_id = coalesce(v_shop, shop_id),
        ended_at = case when new.signed_out_at is not null and new.signed_out_at >= new.signed_in_at then new.signed_out_at else null end
     where id = (select id from public.staff_shifts where staff_id = new.staff_id order by started_at desc limit 1);
  end if;
  return new;
end $$;
revoke all on function private.log_staff_shift() from public, anon, authenticated;
drop trigger if exists staff_presence_shift on public.staff_presence;
create trigger staff_presence_shift after insert or update on public.staff_presence
  for each row execute function private.log_staff_shift();

-- Shift already in progress when this goes live: start its log.
insert into public.staff_shifts (organisation_id, shop_id, till_id, staff_id, started_at, last_seen_at, ended_at)
select p.organisation_id, coalesce((select shop_id from public.tills t where t.id = p.till_id), p.shop_id), p.till_id, p.staff_id,
       p.signed_in_at, p.last_seen_at, case when p.signed_out_at >= p.signed_in_at then p.signed_out_at end
  from public.staff_presence p where p.signed_in_at is not null;

create or replace function public.signin_report(p_shop_id uuid, p_from timestamptz, p_to timestamptz)
returns table (staff_id uuid, staff_name text, staff_code text, role text, till_name text, started_at timestamptz, ended_at timestamptz, last_seen_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not (public.is_manager_or_owner() and public.can_access_shop(p_shop_id)) then raise exception 'Only a manager or owner can see this report'; end if;
  if p_to <= p_from or p_to - p_from > interval '62 days' then raise exception 'Choose a shorter period'; end if;
  return query
    select sh.staff_id, st.full_name, st.staff_code, st.role::text, t.name, sh.started_at, sh.ended_at, sh.last_seen_at
      from public.staff_shifts sh
      join public.staff st on st.id = sh.staff_id
      left join public.tills t on t.id = sh.till_id
     where sh.shop_id = p_shop_id and sh.organisation_id = public.my_org_id()
       and sh.started_at >= p_from and sh.started_at < p_to
     order by sh.started_at desc limit 500;
end $$;
revoke all on function public.signin_report(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function public.signin_report(uuid, timestamptz, timestamptz) to authenticated;

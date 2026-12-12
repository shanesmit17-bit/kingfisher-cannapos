-- Hardware layer (Shane, 12 Dec): each till keeps its own hardware settings (scanners, scale, receipt and label
-- printers, cash drawer, card machine, customer display). Everything is off until a manager switches it on.
-- Extends the existing tills table; the app merges these settings over its built-in defaults.
alter table public.tills add column hardware jsonb not null default '{}'::jsonb
  check (jsonb_typeof(hardware) = 'object' and length(hardware::text) <= 8000);

create or replace function public.set_till_hardware(p_till_id uuid, p_config jsonb)
returns public.tills
language plpgsql security definer set search_path = public
as $$
declare v_shop uuid; v public.tills; k text;
begin
  select shop_id into v_shop from public.tills where id = p_till_id and revoked_at is null;
  if v_shop is null or not (public.is_manager_or_owner() and public.can_access_shop(v_shop)) then raise exception 'Till not found'; end if;
  if jsonb_typeof(p_config) <> 'object' then raise exception 'Bad hardware settings'; end if;
  for k in select jsonb_object_keys(p_config) loop
    if k not in ('scanner', 'scale', 'receipt', 'drawer', 'label', 'card', 'display') then raise exception 'Unknown hardware: %', k; end if;
    if jsonb_typeof(p_config -> k) <> 'object' then raise exception 'Bad hardware settings for %', k; end if;
  end loop;
  perform set_config('app.actor_staff_id', (public.current_staff()).id::text, true);
  update public.tills set hardware = p_config where id = p_till_id returning * into v;
  return v;
end $$;
revoke all on function public.set_till_hardware(uuid, jsonb) from public, anon;
grant execute on function public.set_till_hardware(uuid, jsonb) to authenticated;

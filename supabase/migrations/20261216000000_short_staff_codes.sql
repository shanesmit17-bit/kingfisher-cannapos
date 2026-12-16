-- Staff ID format: shop code + 2-digit number, no dash (e.g. GSBT02). Owners/super users without a shop use OWN01.
-- Max 20 staff per shop. A BEFORE INSERT trigger sets the code, so every creation path (bootstrap, add staff, super user) gets it.

create or replace function private.next_staff_code(p_prefix text)
returns text language plpgsql security definer set search_path = public as $$
declare n int := 1;
begin
  perform pg_advisory_xact_lock(hashtext('staff_code:' || p_prefix));
  loop
    exit when not exists (select 1 from public.staff where staff_code = p_prefix || lpad(n::text, 2, '0'));
    n := n + 1;
  end loop;
  return p_prefix || lpad(n::text, 2, '0');
end $$;
revoke all on function private.next_staff_code(text) from public, anon, authenticated;

create or replace function private.set_staff_code()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_prefix text;
begin
  if new.shop_id is not null then
    select upper(code) into v_prefix from public.shops where id = new.shop_id;
    if (select count(*) from public.staff where shop_id = new.shop_id) >= 20 then
      raise exception 'This shop already has 20 staff, which is the maximum';
    end if;
  end if;
  v_prefix := coalesce(v_prefix, 'OWN');
  new.staff_code := private.next_staff_code(v_prefix);
  return new;
end $$;

drop trigger if exists staff_set_code on public.staff;
create trigger staff_set_code before insert on public.staff
  for each row execute function private.set_staff_code();

-- Convert existing codes (oldest first, per prefix). Two passes avoid unique clashes.
update public.staff set staff_code = 'TMP' || id::text;
with ranked as (
  select s.id,
         coalesce(upper(sh.code), 'OWN') as prefix,
         row_number() over (partition by coalesce(upper(sh.code), 'OWN') order by s.created_at, s.id) as rn
  from public.staff s left join public.shops sh on sh.id = s.shop_id
)
update public.staff s set staff_code = r.prefix || lpad(r.rn::text, 2, '0') from ranked r where r.id = s.id;

-- Road to launch, step 1 (Shane, 12 Dec 2026): "works for any shop".
-- Everything that was fixed to Green Street's way of working becomes a business setting, owner only.
-- Defaults are exactly how the system behaved before, so nothing changes until the owner changes it.
--
-- Settings live in one jsonb column (organisations.settings) holding only what the owner changed;
-- private.org_settings() merges them over the defaults. Rules are enforced in the database:
--   members_only      → create_sale refuses (offline: flags) a sale without a member
--   approval          → 'instant' makes new members active straight away (no manager review)
--   require_*         → approve_member only asks for the evidence the business wants
--   min_age           → members table check on sign-up
--   default limits    → filled in on new members
--   member_prefix     → member numbers start with the business's own letters
--   vat_registered/vat_rate → every product's VAT, and new products
--   retention         → the nightly privacy clean-up uses the business's own periods
-- Receipt texts and the idle screen lock are read by the app.

alter table public.organisations add column settings jsonb not null default '{}'::jsonb
  check (jsonb_typeof(settings) = 'object' and length(settings::text) <= 4000);

create or replace function private.settings_defaults() returns jsonb
language sql immutable set search_path = '' as $$
  select '{
    "members_only": false,
    "approval": "review",
    "require_id_photo": true, "require_selfie": true, "require_signature": true,
    "min_age": 18,
    "default_daily_limit_g": null, "default_monthly_limit_g": null,
    "member_prefix": null,
    "vat_registered": true, "vat_rate": 15,
    "receipt_header": null, "receipt_footer": null,
    "receipt_logo": true, "receipt_show_member": true, "receipt_show_batch": true,
    "idle_lock_minutes": 15,
    "archive_after_months": 24, "delete_ids_after_years": 5
  }'::jsonb
$$;
revoke all on function private.settings_defaults() from public, anon, authenticated;

create or replace function private.org_settings(p_org uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select private.settings_defaults() || coalesce((select settings from public.organisations where id = p_org), '{}'::jsonb)
$$;
revoke all on function private.org_settings(uuid) from public, anon, authenticated;

create or replace function private.org_flag(p_org uuid, p_key text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((private.org_settings(p_org) ->> p_key)::boolean, false)
$$;
revoke all on function private.org_flag(uuid, text) from public, anon, authenticated;

-- ───────────── Read and change ─────────────
-- Any signed-in staff can read (the till needs receipt texts, the lock time, members-only).
create or replace function public.business_settings()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  return private.org_settings(public.my_org_id()) || jsonb_build_object('can_edit', public.is_owner());
end $$;

-- Owner only. Send just the settings to change; each one is checked.
create or replace function public.set_business_settings(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_me public.staff := public.current_staff();
  v_old jsonb; v_new jsonb; k text; v jsonb;
  v_bool text[] := array['members_only', 'require_id_photo', 'require_selfie', 'require_signature', 'vat_registered',
                         'receipt_logo', 'receipt_show_member', 'receipt_show_batch'];
  v_rate numeric;
begin
  if not public.is_owner() then raise exception 'Only the owner can change business settings'; end if;
  if p is null or jsonb_typeof(p) <> 'object' then raise exception 'Nothing to save'; end if;
  v_old := private.org_settings(v_me.organisation_id);
  for k, v in select * from jsonb_each(p) loop
    if not (private.settings_defaults() ? k) then raise exception 'Unknown setting: %', k; end if;
    if k = any(v_bool) then
      if jsonb_typeof(v) <> 'boolean' then raise exception '% must be on or off', k; end if;
    elsif k = 'approval' then
      if v #>> '{}' not in ('review', 'instant') then raise exception 'Approval must be review or instant'; end if;
    elsif k = 'min_age' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 18 and 25 or (v #>> '{}')::numeric <> trunc((v #>> '{}')::numeric) then
        raise exception 'Minimum age must be a whole number from 18 to 25'; end if;
    elsif k in ('default_daily_limit_g', 'default_monthly_limit_g') then
      if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric <= 0 or (v #>> '{}')::numeric > 100000) then
        raise exception 'Limits must be more than 0 g, or empty for no limit'; end if;
    elsif k = 'member_prefix' then
      if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^[A-Z]{2,5}$') then
        raise exception 'Member number letters: 2 to 5 capital letters, or empty for the shop code'; end if;
    elsif k = 'vat_rate' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 0 and 50 then raise exception 'VAT rate must be between 0 and 50%%'; end if;
    elsif k in ('receipt_header', 'receipt_footer') then
      if jsonb_typeof(v) <> 'null' and (jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 200) then raise exception 'Receipt texts: up to 200 characters'; end if;
    elsif k = 'idle_lock_minutes' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 2 and 60 then raise exception 'Screen lock: 2 to 60 minutes'; end if;
    elsif k = 'archive_after_months' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 6 and 120 then raise exception 'Archive inactive members after 6 to 120 months'; end if;
    elsif k = 'delete_ids_after_years' then
      if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric not between 1 and 10 then raise exception 'Delete ID files after 1 to 10 years'; end if;
    end if;
  end loop;
  -- Keep only what differs from the defaults, so a later change of default reaches untouched businesses.
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_new
    from jsonb_each((select settings from public.organisations where id = v_me.organisation_id) || p) e
   where e.value is distinct from private.settings_defaults() -> e.key;
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  update public.organisations set settings = v_new where id = v_me.organisation_id;
  -- VAT changes reach every product (receipts and reports use the product's rate).
  v_rate := case when private.org_flag(v_me.organisation_id, 'vat_registered') then (private.org_settings(v_me.organisation_id) ->> 'vat_rate')::numeric else 0 end;
  if v_rate is distinct from (case when (v_old ->> 'vat_registered')::boolean then (v_old ->> 'vat_rate')::numeric else 0 end) then
    update public.products set vat_rate = v_rate where organisation_id = v_me.organisation_id and vat_rate <> v_rate;
  end if;
  perform public.log_event('business.settings_changed', null, jsonb_build_object('changed', p));
  return public.business_settings();
end $$;

-- ───────────── Members ─────────────
create or replace function private.member_rules() returns trigger
language plpgsql security definer set search_path = public
as $$
declare v_s jsonb := private.org_settings(new.organisation_id); v_age int := (v_s ->> 'min_age')::int;
begin
  if new.date_of_birth > (current_date - make_interval(years => v_age))::date then
    raise exception 'Members must be % or older', v_age;
  end if;
  if v_s ->> 'member_prefix' is not null then
    new.member_no := (v_s ->> 'member_prefix') || '-M' || substring(new.member_no from '([0-9]+)$');
  end if;
  new.daily_limit_g := coalesce(new.daily_limit_g, (v_s ->> 'default_daily_limit_g')::numeric);
  new.monthly_limit_g := coalesce(new.monthly_limit_g, (v_s ->> 'default_monthly_limit_g')::numeric);
  if v_s ->> 'approval' = 'instant' and new.status = 'pending' then
    new.status := 'active'; new.approved_by := new.created_by; new.approved_at := now(); new.status_changed_at := now();
  end if;
  return new;
end $$;
revoke all on function private.member_rules() from public, anon, authenticated;
create trigger members_business_rules before insert on public.members for each row execute function private.member_rules();

-- Instantly approved members get their welcome points too.
create trigger members_points_welcome_new after insert on public.members
  for each row when (new.status = 'active') execute function private.points_welcome();

-- approve_member: only the evidence the business asks for.
do $do$
declare f record; v_def text;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'approve_member' loop
    v_def := pg_get_functiondef(f.oid);
    v_def := replace(v_def,
      'if v_i.id_photo_path is null or v_i.selfie_path is null or not coalesce(v_sig, false) then',
      'if (private.org_flag(v_m.organisation_id, ''require_id_photo'') and v_i.id_photo_path is null)
      or (private.org_flag(v_m.organisation_id, ''require_selfie'') and v_i.selfie_path is null)
      or (private.org_flag(v_m.organisation_id, ''require_signature'') and not coalesce(v_sig, false)) then');
    v_def := replace(v_def, 'raise exception ''The ID photo, selfie and signature are all needed before approval'';',
      'raise exception ''Still needed before approval: %'', concat_ws('', '',
        case when private.org_flag(v_m.organisation_id, ''require_id_photo'') and v_i.id_photo_path is null then ''ID photo'' end,
        case when private.org_flag(v_m.organisation_id, ''require_selfie'') and v_i.selfie_path is null then ''member photo'' end,
        case when private.org_flag(v_m.organisation_id, ''require_signature'') and not coalesce(v_sig, false) then ''signature'' end);');
    execute v_def;
  end loop;
  if not exists (select 1 from pg_proc where proname = 'approve_member' and prosrc like '%Still needed before approval%') then
    raise exception 'approve_member was not updated';
  end if;
end $do$;

-- ───────────── Members-only sales ─────────────
do $do$
declare f record;
begin
  for f in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = 'create_sale' loop
    execute replace(pg_get_functiondef(f.oid),
      '  if v_needs_member and v_member.id is null then',
      '  if v_member.id is null and private.org_flag(v_me.organisation_id, ''members_only'') then
    if v_offline_at is null then raise exception ''This business sells to members only. Choose the member first.''; end if;
    v_flags := v_flags || ''no_member''::text;
  end if;
  if v_needs_member and v_member.id is null then');
  end loop;
  if not exists (select 1 from pg_proc where proname = 'create_sale' and prosrc like '%members_only%') then
    raise exception 'create_sale was not updated';
  end if;
end $do$;

-- ───────────── VAT on new products ─────────────
create or replace function private.product_vat() returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  new.vat_rate := case when private.org_flag(new.organisation_id, 'vat_registered')
                       then (private.org_settings(new.organisation_id) ->> 'vat_rate')::numeric else 0 end;
  return new;
end $$;
revoke all on function private.product_vat() from public, anon, authenticated;
create trigger products_business_vat before insert on public.products for each row execute function private.product_vat();

-- ───────────── Privacy clean-up: each business's own periods ─────────────
create or replace function private.run_member_retention()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_archived int; v_queued int;
begin
  update public.members m set status = 'archived', archived_at = now(), status_changed_at = now()
   where m.status in ('active', 'suspended')
     and coalesce(m.last_visit_at, m.approved_at, m.created_at)
         < now() - make_interval(months => (private.org_settings(m.organisation_id) ->> 'archive_after_months')::int);
  get diagnostics v_archived = row_count;

  insert into public.retention_queue (path, member_id, kind)
  select x.path, x.member_id, x.kind from (
    select i.id_photo_path as path, m.id as member_id, 'id_photo' as kind, m.status, m.status_changed_at, m.organisation_id
      from public.members m join public.member_identity i on i.member_id = m.id
    union all
    select i.selfie_path, m.id, 'selfie', m.status, m.status_changed_at, m.organisation_id
      from public.members m join public.member_identity i on i.member_id = m.id
    union all
    select c.signature_path, m.id, 'signature', m.status, m.status_changed_at, m.organisation_id
      from public.members m join public.member_consents c on c.member_id = m.id
  ) x
  where x.path is not null and x.status in ('archived', 'declined')
    and x.status_changed_at < now() - make_interval(years => (private.org_settings(x.organisation_id) ->> 'delete_ids_after_years')::int)
  on conflict (path) do nothing;
  get diagnostics v_queued = row_count;
  return jsonb_build_object('archived', v_archived, 'files_queued', v_queued);
end $$;
revoke all on function private.run_member_retention() from public, anon, authenticated;

-- ───────────── Starter categories ─────────────
-- A catalogue covering every kind of cannabis shop; the owner adds the ones they sell.
create or replace function public.category_catalogue()
returns table (name text, sell_by public.sell_by, counts_to_limit boolean, icon text, grp text, added boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  if not public.session_ok() then raise exception 'Sign in first'; end if;
  return query
  select c.name, c.sell_by::public.sell_by, c.lim, c.icon, c.grp,
         exists (select 1 from public.categories x where x.organisation_id = public.my_org_id() and lower(x.name) = lower(c.name) and x.archived_at is null)
    from (values
      ('Flower', 'gram', true, 'flower', 'Cannabis'), ('Pre-rolls', 'unit', true, 'preroll', 'Cannabis'),
      ('Hash', 'gram', true, 'concentrate', 'Cannabis'), ('Concentrates', 'gram', true, 'concentrate', 'Cannabis'),
      ('Edibles', 'unit', false, 'edible', 'Infused'), ('Drinks', 'unit', false, 'edible', 'Infused'),
      ('THC oil', 'unit', false, 'oil', 'Infused'), ('Tinctures', 'unit', false, 'oil', 'Infused'),
      ('Topicals', 'unit', false, 'cbd', 'Infused'), ('CBD', 'unit', false, 'cbd', 'Infused'),
      ('Vapes', 'unit', false, 'vape', 'Vape'), ('Vape refills', 'unit', false, 'cartridge', 'Vape'),
      ('Seeds', 'unit', false, 'box', 'Grow'), ('Clones', 'unit', false, 'flower', 'Grow'), ('Grow supplies', 'unit', false, 'box', 'Grow'),
      ('Glass', 'unit', false, 'glass', 'Gear'), ('Papers & wraps', 'unit', false, 'accessory', 'Gear'),
      ('Grinders', 'unit', false, 'accessory', 'Gear'), ('Accessories', 'unit', false, 'accessory', 'Gear'),
      ('Merchandise', 'unit', false, 'box', 'Gear')
    ) as c(name, sell_by, lim, icon, grp);
end $$;

create or replace function public.add_starter_categories(p_names text[])
returns integer
language plpgsql security definer set search_path = public
as $$
declare v_me public.staff := private.require_lead(); v_n int;
begin
  perform set_config('app.actor_staff_id', v_me.id::text, true);
  -- Bring back archived ones with the same name, then add the rest.
  update public.categories set archived_at = null
   where organisation_id = v_me.organisation_id and archived_at is not null and lower(name) in (select lower(x) from unnest(p_names) x);
  insert into public.categories (organisation_id, name, sell_by, counts_to_limit, icon, sort)
  select v_me.organisation_id, c.name, c.sell_by, c.counts_to_limit, c.icon,
         coalesce((select max(sort) from public.categories where organisation_id = v_me.organisation_id), 0) + 10 * row_number() over ()
    from public.category_catalogue() c
   where c.name = any(p_names) and not c.added
     and not exists (select 1 from public.categories x where x.organisation_id = v_me.organisation_id and lower(x.name) = lower(c.name))
  on conflict (organisation_id, name) do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke all on function public.business_settings() from public, anon;
revoke all on function public.set_business_settings(jsonb) from public, anon;
revoke all on function public.category_catalogue() from public, anon;
revoke all on function public.add_starter_categories(text[]) from public, anon;
grant execute on function public.business_settings() to authenticated;
grant execute on function public.set_business_settings(jsonb) to authenticated;
grant execute on function public.category_catalogue() to authenticated;
grant execute on function public.add_starter_categories(text[]) to authenticated;

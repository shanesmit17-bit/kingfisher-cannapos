-- Explicit table privileges for signed-in users.
-- Newer Supabase projects don't automatically expose new tables to the API, so we grant exactly what the app needs.
-- Row-level security still decides WHICH rows each person sees; these grants only open the door.
grant usage on schema public to authenticated;

grant select on public.organisations, public.shops, public.staff, public.staff_rights, public.tills, public.audit_log to authenticated;
grant update (name) on public.organisations to authenticated;
grant insert (organisation_id, name, code, address, vat_number, timezone) on public.shops to authenticated;
grant update (name, address, vat_number, timezone, archived_at) on public.shops to authenticated;

-- Never readable by app users.
revoke all on public.staff_pins, public.till_secrets from anon, authenticated;

grant usage, select on sequence public.staff_code_seq to service_role;
grant all on all tables in schema public to service_role;
grant usage on schema public to service_role;

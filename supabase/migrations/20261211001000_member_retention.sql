-- Privacy clean-up that the member privacy notice promises (Shane's decisions, 10 Dec):
--  • Active or suspended members with no visit (or sign-up/approval) for 24 months are archived.
--  • ID photos, member photos and signatures are deleted 5 years after the membership ended (archived or declined).
-- A nightly job does the database side; the member-files edge function deletes the queued files from storage.

create table public.retention_queue (
  path        text primary key,
  member_id   uuid not null references public.members(id),
  kind        text not null check (kind in ('id_photo', 'selfie', 'signature')),
  queued_at   timestamptz not null default now()
);
alter table public.retention_queue enable row level security;   -- no policies: service only
revoke all on public.retention_queue from anon, authenticated;
grant all on public.retention_queue to service_role;

create or replace function private.run_member_retention()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v_archived int; v_queued int;
begin
  update public.members set status = 'archived', archived_at = now(), status_changed_at = now()
   where status in ('active', 'suspended')
     and coalesce(last_visit_at, approved_at, created_at) < now() - interval '24 months';
  get diagnostics v_archived = row_count;

  insert into public.retention_queue (path, member_id, kind)
  select x.path, x.member_id, x.kind from (
    select i.id_photo_path as path, m.id as member_id, 'id_photo' as kind, m.status, m.status_changed_at
      from public.members m join public.member_identity i on i.member_id = m.id
    union all
    select i.selfie_path, m.id, 'selfie', m.status, m.status_changed_at
      from public.members m join public.member_identity i on i.member_id = m.id
    union all
    select c.signature_path, m.id, 'signature', m.status, m.status_changed_at
      from public.members m join public.member_consents c on c.member_id = m.id
  ) x
  where x.path is not null and x.status in ('archived', 'declined') and x.status_changed_at < now() - interval '5 years'
  on conflict (path) do nothing;
  get diagnostics v_queued = row_count;
  return jsonb_build_object('archived', v_archived, 'files_queued', v_queued);
end $$;
revoke all on function private.run_member_retention() from public, anon, authenticated;

-- Service only: after the file is deleted from storage, forget its path.
create or replace function public.admin_retention_done(p_path text)
returns void language plpgsql security definer set search_path = public
as $$
declare v public.retention_queue;
begin
  select * into v from public.retention_queue where path = p_path;
  if v.path is null then return; end if;
  update public.member_identity set id_photo_path = null where member_id = v.member_id and id_photo_path = p_path;
  update public.member_identity set selfie_path = null where member_id = v.member_id and selfie_path = p_path;
  update public.member_consents set signature_path = null where member_id = v.member_id and signature_path = p_path;
  delete from public.retention_queue where path = p_path;
end $$;
revoke all on function public.admin_retention_done(text) from public, anon, authenticated;
grant execute on function public.admin_retention_done(text) to service_role;

-- Nightly at 01:15 (pg_cron runs in UTC: 03:15 in South Africa). Skipped where pg_cron isn't available (local tests).
do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('member-retention', '15 1 * * *', 'select private.run_member_retention()');
exception when others then
  raise notice 'pg_cron not available here; member retention job not scheduled (%)', sqlerrm;
end $$;

-- Road to launch, step 5: Support.
-- "Report a problem" from any screen (staff of any shop, and KingFisher Market suppliers), with an optional screenshot and
-- the device details that help to fix it; a reply thread per request; the KingFisher Console inbox (platform admins).
-- The help centre and guided tours are app content (no tables).

create sequence private.support_ticket_seq;

create table public.support_tickets (
  id               uuid primary key default gen_random_uuid(),
  ticket_no        text not null unique default ('SUP-' || lpad(nextval('private.support_ticket_seq')::text, 5, '0')),
  user_id          uuid not null default auth.uid(),
  organisation_id  uuid references public.organisations(id),
  shop_id          uuid references public.shops(id),
  supplier_id      uuid references public.market_suppliers(id),
  reporter_name    text not null,
  reporter_role    text not null,
  kind             text not null default 'problem' check (kind in ('problem', 'question', 'idea')),
  subject          text not null check (length(trim(subject)) between 3 and 120),
  body             text not null check (length(trim(body)) between 1 and 4000),
  page_path        text check (page_path is null or length(page_path) <= 300),
  device           jsonb not null default '{}'::jsonb check (pg_column_size(device) <= 8192),
  screenshot_path  text check (screenshot_path is null or length(screenshot_path) <= 200),
  status           text not null default 'open' check (status in ('open', 'answered', 'waiting', 'closed')),
  priority         text not null default 'normal' check (priority in ('normal', 'urgent')),
  unread_by_user   boolean not null default false,
  unread_by_admin  boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  closed_at        timestamptz
);
create index support_tickets_user_idx on public.support_tickets (user_id, updated_at desc);
create index support_tickets_status_idx on public.support_tickets (status, updated_at desc);

create table public.support_messages (
  id          bigint generated always as identity primary key,
  ticket_id   uuid not null references public.support_tickets(id) on delete cascade,
  from_side   text not null check (from_side in ('user', 'kingfisher')),
  author_name text not null,
  body        text not null check (length(trim(body)) between 1 and 4000),
  created_at  timestamptz not null default now()
);
create index support_messages_ticket_idx on public.support_messages (ticket_id, created_at);

do $do$
declare t text;
begin
  foreach t in array array['support_tickets', 'support_messages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $do$;

-- Who is reporting: a shop's staff member or a market supplier. Never anyone else.
create or replace function private.support_reporter()
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
declare st public.staff; v_sup uuid := public.my_supplier_id(); v_name text;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into st from public.staff where user_id = auth.uid() and active order by created_at limit 1;
  if st.id is not null then
    return jsonb_build_object('name', st.full_name, 'role', st.role::text, 'org', st.organisation_id, 'shop', st.shop_id, 'supplier', null);
  end if;
  if v_sup is not null then
    select coalesce(u.full_name, s.contact_name) into v_name
      from public.market_suppliers s left join public.market_supplier_users u on u.supplier_id = s.id and u.user_id = auth.uid() where s.id = v_sup;
    return jsonb_build_object('name', v_name, 'role', 'supplier', 'org', null, 'shop', null, 'supplier', v_sup);
  end if;
  raise exception 'Only CannaPOS users can send support requests';
end $$;
revoke all on function private.support_reporter() from public, anon, authenticated;

create or replace function private.support_json(t public.support_tickets, p_admin boolean) returns jsonb
language sql stable security definer set search_path = public as $$
  select (to_jsonb(t) - 'user_id' - 'unread_by_admin' - 'unread_by_user') || jsonb_build_object(
    'unread', case when p_admin then t.unread_by_admin else t.unread_by_user end,
    'business', (select name from public.organisations where id = t.organisation_id),
    'shop', (select name from public.shops where id = t.shop_id),
    'supplier', (select trading_name from public.market_suppliers where id = t.supplier_id),
    'email', case when p_admin then (select email from auth.users where id = t.user_id) end,
    'messages', coalesce((select jsonb_agg(jsonb_build_object('from', m.from_side, 'author', m.author_name, 'body', m.body, 'at', m.created_at) order by m.created_at)
                            from public.support_messages m where m.ticket_id = t.id), '[]'::jsonb))
$$;
revoke all on function private.support_json(public.support_tickets, boolean) from public, anon, authenticated;

-- Send a request. p: {kind, subject, body, page_path, device, screenshot_path}
create or replace function public.report_problem(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare r jsonb := private.support_reporter(); t public.support_tickets; v_shot text := nullif(trim(p ->> 'screenshot_path'), '');
begin
  if (select count(*) from public.support_tickets where user_id = auth.uid() and created_at > now() - interval '1 day') >= 20 then
    raise exception 'You have sent a lot of requests today. Add to an open one instead, or try again tomorrow.';
  end if;
  if length(trim(coalesce(p ->> 'subject', ''))) < 3 then raise exception 'Give it a short title'; end if;
  if length(trim(coalesce(p ->> 'body', ''))) < 1 then raise exception 'Tell us what happened'; end if;
  if v_shot is not null and v_shot !~ ('^' || auth.uid()::text || '/[0-9a-f-]{36}\.jpg$') then raise exception 'Screenshot not found'; end if;
  insert into public.support_tickets (organisation_id, shop_id, supplier_id, reporter_name, reporter_role, kind, subject, body, page_path, device, screenshot_path)
  values ((r ->> 'org')::uuid, (r ->> 'shop')::uuid, (r ->> 'supplier')::uuid, r ->> 'name', r ->> 'role',
          coalesce(nullif(p ->> 'kind', ''), 'problem'), left(trim(p ->> 'subject'), 120), left(trim(p ->> 'body'), 4000),
          left(nullif(p ->> 'page_path', ''), 300), coalesce(case when jsonb_typeof(p -> 'device') = 'object' then p -> 'device' end, '{}'::jsonb), v_shot)
  returning * into t;
  return private.support_json(t, false);
end $$;

create or replace function public.my_support_tickets()
returns jsonb
language sql stable security definer set search_path = public
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'ticket_no', t.ticket_no, 'kind', t.kind, 'subject', t.subject, 'status', t.status,
           'unread', t.unread_by_user, 'created_at', t.created_at, 'updated_at', t.updated_at,
           'replies', (select count(*) from public.support_messages m where m.ticket_id = t.id)) order by t.updated_at desc), '[]'::jsonb)
    from public.support_tickets t where t.user_id = auth.uid()
$$;

create or replace function public.my_support_ticket(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare t public.support_tickets;
begin
  update public.support_tickets set unread_by_user = false where id = p_id and user_id = auth.uid() returning * into t;
  if t.id is null then raise exception 'Request not found'; end if;
  return private.support_json(t, false);
end $$;

-- The reporter adds to the thread (reopens it) or closes it as sorted.
create or replace function public.support_reply(p_id uuid, p_body text, p_close boolean default false)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare t public.support_tickets;
begin
  select * into t from public.support_tickets where id = p_id and user_id = auth.uid() for update;
  if t.id is null then raise exception 'Request not found'; end if;
  if length(trim(coalesce(p_body, ''))) > 0 then
    if (select count(*) from public.support_messages where ticket_id = t.id) >= 200 then raise exception 'This request has too many messages. Start a new one.'; end if;
    insert into public.support_messages (ticket_id, from_side, author_name, body) values (t.id, 'user', t.reporter_name, left(trim(p_body), 4000));
  elsif not p_close then
    raise exception 'Type a message';
  end if;
  update public.support_tickets set
    status = case when p_close then 'closed' else 'open' end,
    closed_at = case when p_close then now() end,
    unread_by_admin = case when p_close then unread_by_admin else true end,
    updated_at = now()
  where id = t.id returning * into t;
  return private.support_json(t, false);
end $$;

-- ───────────── KingFisher Console: support inbox ─────────────
create or replace function public.console_support(p_filter text default 'open')
returns jsonb
language plpgsql stable security definer set search_path = public
as $$
begin
  perform private.require_platform_admin();
  return jsonb_build_object(
    'totals', jsonb_build_object(
      'open', (select count(*) from public.support_tickets where status in ('open', 'waiting')),
      'unread', (select count(*) from public.support_tickets where unread_by_admin and status <> 'closed'),
      'urgent', (select count(*) from public.support_tickets where priority = 'urgent' and status <> 'closed'),
      'week', (select count(*) from public.support_tickets where created_at > now() - interval '7 days'),
      'closed_week', (select count(*) from public.support_tickets where closed_at > now() - interval '7 days')),
    'tickets', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'ticket_no', t.ticket_no, 'kind', t.kind, 'subject', t.subject, 'status', t.status,
                  'priority', t.priority, 'unread', t.unread_by_admin, 'reporter_name', t.reporter_name, 'reporter_role', t.reporter_role,
                  'business', coalesce((select name from public.organisations where id = t.organisation_id), (select trading_name from public.market_suppliers where id = t.supplier_id)),
                  'page_path', t.page_path, 'has_shot', t.screenshot_path is not null, 'created_at', t.created_at, 'updated_at', t.updated_at)
                order by (t.priority = 'urgent') desc, t.unread_by_admin desc, t.updated_at desc)
              from (select * from public.support_tickets x
                     where case p_filter when 'open' then x.status in ('open', 'waiting')
                                         when 'answered' then x.status = 'answered'
                                         when 'closed' then x.status = 'closed' else true end
                     order by x.updated_at desc limit 300) t), '[]'::jsonb));
end $$;

create or replace function public.console_support_ticket(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare t public.support_tickets;
begin
  perform private.require_platform_admin();
  update public.support_tickets set unread_by_admin = false where id = p_id returning * into t;
  if t.id is null then raise exception 'Request not found'; end if;
  return private.support_json(t, true);
end $$;

-- reply {body, close?} | status {status} | priority {priority}
create or replace function public.console_support_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare t public.support_tickets;
begin
  perform private.require_platform_admin();
  select * into t from public.support_tickets where id = p_id for update;
  if t.id is null then raise exception 'Request not found'; end if;
  if p_action = 'reply' then
    if length(trim(coalesce(p ->> 'body', ''))) = 0 then raise exception 'Type a reply'; end if;
    insert into public.support_messages (ticket_id, from_side, author_name, body) values (t.id, 'kingfisher', 'KingFisher Support', left(trim(p ->> 'body'), 4000));
    update public.support_tickets set status = case when (p ->> 'close') = 'true' then 'closed' else 'answered' end,
           closed_at = case when (p ->> 'close') = 'true' then now() end, unread_by_user = true, unread_by_admin = false, updated_at = now() where id = t.id;
  elsif p_action = 'status' then
    if p ->> 'status' not in ('open', 'answered', 'waiting', 'closed') then raise exception 'Unknown status'; end if;
    update public.support_tickets set status = p ->> 'status', closed_at = case when p ->> 'status' = 'closed' then now() end, updated_at = now() where id = t.id;
  elsif p_action = 'priority' then
    if p ->> 'priority' not in ('normal', 'urgent') then raise exception 'Unknown priority'; end if;
    update public.support_tickets set priority = p ->> 'priority' where id = t.id;
  else raise exception 'Unknown action';
  end if;
  select * into t from public.support_tickets where id = p_id;
  return private.support_json(t, true);
end $$;

do $do$
declare f text;
begin
  foreach f in array array['public.report_problem(jsonb)', 'public.my_support_tickets()', 'public.my_support_ticket(uuid)', 'public.support_reply(uuid, text, boolean)',
                           'public.console_support(text)', 'public.console_support_ticket(uuid)', 'public.console_support_action(uuid, text, jsonb)'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $do$;

-- Screenshots: private, in the reporter's own folder; read by the reporter and KingFisher only.
do $do$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('support-shots', 'support-shots', false, 3145728, array['image/jpeg'])
    on conflict (id) do update set public = false, file_size_limit = 3145728, allowed_mime_types = array['image/jpeg'];
    execute $p$create policy support_shots_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'support-shots' and (storage.foldername(name))[1] = auth.uid()::text)$p$;
    execute $p$create policy support_shots_read on storage.objects for select to authenticated
      using (bucket_id = 'support-shots' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_platform_admin()))$p$;
  end if;
end $do$;

-- Step 3 of the road to launch: automatic billing for CannaPOS licences.
--   * Plans (monthly / yearly, priced per shop) and KingFisher's billing details live in the Console. Everything that
--     isn't known yet (payment provider keys, bank details, VAT number, real prices) is a PLACEHOLDER that Shane fills in
--     later in the Console or as a Supabase secret: no code change needed.
--   * Subscriptions + invoices per licence. A paid invoice extends the licence (same licence_events income log as before).
--   * Failed or missing payment: past due, 7 days' grace (setting), then the licence is paused (the existing suspend:
--     view and export only). Paying the open invoice reopens it automatically.
--   * Card payments go through the edge function `billing` (Paystack ready; switched off until keys exist). EFT works now:
--     Shane marks the invoice paid in the Console.
-- Lifetime licences and licences Shane manages by hand (no subscription) are never touched by the automatic run.

-- ───────────── KingFisher's own billing details (placeholders until Shane has them) ─────────────
create table private.billing_config (
  id         boolean primary key default true check (id),
  config     jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into private.billing_config (config) values ('{}'::jsonb);

create or replace function private.billing_defaults() returns jsonb
language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'provider', 'none',              -- none | paystack | payfast  (none = EFT only, card checkout hidden)
    'mode', 'test',                  -- test | live
    'public_key', null,              -- provider public key (secret key is a Supabase secret: PAYSTACK_SECRET_KEY)
    'company_name', 'KingFisher Retail Solutions',
    'company_reg', null, 'company_address', null, 'company_email', null, 'company_phone', null,
    'vat_registered', false, 'vat_number', null, 'vat_rate', 15,
    'bank_name', null, 'bank_account_name', null, 'bank_account_no', null, 'bank_branch_code', null, 'bank_account_type', null,
    'grace_days', 7,
    'invoice_note', null)
$$;
create or replace function private.billing_cfg() returns jsonb
language sql stable security definer set search_path = public as $$
  select private.billing_defaults() || coalesce((select config from private.billing_config), '{}'::jsonb)
$$;
revoke all on function private.billing_defaults(), private.billing_cfg() from public, anon, authenticated;

-- ───────────── Plans ─────────────
create table public.billing_plans (
  code              text primary key check (code ~ '^[a-z0-9_-]{2,30}$'),
  name              text not null check (length(trim(name)) between 2 and 60),
  period            public.licence_package not null check (period in ('monthly', 'yearly')),
  price_cents       bigint not null check (price_cents >= 0),     -- per shop, per period, as charged (incl. VAT if registered)
  description       text check (description is null or length(description) <= 300),
  active            boolean not null default true,
  sort              int not null default 100,
  updated_at        timestamptz not null default now()
);
-- PLACEHOLDER prices: Shane sets the real ones in the Console.
insert into public.billing_plans (code, name, period, price_cents, description, sort) values
  ('monthly', 'Monthly', 'monthly', 149900, 'Pay month by month. Cancel any time.', 1),
  ('yearly', 'Yearly', 'yearly', 1499000, 'Pay once a year: two months free.', 2);
alter table public.billing_plans enable row level security;
revoke all on public.billing_plans from anon, authenticated;
grant all on public.billing_plans to service_role;

-- ───────────── Subscriptions and invoices ─────────────
create type public.sub_status as enum ('pending', 'active', 'past_due', 'paused', 'cancelled');
create table public.subscriptions (
  id               uuid primary key default gen_random_uuid(),
  licence_id       uuid not null unique references public.licences(id),
  plan_code        text not null references public.billing_plans(code),
  shops            int not null check (shops between 1 and 500),
  status           public.sub_status not null default 'pending',
  provider         text,
  provider_auth    text,                 -- reusable card token for renewals (never shown to app users)
  card_brand       text, card_last4 text check (card_last4 is null or card_last4 ~ '^[0-9]{4}$'),
  grace_until      timestamptz,
  paused_at        timestamptz,
  cancelled_at     timestamptz,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create sequence public.invoice_no_seq start 1;
create type public.invoice_status as enum ('open', 'paid', 'failed', 'void');
create table public.billing_invoices (
  id               uuid primary key default gen_random_uuid(),
  invoice_no       text not null unique,
  licence_id       uuid not null references public.licences(id),
  plan_code        text not null references public.billing_plans(code),
  period_start     timestamptz not null,
  period_end       timestamptz not null,
  shops            int not null,
  amount_cents     bigint not null check (amount_cents >= 0),
  vat_cents        bigint not null default 0,
  lines            jsonb not null,
  bill_to          jsonb not null,          -- business name, owner email, VAT no. at the time
  seller           jsonb not null,          -- KingFisher's details at the time (placeholders until set)
  status           public.invoice_status not null default 'open',
  attempts         int not null default 0,
  last_error       text,
  paid_at          timestamptz,
  paid_via         text,                    -- card | eft | manual
  payment_ref      text,
  created_at       timestamptz not null default now(),
  voided_at        timestamptz
);
create index billing_invoices_licence_idx on public.billing_invoices (licence_id, created_at desc);
create unique index billing_invoices_one_open_idx on public.billing_invoices (licence_id) where status in ('open', 'failed');

-- Every webhook / payment once only.
create table private.billing_events (
  event_id   text primary key,
  kind       text not null,
  invoice_no text,
  payload    jsonb,
  at         timestamptz not null default now()
);

alter table public.subscriptions enable row level security;
alter table public.billing_invoices enable row level security;
revoke all on public.subscriptions, public.billing_invoices from anon, authenticated;
grant all on public.subscriptions, public.billing_invoices to service_role;
create trigger audit_subscriptions after insert or update or delete on public.subscriptions for each row execute function public.audit_row();
create trigger audit_billing_invoices after insert or update or delete on public.billing_invoices for each row execute function public.audit_row();

-- ───────────── Helpers ─────────────
create or replace function private.my_licence_row() returns public.licences
language sql stable security definer set search_path = public as $$
  select * from public.licences where organisation_id = public.my_org_id()
$$;

create or replace function private.shops_in_use(p_org uuid) returns int
language sql stable security definer set search_path = public as $$
  select greatest(count(*)::int, 1) from public.shops where organisation_id = p_org and archived_at is null
$$;

-- A new invoice for one period of the subscription (any open one is voided first).
create or replace function private.new_invoice(p_sub public.subscriptions, p_start timestamptz) returns public.billing_invoices
language plpgsql security definer set search_path = public as $$
declare
  v_plan public.billing_plans; l public.licences; c jsonb := private.billing_cfg(); v public.billing_invoices; v_amount bigint; v_rate numeric;
begin
  select * into v_plan from public.billing_plans where code = p_sub.plan_code;
  select * into l from public.licences where id = p_sub.licence_id;
  update public.billing_invoices set status = 'void', voided_at = now() where licence_id = l.id and status in ('open', 'failed');
  v_amount := v_plan.price_cents * p_sub.shops;
  v_rate := case when (c ->> 'vat_registered')::boolean then (c ->> 'vat_rate')::numeric else 0 end;
  insert into public.billing_invoices (invoice_no, licence_id, plan_code, period_start, period_end, shops, amount_cents, vat_cents, lines, bill_to, seller)
  values ('KF-' || to_char(now(), 'YYMM') || '-' || lpad(nextval('public.invoice_no_seq')::text, 5, '0'), l.id, v_plan.code,
          p_start, p_start + private.licence_period(v_plan.period), p_sub.shops, v_amount, round(v_amount * v_rate / (100 + v_rate)),
          jsonb_build_array(jsonb_build_object('description', 'CannaPOS ' || v_plan.name || ' licence, per shop', 'qty', p_sub.shops,
                                               'unit_cents', v_plan.price_cents, 'amount_cents', v_amount)),
          jsonb_build_object('business', coalesce((select name from public.organisations where id = l.organisation_id), l.business_name),
                             'email', l.owner_email, 'licence_no', l.licence_no,
                             'vat_number', (select vat_number from public.shops where organisation_id = l.organisation_id and vat_number is not null order by created_at limit 1)),
          jsonb_build_object('name', c ->> 'company_name', 'reg', c ->> 'company_reg', 'address', c ->> 'company_address', 'email', c ->> 'company_email',
                             'phone', c ->> 'company_phone', 'vat_number', case when (c ->> 'vat_registered')::boolean then c ->> 'vat_number' end, 'vat_rate', v_rate,
                             'bank', jsonb_build_object('bank', c ->> 'bank_name', 'account_name', c ->> 'bank_account_name', 'account_no', c ->> 'bank_account_no',
                                                        'branch_code', c ->> 'bank_branch_code', 'account_type', c ->> 'bank_account_type'),
                             'note', c ->> 'invoice_note'))
  returning * into v;
  return v;
end $$;

-- A payment for an invoice: marks it paid, extends the licence, reopens a paused business, logs the income.
create or replace function private.apply_payment(p_invoice_no text, p_amount_cents bigint, p_via text, p_ref text, p_card_brand text, p_card_last4 text, p_auth text, p_actor uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare v public.billing_invoices; s public.subscriptions; l public.licences; v_plan public.billing_plans; v_reopen boolean;
begin
  select * into v from public.billing_invoices where invoice_no = p_invoice_no for update;
  if v.id is null then raise exception 'Invoice % not found', p_invoice_no; end if;
  if v.status = 'paid' then return jsonb_build_object('status', 'already_paid', 'invoice_no', v.invoice_no); end if;
  if v.status = 'void' then raise exception 'Invoice % was cancelled', v.invoice_no; end if;
  if coalesce(p_amount_cents, 0) < v.amount_cents then raise exception 'Paid % but the invoice is %', p_amount_cents, v.amount_cents; end if;
  select * into s from public.subscriptions where licence_id = v.licence_id for update;
  select * into l from public.licences where id = v.licence_id for update;
  select * into v_plan from public.billing_plans where code = v.plan_code;
  -- Reopen only a pause that billing caused (never one Shane set by hand for another reason).
  v_reopen := l.suspended_at is not null and (s.paused_at is not null or coalesce(l.suspended_reason, '') like 'Payment overdue%');

  update public.billing_invoices set status = 'paid', paid_at = now(), paid_via = p_via, payment_ref = left(p_ref, 60), last_error = null where id = v.id;
  update public.subscriptions set status = 'active', grace_until = null, paused_at = null, updated_at = now(),
         provider = case when p_via = 'card' then coalesce(private.billing_cfg() ->> 'provider', provider) else provider end,
         provider_auth = coalesce(nullif(p_auth, ''), provider_auth),
         card_brand = coalesce(nullif(p_card_brand, ''), card_brand), card_last4 = coalesce(nullif(p_card_last4, ''), card_last4)
   where id = s.id;
  -- The licence runs to the end of the paid period (paying early adds on top), on the plan's package and shop count.
  update public.licences set package = v_plan.period, shops_allowed = greatest(v.shops, 1),
         ends_at = greatest(coalesce(ends_at, now()), now()) + private.licence_period(v_plan.period),
         suspended_at = case when v_reopen then null else suspended_at end,
         suspended_reason = case when v_reopen then null else suspended_reason end
   where id = l.id returning * into l;
  insert into public.licence_events (licence_id, action, package, detail, amount_cents, invoice_ref, payment_ref, ends_at, actor)
  values (l.id, 'payment', l.package, 'Paid by ' || p_via || ' (' || v.shops || ' shop' || case when v.shops = 1 then '' else 's' end || ')',
          p_amount_cents, v.invoice_no, left(p_ref, 60), l.ends_at, p_actor);
  if v_reopen then
    insert into public.licence_events (licence_id, action, package, detail, actor) values (l.id, 'restore', l.package, 'Reopened after payment', p_actor);
  end if;
  return jsonb_build_object('status', 'paid', 'invoice_no', v.invoice_no, 'ends_at', l.ends_at);
end $$;
revoke all on function private.my_licence_row(), private.shops_in_use(uuid), private.new_invoice(public.subscriptions, timestamptz),
  private.apply_payment(text, bigint, text, text, text, text, text, uuid) from public, anon, authenticated;

-- ───────────── Owner: Billing screen ─────────────
create or replace function public.my_billing() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l public.licences := private.my_licence_row(); s public.subscriptions; c jsonb := private.billing_cfg();
begin
  if not public.is_owner() then raise exception 'Only the owner can see billing'; end if;
  if l.id is null then raise exception 'No licence found'; end if;
  select * into s from public.subscriptions where licence_id = l.id;
  return jsonb_build_object(
    'licence', jsonb_build_object('licence_no', l.licence_no, 'package', l.package, 'state', private.licence_state(l), 'ends_at', l.ends_at,
                                  'shops_allowed', l.shops_allowed, 'shops_used', private.shops_in_use(l.organisation_id),
                                  'suspended_reason', l.suspended_reason, 'managed', l.package = 'lifetime' or (s.id is null and l.package <> 'trial')),
    'subscription', case when s.id is not null then jsonb_build_object('plan_code', s.plan_code, 'shops', s.shops, 'status', s.status,
                                  'card_brand', s.card_brand, 'card_last4', s.card_last4, 'grace_until', s.grace_until, 'paused_at', s.paused_at) end,
    'plans', coalesce((select jsonb_agg(jsonb_build_object('code', code, 'name', name, 'period', period, 'price_cents', price_cents, 'description', description) order by sort)
                         from public.billing_plans where active), '[]'::jsonb),
    'open_invoice', (select to_jsonb(i) - 'lines' - 'bill_to' - 'seller' from public.billing_invoices i where licence_id = l.id and status in ('open', 'failed')),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'invoice_no', invoice_no, 'status', status, 'amount_cents', amount_cents,
                                  'period_start', period_start, 'period_end', period_end, 'paid_at', paid_at, 'created_at', created_at) order by created_at desc)
                            from (select * from public.billing_invoices where licence_id = l.id and status <> 'void' order by created_at desc limit 36) i), '[]'::jsonb),
    'pay', jsonb_build_object(
      'online', coalesce(c ->> 'provider', 'none') <> 'none', 'provider', c ->> 'provider',
      'eft', case when c ->> 'bank_account_no' is not null then jsonb_build_object('bank', c ->> 'bank_name', 'account_name', c ->> 'bank_account_name',
                  'account_no', c ->> 'bank_account_no', 'branch_code', c ->> 'bank_branch_code', 'account_type', c ->> 'bank_account_type') end,
      'company', c ->> 'company_name', 'email', c ->> 'company_email', 'grace_days', (c ->> 'grace_days')::int));
end $$;

-- Owner picks (or changes) a plan: an invoice for the next period is ready to pay.
create or replace function public.choose_plan(p_plan_code text, p_shops int default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_me public.staff := public.current_staff(); l public.licences := private.my_licence_row(); s public.subscriptions; v_plan public.billing_plans;
        v_shops int; v public.billing_invoices;
begin
  if v_me.id is null or not public.session_ok() or v_me.role <> 'owner' then raise exception 'Only the owner can choose a plan'; end if;
  if l.id is null then raise exception 'No licence found'; end if;
  if l.package = 'lifetime' then raise exception 'Your licence is lifetime: there is nothing to pay'; end if;
  select * into v_plan from public.billing_plans where code = p_plan_code and active;
  if v_plan.code is null then raise exception 'Choose a plan'; end if;
  v_shops := greatest(coalesce(p_shops, 0), private.shops_in_use(l.organisation_id));
  if v_shops > 500 then raise exception 'Up to 500 shops'; end if;
  perform pg_advisory_xact_lock(hashtext('billing:' || l.id));
  select * into s from public.subscriptions where licence_id = l.id for update;
  if s.id is null then
    insert into public.subscriptions (licence_id, plan_code, shops) values (l.id, v_plan.code, v_shops) returning * into s;
  else
    update public.subscriptions set plan_code = v_plan.code, shops = v_shops, cancelled_at = null,
           status = case when status = 'cancelled' then 'pending' else status end, updated_at = now()
     where id = s.id returning * into s;
  end if;
  -- Paid up: the new plan starts when the current period ends. Not paid up: it starts now.
  v := private.new_invoice(s, case when l.ends_at is not null and l.ends_at > now() and s.status = 'active' then l.ends_at else now() end);
  insert into public.licence_events (licence_id, action, package, detail, actor)
  values (l.id, 'note', l.package, 'Plan chosen: ' || v_plan.name || ', ' || v_shops || ' shop(s), invoice ' || v.invoice_no, auth.uid());
  return jsonb_build_object('invoice_id', v.id, 'invoice_no', v.invoice_no, 'amount_cents', v.amount_cents);
end $$;

create or replace function public.cancel_plan() returns jsonb
language plpgsql security definer set search_path = public as $$
declare l public.licences := private.my_licence_row(); s public.subscriptions;
begin
  if not public.is_owner() then raise exception 'Only the owner can cancel'; end if;
  update public.subscriptions set status = 'cancelled', cancelled_at = now(), provider_auth = null, updated_at = now()
   where licence_id = l.id and status <> 'cancelled' returning * into s;
  if s.id is null then raise exception 'No plan to cancel'; end if;
  update public.billing_invoices set status = 'void', voided_at = now() where licence_id = l.id and status in ('open', 'failed') and period_start > now();
  insert into public.licence_events (licence_id, action, package, detail, actor) values (l.id, 'note', l.package, 'Plan cancelled by the owner; runs to the end of the paid period', auth.uid());
  return public.my_billing();
end $$;

-- One invoice (owner of that business, or the KingFisher admin), for the printable page.
create or replace function public.billing_invoice(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v public.billing_invoices;
begin
  select * into v from public.billing_invoices where id = p_id;
  if v.id is null or not (public.is_platform_admin() or (public.is_owner() and v.licence_id = (private.my_licence_row()).id)) then
    raise exception 'Invoice not found';
  end if;
  return to_jsonb(v) - 'attempts' - 'last_error';
end $$;

-- For the card checkout (edge function, caller's own session): what to charge and to whom.
create or replace function public.billing_checkout_info(p_invoice_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v public.billing_invoices; l public.licences := private.my_licence_row();
begin
  if not public.is_owner() then raise exception 'Only the owner can pay'; end if;
  select * into v from public.billing_invoices where id = p_invoice_id and licence_id = l.id and status in ('open', 'failed');
  if v.id is null then raise exception 'This invoice is paid or cancelled already'; end if;
  return jsonb_build_object('invoice_no', v.invoice_no, 'amount_cents', v.amount_cents, 'email', l.owner_email, 'provider', private.billing_cfg() ->> 'provider');
end $$;

-- ───────────── Payment provider (service key only: the billing edge function) ─────────────
-- p: { event_id, invoice_no, amount_cents, ref, card_brand, card_last4, authorization }
create or replace function public.billing_payment(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if p ->> 'event_id' is null then raise exception 'event_id missing'; end if;
  insert into private.billing_events (event_id, kind, invoice_no, payload) values (p ->> 'event_id', 'paid', p ->> 'invoice_no', p - 'authorization')
  on conflict (event_id) do nothing;
  if not found then return jsonb_build_object('status', 'duplicate'); end if;
  return private.apply_payment(p ->> 'invoice_no', (p ->> 'amount_cents')::bigint, 'card', p ->> 'ref', p ->> 'card_brand', p ->> 'card_last4', p ->> 'authorization', null);
end $$;

-- p: { event_id, invoice_no, reason }
create or replace function public.billing_payment_failed(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v public.billing_invoices;
begin
  insert into private.billing_events (event_id, kind, invoice_no, payload) values (p ->> 'event_id', 'failed', p ->> 'invoice_no', p)
  on conflict (event_id) do nothing;
  if not found then return jsonb_build_object('status', 'duplicate'); end if;
  update public.billing_invoices set status = 'failed', attempts = attempts + 1, last_error = left(p ->> 'reason', 300)
   where invoice_no = p ->> 'invoice_no' and status in ('open', 'failed') returning * into v;
  if v.id is null then return jsonb_build_object('status', 'ignored'); end if;
  update public.subscriptions set status = case when status = 'paused' then status else 'past_due' end,
         grace_until = coalesce(grace_until, now() + make_interval(days => (private.billing_cfg() ->> 'grace_days')::int)), updated_at = now()
   where licence_id = v.licence_id and status <> 'cancelled';
  return jsonb_build_object('status', 'failed', 'invoice_no', v.invoice_no);
end $$;

-- Renewals the edge function should charge now (saved card, invoice due).
create or replace function public.billing_due_charges() returns table (invoice_no text, amount_cents bigint, email text, authorization_code text)
language sql stable security definer set search_path = public as $$
  select i.invoice_no, i.amount_cents, l.owner_email, s.provider_auth
    from public.billing_invoices i join public.subscriptions s on s.licence_id = i.licence_id join public.licences l on l.id = i.licence_id
   where i.status in ('open', 'failed') and i.period_start <= now() + interval '1 day' and s.provider_auth is not null
     and s.status in ('active', 'past_due', 'paused') and i.attempts < 4
$$;
revoke all on function public.billing_payment(jsonb), public.billing_payment_failed(jsonb), public.billing_due_charges() from public, anon, authenticated;
grant execute on function public.billing_payment(jsonb), public.billing_payment_failed(jsonb), public.billing_due_charges() to service_role;

-- A paused business with a subscription gets its open invoice back if none is waiting (so it can always pay to reopen).
create or replace function private.ensure_reopen_invoice(p_licence uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s public.subscriptions;
begin
  select * into s from public.subscriptions where licence_id = p_licence;
  if s.id is not null and not exists (select 1 from public.billing_invoices where licence_id = p_licence and status in ('open', 'failed')) then
    perform private.new_invoice(s, now());
  end if;
end $$;
revoke all on function private.ensure_reopen_invoice(uuid) from public, anon, authenticated;

-- ───────────── The daily run ─────────────
-- 1. Paid-up subscriptions get next period's invoice 7 days before the licence ends.
-- 2. Licence ended and invoice unpaid: past due, grace starts.
-- 3. Grace over: paused (the existing licence suspend). Trials that ended without a plan pause after the same grace.
create or replace function private.run_billing() returns jsonb
language plpgsql security definer set search_path = public as $$
declare r record; v_sub public.subscriptions; v_inv int := 0; v_due int := 0; v_paused int := 0; v_grace int := (private.billing_cfg() ->> 'grace_days')::int;
begin
  for v_sub in select s.* from public.subscriptions s join public.licences l on l.id = s.licence_id
            where s.status = 'active' and l.package <> 'lifetime' and l.ends_at is not null and l.ends_at <= now() + interval '7 days'
              and not exists (select 1 from public.billing_invoices i where i.licence_id = l.id and (i.status in ('open', 'failed') or i.period_start >= l.ends_at and i.status = 'paid')) loop
    perform private.new_invoice(v_sub, (select ends_at from public.licences where id = v_sub.licence_id));
    v_inv := v_inv + 1;
  end loop;

  update public.subscriptions s set status = 'past_due', grace_until = coalesce(s.grace_until, l.ends_at + make_interval(days => v_grace)), updated_at = now()
    from public.licences l
   where l.id = s.licence_id and s.status = 'active' and l.package <> 'lifetime' and l.ends_at < now()
     and exists (select 1 from public.billing_invoices i where i.licence_id = l.id and i.status in ('open', 'failed'));
  get diagnostics v_due = row_count;

  for r in select l.id, s.id as sub_id from public.licences l left join public.subscriptions s on s.licence_id = l.id
            where l.suspended_at is null and l.package <> 'lifetime' and l.organisation_id is not null
              and ((s.status = 'past_due' and s.grace_until < now())
                -- trials that ended without paying, and cancelled plans that ran out, pause after the same grace
                or ((l.package = 'trial' or s.status = 'cancelled') and (s.id is null or s.status in ('pending', 'cancelled'))
                    and l.ends_at + make_interval(days => v_grace) < now())) loop
    update public.licences set suspended_at = now(),
           suspended_reason = 'Payment overdue. The owner can pay the open invoice under Billing to reopen straight away.' where id = r.id;
    insert into public.licence_events (licence_id, action, detail) values (r.id, 'suspend', 'Paused automatically: no payment after the grace period');
    if r.sub_id is not null then
      update public.subscriptions set status = 'paused', paused_at = now(), updated_at = now() where id = r.sub_id and status <> 'cancelled';
      perform private.ensure_reopen_invoice(r.id);
    end if;
    v_paused := v_paused + 1;
  end loop;
  return jsonb_build_object('invoices', v_inv, 'past_due', v_due, 'paused', v_paused);
end $$;
revoke all on function private.run_billing() from public, anon, authenticated;

do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule('billing-daily', '45 1 * * *', 'select private.run_billing()');
exception when others then
  raise notice 'pg_cron not available here; billing job not scheduled (%)', sqlerrm;
end $$;


-- ───────────── Console (Shane) ─────────────
create or replace function public.console_billing() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform private.require_platform_admin();
  return jsonb_build_object(
    'config', private.billing_cfg(),
    'missing', (select coalesce(jsonb_agg(k), '[]'::jsonb) from unnest(array['bank_account_no', 'company_reg', 'company_address', 'company_email', 'vat_number', 'public_key']) k
                 where private.billing_cfg() ->> k is null and not (k = 'vat_number' and not (private.billing_cfg() ->> 'vat_registered')::boolean)),
    'plans', coalesce((select jsonb_agg(to_jsonb(p) order by sort) from public.billing_plans p), '[]'::jsonb),
    'totals', jsonb_build_object(
      'mrr_cents', coalesce((select sum(case p.period when 'yearly' then p.price_cents * s.shops / 12 else p.price_cents * s.shops end)
                               from public.subscriptions s join public.billing_plans p on p.code = s.plan_code where s.status in ('active', 'past_due')), 0),
      'paid_month_cents', coalesce((select sum(amount_cents) from public.billing_invoices where status = 'paid' and paid_at >= date_trunc('month', now())), 0),
      'open_cents', coalesce((select sum(amount_cents) from public.billing_invoices where status in ('open', 'failed')), 0),
      'active', (select count(*) from public.subscriptions where status = 'active'),
      'past_due', (select count(*) from public.subscriptions where status = 'past_due'),
      'paused', (select count(*) from public.subscriptions where status = 'paused'),
      'trials', (select count(*) from public.licences where package = 'trial' and suspended_at is null)),
    'renewals', coalesce((select jsonb_agg(jsonb_build_object('licence_id', l.id, 'business', l.business_name, 'ends_at', l.ends_at, 'package', l.package,
                                   'status', coalesce(s.status::text, case when l.package = 'trial' then 'trial' else 'manual' end)) order by l.ends_at)
                            from public.licences l left join public.subscriptions s on s.licence_id = l.id
                           where l.ends_at is not null and l.ends_at < now() + interval '30 days' and l.organisation_id is not null), '[]'::jsonb),
    'invoices', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'invoice_no', i.invoice_no, 'business', i.bill_to ->> 'business', 'status', i.status,
                                   'amount_cents', i.amount_cents, 'period_start', i.period_start, 'created_at', i.created_at, 'paid_at', i.paid_at,
                                   'paid_via', i.paid_via, 'attempts', i.attempts, 'last_error', i.last_error) order by i.created_at desc)
                            from (select * from public.billing_invoices order by created_at desc limit 100) i), '[]'::jsonb));
end $$;

-- p: { config?: {...}, plans?: [{ code, name, period, price_cents, description, active, sort }] }
create or replace function public.console_billing_save(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare k text; v jsonb; pl jsonb; v_new jsonb;
begin
  perform private.require_platform_admin();
  if p ? 'config' then
    for k, v in select * from jsonb_each(p -> 'config') loop
      if not private.billing_defaults() ? k then raise exception 'Unknown billing setting: %', k; end if;
      if k = 'provider' and v #>> '{}' not in ('none', 'paystack', 'payfast') then raise exception 'Provider: none, paystack or payfast'; end if;
      if k = 'mode' and v #>> '{}' not in ('test', 'live') then raise exception 'Mode: test or live'; end if;
      if k = 'vat_number' and v <> 'null'::jsonb and v #>> '{}' !~ '^4[0-9]{9}$' then raise exception 'A South African VAT number is 10 digits and starts with 4'; end if;
      if k = 'grace_days' and (jsonb_typeof(v) <> 'number' or (v #>> '{}')::int not between 0 and 30) then raise exception 'Grace: 0 to 30 days'; end if;
      if k = 'vat_registered' and jsonb_typeof(v) <> 'boolean' then raise exception 'VAT registered: yes or no'; end if;
      if k = 'public_key' and v <> 'null'::jsonb and v #>> '{}' ~* '^sk_' then raise exception 'That is a SECRET key. Only the public key goes here; the secret key is a Supabase secret.'; end if;
    end loop;
    select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) into v_new
      from jsonb_each((select config from private.billing_config) || (p -> 'config')) e
     where e.value is distinct from private.billing_defaults() -> e.key and e.value <> '""'::jsonb;
    update private.billing_config set config = v_new, updated_at = now();
  end if;
  if p ? 'plans' then
    for pl in select * from jsonb_array_elements(p -> 'plans') loop
      if (pl ->> 'price_cents')::bigint < 0 then raise exception 'Prices can''t be negative'; end if;
      insert into public.billing_plans (code, name, period, price_cents, description, active, sort)
      values (pl ->> 'code', trim(pl ->> 'name'), (pl ->> 'period')::public.licence_package, (pl ->> 'price_cents')::bigint, nullif(trim(pl ->> 'description'), ''),
              coalesce((pl ->> 'active')::boolean, true), coalesce((pl ->> 'sort')::int, 100))
      on conflict (code) do update set name = excluded.name, period = excluded.period, price_cents = excluded.price_cents,
             description = excluded.description, active = excluded.active, sort = excluded.sort, updated_at = now();
    end loop;
  end if;
  return public.console_billing();
end $$;

-- p_action: mark_paid { ref, amount_cents? } (EFT or cash received) | void
create or replace function public.console_invoice_action(p_id uuid, p_action text, p jsonb default '{}'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v public.billing_invoices; r jsonb;
begin
  perform private.require_platform_admin();
  select * into v from public.billing_invoices where id = p_id;
  if v.id is null then raise exception 'Invoice not found'; end if;
  if p_action = 'mark_paid' then
    if length(trim(coalesce(p ->> 'ref', ''))) < 2 then raise exception 'Enter the payment reference (e.g. the EFT reference)'; end if;
    r := private.apply_payment(v.invoice_no, coalesce((p ->> 'amount_cents')::bigint, v.amount_cents), 'eft', trim(p ->> 'ref'), null, null, null, auth.uid());
  elsif p_action = 'void' then
    if v.status not in ('open', 'failed') then raise exception 'Only open invoices can be cancelled'; end if;
    update public.billing_invoices set status = 'void', voided_at = now() where id = v.id;
    r := jsonb_build_object('status', 'void');
  else raise exception 'Unknown action'; end if;
  return r;
end $$;

-- ───────────── Licence status shows billing too ─────────────
create or replace function public.my_licence() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('licence_no', l.licence_no, 'package', l.package, 'state', private.licence_state(l), 'ends_at', l.ends_at,
                            'shops_allowed', l.shops_allowed, 'suspended_reason', l.suspended_reason,
                            'billing', (select s.status from public.subscriptions s where s.licence_id = l.id),
                            'grace_until', (select s.grace_until from public.subscriptions s where s.licence_id = l.id),
                            'open_invoice', exists (select 1 from public.billing_invoices i where i.licence_id = l.id and i.status in ('open', 'failed')))
    from public.licences l where l.organisation_id = public.my_org_id()
$$;

revoke all on function public.my_billing(), public.choose_plan(text, int), public.cancel_plan(), public.billing_invoice(uuid),
  public.billing_checkout_info(uuid), public.console_billing(), public.console_billing_save(jsonb), public.console_invoice_action(uuid, text, jsonb) from public, anon;
grant execute on function public.my_billing(), public.choose_plan(text, int), public.cancel_plan(), public.billing_invoice(uuid),
  public.billing_checkout_info(uuid), public.console_billing(), public.console_billing_save(jsonb), public.console_invoice_action(uuid, text, jsonb) to authenticated;

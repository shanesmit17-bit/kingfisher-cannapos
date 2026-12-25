# KingFisher Licence Console — plan

Full plan (plain-English, for Shane): https://claude.ai/artifact/NiSHL8NFHJXcckrcu3N24a
Requested by Shane, 10 Dec 2026. Planning only; no dates (done when it's done). Keep it simple.

## Rule
Only the KingFisher system admin (Shane) can let a business owner into CannaPOS. All granting is manual:
client pays Shane's own invoice → Shane grants a licence in the console → owner gets an invite email.
No payment gateway, no self sign-up, no auto-billing. The system stores no prices.

## Packages
| Package | ends_at | On end |
| --- | --- | --- |
| monthly | starts_at + 1 month | shows overdue; keeps working until Shane suspends |
| yearly | starts_at + 12 months | shows overdue; keeps working until Shane suspends |
| lifetime | null | never |
| trial | starts_at + 14 days | shows overdue; Shane suspends or converts |

Each licence has `shops_allowed` (default 1). Extend adds the period to the current `ends_at` (or to now, if already ended).

## States (computed, never stored drift)
`invited` → `active` → `due_soon` (≤14 days) → `overdue` (past ends_at). Shane decided (10 Dec): **nothing locks automatically**; only `suspended` (Shane clicks, with reason) locks.
Suspended = owners and managers can sign in, view and export; no sales, member sign-ups, stock changes,
till registration or staff changes. Data is never deleted.

## Data (new migration, platform schema)
- `platform_admins(user_id pk)` — Shane only. Not in `staff`. Console requires aal2 every session.
- `licences(id, organisation_id null until set-up, owner_email citext unique-active, business_name, package enum, shops_allowed, starts_at, ends_at, suspended_at, suspended_reason, created_by, created_at)`
- `licence_events(id, licence_id, action [grant|extend|change_package|change_shops|suspend|restore|change_email|resend_invite], package, period_added, amount_zar null, invoice_ref, payment_ref, note, actor, at)` — append-only; also the console's income log.
- RLS: only `is_platform_admin()` reads/writes these. Shop staff read their own org's licence status through a `my_licence()` function (status + ends_at only).

## Enforcement (database, not UI)
- `bootstrap_organisation`: **remove** the global `exists (select 1 from organisations)` guard (the last one-organisation rule; everything else is scoped by `organisation_id`, and staff/member numbers come from global sequences, so they don't clash between clients). Instead, under a row lock, find the auth email's granted licence with `organisation_id is null` and not suspended, create the organisation, and set the licence's `organisation_id` in the same transaction, so a licence can be used once only. Keep it inserting into `organisations` (an insert trigger seeds default product categories).
- One email = one business: **Grant** refuses (clear error in the console) an email that already has a staff record in any organisation, because `staff.user_id` is unique. Such an owner uses a different email, or gets more `shops_allowed` on their existing licence instead. The reverse is blocked too: `staff-admin` refuses to add an email that holds a granted, unused licence, so an invited owner can't be pulled into another business before set-up. Both paths take the same per-email lock (`pg_advisory_xact_lock(hashtext(lower(email)))`) and re-check the other record inside it before writing, so they can't race. `staff-admin` runs the licence check (under that lock) **before** `inviteUserByEmail`, and its rollback never deletes an auth user whose email holds a granted licence.
- Setup gate in the app: `is_system_set_up()` is replaced by `can_set_up()` (true only when the signed-in email has an unused licence). `src/lib/auth.tsx` routes a user with no staff record to Setup when it is true, otherwise to No access, as now.
- `licence_ok(org)` (false only when suspended) gates **every** write for the organisation, not a hand-picked list: every write RLS policy and every security-definer RPC (sales, member sign-up/approval/`set_member_limits`/`reissue_member_qr`, stock, tills, shop creation through one `create_shop` RPC that locks the licence row and checks count ≤ `shops_allowed` atomically (direct shop inserts removed), staff). Only reads, export and sign-in stay open. A database test lists all security-definer functions and fails if a writing one skips the check. Exemptions: `staff_heartbeat` and `staff_signed_out` (presence, so the staff view stays accurate), `bootstrap_organisation` (no organisation exists yet; it checks the unused licence row instead, as above) and `log_event` / `audit_log` inserts, so audited reads such as viewing a member's ID files keep working while suspended.
- Edge functions that use the service role check `licence_ok` **first**, before any side effect: `member-files` on the upload action only (the view action stays open) before uploading to storage (ID photo, selfie, signature), `staff-admin` before `inviteUserByEmail` or creating an auth account, `pin-login` before issuing a session. The RPC checks stay as the second line.
- Every staff write is gated too: `set_staff_right`, and all `staff-admin` actions (create, `set_active`, `reset_pin`). `staff-admin` uses the service role, which bypasses RLS, so the check runs inside the function (or the RPC it calls).
- `pin_login_check(code, pin, till_id, secret)` (used by the `pin-login` edge function) refuses till sign-in when suspended. Offline tills keep the last status and re-check on sync.
- Console actions run through a `licence-admin` edge function (checks platform admin + aal2, sends invite via `inviteUserByEmail`, writes `licence_events` and `audit_log`).
- Privacy: console shows business-level data only (org, shops, staff counts, owner email). No member data.

## UI
- Console (`/console`, later admin.kingfisherpos.co.za): Clients list, Due soon (30 days) and Overdue, Totals (active per package, trials, locked, suspended, income per month), client page with history and the buttons Grant, Extend, Change to lifetime, Change shops, Suspend/Restore, Change owner email, Resend invite.
- Owner/manager banner from 14 days before end; red when overdue; lock screen when suspended with KingFisher contact details. Budtenders see only "Till locked — ask your manager".

## Also before client two
- Member numbers: widen the number part (no 5-character truncation) or include an organisation prefix, so two businesses with the same shop code can't collide.

## Place in the build
Phase 1, new stage **Licences & KingFisher Console**, after Offline and before the Green Street pilot goes live.
Migration grandfathers the existing Green Street organisation with a licence (package chosen by Shane).
Phase 3 marketplace admin (supplier approvals) lives in the same console.

## Open (Shane)
- Prices per package and per shop (outside the system).
- What lifetime includes (updates, support).

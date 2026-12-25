// Staff management for owners and managers (two-step verified sessions only).
// Actions: create (manager or budtender), set_active, reset_pin.
// Main admin only (Shane): super_update (name, role, shop, login email, active), set_password, reset_mfa,
// invite_super (a new person straight in as a super user: owner + licensing portal),
// reset_preview / reset_account (wipe a login so the same email can sign up from scratch; a trial business goes completely).
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { isAllowedOrigin, json, preflight, PUBLISHABLE_KEY, readObject, SECRET_KEY } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, SECRET_KEY(), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const STAFF_EMAIL_DOMAIN = Deno.env.get("STAFF_EMAIL_DOMAIN") ?? "staff.kingfisherpos.co.za";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function randomPassword(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;

  // Identify the caller with their own token, so RLS and the aal check apply.
  const authHeader = req.headers.get("Authorization") ?? "";
  const caller = createClient(url, PUBLISHABLE_KEY(), {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: me, error: meErr } = await caller.rpc("current_staff").single<{ id: string | null; role: string; shop_id: string | null; organisation_id: string; is_superuser: boolean; is_main_admin?: boolean }>();
  const { data: sessionOk } = await caller.rpc("session_ok");
  if (meErr || !me?.id || !sessionOk || !["owner", "manager"].includes(me.role)) {
    return json(req, { error: "Only a verified owner or manager can manage staff" }, 403);
  }
  // A suspended licence means view and export only (checked before any account or email is created).
  const { data: licenceOk } = await caller.rpc("my_licence_ok");
  if (licenceOk !== true) return json(req, { error: "This business's CannaPOS licence is suspended. Please contact KingFisher." }, 403);

  const body = await readObject(req);
  if (!body) return json(req, { error: "Bad request" }, 400);
  const action = String(body.action ?? "");

  if (action === "create") {
    const role = String(body.role ?? "");
    const fullName = String(body.full_name ?? "").trim();
    const shopId = String(body.shop_id ?? "");
    const pin = String(body.pin ?? "");
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!["manager", "budtender"].includes(role) || fullName.length < 2 || !UUID.test(shopId) || !/^\d{6}$/.test(pin)) {
      return json(req, { error: "Check the name, role, shop and 6-digit PIN" }, 400);
    }
    if (role === "manager" && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return json(req, { error: "Managers need a real email address" }, 400);
    }

    if (fullName.length > 120) return json(req, { error: "Name is too long" }, 400);
    // Check the caller may add this role to this shop BEFORE any account or invite email exists.
    if (me.role === "manager" && (role !== "budtender" || shopId !== me.shop_id)) {
      return json(req, { error: "Managers can only add budtenders to their own shop" }, 403);
    }
    const { data: shop } = await caller.from("shops").select("id").eq("id", shopId).is("archived_at", null).maybeSingle();
    if (!shop) return json(req, { error: "Choose one of your shops" }, 400);

    // Create the sign-in account. Managers get an invite email that lands on "choose your password";
    // budtenders get a hidden account used only via PIN.
    if (role === "manager") {
      const { data: reserved } = await admin.rpc("licence_email_reserved", { p_email: email });
      if (reserved !== false) return json(req, { error: "That email is waiting to set up its own CannaPOS business. Use another email." }, 400);
    }
    const origin = req.headers.get("origin") ?? "";
    const loginEmail = role === "manager" ? email : `bt-${crypto.randomUUID()}@${STAFF_EMAIL_DOMAIN}`;
    const created = role === "manager"
      ? await admin.auth.admin.inviteUserByEmail(loginEmail, isAllowedOrigin(origin) ? { redirectTo: `${origin}/set-password` } : undefined)
      : await admin.auth.admin.createUser({ email: loginEmail, password: randomPassword(), email_confirm: true });
    if (created.error || !created.data.user) {
      const exists = /already|registered|exists/i.test(created.error?.message ?? "");
      return json(req, { error: exists ? "That email already has an account" : "Could not create the account. Try again." }, 400);
    }
    const userId = created.data.user.id;

    const { data: staff, error } = await admin.rpc("admin_create_staff", {
      p_actor_staff_id: me.id,
      p_user_id: userId,
      p_shop_id: shopId,
      p_full_name: fullName,
      p_role: role,
      p_email: role === "manager" ? email : null,
      p_pin: pin,
    }).single<{ id: string; staff_code: string }>();
    if (error || !staff) {
      // The insert may have committed even if its reply was lost: check before cleaning up.
      const { data: saved } = await admin.from("staff").select("id, staff_code").eq("user_id", userId).maybeSingle();
      if (saved) return json(req, { staff_id: saved.id, staff_code: saved.staff_code });
      try {
        const del = await admin.auth.admin.deleteUser(userId); // roll back the orphan account
        if (del.error) console.error("staff-admin: orphan account not removed", userId, del.error.message);
      } catch (e) {
        console.error("staff-admin: orphan account not removed", userId, e);
      }
      console.error("staff-admin: create failed", error?.message);
      return json(req, { error: "Could not add the staff member. Check the details and try again." }, 400);
    }
    return json(req, { staff_id: staff.id, staff_code: staff.staff_code });
  }

  if (action === "set_active" || action === "reset_pin") {
    const staffId = String(body.staff_id ?? "");
    if (!UUID.test(staffId)) return json(req, { error: "Bad request" }, 400);
    const pin = action === "reset_pin" ? String(body.pin ?? "") : null;
    if (pin !== null && !/^\d{6}$/.test(pin)) return json(req, { error: "PIN must be 6 digits" }, 400);
    if (action === "set_active" && typeof body.active !== "boolean") return json(req, { error: "Bad request" }, 400);
    const { error } = await admin.rpc("admin_update_staff", {
      p_actor_staff_id: me.id,
      p_staff_id: staffId,
      p_active: action === "set_active" ? body.active : null,
      p_new_pin: pin,
    });
    if (error) {
      console.error("staff-admin: update failed", error.message);
      return json(req, { error: /20 active staff/i.test(error.message) ? "This shop already has 20 active staff, which is the maximum" : /not allowed|only/i.test(error.message) ? "You can't change this staff member" : "Could not save. Try again." }, 400);
    }
    // A deactivated person loses all data access at once: every security rule checks "active".
    return json(req, { ok: true });
  }

  if (action === "invite_super") {
    if (!me.is_main_admin) return json(req, { error: "Only the main admin can add super users" }, 403);
    const fullName = String(body.full_name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    if (fullName.length < 2 || fullName.length > 120 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return json(req, { error: "Check the name and email address" }, 400);
    }
    const { data: reserved } = await admin.rpc("licence_email_reserved", { p_email: email });
    if (reserved !== false) return json(req, { error: "That email is waiting to set up its own CannaPOS business. Use another email." }, 400);
    const origin = req.headers.get("origin") ?? "";
    const created = await admin.auth.admin.inviteUserByEmail(email, isAllowedOrigin(origin) ? { redirectTo: `${origin}/set-password` } : undefined);
    if (created.error || !created.data.user) {
      const exists = /already|registered|exists/i.test(created.error?.message ?? "");
      return json(req, { error: exists ? "That email already has an account. If they work here, make them a super user from their row instead." : "Could not send the invite. Try again." }, 400);
    }
    const userId = created.data.user.id;
    const { data: staff, error } = await admin.rpc("admin_create_super_user", {
      p_actor_staff_id: me.id, p_user_id: userId, p_full_name: fullName, p_email: email,
    }).single<{ id: string; staff_code: string }>();
    if (error || !staff) {
      const { data: saved } = await admin.from("staff").select("id, staff_code").eq("user_id", userId).maybeSingle();
      if (saved) return json(req, { staff_id: saved.id, staff_code: saved.staff_code });
      try { await admin.auth.admin.deleteUser(userId); } catch (e) { console.error("staff-admin: orphan account not removed", userId, e); }
      console.error("staff-admin: invite_super failed", error?.message);
      return json(req, { error: "Could not add the super user. Check the details and try again." }, 400);
    }
    return json(req, { staff_id: staff.id, staff_code: staff.staff_code });
  }

  if (action === "reset_preview" || action === "reset_account") {
    if (!me.is_main_admin) return json(req, { error: "Only the main admin can reset accounts" }, 403);
    const staffId = body.staff_id == null || body.staff_id === "" ? null : String(body.staff_id);
    if (staffId !== null && !UUID.test(staffId)) return json(req, { error: "Bad request" }, 400);
    const email = staffId ? null : String(body.email ?? "").trim().toLowerCase();
    if (!staffId && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email ?? "")) return json(req, { error: "Type the email address of the account" }, 400);

    if (action === "reset_preview") {
      const { data, error } = await admin.rpc("admin_reset_preview", { p_actor_staff_id: me.id, p_staff_id: staffId, p_email: email });
      if (error) return json(req, { error: "Could not look up that account. Try again." }, 400);
      return json(req, data as Record<string, unknown>);
    }

    const { data, error } = await admin.rpc("admin_reset_account", {
      p_actor_staff_id: me.id, p_staff_id: staffId, p_email: email, p_confirm: String(body.confirm ?? ""),
    });
    if (error) {
      console.error("staff-admin: reset failed", error.message);
      const msg = error.message ?? "";
      return json(req, { error: /exactly|main admin|Only trial|not found|supplier|sign up already|wiped/i.test(msg) ? msg : "Could not reset the account. Nothing was changed." }, 400);
    }
    const result = data as { scope: string; user_ids: string[]; organisation_id: string | null; record_kept: boolean };
    // The logins: delete them. If one is still named in history (for example licence events), free its email instead.
    let parked = 0;
    for (const id of result.user_ids ?? []) {
      const del = await admin.auth.admin.deleteUser(id);
      if (del.error) {
        const park = await admin.auth.admin.updateUserById(id, { email: `removed-${id}@removed.invalid`, email_confirm: true, ban_duration: "876000h" });
        if (park.error) console.error("staff-admin: login not removed", id, park.error.message); else parked++;
      }
    }
    // A wiped test business: its photos and ID files too (best effort; the records are gone already).
    if (result.organisation_id) {
      const org = result.organisation_id;
      const clear = async (bucket: string, prefix: string, depth: number): Promise<void> => {
        const { data: items } = await admin.storage.from(bucket).list(prefix, { limit: 1000 });
        const files: string[] = [];
        for (const it of items ?? []) {
          if (it.id) files.push(`${prefix}/${it.name}`);
          else if (depth > 0) await clear(bucket, `${prefix}/${it.name}`, depth - 1);
        }
        if (files.length) await admin.storage.from(bucket).remove(files);
      };
      try { await clear("product-images", org, 0); await clear("member-ids", org, 1); } catch (e) { console.error("staff-admin: files not removed", org, e); }
    }
    return json(req, { ok: true, scope: result.scope, record_kept: result.record_kept, logins: (result.user_ids ?? []).length, parked });
  }

  if (action === "purge_preview" || action === "purge_login") {
    if (!me.is_main_admin) return json(req, { error: "Only the main admin can purge logins" }, 403);
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(req, { error: "Type the email address of the login" }, 400);
    if (action === "purge_preview") {
      const { data, error } = await admin.rpc("admin_purge_preview", { p_actor_staff_id: me.id, p_email: email });
      if (error) return json(req, { error: "Could not look up that email. Try again." }, 400);
      return json(req, data as Record<string, unknown>);
    }
    const expect = Array.isArray(body.expect_orgs) ? body.expect_orgs.map(String).filter((x: string) => UUID.test(x)) : [];
    const { data, error } = await admin.rpc("admin_purge_login", { p_actor_staff_id: me.id, p_email: email, p_confirm: String(body.confirm ?? ""), p_expect_orgs: expect });
    if (error) {
      console.error("staff-admin: purge failed", error.message);
      const msg = error.message ?? "";
      return json(req, { error: /exactly|main admin|Nothing in CannaPOS|wiped|changed since/i.test(msg) ? msg : "Could not purge the login. Nothing was changed." }, 400);
    }
    const result = data as { user_ids: string[]; organisation_ids: string[]; records_kept: number };
    let removed = 0;
    const stuck: string[] = [];
    for (const id of [...new Set(result.user_ids ?? [])]) {
      const del = await admin.auth.admin.deleteUser(id);
      if (!del.error) { removed++; continue; }
      // Still named in history somewhere: free the email and lock the old login instead.
      const park = await admin.auth.admin.updateUserById(id, { email: `removed-${id}@removed.invalid`, email_confirm: true, ban_duration: "876000h" });
      if (park.error) { console.error("staff-admin: login not removed", id, park.error.message); stuck.push(id); }
    }
    // Files of wiped businesses. Relist each folder until it is empty (deleting shifts the pages).
    let filesOk = true;
    const clear = async (bucket: string, prefix: string, depth: number): Promise<void> => {
      for (let round = 0; round < 50; round++) {
        const { data: items, error: listErr } = await admin.storage.from(bucket).list(prefix, { limit: 1000 });
        if (listErr) { filesOk = false; console.error("staff-admin: list failed", bucket, prefix, listErr.message); return; }
        const files = (items ?? []).filter((it) => it.id).map((it) => `${prefix}/${it.name}`);
        for (const it of items ?? []) if (!it.id && depth > 0) await clear(bucket, `${prefix}/${it.name}`, depth - 1);
        if (!files.length) return;
        const { error: rmErr } = await admin.storage.from(bucket).remove(files);
        if (rmErr) { filesOk = false; console.error("staff-admin: remove failed", bucket, prefix, rmErr.message); return; }
      }
    };
    for (const org of result.organisation_ids ?? []) {
      try { await clear("product-images", org, 0); await clear("member-ids", org, 1); } catch (e) { filesOk = false; console.error("staff-admin: files not removed", org, e); }
    }
    if (stuck.length || !filesOk) {
      return json(req, { ok: false, partial: true, error: `The records were purged, but ${stuck.length ? "the old sign-in could not be removed" : "some files could not be removed"}. Purge the same email again to finish.` }, 207);
    }
    return json(req, { ok: true, logins: removed, businesses: (result.organisation_ids ?? []).length, records_kept: result.records_kept });
  }

  if (action === "create_login") {
    // Main admin makes a sign-in directly, with a password they hand over in person (no invite email needed).
    // kind "owner": a new business owner with a waiting licence, who lands in the setup wizard at first sign-in.
    // kind "super": a super user in the main admin's business.
    if (!me.is_main_admin) return json(req, { error: "Only the main admin can create logins" }, 403);
    const kind = String(body.kind ?? "");
    const fullName = String(body.full_name ?? "").trim();
    const email = String(body.email ?? "").trim().toLowerCase();
    const password = String(body.password ?? "");
    const pkg = String(body.package ?? "trial");
    const business = String(body.business_name ?? "").trim();
    if (!["owner", "super"].includes(kind) || fullName.length < 2 || fullName.length > 120 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return json(req, { error: "Check the name and email address" }, 400);
    }
    if (password.length < 10 || password.length > 72) return json(req, { error: "Use a password of 10 to 72 characters" }, 400);
    if (kind === "owner" && (!["trial", "monthly", "yearly", "lifetime"].includes(pkg) || business.length < 2 || business.length > 120)) {
      return json(req, { error: "Check the business name and licence" }, 400);
    }
    if (kind === "super") {
      const { data: reserved } = await admin.rpc("licence_email_reserved", { p_email: email });
      if (reserved !== false) return json(req, { error: "That email is waiting to set up its own CannaPOS business. Use another email." }, 400);
    }
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: fullName } });
    if (created.error || !created.data.user) {
      const exists = /already|registered|exists/i.test(created.error?.message ?? "");
      return json(req, { error: exists ? "That email already has a login. Purge it first if it should start again." : /password/i.test(created.error?.message ?? "") ? "That password is too weak. Use 10+ characters, mixing letters and numbers." : "Could not create the login. Try again." }, 400);
    }
    const userId = created.data.user.id;
    // Returns false when the new login could not be removed again.
    const undo = async (): Promise<boolean> => {
      try {
        const { error } = await admin.auth.admin.deleteUser(userId);
        if (error) { console.error("staff-admin: orphan login not removed", userId, error.message); return false; }
        return true;
      } catch (e) { console.error("staff-admin: orphan login not removed", userId, e); return false; }
    };
    const leftOver = "The login was made but the next step failed. Purge this email, then try again.";
    if (kind === "super") {
      const { data: staff, error } = await admin.rpc("admin_create_super_user", {
        p_actor_staff_id: me.id, p_user_id: userId, p_full_name: fullName, p_email: email,
      }).single<{ id: string; staff_code: string }>();
      if (error || !staff) { return json(req, { error: (await undo()) ? "Could not add the super user. Check the details and try again." : leftOver }, 400); }
      return json(req, { ok: true, staff_code: staff.staff_code });
    }
    // Owner: the licence is granted as the main admin (console rules apply), then the owner sets up their business.
    // A unique note marks the licence this request makes, so a lost answer can be checked afterwards.
    const note = `Login created by main admin for ${fullName} (ref ${crypto.randomUUID()})`;
    const { error } = await caller.rpc("console_grant", { p: { email, business_name: business, package: pkg, shops_allowed: 1, note } });
    if (error) {
      // The grant may have saved even though the answer got lost: then keep the login, it is ready to use.
      const { data: granted, error: lookErr } = await admin.from("licences").select("id").eq("notes", note).maybeSingle();
      if (lookErr) return json(req, { error: leftOver }, 400); // can't tell: keep the login rather than strand a licence
      if (granted) return json(req, { ok: true });
      const msg = error.message ?? "";
      if (!(await undo())) return json(req, { error: leftOver }, 400);
      return json(req, { error: /already|waiting|email/i.test(msg) ? msg : "Could not grant the licence. Nothing was created." }, 400);
    }
    return json(req, { ok: true });
  }

  if (action === "super_update" || action === "set_password" || action === "reset_mfa") {
    if (!me.is_main_admin) return json(req, { error: "Only the main admin can do this" }, 403);
    const staffId = String(body.staff_id ?? "");
    if (!UUID.test(staffId)) return json(req, { error: "Bad request" }, 400);
    const { data: target } = await admin.from("staff").select("id, user_id, role, email, organisation_id").eq("id", staffId).maybeSingle();
    if (!target || target.organisation_id !== me.organisation_id) return json(req, { error: "Staff member not found" }, 404);

    if (action === "set_password") {
      const password = String(body.password ?? "");
      if (password.length < 10 || password.length > 72) return json(req, { error: "Use a password of 10 to 72 characters" }, 400);
      if (!target.user_id) return json(req, { error: "This person has no sign-in account" }, 400);
      const { error } = await admin.auth.admin.updateUserById(target.user_id, { password });
      if (error) return json(req, { error: "Could not set the password. Try a longer one." }, 400);
      await admin.from("audit_log").insert({ organisation_id: me.organisation_id, actor_staff_id: me.id, action: "PASSWORD_SET_BY_SUPERUSER", record_id: target.id });
      return json(req, { ok: true });
    }

    if (action === "reset_mfa") {
      if (!target.user_id) return json(req, { error: "This person has no sign-in account" }, 400);
      const { data: list, error: listErr } = await admin.auth.admin.mfa.listFactors({ userId: target.user_id });
      if (listErr) return json(req, { error: "Could not reach the authenticator settings. Try again." }, 400);
      for (const f of list?.factors ?? []) await admin.auth.admin.mfa.deleteFactor({ id: f.id, userId: target.user_id });
      await admin.from("audit_log").insert({ organisation_id: me.organisation_id, actor_staff_id: me.id, action: "AUTHENTICATOR_RESET", record_id: target.id });
      return json(req, { ok: true, removed: (list?.factors ?? []).length });
    }

    // super_update
    const role = body.role == null ? null : String(body.role);
    if (role !== null && !["owner", "manager", "budtender"].includes(role)) return json(req, { error: "Bad role" }, 400);
    const fullName = body.full_name == null ? null : String(body.full_name).trim();
    if (fullName !== null && (fullName.length < 2 || fullName.length > 120)) return json(req, { error: "Check the name" }, 400);
    const shopId = body.shop_id == null || body.shop_id === "" ? null : String(body.shop_id);
    if (shopId !== null && !UUID.test(shopId)) return json(req, { error: "Bad shop" }, 400);
    const email = body.email == null ? "" : String(body.email).trim().toLowerCase();
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(req, { error: "Check the email address" }, 400);
    const active = typeof body.active === "boolean" ? body.active : null;
    const password = body.password == null ? "" : String(body.password);
    const newRole = role ?? target.role;
    const needsLogin = newRole !== "budtender";
    if (needsLogin && target.role === "budtender" && (!email || password.length < 10 || password.length > 72)) {
      return json(req, { error: "To make a budtender a manager or owner, give them an email and a password of 10 to 72 characters" }, 400);
    }
    // The sign-in email first (it can clash with another account), then the staff record, and the password last: it can't be put back.
    const oldEmail = target.user_id ? (await admin.auth.admin.getUserById(target.user_id)).data.user?.email ?? null : null;
    const emailChanged = needsLogin && email && target.user_id && email !== oldEmail;
    if (password && (password.length < 10 || password.length > 72)) return json(req, { error: "Use a password of 10 to 72 characters" }, 400);
    if (target.user_id && emailChanged) {
      const { error } = await admin.auth.admin.updateUserById(target.user_id, { email, email_confirm: true });
      if (error) return json(req, { error: /already|registered|exists/i.test(error.message) ? "That email already has an account" : "Could not update the sign-in. Check the email." }, 400);
    }
    const { data: row, error } = await admin.rpc("admin_super_update_staff", {
      p_actor_staff_id: me.id, p_staff_id: target.id, p_full_name: fullName, p_role: role, p_shop_id: shopId, p_email: email || null, p_active: active,
    }).single();
    if (error) {
      if (emailChanged && oldEmail && target.user_id) await admin.auth.admin.updateUserById(target.user_id, { email: oldEmail, email_confirm: true });
      const msg = error.message ?? "";
      const known = /own account|at least one active owner|real email|Choose a shop|20 active staff/i.exec(msg);
      return json(req, { error: known ? msg : "Could not save. Try again." }, 400);
    }
    if (target.user_id && password) {
      const { error: pwErr } = await admin.auth.admin.updateUserById(target.user_id, { password });
      if (pwErr) {
        console.error("staff-admin: password not set", pwErr.message);
        return json(req, { error: "The details were saved, but the password wasn't. Open this person again, check the role, and set a longer password." }, 400);
      }
    }
    return json(req, { ok: true, staff: row });
  }

  return json(req, { error: "Unknown action" }, 400);
});

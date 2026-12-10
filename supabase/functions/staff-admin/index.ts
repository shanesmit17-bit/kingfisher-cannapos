// Staff management for owners and managers (two-step verified sessions only).
// Actions: create (manager or budtender), set_active, reset_pin.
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
  const { data: me, error: meErr } = await caller.rpc("current_staff").single<{ id: string | null; role: string; shop_id: string | null; organisation_id: string }>();
  const { data: sessionOk } = await caller.rpc("session_ok");
  if (meErr || !me?.id || !sessionOk || !["owner", "manager"].includes(me.role)) {
    return json(req, { error: "Only a verified owner or manager can manage staff" }, 403);
  }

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
      return json(req, { error: /not allowed|only/i.test(error.message) ? "You can't change this staff member" : "Could not save. Try again." }, 400);
    }
    // A deactivated person loses all data access at once: every security rule checks "active".
    return json(req, { ok: true });
  }

  return json(req, { error: "Unknown action" }, 400);
});

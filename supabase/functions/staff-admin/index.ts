// Staff management for owners and managers (two-step verified sessions only).
// Actions: create (manager or budtender), set_active, reset_pin.
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { json, preflight } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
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
  const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: me, error: meErr } = await caller.rpc("current_staff").single<{ id: string | null; role: string }>();
  const { data: sessionOk } = await caller.rpc("session_ok");
  if (meErr || !me?.id || !sessionOk || !["owner", "manager"].includes(me.role)) {
    return json(req, { error: "Only a verified owner or manager can manage staff" }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(req, { error: "Bad request" }, 400);
  }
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

    // Create the sign-in account. Managers get an invite email; budtenders get a hidden account used only via PIN.
    const loginEmail = role === "manager" ? email : `bt-${crypto.randomUUID()}@${STAFF_EMAIL_DOMAIN}`;
    const created = role === "manager"
      ? await admin.auth.admin.inviteUserByEmail(loginEmail)
      : await admin.auth.admin.createUser({ email: loginEmail, password: randomPassword(), email_confirm: true });
    if (created.error || !created.data.user) {
      return json(req, { error: created.error?.message ?? "Could not create the account" }, 400);
    }

    const { data: staff, error } = await admin.rpc("admin_create_staff", {
      p_actor_staff_id: me.id,
      p_user_id: created.data.user.id,
      p_shop_id: shopId,
      p_full_name: fullName,
      p_role: role,
      p_email: role === "manager" ? email : null,
      p_pin: pin,
    }).single<{ id: string; staff_code: string }>();
    if (error || !staff) {
      await admin.auth.admin.deleteUser(created.data.user.id); // roll back the orphan account
      return json(req, { error: error?.message ?? "Could not add staff member" }, 400);
    }
    return json(req, { staff_id: staff.id, staff_code: staff.staff_code });
  }

  if (action === "set_active" || action === "reset_pin") {
    const staffId = String(body.staff_id ?? "");
    if (!UUID.test(staffId)) return json(req, { error: "Bad request" }, 400);
    const pin = action === "reset_pin" ? String(body.pin ?? "") : null;
    if (pin !== null && !/^\d{6}$/.test(pin)) return json(req, { error: "PIN must be 6 digits" }, 400);
    const { error } = await admin.rpc("admin_update_staff", {
      p_actor_staff_id: me.id,
      p_staff_id: staffId,
      p_active: action === "set_active" ? Boolean(body.active) : null,
      p_new_pin: pin,
    });
    if (error) return json(req, { error: error.message }, 400);
    // A deactivated person loses all data access at once: every security rule checks "active".
    return json(req, { ok: true });
  }

  return json(req, { error: "Unknown action" }, 400);
});

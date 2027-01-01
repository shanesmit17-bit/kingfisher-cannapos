// Clock in, break and clock out on a registered till, with staff ID and PIN.
// It never creates a session: whoever is signed in to sell stays signed in. The database checks the till, the PIN
// (same 5-tries lock as signing in) and decides the time.
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { json, preflight, SECRET_KEY, readObject } from "../_shared/http.ts";
import { isStaffCode } from "../_shared/staffCode.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, SECRET_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  const body = await readObject(req);
  if (!body) return json(req, { error: "Bad request" }, 400);
  const code = String(body.staff_code ?? "").trim().toUpperCase();
  const pin = String(body.pin ?? "");
  const tillId = String(body.till_id ?? "");
  const secret = String(body.till_secret ?? "");
  const action = String(body.action ?? "status");
  if (!isStaffCode(code) || !/^\d{6}$/.test(pin) || !UUID.test(tillId) || !/^[0-9a-f]{64}$/.test(secret)) return json(req, { error: "Staff ID or PIN is wrong" }, 401);
  if (!["status", "in", "break", "resume", "out"].includes(action)) return json(req, { error: "Bad request" }, 400);

  const { data, error } = await admin.rpc("staff_clock_check", { p_staff_code: code, p_pin: pin, p_till_id: tillId, p_till_secret: secret, p_action: action });
  if (error || !data) return json(req, { error: "The staff clock is unavailable. Try again." }, 500);
  const r = data as { ok: boolean; error?: string; state?: string };
  // No state means the person was never let in; with a state, the PIN was right but the action wasn't possible.
  return json(req, r, r.ok || r.state ? 200 : 401);
});

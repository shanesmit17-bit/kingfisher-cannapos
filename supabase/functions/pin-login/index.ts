// PIN sign-in for budtenders on a registered till.
// 1. The database checks the till secret, staff ID and PIN (with lockout after 5 wrong tries).
// 2. On success we mint a one-time sign-in token that the till exchanges for a normal session.
// 3. The till claims this PIN entry for that session (claim_pin_session). Only the claimed session works.
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { json, preflight, SECRET_KEY, readObject } from "../_shared/http.ts";
import { isStaffCode } from "../_shared/staffCode.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, SECRET_KEY(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;

  const body = await readObject(req);
  if (!body) return json(req, { error: "Bad request" }, 400);
  // A page from before sessions were claimed could sign in but not work: say so before the PIN is even checked.
  if (body.claims !== true) return json(req, { error: "CannaPOS was updated. Reload this page, then sign in." }, 409);
  const staffCode = String(body.staff_code ?? "").trim().toUpperCase();
  const pin = String(body.pin ?? "");
  const tillId = String(body.till_id ?? "");
  const tillSecret = String(body.till_secret ?? "");

  if (!isStaffCode(staffCode) || !/^\d{6}$/.test(pin) || !UUID.test(tillId) || !/^[0-9a-f]{64}$/.test(tillSecret)) {
    return json(req, { error: "Staff ID or PIN is wrong" }, 401);
  }

  const { data, error } = await admin.rpc("pin_login_check", {
    p_staff_code: staffCode,
    p_pin: pin,
    p_till_id: tillId,
    p_till_secret: tillSecret,
  }).single<{ ok: boolean; login_email: string | null; message: string; entry: string | null }>();

  if (error || !data) return json(req, { error: "Sign-in is unavailable. Try again." }, 500);
  if (!data.ok || !data.login_email || !data.entry) return json(req, { error: data.message }, 401);

  const link = await admin.auth.admin.generateLink({ type: "magiclink", email: data.login_email });
  if (link.error || !link.data.properties?.hashed_token) {
    return json(req, { error: "Sign-in is unavailable. Try again." }, 500);
  }
  // The till calls auth.verifyOtp({ token_hash, type: "magiclink" }), then claim_pin_session(entry), to finish signing in.
  return json(req, { token_hash: link.data.properties.hashed_token, entry: data.entry });
});

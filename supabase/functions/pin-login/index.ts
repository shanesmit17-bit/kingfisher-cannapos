// PIN sign-in for budtenders on a registered till.
// 1. The database checks the till secret, staff ID and PIN (with lockout after 5 wrong tries).
// 2. On success we mint a one-time sign-in token that the till exchanges for a normal session.
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { json, preflight } from "../_shared/http.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(req, { error: "Bad request" }, 400);
  }
  const staffCode = String(body.staff_code ?? "").trim().toUpperCase();
  const pin = String(body.pin ?? "");
  const tillId = String(body.till_id ?? "");
  const tillSecret = String(body.till_secret ?? "");

  if (!/^[A-Z]{2,4}-\d{4}$/.test(staffCode) || !/^\d{6}$/.test(pin) || !UUID.test(tillId) || !/^[0-9a-f]{64}$/.test(tillSecret)) {
    return json(req, { error: "Staff ID or PIN is wrong" }, 401);
  }

  const { data, error } = await admin.rpc("pin_login_check", {
    p_staff_code: staffCode,
    p_pin: pin,
    p_till_id: tillId,
    p_till_secret: tillSecret,
  }).single<{ ok: boolean; login_email: string | null; message: string }>();

  if (error || !data) return json(req, { error: "Sign-in is unavailable. Try again." }, 500);
  if (!data.ok || !data.login_email) return json(req, { error: data.message }, 401);

  const link = await admin.auth.admin.generateLink({ type: "magiclink", email: data.login_email });
  if (link.error || !link.data.properties?.hashed_token) {
    return json(req, { error: "Sign-in is unavailable. Try again." }, 500);
  }
  // The till calls auth.verifyOtp({ token_hash, type: "magiclink" }) to finish signing in.
  return json(req, { token_hash: link.data.properties.hashed_token });
});

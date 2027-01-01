// KingFisher Console (system admin only): sends the owner's invite email for a granted licence.
// Action: invite { licence_id }. The licence itself is granted, extended and suspended through console_* database
// functions; this function only does what needs the service key: the email.
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { isAllowedOrigin, json, preflight, PUBLISHABLE_KEY, readObject, SECRET_KEY } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, SECRET_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;

  const caller = createClient(url, PUBLISHABLE_KEY(), {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: isAdmin } = await caller.rpc("is_platform_admin");
  if (isAdmin !== true) return json(req, { error: "Only the KingFisher system admin can do this" }, 403);

  const body = await readObject(req);
  const licenceId = String(body?.licence_id ?? "");
  if (body?.action !== "invite" || !UUID.test(licenceId)) return json(req, { error: "Bad request" }, 400);

  const { data: lic } = await admin.from("licences").select("id, owner_email, organisation_id, suspended_at").eq("id", licenceId).maybeSingle();
  if (!lic) return json(req, { error: "Licence not found" }, 404);
  if (lic.organisation_id) return json(req, { error: "This business is set up already" }, 400);
  if (lic.suspended_at) return json(req, { error: "Restore the licence first" }, 400);

  // New owners get an invite; someone who was invited before gets a fresh "choose your password" link instead.
  const origin = req.headers.get("origin") ?? "";
  const redirectTo = isAllowedOrigin(origin) ? `${origin}/` : undefined;
  const invited = await admin.auth.admin.inviteUserByEmail(lic.owner_email, redirectTo ? { redirectTo } : undefined);
  if (invited.error) {
    if (!/already|registered|exists/i.test(invited.error.message)) {
      console.error("licence-admin: invite failed", invited.error.message);
      return json(req, { error: "The invite email could not be sent. Try again." }, 500);
    }
    const again = await admin.auth.resetPasswordForEmail(lic.owner_email, redirectTo ? { redirectTo } : undefined);
    if (again.error) {
      console.error("licence-admin: resend failed", again.error.message);
      return json(req, { error: "The invite email could not be sent. Try again." }, 500);
    }
  }
  await caller.rpc("console_action", { p_id: lic.id, p_action: "resend_invite", p: { note: "Invite email sent" } });
  return json(req, { ok: true });
});

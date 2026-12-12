// Public sign-up: a new shop owner asks for a 14-day trial. Creates the trial licence (self_signup_trial, rate-limited
// per connection and per email) and sends the same "choose your password" invite as a licence from the KingFisher Console.
// After the invite the owner lands on the existing first-sign-in setup, then the setup wizard.
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { isAllowedOrigin, json, preflight, readObject, SECRET_KEY } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, SECRET_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });

async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  const origin = req.headers.get("origin") ?? "";
  if (!isAllowedOrigin(origin)) return json(req, { error: "Sign up on the CannaPOS website" }, 403);

  const body = await readObject(req);
  if (!body) return json(req, { error: "Bad request" }, 400);
  // Bots fill every field, people never see this one.
  if (String(body.website ?? "") !== "") return json(req, { ok: true });
  const email = String(body.email ?? "").trim().toLowerCase();
  const business = String(body.business ?? "").trim();
  if (body.accept !== true) return json(req, { error: "Accept the terms and privacy notice first" }, 400);
  // KingFisher Market (step 4): suppliers sign up here too, free. Same invite email, then they land in the supplier portal.
  const supplier = body.kind === "supplier";

  // The connection is stored only as a salted hash, for the rate limit.
  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const ipHash = await sha256(`${ip}|${SECRET_KEY().slice(-16)}`);

  const { data, error } = supplier
    ? await admin.rpc("supplier_signup", {
      p: {
        email, trading_name: String(body.trading_name ?? "").trim(), contact_name: String(body.contact_name ?? "").trim(),
        phone: String(body.phone ?? "").trim(), province: String(body.province ?? ""),
        supply_types: Array.isArray(body.supply_types) ? body.supply_types.slice(0, 30).map(String) : [], accept: true,
      },
      p_ip_hash: ipHash,
    })
    : await admin.rpc("self_signup_trial", { p_email: email, p_business: business, p_ip_hash: ipHash });
  if (error) {
    console.error("self-signup: rpc failed", error.message);
    return json(req, { error: "Sign-up is not available right now. Try again in a few minutes." }, 500);
  }
  const result = data as { error?: string; status?: string };
  if (result.error) return json(req, { error: result.error }, 400);

  const redirectTo = supplier ? `${origin}/supplier` : `${origin}/`;
  const invited = await admin.auth.admin.inviteUserByEmail(email, { redirectTo });
  if (invited.error) {
    if (!/already|registered|exists/i.test(invited.error.message)) {
      console.error("self-signup: invite failed", invited.error.message);
      return json(req, { error: "We couldn't send the email. Try again in a few minutes." }, 500);
    }
    const again = await admin.auth.resetPasswordForEmail(email, { redirectTo });
    if (again.error) {
      console.error("self-signup: resend failed", again.error.message);
      return json(req, { error: "We couldn't send the email. Try again in a few minutes." }, 500);
    }
  }
  return json(req, { ok: true, status: result.status });
});

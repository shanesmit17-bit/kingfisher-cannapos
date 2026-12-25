// CannaPOS billing: card checkout, the payment provider's webhook, and charging saved cards for renewals.
// Paystack is built in. Until KingFisher has its merchant account, the secret below is not set and card payments
// answer "not switched on yet" (owners pay by EFT; Shane marks those invoices paid in the Console).
//
// PLACEHOLDERS (Supabase > Edge Functions > Secrets), set when the accounts exist:
//   PAYSTACK_SECRET_KEY   sk_test_... / sk_live_...   (the public key goes in the Console > Billing settings)
//   BILLING_CRON_TOKEN    set fresh on every run by .github/workflows/billing-renew.yml (nothing to do by hand)
// Paystack dashboard > Settings > API keys & webhooks > Webhook URL:  https://<project>.supabase.co/functions/v1/billing
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { isAllowedOrigin, json, preflight, PUBLISHABLE_KEY, readObject, SECRET_KEY } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, SECRET_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });
const PAYSTACK = "https://api.paystack.co";
const secret = () => Deno.env.get("PAYSTACK_SECRET_KEY") ?? "";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function hmac512(key: string, body: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(key), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function paystack(path: string, body: unknown) {
  const r = await fetch(`${PAYSTACK}${path}`, { method: "POST", headers: { Authorization: `Bearer ${secret()}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return (await r.json()) as { status: boolean; message: string; data?: Record<string, unknown> };
}
// Each attempt needs a unique reference; the invoice number is kept in the metadata.
const ref = (invoiceNo: string) => `${invoiceNo}.${Date.now().toString(36)}`;
const invoiceOf = (d: Record<string, unknown>) =>
  String((d.metadata as Record<string, unknown> | undefined)?.invoice_no ?? String(d.reference ?? "").split(".")[0]);

Deno.serve(async (req) => {
  // ── Webhook from Paystack (server to server, signed) ──
  const signature = req.headers.get("x-paystack-signature");
  if (signature) {
    if (!secret()) return new Response("not configured", { status: 503 });
    const raw = await req.text();
    if (!same(await hmac512(secret(), raw), signature)) return new Response("bad signature", { status: 401 });
    const ev = JSON.parse(raw) as { event: string; data: Record<string, unknown> };
    const d = ev.data ?? {};
    // A failed charge is known by its reference: the renewal run below records it under the same id, so it counts once.
    const eventId = ev.event === "charge.failed" ? `paystack:charge.failed:${String(d.reference ?? d.id)}` : `paystack:${ev.event}:${String(d.id ?? d.reference)}`;
    const auth = (d.authorization ?? {}) as Record<string, unknown>;
    if (ev.event === "charge.success") {
      const { error } = await admin.rpc("billing_payment", { p: {
        event_id: eventId, invoice_no: invoiceOf(d), amount_cents: Number(d.amount), ref: String(d.reference ?? ""),
        card_brand: String(auth.brand ?? ""), card_last4: String(auth.last4 ?? ""), authorization: auth.reusable ? String(auth.authorization_code ?? "") : "" } });
      if (error) { console.error("billing: payment not applied", error.message); return new Response("retry", { status: 500 }); }
    } else if (ev.event === "charge.failed" || ev.event === "invoice.payment_failed") {
      const { error } = await admin.rpc("billing_payment_failed", { p: { event_id: eventId, old_event_id: `paystack:${ev.event}:${String(d.id ?? d.reference)}`, invoice_no: invoiceOf(d), reason: String(d.gateway_response ?? d.message ?? ev.event) } });
      if (error) { console.error("billing: failed payment not recorded", error.message); return new Response("retry", { status: 500 }); }
    }
    return new Response("ok");
  }

  const early = preflight(req);
  if (early) return early;
  const body = await readObject(req);
  if (!body) return json(req, { error: "Bad request" }, 400);

  // ── Daily renewal run: charge saved cards for due invoices ──
  if (body.action === "renew") {
    const token = Deno.env.get("BILLING_CRON_TOKEN") ?? "";
    if (!token || !same(req.headers.get("x-cron-token") ?? "", token)) return json(req, { error: "Not allowed" }, 403);
    if (!secret()) return json(req, { ok: true, skipped: "card payments not switched on yet" });
    const { data: due, error: dueErr } = await admin.rpc("billing_due_charges");
    if (dueErr) { console.error("billing: due list failed", dueErr.message); return json(req, { error: "Could not read what is due" }, 500); } // nothing charged yet
    let tried = 0;
    let problems = 0; // reported with a 200: the workflow must not repeat the run, because other cards were charged already
    for (const c of (due ?? []) as { invoice_no: string; amount_cents: number; email: string; authorization_code: string }[]) {
      tried++;
      const reference = ref(c.invoice_no);
      let r: Awaited<ReturnType<typeof paystack>>;
      try {
        r = await paystack("/transaction/charge_authorization", {
          authorization_code: c.authorization_code, email: c.email, amount: c.amount_cents, currency: "ZAR", reference, metadata: { invoice_no: c.invoice_no } });
      } catch (e) { console.error("billing: no answer for", reference, e); problems++; continue; } // may have gone through: the webhook tells
      // Success arrives as a webhook. A refused request or a declined card is recorded straight away.
      if (r.status && r.data?.status !== "failed") continue;
      const failed = { event_id: `paystack:charge.failed:${reference}`, invoice_no: c.invoice_no, reason: String(r.status ? r.data?.gateway_response ?? "Card declined" : r.message) };
      let { error } = await admin.rpc("billing_payment_failed", { p: failed });
      if (error) ({ error } = await admin.rpc("billing_payment_failed", { p: failed })); // the same id counts once
      if (error) { console.error("billing: decline not recorded", reference, error.message); problems++; }
    }
    return json(req, { ok: problems === 0, tried, problems });
  }

  // ── Owner pays an invoice by card ──
  if (body.action === "checkout") {
    const origin = req.headers.get("origin") ?? "";
    if (!isAllowedOrigin(origin)) return json(req, { error: "Pay from the CannaPOS website" }, 403);
    const invoiceId = String(body.invoice_id ?? "");
    if (!UUID.test(invoiceId)) return json(req, { error: "Bad request" }, 400);
    const caller = createClient(url, PUBLISHABLE_KEY(), {
      global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }, auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await caller.rpc("billing_checkout_info", { p_invoice_id: invoiceId });
    if (error) return json(req, { error: error.message }, 400);
    const info = data as { invoice_no: string; amount_cents: number; email: string; provider: string };
    if (info.provider !== "paystack" || !secret()) {
      return json(req, { not_configured: true, error: "Card payments switch on soon. For now, pay by EFT using the invoice number as reference." }, 503);
    }
    const r = await paystack("/transaction/initialize", {
      email: info.email, amount: info.amount_cents, currency: "ZAR", reference: ref(info.invoice_no),
      callback_url: `${origin}/billing?paid=${encodeURIComponent(info.invoice_no)}`, metadata: { invoice_no: info.invoice_no },
      channels: ["card"] });
    if (!r.status || !r.data?.authorization_url) {
      console.error("billing: checkout failed", r.message);
      return json(req, { error: "The payment page couldn't open. Try again in a minute." }, 502);
    }
    return json(req, { url: r.data.authorization_url });
  }
  return json(req, { error: "Bad request" }, 400);
});

// Sends a purchase request (email) to a supplier. Called from the shop's order screen, never from a browser directly to the email service.
// The email key stays here, in server secrets. Until the email service and domain are set up, this answers "not switched on yet"
// and the order simply shows "Request not sent". Nothing else breaks.
//
// PLACEHOLDERS (Supabase > Edge Functions > Secrets), set when the domain kingfisherpos.co.za is verified with the email sender (SPF/DKIM):
//   EMAIL_API_KEY     the email service key (Resend: re_...)
//   EMAIL_FROM        defaults to "KingFisher CannaPOS <info@kingfisherpos.co.za>"
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { json, preflight, PUBLISHABLE_KEY, readObject, SECRET_KEY } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, SECRET_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

interface Info {
  po_id: string; po_no: string; note: string | null; expected_date: string | null; shop_name: string; shop_email: string | null;
  supplier_name: string; supplier_email: string | null; lines: { name: string; sell_by: string; qty: number; cost_cents: number }[];
}

function template(i: Info): { subject: string; html: string; text: string } {
  const q = (l: Info["lines"][number]) => (l.sell_by === "gram" ? `${Number(l.qty)} g` : `${Number(l.qty)} units`);
  const rows = i.lines.map((l) => `<tr><td style="padding:6px 12px 6px 0">${esc(l.name)}</td><td style="padding:6px 0;text-align:right">${esc(q(l))}</td></tr>`).join("");
  const due = i.expected_date ? `<p>Needed by <b>${esc(i.expected_date)}</b>.</p>` : "";
  const note = i.note ? `<p><b>Note:</b> ${esc(i.note)}</p>` : "";
  const html = `<div style="font-family:Arial,sans-serif;color:#10242b;max-width:560px"><h2 style="margin:0 0 8px">Purchase request ${esc(i.po_no)}</h2>
<p>Hi ${esc(i.supplier_name)}, ${esc(i.shop_name)} would like to order:</p><table style="border-collapse:collapse;font-size:15px">${rows}</table>${due}${note}
<p>Please reply to this email to confirm availability and delivery.</p><p style="color:#5f7f87;font-size:12px">Sent with KingFisher CannaPOS</p></div>`;
  const text = `Purchase request ${i.po_no}\n${i.shop_name} would like to order:\n${i.lines.map((l) => `- ${l.name}: ${q(l)}`).join("\n")}\n${i.expected_date ? `Needed by ${i.expected_date}\n` : ""}${i.note ? `Note: ${i.note}\n` : ""}Please reply to confirm availability and delivery.`;
  return { subject: `Purchase request ${i.po_no} from ${i.shop_name}`, html, text };
}

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  const body = await readObject(req);
  const poId = String(body?.po_id ?? "");
  if (!UUID.test(poId)) return json(req, { error: "Bad request" }, 400);

  // The caller's own session decides whether they may see this order.
  const caller = createClient(url, PUBLISHABLE_KEY(), {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await caller.rpc("po_request_info", { p_id: poId });
  if (error) return json(req, { error: error.message }, 400);
  const info = data as Info;

  const key = Deno.env.get("EMAIL_API_KEY") ?? "";
  if (!key) {
    await admin.rpc("po_request_result", { p_id: poId, p_ok: false, p_error: "Email sending is not switched on yet" });
    return json(req, { sent: false, not_configured: true, error: "Email sending is not switched on yet. The order is saved. Send it by WhatsApp or print it for now." }, 200);
  }
  if (!info.supplier_email) {
    await admin.rpc("po_request_result", { p_id: poId, p_ok: false, p_error: "The supplier has no email address" });
    return json(req, { sent: false, error: "This supplier has no email address. Add one on the supplier page." }, 200);
  }
  const mail = template(info);
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: Deno.env.get("EMAIL_FROM") ?? "KingFisher CannaPOS <info@kingfisherpos.co.za>", to: [info.supplier_email],
      ...(info.shop_email ? { reply_to: info.shop_email } : {}), subject: mail.subject, html: mail.html, text: mail.text }) });
  if (!r.ok) {
    console.error("po-send: email service refused", r.status);
    await admin.rpc("po_request_result", { p_id: poId, p_ok: false, p_error: `Email service said ${r.status}` });
    return json(req, { sent: false, error: "The email could not be sent. Try again in a minute." }, 200);
  }
  await admin.rpc("po_request_result", { p_id: poId, p_ok: true, p_error: null });
  return json(req, { sent: true });
});

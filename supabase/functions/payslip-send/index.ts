// Emails one payslip to the person's own saved address. Only the owner, with pay open, can press send: the database checks that.
// Uses the same email settings as po-send (EMAIL_API_KEY, EMAIL_FROM). Without them it answers "not set up yet" and nothing is sent.
import { createClient } from "npm:@supabase/supabase-js@2.87.0";
import { json, preflight, PUBLISHABLE_KEY, readObject, SECRET_KEY } from "../_shared/http.ts";

const url = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(url, SECRET_KEY(), { auth: { persistSession: false, autoRefreshToken: false } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const rand = (c: unknown) => { const n = Number(c ?? 0) / 100; return `${n < 0 ? "-" : ""}R ${Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, " ")}`; };
const day = (d: unknown) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

interface Line { section: string; label: string; qty: number | null; unit: string | null; rate: number | null; amount: number }
// deno-lint-ignore no-explicit-any
type Body = Record<string, any> & { lines: Line[] };

function template(b: Body): { subject: string; html: string; text: string } {
  const rows = (section: string) => b.lines.filter((l) => l.section === section);
  const detail = (l: Line) => (l.qty ? `${Number(Number(l.qty).toFixed(2))} ${l.unit ?? ""}${l.rate ? ` at ${rand(l.rate)}` : ""}` : "");
  const tr = (l: string, v: string, sub = "", bold = false) => `<tr><td style="padding:7px 12px 7px 0;border-bottom:1px solid #e6eef0${bold ? ";font-weight:700" : ""}">${esc(l)}${sub ? `<br><span style="color:#5f7f87;font-size:12px">${esc(sub)}</span>` : ""}</td><td style="padding:7px 0;text-align:right;white-space:nowrap;border-bottom:1px solid #e6eef0${bold ? ";font-weight:700" : ""}">${esc(v)}</td></tr>`;
  const html = `<div style="font-family:Arial,sans-serif;color:#10242b;max-width:600px;font-size:14px;line-height:1.45">
<div style="background:#061418;color:#fff;padding:18px 20px;border-radius:12px 12px 0 0"><div style="font-size:12px;letter-spacing:2px;color:#ff8a2a">PAYSLIP</div><div style="font-size:20px;font-weight:700">${esc(b.employer.trading)}</div><div style="color:#b9d3d9;font-size:12px">${esc(b.employer.name)}${b.employer.address ? `, ${esc(b.employer.address)}` : ""}</div></div>
<div style="border:1px solid #dde9eb;border-top:0;border-radius:0 0 12px 12px;padding:18px 20px">
<p style="margin:0 0 4px"><b>${esc(b.employee.name)}</b>, ${esc(b.employee.job)} (${esc(b.employee.staff_code)})</p>
<p style="margin:0 0 14px;color:#5f7f87">${esc(day(b.from))} to ${esc(day(b.to))}. Pay day ${esc(day(b.pay_date))}. ${esc(b.slip_no)}</p>
<table style="border-collapse:collapse;width:100%">${rows("earning").map((l) => tr(l.label, rand(l.amount), detail(l))).join("")}${tr("Total earned", rand(b.gross), "", true)}${rows("deduction").map((l) => tr(l.label, `-${rand(l.amount)}`)).join("")}${tr("Total taken off", `-${rand(b.deductions)}`, "", true)}
<tr><td style="padding:12px 0;font-size:18px;font-weight:700">Take-home pay</td><td style="padding:12px 0;text-align:right;font-size:18px;font-weight:700;color:#0a6f87">${rand(b.net)}</td></tr></table>
<p style="color:#5f7f87;font-size:12px;margin:10px 0 0">Hourly wage ${rand(b.hourly_cents)}, overtime ${rand(b.overtime_cents)}. Employer's UIF ${rand(b.uif_employer)}. This tax year: earned ${rand(b.ytd.gross)}, PAYE ${rand(b.ytd.paye)}.${b.leave?.annual != null ? ` Annual leave left: ${Number(b.leave.annual)} days.` : ""}</p>
${b.note ? `<p style="margin:12px 0 0">${esc(b.note)}</p>` : ""}</div><p style="color:#5f7f87;font-size:12px">Something wrong? Speak to your employer. Sent with KingFisher CannaPOS.</p></div>`;
  const text = [`Payslip ${b.slip_no}`, b.employer.trading, `${b.employee.name}, ${b.employee.job}`, `${day(b.from)} to ${day(b.to)}. Pay day ${day(b.pay_date)}`, "",
    ...rows("earning").map((l) => `${l.label}${detail(l) ? ` (${detail(l)})` : ""}: ${rand(l.amount)}`), `Total earned: ${rand(b.gross)}`, "", ...rows("deduction").map((l) => `${l.label}: -${rand(l.amount)}`), `Take-home pay: ${rand(b.net)}`, b.note ?? ""].join("\n");
  return { subject: `Your payslip from ${b.employer.trading}, ${day(b.pay_date)}`, html, text };
}

Deno.serve(async (req) => {
  const early = preflight(req);
  if (early) return early;
  const body = await readObject(req);
  const id = String(body?.slip_id ?? "");
  if (!UUID.test(id)) return json(req, { error: "Bad request" }, 400);
  const key = Deno.env.get("EMAIL_API_KEY") ?? "";
  if (!key) return json(req, { sent: false, not_configured: true, error: "Email isn't set up yet. Payslips can still be viewed on screen." }, 200);

  const caller = createClient(url, PUBLISHABLE_KEY(), { global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } }, auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await caller.rpc("payslip_email_info", { p_slip_id: id });
  if (error) return json(req, { error: error.message }, 400);
  const info = data as { log_id: number; to: string; body: Body };
  const mail = template(info.body);
  let ok = false, why: string | null = "No answer from the email service";
  try {
    const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "Idempotency-Key": `payslip-${info.log_id}` },
      body: JSON.stringify({ from: Deno.env.get("EMAIL_FROM") ?? "KingFisher CannaPOS <info@kingfisherpos.co.za>", to: [info.to], subject: mail.subject, html: mail.html, text: mail.text }) });
    ok = r.ok; why = r.ok ? null : `Email service said ${r.status}`;
  } catch { /* keep the reason above */ }
  await admin.rpc("payslip_email_result", { p_log_id: info.log_id, p_ok: ok, p_error: why });
  return json(req, ok ? { sent: true } : { sent: false, error: "The email could not be sent. Try again in a minute." }, 200);
});

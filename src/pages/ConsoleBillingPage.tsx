import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Link } from "react-router-dom";
import Icon from "../components/Icon";
import { Card, Choice, Toggle } from "../components/Controls";
import { Tile } from "./ConsolePage";
import { day, INV_LABEL, type InvoiceStatus, type Plan } from "../lib/billing";
import { money, toCents } from "../lib/products";
import { supabase, friendlyError } from "../lib/supabase";

// KingFisher Console > Billing (Shane only): plans and prices, KingFisher's billing details (placeholders until the
// merchant account, bank and VAT details exist), income, renewals, and marking EFT payments.
type Config = Record<string, string | number | boolean | null>;
interface ConsoleInvoice { id: string; invoice_no: string; business: string; status: InvoiceStatus; amount_cents: number; period_start: string; created_at: string; paid_at: string | null; paid_via: string | null; attempts: number; last_error: string | null }
interface Data {
  config: Config; missing: string[]; plans: (Plan & { active: boolean; sort: number })[];
  totals: { mrr_cents: number; paid_month_cents: number; open_cents: number; active: number; past_due: number; paused: number; trials: number };
  renewals: { licence_id: string; business: string; ends_at: string; package: string; status: string }[];
  invoices: ConsoleInvoice[];
}
const MISSING: Record<string, string> = {
  bank_account_no: "Bank account for EFT", company_reg: "Company registration no.", company_address: "Company address", company_email: "Billing email",
  vat_number: "VAT number", public_key: "Paystack public key (and the secret key in Supabase)",
};
const TEXT: [string, string, string][] = [
  ["company_name", "Company name", "KingFisher Retail Solutions"], ["company_reg", "Company registration no.", "e.g. 2026/123456/07"],
  ["company_address", "Address", "Street, town, code"], ["company_email", "Billing email", "accounts@…"], ["company_phone", "Phone", ""],
];
const BANK: [string, string, string][] = [
  ["bank_name", "Bank", "e.g. FNB"], ["bank_account_name", "Account name", ""], ["bank_account_no", "Account number", ""],
  ["bank_branch_code", "Branch code", "e.g. 250655"], ["bank_account_type", "Account type", "Cheque / Business"],
];

export default function ConsoleBillingPage() {
  const nav = useNavigate();
  const [d, setD] = useState<Data | null>(null);
  const [cfg, setCfg] = useState<Config>({});
  const [plans, setPlans] = useState<(Plan & { active: boolean; sort: number; rand: string })[]>([]);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);

  const apply = (x: Data) => { setD(x); setCfg(x.config); setPlans(x.plans.map((p) => ({ ...p, rand: (p.price_cents / 100).toFixed(2) }))); };
  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc("console_billing");
    if (err) return setError(friendlyError(err));
    apply(data as Data);
  }, []);
  useEffect(() => { void load(); }, [load]);
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(""), 4000); };

  async function save() {
    setBusy(true); setError("");
    const clean = Object.fromEntries(Object.entries(cfg).map(([k, v]) => [k, typeof v === "string" && v.trim() === "" ? null : v]));
    const { data, error: err } = await supabase.rpc("console_billing_save", { p: {
      config: clean, plans: plans.map(({ rand, ...p }) => ({ ...p, price_cents: toCents(rand) })) } });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    apply(data as Data); flash("Billing settings saved ✓");
  }
  async function act(inv: ConsoleInvoice, action: "mark_paid" | "void") {
    let p = {};
    if (action === "mark_paid") {
      const ref = prompt(`EFT received for ${inv.invoice_no} (${money(inv.amount_cents)})?\nType the bank reference or date:`);
      if (!ref) return;
      p = { ref };
    } else if (!confirm(`Cancel invoice ${inv.invoice_no}?`)) return;
    const { error: err } = await supabase.rpc("console_invoice_action", { p_id: inv.id, p_action: action, p });
    if (err) return setError(friendlyError(err));
    flash(action === "mark_paid" ? `${inv.invoice_no} paid. Licence extended (and reopened if it was paused).` : `${inv.invoice_no} cancelled.`);
    await load();
  }
  const set = (k: string, v: string | number | boolean | null) => setCfg((c) => ({ ...c, [k]: v }));
  const txt = (k: string) => (cfg[k] ?? "") as string;

  if (!d) return error ? <div className="error">{error}</div> : <p className="muted">Loading billing…</p>;
  const t = d.totals;
  return (
    <>
      <div className="console-hero">
        <div>
          <div className="row" style={{ gap: 10 }}><span className="su-badge"><Icon name="crown" size={13} />Super user</span><Link className="small" to="/console">← Licences</Link></div>
          <h1 style={{ marginTop: 8 }}>Billing</h1>
          <p className="muted" style={{ marginTop: 6, maxWidth: 680 }}>Plans and prices, your billing details and who has paid. Card payments switch on by themselves once the Paystack keys are in; until then owners pay by EFT and you mark it here.</p>
        </div>
        <button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save changes"}</button>
      </div>
      {toast && <div className="notice" role="status">{toast}</div>}
      {error && <div className="error" role="alert">{error}</div>}

      {d.missing.length > 0 && (
        <div className="cb-missing">
          <Icon name="alert" size={18} />
          <div><b>Placeholders still to fill in</b><span>{d.missing.map((m) => MISSING[m] ?? m).join(" · ")}</span></div>
        </div>
      )}

      <div className="grid tiles console-tiles">
        <Tile label="Monthly income" value={money(t.mrr_cents)} sub={`${t.active} paying business${t.active === 1 ? "" : "es"}`} mono />
        <Tile label="Paid this month" value={money(t.paid_month_cents)} sub="Card and EFT" mono />
        <Tile label="Waiting to be paid" value={money(t.open_cents)} sub="Open invoices" mono tone={t.open_cents ? "warn" : undefined} onClick={() => nav("/console?filter=due_soon")} />
        <Tile label="Overdue / paused" value={`${t.past_due} / ${t.paused}`} sub="In grace / view only" tone={t.past_due + t.paused ? "danger" : undefined} onClick={() => nav("/console?filter=overdue")} />
        <Tile label="On trial" value={t.trials} sub="14-day free trials" onClick={() => nav("/console")} />
      </div>

      <div className="cb-grid">
        <Card icon="invoice" title="Plans and prices" sub="Per shop, VAT included if you're registered. Changes apply to new invoices.">
          <div className="cb-plans">
            {plans.map((p, i) => (
              <div key={p.code} className="cb-plan">
                <input className="input" value={p.name} onChange={(e) => setPlans(plans.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} aria-label="Plan name" />
                <select className="input" value={p.period} onChange={(e) => setPlans(plans.map((x, j) => (j === i ? { ...x, period: e.target.value as Plan["period"] } : x)))} aria-label="Period">
                  <option value="monthly">Monthly</option><option value="yearly">Yearly</option></select>
                <label className="cb-rand">R<input className="input mono" inputMode="decimal" value={p.rand} onChange={(e) => setPlans(plans.map((x, j) => (j === i ? { ...x, rand: e.target.value } : x)))} aria-label="Price per shop" /></label>
                <label className="check"><input type="checkbox" checked={p.active} onChange={(e) => setPlans(plans.map((x, j) => (j === i ? { ...x, active: e.target.checked } : x)))} /> On sale</label>
                <input className="input cb-desc" value={p.description ?? ""} placeholder="Short description for owners" onChange={(e) => setPlans(plans.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} aria-label="Description" />
              </div>
            ))}
          </div>
        </Card>

        <Card icon="cash" title="Card payments" sub="Paystack: South African cards with saved-card renewals. PayFast is kept as the backup option.">
          <Choice value={(cfg.provider as string) ?? "none"} onChange={(v) => set("provider", v)} options={[
            ["none", "Not yet", "EFT only for now"], ["paystack", "Paystack", "Cards, renewals automatic"], ["payfast", "PayFast", "Backup (to connect later)"]]} />
          <div className="form-row">
            <div className="field"><label htmlFor="cb-pk">Public key</label><input id="cb-pk" className="input mono" placeholder="pk_test_… (placeholder)" value={txt("public_key")} onChange={(e) => set("public_key", e.target.value)} /></div>
            <div className="field"><label htmlFor="cb-mode">Mode</label><select id="cb-mode" className="input" value={(cfg.mode as string) ?? "test"} onChange={(e) => set("mode", e.target.value)}><option value="test">Test</option><option value="live">Live</option></select></div>
          </div>
          <p className="muted small">The <b>secret key</b> never goes here: it's set once as the Supabase secret <span className="mono">PAYSTACK_SECRET_KEY</span>. Claude can do that for you when the account is open.</p>
        </Card>

        <Card icon="shops" title="Your company on invoices" sub="Shown on every invoice. Empty fields print as “to be added”.">
          <div className="form-row cb-two">{TEXT.map(([k, l, ph]) => <div key={k} className="field"><label htmlFor={`cb-${k}`}>{l}</label><input id={`cb-${k}`} className="input" placeholder={ph} value={txt(k)} onChange={(e) => set(k, e.target.value)} /></div>)}</div>
          <Toggle label="VAT registered" hint="Invoices become TAX INVOICES and show the VAT part" value={!!cfg.vat_registered} onChange={(v) => set("vat_registered", v)} />
          {!!cfg.vat_registered && <div className="field"><label htmlFor="cb-vat">VAT number</label><input id="cb-vat" className="input mono" placeholder="4xxxxxxxxx" value={txt("vat_number")} onChange={(e) => set("vat_number", e.target.value.replace(/\s/g, ""))} /></div>}
        </Card>

        <Card icon="cash" title="Bank details for EFT" sub="Owners see these on their Billing screen and invoices. Leave empty until the account is ready.">
          <div className="form-row cb-two">{BANK.map(([k, l, ph]) => <div key={k} className="field"><label htmlFor={`cb-${k}`}>{l}</label><input id={`cb-${k}`} className="input" placeholder={ph} value={txt(k)} onChange={(e) => set(k, e.target.value)} /></div>)}</div>
          <div className="form-row cb-two">
            <div className="field"><label htmlFor="cb-grace">Grace before pausing (days)</label><input id="cb-grace" className="input mono" inputMode="numeric" value={String(cfg.grace_days ?? 7)} onChange={(e) => set("grace_days", Number(e.target.value.replace(/\D/g, "")) || 0)} /></div>
            <div className="field"><label htmlFor="cb-note">Note on invoices</label><input id="cb-note" className="input" placeholder="e.g. Thank you for choosing CannaPOS" value={txt("invoice_note")} onChange={(e) => set("invoice_note", e.target.value)} /></div>
          </div>
        </Card>
      </div>

      {d.renewals.length > 0 && (
        <section className="card table-wrap">
          <h3 style={{ marginBottom: 8 }}>Ending in the next 30 days</h3>
          <table><thead><tr><th>Business</th><th>Ends</th><th>Package</th><th>Billing</th></tr></thead>
            <tbody>{d.renewals.map((r) => <tr key={r.licence_id}><td style={{ fontWeight: 600 }}>{r.business}</td><td className="num">{day(r.ends_at)}</td><td>{r.package}</td><td className="small muted">{r.status === "manual" ? "You renew by hand" : r.status}</td></tr>)}</tbody></table>
        </section>
      )}

      <section className="card table-wrap">
        <h3 style={{ marginBottom: 8 }}>Invoices</h3>
        {d.invoices.length === 0 ? <p className="muted small">No invoices yet. They appear when an owner chooses a plan.</p> : (
          <table>
            <thead><tr><th>Invoice</th><th>Business</th><th className="num">Amount</th><th>Status</th><th>Paid</th><th /></tr></thead>
            <tbody>{d.invoices.map((i) => (
              <tr key={i.id}>
                <td className="mono inv-no"><Link to={`/console/billing/invoices/${i.id}`}>{i.invoice_no}</Link></td>
                <td>{i.business}</td><td className="num">{money(i.amount_cents)}</td>
                <td><span className={`badge ${INV_LABEL[i.status][1]}`} title={i.last_error ?? ""}>{INV_LABEL[i.status][0]}</span></td>
                <td className="small muted">{i.paid_at ? `${day(i.paid_at)} · ${i.paid_via}` : i.attempts ? `${i.attempts} card attempt${i.attempts === 1 ? "" : "s"}` : ""}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{(i.status === "open" || i.status === "failed") && <>
                  <button className="btn small primary" onClick={() => void act(i, "mark_paid")}>EFT received</button>{" "}
                  <button className="btn small ghost" onClick={() => void act(i, "void")}>Cancel</button></>}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
    </>
  );
}

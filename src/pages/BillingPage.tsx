import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import Icon from "../components/Icon";
import { useAuth } from "../lib/auth";
import { callFunction } from "../lib/api";
import { day, INV_LABEL, SUB_LABEL, type MyBilling, type Plan } from "../lib/billing";
import { money } from "../lib/products";
import { supabase, friendlyError } from "../lib/supabase";

// Owner: the CannaPOS plan, paying invoices (card when switched on, EFT meanwhile) and invoice history.
export default function BillingPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [params, setParams] = useSearchParams();
  const paidRef = params.get("paid");
  const [b, setB] = useState<MyBilling | null>(null);
  const [shops, setShops] = useState(1);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [eftFor, setEftFor] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc("my_billing");
    if (err) return setError(friendlyError(err));
    const d = data as MyBilling;
    setB(d);
    setShops((s) => Math.max(s, d.subscription?.shops ?? 0, d.licence.shops_used));
  }, []);
  useEffect(() => { if (token) void load(); }, [token, load]);
  // Back from the card page: the provider confirms in a few seconds.
  useEffect(() => {
    if (!paidRef || !token) return;
    const t = setTimeout(() => { void load(); }, 4000);
    return () => clearTimeout(t);
  }, [paidRef, token, load]);

  async function choose(p: Plan) {
    setBusy(p.code); setError("");
    const { error: err } = await supabase.rpc("choose_plan", { p_plan_code: p.code, p_shops: shops });
    setBusy("");
    if (err) return setError(friendlyError(err));
    await load();
  }
  async function payCard(invoiceId: string, invoiceNo: string) {
    setBusy("pay"); setError("");
    try {
      const r = await callFunction("billing", { action: "checkout", invoice_id: invoiceId });
      if (typeof r.url === "string") { location.href = r.url; return; }
    } catch (e) {
      setEftFor(invoiceNo);
      setError(e instanceof Error ? e.message : "Card payment didn't open.");
    }
    setBusy("");
  }
  async function cancel() {
    if (!confirm("Cancel your plan? CannaPOS keeps working until the end of the period you've paid for.")) return;
    const { error: err } = await supabase.rpc("cancel_plan");
    if (err) return setError(friendlyError(err));
    await load();
  }

  if (!b) return error ? <div className="error">{error}</div> : <p className="muted">Loading billing…</p>;
  const { licence: l, subscription: sub, open_invoice: open, pay } = b;
  const daysLeft = l.ends_at ? Math.ceil((Date.parse(l.ends_at) - Date.now()) / 86_400_000) : null;
  const monthly = b.plans.find((p) => p.period === "monthly");
  const current = b.plans.find((p) => p.code === sub?.plan_code);
  const [subLabel, subCls] = sub ? SUB_LABEL[sub.status] : l.package === "trial" ? ["Free trial", "ok"] : ["Managed by KingFisher", "ok"];
  const headline = l.package === "lifetime" ? "Lifetime licence: nothing to pay"
    : sub?.status === "paused" || l.state === "suspended" ? "Paused: view and export only"
    : sub?.status === "past_due" ? `Payment overdue${sub.grace_until ? `: pauses on ${day(sub.grace_until)}` : ""}`
    : l.package === "trial" && !sub ? `${Math.max(daysLeft ?? 0, 0)} days left in your free trial`
    : sub?.status === "active" && current ? `Next payment ${money(current.price_cents * sub.shops)} on ${day(l.ends_at)}`
    : sub?.status === "pending" ? "Pay your first invoice to start the plan" : `Licence runs to ${day(l.ends_at)}`;

  return (
    <>
      <div className="ph"><div><h1>Billing &amp; plan</h1><p>Your CannaPOS licence, how you pay, and every invoice.</p></div></div>
      {paidRef && <div className="notice row" style={{ justifyContent: "space-between" }} role="status"><span>Thank you! Payment for <b>{paidRef}</b> is being confirmed. This updates in a few seconds.</span><button className="btn small" onClick={() => setParams({})}>OK</button></div>}
      {error && <div className="error" role="alert">{error}</div>}

      <section className={`bl-hero ${sub?.status ?? (l.package === "trial" ? "trial" : "ok")}`}>
        <div className="bl-main">
          <span className={`badge ${subCls}`}>{subLabel}</span>
          <h2>{headline}</h2>
          <p>{current ? `${current.name} plan · ${sub?.shops} shop${sub?.shops === 1 ? "" : "s"} · ` : ""}Licence #{l.licence_no} · {l.shops_used} of {l.shops_allowed} shop{l.shops_allowed === 1 ? "" : "s"} in use
            {l.ends_at && l.package !== "lifetime" ? ` · paid up to ${day(l.ends_at)}` : ""}</p>
        </div>
        <div className="bl-card">
          <Icon name="cash" size={22} />
          {sub?.card_last4 ? <span><b>{(sub.card_brand ?? "Card").toUpperCase()} ···· {sub.card_last4}</b><small>Charged automatically each period</small></span>
            : <span><b>No card saved</b><small>{pay.online ? "Pay an invoice by card to save it" : "Card payments switch on soon"}</small></span>}
        </div>
      </section>

      {open && (
        <section className="card bl-open">
          <div>
            <div className="bl-k">{open.status === "failed" ? "Card declined: please pay" : "Ready to pay"}</div>
            <div className="bl-amt">{money(open.amount_cents)}</div>
            <p className="muted small">Invoice {open.invoice_no} · {day(open.period_start)} to {day(open.period_end)}</p>
          </div>
          <div className="bl-pay">
            {pay.online && <button className="btn primary" disabled={busy === "pay"} onClick={() => void payCard(open.id, open.invoice_no)}><Icon name="cash" size={17} />{busy === "pay" ? "Opening…" : `Pay ${money(open.amount_cents)} by card`}</button>}
            <button className="btn" onClick={() => setEftFor(eftFor ? null : open.invoice_no)}>Pay by EFT</button>
            <Link className="btn ghost" to={`/billing/invoices/${open.id}`}>View invoice</Link>
          </div>
          {(eftFor || !pay.online) && (
            <div className="bl-eft">
              {pay.eft ? (<>
                <div><small>Bank</small><b>{pay.eft.bank ?? "–"}</b></div>
                <div><small>Account name</small><b>{pay.eft.account_name ?? pay.company}</b></div>
                <div><small>Account number</small><b className="mono">{pay.eft.account_no}</b></div>
                <div><small>Branch code</small><b className="mono">{pay.eft.branch_code ?? "–"}</b></div>
                <div><small>Reference</small><b className="mono">{open.invoice_no}</b></div>
                <p className="small muted">KingFisher confirms EFT payments by hand, usually within one working day. Your licence extends as soon as it's confirmed.</p>
              </>) : <p className="small"><b>Bank details are being finalised.</b> KingFisher will send them to you with this invoice ({open.invoice_no}). Nothing stops working in the meantime.</p>}
            </div>
          )}
        </section>
      )}

      {!l.managed && (
        <section className="card">
          <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
            <div><h3>{sub ? "Change plan" : "Choose your plan"}</h3><p className="muted small">Priced per shop. Your {l.shops_used} open shop{l.shops_used === 1 ? "" : "s"} are the minimum.</p></div>
            <label className="bl-shops">Shops
              <span><button className="btn small" onClick={() => setShops((s) => Math.max(l.shops_used, s - 1))} aria-label="Fewer shops">−</button><b className="mono">{shops}</b><button className="btn small" onClick={() => setShops((s) => Math.min(500, s + 1))} aria-label="More shops">+</button></span>
            </label>
          </div>
          <div className="bl-plans">
            {b.plans.map((p) => {
              const save = p.period === "yearly" && monthly ? monthly.price_cents * 12 - p.price_cents : 0;
              const isCurrent = sub?.plan_code === p.code && sub.shops === shops && sub.status !== "cancelled";
              return (
                <div key={p.code} className={`bl-plan ${isCurrent ? "on" : ""}`}>
                  {save > 0 && <span className="bl-save">Save {money(save)} per shop</span>}
                  <h4>{p.name}</h4>
                  <div className="bl-price">{money(p.price_cents)}<small> per shop / {p.period === "yearly" ? "year" : "month"}</small></div>
                  {p.description && <p className="muted small">{p.description}</p>}
                  <div className="bl-total">{shops} shop{shops === 1 ? "" : "s"}: <b>{money(p.price_cents * shops)}</b> / {p.period === "yearly" ? "year" : "month"}</div>
                  <button className={`btn ${isCurrent ? "" : "primary"} block`} disabled={isCurrent || !!busy} onClick={() => void choose(p)}>{isCurrent ? "Your plan" : busy === p.code ? "Saving…" : `Choose ${p.name.toLowerCase()}`}</button>
                </div>
              );
            })}
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>Choosing a plan makes an invoice. Paid up already? The new plan starts when your current period ends. If a payment fails you get {pay.grace_days} days to sort it out before CannaPOS pauses (view and export still work).</p>
        </section>
      )}
      {l.managed && l.package !== "lifetime" && <section className="card"><p className="muted">Your licence is managed by KingFisher directly. Contact them to change it.</p></section>}

      <section className="card table-wrap">
        <h3 style={{ marginBottom: 8 }}>Invoices</h3>
        {b.invoices.length === 0 ? <p className="muted small">No invoices yet.</p> : (
          <table>
            <thead><tr><th>Invoice</th><th>Period</th><th className="num">Amount</th><th>Status</th><th /></tr></thead>
            <tbody>{b.invoices.map((i) => (
              <tr key={i.id}><td className="mono inv-no">{i.invoice_no}</td><td className="small">{day(i.period_start)} – {day(i.period_end)}</td><td className="num">{money(i.amount_cents)}</td>
                <td><span className={`badge ${INV_LABEL[i.status][1]}`}>{INV_LABEL[i.status][0]}</span></td>
                <td style={{ textAlign: "right" }}><Link className="btn small" to={`/billing/invoices/${i.id}`}>View</Link></td></tr>
            ))}</tbody>
          </table>
        )}
      </section>
      {sub && sub.status !== "cancelled" && <p className="small"><button className="btn ghost small" onClick={() => void cancel()}>Cancel plan</button></p>}
    </>
  );
}

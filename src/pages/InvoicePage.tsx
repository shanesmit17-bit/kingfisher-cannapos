import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Icon from "../components/Icon";
import { useAuth } from "../lib/auth";
import { day, INV_LABEL, type Invoice } from "../lib/billing";
import { printDoc } from "../lib/print";
import { money } from "../lib/products";
import { supabase, friendlyError } from "../lib/supabase";

// A CannaPOS licence invoice from KingFisher (A4, printable). Seller details are placeholders until set in the Console.
export default function InvoicePage() {
  const { id } = useParams();
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [inv, setInv] = useState<Invoice | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!token || !id) return;
    void supabase.rpc("billing_invoice", { p_id: id }).then(({ data, error: err }) => (err ? setError(friendlyError(err)) : setInv(data as Invoice)));
  }, [token, id]);
  if (!inv) return error ? <div className="error">{error}</div> : <p className="muted">Loading invoice…</p>;
  const s = inv.seller;
  const vat = s.vat_number && inv.vat_cents > 0;
  const [label, cls] = INV_LABEL[inv.status];
  return (
    <>
      <div className="ph">
        <div><Link to={state.status === "ready" && state.staff.is_superuser && location.pathname.startsWith("/console") ? "/console/billing" : "/billing"} className="small muted back">← Billing</Link>
          <h1>{inv.invoice_no} <span className={`badge ${cls}`}>{label}</span></h1></div>
        <div className="ph-actions"><button className="btn" onClick={printDoc}><Icon name="receipt" size={17} />Print or save PDF</button></div>
      </div>
      <div id="print-po" className="stmt-sheet inv-sheet">
        <div className="pp-head">
          <img src="/brand/kingfisher-logo-on-light.webp" alt="KingFisher CannaPOS" />
          <div className="pp-title"><small>{vat ? "TAX INVOICE" : "INVOICE"}</small><b>{inv.invoice_no}</b><span>{day(inv.created_at)}</span></div>
        </div>
        <div className="pp-parties">
          <div><small>FROM</small><b>{s.name}</b>{s.reg && <span>Reg. {s.reg}</span>}{s.address && <span>{s.address}</span>}{s.email && <span>{s.email}</span>}{s.phone && <span>{s.phone}</span>}{vat && <span>VAT {s.vat_number}</span>}</div>
          <div><small>BILL TO</small><b>{inv.bill_to.business}</b><span>{inv.bill_to.email}</span><span>Licence #{inv.bill_to.licence_no}</span>{inv.bill_to.vat_number && <span>VAT {inv.bill_to.vat_number}</span>}</div>
          <div><small>PERIOD</small><b>{day(inv.period_start)}</b><span>to {day(inv.period_end)}</span><span className={`inv-stamp ${cls}`}>{inv.status === "paid" ? `Paid ${day(inv.paid_at)}` : label}</span></div>
        </div>
        <div className="st-scroll"><table>
          <thead><tr><th>Description</th><th className="r">Shops</th><th className="r">Price per shop</th><th className="r">Amount</th></tr></thead>
          <tbody>{inv.lines.map((l, i) => <tr key={i}><td>{l.description}</td><td className="r">{l.qty}</td><td className="r">{money(l.unit_cents)}</td><td className="r">{money(l.amount_cents)}</td></tr>)}</tbody>
          <tfoot>
            {vat && <tr className="inv-sub"><td colSpan={3} className="r">Includes VAT {s.vat_rate}%</td><td className="r">{money(inv.vat_cents)}</td></tr>}
            <tr><td colSpan={3} className="r">Total</td><td className="r">{money(inv.amount_cents)}</td></tr>
          </tfoot>
        </table></div>
        {inv.status !== "paid" && (
          <div className="pp-note">
            <b>How to pay:</b> card on the Billing screen in CannaPOS{s.bank.account_no ? <>, or EFT to <b>{s.bank.account_name ?? s.name}</b>, {s.bank.bank}, account {s.bank.account_no}{s.bank.branch_code ? `, branch ${s.bank.branch_code}` : ""}. Use <b>{inv.invoice_no}</b> as the reference.</> : <>. EFT details: <i>to be added</i>.</>}
          </div>
        )}
        {inv.status === "paid" && <p className="pp-note">Paid {day(inv.paid_at)} by {inv.paid_via === "card" ? "card" : "EFT"}{inv.payment_ref ? ` · ref ${inv.payment_ref}` : ""}. Thank you!</p>}
        {s.note && <p className="small">{s.note}</p>}
        <div className="pp-foot">{s.name} · CannaPOS by KingFisher Retail Solutions{!s.reg && " · company details to be added"}</div>
      </div>
    </>
  );
}

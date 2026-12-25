import { qtyCents } from "../../lib/checkout";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Icon from "../../components/Icon";
import MarketThread, { MarketSteps } from "../../components/MarketThread";
import { supabase, friendlyError } from "../../lib/supabase";
import { money } from "../../lib/products";
import { fmtQty, marketPhoto, MARKET_STATUS, stars, type MarketOrder } from "../../lib/market";
import { printDoc } from "../../lib/print";

export default function SupplierOrder() {
  const { id } = useParams();
  const [o, setO] = useState<MarketOrder | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [note, setNote] = useState("");
  const [waybill, setWaybill] = useState("");
  useEffect(() => {
    void supabase.rpc("supplier_order", { p_id: id }).then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setO(data as MarketOrder); });
  }, [id]);

  async function act(action: string, p: Record<string, string> = {}) {
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("supplier_order_action", { p_id: id, p_action: action, p });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setO(data as MarketOrder); setDeclining(false); setNote("");
  }

  if (!o) return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
  const [label, cls] = MARKET_STATUS[o.market_status];
  return (
    <>
      <div className="ph">
        <div><Link to="/supplier/orders" className="small muted back">← Orders</Link>
          <h1>{o.po_no} <span className={`badge ${cls}`}>{label}</span></h1>
          <p>{o.shop.name} · {o.shop.business}</p></div>
        <div className="ph-actions"><button className="btn" onClick={printDoc}><Icon name="receipt" size={17} />Print delivery note</button></div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <MarketSteps order={o} />

      {o.market_status === "placed" && (
        <section className="card mk-act">
          {!declining ? (<>
            <div><h3>New order: can you supply it?</h3><p className="muted small">Accepting takes these amounts off your listed stock.</p></div>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <button className="btn primary" disabled={busy} onClick={() => void act("accept")}><Icon name="verified" size={17} />Accept order</button>
              <button className="btn ghost danger-text" disabled={busy} onClick={() => setDeclining(true)}>Decline</button>
            </div>
          </>) : (
            <form className="mk-decline" onSubmit={(e) => { e.preventDefault(); void act("decline", { note }); }}>
              <label htmlFor="dn">Tell the shop why (they see this)</label>
              <input id="dn" className="input" autoFocus required maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Out of stock until next harvest" />
              <div className="row" style={{ gap: 8 }}><button className="btn danger solid" disabled={busy || !note.trim()}>Decline order</button><button type="button" className="btn ghost" onClick={() => setDeclining(false)}>Back</button></div>
            </form>
          )}
        </section>
      )}
      {o.market_status === "accepted" && (
        <section className="card mk-act">
          <div><h3>Ready to send?</h3><p className="muted small">Add a courier waybill so the shop can track it (optional).</p></div>
          <form className="row" style={{ gap: 8, flexWrap: "wrap" }} onSubmit={(e) => { e.preventDefault(); void act("dispatch", { waybill }); }}>
            <input className="input mono" style={{ maxWidth: 220 }} value={waybill} onChange={(e) => setWaybill(e.target.value)} placeholder="Waybill (optional)" aria-label="Waybill" />
            <button className="btn primary" disabled={busy}><Icon name="truck" size={17} />Mark as sent</button>
          </form>
        </section>
      )}

      <div className="grid two-col">
        <div id="print-po" className="stmt-sheet mk-note">
          <div className="pp-head">
            <img src="/brand/kingfisher-logo-on-light.webp" alt="KingFisher CannaPOS" />
            <div className="pp-title"><small>DELIVERY NOTE</small><b>{o.po_no}</b><span>{new Date(o.created_at).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })}</span></div>
          </div>
          <div className="pp-parties">
            <div><small>FROM</small><b>{o.supplier.trading_name}</b><span>{o.supplier.contact_name}</span>{o.supplier.phone && <span>{o.supplier.phone}</span>}</div>
            <div><small>DELIVER TO</small><b>{o.shop.name}</b><span>{o.shop.business}</span>{o.shop.address && <span>{o.shop.address}</span>}{o.shop.phone && <span>{o.shop.phone}</span>}</div>
            <div><small>ORDERED BY</small><b>{o.shop.ordered_by ?? "–"}</b>{o.waybill && <span>Waybill {o.waybill}</span>}</div>
          </div>
          <div className="st-scroll"><table>
            <thead><tr><th>Product</th><th className="r">Qty</th><th className="r">Price</th><th className="r">Amount</th></tr></thead>
            <tbody>{o.lines.map((l) => (
              <tr key={l.id}><td><span className="mk-line">{l.photo && <img src={marketPhoto(l.photo) ?? ""} alt="" />}<span>{l.name}{l.size_label && <small> · {l.size_label}</small>}</span></span></td>
                <td className="r">{fmtQty(l.qty, l.sell_by)}</td><td className="r">{money(l.cost_cents)}{l.sell_by === "gram" ? "/g" : ""}</td><td className="r">{money(qtyCents(l.qty, l.cost_cents))}</td></tr>
            ))}</tbody>
            <tfoot><tr><td colSpan={3} className="r"><b>Total</b></td><td className="r"><b>{money(o.total_cents)}</b></td></tr></tfoot>
          </table></div>
          {o.note && o.note !== "KingFisher Market order" && <p className="pp-note">Shop's note: {o.note}</p>}
        </div>
        <div className="grid">
          <MarketThread order={o} side="supplier" onChange={setO} />
          {o.rating && <section className="card"><h3>Shop's rating</h3><p className="mk-stars">{stars(o.rating.stars)}</p>{o.rating.comment && <p className="muted">“{o.rating.comment}”</p>}</section>}
        </div>
      </div>
    </>
  );
}

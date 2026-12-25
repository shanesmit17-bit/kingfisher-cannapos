import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { formatPhone } from "../lib/members";
import { money, qty, type SellBy, type Supplier } from "../lib/products";
import { PO_STATUS, fmtDay, waNumber, type PoStatus } from "../lib/orders";
import Icon from "../components/Icon";

// Phase E: one supplier. What you buy from them, what it cost, how fast they deliver.
interface Overview {
  supplier: Supplier;
  totals: { spent_cents: number; spent_90d_cents: number; deliveries: number; last_delivery: string | null; open_orders: number; lead_days: number | null };
  products: { id: string; name: string; sell_by: SellBy; deliveries: number; qty: number; spent_cents: number; last_cost_cents: number; last_at: string }[];
  deliveries: { id: string; received_at: string; batch_code: string; received_qty: number; cost_cents: number; value_cents: number; product_name: string; sell_by: SellBy; shop_name: string; po_no: string | null }[];
  orders: { id: string; po_no: string; status: PoStatus; created_at: string; sent_at: string | null; total_cents: number }[];
}

const go = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });

export default function SupplierPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [d, setD] = useState<Overview | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token || !id) return;
    void supabase.rpc("supplier_overview", { p_supplier_id: id }).then(({ data, error: err }) => {
      if (err) setError(friendlyError(err)); else setD(data as Overview);
    });
  }, [token, id]);

  const s = d?.supplier, t = d?.totals;
  const top = Math.max(1, ...(d?.products ?? []).map((p) => Number(p.spent_cents)));
  return (
    <>
      <div className="ph">
        <div>
          <Link to="/suppliers" className="po-back"><Icon name="chev" size={16} /> Suppliers</Link>
          <h1>{s?.name ?? "Supplier"} {s?.archived_at && <span className="pill grey" style={{ verticalAlign: "middle" }}>Archived</span>}</h1>
          <p>{[s?.contact_name, s?.phone ? formatPhone(s.phone) : null, s?.email].filter(Boolean).join(" · ") || "No contact details yet"}</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {s?.phone && <a className="btn" href={`https://wa.me/${waNumber(s.phone)}`} target="_blank" rel="noreferrer">WhatsApp</a>}
          {s?.email && <a className="btn" href={`mailto:${s.email}`}>Email</a>}
          {s && !s.archived_at && <button className="btn primary" onClick={() => nav(`/orders/new?supplier=${s.id}`)}><Icon name="plus" size={18} /> New order</button>}
        </div>
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      <div className="fstats">
        <button type="button" className="fstat" onClick={() => go("sup-buy")}><div className="k"><span><Icon name="cash" size={16} /></span>Spent · 90 days</div><div className="v">{t ? money(t.spent_90d_cents) : "–"}</div><div className="u">{t ? `${money(t.spent_cents)} all time` : ""}</div></button>
        <button type="button" className="fstat sold" onClick={() => go("sup-deliveries")}><div className="k"><span><Icon name="truck" size={16} /></span>Deliveries</div><div className="v">{t?.deliveries ?? "–"}</div><div className="u">{t?.last_delivery ? `Last on ${fmtDay(t.last_delivery)}` : "None yet"}</div></button>
        <button type="button" className="fstat adj" onClick={() => go("sup-deliveries")}><div className="k"><span><Icon name="clock" size={16} /></span>Delivery time</div><div className="v">{t?.lead_days != null ? `${Number(t.lead_days).toLocaleString("en-ZA")} days` : "–"}</div><div className="u">Order sent to fully received</div></button>
        <button type="button" className="fstat net" onClick={() => go("sup-orders")}><div className="k"><span><Icon name="invoice" size={16} /></span>Open orders</div><div className="v">{t?.open_orders ?? "–"}</div><div className="u">Waiting for delivery</div></button>
      </div>

      <div className="inv-wrap moves">
        <div className="grid" style={{ gap: 18 }}>
          <div className="inv-card" id="sup-buy">
            <div className="inv-top"><h3 style={{ margin: 0, fontSize: 17 }}>What you buy here</h3></div>
            <div className="inv-head sp-grid" aria-hidden><span>Product</span><span>Share of spend</span><span className="r">Last cost</span><span className="r">Spent</span></div>
            {d && d.products.length === 0 && <div className="inv-foot">Nothing received from {s?.name} yet.</div>}
            {d?.products.map((p) => (
              <div key={p.id} className="inv-row sp-grid po-edit" style={{ cursor: "default" }}>
                <span className="nm"><b>{p.name}</b><small>{p.deliveries} deliver{p.deliveries === 1 ? "y" : "ies"} · {qty(Number(p.qty), p.sell_by)}{p.sell_by === "unit" ? " units" : ""}</small></span>
                <span className="sp-bar"><i style={{ width: `${Math.max(4, (Number(p.spent_cents) / top) * 100)}%` }} /></span>
                <span className="r cv">{money(p.last_cost_cents)}{p.sell_by === "gram" ? "/g" : ""}</span>
                <span className="r oh">{money(p.spent_cents)}</span>
              </div>
            ))}
          </div>
          <div className="inv-card" id="sup-deliveries">
            <div className="inv-top"><h3 style={{ margin: 0, fontSize: 17 }}>Recent deliveries</h3></div>
            <div className="inv-head sd-grid" aria-hidden><span>Date</span><span>Product</span><span>Batch</span><span className="r">Qty</span><span className="r">Value</span></div>
            {d && d.deliveries.length === 0 && <div className="inv-foot">No deliveries yet.</div>}
            {d?.deliveries.map((x) => (
              <div key={x.id} className="inv-row sd-grid po-edit" style={{ cursor: "default" }}>
                <span className="dt">{fmtDay(x.received_at)}</span>
                <span className="nm"><b>{x.product_name}</b><small>{x.shop_name}{x.po_no ? ` · ${x.po_no}` : " · walk-in delivery"}</small></span>
                <span className="cv mono-ish">{x.batch_code}</span>
                <span className="r">{qty(Number(x.received_qty), x.sell_by)}{x.sell_by === "unit" ? " units" : ""}</span>
                <span className="r oh">{money(x.value_cents)}</span>
              </div>
            ))}
          </div>
        </div>
        <aside className="look" id="sup-orders">
          <h3>Orders</h3>
          {d && d.orders.length === 0 && <p className="muted small">No purchase orders yet.</p>}
          <ul>
            {d?.orders.map((o) => {
              const [label, tone] = PO_STATUS[o.status];
              return (
                <li key={o.id} className="po-li"><span><Icon name="invoice" size={16} /></span>
                  <div style={{ flex: 1 }}><Link to={`/orders/${o.id}`}><b>{o.po_no}</b></Link><span className={`pill ${tone}`}>{label}</span><small>{fmtDay(o.sent_at ?? o.created_at)} · {money(o.total_cents)}</small></div></li>
              );
            })}
          </ul>
          {s?.notes && <><h4 style={{ marginTop: 10 }}>Notes</h4><p className="small muted" style={{ margin: 0 }}>{s.notes}</p></>}
        </aside>
      </div>
    </>
  );
}

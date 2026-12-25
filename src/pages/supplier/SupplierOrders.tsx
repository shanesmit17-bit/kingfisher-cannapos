import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase, friendlyError } from "../../lib/supabase";
import { money } from "../../lib/products";
import { fmtDay } from "../../lib/orders";
import { MARKET_STATUS, type MarketStatus } from "../../lib/market";

interface Row { id: string; po_no: string; market_status: MarketStatus; created_at: string; shop: string; business: string; lines: number; total_cents: number }
const TABS: [string, string][] = [["open", "To handle"], ["done", "Finished"], ["all", "All"]];

export default function SupplierOrders() {
  const [tab, setTab] = useState("open");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    setRows(null);
    void supabase.rpc("supplier_orders", { p_filter: tab }).then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setRows(data as Row[]); });
  }, [tab]);
  return (
    <>
      <div className="ph"><div><h1>Orders</h1><p>Orders from CannaPOS shops. Accept, send, done: the shop receives it straight into their stock.</p></div></div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="seg-tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? "on" : ""} onClick={() => setTab(k)}>{l}</button>)}</div>
      <section className="card table-wrap">
        {!rows ? <p className="muted">Loading…</p> : rows.length === 0 ? <div className="empty">{tab === "open" ? "Nothing to handle right now." : "No orders here yet."}</div> : (
          <table>
            <thead><tr><th>Order</th><th>Shop</th><th className="num">Items</th><th className="num">Total</th><th>Status</th><th>Placed</th></tr></thead>
            <tbody>{rows.map((o) => (
              <tr key={o.id} className="click" onClick={() => { location.assign(`/supplier/orders/${o.id}`); }}>
                <td className="mono inv-no"><Link to={`/supplier/orders/${o.id}`} onClick={(e) => e.stopPropagation()}>{o.po_no}</Link></td>
                <td><b>{o.shop}</b><div className="small muted">{o.business}</div></td>
                <td className="num">{o.lines}</td><td className="num">{money(o.total_cents)}</td>
                <td><span className={`badge ${MARKET_STATUS[o.market_status][1]}`}>{MARKET_STATUS[o.market_status][0]}</span></td>
                <td className="small muted">{fmtDay(o.created_at)}</td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </section>
    </>
  );
}

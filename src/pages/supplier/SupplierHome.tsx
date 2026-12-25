import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Stat from "../../components/Stat";
import Icon from "../../components/Icon";
import { supabase, friendlyError } from "../../lib/supabase";
import { money } from "../../lib/products";
import { MARKET_STATUS, stars, type MarketStatus } from "../../lib/market";
import { fmtDay } from "../../lib/orders";

interface Home {
  supplier: { trading_name: string; status: string; verified: boolean; rating: { avg: number | null; count: number }; about: string | null; logo_path: string | null; province: string | null; review_note: string | null };
  listings: { live: number; sold_out: number; paused: number };
  orders: { new: number; to_send: number; sales_30d_cents: number; shops: number };
  recent: { id: string; po_no: string; market_status: MarketStatus; created_at: string; shop: string; business: string; total_cents: number }[];
  documents: { id: string; status: string }[];
}

export default function SupplierHome() {
  const [d, setD] = useState<Home | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void supabase.rpc("supplier_home").then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setD(data as Home); });
  }, []);
  if (!d) return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
  const s = d.supplier;
  const steps = [
    { done: Boolean(s.about && s.province), label: "Complete your business profile", to: "/supplier/profile" },
    { done: d.listings.live + d.listings.sold_out + d.listings.paused > 0, label: "Add your first listing with photos", to: "/supplier/listings/new" },
    { done: d.documents.length > 0, label: "Upload documents for the Verified badge (optional)", to: "/supplier/profile#documents" },
  ];
  const todo = steps.filter((x) => !x.done);

  return (
    <>
      <section className="mk-hero sup">
        <div>
          <div className="eyebrow">KingFisher Market · supplier portal</div>
          <h1>{s.trading_name}{s.verified && <span className="mk-verified"><Icon name="verified" size={18} />KingFisher Verified</span>}</h1>
          <p>{d.orders.new > 0 ? `${d.orders.new} new ${d.orders.new === 1 ? "order is" : "orders are"} waiting for you.` : s.status === "approved" ? "Shops can see your listings and order any time." : "Get your listings ready while KingFisher reviews your application."}</p>
        </div>
        <div className="ph-actions">
          {d.orders.new > 0 && <Link className="btn ember" to="/supplier/orders"><Icon name="truck" size={17} />See new orders</Link>}
          <Link className="btn primary" to="/supplier/listings/new"><Icon name="plus" size={17} />Add a listing</Link>
        </div>
      </section>
      {s.review_note && s.status !== "approved" && <div className="notice">Note from KingFisher: {s.review_note}</div>}

      <div className="stats">
        <Stat tone="" icon="analytics" label="Sales, last 30 days" to="/supplier/orders" value={money(d.orders.sales_30d_cents)} note={<><b>{d.orders.shops}</b>{d.orders.shops === 1 ? "shop buys" : "shops buy"} from you</>} />
        <Stat tone="ember" icon="truck" label="Orders to handle" to="/supplier/orders" value={d.orders.new + d.orders.to_send} note={<><b>{d.orders.new}</b>new · {d.orders.to_send} to send</>} />
        <Stat tone="dark" icon="products" label="Live listings" to="/supplier/listings" value={d.listings.live} note={<><b>{d.listings.sold_out}</b>sold out · {d.listings.paused} paused</>} />
        <Stat tone="green" icon="star" label="Shop rating" to="/supplier/profile" value={s.rating.avg ? `${s.rating.avg} ★` : "–"} note={<>{s.rating.count} {s.rating.count === 1 ? "review" : "reviews"}</>} />
      </div>

      <div className="grid two-col" style={{ marginTop: 18 }}>
        <section className="card">
          <div className="row-between"><h3>Latest orders</h3><Link className="small" to="/supplier/orders">All orders →</Link></div>
          {d.recent.length === 0 ? <div className="empty">No orders yet. They appear here the moment a shop orders.</div> : (
            <ul className="mk-list">
              {d.recent.map((o) => (
                <li key={o.id}><Link to={`/supplier/orders/${o.id}`}>
                  <span><b>{o.shop}</b><small>{o.business} · {o.po_no} · {fmtDay(o.created_at)}</small></span>
                  <span className="mk-right"><b className="num">{money(o.total_cents)}</b><span className={`badge ${MARKET_STATUS[o.market_status][1]}`}>{MARKET_STATUS[o.market_status][0]}</span></span>
                </Link></li>
              ))}
            </ul>
          )}
        </section>
        <section className="card">
          <h3>{todo.length ? "Get ready to sell" : "You're all set"}</h3>
          <ul className="mk-steps">
            {steps.map((x) => (
              <li key={x.label} className={x.done ? "done" : ""}><span className="mk-tick">{x.done ? "✓" : ""}</span>
                {x.done ? <span>{x.label}</span> : <Link to={x.to}>{x.label}</Link>}</li>
            ))}
          </ul>
          {s.rating.count > 0 && <p className="small muted" style={{ marginTop: 12 }}>Shops rate you {stars(s.rating.avg)} on average.</p>}
        </section>
      </div>
    </>
  );
}

import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Icon from "../../components/Icon";
import { supabase, friendlyError } from "../../lib/supabase";
import { money } from "../../lib/products";
import { marketPhoto, stars, type Listing, type SupplierCard } from "../../lib/market";
import { waNumber } from "../../lib/orders";
import { ListingCard } from "./MarketPage";

interface Detail { supplier: SupplierCard; listings: Listing[]; reviews: { stars: number; comment: string; at: string }[]; my_orders: number }

// A supplier's shop window on the market: who they are, how they deliver, everything they list, and reviews.
export default function MarketSupplierPage() {
  const { id } = useParams();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [cat, setCat] = useState("");
  useEffect(() => {
    void supabase.rpc("market_supplier", { p_id: id }).then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setD(data as Detail); });
  }, [id]);
  const cats = useMemo(() => [...new Set((d?.listings ?? []).map((l) => l.category))], [d]);
  if (!d) return error ? <div className="error" role="alert">{error}</div> : <p className="muted">Loading…</p>;
  const s = d.supplier;
  const list = d.listings.filter((l) => !cat || l.category === cat).map((l) => ({ ...l, supplier: s.trading_name, verified: s.verified }));
  const wa = s.whatsapp ? waNumber(s.whatsapp) : null;

  return (
    <>
      <div className="ph"><div><Link to="/market" className="small muted back">← KingFisher Market</Link></div></div>
      {error && <div className="error" role="alert">{error}</div>}
      <section className="mk-sup-hero">
        <div className="mk-sup-logo">{s.logo_path ? <img src={marketPhoto(s.logo_path)!} alt="" /> : <span>{s.trading_name.slice(0, 1)}</span>}</div>
        <div className="mk-sup-main">
          <h1>{s.trading_name}{s.verified && <span className="mk-verified"><Icon name="verified" size={16} />KingFisher Verified</span>}</h1>
          <p className="muted">{[s.city, s.province].filter(Boolean).join(", ") || "South Africa"}{s.since ? ` · on the market since ${new Date(s.since).toLocaleDateString("en-ZA", { month: "long", year: "numeric" })}` : ""}</p>
          {s.about && <p className="mk-sup-about">{s.about}</p>}
          <div className="mk-chips">{s.supply_types.map((t) => <span key={t} className="chip">{t}</span>)}</div>
        </div>
        <div className="mk-sup-side">
          <div className="mk-rating"><b>{s.rating.avg ?? "New"}</b><span>{s.rating.count ? `${stars(s.rating.avg)} · ${s.rating.count} rating${s.rating.count === 1 ? "" : "s"}` : "No ratings yet"}</span></div>
          <ul className="mk-terms small">
            <li><Icon name="truck" size={15} />{s.delivers_to.length ? `Delivers to ${s.delivers_to.length === 9 ? "all provinces" : s.delivers_to.join(", ")}` : "Collection only"}{s.collection && s.delivers_to.length ? " · or collect" : ""}</li>
            <li><Icon name="clock" size={15} />Ready in about {s.lead_days} day{s.lead_days === 1 ? "" : "s"}</li>
            {s.min_order_cents > 0 && <li><Icon name="cart" size={15} />Minimum order {money(s.min_order_cents)}</li>}
            {s.payment_terms && <li><Icon name="cash" size={15} />{s.payment_terms}</li>}
            {d.my_orders > 0 && <li><Icon name="receipt" size={15} />You've ordered {d.my_orders} time{d.my_orders === 1 ? "" : "s"}</li>}
          </ul>
          <div className="mk-contact">
            {wa && <a className="btn" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer"><Icon name="chat" size={16} />WhatsApp</a>}
            {s.phone && <a className="btn" href={`tel:${s.phone}`}>Call</a>}
            <a className="btn" href={`mailto:${s.email}`}>Email</a>
          </div>
        </div>
      </section>
      {s.delivery_note && <p className="small muted mk-delnote"><Icon name="truck" size={14} />{s.delivery_note}</p>}

      <div className="sec-head"><h2>Products <span className="muted">({d.listings.length})</span></h2></div>
      {cats.length > 1 && (
        <div className="mk-cats" role="tablist" aria-label="Categories">
          <button role="tab" aria-selected={!cat} className={!cat ? "on" : ""} onClick={() => setCat("")}>All</button>
          {cats.map((c) => <button key={c} role="tab" aria-selected={cat === c} className={cat === c ? "on" : ""} onClick={() => setCat(c)}>{c}</button>)}
        </div>
      )}
      {list.length === 0 ? <div className="card empty-hero"><h3>No products listed right now</h3><p className="muted">Message the supplier or check back soon.</p></div>
        : <div className="mk-grid">{list.map((l) => <ListingCard key={l.id} l={l} hideSupplier />)}</div>}

      {d.reviews.length > 0 && (<>
        <div className="sec-head"><h2>What shops say</h2></div>
        <div className="mk-reviews">{d.reviews.map((r, i) => (
          <figure key={i} className="card"><b className="mk-stars">{stars(r.stars)}</b><blockquote>{r.comment}</blockquote>
            <figcaption className="small muted">A CannaPOS shop · {new Date(r.at).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })}</figcaption></figure>
        ))}</div>
      </>)}
    </>
  );
}

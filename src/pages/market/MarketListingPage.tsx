import { qtyCents } from "../../lib/checkout";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import Icon from "../../components/Icon";
import { supabase, friendlyError } from "../../lib/supabase";
import { money } from "../../lib/products";
import { addToCart, fmtQty, getCart, GROW, marketPhoto, priceLabel, snapQty, STRAIN, unitLabel, type Listing, type SupplierCard } from "../../lib/market";
import { ListingCard } from "./MarketPage";

interface Detail { listing: Listing; supplier: SupplierCard; more: Listing[]; my_product: { id: string; name: string } | null; last_ordered: string | null }

// One market product: photos, everything the supplier wrote about it, and add to cart.
export default function MarketListingPage() {
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(0);
  const [qty, setQty] = useState("");
  const [added, setAdded] = useState(false);

  useEffect(() => {
    setD(null); setShown(0); setAdded(false);
    void supabase.rpc("market_listing", { p_id: id }).then(({ data, error: err }) => {
      if (err) return setError(friendlyError(err));
      const x = data as Detail;
      setD(x);
      const inCart = getCart().find((i) => i.listing_id === x.listing.id);
      setQty(String(inCart ? inCart.qty : Number(x.listing.min_qty)));
    });
  }, [id]);

  if (!d) return error ? <div className="error" role="alert">{error}</div> : <div className="mk-detail skel-page" aria-busy="true" />;
  const l = d.listing;
  const s = d.supplier;
  const photos = l.photos.map((p) => marketPhoto(p)!).filter(Boolean);
  const min = Number(l.min_qty), step = Number(l.step_qty), avail = Number(l.qty_available);
  const n = Number(qty);
  const valid = n >= min && n <= avail && Math.abs(snapQty(n, min, step) - n) < 0.0005;
  const bump = (dir: 1 | -1) => setQty(String(Math.min(avail, Math.max(min, snapQty((Number(qty) || min) + dir * step, min, step)))));
  const facts: [string, string][] = [
    ["Category", l.category],
    ...(l.strain ? [["Strain", l.strain] as [string, string]] : []),
    ...(l.strain_type ? [["Type", STRAIN[l.strain_type]] as [string, string]] : []),
    ...(l.thc_pct != null ? [["THC", `${Number(l.thc_pct)}%`] as [string, string]] : []),
    ...(l.cbd_pct != null ? [["CBD", `${Number(l.cbd_pct)}%`] as [string, string]] : []),
    ...(l.size_label ? [["Pack size", l.size_label] as [string, string]] : []),
    ...(l.grams_per_unit ? [["Weight per unit", `${Number(l.grams_per_unit)} g`] as [string, string]] : []),
    ...(l.grow_method ? [["Grown", GROW[l.grow_method]] as [string, string]] : []),
    ...(l.harvest_date ? [["Harvested", new Date(l.harvest_date).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })] as [string, string]] : []),
    ...(l.batch_no ? [["Batch", l.batch_no] as [string, string]] : []),
    ...(l.brand ? [["Brand", l.brand] as [string, string]] : []),
  ];

  return (
    <>
      <div className="ph">
        <div><Link to="/market" className="small muted back">← KingFisher Market</Link></div>
        <div className="ph-actions"><Link className="btn" to="/market/cart"><Icon name="cart" size={17} />Cart</Link></div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <div className="mk-detail">
        <div className="mk-gallery">
          <div className="mk-main-photo">
            {photos[shown] ? <img src={photos[shown]} alt={l.name} /> : <span><Icon name="image" size={48} /><small>No photo yet</small></span>}
            {l.sold_out && <span className="mk-flag">Sold out</span>}
            {l.strain_type && <span className={`mk-strain ${l.strain_type}`}>{STRAIN[l.strain_type]}</span>}
          </div>
          {photos.length > 1 && (
            <div className="mk-thumbs">{photos.map((p, i) => <button key={p} className={i === shown ? "on" : ""} onClick={() => setShown(i)} aria-label={`Photo ${i + 1}`}><img src={p} alt="" /></button>)}</div>
          )}
        </div>

        <div className="mk-info">
          <small className="eyebrow">{l.category}{l.brand ? ` · ${l.brand}` : ""}</small>
          <h1>{l.name}</h1>
          <Link to={`/market/s/${s.id}`} className="mk-by">
            {s.logo_path ? <img src={marketPhoto(s.logo_path)!} alt="" /> : <i>{s.trading_name.slice(0, 1)}</i>}
            <span><b>{s.trading_name}{s.verified && <Icon name="verified" size={15} />}</b><small>{[s.city, s.province].filter(Boolean).join(", ") || "South Africa"}{s.rating.count ? ` · ★ ${s.rating.avg} (${s.rating.count})` : ""}</small></span>
          </Link>
          <div className="mk-bigprice"><b>{money(l.price_cents)}</b><span>{priceLabel(l)}</span></div>
          <div className="mk-chips">
            {l.lab_tested && <span className="chip ok"><Icon name="verified" size={14} />Lab tested</span>}
            {l.thc_pct != null && <span className="chip">THC {Number(l.thc_pct)}%</span>}
            {l.cbd_pct != null && <span className="chip">CBD {Number(l.cbd_pct)}%</span>}
            {l.size_label && <span className="chip">{l.size_label}</span>}
            <span className="chip">{l.sold_out ? "Sold out" : `${fmtQty(avail, l.sell_by)} available`}</span>
          </div>

          <div className="mk-buy card">
            {l.sold_out ? (
              <p className="muted">Sold out for now. Message {s.trading_name} or check back soon.</p>
            ) : (<>
              <label htmlFor="mq">How much? <small className="muted">Minimum {fmtQty(min, l.sell_by)}{step !== min || step !== 1 ? `, then steps of ${fmtQty(step, l.sell_by)}` : ""}</small></label>
              <div className="mk-qty">
                <button onClick={() => bump(-1)} aria-label="Less" disabled={n <= min}>−</button>
                <input id="mq" className="input" inputMode="decimal" value={qty} onChange={(e) => { setQty(e.target.value); setAdded(false); }} onBlur={() => setQty(String(Math.min(avail, snapQty(Number(qty), min, step))))} />
                <span>{unitLabel(l)}</span>
                <button onClick={() => bump(1)} aria-label="More" disabled={n + step > avail}>+</button>
              </div>
              <div className="mk-line-total"><span>Line total</span><b>{valid ? money(qtyCents(n, l.price_cents)) : "–"}</b></div>
              {!valid && n > avail && <p className="small danger-text">Only {fmtQty(avail, l.sell_by)} left.</p>}
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className="btn primary big" disabled={!valid} onClick={() => { addToCart({ ...l, supplier: s.trading_name }, n); setAdded(true); }}>
                  <Icon name="cart" size={18} />{added ? "Updated in cart" : "Add to cart"}
                </button>
                {added && <button className="btn" onClick={() => nav("/market/cart")}>Go to cart →</button>}
              </div>
            </>)}
            <ul className="mk-terms small">
              <li><Icon name="truck" size={15} />{s.lead_days ? `Usually ready in ${l.lead_days ?? s.lead_days} day${(l.lead_days ?? s.lead_days) === 1 ? "" : "s"}` : "Ready quickly"}{s.collection ? " · collection possible" : ""}</li>
              {s.min_order_cents > 0 && <li><Icon name="cart" size={15} />Minimum order from {s.trading_name}: {money(s.min_order_cents)}</li>}
              {s.payment_terms && <li><Icon name="cash" size={15} />{s.payment_terms}</li>}
            </ul>
          </div>
          {(d.my_product || d.last_ordered) && (
            <p className="small muted mk-mine">
              {d.last_ordered && <>You last ordered this on {new Date(d.last_ordered).toLocaleDateString("en-ZA", { day: "numeric", month: "short" })}. </>}
              {d.my_product && <>It's in your stock as <Link to={`/products/${d.my_product.id}`}>{d.my_product.name}</Link>.</>}
            </p>
          )}
        </div>
      </div>

      <div className="grid two-col mk-about">
        <section className="card">
          <h3>About this product</h3>
          {l.description ? <p className="mk-desc">{l.description}</p> : <p className="muted">The supplier hasn't added a description.</p>}
          {l.details.length > 0 && <dl className="mk-dl">{l.details.map((x, i) => <div key={i}><dt>{x.label}</dt><dd>{x.value}</dd></div>)}</dl>}
        </section>
        <section className="card">
          <h3>Product facts</h3>
          <dl className="mk-dl">{facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        </section>
      </div>

      {d.more.length > 0 && (<>
        <div className="sec-head"><h2>More from {s.trading_name}</h2><Link to={`/market/s/${s.id}`} className="small">See all →</Link></div>
        <div className="mk-grid">{d.more.map((m) => <ListingCard key={m.id} l={m} hideSupplier />)}</div>
      </>)}
    </>
  );
}

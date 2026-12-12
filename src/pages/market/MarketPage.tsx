import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import Icon from "../../components/Icon";
import { supabase, friendlyError } from "../../lib/supabase";
import { money } from "../../lib/products";
import { CART_EVENT, getCart, marketPhoto, PROVINCES, STRAIN, type Listing } from "../../lib/market";

interface Browse { listings: Listing[]; categories: { name: string; count: number }[]; suppliers: number }

// KingFisher Market for shops: search, filter, open a product, add to one cart (split per supplier at checkout).
export default function MarketPage() {
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [d, setD] = useState<Browse | null>(null);
  const [error, setError] = useState("");
  const [cartCount, setCartCount] = useState(getCart().length);
  const cat = params.get("category") ?? "";
  const province = params.get("province") ?? "";
  const verified = params.get("verified") === "1";
  const inStock = params.get("stock") !== "0";
  const sort = params.get("sort") ?? "new";
  const filter = useMemo(() => ({ q: params.get("q") ?? "", category: cat, province, verified, in_stock: inStock, sort }), [params, cat, province, verified, inStock, sort]);

  useEffect(() => {
    let live = true;
    void supabase.rpc("market_browse", { p: filter }).then(({ data, error: err }) => { if (!live) return; if (err) setError(friendlyError(err)); else setD(data as Browse); });
    return () => { live = false; };
  }, [filter]);
  useEffect(() => {
    const on = () => setCartCount(getCart().length);
    window.addEventListener(CART_EVENT, on);
    return () => window.removeEventListener(CART_EVENT, on);
  }, []);
  // Search as you type, after a short pause.
  useEffect(() => {
    const t = window.setTimeout(() => { if (q !== (params.get("q") ?? "")) setParam("q", q); }, 350);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  function setParam(k: string, v: string) {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v); else n.delete(k);
    setParams(n, { replace: true });
  }

  return (
    <>
      <section className="mk-hero">
        <div>
          <div className="eyebrow">KingFisher Market</div>
          <h1>Restock from trusted suppliers</h1>
          <p>{d ? `${d.suppliers} ${d.suppliers === 1 ? "supplier" : "suppliers"} · ${d.categories.reduce((s, c) => s + c.count, 0)} products` : "Loading the market…"}. Orders land in your purchase orders and straight into stock when they arrive.</p>
          <div className="mk-search">
            <Icon name="search" size={19} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search strains, products or suppliers" aria-label="Search the market" />
            {q && <button onClick={() => { setQ(""); setParam("q", ""); }} aria-label="Clear search">✕</button>}
          </div>
        </div>
        <img className="mk-bird" src="/brand/kingfisher-mark-hd.webp" alt="" width={220} />
        <Link to="/market/cart" className="mk-cart-btn"><Icon name="cart" size={20} /><span>Cart</span>{cartCount > 0 && <b>{cartCount}</b>}</Link>
      </section>

      {error && <div className="error" role="alert">{error}</div>}
      <div className="mk-cats" role="tablist" aria-label="Categories">
        <button role="tab" aria-selected={!cat} className={!cat ? "on" : ""} onClick={() => setParam("category", "")}>All</button>
        {d?.categories.map((c) => <button key={c.name} role="tab" aria-selected={cat === c.name} className={cat === c.name ? "on" : ""} onClick={() => setParam("category", c.name)}>{c.name}<span>{c.count}</span></button>)}
      </div>
      <div className="mk-filters">
        <select className="input" value={province} onChange={(e) => setParam("province", e.target.value)} aria-label="Delivers to"><option value="">Delivers anywhere</option>{PROVINCES.map((p) => <option key={p} value={p}>Delivers to {p}</option>)}</select>
        <button className={`mk-fchip${verified ? " on" : ""}`} aria-pressed={verified} onClick={() => setParam("verified", verified ? "" : "1")}><Icon name="verified" size={16} />Verified only</button>
        <button className={`mk-fchip${inStock ? " on" : ""}`} aria-pressed={inStock} onClick={() => setParam("stock", inStock ? "0" : "")}>In stock</button>
        <span className="mk-gap" />
        <select className="input" value={sort} onChange={(e) => setParam("sort", e.target.value === "new" ? "" : e.target.value)} aria-label="Sort"><option value="new">Newest first</option><option value="price">Lowest price</option><option value="rating">Best rated</option></select>
      </div>

      {!d ? <div className="mk-grid">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="mk-card skel" />)}</div>
        : d.listings.length === 0 ? (
          <div className="card empty-hero">
            <img src="/brand/kingfisher-mark-hd.webp" alt="" width={84} />
            <h3>{d.suppliers === 0 ? "The market is opening soon" : "Nothing matches"}</h3>
            <p className="muted">{d.suppliers === 0 ? "Suppliers are signing up now. Know a good grower? Send them to the KingFisher Market sign-up." : "Try another category or clear the filters."}</p>
          </div>
        ) : (
          <div className="mk-grid">{d.listings.map((l) => <ListingCard key={l.id} l={l} />)}</div>
        )}
    </>
  );
}

export function ListingCard({ l, hideSupplier }: { l: Listing; hideSupplier?: boolean }) {
  const photo = marketPhoto(l.photos[0]);
  return (
    <Link to={`/market/l/${l.id}`} className={`mk-card${l.sold_out ? " out" : ""}`}>
      <div className="mk-photo">
        {photo ? <img src={photo} alt="" loading="lazy" /> : <span><Icon name="image" size={30} /></span>}
        {l.sold_out && <span className="mk-flag">Sold out</span>}
        {l.strain_type && <span className={`mk-strain ${l.strain_type}`}>{STRAIN[l.strain_type]}</span>}
      </div>
      <div className="mk-body">
        <small>{l.category}{l.thc_pct ? ` · THC ${Number(l.thc_pct)}%` : ""}{l.size_label ? ` · ${l.size_label}` : ""}</small>
        <b className="mk-name">{l.name}</b>
        <div className="mk-price"><b>{money(l.price_cents)}</b><span>{l.sell_by === "gram" ? "/g" : "each"}</span></div>
        {!hideSupplier && <span className="mk-sup">{l.verified && <Icon name="verified" size={14} />}{l.supplier}{l.rating?.avg ? <em>★ {l.rating.avg}</em> : null}</span>}
      </div>
    </Link>
  );
}

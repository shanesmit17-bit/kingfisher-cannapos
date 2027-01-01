import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Icon from "../../components/Icon";
import { supabase, friendlyError } from "../../lib/supabase";
import { money } from "../../lib/products";
import { fmtQty, marketPhoto, priceLabel, type Listing } from "../../lib/market";

type Tab = "all" | "live" | "sold_out" | "paused" | "archived";
const state = (l: Listing): Tab => (l.status === "archived" ? "archived" : l.status === "paused" ? "paused" : l.sold_out ? "sold_out" : "live");
const LABEL: Record<Tab, [string, string]> = { all: ["All", ""], live: ["Live", "ok"], sold_out: ["Sold out", "warn"], paused: ["Paused", "off"], archived: ["Removed", "off"] };

export default function SupplierListings() {
  const [rows, setRows] = useState<Listing[] | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [error, setError] = useState("");
  const [qtyFor, setQtyFor] = useState<string | null>(null);
  const [qty, setQty] = useState("");
  const load = useCallback(() => supabase.rpc("supplier_listings").then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setRows(data as Listing[]); }), []);
  useEffect(() => { void load(); }, [load]);

  async function act(l: Listing, action: string, q?: number) {
    setError("");
    if (action === "archive" && !confirm(`Remove ${l.name} from the market? Past orders keep it. You can add it back from the Removed tab.`)) return;
    const { error: err } = await supabase.rpc("listing_action", { p_id: l.id, p_action: action, p_qty: q ?? null });
    if (err) return setError(friendlyError(err));
    setQtyFor(null);
    await load();
  }

  if (!rows) return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
  const counts = { all: rows.filter((r) => r.status !== "archived").length, live: 0, sold_out: 0, paused: 0, archived: 0 } as Record<Tab, number>;
  rows.forEach((r) => { counts[state(r)]++; });
  const shown = rows.filter((r) => (tab === "all" ? r.status !== "archived" : state(r) === tab));

  return (
    <>
      <div className="ph">
        <div><h1>My listings</h1><p>What shops can order from you. Update stock as it changes: at 0 a listing shows sold out by itself.</p></div>
        <div className="ph-actions"><Link className="btn primary" to="/supplier/listings/new"><Icon name="plus" size={17} />Add a listing</Link></div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="seg-tabs" role="tablist">
        {(Object.keys(LABEL) as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{LABEL[t][0]} <span className="n">{counts[t]}</span></button>
        ))}
      </div>
      {shown.length === 0 ? (
        <div className="card empty-hero">
          <img src="/brand/kingfisher-mark-hd.webp" alt="" width={84} />
          <h3>{rows.length === 0 ? "Add your first listing" : "Nothing here"}</h3>
          <p className="muted">{rows.length === 0 ? "Photos, price per gram or per unit, and how much you have. Shops see it once KingFisher approves you." : "Try another tab."}</p>
          {rows.length === 0 && <Link className="btn primary" to="/supplier/listings/new"><Icon name="plus" size={17} />Add a listing</Link>}
        </div>
      ) : (
        <div className="sl-grid">
          {shown.map((l) => {
            const st = state(l);
            const photo = marketPhoto(l.photos[0]);
            return (
              <article key={l.id} className={`sl-card ${st}`}>
                <Link to={`/supplier/listings/${l.id}`} className="sl-photo">
                  {photo ? <img src={photo} alt="" loading="lazy" /> : <span><Icon name="image" size={30} /></span>}
                  <span className={`badge ${LABEL[st][1]}`}>{LABEL[st][0]}</span>
                  {l.photos.length > 1 && <span className="sl-count"><Icon name="image" size={13} />{l.photos.length}</span>}
                </Link>
                <div className="sl-body">
                  <small>{l.category}{l.size_label ? ` · ${l.size_label}` : ""}</small>
                  <Link to={`/supplier/listings/${l.id}`} className="sl-name">{l.name}</Link>
                  <div className="sl-price"><b>{money(l.price_cents)}</b> {priceLabel(l)}</div>
                  {qtyFor === l.id ? (
                    <form className="sl-qty" onSubmit={(e) => { e.preventDefault(); void act(l, "set_qty", Number(qty.replace(",", "."))); }}>
                      <input className="input" autoFocus inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} aria-label="How much you have" />
                      <button className="btn small primary">Save</button><button type="button" className="btn small ghost" onClick={() => setQtyFor(null)}>✕</button>
                    </form>
                  ) : (
                    <button className="sl-stock" onClick={() => { setQtyFor(l.id); setQty(String(Number(l.qty_available))); }} title="Update stock">
                      <span>In stock</span><b>{fmtQty(l.qty_available, l.sell_by)}</b><Icon name="sync" size={14} />
                    </button>
                  )}
                  <div className="sl-actions">
                    {l.status === "live" && <button className="btn small ghost" onClick={() => void act(l, "pause")}>Pause</button>}
                    {l.status === "paused" && <button className="btn small" onClick={() => void act(l, "resume")}>Resume</button>}
                    {l.status === "live" && !l.sold_out && <button className="btn small ghost" onClick={() => void act(l, "sold_out")}>Sold out</button>}
                    {l.status === "archived" ? <Link className="btn small" to={`/supplier/listings/${l.id}`}>Edit and relist</Link>
                      : <button className="btn small ghost danger-text" onClick={() => void act(l, "archive")}>Remove</button>}
                  </div>
                  {Number(l.ordered_30d) > 0 && <small className="sl-sold">{fmtQty(Number(l.ordered_30d), l.sell_by)} ordered in 30 days</small>}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}

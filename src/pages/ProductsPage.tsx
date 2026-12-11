import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { isLow, money, per, qty, STRAIN_LABEL, useShopChoice, type Category, type FoundProduct } from "../lib/products";
import CategoryIcon from "../components/CategoryIcon";
import ProductThumb from "../components/ProductThumb";
import Scanner from "../components/Scanner";

export default function ProductsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const lead = state.status === "ready" && state.staff.role !== "budtender";
  const nav = useNavigate();
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [cats, setCats] = useState<Category[]>([]);
  const cat = null as string | null; // categories are now sections of the list
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<FoundProduct[] | null>(null);
  const [error, setError] = useState("");
  const [scan, setScan] = useState(false);
  const seq = useRef(0);
  const openNext = useRef(false); // a scan or Enter opens the product if exactly one code matches

  useEffect(() => {
    if (!token) return;
    void supabase.from("categories").select("*").is("archived_at", null).order("sort").then(({ data }) => setCats((data ?? []) as Category[]));
  }, [token]);

  const load = useCallback(async (text: string, openSingle = false) => {
    if (!shopId) return;
    if (openSingle) openNext.current = true;
    const id = ++seq.current;
    const { data, error: err } = await supabase.rpc("find_products", { p_shop_id: shopId, p_query: text.trim(), p_category_id: cat });
    if (id !== seq.current) return;
    if (err) return setError(friendlyError(err));
    setError("");
    const list = (data ?? []) as FoundProduct[];
    setRows(list);
    if (openNext.current) { openNext.current = false; if (list.length === 1 && list[0]!.matched_code) nav(`/products/${list[0]!.id}`); }
  }, [shopId, cat, nav]);

  useEffect(() => {
    if (!token) return;
    const t = setTimeout(() => void load(q), 200);
    return () => clearTimeout(t);
  }, [q, load, token]);

  // The search box's own (debounced) lookup runs the scan; it just remembers to open the match.
  const onScan = useCallback((text: string) => { setScan(false); openNext.current = true; setQ(text); }, []);
  const count = (id: string | null) => (rows ?? []).filter((r) => id === null || r.category_id === id).length;

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS Stock</div>
          <h1 style={{ marginTop: 8 }}>Products</h1>
          <p className="muted" style={{ marginTop: 6 }}>Every product in the shop, with live stock. Search by name, strain or brand, or scan a barcode or QR label.</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {canSwitch && (
            <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          {lead && <Link className="btn ember" to="/products/new">+ Add product</Link>}
        </div>
      </div>

      <div className="searchbar">
        <svg viewBox="0 0 24 24" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input className="input" type="search" placeholder="Product name, strain, brand or code" value={q}
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void load(q, true); }} aria-label="Find a product" />
        <button className="btn primary" onClick={() => setScan(true)}>
          <svg viewBox="0 0 24 24" aria-hidden className="ico"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 9v6M10 9v6M13 9v6M16 9v6" /></svg>
          Scan
        </button>
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      {rows && rows.length === 0 ? (
        <div className="card empty">
          <img src="/brand/kingfisher-mark-hd.webp" alt="" />
          {q ? <>Nothing matches “{q}”.</> : "No products here yet."} {lead && <Link to="/products/new">Add a product</Link>}
        </div>
      ) : (
        <div className="cascade">
          {rows && rows.length > 0 && (
            <div className="row" style={{ justifyContent: "flex-end", gap: 6 }}>
              <button className="btn small ghost" onClick={() => setClosed(new Set())}>Expand all</button>
              <button className="btn small ghost" onClick={() => setClosed(new Set(cats.map((c) => c.id)))}>Collapse all</button>
            </div>
          )}
          {cats.map((c) => {
            const list = (rows ?? []).filter((p) => p.category_id === c.id);
            if (list.length === 0) return null;
            const isOpen = q.trim() !== "" || !closed.has(c.id);
            const lowCount = list.filter((p) => p.on_hand > 0 && isLow(p.on_hand, p.low_stock_at)).length;
            const outCount = list.filter((p) => p.on_hand <= 0).length;
            return (
              <section key={c.id} className={`cat-section card ${isOpen ? "open" : ""}`}>
                <button className="cat-head" aria-expanded={isOpen} onClick={() => setClosed((s0) => { const n = new Set(s0); if (n.has(c.id)) n.delete(c.id); else n.add(c.id); return n; })}>
                  <span className="cat-ico sm"><CategoryIcon icon={c.icon} size={18} /></span>
                  <b>{c.name}</b>
                  <span className="small muted">{list.length} product{list.length === 1 ? "" : "s"}</span>
                  <span className="cat-flags">
                    {lowCount > 0 && <span className="badge warn">{lowCount} low</span>}
                    {outCount > 0 && <span className="badge danger">{outCount} out</span>}
                  </span>
                  <span className="chev" aria-hidden>▾</span>
                </button>
                {isOpen && (
                  <ul className="plist">
                    <li className="plist-head" aria-hidden><span /><span>Product</span><span>THC · CBD</span><span>Price</span><span>In stock</span><span /></li>
                    {list.map((p) => {
                      const low = isLow(p.on_hand, p.low_stock_at);
                      const expanded = openRow === p.id;
                      return (
                        <li key={p.id} className={expanded ? "expanded" : ""}>
                          <button className="prow" aria-expanded={expanded} onClick={() => setOpenRow(expanded ? null : p.id)}>
                            <ProductThumb path={p.image_path} icon={c.icon} size="sm" />
                            <span className="prow-main">
                              <b>{p.name}</b>
                              <span className="small muted">
                                {p.strain_type && <span className={`strain-dot ${p.strain_type}`}>{STRAIN_LABEL[p.strain_type]}</span>}
                                {[p.size_label, p.brand, p.strain].filter(Boolean).join(" · ")}
                              </span>
                            </span>
                            <span className="small mono muted prow-pct">{p.thc_pct !== null || p.cbd_pct !== null ? `${p.thc_pct ?? "–"}% · ${p.cbd_pct ?? "–"}%` : "—"}</span>
                            <span className="mono prow-price">{money(p.price_cents)}<small> {per(p.sell_by)}</small></span>
                            <span className={`mono prow-stock ${p.on_hand <= 0 ? "out" : low ? "low" : ""}`}>{p.on_hand <= 0 ? "Out" : qty(p.on_hand, p.sell_by)}</span>
                            <span className="chev" aria-hidden>▸</span>
                          </button>
                          {expanded && (
                            <div className="pdetail">
                              <dl>
                                <div><dt>Category</dt><dd>{p.category_name}</dd></div>
                                <div><dt>Sold</dt><dd>{p.sell_by === "gram" ? "By weight (per gram)" : "Per unit"}</dd></div>
                                {p.size_label && <div><dt>Size</dt><dd>{p.size_label}</dd></div>}
                                {p.brand && <div><dt>Brand</dt><dd>{p.brand}</dd></div>}
                                {p.strain && <div><dt>Strain</dt><dd>{p.strain}{p.strain_type ? ` (${STRAIN_LABEL[p.strain_type]})` : ""}</dd></div>}
                                {p.thc_pct !== null && <div><dt>THC</dt><dd className="mono">{p.thc_pct}%</dd></div>}
                                {p.cbd_pct !== null && <div><dt>CBD</dt><dd className="mono">{p.cbd_pct}%</dd></div>}
                                <div><dt>In stock</dt><dd className="mono">{qty(p.on_hand, p.sell_by)}{p.sell_by === "unit" ? " units" : ""}</dd></div>
                                {p.low_stock_at !== null && <div><dt>Low-stock alert at</dt><dd className="mono">{qty(p.low_stock_at, p.sell_by)}</dd></div>}
                              </dl>
                              <div className="row" style={{ flexWrap: "wrap" }}>
                                <Link className="btn small primary" to={`/products/${p.id}`}>Open full details</Link>
                                {lead && <Link className="btn small" to={`/products/${p.id}`} state={{ receive: true }}>Receive stock</Link>}
                              </div>
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
      {rows && <div className="small muted">{count(cat)} product{count(cat) === 1 ? "" : "s"}</div>}
      {scan && <Scanner barcodes title="Scan a product" hint="Point the camera at the barcode or CannaPOS QR label." onResult={onScan} onClose={() => setScan(false)} />}
    </>
  );
}

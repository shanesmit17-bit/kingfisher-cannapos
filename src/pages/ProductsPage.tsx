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
  const [cat, setCat] = useState<string | null>(null);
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

      <div className="chips wrap" role="tablist" aria-label="Categories">
        <button role="tab" aria-selected={cat === null} onClick={() => setCat(null)}>All</button>
        {cats.map((c) => (
          <button key={c.id} role="tab" aria-selected={cat === c.id} onClick={() => setCat(cat === c.id ? null : c.id)}>
            <CategoryIcon icon={c.icon} size={18} />{c.name}
          </button>
        ))}
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      {rows && rows.length === 0 ? (
        <div className="card empty">
          <img src="/brand/kingfisher-mark-hd.webp" alt="" />
          {q ? <>Nothing matches “{q}”.</> : "No products here yet."} {lead && <Link to="/products/new">Add a product</Link>}
        </div>
      ) : (
        <div className="products">
          {rows?.map((p) => {
            const c = cats.find((x) => x.id === p.category_id);
            const low = isLow(p.on_hand, p.low_stock_at);
            return (
              <Link key={p.id} to={`/products/${p.id}`} className="card product">
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <ProductThumb path={p.image_path} icon={c?.icon ?? "box"} size="lg" />
                  {p.strain_type && <span className={`badge strain ${p.strain_type}`}>{STRAIN_LABEL[p.strain_type]}</span>}
                </div>
                <div>
                  <h3>{p.name}</h3>
                  <div className="small muted">{[p.category_name, p.size_label, p.brand].filter(Boolean).join(" · ")}</div>
                </div>
                {(p.thc_pct !== null || p.cbd_pct !== null) && (
                  <div className="small mono muted">{p.thc_pct !== null && `THC ${p.thc_pct}%`}{p.thc_pct !== null && p.cbd_pct !== null && " · "}{p.cbd_pct !== null && `CBD ${p.cbd_pct}%`}</div>
                )}
                <div className="product-foot">
                  <span className="price mono">{money(p.price_cents)}<small> {per(p.sell_by)}</small></span>
                  <span className={`stock mono ${p.on_hand <= 0 ? "out" : low ? "low" : ""}`}>
                    {p.on_hand <= 0 ? "Out of stock" : `${qty(p.on_hand, p.sell_by)}${p.sell_by === "unit" ? " in stock" : ""}`}
                  </span>
                </div>
              </Link>
            );
          })}
        </div>
      )}
      {rows && <div className="small muted">{count(cat)} product{count(cat) === 1 ? "" : "s"}</div>}
      {scan && <Scanner barcodes title="Scan a product" hint="Point the camera at the barcode or CannaPOS QR label." onResult={onScan} onClose={() => setScan(false)} />}
    </>
  );
}

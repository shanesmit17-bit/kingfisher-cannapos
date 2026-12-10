import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { isLow, money, qty, useShopChoice, type Batch, type Category, type Product } from "../lib/products";
import CategoryIcon from "../components/CategoryIcon";
import { ReceiveStock } from "../components/StockDialogs";

interface Move { id: number; created_at: string; product_id: string; qty_delta: number; reason: string; note: string | null; created_by: string | null }
const REASON: Record<string, string> = { receive: "Received", sale: "Sold", refund: "Refund", count: "Stock count", waste: "Waste", correction: "Correction", transfer_in: "Transfer in", transfer_out: "Transfer out" };

export default function StockPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const nav = useNavigate();
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [products, setProducts] = useState<Product[]>([]);
  const [cats, setCats] = useState<Category[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [moves, setMoves] = useState<Move[]>([]);
  const [staff, setStaff] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<"all" | "low" | "out" | "expiring">("all");
  const [pick, setPick] = useState("");
  const [receiving, setReceiving] = useState<Product | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [historyError, setHistoryError] = useState("");
  const gen = useRef(0);

  const load = useCallback(async () => {
    if (!shopId) return;
    const mine = ++gen.current; // a slower answer for a previously chosen shop is thrown away
    const [p, c, b, m, s] = await Promise.all([
      supabase.from("products").select("*").is("archived_at", null).order("name"),
      supabase.from("categories").select("*").order("sort"),
      supabase.rpc("shop_batches", { p_shop_id: shopId, p_product_id: null }),
      supabase.from("stock_moves").select("id,created_at,product_id,qty_delta,reason,note,created_by").eq("shop_id", shopId).order("created_at", { ascending: false }).limit(25),
      supabase.from("staff").select("id,full_name"),
    ]);
    if (mine !== gen.current) return;
    setError(p.error || b.error ? friendlyError(p.error ?? b.error) : "");
    setHistoryError(m.error ? friendlyError(m.error) : "");
    setProducts((p.data ?? []) as Product[]);
    setCats((c.data ?? []) as Category[]);
    setBatches(((b.data ?? []) as Batch[]).map((x) => ({ ...x, on_hand: Number(x.on_hand), received_qty: Number(x.received_qty) })));
    setMoves((m.data ?? []) as Move[]);
    setStaff(Object.fromEntries(((s.data ?? []) as { id: string; full_name: string }[]).map((x) => [x.id, x.full_name])));
  }, [shopId]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const soon = Date.now() + 30 * 864e5;
  const rows = useMemo(() => products.map((p) => {
    const bs = batches.filter((b) => b.product_id === p.id);
    const onHand = bs.reduce((s, b) => s + b.on_hand, 0);
    const value = bs.reduce((s, b) => s + b.on_hand * b.cost_cents, 0);
    const expiring = bs.some((b) => b.on_hand > 0 && b.expiry_date && new Date(b.expiry_date).getTime() < soon);
    return { p, onHand, value, expiring, low: isLow(onHand, p.low_stock_at) };
  }), [products, batches, soon]);
  const shown = rows.filter((r) => filter === "all" || (filter === "low" && r.low && r.onHand > 0) || (filter === "out" && r.onHand <= 0) || (filter === "expiring" && r.expiring));
  const totalValue = rows.reduce((s, r) => s + r.value, 0);
  const counts = { low: rows.filter((r) => r.low && r.onHand > 0).length, out: rows.filter((r) => r.onHand <= 0).length, expiring: rows.filter((r) => r.expiring).length };
  const pname = (id: string) => products.find((p) => p.id === id);

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS Stock</div>
          <h1 style={{ marginTop: 8 }}>Stock</h1>
          <p className="muted" style={{ marginTop: 6 }}>Live levels, value at cost, and every delivery, count and loss on record.</p>
        </div>
        {canSwitch && (
          <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
            {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </div>

      <div className="grid tiles">
        <div className="card tile"><div className="small muted">Stock value at cost</div><div className="figure">{money(Math.round(totalValue))}</div></div>
        <button className="card tile action" onClick={() => setFilter("low")}><div className="small muted">Running low</div><div className="figure" style={{ color: counts.low ? "var(--warning)" : undefined }}>{counts.low}</div></button>
        <button className="card tile action" onClick={() => setFilter("out")}><div className="small muted">Out of stock</div><div className="figure" style={{ color: counts.out ? "var(--danger)" : undefined }}>{counts.out}</div></button>
        <button className="card tile action" onClick={() => setFilter("expiring")}><div className="small muted">Expiring within 30 days</div><div className="figure" style={{ color: counts.expiring ? "var(--ember)" : undefined }}>{counts.expiring}</div></button>
      </div>

      <div className="card receive-bar">
        <div><h3>Delivery arrived?</h3><p className="small muted" style={{ marginTop: 4 }}>Choose the product, then enter supplier, batch, amount and cost.</p></div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <select className="input" style={{ minWidth: 260 }} value={pick} onChange={(e) => setPick(e.target.value)} aria-label="Product">
            <option value="">Choose a product…</option>
            {cats.map((c) => {
              const list = products.filter((p) => p.category_id === c.id);
              return list.length ? <optgroup key={c.id} label={c.name}>{list.map((p) => <option key={p.id} value={p.id}>{p.name}{p.size_label ? ` (${p.size_label})` : ""}</option>)}</optgroup> : null;
            })}
          </select>
          <button className="btn primary" disabled={!pick} onClick={() => setReceiving(products.find((p) => p.id === pick) ?? null)}>Receive stock</button>
          <Link className="btn ghost" to="/products/new">+ New product</Link>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <div className="card table-wrap">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 8, flexWrap: "wrap" }}>
          <h3>Levels at {shops.find((s) => s.id === shopId)?.name}</h3>
          <div className="segmented" role="radiogroup" aria-label="Filter">
            {(["all", "low", "out", "expiring"] as const).map((k) => (
              <button key={k} role="radio" aria-checked={filter === k} onClick={() => setFilter(k)}>{k === "all" ? "All" : k === "low" ? "Low" : k === "out" ? "Out" : "Expiring"}</button>
            ))}
          </div>
        </div>
        {shown.length === 0 ? <div className="empty">{products.length === 0 ? <>No products yet. <Link to="/products/new">Add your first product</Link>.</> : "Nothing here. Nice."}</div> : (
          <table className="clickable">
            <thead><tr><th>Product</th><th>On hand</th><th>Value at cost</th><th>Status</th></tr></thead>
            <tbody>
              {shown.map(({ p, onHand, value, low, expiring }) => {
                const c = cats.find((x) => x.id === p.category_id);
                return (
                  <tr key={p.id} onClick={() => nav(`/products/${p.id}`)}>
                    <td><div className="row"><span className="cat-ico sm"><CategoryIcon icon={c?.icon ?? "box"} size={18} /></span><div><Link to={`/products/${p.id}`} onClick={(e) => e.stopPropagation()} style={{ color: "inherit", fontWeight: 700 }}>{p.name}</Link><div className="small muted">{[c?.name, p.size_label].filter(Boolean).join(" · ")}</div></div></div></td>
                    <td className="mono"><b>{qty(onHand, p.sell_by)}</b>{p.sell_by === "unit" ? " units" : ""}</td>
                    <td className="mono muted">{money(Math.round(value))}</td>
                    <td>
                      {onHand <= 0 ? <span className="badge danger">Out</span> : low ? <span className="badge warn">Low</span> : <span className="badge ok">OK</span>}{" "}
                      {expiring && <span className="badge" style={{ color: "var(--ember)" }}>Expiring</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="card table-wrap">
        <h3 style={{ marginBottom: 8 }}>Latest stock history</h3>
        {historyError ? <div className="error" role="alert">Stock history is unavailable right now: {historyError}</div> : moves.length === 0 ? <div className="empty">Nothing yet. Deliveries, counts and losses show up here.</div> : (
          <table>
            <thead><tr><th>When</th><th>Product</th><th>What</th><th>Change</th><th>Who</th><th>Note</th></tr></thead>
            <tbody>
              {moves.map((m) => {
                const p = pname(m.product_id);
                return (
                  <tr key={m.id}>
                    <td className="small muted" style={{ whiteSpace: "nowrap" }}>{new Date(m.created_at).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</td>
                    <td>{p?.name ?? "–"}</td>
                    <td>{REASON[m.reason] ?? m.reason}</td>
                    <td className="mono" style={{ color: m.qty_delta > 0 ? "var(--green)" : "var(--danger)" }}>{m.qty_delta > 0 ? "+" : ""}{p ? qty(m.qty_delta, p.sell_by) : m.qty_delta}</td>
                    <td className="muted">{m.created_by ? staff[m.created_by] ?? "–" : "–"}</td>
                    <td className="small muted">{m.note}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {receiving && <ReceiveStock shopId={shopId} product={receiving} onClose={() => setReceiving(null)} onDone={(m) => { setReceiving(null); setPick(""); setToast(m); setTimeout(() => setToast(""), 3500); void load(); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { isLow, money, per, qty, STRAIN_LABEL, useShopChoice, type Batch, type Category, type FoundProduct, type SellBy } from "../lib/products";
import Icon from "../components/Icon";
import ProductThumb from "../components/ProductThumb";
import Scanner from "../components/Scanner";
import { AdjustStock, type PickedProduct } from "../components/StockDialogs";
import ReceiveDelivery from "../components/ReceiveDelivery";

// Inventory: what the shop holds, what it's worth and how long it will last. Replaces the old Products list.
interface BatchInfo { product_id: string; batches_in_stock: number; latest_batch: string | null; suppliers: string | null }
interface Insight { product_id: string; on_hand: number; value_cents: number; sold_30d: number; next_expiry: string | null; days_cover: number | null }
interface Archived { id: string; name: string; category_id: string; sell_by: SellBy; price_cents: number; size_label: string | null; strain_type: string | null; image_path: string | null; brand: string | null }
type Tab = "all" | "low" | "out" | "off" | "archived";

const fmt0 = (n: number) => Math.round(n).toLocaleString("en-ZA");

export default function ProductsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const lead = state.status === "ready" && state.staff.role !== "budtender";
  const nav = useNavigate();
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [cats, setCats] = useState<Category[]>([]);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<FoundProduct[] | null>(null);
  const [ins, setIns] = useState<Record<string, Insight>>({});
  const [bi, setBi] = useState<Record<string, BatchInfo>>({});
  const [archived, setArchived] = useState<Archived[]>([]);
  const [error, setError] = useState("");
  const [scan, setScan] = useState(false);
  const [receiving, setReceiving] = useState<{ product?: PickedProduct } | null>(null);
  const [toast, setToast] = useState("");
  const seq = useRef(0);
  const openNext = useRef(false); // a scan or Enter opens the product if exactly one code matches
  const firstOpen = useRef(true);

  useEffect(() => {
    if (!token) return;
    void supabase.from("categories").select("*").is("archived_at", null).order("sort").then(({ data }) => setCats((data ?? []) as Category[]));
  }, [token]);

  const loadInsights = useCallback(async () => {
    if (!lead || !shopId) return;
    void supabase.rpc("inventory_batch_info", { p_shop_id: shopId }).then(({ data: b }) => setBi(Object.fromEntries(((b ?? []) as BatchInfo[]).map((r) => [r.product_id, r]))));
    const { data } = await supabase.rpc("inventory_insights", { p_shop_id: shopId });
    setIns(Object.fromEntries(((data ?? []) as Insight[]).map((r) => [r.product_id, { ...r, on_hand: Number(r.on_hand), sold_30d: Number(r.sold_30d), days_cover: r.days_cover === null ? null : Number(r.days_cover) }])));
  }, [lead, shopId]);

  const load = useCallback(async (text: string, openSingle = false) => {
    if (!shopId) return;
    if (openSingle) openNext.current = true;
    const id = ++seq.current;
    const { data, error: err } = await supabase.rpc(lead ? "inventory_products" : "find_products", { p_shop_id: shopId, p_query: text.trim(), p_category_id: null });
    if (id !== seq.current) return;
    if (err) return setError(friendlyError(err));
    setError("");
    const list = ((data ?? []) as FoundProduct[]).map((p) => ({ ...p, on_hand: Number(p.on_hand) }));
    setRows(list);
    if (openNext.current) { openNext.current = false; if (list.length === 1 && list[0]!.matched_code) setSel(list[0]!.id); }
  }, [shopId, lead]);

  useEffect(() => {
    if (!token) return;
    const t = setTimeout(() => void load(q), 200);
    return () => clearTimeout(t);
  }, [q, load, token]);
  useEffect(() => { if (token) void loadInsights(); }, [token, loadInsights]);
  useEffect(() => {
    if (!token || !lead || tab !== "archived") return;
    void supabase.from("products").select("id,name,category_id,sell_by,price_cents,size_label,strain_type,image_path,brand").not("archived_at", "is", null).order("name")
      .then(({ data }) => setArchived((data ?? []) as Archived[]));
  }, [token, lead, tab]);

  // Open the first category with something to look at, once.
  useEffect(() => {
    if (!rows || !cats.length || !firstOpen.current) return;
    firstOpen.current = false;
    const first = cats.find((c) => rows.some((r) => r.category_id === c.id));
    if (first) setOpen(new Set([first.id]));
  }, [rows, cats]);

  const all = rows ?? [];
  const isOut = (p: FoundProduct) => p.on_hand <= 0;
  const isLowP = (p: FoundProduct) => !isOut(p) && isLow(p.on_hand, p.low_stock_at);
  const isOff = (p: FoundProduct) => p.active === false;   // delivered but not priced / switched on yet (e.g. a new market product)
  const counts = { all: all.length, low: all.filter(isLowP).length, out: all.filter(isOut).length, off: all.filter(isOff).length };
  const shown = all.filter((p) => tab === "all" || (tab === "low" && isLowP(p)) || (tab === "out" && isOut(p)) || (tab === "off" && isOff(p)));
  const totalValue = useMemo(() => Object.values(ins).reduce((s, r) => s + Number(r.value_cents), 0), [ins]);
  const shopName = shops.find((s) => s.id === shopId)?.name ?? "this shop";
  const selected = all.find((p) => p.id === sel) ?? null;
  const searching = q.trim() !== "" || tab !== "all";

  const onScan = useCallback((text: string) => { setScan(false); openNext.current = true; setQ(text); }, []);
  const toggle = (id: string) => setOpen((s0) => { const n = new Set(s0); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const done = (m: string) => { setReceiving(null); setToast(m); setTimeout(() => setToast(""), 3500); void load(q); void loadInsights(); };

  // Level bar: against 4x the low-stock alert, or the fullest product in the category.
  const level = (p: FoundProduct, catMax: number) => {
    const cap = p.low_stock_at ? Number(p.low_stock_at) * 4 : catMax || 1;
    return Math.max(0, Math.min(1, p.on_hand / cap));
  };

  return (
    <>
      <div className="ph">
        <div>
          <h1>Inventory</h1>
          <p>{rows ? `${counts.all} product${counts.all === 1 ? "" : "s"} at ${shopName}` : "Loading…"}</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {canSwitch && (
            <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          {lead && <button className="btn" onClick={() => setReceiving({})}><Icon name="truck" size={18} /> Receive stock</button>}
          {lead && <Link className="btn primary" to="/products/new"><Icon name="plus" size={18} /> Add product</Link>}
        </div>
      </div>

      <div className="mstats">
        {lead ? (
          <button className="mstat" onClick={() => { setTab("all"); setOpen(new Set(cats.map((c) => c.id))); }}><span className="ic"><Icon name="products" size={24} /></span><div><b>{money(totalValue)}</b><small>Stock value at cost</small></div></button>
        ) : (
          <button className="mstat" onClick={() => setTab("all")}><span className="ic"><Icon name="products" size={24} /></span><div><b>{counts.all}</b><small>Products in the shop</small></div></button>
        )}
        <button className="mstat warn" onClick={() => setTab("low")}><span className="ic"><Icon name="alert" size={24} /></span><div><b>{counts.low}</b><small>Low stock</small></div></button>
        <button className="mstat bad" onClick={() => setTab("out")}><span className="ic"><Icon name="stock" size={24} /></span><div><b>{counts.out}</b><small>Out of stock</small></div></button>
        {lead && counts.off > 0 && <button className="mstat" onClick={() => setTab("off")}><span className="ic"><Icon name="alert" size={24} /></span><div><b>{counts.off}</b><small>Not on sale yet</small></div></button>}
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      <div className={`inv-wrap ${selected ? "" : "nopanel"}`}>
        <div className="inv-card">
          <div className="inv-top">
            <div className="ptabs" role="group" aria-label="Show">
              <button aria-pressed={tab === "all"} onClick={() => setTab("all")}>All <i>{counts.all}</i></button>
              <button aria-pressed={tab === "low"} onClick={() => setTab("low")}>Low <i>{counts.low}</i></button>
              <button aria-pressed={tab === "out"} onClick={() => setTab("out")}>Out <i>{counts.out}</i></button>
              {lead && counts.off > 0 && <button aria-pressed={tab === "off"} onClick={() => setTab("off")}>Not on sale <i>{counts.off}</i></button>}
              {lead && <button aria-pressed={tab === "archived"} onClick={() => setTab("archived")}>Archived</button>}
            </div>
            <div className="inv-search">
              <input className="input" type="search" placeholder="Find by name, strain or code" value={q}
                onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void load(q, true); }} aria-label="Find a product" />
              <button className="btn" onClick={() => setScan(true)} aria-label="Scan a code"><Icon name="scan" size={18} /></button>
            </div>
          </div>

          {tab === "archived" ? (
            archived.length === 0 ? <div className="inv-foot">Nothing archived.</div> : archived.map((p) => {
              const c = cats.find((x) => x.id === p.category_id);
              return (
                <button key={p.id} className="inv-row inv-grid bud" onClick={() => nav(`/products/${p.id}`)}>
                  <ProductThumb path={p.image_path} icon={c?.icon ?? "box"} size="sm" />
                  <span className="nm"><b>{p.name}</b><small>{[c?.name, p.size_label, p.brand].filter(Boolean).join(" · ")}</small></span>
                  <span className="oh"><span className="pill grey">Archived</span></span>
                  <span className="lv" />
                  <span className="pr">{money(p.price_cents)}</span>
                </button>
              );
            })
          ) : (
            <>
              <div className={`inv-head inv-grid ${lead ? "" : "bud"}`} aria-hidden>
                <span /><span>Product</span><span className="r">On hand</span><span className="lv">Level</span>{lead && <span className="r cv">Cover</span>}<span className="r pr">Price</span>
              </div>
              {rows && shown.length === 0 && (
                <div className="inv-foot">{q ? <>Nothing matches “{q}”.</> : tab === "all" ? <>No products yet. {lead && <Link to="/products/new">Add the first one</Link>}</> : "Nothing here. Nice."}</div>
              )}
              {cats.map((c) => {
                const list = shown.filter((p) => p.category_id === c.id);
                if (list.length === 0) return null;
                const isOpen = searching || open.has(c.id);
                const low = list.filter(isLowP).length, out = list.filter(isOut).length;
                const value = list.reduce((s, p) => s + Number(ins[p.id]?.value_cents ?? 0), 0);
                const catMax = Math.max(...list.map((p) => p.on_hand), 0);
                return (
                  <div key={c.id}>
                    <button className="inv-cat" aria-expanded={isOpen} onClick={() => toggle(c.id)}>
                      <span className="tw" aria-hidden>▸</span>
                      <b>{c.name}</b><span className="cnt">· {list.length} product{list.length === 1 ? "" : "s"}</span>
                      {lead && <span className="val">value {money(value)}</span>}
                      <span className="row" style={{ gap: 6, marginLeft: lead ? 16 : "auto" }}>
                        {low > 0 && <span className="pill warn">{low} low</span>}
                        {out > 0 && <span className="pill bad">{out} out</span>}
                        {low + out === 0 && <span className="pill ok">All good</span>}
                      </span>
                    </button>
                    {isOpen && list.map((p) => {
                      const lv = level(p, catMax);
                      const cover = ins[p.id]?.days_cover;
                      const warn = isOut(p) || isLowP(p);
                      return (
                        <button key={p.id} className={`inv-row inv-grid ${lead ? "" : "bud"} ${sel === p.id ? "sel" : ""}`} aria-pressed={sel === p.id} onClick={() => setSel(sel === p.id ? null : p.id)}>
                          <ProductThumb path={p.image_path} icon={c.icon} size="sm" />
                          <span className="nm"><b>{p.name}{isOff(p) && <span className="pill warn" style={{ marginLeft: 8 }}>Not on sale yet</span>}</b>
                            <small>{[p.size_label, p.brand].filter(Boolean).join(" · ") || c.name}{lead && bi[p.id]?.latest_batch && <span className="muted"> · batch {bi[p.id]!.latest_batch}{bi[p.id]!.batches_in_stock > 1 ? ` (+${bi[p.id]!.batches_in_stock - 1} more)` : ""}{bi[p.id]!.suppliers ? ` · ${bi[p.id]!.suppliers}` : ""}</span>}{p.strain_type && <span className={`stag ${p.strain_type}`}>{STRAIN_LABEL[p.strain_type]}</span>}</small></span>
                          <span className="oh">{qty(p.on_hand, p.sell_by)}{p.sell_by === "unit" ? " units" : ""}</span>
                          <span className="lv"><span className="lvl"><i style={{ width: `${Math.round(lv * 100)}%`, background: isOut(p) ? "transparent" : warn ? "#f08a24" : "#0a8fb8" }} /></span></span>
                          {lead && <span className={`cv ${isOut(p) || (cover !== null && cover !== undefined && cover < 5) ? "bad" : ""}`}>{isOut(p) ? "0 d" : cover === null || cover === undefined ? "—" : `${fmt0(cover)} d`}</span>}
                          <span className="pr">{money(p.price_cents)}</span>
                        </button>
                      );
                    })}
                  </div>
                );
              })}
              {rows && shown.length > 0 && !searching && (
                <div className="inv-foot row" style={{ justifyContent: "space-between" }}>
                  <span>Tap a category to open it, tap a product for details.</span>
                  <span className="row" style={{ gap: 6 }}>
                    <button className="btn small ghost" onClick={() => setOpen(new Set(cats.map((c) => c.id)))}>Open all</button>
                    <button className="btn small ghost" onClick={() => setOpen(new Set())}>Close all</button>
                  </span>
                </div>
              )}
            </>
          )}
        </div>

        {selected && <ProductPanel key={selected.id} p={selected} shopId={shopId} lead={lead} insight={ins[selected.id]} cat={cats.find((c) => c.id === selected.category_id)}
          onClose={() => setSel(null)} onReceive={() => setReceiving({ product: { id: selected.id, name: selected.name, sell_by: selected.sell_by } })} onChanged={(m) => done(m)} />}
      </div>

      {scan && <Scanner barcodes title="Scan a product" hint="Point the camera at the barcode or CannaPOS QR label." onResult={onScan} onClose={() => setScan(false)} />}
      {receiving && <ReceiveDelivery shopId={shopId} product={receiving.product} onClose={() => setReceiving(null)} onDone={done} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

// Right-hand panel: the essentials of one product, its 30-day stock line and batches (oldest sells first).
function ProductPanel({ p, shopId, lead, insight, cat, onClose, onReceive, onChanged }: {
  p: FoundProduct; shopId: string; lead: boolean; insight?: Insight; cat?: Category;
  onClose: () => void; onReceive: () => void; onChanged: (msg: string) => void;
}) {
  const [batches, setBatches] = useState<Batch[]>([]);
  const [line, setLine] = useState<number[]>([]);
  const [adjust, setAdjust] = useState<Batch | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!lead) return;
    let live = true;
    const since = new Date(Date.now() - 30 * 864e5).toISOString();
    void Promise.all([
      supabase.rpc("shop_batches", { p_shop_id: shopId, p_product_id: p.id }),
      supabase.from("stock_moves").select("created_at,qty_delta").eq("shop_id", shopId).eq("product_id", p.id).gte("created_at", since).order("created_at", { ascending: false }).limit(1000),
    ]).then(([b, m]) => {
      if (!live) return;
      setBatches(((b.data ?? []) as Batch[]).map((x) => ({ ...x, on_hand: Number(x.on_hand), received_qty: Number(x.received_qty) })));
      // Walk back from today's level, one point per day.
      const moves = (m.data ?? []) as { created_at: string; qty_delta: number }[];
      const days: number[] = [];
      let level = p.on_hand, i = 0;
      for (let d = 0; d < 30; d++) {
        const dayStart = new Date(); dayStart.setHours(0, 0, 0, 0); dayStart.setDate(dayStart.getDate() - d);
        days.unshift(level);
        while (i < moves.length && new Date(moves[i]!.created_at) >= dayStart) { level -= Number(moves[i]!.qty_delta); i++; }
      }
      setLine(days);
    });
    return () => { live = false; };
  }, [lead, shopId, p.id, p.on_hand, tick]);

  const open = batches.filter((b) => b.on_hand > 0).sort((a, b) => a.received_at.localeCompare(b.received_at));
  const cover = insight?.days_cover;
  const max = Math.max(...line, 0.0001);
  const pts = line.map((v, i) => `${(i / Math.max(line.length - 1, 1)) * 300},${66 - (v / max) * 58}`).join(" ");

  return (
    <aside className="ipanel" aria-label={p.name}>
      <div className={`hero ${p.strain_type ?? "none"} ${p.image_path ? "has-photo" : ""}`}>
        {p.image_path ? <ProductThumb path={p.image_path} icon={cat?.icon ?? "box"} size="xl" /> : <Icon name="leaf" size={56} />}
        <button className="x" onClick={onClose} aria-label="Close details">×</button>
      </div>
      <div>
        <h2>{p.name}{p.strain_type && <span className={`stag ${p.strain_type}`}>{STRAIN_LABEL[p.strain_type]}</span>}</h2>
        <div className="sub">{p.active === false ? "Not on sale yet · " : ""}{cat?.name} · {money(p.price_cents)} {per(p.sell_by)}{p.thc_pct !== null ? ` · THC ${p.thc_pct}%` : ""}{p.cbd_pct !== null ? ` · CBD ${p.cbd_pct}%` : ""}</div>
      </div>
      <div className="two">
        <div><small>On hand</small><b>{qty(p.on_hand, p.sell_by)}{p.sell_by === "unit" ? " units" : ""}</b></div>
        {lead
          ? <div><small>Days of cover</small><b>{p.on_hand <= 0 ? "Out" : cover === null || cover === undefined ? "No sales yet" : `${fmt0(cover)} days`}</b></div>
          : <div><small>Low alert at</small><b>{p.low_stock_at === null ? "—" : qty(p.low_stock_at, p.sell_by)}</b></div>}
      </div>
      {lead && line.length > 1 && (
        <div>
          <h4>Stock last 30 days</h4>
          <svg className="spark" viewBox="0 0 300 70" preserveAspectRatio="none" aria-hidden>
            <polygon points={`0,70 ${pts} 300,70`} fill="#0a8fb8" opacity=".14" />
            <polyline points={pts} fill="none" stroke="#0a8fb8" strokeWidth="2" vectorEffect="non-scaling-stroke" />
          </svg>
        </div>
      )}
      {lead && (
        <div>
          <h4>Batches (first in, first out)</h4>
          {open.length === 0 ? <p className="small muted" style={{ marginTop: 6 }}>No stock in any batch.</p> : (
            <ul className="batches">
              {open.map((b, i) => (
                <li key={b.id}>
                  <span><b>{b.batch_code}</b> · {b.supplier_name}</span>
                  <b>{qty(b.on_hand, p.sell_by)}</b>
                  <span className={`pill ${i === 0 ? "ok" : "grey"}`}>{i === 0 ? "Selling" : "Next"}</span>
                  <button className="btn small ghost" onClick={() => setAdjust(b)} aria-label={`Adjust batch ${b.batch_code}`}><Icon name="transfer" size={16} /></button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <div className="acts2">
        {lead ? <Link className="btn primary" to={`/products/${p.id}`}>Edit product</Link> : <Link className="btn primary" to={`/products/${p.id}`}>Full details</Link>}
        {lead && <button className="btn" onClick={onReceive}><Icon name="truck" size={18} /> Receive</button>}
      </div>
      {adjust && <AdjustStock batch={adjust} sellBy={p.sell_by} onClose={() => setAdjust(null)} onDone={(m) => { setAdjust(null); setTick((t) => t + 1); onChanged(m); }} />}
    </aside>
  );
}

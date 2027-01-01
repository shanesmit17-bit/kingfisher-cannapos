import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { fmtDate } from "../lib/members";
import { money, per, qty, STRAIN_LABEL, toCents, useShopChoice, type Batch, type Category, type Product, type SellBy } from "../lib/products";
import CategoryIcon from "../components/CategoryIcon";
import ProductThumb from "../components/ProductThumb";
import ProductPhotoPicker from "../components/ProductPhotoPicker";
import { saveProductPhoto } from "../lib/productPhotos";
import Scanner from "../components/Scanner";
import { printLabelHw, useHardware } from "../lib/hardware";
import { AdjustStock } from "../components/StockDialogs";
import ReceiveDelivery from "../components/ReceiveDelivery";
import FirstStock, { NO_STOCK, readFirstStock, type FirstStockForm } from "../components/FirstStock";
import { newRef } from "../lib/checkout";
import { rpcOnce } from "../lib/once";

interface Code { id: string; code: string; kind: "barcode" | "qr" | "label" }
const EMPTY = { category_id: "", name: "", brand: "", strain: "", strain_type: "", thc_pct: "", cbd_pct: "", size_label: "", sell_by: "unit" as SellBy,
  price: "", counts_to_limit: false, grams_per_unit: "", low_stock_at: "", description: "" };

export default function ProductPage() {
  const { id } = useParams();
  const isNew = !id || id === "new";
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const lead = state.status === "ready" && state.staff.role !== "budtender";
  const nav = useNavigate();
  const { shopId, shops, setShopId, canSwitch } = useShopChoice();
  const [cats, setCats] = useState<Category[]>([]);
  const [product, setProduct] = useState<Product | null>(null);
  const [codes, setCodes] = useState<Code[]>([]);
  const [newCodes, setNewCodes] = useState<string[]>([]);
  const [codeInput, setCodeInput] = useState("");
  const [f, setF] = useState(EMPTY);
  const [stock, setStock] = useState<FirstStockForm>(NO_STOCK);
  const [ref] = useState(newRef);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [onHand, setOnHand] = useState<number | null>(null);
  const [error, setError] = useState("");
  const hw = useHardware();
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [scan, setScan] = useState(false);
  const loc = useLocation();
  const [receive, setReceive] = useState(Boolean((loc.state as { receive?: boolean } | null)?.receive));
  const [adjust, setAdjust] = useState<Batch | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [editing, setEditing] = useState(isNew);
  const [photo, setPhoto] = useState<Blob | null | undefined>(undefined); // undefined = unchanged

  const load = useCallback(async () => {
    const c = await supabase.from("categories").select("*").is("archived_at", null).order("sort");
    const catList = (c.data ?? []) as Category[];
    setCats(catList);
    if (isNew) { setF((x) => ({ ...x, category_id: x.category_id || catList[0]?.id || "", sell_by: catList[0]?.sell_by ?? "unit", counts_to_limit: catList[0]?.counts_to_limit ?? false })); return; }
    const [p, pc] = await Promise.all([
      supabase.from("products").select("*").eq("id", id!).maybeSingle(),
      supabase.from("product_codes").select("id,code,kind").eq("product_id", id!).order("created_at"),
    ]);
    if (p.error || !p.data) return setError(friendlyError(p.error ?? "Product not found"));
    // Without its codes a save would wipe the product's barcodes, so don't open it half-loaded.
    if (pc.error) return setError(friendlyError(pc.error));
    const prod = p.data as Product;
    setProduct(prod);
    setCodes((pc.data ?? []) as Code[]);
    setNewCodes(((pc.data ?? []) as Code[]).filter((x) => x.kind !== "label").map((x) => x.code));
    setF({
      category_id: prod.category_id, name: prod.name, brand: prod.brand ?? "", strain: prod.strain ?? "", strain_type: prod.strain_type ?? "",
      thc_pct: prod.thc_pct?.toString() ?? "", cbd_pct: prod.cbd_pct?.toString() ?? "", size_label: prod.size_label ?? "", sell_by: prod.sell_by,
      price: (prod.price_cents / 100).toFixed(2), counts_to_limit: prod.counts_to_limit, grams_per_unit: prod.grams_per_unit?.toString() ?? "",
      low_stock_at: prod.low_stock_at?.toString() ?? "", description: prod.description ?? "",
    });
  }, [id, isNew]);

  const loadStock = useCallback(async () => {
    if (isNew || !shopId) return;
    const s = await supabase.rpc("shop_stock", { p_shop_id: shopId });
    if (s.error) { setError(`Stock levels are unavailable right now: ${friendlyError(s.error)}`); return; }
    const row = ((s.data ?? []) as { product_id: string; on_hand: number }[]).find((r) => r.product_id === id);
    setOnHand(row ? Number(row.on_hand) : 0);
    if (lead) {
      const b = await supabase.rpc("shop_batches", { p_shop_id: shopId, p_product_id: id });
      if (b.error) { setError(`Deliveries are unavailable right now: ${friendlyError(b.error)}`); return; }
      setBatches(((b.data ?? []) as Batch[]).map((x) => ({ ...x, on_hand: Number(x.on_hand), received_qty: Number(x.received_qty) })));
    }
  }, [id, isNew, shopId, lead]);

  useEffect(() => { if (token) void load(); }, [load, token]);
  useEffect(() => { if (token) void loadStock(); }, [loadStock, token]);

  function flash(m: string) { setToast(m); setTimeout(() => setToast(""), 3500); }
  const cat = cats.find((c) => c.id === f.category_id);

  function chooseCategory(cid: string) {
    const c = cats.find((x) => x.id === cid);
    setF({ ...f, category_id: cid, sell_by: c?.sell_by ?? f.sell_by, counts_to_limit: c?.counts_to_limit ?? f.counts_to_limit });
  }
  function addCode(code: string) {
    const c = code.trim();
    if (c.length < 4) return;
    setNewCodes((list) => (list.includes(c) ? list : [...list, c]));
    setCodeInput("");
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    const first = isNew ? readFirstStock(stock, f.sell_by, toCents(f.price || "0")) : { stock: null };
    if (first.error) return setError(first.error);
    setBusy(true);
    const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
    const payload = {
      category_id: f.category_id, name: f.name, brand: f.brand, strain: f.strain, strain_type: f.strain_type, thc_pct: num(f.thc_pct), cbd_pct: num(f.cbd_pct),
      size_label: f.size_label, sell_by: f.sell_by, price_cents: toCents(f.price || "0"), counts_to_limit: f.counts_to_limit,
      grams_per_unit: f.sell_by === "unit" ? num(f.grams_per_unit) : null, low_stock_at: num(f.low_stock_at), description: f.description,
    };
    // A new product and its first stock (if any) are saved together or not at all, and only once when the connection drops.
    const { data, error: err } = isNew
      ? await rpcOnce(ref, "add_product_with_stock", { p_shop_id: shopId || null, p: payload, p_codes: newCodes, p_stock: first.stock })
      : await supabase.rpc("save_product", { p_id: id, p: payload, p_codes: newCodes });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    const saved = data as Product;
    let photoError = "";
    if (photo !== undefined) {
      setBusy(true);
      try {
        const org = saved.organisation_id ?? (await supabase.rpc("my_org_id")).data as string;
        await saveProductPhoto(org, saved.id, photo, product?.image_path ?? null);
        setPhoto(undefined);
      } catch (e2) { photoError = `Product saved, but the photo didn't upload: ${friendlyError(e2)}`; }
      setBusy(false);
    }
    if (isNew && !first.stock && new URLSearchParams(window.location.search).get("receive")) { nav(`/stock?receive=${saved.id}`, { replace: true }); return; }
    if (isNew) { setEditing(false); nav(`/products/${saved.id}`, { replace: true }); if (photoError) setError(photoError); else flash(first.stock ? "Product added and in stock" : "Product added"); return; }
    if (photoError) setError(photoError); else flash("Saved");
    setEditing(false);
    await load();
  }

  async function archive(on: boolean) {
    if (on && !confirm("Archive this product? It disappears from the till but its history stays.")) return;
    const { error: err } = await supabase.rpc("archive_product", { p_id: id, p_archived: on });
    if (err) return setError(friendlyError(err));
    flash(on ? "Product archived" : "Product restored");
    await load();
  }

  async function printLabel() {
    const code = codes.find((c) => c.kind === "label")?.code;
    if (!code || !product) return;
    try {
      if (await printLabelHw(hw, { name: product.name, meta: [cat?.name, product.size_label].filter(Boolean).join(" · "), price: `${money(product.price_cents)} ${per(product.sell_by)}`, code })) { flash("Label sent to the label printer"); return; }
    } catch (e) { setError(`Label printer: ${(e as Error).message}. Using the print window instead.`); }
    setLabel(await (await import("qrcode")).default.toDataURL(code, { margin: 1, width: 360, color: { dark: "#061418", light: "#ffffff" } }));
    setTimeout(() => window.print(), 300);
  }

  const shopName = shops.find((s) => s.id === shopId)?.name ?? "";
  const stockValue = batches.reduce((sum, b) => sum + b.on_hand * b.cost_cents, 0);
  const latestCost = batches[0]?.cost_cents;
  const margin = latestCost !== undefined && product ? ((product.price_cents / (1 + product.vat_rate / 100) - latestCost) / (product.price_cents / (1 + product.vat_rate / 100))) * 100 : null;

  if (!isNew && !product) return error ? <div className="error">{error}</div> : <div className="muted">Loading product…</div>;

  return (
    <>
      <Link to="/products" className="small muted back">← Products</Link>
      {!isNew && product && (
        <div className="profile-head">
          <ProductThumb path={product.image_path ?? (product.market_photo ? `market:${product.market_photo}` : null)} icon={cat?.icon ?? "box"} size="xl" />
          <div>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <h1>{product.name}</h1>
              {product.strain_type && <span className={`badge strain ${product.strain_type}`}>{STRAIN_LABEL[product.strain_type]}</span>}
              {product.archived_at && <span className="badge off">Archived</span>}
            </div>
            <div className="muted" style={{ marginTop: 6 }}>{[cat?.name, product.size_label, product.brand, product.strain].filter(Boolean).join(" · ")}</div>
          </div>
        </div>
      )}
      {isNew && <div><div className="eyebrow">Products</div><h1 style={{ marginTop: 8 }}>Add a product</h1></div>}
      {error && <div className="error" role="alert">{error}</div>}

      {!isNew && product && !editing && (
        <div className="grid tiles">
          <div className="card tile price-tile">
            <div className="small muted">Selling price {product.sell_by === "gram" ? "per gram" : "each"}</div>
            <div className="figure"><span className="cur">R</span>{(product.price_cents / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}<span className="per">{product.sell_by === "gram" ? "/ g" : "each"}</span></div>
            <div className="price-sub"><span>incl. VAT</span><span>excl. VAT <b>{money(Math.round(product.price_cents / (1 + product.vat_rate / 100)))}</b></span><span>VAT {product.vat_rate}%</span></div>
          </div>
          <div className="card tile"><div className="small muted">In stock · {shopName}</div><div className="figure" style={{ color: onHand !== null && onHand <= 0 ? "var(--danger)" : undefined }}>{onHand === null ? "–" : qty(onHand, product.sell_by)}</div></div>
          {lead && <div className="card tile"><div className="small muted">Stock value at cost</div><div className="figure">{money(Math.round(stockValue))}</div></div>}
          {lead && margin !== null && <div className="card tile"><div className="small muted">Margin on latest delivery (ex VAT)</div><div className="figure" style={{ color: margin < 20 ? "var(--warning)" : undefined }}>{margin.toFixed(0)}%</div></div>}
        </div>
      )}

      {editing ? (
        <form className="card form" onSubmit={save}>
          <ProductPhotoPicker path={product?.image_path ?? null} pending={photo} onChange={setPhoto} />
          <div className="field"><label>Category</label>
            <div className="chips wrap">
              {cats.map((c) => (
                <button type="button" key={c.id} role="tab" aria-selected={f.category_id === c.id} onClick={() => chooseCategory(c.id)}>
                  <CategoryIcon icon={c.icon} size={18} />{c.name}
                </button>
              ))}
            </div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="nm">Product name</label><input id="nm" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} placeholder="e.g. Durban Poison" /></div>
            <div className="field"><label htmlFor="br">Brand or grower (optional)</label><input id="br" className="input" value={f.brand} onChange={(e) => setF({ ...f, brand: e.target.value })} /></div>
            <div className="field"><label htmlFor="sz">Size (optional)</label><input id="sz" className="input" value={f.size_label} onChange={(e) => setF({ ...f, size_label: e.target.value })} placeholder="1 ml, 10 mg, king size…" /></div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="st">Strain (optional)</label><input id="st" className="input" value={f.strain} onChange={(e) => setF({ ...f, strain: e.target.value })} /></div>
            <div className="field"><label htmlFor="ty">Type</label>
              <select id="ty" className="input" value={f.strain_type} onChange={(e) => setF({ ...f, strain_type: e.target.value })}>
                <option value="">Not applicable</option><option value="indica">Indica</option><option value="sativa">Sativa</option><option value="hybrid">Hybrid</option><option value="cbd">CBD</option>
              </select></div>
            <div className="field"><label htmlFor="thc">THC %</label><input id="thc" className="input mono" inputMode="decimal" value={f.thc_pct} onChange={(e) => setF({ ...f, thc_pct: e.target.value.replace(/[^0-9.]/g, "") })} /></div>
            <div className="field"><label htmlFor="cbd">CBD %</label><input id="cbd" className="input mono" inputMode="decimal" value={f.cbd_pct} onChange={(e) => setF({ ...f, cbd_pct: e.target.value.replace(/[^0-9.]/g, "") })} /></div>
          </div>
          <div className="form-row">
            <div className="field"><label>Sold by</label>
              <div className="segmented" role="radiogroup" aria-label="Sold by">
                {(["gram", "unit"] as const).map((s) => (
                  <button type="button" key={s} role="radio" aria-checked={f.sell_by === s} onClick={() => setF({ ...f, sell_by: s })}>{s === "gram" ? "Weight (grams)" : "Unit"}</button>
                ))}
              </div></div>
            <div className="field"><label htmlFor="pr">Price {f.sell_by === "gram" ? "per gram" : "each"} (R, incl. VAT)</label>
              <input id="pr" className="input mono" inputMode="decimal" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/[^0-9.,]/g, "") })} required /></div>
            <div className="field"><label htmlFor="ls">Low-stock alert at ({f.sell_by === "gram" ? "g" : "units"})</label>
              <input id="ls" className="input mono" inputMode="decimal" value={f.low_stock_at} onChange={(e) => setF({ ...f, low_stock_at: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="Off" /></div>
          </div>
          <label className="check"><input type="checkbox" checked={f.counts_to_limit} onChange={(e) => setF({ ...f, counts_to_limit: e.target.checked })} /> Counts towards a member's gram limit (when limits are switched on)</label>
          {f.counts_to_limit && f.sell_by === "unit" && (
            <div className="field" style={{ maxWidth: 280 }}><label htmlFor="gpu">Grams per unit</label><input id="gpu" className="input mono" inputMode="decimal" value={f.grams_per_unit} onChange={(e) => setF({ ...f, grams_per_unit: e.target.value.replace(/[^0-9.]/g, "") })} placeholder="e.g. 1 for a 1 g pre-roll" /></div>
          )}
          <div className="field"><label>Barcodes and QR codes</label>
            <div className="row" style={{ flexWrap: "wrap" }}>
              <input className="input mono" style={{ maxWidth: 320 }} value={codeInput} onChange={(e) => setCodeInput(e.target.value)} placeholder="Type or scan a code"
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCode(codeInput); } }} aria-label="Barcode" />
              <button type="button" className="btn" onClick={() => addCode(codeInput)} disabled={codeInput.trim().length < 4}>Add</button>
              <button type="button" className="btn" onClick={() => setScan(true)}>Scan with camera</button>
            </div>
            <div className="codes">
              {newCodes.map((c) => <span key={c} className="code mono">{c}<button type="button" aria-label={`Remove ${c}`} onClick={() => setNewCodes(newCodes.filter((x) => x !== c))}>×</button></span>)}
              {newCodes.length === 0 && <span className="small muted">No barcode? No problem: every product gets its own CannaPOS QR label to print.</span>}
            </div>
          </div>
          <div className="field"><label htmlFor="ds">Description (optional)</label><textarea id="ds" className="input" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
          {isNew && <FirstStock value={stock} onChange={(patch) => setStock((x) => ({ ...x, ...patch }))} sellBy={f.sell_by} shops={shops} shopId={shopId} onShop={canSwitch ? setShopId : undefined} />}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row">
            <button className="btn primary" disabled={busy}>{busy ? "Saving…" : isNew ? "Add product" : "Save changes"}</button>
            {isNew ? <Link className="btn ghost" style={{ marginLeft: "auto" }} to="/products">Cancel</Link> : <button type="button" className="btn ghost" style={{ marginLeft: "auto" }} onClick={() => { setEditing(false); void load(); }}>Cancel</button>}
          </div>
        </form>
      ) : product && (
        <div className="row" style={{ flexWrap: "wrap" }}>
          {lead && <button className="btn primary" onClick={() => setReceive(true)} disabled={!!product.archived_at}>Receive stock</button>}
          {lead && <button className="btn" onClick={() => setEditing(true)}>Edit product</button>}
          <button className="btn" onClick={() => void printLabel()}>Print QR label</button>
          {lead && <button className="btn ghost" style={{ marginLeft: "auto" }} onClick={() => void archive(!product.archived_at)}>{product.archived_at ? "Restore" : "Archive"}</button>}
        </div>
      )}

      {!isNew && product && !editing && (
        <div className="profile-grid">
          <div className="card">
            <h3>Details</h3>
            <dl className="facts">
              <dt>Category</dt><dd>{cat?.name}</dd>
              <dt>Sold by</dt><dd>{product.sell_by === "gram" ? "Weight, weighed at the counter" : "Unit"}</dd>
              {(product.thc_pct !== null || product.cbd_pct !== null) && <><dt>Potency</dt><dd className="mono">{product.thc_pct !== null && `THC ${product.thc_pct}%  `}{product.cbd_pct !== null && `CBD ${product.cbd_pct}%`}</dd></>}
              <dt>VAT</dt><dd>{product.vat_rate}% included</dd>
              <dt>Member limit</dt><dd>{product.counts_to_limit ? `Counts${product.grams_per_unit ? ` (${product.grams_per_unit} g per unit)` : ""}` : "Doesn't count"}</dd>
              <dt>Low-stock alert</dt><dd>{product.low_stock_at !== null ? qty(product.low_stock_at, product.sell_by) : "Off"}</dd>
              <dt>Codes</dt><dd>{codes.map((c) => <span key={c.id} className="code mono">{c.code}<small>{c.kind === "label" ? "label" : c.kind}</small></span>)}</dd>
              {product.description && <><dt>About</dt><dd>{product.description}</dd></>}
            </dl>
          </div>
          <div className="card label-preview">
            <h3>QR label</h3>
            <p className="small muted" style={{ marginTop: 4 }}>Stick it on the jar, shelf or packet. Scanning it at the till finds this product.</p>
            <button className="btn small" onClick={() => void printLabel()}>Print label</button>
          </div>
        </div>
      )}

      {lead && !isNew && product && !editing && (
        <div className="card table-wrap">
          <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
            <h3>Deliveries at {shopName}</h3>
            <span className="small muted">Newest first · cost prices are only visible to managers and owners</span>
          </div>
          {batches.length === 0 ? <div className="empty">No stock received yet. Tap “Receive stock” when a delivery arrives.</div> : (
            <table>
              <thead><tr><th>Date</th><th>Supplier</th><th>Received</th><th>Left</th><th>Cost {per(product.sell_by)}</th><th>Expiry</th><th /></tr></thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.id} style={{ opacity: b.on_hand <= 0 ? 0.55 : 1 }}>
                    <td><b>{fmtDate(b.received_at)}</b>{b.received_by_name && <div className="small muted">{b.received_by_name}</div>}</td>
                    <td>{b.supplier_name}</td>
                    <td className="mono">{qty(b.received_qty, product.sell_by)}</td>
                    <td className="mono"><b>{qty(b.on_hand, product.sell_by)}</b></td>
                    <td className="mono">{money(b.cost_cents)}</td>
                    <td>{b.expiry_date ? <span className={new Date(b.expiry_date) < new Date(Date.now() + 30 * 864e5) ? "offline" : ""}>{fmtDate(b.expiry_date)}</span> : <span className="muted">–</span>}</td>
                    <td style={{ textAlign: "right" }}><button className="btn small" onClick={() => setAdjust(b)}>Count or adjust</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {label && product && (
        <div id="print-label" aria-hidden>
          <img src={label} alt="" />
          <div className="pl-name">{product.name}</div>
          <div className="pl-meta">{[cat?.name, product.size_label].filter(Boolean).join(" · ")}</div>
          <div className="pl-price">{money(product.price_cents)} {per(product.sell_by)}</div>
          <div className="pl-code">{codes.find((c) => c.kind === "label")?.code}</div>
        </div>
      )}
      {scan && <Scanner barcodes title="Scan the product's code" hint="Point the camera at the barcode or QR code on the packaging." onResult={(t) => { setScan(false); addCode(t); }} onClose={() => setScan(false)} />}
      {receive && product && <ReceiveDelivery shopId={shopId} product={{ id: product.id, name: product.name, sell_by: product.sell_by }} onClose={() => setReceive(false)} onDone={(m) => { setReceive(false); flash(m); void loadStock(); void load(); }} />}
      {adjust && product && <AdjustStock batch={adjust} sellBy={product.sell_by} onClose={() => setAdjust(null)} onDone={(m) => { setAdjust(null); flash(m); void loadStock(); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

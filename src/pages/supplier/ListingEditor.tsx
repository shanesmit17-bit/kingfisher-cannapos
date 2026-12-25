import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import Icon from "../../components/Icon";
import CameraCapture from "../../components/CameraCapture";
import { Card, Toggle } from "../../components/Controls";
import { useAuth } from "../../lib/auth";
import { supabase, friendlyError } from "../../lib/supabase";
import { money, toCents } from "../../lib/products";
import { GROW, MARKET_CATEGORIES, marketPhoto, removeMarketPhotos, uploadMarketPhoto, type Listing } from "../../lib/market";

const EMPTY = {
  category: "Flower", name: "", brand: "", strain: "", strain_type: "", thc_pct: "", cbd_pct: "", size_label: "", grams_per_unit: "",
  grow_method: "", lab_tested: false, harvest_date: "", batch_no: "", description: "", price: "", min_qty: "1", step_qty: "1", qty_available: "", lead_days: "",
};
type Form = typeof EMPTY;

// Add or edit a listing: photos (up to 8, the first is the cover), product info and extra details, price and stock.
export default function ListingEditor() {
  const { id } = useParams();
  const nav = useNavigate();
  const { state } = useAuth();
  const supplierId = state.status === "supplier" ? state.supplier.supplier_id : "";
  const [f, setF] = useState<Form>(EMPTY);
  const [photos, setPhotos] = useState<string[]>([]);
  const [details, setDetails] = useState<{ label: string; value: string }[]>([]);
  const [loaded, setLoaded] = useState(!id);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const added = useRef<string[]>([]);   // photos uploaded in this visit (cleaned up if the listing isn't saved)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((p) => ({ ...p, [k]: v }));
  const cat = MARKET_CATEGORIES.find((c) => c.name === f.category) ?? MARKET_CATEGORIES[0]!;
  const byGram = cat.sell_by === "gram";

  useEffect(() => {
    if (!id) return;
    void supabase.rpc("supplier_listing", { p_id: id }).then(({ data, error: err }) => {
      if (err) { setError(friendlyError(err)); return; }
      const l = data as Listing;
      const s = (v: unknown) => (v === null || v === undefined ? "" : String(v));
      setF({ category: l.category, name: l.name, brand: s(l.brand), strain: s(l.strain), strain_type: s(l.strain_type), thc_pct: s(l.thc_pct), cbd_pct: s(l.cbd_pct),
        size_label: s(l.size_label), grams_per_unit: s(l.grams_per_unit), grow_method: s(l.grow_method), lab_tested: l.lab_tested, harvest_date: s(l.harvest_date),
        batch_no: s(l.batch_no), description: s(l.description), price: (l.price_cents / 100).toFixed(2), min_qty: s(Number(l.min_qty)), step_qty: s(Number(l.step_qty)),
        qty_available: s(Number(l.qty_available)), lead_days: s(l.lead_days) });
      setPhotos(l.photos); setDetails(l.details ?? []); setLoaded(true);
    });
  }, [id]);
  useEffect(() => () => { if (added.current.length) void removeMarketPhotos(added.current); }, []);

  async function addFiles(files: (Blob | undefined)[]) {
    if (fileRef.current) fileRef.current.value = "";
    const list = files.filter(Boolean).slice(0, 8 - photos.length) as Blob[];
    if (!list.length) return;
    setError(""); setUploading(list.length);
    for (const file of list) {
      try {
        const path = await uploadMarketPhoto(supplierId, file);
        added.current.push(path);
        setPhotos((p) => [...p, path].slice(0, 8));
      } catch (e) { setError(friendlyError(e)); }
      setUploading((n) => n - 1);
    }
  }
  const move = (i: number, d: number) => setPhotos((p) => { const n = [...p]; const j = i + d; if (j < 0 || j >= n.length) return p; [n[i], n[j]] = [n[j]!, n[i]!]; return n; });
  const drop = (i: number) => setPhotos((p) => p.filter((_, k) => k !== i));

  async function save(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (!photos.length && !confirm("No photos yet. Listings with photos sell much better. Save without one?")) return;
    setBusy(true);
    const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));
    const { data, error: err } = await supabase.rpc("save_listing", { p: {
      id: id ?? null, category: f.category, name: f.name, brand: f.brand, strain: f.strain, strain_type: f.strain_type, thc_pct: num(f.thc_pct), cbd_pct: num(f.cbd_pct),
      size_label: f.size_label, grams_per_unit: num(f.grams_per_unit), grow_method: f.grow_method, lab_tested: f.lab_tested, harvest_date: f.harvest_date || null,
      batch_no: f.batch_no, description: f.description, details, photos, price_cents: toCents(f.price || "0"),
      min_qty: num(f.min_qty) ?? 1, step_qty: num(f.step_qty) ?? 1, qty_available: num(f.qty_available) ?? 0, lead_days: num(f.lead_days),
    } });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    // Keep what's saved; delete photos that were taken off the listing in this visit.
    const kept = new Set((data as Listing).photos);
    void removeMarketPhotos(added.current.filter((p) => !kept.has(p)));
    added.current = [];
    nav("/supplier/listings");
  }

  if (!loaded) return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
  const cover = marketPhoto(photos[0]);
  const priceCents = toCents(f.price || "0");
  const saveLabel = id ? "Save changes" : "Publish listing";
  return (
    <form onSubmit={save}>
      <div className="ph">
        <div><Link to="/supplier/listings" className="small muted back">← My listings</Link><h1>{id ? f.name || "Edit listing" : "Add a listing"}</h1>
          <p>Clear photos and honest details sell. Shops see exactly this.</p></div>
        <div className="ph-actions"><button className="btn primary" disabled={busy || uploading > 0}>{busy ? "Saving…" : saveLabel}</button></div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <div className="le-grid">
        <div className="le-main">
          <Card icon="image" title="Photos" sub="Up to 8. The first one is the cover shops see in the market.">
            <div className="le-photos">
              {photos.map((p, i) => (
                <div key={p} className={`le-ph${i === 0 ? " cover" : ""}`}>
                  <img src={marketPhoto(p) ?? ""} alt={`Photo ${i + 1}`} />
                  {i === 0 && <span className="le-cover">Cover</span>}
                  <div className="le-ph-act">
                    <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move left">‹</button>
                    <button type="button" onClick={() => drop(i)} aria-label="Remove photo">✕</button>
                    <button type="button" onClick={() => move(i, 1)} disabled={i === photos.length - 1} aria-label="Move right">›</button>
                  </div>
                </div>
              ))}
              {Array.from({ length: uploading }).map((_, i) => <div key={`u${i}`} className="le-ph loading"><span>Uploading…</span></div>)}
              {photos.length + uploading < 8 && (
                <div className="le-add">
                  <button type="button" onClick={() => fileRef.current?.click()}><Icon name="arrowup" size={20} /><span>Upload photos</span></button>
                  <button type="button" onClick={() => setCamera(true)}><Icon name="image" size={20} /><span>Take a photo</span></button>
                </div>
              )}
              <input ref={fileRef} type="file" accept="image/*" multiple hidden onChange={(e) => void addFiles(Array.from(e.target.files ?? []))} />
            </div>
          </Card>

          <Card icon="products" title="Product" sub="What it is and how shops should find it.">
            <div className="form-row">
              <div className="field"><label htmlFor="le-cat">Category</label>
                <select id="le-cat" className="input" value={f.category} onChange={(e) => set("category", e.target.value)}>
                  {["Cannabis", "Infused", "Vape", "Grow", "Gear"].map((g) => <optgroup key={g} label={g}>{MARKET_CATEGORIES.filter((c) => c.grp === g).map((c) => <option key={c.name}>{c.name}</option>)}</optgroup>)}
                </select></div>
              <div className="field"><label htmlFor="le-name">Product name</label><input id="le-name" className="input" required minLength={2} maxLength={80} value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Gelato #41" /></div>
              <div className="field"><label htmlFor="le-brand">Brand</label><input id="le-brand" className="input" maxLength={80} value={f.brand} onChange={(e) => set("brand", e.target.value)} placeholder="Your brand (optional)" /></div>
              <div className="field"><label htmlFor="le-size">Size or pack</label><input id="le-size" className="input" maxLength={30} value={f.size_label} onChange={(e) => set("size_label", e.target.value)} placeholder={byGram ? "e.g. Sold loose" : "e.g. 10 mg × 10, 1 ml"} /></div>
              {cat.grp !== "Gear" && <>
                <div className="field"><label htmlFor="le-strain">Strain</label><input id="le-strain" className="input" maxLength={80} value={f.strain} onChange={(e) => set("strain", e.target.value)} /></div>
                <div className="field"><label htmlFor="le-type">Type</label>
                  <select id="le-type" className="input" value={f.strain_type} onChange={(e) => set("strain_type", e.target.value)}>
                    <option value="">–</option><option value="indica">Indica</option><option value="sativa">Sativa</option><option value="hybrid">Hybrid</option><option value="cbd">CBD</option></select></div>
                <div className="field"><label htmlFor="le-thc">THC %</label><input id="le-thc" className="input mono" inputMode="decimal" value={f.thc_pct} onChange={(e) => set("thc_pct", e.target.value)} /></div>
                <div className="field"><label htmlFor="le-cbd">CBD %</label><input id="le-cbd" className="input mono" inputMode="decimal" value={f.cbd_pct} onChange={(e) => set("cbd_pct", e.target.value)} /></div>
                <div className="field"><label htmlFor="le-grow">Grown</label>
                  <select id="le-grow" className="input" value={f.grow_method} onChange={(e) => set("grow_method", e.target.value)}><option value="">–</option>{Object.entries(GROW).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></div>
                <div className="field"><label htmlFor="le-harv">Harvest or made on</label><input id="le-harv" className="input" type="date" value={f.harvest_date} onChange={(e) => set("harvest_date", e.target.value)} /></div>
                <div className="field"><label htmlFor="le-batch">Batch number</label><input id="le-batch" className="input mono" maxLength={40} value={f.batch_no} onChange={(e) => set("batch_no", e.target.value)} /></div>
              </>}
              {!byGram && cat.lim && <div className="field"><label htmlFor="le-gpu">Grams of cannabis per item</label><input id="le-gpu" className="input mono" inputMode="decimal" required value={f.grams_per_unit} onChange={(e) => set("grams_per_unit", e.target.value)} placeholder="e.g. 1" /></div>}
            </div>
            {cat.grp !== "Gear" && <div style={{ marginTop: 12 }}><Toggle label="Lab tested" hint="You have a certificate of analysis (COA) for this batch" value={f.lab_tested} onChange={(v) => set("lab_tested", v)} /></div>}
            <div className="field" style={{ marginTop: 12 }}><label htmlFor="le-desc">Description</label>
              <textarea id="le-desc" className="input" rows={5} maxLength={3000} value={f.description} onChange={(e) => set("description", e.target.value)} placeholder="Look, smell, effect, how it's grown or made, what makes it special." /></div>
          </Card>

          <Card icon="log" title="More details" sub="Anything else shops ask about: terpenes, ingredients, flavour, packaging, storage.">
            <div className="le-details">
              {details.map((d, i) => (
                <div key={i} className="le-det">
                  <input className="input" placeholder="e.g. Terpenes" maxLength={40} value={d.label} onChange={(e) => setDetails((x) => x.map((y, k) => (k === i ? { ...y, label: e.target.value } : y)))} aria-label="Detail name" />
                  <input className="input" placeholder="e.g. Limonene, myrcene" maxLength={200} value={d.value} onChange={(e) => setDetails((x) => x.map((y, k) => (k === i ? { ...y, value: e.target.value } : y)))} aria-label="Detail" />
                  <button type="button" className="btn small ghost" onClick={() => setDetails((x) => x.filter((_, k) => k !== i))} aria-label="Remove detail">✕</button>
                </div>
              ))}
              {details.length < 12 && <button type="button" className="btn small" onClick={() => setDetails((x) => [...x, { label: "", value: "" }])}><Icon name="plus" size={15} />Add a detail</button>}
            </div>
          </Card>
        </div>

        <div className="le-side">
          <Card icon="cash" title="Price and stock" sub={byGram ? "Priced and ordered per gram." : "Priced and ordered per unit."}>
            <div className="form-row one">
              <div className="field"><label htmlFor="le-price">Your price {byGram ? "per gram" : "each"} (R)</label><input id="le-price" className="input mono" inputMode="decimal" required value={f.price} onChange={(e) => set("price", e.target.value)} placeholder="0.00" /></div>
              <div className="field"><label htmlFor="le-qty">How much you have ({byGram ? "grams" : "units"})</label><input id="le-qty" className="input mono" inputMode="decimal" value={f.qty_available} onChange={(e) => set("qty_available", e.target.value)} /></div>
              <div className="field"><label htmlFor="le-min">Smallest order</label><input id="le-min" className="input mono" inputMode="decimal" value={f.min_qty} onChange={(e) => set("min_qty", e.target.value)} /></div>
              <div className="field"><label htmlFor="le-step">Then in steps of</label><input id="le-step" className="input mono" inputMode="decimal" value={f.step_qty} onChange={(e) => set("step_qty", e.target.value)} /></div>
              <div className="field"><label htmlFor="le-lead">Ready in (days)</label><input id="le-lead" className="input mono" inputMode="numeric" value={f.lead_days} onChange={(e) => set("lead_days", e.target.value)} placeholder="Your usual" /></div>
            </div>
          </Card>
          <div className="le-preview">
            <small>How shops see it</small>
            <div className="mk-card preview">
              <div className="mk-photo">{cover ? <img src={cover} alt="" /> : <span><Icon name="image" size={30} /></span>}</div>
              <div className="mk-body">
                <small>{f.category}{f.strain_type ? ` · ${f.strain_type[0]!.toUpperCase()}${f.strain_type.slice(1)}` : ""}{f.thc_pct ? ` · THC ${f.thc_pct}%` : ""}</small>
                <b className="mk-name">{f.name || "Product name"}</b>
                <div className="mk-price"><b>{money(priceCents)}</b><span>{byGram ? "/g" : "each"}</span></div>
                <span className="mk-sup">{state.status === "supplier" ? state.supplier.trading_name : ""}</span>
              </div>
            </div>
          </div>
        </div>
      </div>
      {camera && <CameraCapture facing="environment" guide="product" maxSide={1280} onCapture={(b) => { setCamera(false); void addFiles([b]); }} onClose={() => setCamera(false)} onFallback={() => { setCamera(false); fileRef.current?.click(); }} />}
      <div className="ph-actions bottom"><button className="btn primary" disabled={busy || uploading > 0}>{busy ? "Saving…" : saveLabel}</button></div>
    </form>
  );
}

import { useEffect, useRef, useState } from "react";
import Icon from "../../components/Icon";
import { Card, Toggle } from "../../components/Controls";
import { useAuth } from "../../lib/auth";
import { supabase, friendlyError } from "../../lib/supabase";
import { money, toCents } from "../../lib/products";
import { BUSINESS_TYPES, DOC_KINDS, MARKET_CATEGORIES, marketPhoto, openSupplierDoc, PROVINCES, uploadMarketPhoto, uploadSupplierDoc } from "../../lib/market";

interface Profile {
  trading_name: string; legal_name: string | null; business_type: string | null; reg_no: string | null; vat_no: string | null; about: string | null; logo_path: string | null;
  contact_name: string; email: string; phone: string | null; whatsapp: string | null; website: string | null; instagram: string | null;
  province: string | null; city: string | null; address: string | null; collection: boolean; delivers_to: string[]; delivery_note: string | null;
  supply_types: string[]; min_order_cents: number; lead_days: number; payment_terms: string | null; verified: boolean;
}
interface Doc { id: string; kind: string; file_path: string; file_name: string; status: "pending" | "approved" | "rejected"; note: string | null; uploaded_at: string }
const TEXT: [keyof Profile, string, string][] = [
  ["trading_name", "Trading name", ""], ["legal_name", "Registered name", "e.g. Highveld Farms (Pty) Ltd"], ["reg_no", "CIPC number", "2024/123456/07"], ["vat_no", "VAT number", "4xxxxxxxxx"],
  ["contact_name", "Contact person", ""], ["phone", "Phone", "082 555 1234"], ["whatsapp", "WhatsApp", "082 555 1234"], ["website", "Website", "yourfarm.co.za"], ["instagram", "Instagram", "@yourfarm"],
];

export default function SupplierProfile() {
  const { state, refresh } = useAuth();
  const supplierId = state.status === "supplier" ? state.supplier.supplier_id : "";
  const owner = state.status === "supplier" && state.supplier.role === "owner";
  const [p, setP] = useState<Profile | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [minOrder, setMinOrder] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [docKind, setDocKind] = useState("cipc");
  const logoRef = useRef<HTMLInputElement>(null);
  const docRef = useRef<HTMLInputElement>(null);

  const take = (d: { supplier: Profile; documents: Doc[] }) => { setP(d.supplier); setDocs(d.documents); setMinOrder(d.supplier.min_order_cents ? (d.supplier.min_order_cents / 100).toFixed(2) : ""); };
  useEffect(() => { void supabase.rpc("supplier_home").then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else take(data as { supplier: Profile; documents: Doc[] }); }); }, []);
  useEffect(() => { if (p && location.hash === "#documents") document.getElementById("documents")?.scrollIntoView({ behavior: "smooth" }); }, [p]);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setP((x) => (x ? { ...x, [k]: v } : x));

  async function save(extra: Partial<Profile> = {}) {
    if (!p) return;
    setBusy(true); setError(""); setMsg("");
    const { data, error: err } = await supabase.rpc("supplier_save_profile", { p: { ...p, ...extra, min_order_cents: toCents(minOrder || "0") } });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    take(data as { supplier: Profile; documents: Doc[] });
    setMsg("Saved."); void refresh();
  }
  async function logo(file: File | undefined) {
    if (logoRef.current) logoRef.current.value = "";
    if (!file) return;
    try { const path = await uploadMarketPhoto(supplierId, file); await save({ logo_path: path }); } catch (e) { setError(friendlyError(e)); }
  }
  async function doc(file: File | undefined) {
    if (docRef.current) docRef.current.value = "";
    if (!file) return;
    setBusy(true); setError("");
    try {
      await uploadSupplierDoc(supplierId, docKind, file);
      const { data } = await supabase.rpc("supplier_home");
      if (data) take(data as { supplier: Profile; documents: Doc[] });
      setMsg("Document added. KingFisher checks it, usually within a few working days.");
    } catch (e) { setError(friendlyError(e)); }
    setBusy(false);
  }

  if (!p) return error ? <div className="error">{error}</div> : <p className="muted">Loading…</p>;
  const toggle = (arr: string[], v: string) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
  const logoUrl = marketPhoto(p.logo_path);
  return (
    <>
      <div className="ph">
        <div><h1>Business profile</h1><p>Shops see this on your supplier page. A full profile gets more orders.</p></div>
        {owner && <div className="ph-actions"><button className="btn primary" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save profile"}</button></div>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {msg && <div className="notice" role="status">{msg}</div>}
      <fieldset disabled={!owner} className="bs-grid sp-grid2">
        <Card icon="supplier" title="Your business" sub="Who you are and how shops reach you.">
          <div className="sp-logo">
            <div className="sp-logo-img">{logoUrl ? <img src={logoUrl} alt="Logo" /> : <Icon name="image" size={26} />}</div>
            <div><button type="button" className="btn small" onClick={() => logoRef.current?.click()}>{logoUrl ? "Change logo" : "Add your logo"}</button><small className="muted"> Square works best.</small></div>
            <input ref={logoRef} type="file" accept="image/*" hidden onChange={(e) => void logo(e.target.files?.[0])} />
          </div>
          <div className="form-row">
            {TEXT.map(([k, l, ph]) => <div key={k} className="field"><label htmlFor={`sp-${k}`}>{l}</label><input id={`sp-${k}`} className="input" placeholder={ph} value={(p[k] as string | null) ?? ""} onChange={(e) => set(k, e.target.value as never)} /></div>)}
            <div className="field"><label htmlFor="sp-type">Business type</label><select id="sp-type" className="input" value={p.business_type ?? ""} onChange={(e) => set("business_type", e.target.value)}><option value="">–</option>{BUSINESS_TYPES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></div>
          </div>
          <div className="field" style={{ marginTop: 12 }}><label htmlFor="sp-about">About you</label><textarea id="sp-about" className="input" rows={4} maxLength={1500} value={p.about ?? ""} onChange={(e) => set("about", e.target.value)} placeholder="How you grow or make your products, how long you've been going, what you're proud of." /></div>
        </Card>
        <Card icon="truck" title="Where you deliver" sub="Shops filter the market by province.">
          <div className="form-row">
            <div className="field"><label htmlFor="sp-prov">Your province</label><select id="sp-prov" className="input" value={p.province ?? ""} onChange={(e) => set("province", e.target.value)}><option value="">–</option>{PROVINCES.map((x) => <option key={x}>{x}</option>)}</select></div>
            <div className="field"><label htmlFor="sp-city">Town or city</label><input id="sp-city" className="input" value={p.city ?? ""} onChange={(e) => set("city", e.target.value)} /></div>
          </div>
          <div className="field" style={{ marginTop: 10 }}><label>You deliver to</label>
            <div className="chips wrap">{PROVINCES.map((x) => <button type="button" key={x} className={`chip${p.delivers_to.includes(x) ? " on" : ""}`} aria-pressed={p.delivers_to.includes(x)} onClick={() => set("delivers_to", toggle(p.delivers_to, x))}>{x}</button>)}</div></div>
          <div style={{ marginTop: 10 }}><Toggle label="Shops can collect" hint="From your address below" value={p.collection} onChange={(v) => set("collection", v)} /></div>
          <div className="form-row" style={{ marginTop: 10 }}>
            <div className="field"><label htmlFor="sp-addr">Address</label><input id="sp-addr" className="input" value={p.address ?? ""} onChange={(e) => set("address", e.target.value)} /></div>
            <div className="field"><label htmlFor="sp-dn">Delivery note</label><input id="sp-dn" className="input" maxLength={300} value={p.delivery_note ?? ""} onChange={(e) => set("delivery_note", e.target.value)} placeholder="e.g. Free delivery in Gauteng over R5,000" /></div>
          </div>
        </Card>
        <Card icon="cash" title="Trade terms" sub="Shown on every listing of yours.">
          <div className="form-row">
            <div className="field"><label htmlFor="sp-min">Minimum order (R)</label><input id="sp-min" className="input mono" inputMode="decimal" value={minOrder} onChange={(e) => setMinOrder(e.target.value)} placeholder="None" /></div>
            <div className="field"><label htmlFor="sp-lead">Usual lead time (days)</label><input id="sp-lead" className="input mono" inputMode="numeric" value={String(p.lead_days)} onChange={(e) => set("lead_days", Number(e.target.value.replace(/\D/g, "")) || 0)} /></div>
            <div className="field"><label htmlFor="sp-pay">Payment terms</label><input id="sp-pay" className="input" maxLength={200} value={p.payment_terms ?? ""} onChange={(e) => set("payment_terms", e.target.value)} placeholder="e.g. EFT before delivery, or 7 days" /></div>
          </div>
          <div className="field" style={{ marginTop: 10 }}><label>What you supply</label>
            <div className="chips wrap">{MARKET_CATEGORIES.map((c) => <button type="button" key={c.name} className={`chip${p.supply_types.includes(c.name) ? " on" : ""}`} aria-pressed={p.supply_types.includes(c.name)} onClick={() => set("supply_types", toggle(p.supply_types, c.name))}>{c.name}</button>)}</div></div>
          {p.min_order_cents > 0 && <p className="small muted" style={{ marginTop: 8 }}>Shops must order at least {money(p.min_order_cents)} from you at a time.</p>}
        </Card>
        <section className="hw-card on bs-card" id="documents">
          <header><span className="ic"><Icon name="verified" size={20} /></span><div><h3>Documents {p.verified && <span className="mk-verified sm"><Icon name="verified" size={14} />Verified</span>}</h3>
            <small>Optional. KingFisher checks them and gives you the free KingFisher Verified badge. Only KingFisher sees them, never shops.</small></div></header>
          <div className="hw-body">
            {docs.length > 0 && <ul className="sp-docs">{docs.map((d) => (
              <li key={d.id}><Icon name="doc" size={18} /><span><b>{DOC_KINDS.find((k) => k[0] === d.kind)?.[1] ?? d.kind}</b><small>{d.file_name}{d.note ? ` · ${d.note}` : ""}</small></span>
                <span className={`badge ${d.status === "approved" ? "ok" : d.status === "rejected" ? "danger" : "warn"}`}>{d.status === "approved" ? "Checked" : d.status === "rejected" ? "Not accepted" : "Being checked"}</span>
                <button type="button" className="btn small ghost" onClick={() => void openSupplierDoc(d.file_path).catch((e) => setError(friendlyError(e)))}>Open</button></li>
            ))}</ul>}
            <div className="row" style={{ gap: 8, flexWrap: "wrap", marginTop: 10 }}>
              <select className="input" style={{ maxWidth: 240 }} value={docKind} onChange={(e) => setDocKind(e.target.value)} aria-label="Document type">{DOC_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
              <button type="button" className="btn" disabled={busy} onClick={() => docRef.current?.click()}><Icon name="arrowup" size={16} />Upload (PDF or photo)</button>
              <input ref={docRef} type="file" accept="application/pdf,image/jpeg,image/png" hidden onChange={(e) => void doc(e.target.files?.[0])} />
            </div>
          </div>
        </section>
      </fieldset>
      {!owner && <p className="small muted">Only the account owner can change the profile.</p>}
    </>
  );
}

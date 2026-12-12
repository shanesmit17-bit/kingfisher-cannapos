import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Icon from "../components/Icon";
import { Tile } from "./ConsolePage";
import { money } from "../lib/products";
import { supabase, friendlyError } from "../lib/supabase";
import { BUSINESS_TYPES, DOC_KINDS, marketPhoto, openSupplierDoc, SUPPLIER_STATUS, type Listing, type Rating } from "../lib/market";

// KingFisher Console > Market suppliers (Shane only): review sign-ups, check documents, approve, verify, pause; commission.
interface Row { id: string; trading_name: string; contact_name: string; email: string; phone: string | null; province: string | null; status: string; verified: boolean; created_at: string; supply_types: string[]; linked: boolean; docs_pending: number; listings: number; orders: number; rating: Rating }
interface Data { commission_pct: number; totals: { pending: number; approved: number; verified: number; listings: number; orders_30d: number; gmv_30d_cents: number; commission_30d_cents: number }; suppliers: Row[] }
interface Doc { id: string; kind: string; file_path: string; file_name: string; status: "pending" | "approved" | "rejected"; note: string | null; uploaded_at: string }
interface Detail {
  supplier: Record<string, unknown> & { id: string; trading_name: string; status: string; verified: boolean; commission_pct: number | null; review_note: string | null; delivers_to: string[]; supply_types: string[]; rating: Rating; logo_path: string | null };
  users: { full_name: string; role: string; since: string }[]; documents: Doc[]; listings: Listing[];
}
const DOC_LABEL = Object.fromEntries(DOC_KINDS);
const BT_LABEL = Object.fromEntries(BUSINESS_TYPES);
const day = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "–");

export default function ConsoleMarketPage() {
  const [d, setD] = useState<Data | null>(null);
  const [open, setOpen] = useState<Detail | null>(null);
  const [filter, setFilter] = useState<"all" | "pending" | "approved" | "other">("all");
  const [pct, setPct] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(""), 4000); };

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc("console_market");
    if (err) return setError(friendlyError(err));
    setD(data as Data); setPct(String((data as Data).commission_pct));
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function openSupplier(id: string) {
    const { data, error: err } = await supabase.rpc("console_market_supplier", { p_id: id });
    if (err) return setError(friendlyError(err));
    setOpen(data as Detail);
  }
  async function act(action: string, p: Record<string, unknown> = {}, done?: string) {
    setError("");
    const { data, error: err } = await supabase.rpc("console_market_action", { p_id: open?.supplier.id ?? null, p_action: action, p });
    if (err) { setError(friendlyError(err)); return false; }
    if (action === "default_commission") { setD(data as Data); flash(`Default commission set to ${p.pct}%`); return true; }
    setOpen(data as Detail); void load();
    if (done) flash(done);
    return true;
  }

  if (!d) return error ? <div className="error">{error}</div> : <p className="muted">Loading the market…</p>;
  const t = d.totals;
  const rows = d.suppliers.filter((s) => filter === "all" || (filter === "other" ? !["pending", "approved"].includes(s.status) : s.status === filter));

  return (
    <>
      <div className="console-hero">
        <div>
          <div className="row" style={{ gap: 10 }}><span className="su-badge"><Icon name="crown" size={13} />Super user</span><Link className="small" to="/console">← Licences</Link></div>
          <h1 style={{ marginTop: 8 }}>KingFisher Market</h1>
          <p className="muted" style={{ marginTop: 6, maxWidth: 680 }}>Suppliers sign up at <b>/supply</b>. Check who they are, approve them to go live, and give the <b>Verified</b> badge once a document checks out.</p>
        </div>
        <a className="btn" href="/supply" target="_blank" rel="noreferrer"><Icon name="store" size={17} />Supplier sign-up page</a>
      </div>
      {toast && <div className="notice" role="status">{toast}</div>}
      {error && <div className="error" role="alert">{error}</div>}

      <div className="grid tiles console-tiles">
        <Tile label="Waiting for review" value={t.pending} sub="New supplier sign-ups" tone={t.pending ? "warn" : undefined} onClick={() => setFilter("pending")} />
        <Tile label="Live suppliers" value={t.approved} sub={`${t.verified} verified`} onClick={() => setFilter("approved")} />
        <Tile label="Products listed" value={t.listings} sub="Live on the market" />
        <Tile label="Orders · 30 days" value={t.orders_30d} sub={`${money(t.gmv_30d_cents)} accepted`} mono />
        <Tile label="Commission · 30 days" value={money(t.commission_30d_cents)} sub={`Default ${Number(d.commission_pct)}%`} mono />
      </div>

      <div className="cm-grid">
        <section className="card">
          <div className="cm-head">
            <h3>Suppliers</h3>
            <div className="seg-tabs" role="group" aria-label="Show">
              {(["all", "pending", "approved", "other"] as const).map((k) => <button key={k} aria-pressed={filter === k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{k === "all" ? "All" : k === "pending" ? "To review" : k === "approved" ? "Live" : "Declined / paused"}</button>)}
            </div>
          </div>
          {rows.length === 0 ? <p className="muted">No suppliers here yet.</p> : (
            <div className="table-wrap"><table className="table">
              <thead><tr><th>Supplier</th><th>Status</th><th>Province</th><th className="r">Live products</th><th className="r">Orders</th><th>Signed up</th></tr></thead>
              <tbody>{rows.map((s) => {
                const [label, cls] = SUPPLIER_STATUS[s.status] ?? [s.status, ""];
                return (
                  <tr key={s.id} className={`click${open?.supplier.id === s.id ? " on" : ""}`} onClick={() => void openSupplier(s.id)}>
                    <td><b>{s.trading_name}</b>{s.verified && <Icon name="verified" size={14} className="cm-ver" />}<br /><small className="muted">{s.contact_name} · {s.email}</small></td>
                    <td><span className={`badge ${cls}`}>{label}</span>{s.docs_pending > 0 && <small className="cm-docs">{s.docs_pending} doc{s.docs_pending === 1 ? "" : "s"} to check</small>}{!s.linked && <small className="cm-docs muted">Login not set up yet</small>}</td>
                    <td>{s.province ?? "–"}</td><td className="r num">{s.listings}</td><td className="r num">{s.orders}</td><td>{day(s.created_at)}</td>
                  </tr>
                );
              })}</tbody>
            </table></div>
          )}
          <form className="cm-comm" onSubmit={(e) => { e.preventDefault(); void act("default_commission", { pct: Number(pct) }); }}>
            <label htmlFor="cp">Default market commission</label>
            <div className="row" style={{ gap: 8 }}><input id="cp" className="input mono" style={{ width: 90 }} inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /><span>%</span><button className="btn small">Save</button></div>
            <small className="muted">Worked out on each accepted order for your records. Nothing is charged to suppliers yet.</small>
          </form>
        </section>

        {open ? <SupplierReview d={open} act={act} onClose={() => setOpen(null)} />
          : <aside className="card cm-empty"><Icon name="store" size={28} /><p className="muted">Pick a supplier to review their details, documents and products.</p></aside>}
      </div>
    </>
  );
}

function SupplierReview({ d, act, onClose }: { d: Detail; act: (a: string, p?: Record<string, unknown>, done?: string) => Promise<boolean>; onClose: () => void }) {
  const s = d.supplier;
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState<"" | "decline" | "suspend">("");
  const [comm, setComm] = useState(s.commission_pct == null ? "" : String(s.commission_pct));
  const [label, cls] = SUPPLIER_STATUS[s.status] ?? [s.status, ""];
  const field = (k: string) => (s[k] == null || s[k] === "" ? "–" : String(s[k]));
  const rows: [string, string][] = [
    ["Legal name", field("legal_name")], ["Business type", BT_LABEL[String(s.business_type)] ?? "–"], ["Registration no.", field("reg_no")], ["VAT no.", field("vat_no")],
    ["Contact", `${field("contact_name")} · ${field("phone")}`], ["Email", field("email")], ["WhatsApp", field("whatsapp")], ["Website", field("website")], ["Instagram", field("instagram")],
    ["Address", [s.address, s.city, s.province].filter(Boolean).join(", ") || "–"], ["Delivers to", s.delivers_to.length ? s.delivers_to.join(", ") : "Collection only"],
    ["Supplies", s.supply_types.join(", ") || "–"], ["Min. order", money(Number(s.min_order_cents ?? 0))], ["Lead time", `${field("lead_days")} days`], ["Payment terms", field("payment_terms")],
    ["Privacy consent", day(s.popia_consent_at as string | null)], ["Signed up", day(s.created_at as string)],
  ];
  return (
    <aside className="card cm-detail">
      <div className="cm-dhead">
        <div className="cm-logo">{s.logo_path ? <img src={marketPhoto(s.logo_path)!} alt="" /> : <span>{s.trading_name.slice(0, 1)}</span>}</div>
        <div><h2>{s.trading_name}</h2><span className={`badge ${cls}`}>{label}</span>{s.verified && <span className="mk-verified sm"><Icon name="verified" size={14} />Verified</span>}</div>
        <button className="btn small ghost" onClick={onClose} aria-label="Close">✕</button>
      </div>
      {s.review_note && <p className="small muted">Last note: “{s.review_note}”</p>}

      <div className="cm-actions">
        {(s.status === "pending" || s.status === "declined") && <button className="btn primary" onClick={() => void act("approve", {}, `${s.trading_name} is live on the market`)}>Approve</button>}
        {s.status === "pending" && <button className="btn ghost danger-text" onClick={() => setAsking("decline")}>Decline</button>}
        {s.status === "approved" && <button className="btn ghost danger-text" onClick={() => setAsking("suspend")}>Pause supplier</button>}
        {s.status === "suspended" && <button className="btn" onClick={() => void act("reinstate", {}, "Supplier reinstated")}>Reinstate</button>}
        {s.status === "approved" && (s.verified
          ? <button className="btn ghost" onClick={() => void act("unverify", {}, "Verified badge removed")}>Remove Verified</button>
          : <button className="btn" onClick={() => void act("verify", {}, "Verified badge given")}><Icon name="verified" size={16} />Give Verified badge</button>)}
      </div>
      {asking && (
        <form className="cm-ask" onSubmit={(e) => { e.preventDefault(); void act(asking, { note }, asking === "decline" ? "Sign-up declined" : "Supplier paused").then((ok) => { if (ok) { setAsking(""); setNote(""); } }); }}>
          <label htmlFor="cn">Reason (the supplier sees this)</label>
          <input id="cn" className="input" autoFocus required maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="row" style={{ gap: 8 }}><button className="btn danger solid" disabled={!note.trim()}>{asking === "decline" ? "Decline sign-up" : "Pause supplier"}</button><button type="button" className="btn ghost" onClick={() => setAsking("")}>Back</button></div>
        </form>
      )}

      <h4>Documents</h4>
      {d.documents.length === 0 ? <p className="small muted">No documents uploaded. Suppliers can still sell, without the Verified badge.</p> : (
        <ul className="cm-docs-list">{d.documents.map((doc) => (
          <li key={doc.id}>
            <button className="linkish" onClick={() => void openSupplierDoc(doc.file_path)}><Icon name="doc" size={16} /><span><b>{DOC_LABEL[doc.kind] ?? doc.kind}</b><small>{doc.file_name} · {day(doc.uploaded_at)}</small></span></button>
            <span className={`badge ${doc.status === "approved" ? "ok" : doc.status === "rejected" ? "danger" : "warn"}`}>{doc.status === "approved" ? "Checked" : doc.status === "rejected" ? "Rejected" : "To check"}</span>
            <span className="cm-doc-btns">
              {doc.status !== "approved" && <button className="btn small" onClick={() => void act("doc", { doc_id: doc.id, status: "approved" }, "Document marked as checked")}>OK</button>}
              {doc.status !== "rejected" && <button className="btn small ghost" onClick={() => { const n = window.prompt("Why is this document rejected? (the supplier sees this)"); if (n) void act("doc", { doc_id: doc.id, status: "rejected", note: n }); }}>Reject</button>}
            </span>
          </li>
        ))}</ul>
      )}

      <h4>Business details</h4>
      <dl className="mk-dl compact">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {s.about ? <p className="small">{String(s.about)}</p> : null}
      <p className="small muted">Logins: {d.users.length ? d.users.map((u) => `${u.full_name} (${u.role})`).join(", ") : "not set up yet (they finish it from the email link)"}</p>

      <h4>Products ({d.listings.length})</h4>
      {d.listings.length === 0 ? <p className="small muted">Nothing listed yet.</p> : (
        <ul className="cm-listings">{d.listings.slice(0, 12).map((l) => (
          <li key={l.id}>{l.photos[0] ? <img src={marketPhoto(l.photos[0])!} alt="" /> : <span className="ph"><Icon name="image" size={16} /></span>}<span><b>{l.name}</b><small>{l.category} · {money(l.price_cents)} {l.sell_by === "gram" ? "/g" : "each"} · {l.status}</small></span></li>
        ))}</ul>
      )}

      <form className="cm-comm" onSubmit={(e) => { e.preventDefault(); void act("commission", { pct: comm === "" ? null : Number(comm) }, "Commission saved"); }}>
        <label htmlFor="sc">Commission for this supplier</label>
        <div className="row" style={{ gap: 8 }}><input id="sc" className="input mono" style={{ width: 90 }} inputMode="decimal" placeholder="Default" value={comm} onChange={(e) => setComm(e.target.value)} /><span>%</span><button className="btn small">Save</button></div>
      </form>
    </aside>
  );
}

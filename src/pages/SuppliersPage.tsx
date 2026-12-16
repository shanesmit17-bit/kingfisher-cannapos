import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { formatPhone } from "../lib/members";
import { money, type Supplier } from "../lib/products";
import { fmtDay } from "../lib/orders";

interface Summary { supplier_id: string; spent_90d_cents: number; deliveries_90d: number; last_delivery: string | null; open_orders: number }

const EMPTY = { id: null as string | null, name: "", contact_name: "", phone: "", email: "", notes: "", archived: false };

export default function SuppliersPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [list, setList] = useState<Supplier[]>([]);
  const [f, setF] = useState(EMPTY);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [sum, setSum] = useState<Record<string, Summary>>({});
  const nav = useNavigate();

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.from("suppliers").select("*").order("archived_at", { nullsFirst: true }).order("name");
    if (err) setError(friendlyError(err));
    // Phase 4: only suppliers you added yourself, plus market suppliers you have ordered from before.
    const { data: po } = await supabase.from("purchase_orders").select("supplier_id").limit(5000);
    const ordered = new Set(((po ?? []) as { supplier_id: string }[]).map((x) => x.supplier_id));
    setList(((data ?? []) as (Supplier & { market_supplier_id?: string | null })[]).filter((s) => !s.market_supplier_id || ordered.has(s.id)) as Supplier[]);
    const { data: sm } = await supabase.rpc("suppliers_summary");
    setSum(Object.fromEntries(((sm ?? []) as Summary[]).map((x) => [x.supplier_id, x])));
  }, []);
  const ranked = list.filter((s) => (sum[s.id]?.spent_90d_cents ?? 0) > 0).sort((a, b) => sum[b.id]!.spent_90d_cents - sum[a.id]!.spent_90d_cents);
  const spend90 = ranked.reduce((t, s) => t + Number(sum[s.id]!.spent_90d_cents), 0);
  useEffect(() => { if (token) void load(); }, [load, token]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(""); setBusy(true);
    try {
      // Editing details keeps an archived supplier archived; only Restore brings it back.
      const { error: err } = await supabase.rpc("save_supplier", { p_id: f.id, p_name: f.name, p_contact_name: f.contact_name, p_phone: f.phone, p_email: f.email, p_notes: f.notes, p_archived: f.archived });
      if (err) return setError(friendlyError(err));
      setToast(f.id ? "Supplier saved" : "Supplier added"); setTimeout(() => setToast(""), 3000);
      setOpen(false); setF(EMPTY); await load();
    } finally { setBusy(false); }
  }

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS Stock</div>
          <h1 style={{ marginTop: 8 }}>Suppliers</h1>
          <p className="muted" style={{ marginTop: 6 }}>Who you buy from, what it costs and how fast they deliver. Tap a supplier for the full picture.</p>
        </div>
        <button className="btn ember" onClick={() => { setF(EMPTY); setOpen(true); }}>+ Add supplier</button>
      </div>
      {error && !open && <div className="error" role="alert">{error}</div>}
      {open && (
        <form className="card form" onSubmit={(e) => void save(e)}>
          <h3>{f.id ? "Edit supplier" : "New supplier"}</h3>
          <div className="form-row">
            <div className="field"><label htmlFor="sn">Business name</label><input id="sn" className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required minLength={2} /></div>
            <div className="field"><label htmlFor="sc">Contact person</label><input id="sc" className="input" value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} /></div>
            <div className="field"><label htmlFor="sp">Phone</label><input id="sp" className="input mono" inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></div>
            <div className="field"><label htmlFor="se">Email</label><input id="se" className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          </div>
          <div className="field"><label htmlFor="sno">Notes</label><textarea id="sno" className="input" rows={2} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} placeholder="Payment terms, delivery days…" /></div>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row"><button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save supplier"}</button><button type="button" className="btn ghost" style={{ marginLeft: "auto" }} disabled={busy} onClick={() => setOpen(false)}>Cancel</button></div>
        </form>
      )}
      {ranked.length > 0 && (
        <div className="top-sup">
          <div className="ts-head"><h3>Who you buy from most</h3><span>Last 90 days · {money(spend90)}</span></div>
          <div className="ts-list">
            {ranked.slice(0, 4).map((s, i) => {
              const v = Number(sum[s.id]!.spent_90d_cents);
              return (
                <Link key={s.id} to={`/suppliers/${s.id}`} className="ts-item">
                  <span className="rk">{i + 1}</span>
                  <div><b>{s.name}</b><small>{sum[s.id]!.deliveries_90d} deliveries · {Math.round((v / spend90) * 100)}% of spend</small>
                    <span className="sp-bar"><i style={{ width: `${Math.max(4, (v / Number(sum[ranked[0]!.id]!.spent_90d_cents)) * 100)}%` }} /></span></div>
                  <b className="amt">{money(v)}</b>
                </Link>
              );
            })}
          </div>
        </div>
      )}
      <div className="card table-wrap">
        {list.length === 0 ? <div className="empty"><img src="/brand/kingfisher-mark-hd.webp" alt="" />No suppliers yet. Add one here, or while receiving stock.</div> : (
          <table>
            <thead><tr><th>Supplier</th><th>Contact</th><th>Phone</th><th style={{ textAlign: "right" }}>Spent · 90 days</th><th>Last delivery</th><th /></tr></thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id} className="clickable" style={{ opacity: s.archived_at ? 0.5 : 1, cursor: "pointer" }} onClick={(e) => { if (!(e.target as HTMLElement).closest("button, a")) nav(`/suppliers/${s.id}`); }}>
                  <td><Link to={`/suppliers/${s.id}`} className="sup-link"><b>{s.name}</b></Link>{sum[s.id]?.open_orders ? <span className="pill blue" style={{ marginLeft: 8 }}>{sum[s.id]!.open_orders} open order{sum[s.id]!.open_orders === 1 ? "" : "s"}</span> : null}{s.email && <div className="small muted">{s.email}</div>}</td>
                  <td>{s.contact_name ?? "–"}</td>
                  <td className="mono">{s.phone ? formatPhone(s.phone) : "–"}</td>
                  <td className="mono" style={{ textAlign: "right" }}>{sum[s.id]?.spent_90d_cents ? money(sum[s.id]!.spent_90d_cents) : "–"}</td>
                  <td>{fmtDay(sum[s.id]?.last_delivery ?? null)}</td>
                  <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                    <button className="btn small" disabled={busy} onClick={() => { setF({ id: s.id, name: s.name, contact_name: s.contact_name ?? "", phone: s.phone ?? "", email: s.email ?? "", notes: s.notes ?? "", archived: !!s.archived_at }); setOpen(true); window.scrollTo({ top: 0, behavior: "smooth" }); }}>Edit</button>{" "}
                    <button className="btn small ghost" disabled={busy} onClick={async () => { const { error: err } = await supabase.rpc("save_supplier", { p_id: s.id, p_name: s.name, p_contact_name: s.contact_name ?? "", p_phone: s.phone ?? "", p_email: s.email ?? "", p_notes: s.notes ?? "", p_archived: !s.archived_at }); if (err) setError(friendlyError(err)); else void load(); }}>{s.archived_at ? "Restore" : "Archive"}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

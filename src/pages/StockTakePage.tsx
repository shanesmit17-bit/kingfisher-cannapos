import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { fmtTime } from "../lib/checkout";
import { money, qty, useShopChoice, type Category, type SellBy } from "../lib/products";
import ProductThumb from "../components/ProductThumb";
import Scanner from "../components/Scanner";

interface Take {
  id: string; shop_id: string; category_id: string | null; status: "counting" | "submitted" | "approved" | "cancelled"; note: string | null;
  started_by: string; started_at: string; submitted_at: string | null; closed_at: string | null;
}
interface Line {
  product_id: string; name: string; category_id: string; category_name: string; sell_by: SellBy; size_label: string | null; image_path: string | null;
  counted_qty: number | null; counted_by_name: string | null; counted_at: string | null; note: string | null;
  system_qty: number | null; on_hand_now: number | null; cost_cents: number | null; applied_delta: number | null; apply_note: string | null;
}
type Filter = "all" | "todo" | "diff";
interface Hist { take_id: string; started_by_name: string | null; submitted_by_name: string | null; submitted_at: string | null; approved_by_name: string | null; closed_at: string | null; products_counted: number; products_differing: number | null; net_difference: number | null }
const STATUS: Record<Take["status"], string> = { counting: "Counting", submitted: "Waiting for approval", approved: "Approved", cancelled: "Cancelled" };
const num = (v: number | string | null | undefined) => (v === null || v === undefined ? null : Number(v));

export default function StockTakePage() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const lead = !!me && me.role !== "budtender";
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [cats, setCats] = useState<Category[]>([]);
  const [takes, setTakes] = useState<Take[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState<Filter>("todo");
  const [q, setQ] = useState("");
  const [scope, setScope] = useState("");
  const [note, setNote] = useState("");
  const [scan, setScan] = useState(false);
  const [viewId, setViewId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});
  const gen = useRef(0);
  const [hist, setHist] = useState<Record<string, Hist>>({});

  const open = takes.find((t) => t.status === "counting" || t.status === "submitted") ?? null;
  const current = viewId ? takes.find((t) => t.id === viewId) ?? null : open;

  const loadTakes = useCallback(async () => {
    if (!shopId) return;
    const [t, c] = await Promise.all([
      supabase.from("stock_takes").select("*").eq("shop_id", shopId).order("started_at", { ascending: false }).limit(30),
      supabase.from("categories").select("*").is("archived_at", null).order("sort"),
    ]);
    if (t.error) setError(friendlyError(t.error));
    setTakes((t.data ?? []) as Take[]);
    void supabase.rpc("stock_take_history", { p_shop_id: shopId }).then(({ data: h }) => setHist(Object.fromEntries(((h ?? []) as Hist[]).map((x) => [x.take_id, x]))));
    setCats((c.data ?? []) as Category[]);
  }, [shopId]);
  useEffect(() => { void loadTakes(); }, [loadTakes]);

  const loadSheet = useCallback(async (id: string) => {
    const mine = ++gen.current;
    const { data, error: err } = await supabase.rpc("stock_take_sheet", { p_take_id: id });
    if (mine !== gen.current) return;
    if (err) return setError(friendlyError(err));
    setLines(((data ?? []) as Line[]).map((l) => ({ ...l, counted_qty: num(l.counted_qty), system_qty: num(l.system_qty), on_hand_now: num(l.on_hand_now), applied_delta: num(l.applied_delta), cost_cents: num(l.cost_cents) })));
  }, []);
  useEffect(() => {
    if (!current) { setLines([]); return; }
    void loadSheet(current.id);
    if (current.status !== "counting") return;
    const t = window.setInterval(() => void loadSheet(current.id), 20_000); // see what colleagues counted
    return () => window.clearInterval(t);
  }, [current?.id, current?.status, loadSheet]); // eslint-disable-line react-hooks/exhaustive-deps

  async function start() {
    setError(""); setMsg(""); setBusy(true);
    const { error: err } = await supabase.rpc("start_stock_take", { p_shop_id: shopId, p_category_id: scope || null, p_note: note });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setNote(""); setFilter("todo"); setViewId(null);
    await loadTakes();
  }

  async function saveCount(l: Line) {
    if (!current) return;
    const raw = (drafts[l.product_id] ?? "").trim().replace(",", ".");
    if (raw === "" && l.counted_qty === null) return;
    const v = raw === "" ? null : Number(raw);
    if (v !== null && (!Number.isFinite(v) || v < 0)) return setError(`${l.name}: enter a number of 0 or more.`);
    if (v !== null && l.sell_by === "unit" && !Number.isInteger(v)) return setError(`${l.name}: count whole units.`);
    if (v === l.counted_qty) { setDrafts((d) => { const n = { ...d }; delete n[l.product_id]; return n; }); return; }
    setError(""); setSaving((s) => ({ ...s, [l.product_id]: true }));
    const { error: err } = await supabase.rpc("count_stock_take_line", { p_take_id: current.id, p_product_id: l.product_id, p_qty: v, p_note: null });
    setSaving((s) => ({ ...s, [l.product_id]: false }));
    if (err) return setError(friendlyError(err));
    setDrafts((d) => { const n = { ...d }; delete n[l.product_id]; return n; });
    await loadSheet(current.id);
  }

  async function act(label: string, fn: () => PromiseLike<{ data?: unknown; error: unknown }>, after?: (data: unknown) => string) {
    setError(""); setMsg(""); setBusy(true);
    const { data, error: err } = await fn();
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setMsg(after ? after(data) : label);
    await loadTakes();
    if (current) await loadSheet(current.id);
  }

  async function onScan(code: string) {
    setScan(false);
    const { data } = await supabase.rpc("find_products", { p_shop_id: shopId, p_query: code.trim(), p_category_id: null });
    const hit = ((data ?? []) as { id: string; name: string; matched_code: boolean }[]).find((p) => p.matched_code);
    if (!hit || !lines.some((l) => l.product_id === hit.id)) return setError(hit ? `${hit.name} isn't part of this stock take.` : "No product with that code.");
    setFilter("all"); setQ("");
    setTimeout(() => { const el = inputs.current[hit.id]; el?.scrollIntoView({ block: "center", behavior: "smooth" }); el?.focus(); }, 50);
  }

  const counted = lines.filter((l) => l.counted_qty !== null).length;
  const diff = (l: Line) => (l.counted_qty === null || l.system_qty === null ? null : l.counted_qty - l.system_qty);
  const diffs = lines.filter((l) => (diff(l) ?? 0) !== 0);
  const valueDiff = diffs.reduce((s, l) => s + (diff(l) ?? 0) * (l.cost_cents ?? 0), 0);
  const shown = useMemo(() => lines.filter((l) => {
    if (q.trim() && !l.name.toLowerCase().includes(q.trim().toLowerCase())) return false;
    if (filter === "todo") return l.counted_qty === null;
    if (filter === "diff") return (diff(l) ?? 0) !== 0;
    return true;
  }), [lines, q, filter]);
  const groups = useMemo(() => {
    const m = new Map<string, { name: string; rows: Line[] }>();
    for (const l of shown) { const g = m.get(l.category_id) ?? { name: l.category_name, rows: [] }; g.rows.push(l); m.set(l.category_id, g); }
    return [...m.entries()];
  }, [shown]);
  const tz = shops.find((s) => s.id === shopId)?.timezone;
  const catName = (id: string | null) => (id ? cats.find((c) => c.id === id)?.name ?? "One category" : "Whole shop");
  const editable = current?.status === "counting";

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS Stock</div>
          <h1 style={{ marginTop: 8 }}>Stock take</h1>
          <p className="muted" style={{ marginTop: 6 }}>Count what's on the shelf. A manager approves the differences before stock changes.</p>
        </div>
        {canSwitch && (
          <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => { setShopId(e.target.value); setViewId(null); }} aria-label="Shop">
            {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {msg && <div className="notice" role="status">{msg}</div>}

      {!current && (
        <div className="card st-start">
          <h3>Start a stock take</h3>
          <div className="form-row" style={{ marginTop: 14 }}>
            <div className="field"><label htmlFor="st-scope">What to count</label>
              <select id="st-scope" className="input" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="">Whole shop (every product)</option>
                {cats.map((c) => <option key={c.id} value={c.id}>Only {c.name}</option>)}
              </select>
            </div>
            <div className="field"><label htmlFor="st-note">Note (optional)</label><input id="st-note" className="input" maxLength={300} placeholder="e.g. Month-end count" value={note} onChange={(e) => setNote(e.target.value)} /></div>
            <div><button className="btn ember block" disabled={busy || !shopId} onClick={() => void start()}>Start counting</button></div>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>Sales can carry on while you count. Several people can count at the same time.</p>
        </div>
      )}

      {current && (
        <div className="card st-head">
          <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
            <div>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <h3>{catName(current.category_id)}</h3>
                <span className={`badge ${current.status === "approved" ? "ok" : current.status === "cancelled" ? "off" : "warn"}`}>{STATUS[current.status]}</span>
              </div>
              <div className="small muted" style={{ marginTop: 4 }}>Started {fmtTime(current.started_at, true, tz)}{current.note ? ` · ${current.note}` : ""}</div>
            </div>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
              {viewId && <button className="btn small ghost" onClick={() => setViewId(null)}>← Back</button>}
              {current.status === "counting" && <button className="btn" disabled={busy || counted === 0} onClick={() => void act("Handed in for approval.", () => supabase.rpc("submit_stock_take", { p_take_id: current.id, p_reopen: false }))}>Hand in count</button>}
              {lead && current.status === "submitted" && <button className="btn" disabled={busy} onClick={() => void act("Reopened for recounting.", () => supabase.rpc("submit_stock_take", { p_take_id: current.id, p_reopen: true }))}>Send back to recount</button>}
              {lead && (current.status === "counting" || current.status === "submitted") && (
                <button className="btn green" disabled={busy || counted === 0} onClick={() => {
                  if (confirm(`Approve and correct stock for ${counted} counted product${counted === 1 ? "" : "s"}? Products not counted stay as they are.`))
                    void act("", () => supabase.rpc("approve_stock_take", { p_take_id: current.id }),
                      (d) => { const r = d as { changed: number; skipped: number }; return `Approved. Stock corrected for ${r.changed} product${r.changed === 1 ? "" : "s"}${r.skipped ? `, ${r.skipped} need a delivery recorded first` : ""}.`; });
                }}>Approve &amp; update stock</button>
              )}
              {(current.status === "counting" || (lead && current.status === "submitted")) && (lead || current.started_by === me?.id) && (
                <button className="btn danger small" disabled={busy} onClick={() => { if (confirm("Cancel this stock take? Nothing in stock changes.")) void act("Stock take cancelled.", () => supabase.rpc("cancel_stock_take", { p_take_id: current.id })); }}>Cancel</button>
              )}
            </div>
          </div>
          <div className="st-progress" aria-label={`${counted} of ${lines.length} counted`}><span style={{ width: `${lines.length ? (counted / lines.length) * 100 : 0}%` }} /></div>
          <div className="row" style={{ gap: 18, flexWrap: "wrap" }}>
            <span className="small"><b className="mono">{counted}</b> <span className="muted">of {lines.length} counted</span></span>
            {lead && <span className="small"><b className="mono">{diffs.length}</b> <span className="muted">with a difference</span></span>}
            {lead && diffs.length > 0 && <span className="small"><span className="muted">Value at cost </span><b className={`mono ${valueDiff < 0 ? "neg" : "pos"}`}>{valueDiff > 0 ? "+" : ""}{money(Math.round(valueDiff))}</b></span>}
            {!lead && <span className="small muted">Count what you see. The expected numbers are hidden.</span>}
          </div>
        </div>
      )}

      {current && (
        <>
          <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
            <div className="segmented" role="radiogroup" aria-label="Show">
              <button role="radio" aria-checked={filter === "todo"} onClick={() => setFilter("todo")}>Not counted ({lines.length - counted})</button>
              <button role="radio" aria-checked={filter === "all"} onClick={() => setFilter("all")}>All</button>
              {lead && <button role="radio" aria-checked={filter === "diff"} onClick={() => setFilter("diff")}>Differences ({diffs.length})</button>}
            </div>
            <input className="input" style={{ maxWidth: 240, minHeight: 44 }} type="search" placeholder="Find a product" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a product" />
            {editable && <button className="btn primary" onClick={() => setScan(true)}>Scan</button>}
          </div>

          {groups.length === 0 ? (
            <div className="card empty">{filter === "todo" ? "Everything is counted 🎉" : "Nothing to show."}</div>
          ) : groups.map(([cid, g]) => (
            <section key={cid} className="card st-group">
              <h4 className="st-group-head">{g.name} <span className="small muted">{g.rows.length}</span></h4>
              <ul className="st-list">
                {g.rows.map((l) => {
                  const d = diff(l);
                  const draft = drafts[l.product_id];
                  const value = draft ?? (l.counted_qty === null ? "" : String(l.counted_qty));
                  return (
                    <li key={l.product_id} className={`st-row ${l.counted_qty !== null ? "done" : ""}`}>
                      <ProductThumb path={l.image_path} icon={cats.find((c) => c.id === l.category_id)?.icon ?? "box"} size="sm" />
                      <span className="st-main">
                        <b>{l.name}</b>
                        <span className="small muted">
                          {[l.size_label, l.sell_by === "gram" ? "grams" : "units"].filter(Boolean).join(" · ")}
                          {l.counted_by_name && ` · counted by ${l.counted_by_name}`}
                          {l.apply_note && ` · ${l.apply_note}`}
                        </span>
                      </span>
                      {lead && <span className="st-exp small mono muted" title="What the system expected when it was counted">{l.system_qty !== null ? `exp ${qty(l.system_qty, l.sell_by)}` : l.on_hand_now !== null ? `sys ${qty(l.on_hand_now, l.sell_by)}` : ""}</span>}
                      <span className="st-input">
                        <input ref={(el) => { inputs.current[l.product_id] = el; }} className="input mono" inputMode="decimal" disabled={!editable}
                          aria-label={`Count for ${l.name}`} placeholder="Count" value={value}
                          onChange={(e) => setDrafts((x) => ({ ...x, [l.product_id]: e.target.value }))}
                          onBlur={() => { if (draft !== undefined) void saveCount(l); }}
                          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
                        <span className="small muted">{l.sell_by === "gram" ? "g" : "×"}</span>
                      </span>
                      <span className="st-flag">
                        {saving[l.product_id] ? <span className="small muted">…</span>
                          : lead && d !== null ? <span className={`mono small ${d === 0 ? "ok" : d < 0 ? "neg" : "pos"}`}>{d === 0 ? "✓" : `${d > 0 ? "+" : ""}${qty(d, l.sell_by)}`}</span>
                          : l.counted_qty !== null ? <span className="ok">✓</span> : null}
                      </span>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </>
      )}

      {takes.filter((t) => t.id !== current?.id).length > 0 && (
        <div className="card table-wrap">
          <h3 style={{ marginBottom: 8 }}>Past stock takes</h3>
          <table>
            <thead><tr><th>Started by</th><th>What</th><th>Submitted</th><th>Approved</th><th>Result</th><th>Status</th><th /></tr></thead>
            <tbody>
              {takes.filter((t) => t.id !== current?.id).map((t) => (
                <tr key={t.id}>
                  <td><b>{hist[t.id]?.started_by_name ?? "–"}</b><div className="small muted">{fmtTime(t.started_at, true, tz)}</div></td>
                  <td>{catName(t.category_id)}{t.note ? <span className="small muted"> · {t.note}</span> : null}</td>
                  <td>{hist[t.id]?.submitted_by_name ? <><b>{hist[t.id]!.submitted_by_name}</b><div className="small muted">{hist[t.id]!.submitted_at ? fmtTime(hist[t.id]!.submitted_at!, true, tz) : ""}</div></> : <span className="muted">–</span>}</td>
                  <td>{hist[t.id]?.approved_by_name ? <><b>{hist[t.id]!.approved_by_name}</b><div className="small muted">{hist[t.id]!.closed_at ? fmtTime(hist[t.id]!.closed_at!, true, tz) : ""}</div></> : <span className="muted">–</span>}</td>
                  <td className="small">{hist[t.id] ? <>{hist[t.id]!.products_counted} counted{hist[t.id]!.products_differing !== null && <><br />{hist[t.id]!.products_differing} differ · net {Number(hist[t.id]!.net_difference) > 0 ? "+" : ""}{Number(hist[t.id]!.net_difference).toLocaleString("en-ZA", { maximumFractionDigits: 3 })}</>}</> : "–"}</td>
                  <td><span className={`badge ${t.status === "approved" ? "ok" : t.status === "cancelled" ? "off" : "warn"}`}>{STATUS[t.status]}</span></td>
                  <td><button className="btn small ghost" onClick={() => { setViewId(t.id); setFilter("all"); window.scrollTo({ top: 0, behavior: "smooth" }); }}>View</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {scan && <Scanner barcodes title="Scan a product" hint="Point the camera at the barcode or CannaPOS QR label." onResult={(t) => void onScan(t)} onClose={() => setScan(false)} />}
    </>
  );
}

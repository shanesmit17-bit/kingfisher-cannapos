import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import Icon, { type IconName } from "../components/Icon";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { useShopChoice } from "../lib/products";
import {
  buildRows, downloadTemplate, FIELDS, guessMapping, IMPORT_RPC, KIND_LABEL, readFile,
  type ImportKind, type ImportResult, type RowResult, type Sheet,
} from "../lib/importer";

interface PastImport { id: string; kind: ImportKind; file_name: string; shop_name: string | null; rows_added: number; rows_skipped: number;
  created_by: string | null; created_at: string; undone_at: string | null; undo_note: string | null; can_undo: boolean }

const KINDS: [ImportKind, IconName, string][] = [
  ["members", "members", "Your member list from the old system. They stay active; staff check their ID on the first visit."],
  ["products", "products", "Your product list with prices. Add a stock column to load what's on the shelf too."],
  ["stock", "stock", "Stock for products you already have: a stock count or a delivery list."],
];
const STATUS: Record<RowResult["status"], [string, string]> = { new: ["ok", "Ready"], duplicate: ["warn", "Already there"], error: ["danger", "Fix this"] };
const when = (s: string) => new Date(s).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

// Step 2 of the road to launch: bring members, products and stock in from another system.
export default function ImportPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [params] = useSearchParams();
  const [kind, setKind] = useState<ImportKind>((params.get("kind") as ImportKind) || "members");
  const { shops, shopId, setShopId } = useShopChoice();
  const [file, setFile] = useState<File | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [map, setMap] = useState<Record<string, number | null>>({});
  const [result, setResult] = useState<ImportResult | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const [filter, setFilter] = useState<"all" | RowResult["status"]>("all");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const [past, setPast] = useState<PastImport[]>([]);
  const input = useRef<HTMLInputElement>(null);

  const loadPast = useCallback(async () => {
    const { data } = await supabase.rpc("imports_list");
    setPast((data ?? []) as PastImport[]);
  }, []);
  useEffect(() => { if (token) void loadPast(); }, [token, loadPast]);

  const reset = () => { setFile(null); setSheet(null); setMap({}); setResult(null); setDone(null); setError(""); setFilter("all"); };
  const pickKind = (k: ImportKind) => { setKind(k); reset(); };

  async function open(f: File) {
    reset();
    setBusy(true);
    try {
      const s = await readFile(f);
      setFile(f); setSheet(s); setMap(guessMapping(kind, s.headers));
    } catch (e) { setError(e instanceof Error ? e.message : "That file can't be read."); }
    setBusy(false);
  }

  const fields = FIELDS[kind];
  const missing = fields.filter((f) => f.required && map[f.key] == null);
  const stockNeedsKey = kind === "stock" && map.barcode == null && map.name == null;
  const rows = useMemo(() => (sheet ? buildRows(kind, sheet, map) : []), [kind, sheet, map]);

  async function check() {
    setBusy(true); setError(""); setDone(null);
    const { data, error: err } = await supabase.rpc(IMPORT_RPC[kind], { p_rows: rows, p_file: file?.name ?? "", p_shop_id: shopId || null, p_commit: false });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setResult(data as ImportResult);
    setFilter((data as ImportResult).error > 0 ? "error" : "all");
  }

  async function commit() {
    if (!result) return;
    // Red rows stay out; duplicates are skipped by the database.
    const good = rows.filter((_, i) => result.rows[i]?.status !== "error");
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc(IMPORT_RPC[kind], { p_rows: good, p_file: file?.name ?? "", p_shop_id: shopId || null, p_commit: true });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setDone(data as ImportResult);
    await loadPast();
  }

  async function undo(p: PastImport) {
    if (!confirm(`Undo the ${KIND_LABEL[p.kind].toLowerCase()} import from ${p.file_name}? ${p.kind === "members" ? "Imported members are removed (anyone who already visited is archived instead)." : "Imported products are archived and their stock is taken off."}`)) return;
    setError("");
    const { error: err } = await supabase.rpc("undo_import", { p_id: p.id });
    if (err) return setError(friendlyError(err));
    if (done?.import_id === p.id) reset();
    await loadPast();
  }

  const shown = result?.rows.filter((r) => filter === "all" || r.status === filter) ?? [];
  const sample = (i: number | null) => (i == null || !sheet ? "" : sheet.rows.find((r) => r[i])?.[i] ?? "");
  const step = done ? 4 : result ? 3 : sheet ? 2 : 1;
  const needShop = kind !== "products" || map.qty != null;

  return (
    <>
      <div className="ph">
        <div><div className="eyebrow">Bring your data</div><h1>Import</h1><p>Move members, products and stock over from another system, Excel or a CSV file. Nothing is saved until you've checked it.</p></div>
        <div className="ph-actions"><button className="btn" onClick={() => downloadTemplate(kind)}><Icon name="arrowdn" size={17} />{KIND_LABEL[kind]} template</button></div>
      </div>

      <div className="imp-kinds" role="tablist">
        {KINDS.map(([k, ic, sub]) => (
          <button key={k} role="tab" aria-selected={kind === k} className="imp-kind" onClick={() => pickKind(k)}>
            <span className="ic"><Icon name={ic} size={22} /></span><span><b>{KIND_LABEL[k]}</b><small>{sub}</small></span>
          </button>
        ))}
      </div>

      <ol className="imp-steps" aria-label="Progress">
        {["Choose file", "Match columns", "Check rows", "Done"].map((l, i) => <li key={l} className={step > i + 1 ? "done" : step === i + 1 ? "now" : ""}><i>{step > i + 1 ? "✓" : i + 1}</i>{l}</li>)}
      </ol>

      {error && <div className="error" role="alert">{error}</div>}

      {step === 1 && (
        <div className={`imp-drop ${drag ? "drag" : ""}`} onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); const f = e.dataTransfer.files[0]; if (f) void open(f); }}>
          <span className="imp-drop-ic"><Icon name="arrowup" size={30} /></span>
          <h3>{busy ? "Reading the file…" : `Drop your ${KIND_LABEL[kind].toLowerCase()} file here`}</h3>
          <p>Excel (.xlsx) or CSV. An export from another POS works too: we match the columns for you.</p>
          <div className="row" style={{ justifyContent: "center" }}>
            <button className="btn primary" onClick={() => input.current?.click()} disabled={busy}>Choose a file</button>
            <button className="btn ghost" onClick={() => downloadTemplate(kind)}>Get the template</button>
          </div>
          <input ref={input} type="file" accept=".csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden
            onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void open(f); }} />
        </div>
      )}

      {step === 2 && sheet && (
        <section className="card imp-map">
          <header className="imp-head">
            <div><h3>Match the columns</h3><p className="muted small">{file?.name} · {sheet.rows.length.toLocaleString("en-ZA")} rows. We guessed what we could; check the ones marked.</p></div>
            {needShop && shops.length > 0 && (
              <label className="imp-shop">{kind === "members" ? "Home shop" : "Stock goes to"}
                <select className="input" value={shopId} onChange={(e) => setShopId(e.target.value)}>{shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              </label>
            )}
          </header>
          <div className="imp-grid">
            {fields.map((f) => {
              const v = map[f.key];
              const bad = (f.required && v == null) || (stockNeedsKey && (f.key === "barcode" || f.key === "name"));
              return (
                <div key={f.key} className={`imp-f ${v != null ? "set" : ""} ${bad ? "bad" : ""}`}>
                  <label htmlFor={`m-${f.key}`}><b>{f.label}{f.required && <em> *</em>}</b>{f.hint && <small>{f.hint}</small>}</label>
                  <select id={`m-${f.key}`} className="input" value={v ?? ""} onChange={(e) => setMap({ ...map, [f.key]: e.target.value === "" ? null : Number(e.target.value) })}>
                    <option value="">Not in my file</option>
                    {sheet.headers.map((h, i) => <option key={i} value={i}>{h}</option>)}
                  </select>
                  <span className="imp-eg" title="First value in this column">{v != null ? sample(v) || "(empty)" : ""}</span>
                </div>
              );
            })}
          </div>
          {kind === "members" && map.first_name != null && map.first_name === map.last_name && <p className="notice small">One column has the full name: we split it, with the last word as the surname.</p>}
          <div className="imp-actions">
            <button className="btn ghost" onClick={reset}>Choose another file</button>
            <button className="btn primary" disabled={busy || missing.length > 0 || stockNeedsKey || (needShop && !shopId)} onClick={() => void check()}>
              {busy ? "Checking…" : missing.length ? `Match ${missing.map((m) => m.label).join(", ")}` : stockNeedsKey ? "Match barcode or name" : `Check ${rows.length.toLocaleString("en-ZA")} rows`}
            </button>
          </div>
        </section>
      )}

      {step === 3 && result && (
        <section className="card imp-check">
          <div className="imp-sum">
            <button className="imp-n ok" aria-pressed={filter === "new"} onClick={() => setFilter("new")}><b>{result.new}</b><small>Ready to import</small></button>
            <button className="imp-n warn" aria-pressed={filter === "duplicate"} onClick={() => setFilter("duplicate")}><b>{result.duplicate}</b><small>Already there, skipped</small></button>
            <button className="imp-n bad" aria-pressed={filter === "error"} onClick={() => setFilter("error")}><b>{result.error}</b><small>Need fixing</small></button>
            <button className="imp-n all" aria-pressed={filter === "all"} onClick={() => setFilter("all")}><b>{result.rows.length}</b><small>All rows</small></button>
          </div>
          <div className="table-wrap imp-table">
            <table>
              <thead><tr><th>Row</th><th>{kind === "members" ? "Member" : "Product"}</th><th>Status</th><th>What we found</th></tr></thead>
              <tbody>
                {shown.slice(0, 300).map((r) => (
                  <tr key={r.row} className={`imp-r ${r.status}`}>
                    <td className="num">{r.row + 1}</td>
                    <td style={{ fontWeight: 600 }}>{r.name || <span className="muted">(no name)</span>}</td>
                    <td><span className={`badge ${STATUS[r.status][0]}`}>{STATUS[r.status][1]}</span></td>
                    <td className="small">{r.message || <span className="muted">All good</span>}</td>
                  </tr>
                ))}
                {shown.length === 0 && <tr><td colSpan={4} className="muted">Nothing here.</td></tr>}
              </tbody>
            </table>
            {shown.length > 300 && <p className="muted small" style={{ padding: "8px 12px" }}>Showing the first 300 of {shown.length}.</p>}
          </div>
          {result.error > 0 && <p className="notice small">The {result.error} red rows won't be imported. Fix them in your file and import it again later (rows already in are skipped), or carry on without them.</p>}
          <div className="imp-actions">
            <button className="btn ghost" onClick={() => setResult(null)}>Back to columns</button>
            <button className="btn primary" disabled={busy || result.new === 0} onClick={() => void commit()}>
              {busy ? "Importing…" : result.new === 0 ? "Nothing new to import" : `Import ${result.new.toLocaleString("en-ZA")} ${KIND_LABEL[kind].toLowerCase()}`}
            </button>
          </div>
        </section>
      )}

      {step === 4 && done && (
        <section className="card imp-done">
          <span className="imp-done-ic"><Icon name="spark" size={30} /></span>
          <div>
            <h3>{done.new.toLocaleString("en-ZA")} {KIND_LABEL[kind].toLowerCase()} imported</h3>
            <p className="muted">{done.duplicate > 0 && `${done.duplicate} already there were skipped. `}
              {kind === "members" ? "They're active now. The first time each one visits, the till asks staff to check their ID and privacy notice." : "You'll find them under Inventory."} Changed your mind? You can undo this import for 7 days.</p>
          </div>
          <div className="imp-actions">
            <button className="btn" onClick={reset}>Import another file</button>
            <Link className="btn primary" to={kind === "members" ? "/members" : "/products"}>Open {kind === "members" ? "Members" : "Inventory"}</Link>
          </div>
        </section>
      )}

      {past.length > 0 && (
        <section className="card table-wrap">
          <h3 style={{ marginBottom: 8 }}>Past imports</h3>
          <table>
            <thead><tr><th>When</th><th>What</th><th>File</th><th className="num">Added</th><th>By</th><th /></tr></thead>
            <tbody>
              {past.map((p) => (
                <tr key={p.id} className={p.undone_at ? "imp-undone" : ""}>
                  <td className="num">{when(p.created_at)}</td>
                  <td>{KIND_LABEL[p.kind]}{p.shop_name && <div className="small muted">{p.shop_name}</div>}</td>
                  <td className="small">{p.file_name}</td>
                  <td className="num">{p.rows_added}{p.rows_skipped > 0 && <span className="muted small"> · {p.rows_skipped} skipped</span>}</td>
                  <td className="small muted">{p.created_by}</td>
                  <td style={{ textAlign: "right" }}>
                    {p.undone_at ? <span className="badge off" title={p.undo_note ?? ""}>Undone {when(p.undone_at)}</span>
                      : p.can_undo ? <button className="btn small" onClick={() => void undo(p)}>Undo</button> : <span className="small muted">Kept</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}

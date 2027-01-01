import { useEffect, useState } from "react";
import Icon from "../components/Icon";
import { Field } from "../components/Controls";
import { Modal } from "../components/payroll/parts";
import { dayLong, dayName, errText, GRADES, pay } from "../lib/payroll";
import { money } from "../lib/products";

interface Rate { id: string; kind: string; from: string; value: Record<string, unknown>; source: string; by: string; at: string; now: boolean }
interface Data { today: string; reminders: string[]; rates: Rate[]; holidays: { day: string; name: string }[] }
const KIND: Record<string, string> = { income_tax: "Income tax (PAYE)", medical_credits: "Medical aid credits", uif: "UIF", sdl: "Skills levy (SDL)", minimum_wage: "National minimum wage", bcea_threshold: "Earnings threshold", paye_non_standard: "Part-time tax (flat rate)", retirement: "Retirement limits", retail_wages: "Shop-worker wage table" };
// "rand" fields are typed in rand and stored in whole cents; "num" fields stay as typed.
const isCents = (path: string) => /cents|rebates|monthly|brackets\.\d+\.[01]$|^[AB]\./.test(path);
const LABEL: Record<string, string> = { pct: "Percent", cap_cents: "Most pay counted a month (R)", min_hours: "Hours a month before it starts", over_cents: "Yearly wages before it starts (R)", hourly_cents: "An hour (R)", yearly_cents: "A year (R)", hours: "Hours a week", day_hours: "Hours a day", day_pay_cents: "Pay a day (R)", tax_year: "Tax year", to: "Last day", "rebates.0": "Rebate, everyone (R)", "rebates.1": "Rebate, 65 and older (R)", "rebates.2": "Rebate, 75 and older (R)", "monthly.0": "First person, a month (R)", "monthly.1": "Second person (R)", "monthly.2": "Each extra person (R)" };
const flat = (v: unknown, p = ""): [string, string | number][] => (v !== null && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => flat(x, p ? `${p}.${k}` : k)) : [[p, v as string | number]]);
const shown = ([p, v]: [string, string | number]): [string, string] => [p, isCents(p) ? (Number(v) / 100).toFixed(2) : String(v)];
function build(like: unknown, vals: Record<string, string>, p = ""): unknown {
  if (Array.isArray(like)) return like.map((x, i) => build(x, vals, p ? `${p}.${i}` : String(i)));
  if (like !== null && typeof like === "object") return Object.fromEntries(Object.entries(like).map(([k, x]) => [k, build(x, vals, p ? `${p}.${k}` : k)]));
  const t = (vals[p] ?? "").replace(/\s/g, "").replace(",", ".");
  if (typeof like === "string") return t;
  return isCents(p) ? Math.round(Number(t) * 100) : Number(t);
}
const label = (p: string) => LABEL[p] ?? p;

function summary(r: Rate) {
  const v = r.value as Record<string, never>;
  switch (r.kind) {
    case "income_tax": return `Tax year ${v.tax_year}, until ${dayLong(v.to)}`;
    case "minimum_wage": return `${money(v.hourly_cents)} an hour`;
    case "bcea_threshold": return `${money(v.yearly_cents)} a year`;
    case "uif": return `${v.pct}% up to ${money(v.cap_cents)} a month`;
    case "sdl": return `${v.pct}% over ${money(v.over_cents)} a year`;
    case "paye_non_standard": return `${v.pct}% under ${v.hours} hours a week`;
    case "retirement": return `${v.pct}% up to ${money(v.yearly_cents)} a year`;
    case "retail_wages": return `${GRADES.length} jobs, areas A and B`;
    default: return "";
  }
}

// The one place where tax and wage figures are kept, for every shop on CannaPOS. Published figures are never changed, only followed by newer ones.
export default function ConsolePayrollPage() {
  const [d, setD] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [edit, setEdit] = useState<Rate | null>(null);
  const [old, setOld] = useState(false);
  const [h, setH] = useState({ day: "", name: "" });
  const call = (fn: string, args = {}) => pay<Data>(fn, args).then((x) => { setD(x); setError(""); return true; }).catch((e) => { setError(errText(e)); return false; });
  useEffect(() => { void call("console_payroll"); }, []);
  const rates = d?.rates.filter((r) => old || r.now || r.from > d.today) ?? [];
  return (
    <>
      <div className="ph"><div><h1>Payroll rates</h1><p>Tax, UIF, minimum wages and public holidays for every shop on CannaPOS.</p></div></div>
      {error && !edit && <div className="error" role="alert">{error}</div>}
      {d?.reminders.map((r) => <div key={r} className="pr-test" role="note"><Icon name="alert" size={18} /><span>{r}.</span></div>)}
      <div className="inv-card"><div className="inv-top"><h3>Figures in use</h3><button className="btn small ghost" onClick={() => setOld(!old)}>{old ? "Hide old ones" : "Show old ones"}</button></div>
        {rates.map((r) => <div key={r.id} className="inv-row pr-rate"><span className="nm"><b>{KIND[r.kind] ?? r.kind}</b><small>{r.source}</small></span><span>{summary(r)}</span><span>From {dayLong(r.from)}</span><span className="r">{r.now ? <span className="badge ok">In use</span> : r.from > d!.today ? <span className="badge manager">Coming</span> : <span className="badge">Old</span>}</span><button className="btn small" onClick={() => { setError(""); setEdit(r); }}>Add new</button></div>)}</div>
      <div className="inv-card"><div className="inv-top"><h3>Public holidays</h3></div>
        <form className="pr-bar pr-in" onSubmit={(e) => { e.preventDefault(); void call("console_holiday", { p_day: h.day, p_name: h.name, p_remove: false }).then((ok) => { if (ok) setH({ day: "", name: "" }); }); }}><Field label="Day"><input type="date" className="input" value={h.day} onChange={(e) => setH({ ...h, day: e.target.value })} /></Field><Field label="Name"><input className="input" value={h.name} maxLength={60} placeholder="e.g. Election Day" onChange={(e) => setH({ ...h, name: e.target.value })} /></Field><button className="btn primary" disabled={!h.day || h.name.trim().length < 2}>Add</button></form>
        <div className="pr-hols">{d?.holidays.filter((x) => old || x.day >= d.today).map((x) => <span key={x.day}><b>{dayName(x.day)} {x.day.slice(0, 4)}</b><small>{x.name}</small>{x.day >= d.today && <button className="linkbtn" aria-label={`Remove ${x.name}`} onClick={() => { if (confirm(`Remove ${x.name}? Every shop's pay will treat it as a normal day.`)) void call("console_holiday", { p_day: x.day, p_name: x.name, p_remove: true }); }}>Remove</button>}</span>)}</div></div>
      {edit && <NewRate r={edit} error={error} onClose={() => setEdit(null)} onSave={(a) => call("console_publish_rate", a).then((ok) => { if (ok) setEdit(null); return ok; })} />}
    </>
  );
}

function NewRate({ r, error, onClose, onSave }: { r: Rate; error: string; onClose: () => void; onSave: (a: Record<string, unknown>) => Promise<boolean> }) {
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(flat(r.value).map(shown)));
  const [from, setFrom] = useState("");
  const [src, setSrc] = useState("");
  const [check, setCheck] = useState(false);
  const [busy, setBusy] = useState(false);
  const before = Object.fromEntries(flat(r.value).map(shown));
  const diff = Object.keys(vals).filter((k) => vals[k] !== before[k]);
  const inp = (p: string, l = label(p)) => <input key={p} aria-label={l} className={`input mono${vals[p] !== before[p] ? " changed" : ""}`} value={vals[p] ?? ""} onChange={(e) => setVals({ ...vals, [p]: e.target.value })} />;
  const bad = Object.entries(vals).some(([p, v]) => v.trim() === "" || (p !== "to" && !Number.isFinite(Number(v.replace(/\s/g, "").replace(",", ".")))));
  const v = r.value as { brackets?: number[][]; A?: Record<string, number[]> };
  const job = (p: string) => p.replace(/^([AB])\.(\w+)\.(\d)$/, (_m, a: string, g: string, i: string) => `${GRADES.find(([x]) => x === g)?.[1] ?? g}, area ${a}, ${["over 27 h", "27 h or less", "clause 10"][Number(i)]}`).replace(/^brackets\.(\d+)\.(\d)$/, (_m, b: string, c: string) => `Bracket ${Number(b) + 1}, ${["from", "base tax", "percent"][Number(c)]}`);
  async function go() { setBusy(true); await onSave({ p_kind: r.kind, p_from: from, p_value: build(r.value, vals), p_source: src }); setBusy(false); }
  return (
    <Modal wide title={`New figures: ${KIND[r.kind] ?? r.kind}`} onClose={onClose}>
      {check ? (<>
        <p>These start on <b>{dayLong(from)}</b> for <b>every shop</b>. They can't be changed afterwards, only followed by newer ones.</p>
        <ul className="pr-diff">{diff.map((p) => <li key={p}><span>{LABEL[p] ?? job(p)}</span><s>{before[p]}</s><b>{vals[p]}</b></li>)}</ul>{diff.length === 0 && <div className="notice">Nothing changed from the figures before.</div>}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="pr-foot in"><button className="btn" onClick={() => setCheck(false)}>Back</button><button className="btn primary" disabled={busy || !diff.length} onClick={() => void go()}>{busy ? "Publishing…" : "Publish for every shop"}</button></div>
      </>) : (<>
        <div className="form-row"><Field label="Starts on"><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></Field><Field label="Where the figures come from"><input className="input" value={src} placeholder="e.g. SARS website, 1 March 2027" onChange={(e) => setSrc(e.target.value)} /></Field></div>
        {v.brackets && <div className="table-wrap"><table className="pr-ratetab"><thead><tr><th>Yearly pay from (R)</th><th>Tax on that (R)</th><th>Then percent</th></tr></thead><tbody>{v.brackets.map((_, i) => <tr key={i}>{[0, 1, 2].map((c) => <td key={c}>{inp(`brackets.${i}.${c}`, `Bracket ${i + 1}`)}</td>)}</tr>)}</tbody></table></div>}
        {v.A ? (["A", "B"] as const).map((a) => <div key={a} className="table-wrap"><h4>Area {a}</h4><table className="pr-ratetab"><thead><tr><th>Job</th><th>Over 27 h</th><th>27 h or less</th><th>Clause 10</th></tr></thead><tbody>{GRADES.map(([g, l]) => <tr key={g}><td>{l}</td>{[0, 1, 2].map((c) => <td key={c}>{inp(`${a}.${g}.${c}`, `${l} ${a}`)}</td>)}</tr>)}</tbody></table></div>)
          : <div className="form-row">{Object.keys(vals).filter((p) => !p.startsWith("brackets")).map((p) => <Field key={p} label={label(p)}>{inp(p)}</Field>)}</div>}
        <button className="btn primary block" disabled={!from || src.trim().length < 3 || bad} onClick={() => setCheck(true)}>Check before publishing</button>
      </>)}
    </Modal>
  );
}

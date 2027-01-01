import { useEffect, useState } from "react";
import Icon from "../../components/Icon";
import PayGate from "../../components/payroll/PayGate";
import { PayTabs } from "../../components/payroll/parts";
import { shopYmd } from "../../lib/checkout";
import { money } from "../../lib/products";
import { printDoc } from "../../lib/print";
import { canExport, dayLong, downloadCsv, errText, hm, pay, SARS_CODE } from "../../lib/payroll";

interface Emp { month: string; due: string; paye_ref: string | null; uif_ref: string | null; sdl_on: boolean; paye: number; sdl: number; uif: number; total: number; gross: number; runs: string[]; open_run: boolean; people: { name: string; id_last4: string | null; minutes: number; gross: number; uif_base: number; uif: number; paye: number; start_date: string | null; end_date: string | null }[] }
interface Pack { tax_year: number; half: boolean; from: string; to: string; codes: string[]; people: { name: string; staff_code: string; id_last4: string | null; tax_last4: string | null; start_date: string | null; end_date: string | null; codes: Record<string, number> }[] }
const monthName = (m: string) => new Date(`${m.slice(0, 7)}-15T12:00:00`).toLocaleDateString("en-ZA", { month: "long", year: "numeric" });
const r2 = (c: number) => (c / 100).toFixed(2);

export default function SarsPage() { return <PayGate><Inner /></PayGate>; }
function Inner() {
  const today = shopYmd();
  const thisYear = Number(today.slice(0, 4)) + (Number(today.slice(5, 7)) >= 3 ? 1 : 0);
  const [tab, setTab] = useState<"month" | "year">("month");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [year, setYear] = useState(thisYear);
  const [half, setHalf] = useState(false);
  const [e, setE] = useState<Emp | null>(null);
  const [p, setP] = useState<Pack | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");
  useEffect(() => { if (!month) return; setE(null); void pay<Emp>("emp201", { p_month: `${month}-01` }).then(setE).catch((x) => setError(errText(x))); }, [month]);
  useEffect(() => { if (tab !== "year") return; setP(null); void pay<Pack>("year_pack", { p_tax_year: year, p_half: half }).then(setP).catch((x) => setError(errText(x))); }, [tab, year, half]);
  const big: [string, string, number][] = e ? [["PAYE", "Income tax you took off", e.paye], ["SDL", e.sdl_on ? "Skills levy, you pay" : "Switched off", e.sdl], ["UIF", "Their 1% and your 1%", e.uif]] : [];
  const totals = (c: string) => p?.people.reduce((n, x) => n + (x.codes[c] ?? 0), 0) ?? 0;
  const exp = canExport();

  return (
    <>
      <div className="ph"><div><h1>SARS figures</h1><p>You file on SARS eFiling yourself. These are the numbers to type in. CannaPOS sends nothing to SARS.</p></div><a className="btn" href="https://secure.sarsefiling.co.za/" target="_blank" rel="noreferrer">Open SARS eFiling<Icon name="right" size={16} /></a></div>
      <PayTabs />
      <div className="seg-tabs" role="tablist"><button role="tab" aria-selected={tab === "month"} onClick={() => setTab("month")}>Every month (EMP201 and UIF)</button><button role="tab" aria-selected={tab === "year"} onClick={() => setTab("year")}>Year pack</button></div>
      {error && <div className="error" role="alert">{error}</div>}
      {tab === "month" && (<>
        <div className="inv-card">
          <div className="inv-top"><div><h3>EMP201 for {monthName(`${month}-01`)}</h3><small className="muted">By pay day, like SARS wants it</small></div><input type="month" className="input pr-month" value={month} onChange={(x) => setMonth(x.target.value)} aria-label="Month" /></div>
          {e && <>
            <div className="pr-emp">{big.map(([k, sub, v]) => <button key={k} onClick={() => void navigator.clipboard.writeText(r2(v)).then(() => { setCopied(k); window.setTimeout(() => setCopied(""), 1500); })}><small>{k}</small><b>{money(v)}</b><span>{copied === k ? "Copied ✓" : sub}</span></button>)}<div className="tot"><small>Total to pay SARS</small><b>{money(e.total)}</b><span>by {new Date(`${e.due}T12:00:00`).toLocaleDateString("en-ZA", { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</span></div></div>
            <div className="pr-foot"><span className="small muted">{e.runs.length ? `From ${e.runs.join(", ")}.` : "No approved pay run with a pay day in this month."}{e.open_run && " There is still an open run for this month, so this can change."}{e.paye_ref ? ` PAYE number ${e.paye_ref}.` : " Add your PAYE number under Payroll settings."}</span></div></>}
        </div>
        <div className="inv-card table-wrap"><div className="inv-top"><div><h3>UIF list</h3><small className="muted">For uFiling{e?.uif_ref ? `. UIF number ${e.uif_ref}` : ""}</small></div>{exp && e && e.people.length > 0 && <button className="btn small" onClick={() => downloadCsv(`UIF-${month}.csv`, [["Name", "ID ending", "Hours", "Pay", "UIF pay", "UIF both halves", "Started", "Left"], ...e.people.map((x) => [x.name, x.id_last4 ?? "", (x.minutes / 60).toFixed(2), r2(x.gross), r2(x.uif_base), r2(x.uif), x.start_date ?? "", x.end_date ?? ""])])}><Icon name="down" size={15} /> CSV</button>}</div>
          {e && e.people.length === 0 ? <div className="empty-note">Nobody was paid in this month.</div> : <table><thead><tr><th>Person</th><th className="num">Hours</th><th className="num">Pay</th><th className="num">Pay for UIF</th><th className="num">UIF, both halves</th><th>Started</th><th>Left</th></tr></thead><tbody>{e?.people.map((x) => <tr key={x.name}><td><b>{x.name}</b></td><td className="num">{hm(x.minutes)}</td><td className="num">{money(x.gross)}</td><td className="num">{money(x.uif_base)}</td><td className="num">{money(x.uif)}</td><td>{x.start_date ? dayLong(x.start_date) : ""}</td><td>{x.end_date ? dayLong(x.end_date) : ""}</td></tr>)}</tbody></table>}</div>
      </>)}
      {tab === "year" && (
        <div className="inv-card table-wrap">
          <div className="inv-top"><div><h3>{half ? "Half-year" : "Year"} pack {year}</h3><small className="muted">{p ? `${dayLong(p.from)} to ${dayLong(p.to)}. ` : ""}For your accountant, or to type into e@syFile. Not an IRP5.</small></div>
            <span className="row"><select className="input" aria-label="Tax year" value={year} onChange={(x) => setYear(Number(x.target.value))}>{[thisYear, thisYear - 1, thisYear - 2].map((y) => <option key={y} value={y}>Tax year {y}</option>)}</select><select className="input" aria-label="Period" value={half ? "h" : "y"} onChange={(x) => setHalf(x.target.value === "h")}><option value="y">Whole year</option><option value="h">March to August</option></select>
              {exp && p && p.people.length > 0 && <><button className="btn small" onClick={printDoc}>Print</button><button className="btn small" onClick={() => downloadCsv(`SARS-${year}${half ? "-half" : ""}.csv`, [["Name", "Staff ID", "ID ending", "Tax no. ending", "Started", "Left", ...p.codes.map((c) => `${c} ${SARS_CODE[c] ?? ""}`)], ...p.people.map((x) => [x.name, x.staff_code, x.id_last4 ?? "", x.tax_last4 ?? "", x.start_date ?? "", x.end_date ?? "", ...p.codes.map((c) => r2(x.codes[c] ?? 0))])])}><Icon name="down" size={15} /> CSV</button></>}</span></div>
          {p && p.people.length === 0 ? <div className="empty-note">No approved pay runs in this period.</div> : p && <PackTable p={p} totals={totals} />}
        </div>)}
      {p && <div id="print-po" aria-hidden><div className="pp-head"><img src="/brand/kingfisher-logo-on-light.webp" alt="" /><div className="pp-title"><small>{half ? "HALF-YEAR" : "YEAR"} PACK</small><b>{year}</b></div></div><PackTable p={p} totals={totals} /><div className="pp-foot">For your accountant or e@syFile capture. This is not an IRP5. Made with KingFisher CannaPOS.</div></div>}
    </>
  );
}
function PackTable({ p, totals }: { p: Pack; totals: (c: string) => number }) {
  return <table><thead><tr><th>Person</th>{p.codes.map((c) => <th key={c} className="num">{c}<br />{SARS_CODE[c] ?? ""}</th>)}</tr></thead><tbody>{p.people.map((x) => <tr key={x.staff_code}><td><b>{x.name}</b></td>{p.codes.map((c) => <td key={c} className="num">{x.codes[c] ? money(x.codes[c]!) : "–"}</td>)}</tr>)}<tr className="pr-sumrow"><td><b>Total</b></td>{p.codes.map((c) => <td key={c} className="num"><b>{money(totals(c))}</b></td>)}</tr></tbody></table>;
}

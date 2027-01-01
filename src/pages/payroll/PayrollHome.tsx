import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import Icon from "../../components/Icon";
import Stat from "../../components/Stat";
import PayGate from "../../components/payroll/PayGate";
import { Modal, PayTabs } from "../../components/payroll/parts";
import { Choice, Field } from "../../components/Controls";
import { newRef } from "../../lib/checkout";
import { money } from "../../lib/products";
import { CYCLE, dayLong, errText, pay, RUN_KIND, RUN_STATUS, span, type PayrollHome as Home, type Run } from "../../lib/payroll";

export default function PayrollHome() { return <PayGate><Inner /></PayGate>; }

function Inner() {
  const [d, setD] = useState<Home | null>(null);
  const [error, setError] = useState("");
  const [start, setStart] = useState(false);
  const load = useCallback(() => pay<Home>("payroll_home").then(setD).catch((e) => setError(errText(e))), []);
  useEffect(() => { void load(); }, [load]);
  const open = d?.runs.find((r) => r.status === "draft");
  const last = d?.runs.find((r) => r.kind === "regular" && (r.status === "approved" || r.status === "paid"));
  const unpaid = d?.runs.filter((r) => r.status === "approved") ?? [];
  const on = d?.people.filter((p) => p.on_payroll && p.active) ?? [];
  const missing = on.filter((p) => p.missing.length);

  return (
    <>
      <div className="ph">
        <div><h1>Payroll</h1><p>{d ? `${CYCLE[d.cycle]} pay. Hours, pay, payslips and the figures for SARS.` : "Loading…"}</p></div>
        <div className="ph-actions">{open ? <Link className="btn primary" to={`/payroll/run/${open.id}`}>Carry on with {open.run_no}<Icon name="right" size={17} /></Link> : <button className="btn primary" disabled={!d} onClick={() => setStart(true)}><Icon name="plus" size={18} /> Start a pay run</button>}</div>
      </div>
      <PayTabs shorts={d?.shorts} />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="stats">
        <Stat tone="" icon="cash" label="Last pay run" to={last ? `/payroll/run/${last.id}` : undefined} value={last ? money(last.totals.net) : "–"} note={last ? <>take-home, {last.totals.people} {last.totals.people === 1 ? "person" : "people"}</> : <>none yet</>} />
        <Stat tone="dark" icon="clock" label="Next pay day" value={d ? new Date(`${d.next.pay_date}T12:00:00`).toLocaleDateString("en-ZA", { day: "numeric", month: "short" }) : "–"} note={d ? <>for {span(d.next.from, d.next.to)}</> : null} />
        <Stat tone="ember" icon="transfer" label="Till shorts to decide" to="/payroll/deductions" value={d ? d.shorts : "–"} note={<>{d?.shorts ? "waiting for you" : "all clear"}</>} />
        <Stat tone="green" icon="staff" label="On payroll" to="/payroll/people" value={d ? on.length : "–"} note={<>{missing.length ? `${missing.length} with details missing` : "details complete"}</>} />
      </div>
      {d && on.length === 0 && (
        <div className="inv-card pr-first"><span className="pr-gate-ic"><Icon name="spark" size={26} /></span><div><h3>Three steps to your first payslip</h3><ol><li><Link to="/payroll/people">Add pay details</Link> for each person: how they're paid and how much.</li><li><Link to="/hours">Check and approve hours</Link> for the period.</li><li>Start a pay run, check it, approve it, pay from your own bank.</li></ol></div></div>
      )}
      <div className="inv-card">
        <div className="inv-top"><h3>Pay runs</h3>{unpaid.length > 0 && <span className="pill warn">{unpaid.length} approved, not all paid</span>}</div>
        {d && d.runs.length === 0 && <div className="empty-note">No pay runs yet.</div>}
        {d && d.runs.length > 0 && <div className="inv-head pr-run-grid" aria-hidden><span>Run</span><span>Period</span><span>Pay day</span><span className="r">Earned</span><span className="r">Take-home</span><span className="r">Status</span></div>}
        {d?.runs.map((r) => <RunRow key={r.id} r={r} />)}
      </div>
      {start && d && <StartRun home={d} onClose={() => setStart(false)} />}
    </>
  );
}

function RunRow({ r }: { r: Run }) {
  const [label, tone] = RUN_STATUS[r.status];
  return (
    <Link to={`/payroll/run/${r.id}`} className={`inv-row pr-run-grid${r.status === "cancelled" ? " off" : ""}`}>
      <span className="nm"><b>{r.run_no}</b><small>{RUN_KIND[r.kind]} · {r.totals.people} {r.totals.people === 1 ? "person" : "people"}</small></span>
      <span>{r.kind === "bonus" ? "–" : span(r.from, r.to)}</span><span>{dayLong(r.pay_date)}</span>
      <span className="r">{money(r.totals.gross)}</span><span className="r oh">{money(r.totals.net)}</span>
      <span className="r"><span className={`badge ${tone}`}>{label}</span></span>
    </Link>
  );
}

function StartRun({ home, onClose }: { home: Home; onClose: () => void }) {
  const nav = useNavigate();
  const [ref] = useState(newRef);
  const [kind, setKind] = useState("regular");
  const [f, setF] = useState(home.next);
  const [who, setWho] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const people = home.people.filter((p) => p.on_payroll && (kind === "final" ? p.end_date : p.active));
  async function go() {
    setBusy(true); setError("");
    try {
      const r = await pay<Run>("start_pay_run", { p: { ref, kind, pay_date: f.pay_date, ...(kind === "regular" ? { from: f.from, to: f.to } : { staff_ids: who }) } });
      nav(`/payroll/run/${r.id}`);
    } catch (e) { setError(errText(e)); setBusy(false); }
  }
  return (
    <Modal title="Start a pay run" onClose={onClose}>
      <Choice value={kind} onChange={(v) => { setKind(v); setWho([]); }} options={[["regular", "Normal pay", "Everyone on payroll"], ["bonus", "Bonus", "On its own, between pay days"], ["final", "Final pay", "For someone who is leaving"]]} />
      {kind === "regular" && <div className="form-row"><Field label="First day"><input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field><Field label="Last day"><input type="date" className="input" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field></div>}
      {kind !== "regular" && (<div className="field"><label>{kind === "final" ? "Who is leaving" : "Who gets a bonus"}</label>
        {people.length === 0 ? <p className="small muted">{kind === "final" ? "Enter their last day under People & pay first." : "Nobody is on payroll yet."}</p> : <div className="pr-pick">{people.map((p) => <label key={p.id} className="check"><input type={kind === "final" ? "radio" : "checkbox"} name="who" checked={who.includes(p.id)} onChange={(e) => setWho(kind === "final" ? [p.id] : e.target.checked ? [...who, p.id] : who.filter((x) => x !== p.id))} /> {p.name}{p.end_date && <small className="muted"> last day {dayLong(p.end_date)}</small>}</label>)}</div>}</div>)}
      <Field label="Pay day"><input type="date" className="input" value={f.pay_date} onChange={(e) => setF({ ...f, pay_date: e.target.value })} /></Field>
      <p className="small muted">{kind === "final" ? "Pays the last hours and annual leave not taken, and takes off what they still owe. Add notice pay on the next screen. Their tax certificate is due within 14 days of leaving." : "Nothing is final yet. You check everything before you approve."}</p>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn primary block" disabled={busy || !f.pay_date || (kind !== "regular" && !who.length)} onClick={() => void go()}>{busy ? "Working it out…" : "Work it out"}</button>
    </Modal>
  );
}

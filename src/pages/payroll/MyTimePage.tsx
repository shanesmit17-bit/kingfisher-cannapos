import { useCallback, useEffect, useState } from "react";
import Icon from "../../components/Icon";
import ClockDialog from "../../components/payroll/ClockDialog";
import LeaveForm from "../../components/payroll/LeaveForm";
import SlipViewer from "../../components/payroll/SlipViewer";
import { useAuth } from "../../lib/auth";
import { ACTION_LABEL, type ClockAction } from "../../lib/clock";
import { getTill } from "../../lib/device";
import { useShopChoice } from "../../lib/products";
import { useBusinessSettings } from "../../lib/settings";
import { clockTime, dayName, errText, FLAG, hm, LEAVE_KIND, pay, span, type ClockState, type Leave, type LeaveLeft, type Sheet } from "../../lib/payroll";

interface Mine { clock: ClockState; week: Sheet; last_week: Sheet; shifts: { day: string; start: string; end: string; break: number }[]; leave: LeaveLeft; requests: Leave[] }
const NEXT = { out: ["in"], in: ["break", "out"], break: ["resume", "out"] } as const;

export default function MyTimePage() {
  const { state } = useAuth();
  const { shopId } = useShopChoice();
  const s = useBusinessSettings();
  const [d, setD] = useState<Mine | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [clock, setClock] = useState(false);
  const [which, setWhich] = useState<"week" | "last_week">("week");
  const load = useCallback(() => pay<Mine>("my_time").then((x) => { setD(x); setError(""); }).catch((e) => setError(errText(e))), []);
  useEffect(() => { void load(); }, [load]);
  if (state.status !== "ready") return null;
  const { staff } = state, lead = staff.role !== "budtender", till = getTill();
  async function act(a: Exclude<ClockAction, "status">) { setBusy(true); setError(""); try { const r = await pay<ClockState>("my_clock", { p_action: a, p_shop_id: staff.shop_id ?? shopId, p_at: null }); if (r?.ok === false) setError(r.error ?? "That didn't work."); await load(); } catch (e) { setError(errText(e)); } setBusy(false); }
  const c = d?.clock, w = d?.[which];
  return (
    <>
      <div className="ph"><div><h1>My time &amp; pay</h1><p>Your hours, shifts, leave and payslips.</p></div></div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className={`pr-mine ${c?.state ?? ""}`}>
        <span className="pr-gate-ic"><Icon name="clock" size={28} /></span>
        <div><small>{c?.state === "in" ? "Clocked in" : c?.state === "break" ? "On a break" : "Not clocked in"}</small><b>{c ? (c.state === "in" ? `Since ${clockTime(c.clock_in!)}` : c.state === "break" ? `Since ${clockTime(c.since!)}` : hm(c.minutes_today) + " today") : "…"}</b>{c && c.state !== "out" && <span>{hm(c.minutes_today)} today</span>}</div>
        <span className="row">{c && (lead ? NEXT[c.state].map((a) => <button key={a} className={`btn big ${a === "in" || a === "resume" ? "green" : a === "out" ? "ember" : ""}`} disabled={busy} onClick={() => void act(a)}>{ACTION_LABEL[a]}</button>) : till ? <button className="btn big green" onClick={() => setClock(true)}>Open the staff clock</button> : <span className="small">Clock in on the till at your shop.</span>)}</span>
      </div>
      {c && c.missing > 0 && <div className="notice">You forgot to clock out on {c.missing} shift{c.missing === 1 ? "" : "s"}. Tell your manager what time you left, so they can fix it.</div>}
      <div className="split2 pr-split">
        <div className="inv-card"><div className="inv-top"><h3>My hours</h3><div className="segmented" role="radiogroup" aria-label="Week"><button role="radio" aria-checked={which === "week"} onClick={() => setWhich("week")}>This week</button><button role="radio" aria-checked={which === "last_week"} onClick={() => setWhich("last_week")}>Last week</button></div></div>
          {w && <div className="pr-totals in"><div><small>Worked</small><b>{hm(w.totals.worked)}</b></div><div><small>Overtime</small><b>{hm(w.totals.overtime)}</b></div><div><small>Sunday &amp; holidays</small><b>{hm(w.totals.sunday + w.totals.holiday)}</b></div></div>}
          <div className="pr-days-list mine">{w?.days.map((x) => <div key={x.day} className="pr-day"><span className="dn"><b>{dayName(x.day)}</b>{x.leave && <small>{LEAVE_KIND[x.leave] ?? x.leave} leave</small>}</span><span className="es">{x.entries.map((e) => <span key={e.id}>{clockTime(e.in)} to {e.out ? clockTime(e.out) : "now"}</span>)}{x.flags.filter((f) => ["missing", "edited"].includes(f)).map((f) => <span key={f} className={`badge ${FLAG[f]![1]}`}>{f === "edited" ? "Changed by manager" : FLAG[f]![0]}</span>)}</span><b className="wk">{x.worked ? hm(x.worked) : "–"}</b><span className="ac">{x.approved_at && <Icon name="okcircle" size={16} />}</span></div>)}</div></div>
        <div className="pr-col">
          <div className="inv-card"><div className="inv-top"><h3>My next shifts</h3></div>{d && d.shifts.length === 0 && <div className="empty-note">No shifts planned yet.</div>}{d?.shifts.slice(0, 7).map((x) => <div key={x.day + x.start} className="inv-row pr-next"><b>{dayName(x.day)}</b><span className="oh">{x.start} to {x.end}</span></div>)}</div>
          <div className="inv-card"><div className="inv-top"><h3>My leave</h3><button className="btn small primary" onClick={() => setAsk(true)}>Ask for leave</button></div>
            <div className="pr-totals in"><div><small>Annual</small><b>{d?.leave.annual ?? "–"}</b></div><div><small>Sick</small><b>{d?.leave.sick ?? "–"}</b></div><div><small>Family</small><b>{d?.leave.family ?? "–"}</b></div></div>
            {d?.requests.map((l) => <div key={l.id} className="inv-row pr-leave"><span className="nm"><b>{LEAVE_KIND[l.kind]}</b><small>{l.from === l.to ? dayName(l.from) : span(l.from, l.to)}</small></span><span className={`badge ${l.status === "approved" ? "ok" : l.status === "pending" ? "warn" : ""}`}>{{ pending: "Waiting", approved: "Approved", declined: "Declined", cancelled: "Cancelled" }[l.status]}</span>{l.status === "pending" ? <button className="linkbtn" onClick={() => void pay("decide_leave", { p_id: l.id, p_action: "cancel" }).then(load).catch((e) => setError(errText(e)))}>Cancel</button> : <span />}</div>)}</div>
        </div>
      </div>
      <SlipViewer fn="my_payslips" title="My payslips" sub={`Only you${s.managers_view_payslips && !lead ? ", your shop's manager" : ""} and the owner can open these. Type your PIN. They can't be saved on this device, but the owner can email them to you.`} />
      {ask && <LeaveForm onClose={() => setAsk(false)} onDone={() => { setAsk(false); void load(); }} />}
      {clock && <ClockDialog me={{ id: staff.id, code: staff.staff_code ?? "" }} onClose={() => { setClock(false); void load(); }} />}
    </>
  );
}

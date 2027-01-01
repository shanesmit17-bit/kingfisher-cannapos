import { useCallback, useEffect, useState } from "react";
import Icon from "../Icon";
import { Field } from "../Controls";
import { Modal } from "./parts";
import { shopYmd } from "../../lib/checkout";
import { money } from "../../lib/products";
import { addDays, dayName, errText, hm, mondayOf, pay, span } from "../../lib/payroll";

interface Shift { id: string; staff_id: string; day: string; start: string; end: string; break: number; minutes: number; published: boolean }
interface R { staff: { id: string; name: string; role: string; minutes: number }[]; shifts: Shift[]; warnings: { staff_id: string; day: string | null; text: string }[]; leave: { staff_id: string; from: string; to: string }[]; holidays: Record<string, string>; minutes: number; cost_cents: number | null; last_week_sales_cents: number | null }

export default function Roster({ shop }: { shop: string }) {
  const [mon, setMon] = useState(() => mondayOf(shopYmd()));
  const [d, setD] = useState<R | null>(null);
  const [edit, setEdit] = useState<{ staff: string; day: string; s?: Shift } | null>(null);
  const [last, setLast] = useState({ start: "09:00", end: "18:00", brk: "60" });
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const load = useCallback(() => pay<R>("roster", { p_shop_id: shop, p_monday: mon }).then(setD).catch((e) => setError(errText(e))), [shop, mon]);
  useEffect(() => { setD(null); setError(""); void load(); }, [load]);
  const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(""), 3500); };
  const week = (a: string, done: (n: number) => string) => void pay<number>("roster_week", { p_shop_id: shop, p_monday: mon, p_action: a }).then((n) => { setError(""); flash(done(n)); return load(); }).catch((e) => setError(errText(e)));
  const days = Array.from({ length: 7 }, (_, i) => addDays(mon, i));
  const hidden = d?.shifts.filter((s) => !s.published).length ?? 0;
  const name = (id: string) => d?.staff.find((s) => s.id === id)?.name ?? "";
  return (<>
    <div className="pr-bar">
      <div className="pr-nav"><button className="btn small" aria-label="Week before" onClick={() => setMon(addDays(mon, -7))}><Icon name="left" size={16} /></button><b>{span(mon, addDays(mon, 6))}</b><button className="btn small" aria-label="Next week" onClick={() => setMon(addDays(mon, 7))}><Icon name="right" size={16} /></button></div>
      <span className="pr-gap" /><button className="btn" onClick={() => week("copy", (n) => (n ? `Copied ${n} shift${n === 1 ? "" : "s"} from last week.` : "Nothing to copy. Last week is empty, or everyone already has shifts."))}>Copy last week</button>
      <button className="btn primary" disabled={!hidden} onClick={() => week("publish", () => "Done. Staff see it under My time & pay.")}>{hidden ? `Show staff (${hidden} new)` : "Staff can see this"}</button>
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="inv-card pr-roster-wrap"><div className="pr-roster" role="table" aria-label="Roster">
      <div className="rh" role="row"><span role="columnheader">Person</span>{days.map((x) => <span key={x} role="columnheader" className={d?.holidays[x] ? "hol" : x === shopYmd() ? "now" : ""} title={d?.holidays[x]}>{dayName(x)}{d?.holidays[x] && <small>{d.holidays[x]}</small>}</span>)}</div>
      {d?.staff.map((p) => <div key={p.id} className="rr" role="row"><span role="rowheader"><b>{p.name}</b><small>{hm(p.minutes)}</small></span>
        {days.map((x) => { const sh = d.shifts.filter((s) => s.staff_id === p.id && s.day === x), off = d.leave.some((l) => l.staff_id === p.id && x >= l.from && x <= l.to), warn = d.warnings.filter((w) => w.staff_id === p.id && w.day === x && !d.holidays[x]);
          return <span key={x} role="cell" className={off ? "off" : ""}>{off && <em>Leave</em>}{sh.map((s) => <button key={s.id} className={`sh${s.published ? "" : " new"}${warn.length ? " warn" : ""}`} title={warn.map((w) => w.text).join(". ")} onClick={() => setEdit({ staff: p.id, day: x, s })}>{s.start}<br />{s.end}</button>)}{!sh.length && <button className="add" aria-label={`Add shift for ${p.name} on ${dayName(x)}`} onClick={() => setEdit({ staff: p.id, day: x })}>+</button>}</span>; })}</div>)}
    </div>{!d && !error && <div className="empty-note">Loading…</div>}{d?.staff.length === 0 && <div className="empty-note">Nobody works at this shop yet.</div>}</div>
    {d && <div className="split2 pr-split"><div className="inv-card"><div className="inv-top"><h3>Worth a look</h3></div>{d.warnings.length === 0 ? <div className="empty-note">Nothing stands out.</div> : <ul className="pr-problems">{d.warnings.map((w, i) => <li key={i} className="amber"><Icon name="alert" size={15} /><span><b>{name(w.staff_id)}</b>{w.day ? `, ${dayName(w.day)}` : ""}: {w.text}</span></li>)}</ul>}</div>
      <div className="inv-card"><div className="pr-totals in"><div><small>Planned hours</small><b>{hm(d.minutes)}</b></div>{d.cost_cents !== null && <div><small>About this much in pay</small><b>{money(d.cost_cents)}</b></div>}{d.last_week_sales_cents !== null && <div><small>Sales last week</small><b>{money(d.last_week_sales_cents)}</b></div>}</div></div></div>}
    {edit && <ShiftForm key={edit.s?.id ?? edit.day + edit.staff} {...edit} shop={shop} name={name(edit.staff)} last={last} onClose={() => setEdit(null)} onDone={(v) => { if (v) setLast(v); setEdit(null); void load(); }} />}
    {toast && <div className="toast" role="status">{toast}</div>}
  </>);
}

type Times = { start: string; end: string; brk: string };
function ShiftForm({ staff, day, s, shop, name, last, onClose, onDone }: { staff: string; day: string; s?: Shift; shop: string; name: string; last: Times; onClose: () => void; onDone: (v?: Times) => void }) {
  const [f, setF] = useState<Times>(s ? { start: s.start, end: s.end, brk: String(s.break) } : last);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(fn: string, args: Record<string, unknown>, v?: Times) { setBusy(true); setError(""); try { await pay(fn, args); onDone(v); } catch (e) { setError(errText(e)); setBusy(false); } }
  return (
    <Modal title={`${name}, ${dayName(day)}`} onClose={onClose}>
      <div className="form-row pr-three"><Field label="Start"><input type="time" className="input mono" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field><Field label="End"><input type="time" className="input mono" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field><Field label="Break (minutes)"><input className="input mono" inputMode="numeric" value={f.brk} onChange={(e) => setF({ ...f, brk: e.target.value.replace(/\D/g, "") })} /></Field></div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="pr-foot in">{s ? <button className="btn danger" disabled={busy} onClick={() => void run("delete_roster_shift", { p_id: s.id })}>Remove</button> : <span />}<button className="btn primary" disabled={busy || !f.start || !f.end} onClick={() => void run("save_roster_shift", { p_id: s?.id ?? null, p_shop_id: shop, p_staff_id: staff, p_day: day, p_start: f.start, p_end: f.end, p_break: Number(f.brk) || 0 }, f)}>Save shift</button></div>
    </Modal>
  );
}

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import Icon, { type IconName } from "../../components/Icon";
import { Field } from "../../components/Controls";
import { Avatar, Modal } from "../../components/payroll/parts";
import LeaveForm from "../../components/payroll/LeaveForm";
import Roster from "../../components/payroll/Roster";
import SlipViewer from "../../components/payroll/SlipViewer";
import { useAuth } from "../../lib/auth";
import { shopYmd } from "../../lib/checkout";
import { money, useShopChoice } from "../../lib/products";
import { useBusinessSettings } from "../../lib/settings";
import { addDays, canExport, clockTime, dayName, downloadCsv, errText, FLAG, hm, LEAVE_KIND, mondayOf, monthEnd, pay, shopMoment, span, type Leave, type LeaveLeft, type PayStatus, type Sheet, type SheetDay, type TimeEntry } from "../../lib/payroll";

type Tab = "sheets" | "roster" | "leave" | "report" | "slips";

// Hours & roster: what managers and owners use every week. No pay figures here, so no PIN.
export default function HoursPage() {
  const { state } = useAuth();
  const s = useBusinessSettings(false);
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [q, setQ] = useSearchParams();
  const role = state.status === "ready" ? state.staff.role : "manager";
  const [st, setSt] = useState<PayStatus | null>(null);
  useEffect(() => { void pay<PayStatus>("pay_status").then(setSt).catch(() => undefined); }, []);
  const tab = (q.get("tab") as Tab | null) ?? "sheets";
  const slipsTab = role === "manager" && !!st?.managers_view;
  const tabs: [Tab, string, IconName][] = [["sheets", "Timesheets", "clock"], ["roster", "Roster", "staff"], ["leave", "Leave", "leaf"], ["report", "Report", "analytics"], ...(slipsTab ? [["slips", "Payslips", "invoice"] as [Tab, string, IconName]] : [])];
  if (!s.payroll_on && st && !st.on) return <div className="card center-card"><h2>Payroll is switched off</h2><p className="muted">The owner can switch it on under Business settings, on the Payroll tab.</p></div>;
  return (
    <>
      <div className="ph"><div><h1>Hours &amp; roster</h1><p>Check hours, plan shifts and answer leave.</p></div>
        {canSwitch && shops.length > 1 && <select className="input pr-shop" aria-label="Shop" value={shopId} onChange={(e) => setShopId(e.target.value)}>{shops.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>}</div>
      <div className="bs-tabs" role="tablist">{tabs.map(([k, l, ic]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setQ(k === "sheets" ? {} : { tab: k })}><Icon name={ic} size={17} />{l}</button>)}</div>
      {shopId && tab === "sheets" && <Sheets key={shopId} shop={shopId} owner={role === "owner"} from={q.get("from")} to={q.get("to")} />}
      {shopId && tab === "roster" && <Roster key={shopId} shop={shopId} />}
      {shopId && tab === "leave" && <LeaveBoard key={shopId} shop={shopId} />}
      {tab === "report" && <Report />}
      {shopId && tab === "slips" && slipsTab && <TeamSlips shop={shopId} me={state.status === "ready" ? state.staff.id : ""} />}
    </>
  );
}

interface SheetData { people: Sheet[]; holidays: Record<string, string> }
function Sheets({ shop, owner, from, to }: { shop: string; owner: boolean; from: string | null; to: string | null }) {
  const today = shopYmd();
  const ok = from && to && /^\d{4}-\d\d-\d\d$/.test(from) && /^\d{4}-\d\d-\d\d$/.test(to);
  const [view, setView] = useState<"week" | "month">(ok && from !== mondayOf(from) ? "month" : "week");
  const [range, setRange] = useState<[string, string]>(ok ? [from, to] : [mondayOf(today), addDays(mondayOf(today), 6)]);
  const [d, setD] = useState<SheetData | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<{ p: Sheet; day: string; entry?: TimeEntry; log?: SheetDay["till_log"] } | null>(null);
  const [fill, setFill] = useState<Sheet | null>(null);
  const [hist, setHist] = useState<Sheet | null>(null);
  const [a, b] = range;
  const load = useCallback(() => pay<SheetData>("timesheets", { p_shop_id: shop, p_from: a, p_to: b }).then((x) => { setD(x); setError(""); }).catch((e) => setError(errText(e))), [shop, a, b]);
  useEffect(() => { setD(null); void load(); }, [load]);
  const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(""), 3500); };
  const move = (n: number) => { if (view === "week") setRange([addDays(a, 7 * n), addDays(a, 7 * n + 6)]); else { const first = n < 0 ? `${addDays(`${a.slice(0, 7)}-01`, -1).slice(0, 7)}-01` : addDays(monthEnd(a), 1); setRange([first, monthEnd(first)]); } };
  const pick = (v: "week" | "month") => { setView(v); setRange(v === "week" ? [mondayOf(a), addDays(mondayOf(a), 6)] : [`${a.slice(0, 7)}-01`, monthEnd(a)]); };
  async function act(fn: string, args: Record<string, unknown>, done: string) { setBusy(true); setError(""); try { await pay(fn, args); flash(done); await load(); } catch (e) { setError(errText(e)); } setBusy(false); }
  const ready = d?.people.filter((p) => p.can_approve !== false && p.totals.to_approve > 0 && !p.days.some((x) => x.entries.some((e) => e.status !== "done"))) ?? [];
  async function approveAll() { setBusy(true); setError(""); let n = 0; for (const p of ready) try { await pay("approve_hours", { p_staff_id: p.staff_id, p_from: a, p_to: b }); n++; } catch (e) { setError(`${p.name}: ${errText(e)}`); } if (n) flash(`Approved hours for ${n} ${n === 1 ? "person" : "people"}.`); await load(); setBusy(false); }
  const reopen = (p: Sheet, day: string) => { const why = prompt(`Reopen ${p.name}'s hours for ${dayName(day)}? Say why:`); if (why) void act("reopen_hours", { p_staff_id: p.staff_id, p_day: day, p_reason: why }, "Reopened."); };

  return (<>
    <div className="pr-bar">
      <div className="pr-nav"><button className="btn small" aria-label="Earlier" onClick={() => move(-1)}><Icon name="left" size={16} /></button><b>{span(a, b)}</b><button className="btn small" aria-label="Later" onClick={() => move(1)}><Icon name="right" size={16} /></button></div>
      <div className="segmented" role="radiogroup" aria-label="Period"><button role="radio" aria-checked={view === "week"} onClick={() => pick("week")}>Week</button><button role="radio" aria-checked={view === "month"} onClick={() => pick("month")}>Month</button></div>
      <span className="pr-gap" />{ready.length > 1 && <button className="btn green" disabled={busy} onClick={() => { if (confirm(`Approve and lock the hours of ${ready.length} people for ${span(a, b)}?`)) void approveAll(); }}>Approve all {ready.length}</button>}
    </div>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="inv-card">
      <div className="inv-head pr-sheet-grid" aria-hidden><span>Person</span><span className="r">Worked</span><span className="r">Overtime</span><span className="r">Sunday</span><span className="r">Holiday</span><span className="r">Status</span></div>
      {!d && !error && <div className="empty-note">Loading hours…</div>}
      {d && d.people.length === 0 && <div className="empty-note">Nobody works at this shop yet.</div>}
      {d?.people.map((p, i) => {
        const on = open === p.staff_id, worked = p.totals.worked > 0;
        return <div key={p.staff_id} className={on ? "pr-sheet on" : "pr-sheet"}>
          <button className="inv-row pr-sheet-grid" aria-expanded={on} onClick={() => setOpen(on ? null : p.staff_id)}><span className="br"><Avatar name={p.name} i={i} /><span className="nm"><b>{p.name}</b><small>{p.staff_code}</small></span></span><span className="r oh">{hm(p.totals.worked)}</span><span className="r">{hm(p.totals.overtime)}</span><span className="r">{hm(p.totals.sunday)}</span><span className="r">{hm(p.totals.holiday)}</span>
            <span className="r">{p.totals.problems > 0 ? <span className="badge danger">{p.totals.problems} to fix</span> : p.totals.to_approve > 0 ? <span className="badge warn">{p.totals.to_approve} to approve</span> : worked ? <span className="badge ok">Approved</span> : <span className="badge">No hours</span>}</span></button>
          {on && <div className="pr-days-list">
            {p.days.filter((x) => view === "week" || x.entries.length || x.leave || x.flags.length || x.rostered?.length || d.holidays[x.day]).map((x) => (
              <div key={x.day} className={`pr-day${x.approved_at ? " locked" : ""}`}>
                <span className="dn"><b>{dayName(x.day)}</b>{d.holidays[x.day] && <small>{d.holidays[x.day]}</small>}{x.leave && <small>{LEAVE_KIND[x.leave] ?? x.leave} leave</small>}{x.rostered?.map((r, k) => <small key={k}>Planned {r.start} to {r.end}</small>)}</span>
                <span className="es">{x.entries.map((e) => <button key={e.id} className="pr-entry" disabled={!!x.approved_at || p.can_approve === false} onClick={() => setEdit({ p, day: x.day, entry: e, log: x.till_log })}>{clockTime(e.in)} to {e.out ? clockTime(e.out) : "?"}{e.breaks.length > 0 && <small>{e.breaks.length} break{e.breaks.length === 1 ? "" : "s"}</small>}</button>)}
                  {x.entries.length === 0 && <span className="muted small">No hours</span>}{x.flags.map((f) => <span key={f} className={`badge ${FLAG[f]?.[1] ?? ""}`}>{FLAG[f]?.[0] ?? f}</span>)}</span>
                <b className="wk">{x.worked ? hm(x.worked) : "–"}</b>
                <span className="ac">{x.approved_at ? (owner ? <button className="linkbtn" title={`Approved by ${x.approved_by ?? ""}`} onClick={() => reopen(p, x.day)}>Reopen</button> : <span title={`Approved by ${x.approved_by ?? ""}`}><Icon name="lock" size={15} /></span>) : p.can_approve !== false && x.day <= today && <button className="linkbtn" onClick={() => setEdit({ p, day: x.day, log: x.till_log })}>Add</button>}</span>
              </div>))}
            <div className="pr-foot"><span className="row"><button className="btn small ghost" onClick={() => setHist(p)}>Changes made</button>{p.can_approve !== false && <button className="btn small" onClick={() => setFill(p)}>Fill normal hours</button>}</span>
              {p.can_approve === false ? <span className="small muted">The owner approves these hours.</span> : <button className="btn green" disabled={busy || !p.totals.to_approve} onClick={() => void act("approve_hours", { p_staff_id: p.staff_id, p_from: a, p_to: b }, `${p.name}'s hours are approved and locked.`)}>Approve {span(a, b)}</button>}</div>
          </div>}
        </div>; })}
    </div>
    {edit && <EditEntry {...edit} shop={shop} onClose={() => setEdit(null)} onDone={(m) => { setEdit(null); flash(m); void load(); }} />}
    {fill && <Fill p={fill} shop={shop} from={a} to={b > today ? today : b} onClose={() => setFill(null)} onDone={(n) => { setFill(null); flash(n ? `Filled in ${n} day${n === 1 ? "" : "s"}. Check them, then approve.` : "Nothing to fill in. Those days already have hours, leave or a holiday."); void load(); }} />}
    {hist && <History p={hist} from={a} to={b} onClose={() => setHist(null)} />}
    {toast && <div className="toast" role="status">{toast}</div>}
  </>);
}

function EditEntry({ p, day, entry, log, shop, onClose, onDone }: { p: Sheet; day: string; entry?: TimeEntry; log?: SheetDay["till_log"]; shop: string; onClose: () => void; onDone: (m: string) => void }) {
  const startDay = entry ? shopYmd(new Date(entry.in)) : day;
  const [t, setT] = useState({ in: entry ? clockTime(entry.in) : "", out: entry?.out ? clockTime(entry.out) : "" });
  const [br, setBr] = useState<{ s: string; e: string }[]>(entry?.breaks.map((b) => ({ s: clockTime(b.start), e: b.end ? clockTime(b.end) : "" })) ?? []);
  const [why, setWhy] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Times earlier than the start belong to the next morning.
  const at = (v: string) => { const x = shopMoment(startDay, v); return t.in && v < t.in ? new Date(x.getTime() + 86_400_000) : x; };
  async function run(f: () => Promise<unknown>, m: string) { setBusy(true); setError(""); try { await f(); onDone(m); } catch (e) { setError(errText(e)); setBusy(false); } }
  const good = t.in && t.out && why.trim().length > 2 && br.every((b) => b.s && b.e);
  return (
    <Modal title={`${p.name}, ${dayName(startDay)}`} onClose={onClose}>
      {log && <p className="notice small">The till shows activity from {log.from.length > 5 ? clockTime(log.from) : log.from} to {log.to.length > 5 ? clockTime(log.to) : log.to}. That can help you find the right time.</p>}
      <div className="form-row"><Field label="Started"><input type="time" className="input mono" value={t.in} onChange={(e) => setT({ ...t, in: e.target.value })} /></Field><Field label="Ended"><input type="time" className="input mono" value={t.out} onChange={(e) => setT({ ...t, out: e.target.value })} /></Field></div>
      {t.in && t.out && t.out < t.in && <p className="small muted">This ends the next morning.</p>}
      {br.map((b, i) => <div key={i} className="pr-break"><Field label={`Break ${i + 1} from`}><input type="time" className="input mono" value={b.s} onChange={(e) => setBr(br.map((x, k) => (k === i ? { ...x, s: e.target.value } : x)))} /></Field><Field label="to"><input type="time" className="input mono" value={b.e} onChange={(e) => setBr(br.map((x, k) => (k === i ? { ...x, e: e.target.value } : x)))} /></Field><button type="button" className="btn small ghost" aria-label={`Remove break ${i + 1}`} onClick={() => setBr(br.filter((_, k) => k !== i))}>✕</button></div>)}
      <button type="button" className="linkbtn" onClick={() => setBr([...br, { s: "", e: "" }])}>+ Add a break</button>
      <Field label="Why?"><input className="input" maxLength={200} value={why} onChange={(e) => setWhy(e.target.value)} placeholder="e.g. Forgot to clock out" /></Field>
      <p className="small muted">The old times are kept, and the person can see the change.</p>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="pr-foot in">{entry ? <button className="btn danger" disabled={busy || why.trim().length < 3} onClick={() => void run(() => pay("void_time_entry", { p_id: entry.id, p_reason: why }), "Shift removed.")}>Remove shift</button> : <span />}
        <button className="btn primary" disabled={busy || !good} onClick={() => void run(() => pay("save_time_entry", { p_id: entry?.id ?? null, p_staff_id: p.staff_id, p_in: shopMoment(startDay, t.in).toISOString(), p_out: at(t.out).toISOString(), p_breaks: br.map((b) => ({ start: at(b.s).toISOString(), end: at(b.e).toISOString() })), p_reason: why, p_shop_id: shop }), "Saved.")}>{busy ? "Saving…" : "Save"}</button></div>
    </Modal>
  );
}

function Fill({ p, shop, from, to, onClose, onDone }: { p: Sheet; shop: string; from: string; to: string; onClose: () => void; onDone: (n: number) => void }) {
  const [f, setF] = useState({ from, to, start: "09:00", why: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function go() { setBusy(true); setError(""); try { onDone(await pay<number>("fill_normal_hours", { p_staff_id: p.staff_id, p_from: f.from, p_to: f.to, p_start: f.start, p_reason: f.why, p_shop_id: shop })); } catch (e) { setError(errText(e)); setBusy(false); } }
  return (
    <Modal title={`Fill normal hours for ${p.name}`} onClose={onClose}>
      <p className="muted small">Adds their normal hours on their normal working days. Days with hours, leave or a public holiday are left alone.</p>
      <div className="form-row"><Field label="From"><input type="date" className="input" value={f.from} max={shopYmd()} onChange={(e) => setF({ ...f, from: e.target.value })} /></Field><Field label="To"><input type="date" className="input" value={f.to} max={shopYmd()} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field><Field label="Day starts at"><input type="time" className="input mono" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field></div>
      <Field label="Why?"><input className="input" value={f.why} maxLength={200} onChange={(e) => setF({ ...f, why: e.target.value })} placeholder="e.g. Worked before the staff clock was on" /></Field>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn primary block" disabled={busy || f.why.trim().length < 3 || !f.start} onClick={() => void go()}>{busy ? "Filling in…" : "Fill in"}</button>
    </Modal>
  );
}

interface Times { in?: string; out?: string | null; minutes?: number }
interface Change { day: string; action: string; reason: string; before: Times | null; after: Times | null; by: string; at: string }
function History({ p, from, to, onClose }: { p: Sheet; from: string; to: string; onClose: () => void }) {
  const [list, setList] = useState<Change[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void pay<Change[]>("time_history", { p_staff_id: p.staff_id, p_from: from, p_to: to }).then(setList).catch((e) => setError(errText(e))); }, [p, from, to]);
  const t = (x: Change["before"]) => (x?.in ? (x.minutes ? `${hm(x.minutes)} from ${clockTime(x.in)}` : `${clockTime(x.in)} to ${x.out ? clockTime(x.out) : "?"}`) : "");
  return <Modal title={`Changes to ${p.name}'s hours`} onClose={onClose}>{error && <div className="error">{error}</div>}{list?.length === 0 && <div className="empty-note">Nobody changed anything in this period.</div>}
    <ul className="pr-hist-list">{list?.map((c, i) => <li key={i}><b>{dayName(c.day)}: {c.action}</b><span>{[t(c.before), t(c.after)].filter(Boolean).join(" → ")}</span><small className="muted">"{c.reason}" by {c.by}, {new Date(c.at).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}</small></li>)}</ul></Modal>;
}

interface Board { people: { id: string; name: string; role: string; can_decide: boolean; left: LeaveLeft }[]; requests: Leave[] }
function LeaveBoard({ shop }: { shop: string }) {
  const [d, setD] = useState<Board | null>(null);
  const [error, setError] = useState("");
  const [add, setAdd] = useState(false);
  const load = useCallback(() => pay<Board>("leave_board", { p_shop_id: shop }).then(setD).catch((e) => setError(errText(e))), [shop]);
  useEffect(() => { void load(); }, [load]);
  const act = (l: Leave, a: string) => void pay("decide_leave", { p_id: l.id, p_action: a }).then(() => { setError(""); return load(); }).catch((e) => setError(errText(e)));
  const wait = d?.requests.filter((l) => l.status === "pending") ?? [], rest = d?.requests.filter((l) => l.status !== "pending") ?? [];
  return (<>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="split2 pr-split">
      <div className="inv-card"><div className="inv-top"><h3>Waiting for an answer</h3><button className="btn small" onClick={() => setAdd(true)}><Icon name="plus" size={15} /> Add leave for someone</button></div>
        {d && wait.length === 0 && <div className="empty-note">No leave requests waiting.</div>}
        {wait.map((l) => <div key={l.id} className="inv-row pr-leave"><span className="nm"><b>{l.name}</b><small>{LEAVE_KIND[l.kind]} · {l.days} day{l.days === 1 ? "" : "s"}{l.note ? ` · "${l.note}"` : ""}</small></span><span>{l.from === l.to ? dayName(l.from) : span(l.from, l.to)}</span>{l.can_decide ? <span className="row"><button className="btn small green" onClick={() => act(l, "approve")}>Approve</button><button className="btn small ghost" onClick={() => act(l, "decline")}>Decline</button></span> : <span className="small muted">Owner decides</span>}</div>)}
        {rest.length > 0 && <div className="pr-cash-h">Decided</div>}
        {rest.map((l) => <div key={l.id} className="inv-row pr-leave"><span className="nm"><b>{l.name}</b><small>{LEAVE_KIND[l.kind]} · {l.days} day{l.days === 1 ? "" : "s"}{l.doctor_note_on ? " · doctor's note seen" : ""}</small></span><span>{l.from === l.to ? dayName(l.from) : span(l.from, l.to)}</span><span className="row"><span className={`badge ${l.status === "approved" ? "ok" : ""}`}>{{ approved: "Approved", declined: "Declined", cancelled: "Cancelled", pending: "" }[l.status]}</span>{l.can_decide && l.status === "approved" && <>{l.kind === "sick" && !l.doctor_note_on && <button className="linkbtn" onClick={() => act(l, "doctor_note")}>Note seen</button>}<button className="linkbtn" onClick={() => { if (confirm("Cancel this leave?")) act(l, "cancel"); }}>Cancel</button></>}</span></div>)}
      </div>
      <div className="inv-card"><div className="inv-top"><h3>Days left</h3></div><div className="table-wrap"><table><thead><tr><th>Person</th><th className="num">Annual</th><th className="num">Sick</th><th className="num">Family</th></tr></thead><tbody>{d?.people.map((p) => <tr key={p.id}><td><b>{p.name}</b></td><td className="num">{p.left.annual ?? "–"}</td><td className="num">{p.left.sick ?? "–"}</td><td className="num">{p.left.family ?? "–"}</td></tr>)}</tbody></table></div><p className="small muted pr-in">A dash means the owner hasn't added their start date and pay yet.</p></div>
    </div>
    {add && d && <LeaveForm people={d.people.filter((p) => p.can_decide)} onClose={() => setAdd(false)} onDone={() => { setAdd(false); void load(); }} />}
  </>);
}

interface Rep { money: boolean; people: { id: string; name: string; shop: string | null; worked: number; overtime: number; sunday: number; holiday: number; leave_left: number | null; late: number; missed: number }[]; shops: { name: string; sales_cents: number; wages_cents: number }[] | null; head_office_cents: number | null }
function Report() {
  const today = shopYmd();
  const [f, setF] = useState<[string, string]>([`${today.slice(0, 7)}-01`, monthEnd(today)]);
  const [d, setD] = useState<Rep | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void pay<Rep>("payroll_report", { p_from: f[0], p_to: f[1] }).then((x) => { setD(x); setError(""); }).catch((e) => setError(errText(e))); }, [f]);
  return (<>
    <div className="pr-bar"><Field label="From"><input type="date" className="input" value={f[0]} onChange={(e) => e.target.value && setF([e.target.value, f[1]])} /></Field><Field label="To"><input type="date" className="input" value={f[1]} onChange={(e) => e.target.value && setF([f[0], e.target.value])} /></Field><span className="pr-gap" />{canExport() && d && <button className="btn" onClick={() => downloadCsv(`hours-${f[0]}-to-${f[1]}.csv`, [["Name", "Shop", "Hours", "Overtime", "Sunday", "Public holiday", "Times late", "Shifts missed", "Annual leave left"], ...d.people.map((p) => [p.name, p.shop ?? "", ...[p.worked, p.overtime, p.sunday, p.holiday].map((m) => (m / 60).toFixed(2)), p.late, p.missed, p.leave_left ?? ""])])}><Icon name="down" size={16} /> Spreadsheet (CSV)</button>}</div>
    {error && <div className="error" role="alert">{error}</div>}
    <div className="inv-card table-wrap"><div className="inv-top"><h3>Hours per person</h3></div><table><thead><tr><th>Person</th><th className="num">Worked</th><th className="num">Overtime</th><th className="num">Sunday</th><th className="num">Holiday</th><th className="num">Late</th><th className="num">Missed</th><th className="num">Leave left</th></tr></thead><tbody>{d?.people.map((p) => <tr key={p.id}><td><b>{p.name}</b><small className="pr-sub muted">{p.shop ?? "All branches"}</small></td><td className="num">{hm(p.worked)}</td><td className="num">{hm(p.overtime)}</td><td className="num">{hm(p.sunday)}</td><td className="num">{hm(p.holiday)}</td><td className="num">{p.late}</td><td className="num">{p.missed}</td><td className="num">{p.leave_left ?? "–"}</td></tr>)}</tbody></table></div>
    {d?.money && d.shops && <div className="inv-card table-wrap"><div className="inv-top"><h3>Wages against sales</h3><small className="muted">Approved pay runs, sales without VAT</small></div><table><thead><tr><th>Shop</th><th className="num">Sales</th><th className="num">Wages</th><th className="num">Share</th></tr></thead><tbody>{d.shops.map((s) => <tr key={s.name}><td><b>{s.name}</b></td><td className="num">{money(s.sales_cents)}</td><td className="num">{money(s.wages_cents)}</td><td className="num">{s.sales_cents > 0 ? `${((100 * s.wages_cents) / s.sales_cents).toFixed(1)}%` : "–"}</td></tr>)}{!!d.head_office_cents && <tr><td><b>Head office</b></td><td className="num">–</td><td className="num">{money(d.head_office_cents)}</td><td /></tr>}</tbody></table></div>}
  </>);
}

function TeamSlips({ shop, me }: { shop: string; me: string }) {
  const [people, setPeople] = useState<Board["people"]>([]);
  const [who, setWho] = useState("");
  useEffect(() => { void pay<Board>("leave_board", { p_shop_id: shop }).then((b) => { const l = b.people.filter((p) => p.role === "budtender" && p.id !== me); setPeople(l); setWho(l[0]?.id ?? ""); }).catch(() => undefined); }, [shop, me]);
  const p = people.find((x) => x.id === who);
  if (!p) return <div className="inv-card"><div className="empty-note">No budtenders at this shop yet.</div></div>;
  return <><div className="pr-bar"><select className="input pr-shop" aria-label="Budtender" value={who} onChange={(e) => setWho(e.target.value)}>{people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div><SlipViewer key={who} fn="staff_payslips" args={{ p_staff_id: who }} title={`${p.name}'s payslips`} sub="Type your own PIN. The owner can see that you looked." /></>;
}

import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Icon from "../../components/Icon";
import PayGate from "../../components/payroll/PayGate";
import { Modal, PayTabs } from "../../components/payroll/parts";
import { Choice, Field, Toggle } from "../../components/Controls";
import { newRef, shopYmd } from "../../lib/checkout";
import { money } from "../../lib/products";
import { centsOrNull, dayLong, DEBT_KIND, errText, pay, type Debt, type PayrollHome } from "../../lib/payroll";

export default function DeductionsPage() { return <PayGate><Inner /></PayGate>; }
function Inner() {
  const [list, setList] = useState<Debt[] | null>(null);
  const [people, setPeople] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState("");
  const [decide, setDecide] = useState<Debt | null>(null);
  const [add, setAdd] = useState(false);
  const [old, setOld] = useState(false);
  const load = useCallback(() => pay<Debt[]>("pay_debts_list").then(setList).catch((e) => setError(errText(e))), []);
  useEffect(() => { void load(); void pay<PayrollHome>("payroll_home").then((h) => setPeople(h.people.filter((p) => p.on_payroll))).catch(() => undefined); }, [load]);
  const pending = list?.filter((d) => d.status === "pending") ?? [], active = list?.filter((d) => d.status === "active") ?? [], done = list?.filter((d) => !["pending", "active"].includes(d.status)) ?? [];
  return (
    <>
      <div className="ph"><div><h1>Shorts &amp; loans</h1><p>Till shorts wait here for you. Nothing comes off anyone's pay until you say so.</p></div><button className="btn primary" disabled={!people.length} onClick={() => setAdd(true)}><Icon name="plus" size={18} /> Add advance or loan</button></div>
      <PayTabs shorts={pending.length} />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="inv-card">
        <div className="inv-top"><h3>Waiting for you</h3>{pending.length > 0 && <span className="pill warn">{pending.length}</span>}</div>
        {list && pending.length === 0 && <div className="empty-note">No till shorts to decide. Nice and tidy.</div>}
        {pending.map((d) => <div key={d.id} className="inv-row pr-short"><span className="pr-short-amt">{money(d.amount_cents ?? 0)}</span><span className="nm"><b>{d.name}</b><small>{[d.shop, d.till, dayLong(d.given_on)].filter(Boolean).join(" · ")}{d.cash_up_note ? ` · "${d.cash_up_note}"` : ""}</small></span><button className="btn small primary" onClick={() => setDecide(d)}>Decide</button></div>)}
      </div>
      <div className="inv-card">
        <div className="inv-top"><h3>Coming off pay</h3></div>
        {list && active.length === 0 && <div className="empty-note">Nothing is coming off anyone's pay.</div>}
        {active.map((d) => <div key={d.id} className="inv-row pr-debt"><span className="nm"><b>{d.name}</b><small>{DEBT_KIND[d.kind]}{d.description ? ` · ${d.description}` : ""}{d.payee ? ` · pay to ${d.payee}` : ""}</small></span><span>{d.per_pay_cents ? `${money(d.per_pay_cents)} each pay` : "As much as allowed"}</span><span className="r">{d.left_cents !== null ? <><b>{money(d.left_cents)}</b> left<small className="pr-sub muted">of {money(d.amount_cents ?? 0)}</small></> : "Until stopped"}</span>
          <button className="btn small ghost" onClick={() => { const why = prompt(d.kind === "shortage" ? "Write off the rest? Say why:" : "Stop this deduction? Say why:"); if (why) void pay("stop_pay_debt", { p_id: d.id, p_reason: why }).then(load).catch((e) => setError(errText(e))); }}>{d.kind === "shortage" ? "Write off rest" : "Stop"}</button></div>)}
      </div>
      {done.length > 0 && <div className="inv-card"><div className="inv-top"><h3>Finished</h3><button className="btn small ghost" onClick={() => setOld(!old)}>{old ? "Hide" : `Show ${done.length}`}</button></div>{old && done.map((d) => <div key={d.id} className="inv-row pr-debt"><span className="nm"><b>{d.name}</b><small>{DEBT_KIND[d.kind]} · {dayLong(d.given_on)}</small></span><span>{money(d.amount_cents ?? d.per_pay_cents ?? 0)}</span><span className="small muted">{d.decided_by ? `${d.decided_by}: ${d.decision_note ?? ""}` : ""}</span><span className="badge">{{ done: "Paid back", written_off: "Written off", stopped: "Stopped", pending: "", active: "" }[d.status]}</span></div>)}</div>}
      {decide && <Decide d={decide} known={people.some((p) => p.id === decide.staff_id)} onClose={() => setDecide(null)} onDone={() => { setDecide(null); void load(); }} />}
      {add && <AddDebt people={people} onClose={() => setAdd(false)} onDone={() => { setAdd(false); void load(); }} />}
    </>
  );
}

function Decide({ d, known, onClose, onDone }: { d: Debt; known: boolean; onClose: () => void; onDone: () => void }) {
  const [act, setAct] = useState("write_off");
  const [f, setF] = useState({ note: "", agreement_on: "", heard_note: "", per: "" });
  const [fault, setFault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = f.note.trim().length > 2 && (act === "write_off" || (f.agreement_on && f.heard_note.trim().length > 2 && fault && known && (!f.per || centsOrNull(f.per))));
  async function go() { setBusy(true); setError(""); try { await pay("decide_short", { p_id: d.id, p_action: act, p: { note: f.note, agreement_on: f.agreement_on || null, heard_note: f.heard_note, their_fault: fault, per_pay_cents: centsOrNull(f.per) } }); onDone(); } catch (e) { setError(errText(e)); setBusy(false); } }
  return (
    <Modal title={`${d.name}, short ${money(d.amount_cents ?? 0)}`} onClose={onClose}>
      <p className="muted small">{[d.shop, d.till, d.cash_up_at && new Date(d.cash_up_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })].filter(Boolean).join(" · ")}</p>
      <Choice value={act} onChange={setAct} options={[["write_off", "Write it off", "The shop takes the loss"], ["deduct", "Deduct it", "Comes off their pay"]]} />
      {act === "deduct" && (<>
        {!known && <div className="error">Add this person's pay details first. <Link to={`/payroll/people/${d.staff_id}`}>Open</Link></div>}
        <p className="small">The law asks for three things before you may deduct a loss:</p>
        <Field label="1. Signed agreement dated"><input type="date" className="input" value={f.agreement_on} onChange={(e) => setF({ ...f, agreement_on: e.target.value })} /></Field>
        <Field label="2. What did they say when you asked?"><textarea className="input" rows={2} maxLength={300} value={f.heard_note} onChange={(e) => setF({ ...f, heard_note: e.target.value })} /></Field>
        <Toggle label="3. It was their fault" hint="You may not deduct it otherwise" value={fault} onChange={setFault} />
        <Field label="Spread it: most per pay day (R, optional)"><input className="input mono" inputMode="decimal" placeholder="As much as allowed" value={f.per} onChange={(e) => setF({ ...f, per: e.target.value })} /></Field>
        <p className="small muted">Never more than a quarter of their pay at a time. The rest carries over by itself.</p>
      </>)}
      <Field label="Your reason"><input className="input" maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder={act === "deduct" ? "e.g. Third short this month" : "e.g. Small counting mistake"} /></Field>
      {error && <div className="error" role="alert">{error}</div>}
      <button className={`btn block ${act === "deduct" ? "ember" : "primary"}`} disabled={busy || !ok} onClick={() => void go()}>{act === "deduct" ? "Deduct from pay" : "Write it off"}</button>
    </Modal>
  );
}

function AddDebt({ people, onClose, onDone }: { people: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const [ref] = useState(newRef);
  const [f, setF] = useState({ staff_id: people[0]?.id ?? "", kind: "advance", amount: "", per: "", given_on: shopYmd(), agreement_on: "", description: "", payee: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const each = ["court", "medical", "other"].includes(f.kind);
  const set = (k: string, v: string) => setF({ ...f, [k]: v });
  async function go() { setBusy(true); setError(""); try { await pay("add_pay_debt", { p: { ref, staff_id: f.staff_id, kind: f.kind, amount_cents: centsOrNull(f.amount), per_pay_cents: centsOrNull(f.per), given_on: f.given_on, agreement_on: f.agreement_on || null, description: f.description, payee: f.payee } }); onDone(); } catch (e) { setError(errText(e)); setBusy(false); } }
  return (
    <Modal title="Add advance, loan or deduction" onClose={onClose}>
      <div className="form-row"><Field label="Who"><select className="input" value={f.staff_id} onChange={(e) => set("staff_id", e.target.value)}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field><Field label="What"><select className="input" value={f.kind} onChange={(e) => set("kind", e.target.value)}>{(["advance", "loan", "goods", "medical", "court", "other"] as const).map((k) => <option key={k} value={k}>{DEBT_KIND[k]}</option>)}</select></Field></div>
      <div className="form-row"><Field label={each ? "Total (R, empty = until stopped)" : "Amount (R)"}><input className="input mono" inputMode="decimal" value={f.amount} onChange={(e) => set("amount", e.target.value)} /></Field><Field label={each ? "Each pay day (R)" : "Each pay day (R, empty = all)"}><input className="input mono" inputMode="decimal" value={f.per} onChange={(e) => set("per", e.target.value)} /></Field></div>
      <div className="form-row"><Field label="Date given"><input type="date" className="input" value={f.given_on} onChange={(e) => set("given_on", e.target.value)} /></Field>{f.kind !== "court" && <Field label="Signed agreement dated"><input type="date" className="input" value={f.agreement_on} onChange={(e) => set("agreement_on", e.target.value)} /></Field>}</div>
      {each && <Field label="Pay it over to"><input className="input" value={f.payee} onChange={(e) => set("payee", e.target.value)} placeholder="e.g. Discovery Health" /></Field>}
      <Field label={f.kind === "goods" ? "What, and how many" : "Note (optional)"}><input className="input" maxLength={120} value={f.description} onChange={(e) => set("description", e.target.value)} /></Field>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn primary block" disabled={busy || !f.staff_id || !(centsOrNull(f.amount) || (each && centsOrNull(f.per)))} onClick={() => void go()}>{busy ? "Saving…" : "Save"}</button>
    </Modal>
  );
}

import { useCallback, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Icon from "../../components/Icon";
import PayGate from "../../components/payroll/PayGate";
import Payslip from "../../components/payroll/Payslip";
import { Card, Choice, Field, Toggle } from "../../components/Controls";
import { Modal } from "../../components/payroll/parts";
import { useCategories } from "../../components/payroll/useCategories";
import { money } from "../../lib/products";
import { shopYmd } from "../../lib/checkout";
import { useBusinessSettings } from "../../lib/settings";
import { BASIS, centsOrNull, dayLong, DAYS, DEBT_KIND, errText, GRADES, pay, randText, type Basis, type Debt, type LeaveLeft, type Slip } from "../../lib/payroll";

interface Profile { on_payroll: boolean; legal_name: string | null; job_title: string | null; birth_date: string | null; address: string | null; start_date: string; end_date: string | null; payslip_email: string | null; single_employer: boolean; overtime_agreed: boolean; commission_agreed: boolean; premiums_off: boolean; medical_members: number; retirement_cents: number; retirement_fund: string; pay_method: string }
interface Terms { id: string; effective_from: string; basis: Basis; rate_cents: number; commission_pct: number; category_pcts: Record<string, number>; hours_week: number; normal_days: number[]; wage_grade: string; clause10: boolean; note: string | null; by: string | null; now: boolean; min_cents: number; hourly_cents: number; created_at: string }
interface Person { id: string; name: string; role: string; staff_code: string; shop: string | null; profile: Profile | null; private: { id_type: string | null; id_last4: string | null; tax_last4: string | null; bank_last4: string | null; bank_name: string | null; branch_code: string | null; account_type: string | null }; terms: Terms[]; leave: LeaveLeft; openings: { kind: string; days: number; as_at: string }[]; debts: Debt[] }

export default function PersonPage() { const { id } = useParams(); return <PayGate><Inner key={id} id={id!} /></PayGate>; }
const blank = (p: Person): Profile => ({ on_payroll: true, legal_name: p.name, job_title: p.role === "manager" ? "Manager" : p.role === "owner" ? "Owner" : "Budtender", birth_date: null, address: null, start_date: "", end_date: null, payslip_email: null, single_employer: false, overtime_agreed: false, commission_agreed: false, premiums_off: false, medical_members: 0, retirement_cents: 0, retirement_fund: "provident", pay_method: "eft" });
type Tab = "pay" | "details" | "numbers" | "leave" | "slips";

function Inner({ id }: { id: string }) {
  const [p, setP] = useState<Person | null>(null);
  const [f, setF] = useState<Profile | null>(null);
  const [ret, setRet] = useState("");
  const [tab, setTab] = useState<Tab>("details");
  const [terms, setTerms] = useState(false);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(""), 3500); };
  const apply = useCallback((x: Person) => { setP(x); setF(x.profile ?? blank(x)); setRet(randText(x.profile?.retirement_cents)); }, []);
  useEffect(() => { void pay<Person>("pay_person", { p_staff_id: id }).then((x) => { apply(x); setTab(x.profile ? "pay" : "details"); }).catch((e) => setError(errText(e))); }, [id, apply]);
  const set = <K extends keyof Profile>(k: K, v: Profile[K]) => setF((x) => (x ? { ...x, [k]: v } : x));
  async function run(fn: string, args: Record<string, unknown>, done: string) {
    setBusy(true); setError("");
    try { apply(await pay<Person>(fn, args)); flash(done); setBusy(false); return true; } catch (e) { setError(errText(e)); setBusy(false); return false; }
  }
  if (!p || !f) return error ? <div className="error" role="alert">{error}</div> : <p className="muted">Loading…</p>;
  const now = p.terms.find((t) => t.now) ?? p.terms[0];
  const TABS: [Tab, string][] = [["pay", "Pay"], ["details", "Details"], ["numbers", "ID, tax & bank"], ["leave", "Leave"], ["slips", "Payslips"]];
  return (
    <>
      <div className="ph"><div><Link to="/payroll/people" className="po-back"><Icon name="chev" size={15} /> People &amp; pay</Link><h1>{p.name}</h1><p>{f.job_title ?? p.role} · {p.staff_code}{p.shop ? ` · ${p.shop}` : ""}</p></div></div>
      <div className="seg-tabs" role="tablist">{TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} disabled={!p.profile && k !== "details"} onClick={() => setTab(k)}>{l}</button>)}</div>
      {error && <div className="error" role="alert">{error}</div>}

      {tab === "pay" && (<>
        <div className="inv-card pr-now"><div className="inv-top"><h3>Pay now</h3><button className="btn small primary" onClick={() => setTerms(true)}><Icon name="plus" size={15} /> {now ? "Change pay" : "Set pay"}</button></div>
          {!now ? <div className="empty-note">No pay set yet.</div> : <div className="pr-totals in"><div><small>{BASIS[now.basis]}</small><b>{now.basis === "commission" ? `${Number(now.commission_pct)}%` : money(now.rate_cents)}</b></div><div><small>Worked out per hour</small><b>{money(now.hourly_cents)}</b></div><div><small>Legal minimum</small><b className={now.hourly_cents < now.min_cents ? "danger-text" : ""}>{money(now.min_cents)}</b></div><div><small>Commission</small><b>{Number(now.commission_pct) > 0 ? `${Number(now.commission_pct)}%` : "None"}</b></div><div><small>Week</small><b>{Number(now.hours_week)} h</b></div><div><small>Normal days</small><b>{now.normal_days.map((d) => DAYS[d - 1]).join(" ")}</b></div></div>}
          {now && now.hourly_cents < now.min_cents && <div className="error pr-in">This is below the legal minimum for a {GRADES.find(([g]) => g === now.wage_grade)?.[1].toLowerCase()}. A pay run will stop until it's raised.</div>}
          {now?.basis === "commission" && <div className="notice small pr-in">Commission only: the law still asks for the minimum wage for every hour worked. CannaPOS pays that, with commission on top.</div>}
        </div>
        {p.terms.length > 0 && <div className="inv-card"><div className="inv-top"><h3>Pay history</h3><small className="muted">Changes are dated. Nothing is ever overwritten.</small></div>{p.terms.map((t) => <div key={t.id} className="inv-row pr-hist"><span><b>From {dayLong(t.effective_from)}</b><small className="pr-sub muted">by {t.by ?? "–"}{t.note ? ` · ${t.note}` : ""}</small></span><span>{t.basis === "commission" ? "Commission only" : `${money(t.rate_cents)} ${t.basis === "hourly" ? "an hour" : "a month"}`}{Number(t.commission_pct) > 0 && `, ${Number(t.commission_pct)}% commission`}</span><span>{Number(t.hours_week)} h</span><span className="r">{t.now && <span className="badge ok">Now</span>}</span></div>)}</div>}
        {p.debts.length > 0 && <div className="inv-card"><div className="inv-top"><h3>Shorts &amp; loans</h3><Link className="btn small" to="/payroll/deductions">Open</Link></div>{p.debts.map((d) => <div key={d.id} className="inv-row pr-hist"><span><b>{DEBT_KIND[d.kind]}</b><small className="pr-sub muted">{dayLong(d.given_on)}</small></span><span>{d.amount_cents ? money(d.amount_cents) : `${money(d.per_pay_cents ?? 0)} each pay`}</span><span>{d.left_cents !== null ? `${money(d.left_cents)} left` : ""}</span><span className="r"><span className="badge">{d.status.replace("_", " ")}</span></span></div>)}</div>}
      </>)}

      {tab === "details" && (<div className="pr-form">
        <Card icon="idcard" title="Who they are" sub="As it must show on the payslip.">
          <Toggle label="On payroll" hint="Off keeps their history but leaves them out of new pay runs" value={f.on_payroll} onChange={(v) => set("on_payroll", v)} />
          <div className="form-row"><Field label="Full legal name"><input className="input" value={f.legal_name ?? ""} onChange={(e) => set("legal_name", e.target.value)} /></Field><Field label="Job title"><input className="input" value={f.job_title ?? ""} onChange={(e) => set("job_title", e.target.value)} /></Field></div>
          <div className="form-row"><Field label="Started on"><input type="date" className="input" value={f.start_date} onChange={(e) => set("start_date", e.target.value)} /></Field><Field label="Date of birth"><input type="date" className="input" value={f.birth_date ?? ""} onChange={(e) => set("birth_date", e.target.value || null)} /></Field><Field label="Last day (if leaving)"><input type="date" className="input" value={f.end_date ?? ""} onChange={(e) => set("end_date", e.target.value || null)} /></Field></div>
          <Field label="Home address"><textarea className="input" rows={2} value={f.address ?? ""} onChange={(e) => set("address", e.target.value)} /></Field>
          <div className="form-row"><Field label="Personal email for payslips"><input type="email" className="input" placeholder="Their own, never the shop's" value={f.payslip_email ?? ""} onChange={(e) => set("payslip_email", e.target.value)} /></Field><Field label="Paid by"><select className="input" value={f.pay_method} onChange={(e) => set("pay_method", e.target.value)}><option value="eft">EFT to their bank</option><option value="cash">Cash</option></select></Field></div>
        </Card>
        <Card icon="doc" title="Signed agreements" sub="Tick what you have on paper.">
          <Toggle label="Overtime" hint="They agreed in writing to work overtime" value={f.overtime_agreed} onChange={(v) => set("overtime_agreed", v)} />
          <Toggle label="Commission" hint="They agreed in writing to how commission works" value={f.commission_agreed} onChange={(v) => set("commission_agreed", v)} />
          <Toggle label="Works only for you" hint="Under 22 hours a week without this, SARS wants a flat 25% tax" value={f.single_employer} onChange={(v) => set("single_employer", v)} />
          <Toggle label="No extra pay for overtime, Sundays and holidays" hint="Only allowed above the yearly earnings limit (R269 600.90 from May 2026)" value={f.premiums_off} onChange={(v) => set("premiums_off", v)} />
        </Card>
        <Card icon="shield" title="Medical aid and retirement" sub="Leave at 0 if it doesn't apply.">
          <div className="form-row"><Field label="People on their medical aid"><input className="input mono" inputMode="numeric" value={f.medical_members} onChange={(e) => set("medical_members", Math.min(20, Number(e.target.value.replace(/\D/g, "")) || 0))} /></Field><Field label="Retirement each pay day (R)"><input className="input mono" inputMode="decimal" placeholder="0.00" value={ret} onChange={(e) => setRet(e.target.value)} /></Field><Field label="Kind of fund"><select className="input" value={f.retirement_fund} onChange={(e) => set("retirement_fund", e.target.value)}><option value="provident">Provident</option><option value="pension">Pension</option><option value="annuity">Retirement annuity</option></select></Field></div>
          <p className="small muted">The medical aid count gives their monthly tax credit. To take the medical aid payment itself off their pay, add it under Shorts &amp; loans.</p>
        </Card>
        <div className="pr-foot"><span className="small muted">{p.profile ? "" : "Save this first. Then set their pay."}</span><button className="btn primary" disabled={busy || !f.start_date || (ret.trim() !== "" && centsOrNull(ret) === null)} onClick={() => void run("save_pay_profile", { p_staff_id: id, p: { ...f, retirement_cents: centsOrNull(ret) ?? 0 } }, "Saved.").then((ok) => { if (ok && !p.terms.length) { setTab("pay"); setTerms(true); } })}>{busy ? "Saving…" : "Save details"}</button></div>
      </div>)}

      {tab === "numbers" && <Numbers p={p} busy={busy} save={(x) => run("save_pay_private", { p_staff_id: id, p: x }, "Saved and encrypted.")} onError={setError} />}
      {tab === "leave" && <Openings p={p} onSaved={() => { void pay<Person>("pay_person", { p_staff_id: id }).then(apply); flash("Saved."); }} />}
      {tab === "slips" && <Slips id={id} />}
      {terms && <TermsForm p={p} now={now} onClose={() => setTerms(false)} onSave={async (x) => { const ok = await run("add_pay_terms", { p_staff_id: id, p: x }, "Pay saved."); if (ok) setTerms(false); return ok; }} error={error} busy={busy} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function TermsForm({ p, now, onClose, onSave, error, busy }: { p: Person; now?: Terms; onClose: () => void; onSave: (x: Record<string, unknown>) => Promise<boolean>; error: string; busy: boolean }) {
  const s = useBusinessSettings(false);
  const cats = useCategories();
  const [from, setFrom] = useState(now ? shopYmd() : p.profile?.start_date ?? shopYmd());
  const [basis, setBasis] = useState<Basis>(now?.basis ?? "hourly");
  const [rate, setRate] = useState(randText(now?.rate_cents));
  const [pct, setPct] = useState(now ? String(Number(now.commission_pct)) : s.commission_on ? String(s.commission_pct) : "0");
  const [hours, setHours] = useState(String(Number(now?.hours_week ?? s.pay_hours_week)));
  const [days, setDays] = useState<number[]>(now?.normal_days ?? s.pay_normal_days);
  const [grade, setGrade] = useState(now?.wage_grade ?? (p.role === "manager" ? "manager" : "sales_assistant"));
  const [c10, setC10] = useState(now?.clause10 ?? false);
  const [note, setNote] = useState("");
  const [byCat, setByCat] = useState(Object.keys(now?.category_pcts ?? {}).length > 0);
  const [cp, setCp] = useState<Record<string, string>>(Object.fromEntries(Object.entries(now?.category_pcts ?? {}).map(([k, v]) => [k, String(v)])));
  const h = Number(hours.replace(",", ".")), c = centsOrNull(rate), perHour = basis === "hourly" ? c : basis === "monthly" && c && h ? Math.ceil((c * 12) / 52 / h) : null;
  const num = (v: string) => Number(v.replace(",", "."));
  return (
    <Modal wide title={`Pay for ${p.name}`} onClose={onClose}>
      <Choice value={basis} onChange={(v) => setBasis(v as Basis)} options={[["hourly", "Per hour", "Paid for the hours worked"], ["monthly", "Per month", "A fixed salary"], ["commission", "Commission only", "Minimum wage for the hours, plus commission"]]} />
      <div className="form-row">
        {basis !== "commission" && <Field label={basis === "hourly" ? "Rand an hour" : "Rand a month"}><input className="input mono" inputMode="decimal" autoFocus value={rate} placeholder="0.00" onChange={(e) => setRate(e.target.value)} /></Field>}
        <Field label="Commission on own sales (%)"><input className="input mono" inputMode="decimal" value={pct} onChange={(e) => setPct(e.target.value)} /></Field>
        <Field label="Starts on"><input type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
      </div>
      {num(pct) > 0 && !s.commission_on && <div className="notice small">Commission is switched off under Payroll settings, so this won't pay yet.</div>}
      {num(pct) > 0 && <Toggle label="Different commission per category" hint="Empty means the normal percentage" value={byCat} onChange={setByCat} />}
      {byCat && num(pct) > 0 && <div className="pr-cats">{cats.map((x) => <label key={x.id}><span>{x.name}</span><input className="input mono" inputMode="decimal" placeholder={pct} value={cp[x.id] ?? ""} onChange={(e) => setCp({ ...cp, [x.id]: e.target.value })} aria-label={`Commission for ${x.name}`} /></label>)}</div>}
      <div className="form-row">
        <Field label="Kind of job (for the legal minimum)"><select className="input" value={grade} onChange={(e) => setGrade(e.target.value)}>{GRADES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field label="Hours a week"><input className="input mono" inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value)} /></Field>
      </div>
      <div className="field"><label>Normal working days</label><div className="pr-days">{DAYS.map((d, i) => <button key={d} type="button" aria-pressed={days.includes(i + 1)} onClick={() => setDays(days.includes(i + 1) ? days.filter((x) => x !== i + 1) : [...days, i + 1].sort())}>{d}</button>)}</div><small className="muted">{days.length ? `${Number((h / days.length).toFixed(2))} hours a day.` : ""} {days.includes(7) ? "Sunday is a normal day, so it pays 1.5 times." : "Sunday isn't a normal day, so it pays double."}</small></div>
      {h > 0 && h <= 27 && <Toggle label="Written 27 hour agreement (clause 10)" hint="Higher hourly minimum, but no night allowance and no paid sick or family leave" value={c10} onChange={setC10} />}
      <Field label="Note (optional)"><input className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Yearly increase" /></Field>
      {perHour ? <p className="small muted">{basis === "monthly" && <>That is {money(perHour)} an hour. </>}Overtime pays {money(Math.round(perHour * 1.5))}.</p> : null}
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn primary block" disabled={busy || !from || !days.length || (basis !== "commission" && !c)} onClick={() => void onSave({ effective_from: from, basis, rate_cents: basis === "commission" ? 0 : c, commission_pct: num(pct) || 0, category_pcts: byCat ? Object.fromEntries(Object.entries(cp).filter(([, v]) => v.trim() !== "").map(([k, v]) => [k, num(v)])) : {}, hours_week: h, normal_days: days, wage_grade: grade, clause10: h <= 27 && c10, note })}>{busy ? "Saving…" : "Save pay"}</button>
    </Modal>
  );
}

function Numbers({ p, busy, save, onError }: { p: Person; busy: boolean; save: (x: Record<string, string>) => Promise<boolean>; onError: (m: string) => void }) {
  const v = p.private;
  const [f, setF] = useState({ id_type: v.id_type ?? "sa_id", id_number: "", tax_number: "", account_number: "", bank_name: v.bank_name ?? "", branch_code: v.branch_code ?? "", account_type: v.account_type ?? "current" });
  const [shown, setShown] = useState<Record<string, string>>({});
  const show = (which: string) => void pay<string>("reveal_pay_number", { p_staff_id: p.id, p_which: which }).then((x) => { setShown((s) => ({ ...s, [which]: x })); window.setTimeout(() => setShown((s) => { const { [which]: _gone, ...rest } = s; void _gone; return rest; }), 20_000); }).catch((e) => onError(errText(e)));
  const hint = (which: string, last: string | null) => last && <small className="pr-saved">Saved: <b className="mono">{shown[which] ?? `···· ${last}`}</b> {!shown[which] && <button type="button" className="linkbtn" onClick={() => show(which)}>Show</button>}</small>;
  return (
    <div className="pr-form"><Card icon="lock" title="ID, tax and bank" sub="Stored encrypted. Only the last 4 digits show. Every time you tap Show, it's logged.">
      <div className="form-row"><Field label="Kind of ID"><select className="input" value={f.id_type} onChange={(e) => setF({ ...f, id_type: e.target.value })}><option value="sa_id">SA ID</option><option value="passport">Passport</option></select></Field><Field label="ID or passport number"><input className="input mono" autoComplete="off" value={f.id_number} placeholder={v.id_last4 ? "Type to change" : ""} onChange={(e) => setF({ ...f, id_number: e.target.value })} />{hint("id", v.id_last4)}</Field><Field label="Income tax number"><input className="input mono" inputMode="numeric" autoComplete="off" value={f.tax_number} placeholder={v.tax_last4 ? "Type to change" : "10 digits"} onChange={(e) => setF({ ...f, tax_number: e.target.value })} />{hint("tax", v.tax_last4)}</Field></div>
      <div className="form-row"><Field label="Bank"><input className="input" value={f.bank_name} placeholder="e.g. Capitec" onChange={(e) => setF({ ...f, bank_name: e.target.value })} /></Field><Field label="Account number"><input className="input mono" inputMode="numeric" autoComplete="off" value={f.account_number} placeholder={v.bank_last4 ? "Type to change" : ""} onChange={(e) => setF({ ...f, account_number: e.target.value })} />{hint("bank", v.bank_last4)}</Field></div>
      <div className="form-row"><Field label="Branch code"><input className="input mono" inputMode="numeric" maxLength={6} value={f.branch_code} placeholder="6 digits" onChange={(e) => setF({ ...f, branch_code: e.target.value.replace(/\D/g, "") })} /></Field><Field label="Account type"><select className="input" value={f.account_type} onChange={(e) => setF({ ...f, account_type: e.target.value })}><option value="current">Current / cheque</option><option value="savings">Savings</option><option value="transmission">Transmission</option></select></Field></div>
      <button className="btn primary" disabled={busy || (f.branch_code !== "" && f.branch_code.length !== 6)} onClick={() => void save(f).then((ok) => { if (ok) setF((x) => ({ ...x, id_number: "", tax_number: "", account_number: "" })); })}>{busy ? "Saving…" : "Save numbers"}</button>
    </Card></div>
  );
}

function Openings({ p, onSaved }: { p: Person; onSaved: () => void }) {
  const [asAt, setAsAt] = useState(p.openings[0]?.as_at ?? shopYmd());
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(p.openings.map((o) => [o.kind, String(Number(o.days))])));
  const [error, setError] = useState("");
  async function save() {
    setError("");
    try { for (const k of ["annual", "sick", "family"]) if ((v[k] ?? "").trim() !== "") await pay("set_leave_opening", { p_staff_id: p.id, p_kind: k, p_days: Number(v[k]!.replace(",", ".")), p_as_at: asAt }); onSaved(); } catch (e) { setError(errText(e)); }
  }
  const L: [keyof LeaveLeft, string][] = [["annual", "Annual"], ["sick", "Sick"], ["family", "Family"]];
  return (
    <div className="pr-form"><Card icon="leaf" title="Leave left today" sub="Worked out from their start date, working days and leave taken.">
      <div className="pr-totals in">{L.map(([k, l]) => <div key={k}><small>{l}</small><b>{p.leave[k] === null ? "–" : `${p.leave[k]} days`}</b></div>)}</div>
    </Card><Card icon="clock" title="Opening balance" sub="Only if they worked for you before CannaPOS. Days still left on a date, from your old records.">
      <div className="form-row"><Field label="On this date"><input type="date" className="input" value={asAt} onChange={(e) => setAsAt(e.target.value)} /></Field>{L.map(([k, l]) => <Field key={k} label={`${l} days`}><input className="input mono" inputMode="decimal" value={v[k] ?? ""} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></Field>)}</div>
      {error && <div className="error" role="alert">{error}</div>}<button className="btn primary" onClick={() => void save()}>Save opening balance</button>
    </Card></div>
  );
}

function Slips({ id }: { id: string }) {
  const [slips, setSlips] = useState<Slip[] | null>(null);
  const [at, setAt] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => { void pay<{ slips: Slip[] }>("staff_payslips", { p_staff_id: id }).then((r) => setSlips(r.slips)).catch((e) => setError(errText(e))); }, [id]);
  if (error) return <div className="error">{error}</div>;
  if (!slips) return <p className="muted">Loading…</p>;
  if (!slips.length) return <div className="inv-card"><div className="empty-note">No payslips yet. They appear when you approve a pay run.</div></div>;
  return <div className="pr-slip-grid"><nav aria-label="Payslips">{slips.map((x, i) => <button key={x.id} aria-pressed={i === at} onClick={() => setAt(i)}><b>{dayLong(x.body.pay_date)}</b><small>{money(x.body.net)}</small></button>)}</nav><Payslip b={slips[at]!.body} /></div>;
}

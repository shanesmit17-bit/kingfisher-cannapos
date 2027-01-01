import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import Icon from "../../components/Icon";
import PayGate from "../../components/payroll/PayGate";
import Payslip from "../../components/payroll/Payslip";
import { Avatar, Modal, Problems } from "../../components/payroll/parts";
import { Field } from "../../components/Controls";
import { callFunction } from "../../lib/api";
import { newRef } from "../../lib/checkout";
import { money } from "../../lib/products";
import { canExport, centsOrNull, dayLong, downloadCsv, errText, hm, pay, RUN_KIND, RUN_STATUS, span, unitOf, type Run, type RunPerson, type SlipBody } from "../../lib/payroll";

export default function PayRunPage() { const { id } = useParams(); return <PayGate><Inner key={id} id={id!} /></PayGate>; }

type Step = "hours" | "extras" | "check" | "pay";
interface BankRow { staff_id: string; name: string; method: "eft" | "cash"; bank: string | null; branch: string | null; type: string | null; account: string | null; amount: number; reference: string; paid_at: string | null }
const LINE_KINDS: [string, string][] = [["bonus", "Bonus"], ["commission", "Commission"], ["allowance", "Allowance"], ["notice", "Notice pay"], ["correction", "Correction (plus or minus)"], ["deduction", "Take something off"]];

function Inner({ id }: { id: string }) {
  const nav = useNavigate();
  const [r, setR] = useState<Run | null>(null);
  const [step, setStep] = useState<Step>("hours");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState<{ staff: string; code?: string; amount?: string; label?: string } | null>(null);
  const [slip, setSlip] = useState<SlipBody | null>(null);
  const [cancel, setCancel] = useState(false);
  const [reason, setReason] = useState("");
  const flash = (m: string) => { setToast(m); window.setTimeout(() => setToast(""), 4500); };

  const act = useCallback(async (fn: string, args: Record<string, unknown>, done?: string) => {
    setBusy(true); setError("");
    try { const x = await pay<Run>(fn, args); setR(x); if (done) flash(done); setBusy(false); return x; } catch (e) { setError(errText(e)); setBusy(false); return null; }
  }, []);
  useEffect(() => {
    // An open run is worked out again on opening, so newly approved hours are in it.
    void pay<Run>("pay_run", { p_id: id }).then(async (x) => { setR(x); if (x.status === "draft") await act("rework_pay_run", { p_id: id }); else setStep("pay"); }).catch((e) => setError(errText(e)));
  }, [id, act]);

  const people = useMemo(() => r?.people ?? [], [r]);
  const inn = people.filter((p) => p.included);
  const reds = [...(r?.problems ?? []).filter((p) => p.level === "red").map((p) => p.text), ...inn.flatMap((p) => p.problems.filter((x) => x.level === "red").map((x) => `${p.name}: ${x.text}`))];
  const ambers = (r?.problems ?? []).filter((p) => p.level === "amber").length + inn.reduce((n, p) => n + p.problems.filter((x) => x.level === "amber").length, 0);
  if (!r) return error ? <div className="error" role="alert">{error}</div> : <p className="muted">Loading the pay run…</p>;
  const draft = r.status === "draft", t = r.totals;
  const [label, tone] = RUN_STATUS[r.status];
  const steps: [Step, string][] = draft ? [["hours", "Hours"], ["extras", "Extras"], ["check", "Check & approve"]] : [["pay", "Pay"], ["hours", "Hours"], ["extras", "Lines"]];

  async function approve() {
    const x = await act("approve_pay_run", { p_id: id, p_reason: reason, p_seen: r!.worked_out_at });
    if (!x) return;
    if (x.changed) return setError("Something changed while you were checking, so the figures were worked out again. Look once more, then approve.");
    setStep("pay"); flash("Approved and locked. Payslips are ready. Now pay from your own bank.");
  }

  return (
    <>
      <div className="ph">
        <div><Link to="/payroll" className="po-back"><Icon name="chev" size={15} /> Payroll</Link><h1>{r.run_no} <span className={`badge ${tone}`}>{label}</span></h1>
          <p>{RUN_KIND[r.kind]}{r.kind !== "bonus" && <> for {span(r.from, r.to)}</>}. Pay day {dayLong(r.pay_date)}.{r.approved_by && <> Approved by {r.approved_by}.</>}{r.cancel_reason && <> Cancelled: {r.cancel_reason}</>}</p></div>
        <div className="ph-actions">{draft && <button className="btn" disabled={busy} onClick={() => void act("rework_pay_run", { p_id: id }, "Worked out again.")}><Icon name="sync" size={17} /> Work out again</button>}
          {(draft || r.status === "approved") && t.paid === 0 && <button className="btn danger" onClick={() => { setReason(""); setCancel(true); }}>Cancel run</button>}</div>
      </div>
      <div className="pr-totals">
        <div><small>People</small><b>{t.people}</b></div><div><small>Total earned</small><b>{money(t.gross)}</b></div><div><small>PAYE + UIF off</small><b>{money(t.paye + t.uif)}</b></div>
        <div><small>Other deductions</small><b>{money(t.deductions)}</b></div><div className="net"><small>Take-home</small><b>{money(t.net)}</b></div><div><small>Cost to you</small><b>{money(t.cost)}</b></div>
      </div>
      <ol className="pr-steps">{steps.map(([k, l], i) => <li key={k}><button aria-current={step === k ? "step" : undefined} onClick={() => setStep(k)}><i>{draft ? i + 1 : "✓"}</i>{l}</button></li>)}</ol>
      {error && <div className="error" role="alert">{error}</div>}

      {step === "hours" && (
        <div className="inv-card table-wrap">
          <div className="inv-top"><h3>Hours in this run</h3><Link className="btn small" to={`/hours?from=${r.from}&to=${r.to}`}>Open timesheets</Link></div>
          <table><thead><tr><th>Person</th><th className="num">Normal</th><th className="num">Overtime</th><th className="num">Sunday</th><th className="num">Holiday</th><th className="num">Night</th><th className="num">Leave</th><th /></tr></thead>
            <tbody>{people.map((p) => { const red = p.problems.find((x) => x.level === "red" && /approved|clock-out/.test(x.text)); return (
              <tr key={p.staff_id} className={p.included ? "" : "pr-out"}>
                <td><b>{p.name}</b><small className="muted pr-sub">{p.included ? p.shop ?? "All branches" : `Left out: ${p.skip_reason}`}</small></td>
                <td className="num">{hm(p.minutes.ordinary)}</td><td className="num">{hm(p.minutes.overtime)}</td><td className="num">{hm(p.minutes.sunday)}</td><td className="num">{hm(p.minutes.holiday)}</td><td className="num">{p.minutes.night_hours ?? 0} h</td><td className="num">{hm(p.minutes.leave)}</td>
                <td className="num">{red ? <span className="badge danger">{red.text}</span> : draft && <button className="btn small ghost" disabled={busy} onClick={() => { if (p.included) { const why = prompt(`Why leave ${p.name} out of this run?`); if (why) void act("set_run_person", { p_id: id, p_staff_id: p.staff_id, p_included: false, p_reason: why }); } else void act("set_run_person", { p_id: id, p_staff_id: p.staff_id, p_included: true, p_reason: null }); }}>{p.included ? "Leave out" : "Put back"}</button>}</td>
              </tr>); })}</tbody></table>
          {draft && <div className="pr-foot"><span className="small muted">Only approved hours count. Missing someone? Add their pay details first.</span><button className="btn primary" onClick={() => setStep("extras")}>Next: extras<Icon name="right" size={17} /></button></div>}
        </div>
      )}

      {step === "extras" && (<>
        {inn.map((p, i) => <PersonLines key={p.staff_id} p={p} i={i} draft={draft} busy={busy} onAdd={() => setAdding({ staff: p.staff_id })} onRemove={(line) => void act("remove_pay_line", { p_line_id: line })}
          onFix={(c) => setAdding({ staff: p.staff_id, code: "paye_adjust", amount: (c / 100).toFixed(2), label: "Tax year check" })} />)}
        {draft && <div className="pr-foot"><span className="small muted">Add a bonus, a commission you worked out yourself, an allowance or a correction.</span><button className="btn primary" onClick={() => setStep("check")}>Next: check<Icon name="right" size={17} /></button></div>}
      </>)}

      {step === "check" && draft && (<>
        <div className={`inv-card pr-verdict ${reds.length ? "red" : ambers ? "amber" : "ok"}`}>
          <Icon name={reds.length ? "alert" : "okcircle"} size={28} />
          <div><h3>{reds.length ? `${reds.length} ${reds.length === 1 ? "thing" : "things"} to fix first` : ambers ? "Ready, with a few things to look at" : "All good. Ready to approve."}</h3><p className="muted small">{reds.length ? "Red stops the run. Fix it, then tap Work out again." : ambers ? "Amber doesn't stop you. Say why it's fine and carry on." : "Every check passed."}</p><Problems list={r.problems} /></div>
        </div>
        <div className="inv-card">
          <div className="inv-head pr-check-grid" aria-hidden><span>Person</span><span className="r">Earned</span><span className="r">PAYE</span><span className="r">UIF</span><span className="r">Other off</span><span className="r">Take-home</span><span /></div>
          {inn.map((p) => <div key={p.staff_id} className="pr-check"><div className="inv-row pr-check-grid"><span className="nm"><b>{p.name}</b><small>{p.job ?? ""}{p.tax.flat ? " · 25% tax (under 22 hours)" : ""}</small></span><span className="r">{money(p.gross)}</span><span className="r">{money(p.paye)}</span><span className="r">{money(p.uif)}</span><span className="r">{money(p.deductions)}</span><span className="r oh">{money(p.net)}</span>
            <span className="r"><button className="btn small" onClick={() => void pay<SlipBody>("trial_payslip", { p_id: id, p_staff_id: p.staff_id }).then(setSlip).catch((e) => setError(errText(e)))}>Trial payslip</button></span></div><Problems list={p.problems} /></div>)}
          <div className="pr-foot approve">
            {ambers > 0 && !reds.length && <Field label="Why is it fine to go on?"><input className="input" value={reason} maxLength={300} placeholder="e.g. First month, bank details coming" onChange={(e) => setReason(e.target.value)} /></Field>}
            <button className="btn green" disabled={busy || reds.length > 0 || (ambers > 0 && reason.trim().length < 3)} onClick={() => void approve()}><Icon name="lock" size={17} /> Approve and lock {money(t.net)}</button>
          </div>
        </div>
      </>)}

      {step === "pay" && !draft && (r.status === "cancelled" ? <div className="empty-note">This run was cancelled. Its payslips don't count.</div>
        : <PayStep r={r} busy={busy} onPaid={(ids) => void act("mark_paid", { p_id: id, p_staff_ids: ids }, "Marked as paid.")} onSlip={setSlip} reload={() => void act("pay_run", { p_id: id })} onError={setError} flash={flash} />)}

      {adding && <AddLine run={id} start={adding} name={people.find((p) => p.staff_id === adding.staff)?.name ?? ""} onClose={() => setAdding(null)} onDone={(x) => { setR(x); setAdding(null); flash("Added."); }} />}
      {slip && <Modal wide title={slip.employee.name} onClose={() => setSlip(null)}><Payslip b={slip} /></Modal>}
      {cancel && <Modal title={`Cancel ${r.run_no}?`} onClose={() => setCancel(false)}><p>{draft ? "Nothing was paid or sent. You can start a new run straight after." : "The payslips stop counting and the days open up again. Only do this if nobody has been paid."}</p>
        <Field label="Why?"><input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong period" /></Field>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn danger" disabled={busy || (!draft && reason.trim().length < 3)} onClick={() => { setBusy(true); void pay("cancel_pay_run", { p_id: id, p_reason: reason }).then(() => nav("/payroll")).catch((e) => { setError(errText(e)); setBusy(false); }); }}>Cancel this run</button></Modal>}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function PersonLines({ p, i, draft, busy, onAdd, onRemove, onFix }: { p: RunPerson; i: number; draft: boolean; busy: boolean; onAdd: () => void; onRemove: (id: string) => void; onFix: (cents: number) => void }) {
  const yc = p.tax.year_check, diff = yc ? yc.due_cents - yc.taken_cents : 0;
  return (
    <section className="inv-card pr-person">
      <div className="inv-top"><span className="br"><Avatar name={p.name} i={i} /><span className="nm"><b>{p.name}</b><small>{p.job ?? ""}</small></span></span><span className="row"><b className="pr-net">{money(p.net)}</b>{draft && <button className="btn small" disabled={busy} onClick={onAdd}><Icon name="plus" size={15} /> Add</button>}</span></div>
      <div className="pr-lines">{p.lines.length === 0 && <div className="empty-note">Nothing earned in this period.</div>}{p.lines.map((l) => (
        <div key={l.id} className={l.section}><span>{l.label}{l.qty ? <small>{Number(Number(l.qty).toFixed(2)).toLocaleString("en-ZA")} {unitOf(l.qty, l.unit)}{l.rate ? ` at ${money(l.rate)}` : ""}</small> : null}</span><b>{l.section === "deduction" ? "− " : ""}{money(l.amount)}</b>
          <span>{draft && l.manual && <button className="linkbtn" disabled={busy} onClick={() => onRemove(l.id)} aria-label={`Remove ${l.label}`}>Remove</button>}</span></div>))}</div>
      {yc && Math.abs(diff) >= 100 && <div className="pr-year"><Icon name="info" size={17} /><span><b>Tax year check.</b> Tax due on the whole year is {money(yc.due_cents)}, taken so far {money(yc.taken_cents)}. {diff > 0 ? "Short by" : "Too much by"} {money(Math.abs(diff))}.</span>{draft && <button className="btn small" onClick={() => onFix(diff)}>Add the difference</button>}</div>}
    </section>
  );
}

function AddLine({ run, start, name, onClose, onDone }: { run: string; start: { staff: string; code?: string; amount?: string; label?: string }; name: string; onClose: () => void; onDone: (r: Run) => void }) {
  const [ref] = useState(newRef);
  const [code, setCode] = useState(start.code ?? "bonus");
  const [amount, setAmount] = useState(start.amount ?? "");
  const [label, setLabel] = useState(start.label ?? "");
  const [agreed, setAgreed] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const cents = centsOrNull(amount), needs = code === "deduction" || code === "correction";
  async function save() {
    setBusy(true); setError("");
    try { onDone(await pay<Run>("add_pay_line", { p_id: run, p: { ref, staff_id: start.staff, code, amount_cents: cents, label, agreement_on: agreed || null } })); } catch (e) { setError(errText(e)); setBusy(false); }
  }
  return (
    <Modal title={`Add for ${name}`} onClose={onClose}>
      {code !== "paye_adjust" && <Field label="What is it?"><select className="input" value={code} onChange={(e) => setCode(e.target.value)}>{LINE_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>}
      <Field label="Amount (R)"><input className="input mono" inputMode="decimal" autoFocus value={amount} placeholder="0.00" onChange={(e) => setAmount(e.target.value)} /></Field>
      <Field label={needs ? "What for?" : "Name on the payslip (optional)"}><input className="input" maxLength={80} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={code === "correction" ? "e.g. Hours missed in December" : ""} /></Field>
      {code === "deduction" && <><Field label="Signed agreement dated"><input type="date" className="input" value={agreed} onChange={(e) => setAgreed(e.target.value)} /></Field><p className="small muted">For a loan, advance or till short, use Shorts &amp; loans instead. It keeps the balance for you.</p></>}
      {code === "correction" && <p className="small muted">Use a minus to take back pay from an earlier run, like -150.00. Tax and UIF follow by themselves.</p>}
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn primary block" disabled={busy || !cents || (needs && label.trim().length < 3) || (code === "deduction" && !agreed)} onClick={() => void save()}>{busy ? "Adding…" : "Add to this run"}</button>
    </Modal>
  );
}

function PayStep({ r, busy, onPaid, onSlip, reload, onError, flash }: { r: Run; busy: boolean; onPaid: (ids: string[]) => void; onSlip: (b: SlipBody) => void; reload: () => void; onError: (m: string) => void; flash: (m: string) => void }) {
  const [rows, setRows] = useState<BankRow[] | null>(null);
  const [sending, setSending] = useState(false);
  const [mailNote, setMailNote] = useState("");
  const people = (r.people ?? []).filter((p) => p.included);
  const unpaid = people.filter((p) => !p.paid_at);
  const withMail = people.filter((p) => p.email && p.slip_id);
  const copy = (v: string, what: string) => void navigator.clipboard.writeText(v).then(() => flash(`${what} copied.`), () => onError("Couldn't copy. Select it by hand."));
  const show = async () => { try { const x = await pay<BankRow[]>("pay_list", { p_id: r.id }); setRows(x); return x; } catch (e) { onError(errText(e)); return null; } };
  async function csv() {
    const x = rows ?? (await show()); if (!x) return;
    downloadCsv(`${r.run_no}-payments.csv`, [["Name", "Bank", "Branch code", "Account number", "Account type", "Amount", "Reference"], ...x.filter((b) => b.method === "eft").map((b) => [b.name, b.bank ?? "", b.branch ?? "", b.account ?? "", b.type ?? "", (b.amount / 100).toFixed(2), b.reference])]);
  }
  async function send(list: RunPerson[]) {
    setSending(true); setMailNote(""); let ok = 0;
    for (const p of list) {
      try {
        const x = (await callFunction("payslip-send", { slip_id: p.slip_id })) as { sent?: boolean; error?: string; not_configured?: boolean };
        if (x.sent) ok++; else { setMailNote(x.error ?? "Not sent."); if (x.not_configured) break; }
      } catch (e) { setMailNote(`${p.name}: ${errText(e)}`); }
    }
    setSending(false); if (ok) { flash(`${ok} payslip${ok === 1 ? "" : "s"} sent.`); reload(); }
  }
  const cash = rows?.filter((b) => b.method === "cash") ?? [], eft = rows?.filter((b) => b.method === "eft") ?? [];
  return (<>
    <div className="inv-card">
      <div className="inv-top"><h3>Pay and payslips</h3><span className="row">
        <button className="btn small" disabled={sending || !withMail.length} onClick={() => { if (confirm(`Email ${withMail.length} payslip${withMail.length === 1 ? "" : "s"}, each to the person's own address?`)) void send(withMail); }}>{sending ? "Sending…" : "Email all payslips"}</button>
        {unpaid.length > 0 && <button className="btn small green" disabled={busy} onClick={() => { if (confirm(`Mark ${unpaid.length} ${unpaid.length === 1 ? "person" : "people"} as paid? Do this after the money has left your bank.`)) onPaid(unpaid.map((p) => p.staff_id)); }}>Mark all as paid</button>}</span></div>
      {mailNote && <div className="notice small pr-in">{mailNote}</div>}
      {people.map((p, i) => (
        <div key={p.staff_id} className="inv-row pr-pay-grid"><span className="br"><Avatar name={p.name} i={i} /><span className="nm"><b>{p.name}</b><small>{p.emailed_at ? `Emailed ${new Date(p.emailed_at).toLocaleDateString("en-ZA", { day: "numeric", month: "short" })}` : p.email ?? "No email saved"}</small></span></span>
          <span className="r oh">{money(p.net)}</span><span>{p.paid_at ? <span className="badge ok">Paid</span> : <span className="badge warn">To pay</span>}</span>
          <span className="r pr-acts"><button className="btn small" onClick={() => void pay<SlipBody>("trial_payslip", { p_id: r.id, p_staff_id: p.staff_id }).then(onSlip).catch((e) => onError(errText(e)))}>Payslip</button>
            <button className="btn small ghost" disabled={sending || !p.email} onClick={() => { if (confirm(`Email this payslip to ${p.email}?`)) void send([p]); }}>Email</button>
            {!p.paid_at && <button className="btn small ghost" disabled={busy} onClick={() => onPaid([p.staff_id])}>Paid</button>}</span></div>))}
    </div>
    <div className="inv-card">
      <div className="inv-top"><div><h3>Payment list</h3><small className="muted">Pay from your own bank. CannaPOS never moves money. Opening this list is logged.</small></div><span className="row">{!rows && <button className="btn small" onClick={() => void show()}>Show bank details</button>}{canExport() && <button className="btn small" onClick={() => void csv()}><Icon name="down" size={15} /> Spreadsheet (CSV)</button>}</span></div>
      {rows && rows.length === 0 && <div className="empty-note">Nobody is owed money in this run.</div>}
      {eft.map((b) => <div key={b.staff_id} className="inv-row pr-bank"><span className="br"><span className="nm"><b>{b.name}</b><small>{b.account ? `${b.bank} · ${b.branch} · ${b.type ?? "account"}` : "No bank details saved"}</small></span></span>
        {b.account ? <button className="btn small mono" onClick={() => copy(b.account!, "Account number")}>{b.account}</button> : <Link className="btn small" to={`/payroll/people/${b.staff_id}`}>Add bank</Link>}
        <button className="btn small mono" onClick={() => copy((b.amount / 100).toFixed(2), "Amount")}>{money(b.amount)}</button><button className="btn small mono" onClick={() => copy(b.reference, "Reference")}>{b.reference}</button></div>)}
      {cash.length > 0 && <><div className="pr-cash-h">Paid in cash</div>{cash.map((b) => <div key={b.staff_id} className="inv-row pr-cash"><b>{b.name}</b><span className="oh">{money(b.amount)}</span><span className="sign">Signed by {b.name.split(" ")[0]}</span></div>)}</>}
    </div>
    {r.kind === "final" && <div className="notice"><b>Leaving someone?</b> Their tax certificate (IRP5) is due within 14 days. Your accountant makes it on SARS e@syFile from the year pack under SARS figures.</div>}
  </>);
}

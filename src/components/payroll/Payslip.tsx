import { money } from "../../lib/products";
import { BASIS, dayLong, hm, unitOf, type SlipBody } from "../../lib/payroll";

// A finished payslip on screen. There is no download, print or share on purpose (Shane, 1 Jan 2027): view it, or have it emailed.
export default function Payslip({ b }: { b: SlipBody }) {
  const earn = b.lines.filter((l) => l.section === "earning"), ded = b.lines.filter((l) => l.section === "deduction");
  const hours: [string, number | null | undefined][] = [["Normal", b.minutes.ordinary], ["Overtime", b.minutes.overtime], ["Sunday", b.minutes.sunday], ["Public holiday", b.minutes.holiday]];
  const detail = (l: SlipBody["lines"][number]) => (l.qty ? `${Number(Number(l.qty).toFixed(2)).toLocaleString("en-ZA")} ${unitOf(l.qty, l.unit)}${l.rate ? ` at ${money(l.rate)}` : ""}` : "");
  return (
    <article className="pslip" aria-label={`Payslip ${b.slip_no}`}>
      {b.trial && <div className="pslip-trial">Trial payslip. Not final until you approve the run.</div>}
      <header>
        <img src="/brand/kingfisher-logo-on-light.webp" alt="KingFisher CannaPOS" />
        <div><small>PAYSLIP</small><b>{b.slip_no}</b></div>
      </header>
      <div className="pslip-who">
        <div><small>Employer</small><b>{b.employer.name}</b><span>{b.employer.trading !== b.employer.name && <>{b.employer.trading}<br /></>}{b.employer.address}</span>{b.employer.paye_ref && <span>PAYE no. {b.employer.paye_ref}</span>}{b.employer.uif_ref && <span>UIF no. {b.employer.uif_ref}</span>}</div>
        <div><small>Employee</small><b>{b.employee.name}</b><span>{b.employee.job} · {b.employee.staff_code}</span>{b.employee.address && <span>{b.employee.address}</span>}{b.employee.id_last4 && <span>ID ending {b.employee.id_last4}</span>}{b.employee.tax_last4 && <span>Tax no. ending {b.employee.tax_last4}</span>}</div>
        <div><small>Period</small><b>{dayLong(b.from)} to {dayLong(b.to)}</b><span>Pay day {dayLong(b.pay_date)}</span><span>{BASIS[b.basis]}{b.rate_cents > 0 ? `: ${money(b.rate_cents)}` : ""}</span><span>Hour {money(b.hourly_cents)}, overtime {money(b.overtime_cents)}</span></div>
      </div>
      {hours.some(([, v]) => v) && <div className="pslip-hours">{hours.map(([l, v]) => <div key={l}><small>{l}</small><b>{hm(v)}</b></div>)}</div>}
      <div className="pslip-cols">
        <section><h4>Earned</h4>{earn.map((l, i) => <div key={i} className="pslip-row"><span>{l.label}{detail(l) && <small>{detail(l)}</small>}</span><b>{money(l.amount)}</b></div>)}<div className="pslip-row sum"><span>Total earned</span><b>{money(b.gross)}</b></div></section>
        <section><h4>Taken off</h4>{ded.map((l, i) => <div key={i} className="pslip-row"><span>{l.label}</span><b>{money(l.amount)}</b></div>)}{ded.length === 0 && <div className="pslip-row"><span>Nothing</span><b>{money(0)}</b></div>}<div className="pslip-row sum"><span>Total taken off</span><b>{money(b.deductions)}</b></div></section>
      </div>
      <div className="pslip-net"><span>Take-home pay<small>{b.pay_method === "cash" ? "Paid in cash" : b.bank ? `Paid to ${b.bank}` : "Paid by EFT"}</small></span><b>{money(b.net)}</b></div>
      <footer>
        <div><small>This tax year ({b.tax_year})</small><span>Earned {money(b.ytd.gross)} · PAYE {money(b.ytd.paye)} · UIF {money(b.ytd.uif)}</span></div>
        <div><small>Leave left</small><span>{b.leave.annual !== null ? `Annual ${b.leave.annual} days` : "Annual leave not set up"}{b.leave.sick !== null && ` · Sick ${b.leave.sick} days`}</span></div>
        <div><small>Your employer also pays</small><span>UIF {money(b.uif_employer)}{b.sdl > 0 && ` · SDL ${money(b.sdl)}`}</span></div>
        {b.note && <p>{b.note}</p>}
      </footer>
    </article>
  );
}

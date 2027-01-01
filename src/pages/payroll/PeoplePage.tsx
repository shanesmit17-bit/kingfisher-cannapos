import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import PayGate from "../../components/payroll/PayGate";
import { Avatar, PayTabs } from "../../components/payroll/parts";
import { money } from "../../lib/products";
import { BASIS, errText, pay, type PayPerson, type PayrollHome } from "../../lib/payroll";

export const payText = (p: PayPerson) => (!p.basis ? "Not set" : `${p.basis === "commission" ? "Commission" : `${money(p.rate_cents ?? 0)} ${p.basis === "hourly" ? "an hour" : "a month"}`}${Number(p.commission_pct) > 0 ? ` ${p.basis === "commission" ? "" : "+ "}${Number(p.commission_pct)}%` : ""}`);

export default function PeoplePage() { return <PayGate><Inner /></PayGate>; }
function Inner() {
  const [d, setD] = useState<PayrollHome | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { void pay<PayrollHome>("payroll_home").then(setD).catch((e) => setError(errText(e))); }, []);
  return (
    <>
      <div className="ph"><div><h1>People &amp; pay</h1><p>How each person is paid. Only you can see this page.</p></div></div>
      <PayTabs shorts={d?.shorts} />
      {error && <div className="error" role="alert">{error}</div>}
      <div className="inv-card">
        <div className="inv-head pr-ppl-grid" aria-hidden><span>Person</span><span>Pay</span><span>Hours a week</span><span>Still missing</span><span /></div>
        {!d && !error && <div className="empty-note">Loading…</div>}
        {d?.people.map((p, i) => (
          <Link key={p.id} to={`/payroll/people/${p.id}`} className={`inv-row pr-ppl-grid${p.active && (p.on_payroll || !p.has_profile) ? "" : " off"}`}>
            <span className="br"><Avatar name={p.name} i={i} /><span className="nm"><b>{p.name}</b><small>{p.job ?? p.role[0]!.toUpperCase() + p.role.slice(1)}{p.shop ? ` · ${p.shop}` : ""}{p.end_date ? " · leaving" : ""}</small></span></span>
            <span>{p.basis ? <b>{payText(p)}</b> : <span className="muted">Not set</span>}{p.basis && <small className="pr-sub muted">{BASIS[p.basis]}</small>}</span>
            <span>{p.hours_week ? `${Number(p.hours_week)} h` : "–"}</span>
            <span>{p.has_profile && !p.on_payroll ? <span className="badge">Not on payroll</span> : p.missing.length ? <span className="badge warn">{p.missing.join(", ")}</span> : <span className="badge ok">Complete</span>}</span>
            <span className="r"><span className="btn small">{p.has_profile ? "Open" : "Add pay"}</span></span>
          </Link>))}
      </div>
    </>
  );
}

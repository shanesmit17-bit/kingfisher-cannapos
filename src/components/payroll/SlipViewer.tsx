import { useEffect, useState, type FormEvent } from "react";
import Icon from "../Icon";
import { PinInput } from "../PinInput";
import Payslip from "./Payslip";
import { dayLong, errText, pay, type Slip } from "../../lib/payroll";
import { money } from "../../lib/products";

type Answer = { ok: boolean; error?: string; slips?: Slip[] };
const IDLE = 60;

// Payslips behind a PIN, asked every time. They close after 60 quiet seconds so nobody reads over a shoulder at the till.
export default function SlipViewer({ fn, args = {}, title, sub }: { fn: "my_payslips" | "staff_payslips"; args?: Record<string, unknown>; title: string; sub: string }) {
  const [pin, setPin] = useState("");
  const [slips, setSlips] = useState<Slip[] | null>(null);
  const [at, setAt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  useEffect(() => {
    if (!slips) return;
    let t = 0;
    const close = () => { setSlips(null); setNote("Closed after 60 quiet seconds. Type your PIN to open again."); };
    const reset = () => { window.clearTimeout(t); t = window.setTimeout(close, IDLE * 1000); };
    const hide = () => { if (document.hidden) setSlips(null); };
    reset();
    const ev = ["pointerdown", "pointermove", "keydown", "scroll", "touchstart"];
    ev.forEach((e) => window.addEventListener(e, reset, true)); document.addEventListener("visibilitychange", hide);
    return () => { window.clearTimeout(t); ev.forEach((e) => window.removeEventListener(e, reset, true)); document.removeEventListener("visibilitychange", hide); };
  }, [slips]);

  async function open(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(""); setNote("");
    try { const r = await pay<Answer>(fn, { ...args, p_pin: pin }); if (r.ok) { setSlips(r.slips ?? []); setAt(0); } else setError(r.error ?? "That PIN is wrong"); } catch (x) { setError(errText(x)); }
    setPin(""); setBusy(false);
  }

  if (!slips) return (
    <form className="inv-card pr-pinbox" onSubmit={(e) => void open(e)}>
      <span className="pr-gate-ic"><Icon name="lock" size={24} /></span>
      <div><h3>{title}</h3><p className="muted small">{sub}</p></div>
      <PinInput id={`slip-${fn}`} value={pin} onChange={setPin} />
      {error && <div className="error" role="alert">{error}</div>}{note && <div className="notice small">{note}</div>}
      <button className="btn primary" disabled={busy || pin.length !== 6}>{busy ? "Opening…" : "Show payslips"}</button>
    </form>
  );
  const s = slips[at];
  return (
    <div className="pr-slips">
      <div className="row-between"><h3>{title}</h3><button className="btn small" onClick={() => setSlips(null)}><Icon name="lock" size={15} /> Close</button></div>
      {!s ? <div className="empty-note">No payslips yet. They show here as soon as the owner approves a pay run.</div> : (
        <div className="pr-slip-grid">
          <nav aria-label="Payslips">{slips.map((x, i) => <button key={x.id} aria-pressed={i === at} onClick={() => setAt(i)}><b>{dayLong(x.body.pay_date)}</b><small>{money(x.body.net)}</small></button>)}</nav>
          <Payslip b={s.body} />
        </div>)}
    </div>
  );
}

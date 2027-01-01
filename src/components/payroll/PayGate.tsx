import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import Icon from "../Icon";
import { PinInput } from "../PinInput";
import { errText, onPayLocked, pay, type PayStatus } from "../../lib/payroll";

// Pay screens open for 10 minutes after the owner types their PIN. The database checks this on every call; this is the door.
// When the time is up the PIN comes back on top, and what was being typed stays underneath.
export default function PayGate({ children }: { children: ReactNode }) {
  const [st, setSt] = useState<PayStatus | null>(null);
  const [until, setUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [seen, setSeen] = useState(false);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const open = until > now;

  const check = useCallback(() => pay<PayStatus>("pay_status").then((s) => { setSt(s); if (s.open_until) { setUntil(Date.parse(s.open_until)); setSeen(true); } }).catch((e) => setError(errText(e))), []);
  useEffect(() => { void check(); }, [check]);
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);
  useEffect(() => onPayLocked(() => setUntil(0)), []);

  async function unlock(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await pay<{ ok: boolean; error?: string; until?: string }>("pay_unlock", { p_pin: pin });
      if (r.ok && r.until) { setNow(Date.now()); setUntil(Date.parse(r.until)); setSeen(true); } else setError(r.error ?? "That PIN is wrong");
    } catch (x) { setError(errText(x)); }
    setPin(""); setBusy(false);
  }
  const left = Math.max(0, Math.ceil((until - now) / 1000));

  return (
    <>
      {st && st.on && !st.two_step && <div className="pr-test" role="note"><Icon name="alert" size={18} /><span><b>Test data only.</b> Switch on two-step sign-in before you add real staff details.</span></div>}
      {open && <div className="pr-open"><span className="pill ok"><Icon name="lock" size={14} /> Pay is open, {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} left</span><button className="linkbtn" onClick={() => { setUntil(0); void pay("pay_lock_now").catch(() => undefined); }}>Close now</button></div>}
      {seen && <div className="pr-under" inert={!open} hidden={!open}>{children}</div>}
      {!open && (
        <div className="card center-card pr-gate">
          <span className="pr-gate-ic"><Icon name="lock" size={30} /></span>
          {st && !st.on ? (<><h2>Payroll is switched off</h2><p className="muted">Switch it on under Business settings, on the Payroll tab.</p><Link className="btn primary" to="/settings?tab=payroll">Open settings</Link></>)
            : st && !st.has_pin ? (<><h2>You need a PIN first</h2><p className="muted">Pay opens with your own 6 digit PIN. Set yours under People &amp; logins, then come back.</p><Link className="btn primary" to="/staff">Set my PIN</Link></>)
            : (<form className="form" onSubmit={(e) => void unlock(e)}>
                <div><h2>{seen ? "Still there?" : "Open pay"}</h2><p className="muted">{seen ? "Pay closes after 10 minutes. Type your PIN to carry on where you were." : "Type your PIN. Pay stays open for 10 minutes, only for you."}</p></div>
                <PinInput id="pay-pin" value={pin} onChange={setPin} />
                {error && <div className="error" role="alert">{error}</div>}
                <button className="btn primary block" disabled={busy || !st || pin.length !== 6}>{busy ? "Checking…" : "Open pay"}</button>
              </form>)}
        </div>
      )}
    </>
  );
}

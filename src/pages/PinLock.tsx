import { useState, type FormEvent } from "react";
import { BrandPanel } from "../components/Brand";
import { PinInput } from "../components/PinInput";
import { OnlineStatus } from "../components/Online";
import { useAuth } from "../lib/auth";
import { getTill } from "../lib/device";
import { checkPin, useOutbox } from "../lib/offline";
import { useClock } from "../lib/useOnline";

// The till locked while the internet was down. The PIN is checked on this device, so selling can carry on.
export default function PinLock() {
  const { state, unlock, signOut } = useAuth();
  const clock = useClock();
  const till = getTill();
  const waiting = useOutbox().filter((o) => o.tillId === till?.tillId).length;
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (state.status !== "ready") return null;
  const { staff } = state;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    const r = await checkPin(staff.staff_code, pin);
    setBusy(false); setPin("");
    if (r.result === "ok") unlock();
    else if (r.result === "wrong") setError(`Wrong PIN. ${r.left} ${r.left === 1 ? "try" : "tries"} left before the till signs you out.`);
    else void signOut();
  }

  return (
    <div className="split">
      <BrandPanel />
      <main className="panel">
        <div className="meta">{till ? `${till.tillName} · ${till.shopName}` : ""} · {clock}</div>
        <div className="inner">
          <div>
            <div className="eyebrow">Till locked · offline</div>
            <h1 style={{ marginTop: 10 }}>{staff.full_name.split(" ")[0]}, enter your PIN</h1>
            <p className="muted" style={{ marginTop: 6 }}>The internet is down, so the till stays open for you. Sales keep working and send themselves when it's back.</p>
          </div>
          <form className="form" onSubmit={submit}>
            <div className="field">
              <label htmlFor="lock-pin">PIN for <span className="mono">{staff.staff_code}</span></label>
              <PinInput id="lock-pin" value={pin} onChange={setPin} />
            </div>
            {error && <div className="error" role="alert">{error}</div>}
            <button className="btn primary block" disabled={busy || pin.length !== 6}>{busy ? "Checking…" : "Unlock till"}</button>
          </form>
          {waiting > 0 && <div className="notice small">{waiting} offline {waiting === 1 ? "sale is" : "sales are"} waiting to send.</div>}
          <div className="status">
            <OnlineStatus />
            <button className="linkbtn" onClick={() => { if (confirm("Sign out? Signing in again needs the internet.")) void signOut(); }}>Not {staff.full_name.split(" ")[0]}? Sign out</button>
          </div>
        </div>
      </main>
    </div>
  );
}

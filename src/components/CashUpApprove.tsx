import { useState } from "react";
import { supabase, friendlyError } from "../lib/supabase";

/** Approve a cash-up that has a difference. A signed-in manager/owner taps once; anyone else
 *  asks a manager or owner to type their staff code and PIN on the spot. Enforced server-side. */
export default function CashUpApprove({ id, lead, onDone }: { id: string; lead: boolean; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function go() {
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("approve_cash_up", lead ? { p_id: id } : { p_id: id, p_staff_code: code.trim(), p_pin: pin });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    const r = data as { ok?: boolean; error?: string } | null;
    if (r && r.ok === false) { setPin(""); return setError(r.error ?? "That did not work"); }
    onDone();
  }

  return (
    <div className="cu-approve">
      {!lead && (
        <div className="form-row">
          <div className="field"><label htmlFor={`ac-${id}`}>Manager or owner staff code</label><input id={`ac-${id}`} className="input mono" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /></div>
          <div className="field"><label htmlFor={`ap-${id}`}>Their PIN</label><input id={`ap-${id}`} className="input mono" type="password" inputMode="numeric" autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value)} /></div>
        </div>
      )}
      {error && <div className="error small" role="alert">{error}</div>}
      <button className="btn primary small" disabled={busy || (!lead && (!code.trim() || !pin))} onClick={() => void go()}>{busy ? "Approving…" : lead ? "Approve this cash-up" : "Approve with manager PIN"}</button>
    </div>
  );
}

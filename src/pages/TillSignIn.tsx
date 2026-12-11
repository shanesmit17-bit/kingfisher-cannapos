import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { BrandPanel } from "../components/Brand";
import { PinInput } from "../components/PinInput";
import { OnlineStatus } from "../components/Online";
import { getTill } from "../lib/device";
import { supabase, friendlyError } from "../lib/supabase";
import { useClock } from "../lib/useOnline";
import { rememberPin } from "../lib/offline";

import { SUPABASE_KEY, SUPABASE_URL } from "../lib/supabase";

const FN_URL = `${SUPABASE_URL}/functions/v1/pin-login`;

export default function TillSignIn() {
  const till = getTill();
  const clock = useClock();
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!till) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(FN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
        body: JSON.stringify({ staff_code: code, pin, till_id: till.tillId, till_secret: till.tillSecret }),
      });
      const body = (await res.json().catch(() => ({}))) as { token_hash?: string; error?: string };
      if (!res.ok || !body.token_hash) throw new Error(body.error ?? "Sign-in failed. Try again.");
      // The PIN was right: keep a slow salted hash so the till can be unlocked during load-shedding.
      await rememberPin(code, pin);
      const { error: otpErr } = await supabase.auth.verifyOtp({ token_hash: body.token_hash, type: "magiclink" });
      if (otpErr) throw otpErr;
    } catch (err) {
      setError(friendlyError(err));
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="split">
      <BrandPanel />
      <main className="panel">
        <div className="meta">{till ? `${till.tillName} · ${till.shopName}` : "Unregistered device"} · {clock}</div>
        <div className="inner">
          <div>
            <div className="eyebrow">Staff sign-in</div>
            <h1 style={{ marginTop: 10 }}>Welcome back</h1>
            <p className="muted" style={{ marginTop: 6 }}>Sign in to open your till for the shift.</p>
          </div>
          {till ? (
            <form className="form" onSubmit={submit}>
              <div className="field">
                <label htmlFor="code">Staff ID</label>
                <input id="code" className="input mono" placeholder="GS-0001" autoComplete="username" autoCapitalize="characters"
                  value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} required />
              </div>
              <div className="field">
                <label htmlFor="pin">PIN</label>
                <PinInput id="pin" value={pin} onChange={setPin} />
              </div>
              {error && <div className="error" role="alert">{error}</div>}
              <button className="btn primary block" disabled={busy || pin.length !== 6 || !code}>{busy ? "Opening…" : "Open till"}</button>
            </form>
          ) : (
            <div className="notice">
              This device isn't a registered till yet. A manager or the owner signs in below and registers it under <b>Tills</b>.
            </div>
          )}
          <div className="status">
            <OnlineStatus signIn />
            <Link to="/manager">Manager or owner sign-in</Link>
          </div>
        </div>
      </main>
    </div>
  );
}

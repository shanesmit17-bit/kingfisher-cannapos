import { useState, type FormEvent } from "react";
import PasswordInput from "../components/PasswordInput";
import { useNavigate } from "react-router-dom";
import { CenterCard } from "../components/Brand";
import { supabase, friendlyError } from "../lib/supabase";

// Used by invited managers and password resets: the email link signs them in, then they choose a password.
export default function SetPassword() {
  const nav = useNavigate();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 10) return setError("Use at least 10 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    setBusy(true);
    const { error: err } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (err) setError(friendlyError(err));
    else nav("/", { replace: true });
  }

  return (
    <CenterCard>
      <div>
        <div className="eyebrow">Account</div>
        <h2 style={{ marginTop: 8 }}>Choose your password</h2>
        <p className="muted small" style={{ marginTop: 6 }}>At least 10 characters. A short sentence is easy to remember and hard to guess.</p>
      </div>
      <form className="form" onSubmit={submit}>
        <div className="field"><label htmlFor="p1">New password</label><PasswordInput id="p1" className="input"  autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
        <div className="field"><label htmlFor="p2">Type it again</label><PasswordInput id="p2" className="input"  autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
        {error && <div className="error">{error}</div>}
        <button className="btn primary block" disabled={busy}>Save password</button>
      </form>
    </CenterCard>
  );
}

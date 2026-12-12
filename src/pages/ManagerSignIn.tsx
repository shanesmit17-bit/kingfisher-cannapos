import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { BrandPanel } from "../components/Brand";
import { OnlineStatus } from "../components/Online";
import { supabase, friendlyError } from "../lib/supabase";

export default function ManagerSignIn() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (err) setError(friendlyError(err));
    setBusy(false);
  }

  async function reset() {
    if (!email.trim()) return setError("Type your email first, then tap Forgot password.");
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${location.origin}/set-password` });
    if (err) setError(friendlyError(err));
    else setSent(true);
  }

  return (
    <div className="split">
      <BrandPanel product="HQ" />
      <main className="panel">
        <div className="meta">Managers and owners</div>
        <div className="inner">
          <div>
            <div className="eyebrow">Secure sign-in</div>
            <h1 style={{ marginTop: 10 }}>Sign in to CannaPOS</h1>
            <p className="muted" style={{ marginTop: 6 }}>Email and password, then a 6-digit code from your authenticator app.</p>
          </div>
          <form className="form" onSubmit={submit}>
            <div className="field">
              <label htmlFor="email">Email</label>
              <input id="email" className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div className="field">
              <label htmlFor="pw">Password</label>
              <input id="pw" className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            {error && <div className="error" role="alert">{error}</div>}
            {sent && <div className="notice">If that email belongs to a staff account, a reset link is on its way.</div>}
            <button className="btn primary block" disabled={busy}>{busy ? "Signing in…" : "Continue"}</button>
          </form>
          <Link className="su-cta" to="/signup"><span><b>New to CannaPOS?</b> Start a free 14-day trial for your shop</span><span aria-hidden>→</span></Link>
          <Link className="su-cta sup" to="/supply"><span><b>A grower or supplier?</b> Sell to shops on KingFisher Market, free</span><span aria-hidden>→</span></Link>
          <div className="status">
            <OnlineStatus signIn />
            <span><button type="button" className="btn ghost small" onClick={reset}>Forgot password</button> <Link to="/signin">Till sign-in</Link></span>
          </div>
        </div>
      </main>
    </div>
  );
}

import { useState, type FormEvent } from "react";
import PasswordInput from "../../components/PasswordInput";
import { CenterCard } from "../../components/Brand";
import { useAuth } from "../../lib/auth";
import { supabase, friendlyError } from "../../lib/supabase";

// First sign-in from the supplier invite: choose a password and confirm your name.
export default function SupplierClaim() {
  const { state, refresh, signOut } = useAuth();
  const contact = state.status === "supplier-claim" ? state.contactName : "";
  const trading = state.status === "supplier-claim" ? state.tradingName : "";
  const [name, setName] = useState(contact);
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 10) return setError("Choose a password of at least 10 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    setBusy(true); setError("");
    const { error: pwErr } = await supabase.auth.updateUser({ password: pw });
    if (pwErr && (pwErr as { code?: string }).code !== "same_password") { setBusy(false); return setError(friendlyError(pwErr)); }
    const { error: err } = await supabase.rpc("claim_supplier", { p_full_name: name.trim() });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    await refresh();
  }

  return (
    <CenterCard>
      <div>
        <div className="eyebrow">KingFisher Market</div>
        <h2 style={{ marginTop: 8 }}>Welcome, {trading}</h2>
        <p className="muted small" style={{ marginTop: 6 }}>Choose a password for your supplier account. You'll sign in with this email and password from now on.</p>
      </div>
      <form className="form" onSubmit={submit}>
        <div className="field"><label htmlFor="nm">Your name</label><input id="nm" className="input" required minLength={2} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" /></div>
        <div className="field"><label htmlFor="p1">Password</label><PasswordInput id="p1" className="input"  autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
        <div className="field"><label htmlFor="p2">Type it again</label><PasswordInput id="p2" className="input"  autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary block" disabled={busy}>{busy ? "Saving…" : "Open my supplier portal"}</button>
        <button type="button" className="btn ghost block" onClick={() => void signOut()}>Not now</button>
      </form>
    </CenterCard>
  );
}

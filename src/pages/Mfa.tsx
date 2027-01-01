import { useEffect, useState, type FormEvent } from "react";
import { CenterCard } from "../components/Brand";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";

// One set-up at a time, even when React runs the effect twice in development.
let enrolment: Promise<{ id: string; qr: string; secret: string } | { verifiedId: string } | { error: string }> | null = null;
function startEnrolment() {
  enrolment ??= (async () => {
    const { data: factors } = await supabase.auth.mfa.listFactors();
    const verified = factors?.totp.find((f) => f.status === "verified");
    if (verified) return { verifiedId: verified.id };
    // Clear half-finished set-ups, then start a fresh one.
    for (const f of factors?.all ?? []) if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "CannaPOS" });
    if (error) return { error: friendlyError(error) };
    return { id: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
  })().finally(() => { setTimeout(() => { enrolment = null; }, 0); });
  return enrolment;
}

// Two-step verification for managers and owners: set up once with an authenticator app, then a 6-digit code each sign-in.
export default function Mfa({ hasFactor }: { hasFactor: boolean }) {
  const { refresh, signOut } = useAuth();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void startEnrolment().then((r) => {
      if (cancelled) return;
      if ("error" in r) return setError(r.error);
      if ("verifiedId" in r) return setFactorId(r.verifiedId);
      setFactorId(r.id);
      setQr(r.qr);
      setSecret(r.secret);
    });
    return () => { cancelled = true; };
  }, [hasFactor]);

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!factorId) return;
    setBusy(true);
    setError("");
    const { error: err } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
    setBusy(false);
    if (err) { setError("That code didn't work. Check the time on your phone and try the newest code."); setCode(""); }
    else await refresh();
  }

  return (
    <CenterCard>
      <div>
        <div className="eyebrow">Two-step verification</div>
        <h2 style={{ marginTop: 8 }}>{qr ? "Protect your account" : "Enter your 6-digit code"}</h2>
        <p className="muted small" style={{ marginTop: 6 }}>
          {qr
            ? "Managers and owners can see member and money data, so a code from your phone is required every time you sign in."
            : "Open your authenticator app and type the code shown for CannaPOS."}
        </p>
      </div>
      {qr && (
        <ol className="small" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 8 }}>
          <li>Install <b>Google Authenticator</b> or <b>Microsoft Authenticator</b> on your phone.</li>
          <li>In the app, tap <b>+</b> and scan this code:</li>
          <li style={{ listStyle: "none" }}><img className="qr" src={qr} alt="QR code for your authenticator app" /></li>
          <li>Can't scan? Enter this key instead: <span className="mono" style={{ wordBreak: "break-all" }}>{secret}</span></li>
          <li>Type the 6-digit code the app shows.</li>
        </ol>
      )}
      <form className="form" onSubmit={verify}>
        <div className="field">
          <label htmlFor="otp">Code</label>
          <input id="otp" className="input mono" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary block" disabled={busy || code.length !== 6 || !factorId}>Verify</button>
        <button type="button" className="btn ghost block" onClick={() => void signOut()}>Cancel and sign out</button>
      </form>
    </CenterCard>
  );
}

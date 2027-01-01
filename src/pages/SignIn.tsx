import { useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { BrandPanel } from "../components/Brand";
import Icon from "../components/Icon";
import { PinInput } from "../components/PinInput";
import ClockDialog from "../components/payroll/ClockDialog";
import { getSettings } from "../lib/settings";
import { OnlineStatus } from "../components/Online";
import { forgetTill, getTill } from "../lib/device";
import { unsentWarning } from "../lib/offline";
import { supabase, finishPinSignIn, friendlyError, SUPABASE_KEY, SUPABASE_URL } from "../lib/supabase";
import { useAuth } from "../lib/auth";
import { useClock } from "../lib/useOnline";
import { rememberPin } from "../lib/offline";

const PIN_LOGIN = `${SUPABASE_URL}/functions/v1/pin-login`;

type Mode = "owner" | "till";

/** One sign-in page for everyone: owners and managers (email + password) and till staff (staff ID + PIN). */
export default function SignIn() {
  const till = getTill();
  const clock = useClock();
  const { pathname } = useLocation();
  // A registered till opens on "Till staff"; everything else (PC, phone, office tablet) on "Owner or manager".
  const [mode, setMode] = useState<Mode>(till && pathname !== "/manager" ? "till" : "owner");
  const [forgot, setForgot] = useState(false);
  const [email, setEmail] = useState("");

  function pick(m: Mode) {
    setMode(m);
    setForgot(false);
  }

  return (
    <div className="split auth">
      <BrandPanel />
      <main className="panel">
        <div className="auth-top">
          <span className="auth-pill"><OnlineStatus signIn />{mode === "till" && !forgot && <span className="auth-clock">{clock}</span>}</span>
        </div>
        <div className="auth-center">
          <section className="auth-card" aria-live="polite">
            {forgot ? (
              <Forgot email={email} setEmail={setEmail} onBack={() => setForgot(false)} />
            ) : (
              <>
                <h1>{mode === "till" && till ? "Open your till" : "Sign in"}</h1>
                <p className="lead">
                  {mode === "owner" ? "Welcome back to CannaPOS." : till ? "Sign in with your staff ID and PIN." : "Staff ID and PIN sign-in works on a registered till."}
                </p>
                <div className="seg" role="group" aria-label="Who is signing in">
                  <button type="button" aria-pressed={mode === "owner"} onClick={() => pick("owner")}><Icon name="user" size={17} />Owner or manager</button>
                  <button type="button" aria-pressed={mode === "till"} onClick={() => pick("till")}><Icon name="checkout" size={17} />Till staff</button>
                </div>
                {mode === "owner"
                  ? <OwnerForm email={email} setEmail={setEmail} onForgot={() => setForgot(true)} />
                  : <TillForm onOwner={() => pick("owner")} />}
              </>
            )}
          </section>
          {mode === "owner" && !forgot && (
            <nav className="auth-new" aria-label="New to KingFisher">
              <div className="auth-or">New to KingFisher?</div>
              <div className="auth-tiles">
                <Link className="auth-tile shop" to="/signup">
                  <span className="ti"><Icon name="store" size={20} /></span>
                  <span><b>Open a shop account</b><small>Free 14-day trial</small></span>
                  <Icon name="right" size={16} className="kfi ar" />
                </Link>
                <Link className="auth-tile sup" to="/supply">
                  <span className="ti"><Icon name="truck" size={20} /></span>
                  <span><b>Become a supplier</b><small>Sell to shops on the Market</small></span>
                  <Icon name="right" size={16} className="kfi ar" />
                </Link>
              </div>
            </nav>
          )}
        </div>
        <footer className="auth-foot">© {new Date().getFullYear()} KingFisher · CannaPOS Retail Solutions</footer>
      </main>
    </div>
  );
}

function OwnerForm({ email, setEmail, onForgot }: { email: string; setEmail: (v: string) => void; onForgot: () => void }) {
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    if (err) setError(friendlyError(err));
    setBusy(false);
  }

  return (
    <form className="auth-form" onSubmit={submit}>
      <div className="auth-field">
        <label htmlFor="email">Email</label>
        <input id="email" className="input" type="email" autoComplete="username" placeholder="you@yourshop.co.za"
          value={email} onChange={(e) => setEmail(e.target.value)} required />
      </div>
      <div className="auth-field">
        <div className="auth-lab"><label htmlFor="pw">Password</label><button type="button" className="auth-link" onClick={onForgot}>Forgot password?</button></div>
        <div className="auth-pw">
          <input id="pw" className="input" type={show ? "text" : "password"} autoComplete="current-password" placeholder="Your password"
            value={password} onChange={(e) => setPassword(e.target.value)} required />
          <button type="button" className="eye" aria-label={show ? "Hide password" : "Show password"} aria-pressed={show} onClick={() => setShow(!show)}>
            <Icon name={show ? "eyeoff" : "eye"} size={20} />
          </button>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="auth-btn" disabled={busy}>{busy ? "Signing in…" : <>Sign in<Icon name="right" size={18} /></>}</button>
      <p className="auth-sec"><Icon name="lock" size={14} />Secure sign-in. Your authenticator code comes next, if it's switched on.</p>
    </form>
  );
}

function TillForm({ onOwner }: { onOwner: () => void }) {
  const till = getTill();
  const { notice, clearNotice } = useAuth();
  const [code, setCode] = useState("");
  const [pin, setPin] = useState("");
  const [clock, setClock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (!till) {
    return (
      <div className="auth-form">
        <div className="auth-note">
          <Icon name="info" size={20} />
          <span>This device isn't a till yet. An owner or manager signs in once on it, opens <b>Tills</b> and taps <b>Register this device as a till</b>. After that, staff sign in here with their staff ID and PIN.</span>
        </div>
        <button type="button" className="auth-btn" onClick={onOwner}>Owner or manager sign-in<Icon name="right" size={18} /></button>
      </div>
    );
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!till) return;
    setBusy(true);
    setError("");
    clearNotice();
    try {
      const res = await fetch(PIN_LOGIN, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
        body: JSON.stringify({ staff_code: code, pin, till_id: till.tillId, till_secret: till.tillSecret, claims: true }),
      });
      const body = (await res.json().catch(() => ({}))) as { token_hash?: string; entry?: string; error?: string };
      if (!res.ok || !body.token_hash || !body.entry) throw new Error(body.error ?? "Sign-in failed. Try again.");
      // The PIN was right: keep a slow salted hash so the till can be unlocked during load-shedding.
      await rememberPin(code, pin);
      await finishPinSignIn(body.token_hash, body.entry);
    } catch (err) {
      setError(friendlyError(err));
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
    <form className="auth-form" onSubmit={submit}>
      <div className="auth-chip">
        <span className="ti"><Icon name="tablet" size={19} /></span>
        <span><b>{till.tillName}</b><small>{till.shopName}</small></span>
        <span className="st"><span className="dot on" />Ready</span>
      </div>
      <div className="auth-field">
        <label htmlFor="code">Staff ID</label>
        <input id="code" className="input staff-id" placeholder="GSBT02" autoComplete="username" autoCapitalize="characters"
          value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} required />
      </div>
      <div className="auth-field">
        <label htmlFor="pin">PIN</label>
        <PinInput id="pin" value={pin} onChange={setPin} />
      </div>
      {(error || notice) && <div className="error" role="alert">{error || notice}</div>}
      <button className="auth-btn green" disabled={busy || pin.length !== 6 || !code}>{busy ? "Opening…" : <>Open till<Icon name="right" size={18} /></>}</button>
      {getSettings().payroll_on && <button type="button" className="btn block" onClick={() => setClock(true)}><Icon name="clock" size={18} /> Clock in or out</button>}
      <p className="auth-sec">Forgot your PIN? Ask your manager to reset it.</p>
      <button type="button" className="auth-link" style={{ alignSelf: "center" }}
        onClick={async () => { const unsent = await unsentWarning(till.tillId); if (unsent) return setError(unsent); if (confirm(`Stop using this device as ${till.tillName}? It goes back to the normal sign-in. An owner or manager can pair it again under Tills.`)) { forgetTill(); onOwner(); location.reload(); } }}>
        Not a till any more? Unpair this device
      </button>
    </form>
    {clock && <ClockDialog onClose={() => setClock(false)} />}
    </>
  );
}

function Forgot({ email, setEmail, onBack }: { email: string; setEmail: (v: string) => void; onBack: () => void }) {
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: err } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${location.origin}/set-password` });
    if (err) setError(friendlyError(err));
    else setSent(true);
    setBusy(false);
  }

  return (
    <>
      <h1>Reset your password</h1>
      <p className="lead">We'll email you a link to choose a new one.</p>
      <form className="auth-form" onSubmit={submit}>
        <div className="auth-field">
          <label htmlFor="remail">Email</label>
          <input id="remail" className="input" type="email" autoComplete="username" placeholder="you@yourshop.co.za" autoFocus
            value={email} onChange={(e) => { setEmail(e.target.value); setSent(false); }} required />
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {sent && (
          <div className="auth-ok" role="status">
            <Icon name="okcircle" size={20} />
            <span><b>Check your inbox.</b> If this email has a CannaPOS account, the link is on its way. It can take a few minutes, so check spam too.</span>
          </div>
        )}
        <button className="auth-btn" disabled={busy}>{busy ? "Sending…" : sent ? "Send the link again" : "Email me a reset link"}</button>
        <button type="button" className="auth-back" onClick={onBack}><Icon name="left" size={16} />Back to sign in</button>
      </form>
    </>
  );
}

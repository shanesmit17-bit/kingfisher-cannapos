import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { BrandPanel } from "../components/Brand";
import Icon from "../components/Icon";
import { callFunction } from "../lib/api";

// Public sign-up: any cannabis shop starts a 14-day trial, then sets itself up with the wizard.
export default function SignUp() {
  const [business, setBusiness] = useState("");
  const [email, setEmail] = useState("");
  const [accept, setAccept] = useState(false);
  const [website, setWebsite] = useState("");   // honeypot, hidden from people
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!accept) return setError("Tick the box to accept the terms and privacy notice.");
    setBusy(true);
    setError("");
    try {
      await callFunction("self-signup", { business: business.trim(), email: email.trim(), accept, website });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-up didn't work. Try again.");
    }
    setBusy(false);
  }

  return (
    <div className="split">
      <BrandPanel sub="Members, stock and a fast counter till. Free for 14 days, no card needed." />
      <main className="panel">
        <div className="meta"><Link to="/signin">Already have an account? Sign in</Link></div>
        {!sent ? (
          <div className="inner su">
            <div>
              <div className="eyebrow">14 days free · no card needed</div>
              <h1 style={{ marginTop: 10 }}>Run your shop on CannaPOS</h1>
              <p className="muted" style={{ marginTop: 6 }}>Members, stock, a fast counter till and owner reports. Set up in about 15 minutes.</p>
            </div>
            <ul className="su-ticks">
              <li><Icon name="idcard" size={18} /><span><b>Bring your members and stock</b> from Excel or your old system</span></li>
              <li><Icon name="checkout" size={18} /><span><b>Sell today</b> on any tablet, even when the internet drops</span></li>
              <li><Icon name="shield" size={18} /><span><b>ID numbers encrypted</b>, two-step sign-in, full audit trail</span></li>
            </ul>
            <form className="form" onSubmit={submit}>
              <div className="field"><label htmlFor="biz">Business name</label>
                <input id="biz" className="input" value={business} onChange={(e) => setBusiness(e.target.value)} required minLength={2} maxLength={120} autoComplete="organization" placeholder="e.g. Green Leaf Club" /></div>
              <div className="field"><label htmlFor="em">Your email</label>
                <input id="em" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" placeholder="you@yourshop.co.za" /></div>
              <div className="su-hp" aria-hidden="true"><label htmlFor="web">Website</label><input id="web" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></div>
              <label className="su-accept">
                <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                <span>I accept the CannaPOS terms, and that KingFisher keeps my email and business name to run my account (POPIA).</span>
              </label>
              {error && <div className="error" role="alert">{error}</div>}
              <button className="btn primary block" disabled={busy}>{busy ? "Setting up…" : "Start my free trial"}</button>
            </form>
          </div>
        ) : (
          <div className="inner su">
            <span className="su-mail"><Icon name="spark" size={30} /></span>
            <div>
              <div className="eyebrow">Almost there</div>
              <h1 style={{ marginTop: 10 }}>Check your email</h1>
              <p className="muted" style={{ marginTop: 6 }}>We sent a link to <b>{email.trim()}</b>. It's valid for 24 hours.</p>
            </div>
            <ol className="su-next">
              <li><i>1</i><span><b>Open the email</b> from CannaPOS (check spam too)</span></li>
              <li><i>2</i><span><b>Choose your password</b> and name your first shop</span></li>
              <li><i>3</i><span><b>Follow the setup</b>: about 15 minutes to your first sale</span></li>
            </ol>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="row">
              <button className="btn" disabled={busy} onClick={() => void submit()}>{busy ? "Sending…" : "Send it again"}</button>
              <button className="btn ghost" onClick={() => { setSent(false); setError(""); }}>Use another email</button>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

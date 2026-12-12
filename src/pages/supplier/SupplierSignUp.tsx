import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { BrandPanel } from "../../components/Brand";
import Icon from "../../components/Icon";
import { callFunction } from "../../lib/api";
import { MARKET_CATEGORIES, PROVINCES } from "../../lib/market";

// KingFisher Market: any supplier can apply, free. Documents are optional (they earn the Verified badge later).
export default function SupplierSignUp() {
  const [f, setF] = useState({ trading_name: "", contact_name: "", email: "", phone: "", province: "" });
  const [types, setTypes] = useState<string[]>([]);
  const [accept, setAccept] = useState(false);
  const [website, setWebsite] = useState("");   // honeypot
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const set = (k: keyof typeof f, v: string) => setF((p) => ({ ...p, [k]: v }));

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!accept) return setError("Tick the box to accept the supplier terms and privacy notice.");
    setBusy(true); setError("");
    try {
      await callFunction("self-signup", { kind: "supplier", ...f, email: f.email.trim(), supply_types: types, accept, website });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-up didn't work. Try again.");
    }
    setBusy(false);
  }

  return (
    <div className="split">
      <BrandPanel sub="Reach CannaPOS shops on KingFisher Market. Free to list." />
      <main className="panel">
        <div className="meta"><Link to="/signin">Already a supplier? Sign in</Link></div>
        {!sent ? (
          <div className="inner su su-wide">
            <div>
              <div className="eyebrow">For growers and suppliers · free to list</div>
              <h1 style={{ marginTop: 10 }}>Sell to cannabis shops on KingFisher Market</h1>
              <p className="muted" style={{ marginTop: 6 }}>List your products with photos and prices. CannaPOS shops order in a few taps, and the stock lands straight in their system.</p>
            </div>
            <ul className="su-ticks">
              <li><Icon name="store" size={18} /><span><b>No fees to apply or list.</b> You keep your prices.</span></li>
              <li><Icon name="truck" size={18} /><span><b>Orders come to you</b>: accept, send, done. Sold out shows by itself.</span></li>
              <li><Icon name="shield" size={18} /><span><b>Earn the KingFisher Verified badge</b> by adding your documents</span></li>
            </ul>
            <form className="form" onSubmit={submit}>
              <div className="form-row">
                <div className="field"><label htmlFor="tn">Trading name</label><input id="tn" className="input" required minLength={2} maxLength={120} value={f.trading_name} onChange={(e) => set("trading_name", e.target.value)} placeholder="e.g. Highveld Farms" autoComplete="organization" /></div>
                <div className="field"><label htmlFor="cn">Contact person</label><input id="cn" className="input" required minLength={2} maxLength={120} value={f.contact_name} onChange={(e) => set("contact_name", e.target.value)} autoComplete="name" /></div>
                <div className="field"><label htmlFor="em">Email</label><input id="em" className="input" type="email" required value={f.email} onChange={(e) => set("email", e.target.value)} autoComplete="email" placeholder="orders@yourfarm.co.za" /></div>
                <div className="field"><label htmlFor="ph">Mobile</label><input id="ph" className="input" type="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} autoComplete="tel" placeholder="082 555 1234" /></div>
                <div className="field"><label htmlFor="pv">Province</label>
                  <select id="pv" className="input" value={f.province} onChange={(e) => set("province", e.target.value)}><option value="">Choose…</option>{PROVINCES.map((p) => <option key={p}>{p}</option>)}</select></div>
              </div>
              <div className="field"><label>What do you supply?</label>
                <div className="chips wrap">{MARKET_CATEGORIES.map((c) => (
                  <button type="button" key={c.name} className={`chip${types.includes(c.name) ? " on" : ""}`} aria-pressed={types.includes(c.name)}
                    onClick={() => setTypes((t) => (t.includes(c.name) ? t.filter((x) => x !== c.name) : [...t, c.name]))}>{c.name}</button>))}</div>
                <p className="small muted" style={{ margin: 0, textTransform: "none", letterSpacing: 0 }}>Seeds and clones aren't sold on the market.</p>
              </div>
              <div className="su-hp" aria-hidden="true"><label htmlFor="web">Website</label><input id="web" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} /></div>
              <label className="su-accept">
                <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} />
                <span>I accept the KingFisher Market supplier terms, and that KingFisher keeps these details to run my supplier account and show my business to CannaPOS shops (POPIA).</span>
              </label>
              {error && <div className="error" role="alert">{error}</div>}
              <button className="btn primary block" disabled={busy}>{busy ? "Sending…" : "Apply to sell"}</button>
            </form>
          </div>
        ) : (
          <div className="inner su">
            <span className="su-mail"><Icon name="spark" size={30} /></span>
            <div>
              <div className="eyebrow">Application received</div>
              <h1 style={{ marginTop: 10 }}>Check your email</h1>
              <p className="muted" style={{ marginTop: 6 }}>We sent a link to <b>{f.email.trim()}</b>. It's valid for 24 hours.</p>
            </div>
            <ol className="su-next">
              <li><i>1</i><span><b>Open the email</b> from CannaPOS (check spam too)</span></li>
              <li><i>2</i><span><b>Choose your password</b> and add your first listings</span></li>
              <li><i>3</i><span><b>KingFisher reviews</b> your application, then shops can order</span></li>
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

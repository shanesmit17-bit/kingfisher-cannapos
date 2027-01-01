import { useState, type FormEvent } from "react";
import PasswordInput from "../components/PasswordInput";
import { CenterCard } from "../components/Brand";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";

// A new client's first sign-in: KingFisher granted their email a licence, now they create the business and become its owner.
export default function Setup() {
  const { refresh, signOut } = useAuth();
  const [org, setOrg] = useState("");
  const [shop, setShop] = useState("");
  const [code, setCode] = useState("");
  const [owner, setOwner] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw.length < 10) return setError("Choose a password of at least 10 characters.");
    if (pw !== pw2) return setError("The two passwords don't match.");
    setBusy(true);
    setError("");
    const { error: pwErr } = await supabase.auth.updateUser({ password: pw });
    // "Same password" just means it's already set (e.g. a retry): carry on.
    if (pwErr && (pwErr as { code?: string }).code !== "same_password") { setBusy(false); return setError(friendlyError(pwErr)); }
    const { error: err } = await supabase.rpc("bootstrap_organisation", {
      p_org_name: org, p_shop_name: shop, p_shop_code: code.toUpperCase(), p_owner_name: owner,
    });
    setBusy(false);
    if (err) setError(friendlyError(err));
    else await refresh();
  }

  return (
    <CenterCard>
      <div>
        <div className="eyebrow">Welcome to CannaPOS</div>
        <h2 style={{ marginTop: 8 }}>Set up your business</h2>
        <p className="muted small" style={{ marginTop: 6 }}>Your licence is ready. You'll be the owner, and you can add more shops and staff afterwards.</p>
      </div>
      <form className="form" onSubmit={submit}>
        <div className="field"><label htmlFor="org">Business name</label><input id="org" className="input" value={org} onChange={(e) => setOrg(e.target.value)} required minLength={2} /></div>
        <div className="form-row">
          <div className="field"><label htmlFor="shop">First shop</label><input id="shop" className="input" value={shop} onChange={(e) => setShop(e.target.value)} required minLength={2} /></div>
          <div className="field"><label htmlFor="code">Shop code</label><input id="code" className="input mono" value={code} maxLength={4} onChange={(e) => setCode(e.target.value.replace(/[^a-z]/gi, "").toUpperCase())} required minLength={2} /></div>
        </div>
        <p className="muted small" style={{ marginTop: -8 }}>The shop code starts every staff ID at this shop, e.g. {code || "GS"}-0001.</p>
        <div className="field"><label htmlFor="owner">Your full name</label><input id="owner" className="input" value={owner} onChange={(e) => setOwner(e.target.value)} required minLength={2} /></div>
        <div className="form-row">
          <div className="field"><label htmlFor="pw1">Your password</label><PasswordInput id="pw1" className="input"  autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} required minLength={10} /></div>
          <div className="field"><label htmlFor="pw2">Type it again</label><PasswordInput id="pw2" className="input"  autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} required minLength={10} /></div>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary block" disabled={busy}>Create business</button>
        <button type="button" className="btn ghost block" onClick={() => void signOut()}>Sign out</button>
      </form>
    </CenterCard>
  );
}

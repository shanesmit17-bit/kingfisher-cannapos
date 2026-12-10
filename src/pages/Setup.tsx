import { useState, type FormEvent } from "react";
import { CenterCard } from "../components/Brand";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";

// First run only: the first signed-in person creates the business and becomes the owner.
export default function Setup() {
  const { refresh, signOut } = useAuth();
  const [org, setOrg] = useState("");
  const [shop, setShop] = useState("Green Street Brits");
  const [code, setCode] = useState("GS");
  const [owner, setOwner] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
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
        <div className="eyebrow">First-time set-up</div>
        <h2 style={{ marginTop: 8 }}>Set up your business</h2>
        <p className="muted small" style={{ marginTop: 6 }}>You'll be the owner. You can add more shops and staff afterwards.</p>
      </div>
      <form className="form" onSubmit={submit}>
        <div className="field"><label htmlFor="org">Business name</label><input id="org" className="input" value={org} onChange={(e) => setOrg(e.target.value)} required minLength={2} /></div>
        <div className="form-row">
          <div className="field"><label htmlFor="shop">First shop</label><input id="shop" className="input" value={shop} onChange={(e) => setShop(e.target.value)} required minLength={2} /></div>
          <div className="field"><label htmlFor="code">Shop code</label><input id="code" className="input mono" value={code} maxLength={4} onChange={(e) => setCode(e.target.value.replace(/[^a-z]/gi, "").toUpperCase())} required minLength={2} /></div>
        </div>
        <p className="muted small" style={{ marginTop: -8 }}>The shop code starts every staff ID at this shop, e.g. {code || "GS"}-0001.</p>
        <div className="field"><label htmlFor="owner">Your full name</label><input id="owner" className="input" value={owner} onChange={(e) => setOwner(e.target.value)} required minLength={2} /></div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary block" disabled={busy}>Create business</button>
        <button type="button" className="btn ghost block" onClick={() => void signOut()}>Sign out</button>
      </form>
    </CenterCard>
  );
}

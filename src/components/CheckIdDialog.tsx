import { useEffect, useState, type FormEvent } from "react";
import PrivacyNotice from "./PrivacyNotice";
import { fullName, PRIVACY_VERSION, type Member } from "../lib/members";
import { supabase, friendlyError } from "../lib/supabase";

// First visit of an imported member: check the ID document against what's on file (or capture it) and take the privacy notice.
export default function CheckIdDialog({ member, onClose, onDone }: { member: Member; onClose: () => void; onDone: (m: Member) => void }) {
  const [type, setType] = useState<"sa_id" | "passport">("sa_id");
  const [num, setNum] = useState("");
  const [country, setCountry] = useState("");
  const [agree, setAgree] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [business, setBusiness] = useState("our shop");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { void supabase.from("organisations").select("name").maybeSingle().then(({ data }) => data && setBusiness((data as { name: string }).name)); }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!agree) return setError("The member must read and accept the privacy notice.");
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("confirm_member_id", {
      p_member_id: member.id, p_id_type: type, p_id_number: num, p_id_country: type === "passport" ? country : null,
      p_consent_version: PRIVACY_VERSION, p_marketing_opt_in: marketing,
    });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    onDone(data as Member);
  }
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Check ID">
      <form className="modal-card form checkid" onSubmit={(e) => void submit(e)}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">First visit · {member.member_no}</div><h3 style={{ marginTop: 6 }}>Check {fullName(member)}'s ID</h3></div>
          <button type="button" className="btn small ghost" onClick={onClose}>Later</button>
        </div>
        <p className="small muted" style={{ margin: 0 }}>This member came over from the previous system. Look at their ID document, make sure the face and name match, and type the number.</p>
        <div className="segmented" role="radiogroup" aria-label="Document">
          {(["sa_id", "passport"] as const).map((t) => <button type="button" key={t} role="radio" aria-checked={type === t} onClick={() => setType(t)}>{t === "sa_id" ? "SA ID" : "Passport"}</button>)}
        </div>
        <div className="form-row">
          <div className="field"><label htmlFor="ci-n">{type === "sa_id" ? "ID number (13 digits)" : "Passport number"}</label>
            <input id="ci-n" className="input mono" value={num} onChange={(e) => setNum(e.target.value)} inputMode={type === "sa_id" ? "numeric" : "text"} required autoFocus /></div>
          {type === "passport" && <div className="field"><label htmlFor="ci-c">Country</label><input id="ci-c" className="input" value={country} onChange={(e) => setCountry(e.target.value)} required /></div>}
        </div>
        <details className="checkid-notice"><summary>Privacy notice (read it with the member)</summary><PrivacyNotice business={business} /></details>
        <label className="check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> The member read and accepts the privacy notice</label>
        <label className="check"><input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} /> They'd like to hear about specials</label>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row"><button className="btn primary" disabled={busy}>{busy ? "Checking…" : "ID checked"}</button></div>
      </form>
    </div>
  );
}

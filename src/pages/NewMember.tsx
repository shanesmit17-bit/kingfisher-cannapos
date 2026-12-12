import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { getTill } from "../lib/device";
import { supabase, friendlyError, type Shop } from "../lib/supabase";
import { ageOn, clearSignupProgress, getSignupProgress, PRIVACY_VERSION, saIdBirthDate, saveSignupProgress, uploadMemberFile, type Member, type MemberProfile } from "../lib/members";
import PhotoCapture from "../components/PhotoCapture";
import PrivacyNotice from "../components/PrivacyNotice";
import SignaturePad, { type SignaturePadHandle } from "../components/SignaturePad";
import { getSettings, useBusinessSettings } from "../lib/settings";

const STEPS = ["Details", "Privacy and signature", "ID document", "Member photo", "Done"];

export default function NewMember() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const token = state.status === "ready" ? state.session.access_token : "";
  const nav = useNavigate();
  const [step, setStep] = useState(0);
  const settings = useBusinessSettings();
  const [shops, setShops] = useState<Shop[]>([]);
  const [business, setBusiness] = useState("our shop");
  const [member, setMember] = useState<Member | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [agree, setAgree] = useState(false);
  const [marketing, setMarketing] = useState(false);
  const [uploaded, setUploaded] = useState({ id_photo: false, selfie: false });
  const [resumed, setResumed] = useState("");
  const sig = useRef<SignaturePadHandle>(null);
  const [f, setF] = useState({
    shop_id: getTill()?.shopId ?? me?.shop_id ?? "",
    first_name: "", last_name: "", phone: "", email: "",
    id_type: "sa_id" as "sa_id" | "passport", id_number: "", dob: "", country: "",
  });

  useEffect(() => {
    if (!token) return;
    void (async () => {
      const [sh, org] = await Promise.all([
        supabase.from("shops").select("*").is("archived_at", null).order("name"),
        supabase.from("organisations").select("name").maybeSingle(),
      ]);
      const list = (sh.data ?? []) as Shop[];
      setShops(list);
      if (org.data?.name) setBusiness(org.data.name as string);
      setF((x) => ({ ...x, shop_id: list.some((s) => s.id === x.shop_id) ? x.shop_id : list[0]?.id ?? "" }));
    })();
  }, [token]);

  // Next step for a member that already exists: the first piece of ID evidence still missing.
  async function continueWith(memberId: string): Promise<boolean> {
    const { data, error: err } = await supabase.rpc("member_profile", { p_member_id: memberId });
    if (err || !data) return false;
    const prof = data as MemberProfile;
    if (prof.status !== "pending") { clearSignupProgress(); return false; }
    setMember(prof);
    setUploaded({ id_photo: prof.has_id_photo, selfie: prof.has_selfie });
    const st = getSettings();
    setStep(!prof.has_signature && st.require_signature ? 1 : !prof.has_id_photo && st.require_id_photo ? 2 : !prof.has_selfie && st.require_selfie ? 3 : 4);
    return true;
  }

  // Picks up an unfinished sign-up on this device (e.g. after the browser reloaded the page).
  useEffect(() => {
    const saved = getSignupProgress();
    if (!token || !saved) return;
    void continueWith(saved.memberId).then((ok) => { if (ok) setResumed("Picked up the unfinished sign-up where it stopped."); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    if (member && step >= 1 && step < 4) saveSignupProgress(member.id, step);
    if (step === 4) clearSignupProgress();
  }, [member, step]);

  const idCheck = useMemo(() => {
    const n = f.id_number.replace(/\s/g, "");
    if (f.id_type !== "sa_id" || n.length === 0) return null;
    if (n.length < 13) return { ok: false, text: `${13 - n.length} more digit${n.length === 12 ? "" : "s"}` };
    const dob = saIdBirthDate(n);
    if (!dob) return { ok: false, text: "This isn't a valid SA ID number. Check each digit." };
    const age = ageOn(dob);
    if (age < settings.min_age) return { ok: false, text: `Under ${settings.min_age} (${age}). Can't be signed up.` };
    return { ok: true, text: `Valid · born ${dob.toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })} · age ${age}` };
  }, [f.id_number, f.id_type, settings.min_age]);

  function details(e: FormEvent) {
    e.preventDefault();
    setError("");
    if (f.id_type === "sa_id" && !idCheck?.ok) return setError(idCheck?.text ?? "Enter the SA ID number");
    if (f.id_type === "passport" && f.dob && ageOn(new Date(f.dob + "T00:00:00Z")) < settings.min_age) return setError(`Members must be ${settings.min_age} or older`);
    setStep(1);
  }

  async function register() {
    setError("");
    if (!agree) return setError("The member must read and accept the privacy notice");
    if (settings.require_signature && (!sig.current || sig.current.isEmpty())) return setError("Ask the member to sign in the box");
    setBusy(true);
    try {
      const { data, error: err } = await supabase.rpc("register_member", {
        p_shop_id: f.shop_id, p_first_name: f.first_name, p_last_name: f.last_name, p_phone: f.phone, p_email: f.email,
        p_id_type: f.id_type, p_id_number: f.id_number, p_date_of_birth: f.id_type === "passport" ? f.dob : null,
        p_id_country: f.id_type === "passport" ? f.country : null, p_consent_version: PRIVACY_VERSION, p_marketing_opt_in: marketing,
      });
      if (err) throw err;
      const m = data as Member;
      setMember(m);
      saveSignupProgress(m.id, 1);
      const blob = sig.current && !sig.current.isEmpty() ? await sig.current.toBlob() : null;
      if (blob) await uploadMemberFile(m.id, "signature", blob);
      if (m.created_at && Date.now() - new Date(m.created_at).getTime() > 30_000) setResumed("This ID already had an unfinished sign-up, so we're finishing that one.");
      await continueWith(m.id);
    } catch (e) { setError(friendlyError(e)); } finally { setBusy(false); }
  }

  return (
    <>
      <div>
        <div className="eyebrow">Members</div>
        <h1 style={{ marginTop: 8 }}>New member</h1>
        <p className="muted" style={{ marginTop: 6 }}>About two minutes with the member at the counter. {settings.approval === "instant" ? "They can buy as soon as they're signed up." : "A manager approves them before their first purchase."}</p>
      </div>

      <ol className="steps" aria-label="Progress">
        {STEPS.map((s, i) => <li key={s} className={i < step ? "done" : i === step ? "now" : ""}><span>{i < step ? "✓" : i + 1}</span>{s}</li>)}
      </ol>

      {resumed && <div className="notice row" style={{ justifyContent: "space-between" }} role="status"><span>{resumed}</span><button className="btn small" onClick={() => setResumed("")}>OK</button></div>}

      {step === 0 && (
        <form className="card form" onSubmit={details}>
          <h3>Member details</h3>
          <div className="form-row">
            <div className="field"><label htmlFor="fn">First name</label><input id="fn" className="input" autoComplete="off" value={f.first_name} onChange={(e) => setF({ ...f, first_name: e.target.value })} required /></div>
            <div className="field"><label htmlFor="ln">Surname</label><input id="ln" className="input" autoComplete="off" value={f.last_name} onChange={(e) => setF({ ...f, last_name: e.target.value })} required /></div>
          </div>
          <div className="form-row">
            <div className="field"><label htmlFor="ph">Cell number</label><input id="ph" className="input mono" inputMode="tel" placeholder="082 123 4567" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} required minLength={9} /></div>
            <div className="field"><label htmlFor="em">Email (optional)</label><input id="em" className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></div>
          </div>
          <div className="segmented" role="radiogroup" aria-label="ID type">
            {(["sa_id", "passport"] as const).map((t) => (
              <button type="button" key={t} role="radio" aria-checked={f.id_type === t} onClick={() => setF({ ...f, id_type: t, id_number: "" })}>
                {t === "sa_id" ? "South African ID" : "Passport"}
              </button>
            ))}
          </div>
          {f.id_type === "sa_id" ? (
            <div className="field">
              <label htmlFor="id">SA ID number</label>
              <input id="id" className="input mono id-input" inputMode="numeric" maxLength={13} autoComplete="off" placeholder="13 digits"
                value={f.id_number} onChange={(e) => setF({ ...f, id_number: e.target.value.replace(/\D/g, "") })} required />
              {idCheck && <span className={`small ${idCheck.ok ? "online" : "offline"}`}>{idCheck.text}</span>}
            </div>
          ) : (
            <div className="form-row">
              <div className="field"><label htmlFor="pp">Passport number</label><input id="pp" className="input mono" autoComplete="off" value={f.id_number} onChange={(e) => setF({ ...f, id_number: e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "") })} required minLength={6} maxLength={12} /></div>
              <div className="field"><label htmlFor="co">Country</label><input id="co" className="input" value={f.country} onChange={(e) => setF({ ...f, country: e.target.value })} required /></div>
              <div className="field"><label htmlFor="db">Date of birth</label><input id="db" className="input" type="date" value={f.dob} onChange={(e) => setF({ ...f, dob: e.target.value })} required /></div>
            </div>
          )}
          {shops.length > 1 && me?.role === "owner" && (
            <div className="field"><label htmlFor="sh">Home shop</label>
              <select id="sh" className="input" value={f.shop_id} onChange={(e) => setF({ ...f, shop_id: e.target.value })}>
                {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
          )}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row"><button className="btn primary">Next: privacy and signature</button><Link className="btn ghost" style={{ marginLeft: "auto" }} to="/members" onClick={() => clearSignupProgress()}>Cancel</Link></div>
        </form>
      )}

      {step === 1 && (
        <div className="card form">
          <h3>Hand the tablet to the member</h3>
          <PrivacyNotice business={business} />
          <label className="check"><input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I have read this and agree that {business} may keep my information as described.</label>
          <label className="check"><input type="checkbox" checked={marketing} onChange={(e) => setMarketing(e.target.checked)} /> Send me specials and news (optional).</label>
          {settings.require_signature && <SignaturePad ref={sig} />}
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row" style={{ flexWrap: "wrap" }}>
            <button className="btn primary" onClick={() => void register()} disabled={busy}>{busy ? "Saving securely…" : "Agree and continue"}</button>
            {settings.require_signature && <button className="btn ghost" onClick={() => sig.current?.clear()} disabled={busy}>Clear signature</button>}
            <button className="btn ghost" onClick={() => setStep(0)} disabled={busy}>Back</button>
          </div>
        </div>
      )}

      {step === 2 && member && (
        <div className="card form">
          <h3>Photograph the ID document</h3>
          <PhotoCapture memberId={member.id} kind="id_photo" onUploaded={() => setUploaded((u) => ({ ...u, id_photo: true }))} />
          <div><button className="btn primary" disabled={!uploaded.id_photo} onClick={() => setStep(settings.require_selfie ? 3 : 4)}>{settings.require_selfie ? "Next: member photo" : "Finish"}</button></div>
        </div>
      )}

      {step === 3 && member && (
        <div className="card form">
          <h3>Take the member's photo</h3>
          <PhotoCapture memberId={member.id} kind="selfie" onUploaded={() => setUploaded((u) => ({ ...u, selfie: true }))} />
          <div><button className="btn primary" disabled={!uploaded.selfie} onClick={() => setStep(4)}>Finish</button></div>
        </div>
      )}

      {step === 4 && member && (
        <div className="card success-card">
          <div className="success-mark" aria-hidden>✓</div>
          <h2>{member.first_name} is signed up</h2>
          <p className="muted">Member number <b className="mono" style={{ color: "var(--ink)" }}>{member.member_no}</b>. {member.status === "active" ? "They can buy straight away. Their member card with QR code is ready to print or show on their phone." : "They're now waiting for approval. Once approved, their member card with QR code is ready to print or show on their phone."}</p>
          <div className="row" style={{ justifyContent: "center", flexWrap: "wrap" }}>
            <button className="btn primary" onClick={() => nav(`/members/${member.id}`)}>Open member</button>
            <button className="btn" onClick={() => { clearSignupProgress(); setResumed(""); setMember(null); setStep(0); setAgree(false); setMarketing(false); setUploaded({ id_photo: false, selfie: false }); setF((x) => ({ ...x, first_name: "", last_name: "", phone: "", email: "", id_number: "", dob: "", country: "" })); }}>Sign up another</button>
          </div>
        </div>
      )}
    </>
  );
}

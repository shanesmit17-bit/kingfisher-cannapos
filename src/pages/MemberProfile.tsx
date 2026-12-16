import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import CheckIdDialog from "../components/CheckIdDialog";
import MemberRewardsCard from "../components/MemberRewards";
import { getSettings } from "../lib/settings";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { fmtDate, formatPhone, fullName, STATUS_CLASS, STATUS_LABEL, uploadMemberFile, viewMemberFiles, type FileKind, type MemberProfile as Profile } from "../lib/members";
import PhotoCapture from "../components/PhotoCapture";
import SignaturePad, { type SignaturePadHandle } from "../components/SignaturePad";
import { MemberTabCard, MemberAccountCard } from "../components/MemberTab";
import MemberPurchases from "../components/MemberPurchases";

export default function MemberProfile() {
  const { id = "" } = useParams();
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [checkId, setCheckId] = useState(false);
  const [p, setP] = useState<Profile | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [files, setFiles] = useState<Record<FileKind, string | null> | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState("");
  const [limits, setLimits] = useState({ daily: "", monthly: "" });
  const [busy, setBusy] = useState(false);
  const sig = useRef<SignaturePadHandle>(null);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc("member_profile", { p_member_id: id });
    if (err) return setError(friendlyError(err));
    const prof = data as Profile;
    setP(prof);
    setLimits({ daily: prof.daily_limit_g?.toString() ?? "", monthly: prof.monthly_limit_g?.toString() ?? "" });
    setQr(prof.qr_token ? await (await import("qrcode")).default.toDataURL(`KFM:${prof.qr_token}`, { margin: 1, width: 480, errorCorrectionLevel: "M", color: { dark: "#061418", light: "#ffffff" } }) : null);
  }, [id]);

  useEffect(() => { if (token) void load(); }, [load, token]);

  function flash(m: string) { setToast(m); setTimeout(() => setToast(""), 3500); }
  async function run<T>(fn: () => PromiseLike<{ error: unknown; data?: T }>, ok: string) {
    setError(""); setBusy(true);
    const { error: err } = await fn();
    setBusy(false);
    if (err) { setError(friendlyError(err)); return false; }
    flash(ok); await load(); return true;
  }

  async function showFiles() {
    setError("");
    try { setFiles(await viewMemberFiles(id)); setTimeout(() => setFiles(null), 60_000); } catch (e) { setError(friendlyError(e)); }
  }
  async function saveSignature() {
    const blob = await sig.current?.toBlob();
    if (!blob || sig.current?.isEmpty()) return setError("Ask the member to sign first");
    try { await uploadMemberFile(id, "signature", blob); flash("Signature saved"); await load(); } catch (e) { setError(friendlyError(e)); }
  }

  if (!p) return error ? <div className="error">{error}</div> : <div className="muted">Loading member…</div>;
  const pending = p.status === "pending";
  const st = getSettings();
  const missing = [st.require_id_photo && !p.has_id_photo && "ID photo", st.require_selfie && !p.has_selfie && "member photo", st.require_signature && !p.has_signature && "signature"].filter(Boolean) as string[];

  return (
    <>
      <Link to="/members" className="small muted back">← Members</Link>
      <div className="profile-head">
        <span className="avatar xl">{p.first_name[0]}{p.last_name[0]}</span>
        <div>
          <div className="row" style={{ flexWrap: "wrap" }}>
            <h1>{fullName(p)}</h1>
            <span className={`badge ${STATUS_CLASS[p.status]}`}>{STATUS_LABEL[p.status]}</span>
          </div>
          <div className="muted mono" style={{ marginTop: 6 }}>{p.member_no} · {p.home_shop_name} · joined {fmtDate(p.created_at)}</div>
        </div>
        {!pending && <Link to={`/members/${id}/statement`} className="btn small profile-stmt">Statement</Link>}
      </div>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }} aria-label="Verification">
        <span className={`badge ${p.has_id_photo ? "ok" : "warn"}`}>{p.has_id_photo ? "✓" : "✗"} ID photo</span>
        <span className={`badge ${p.has_selfie ? "ok" : "warn"}`}>{p.has_selfie ? "✓" : "✗"} Member photo</span>
        <span className={`badge ${p.has_signature ? "ok" : "warn"}`}>{p.has_signature ? "✓" : "✗"} Signature</span>
        <span className={`badge ${p.consent_version ? "ok" : "warn"}`}>{p.consent_version ? "✓" : "✗"} Privacy notice</span>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {p.id_check_due && (
        <div className="card checkid-panel">
          <div><h3>Check ID on this visit</h3><p className="small muted" style={{ marginTop: 4 }}>Imported from the previous system. Check the ID document and take the privacy notice before the next sale.</p></div>
          <button className="btn primary" onClick={() => setCheckId(true)}>Check ID</button>
        </div>
      )}
      {checkId && <CheckIdDialog member={p} onClose={() => setCheckId(false)} onDone={() => { setCheckId(false); flash("ID checked ✓"); void load(); }} />}

      {pending && p.can_approve && (
        <div className="card approve-panel">
          <div>
            <h3>Approve this member?</h3>
            <p className="small muted" style={{ marginTop: 4 }}>
              {missing.length ? `Still missing: ${missing.join(", ")}. Add them below first.` : "Open the ID documents, check the face matches, the name matches and the person is 18+."}
            </p>
          </div>
          {declining ? (
            <div className="row" style={{ flexWrap: "wrap" }}>
              <input className="input" style={{ maxWidth: 360 }} placeholder="Reason (e.g. photo doesn't match ID)" value={reason} onChange={(e) => setReason(e.target.value)} />
              <button className="btn danger" disabled={busy} onClick={() => void run(() => supabase.rpc("decline_member", { p_member_id: id, p_reason: reason }), "Member declined").then((ok) => ok && setDeclining(false))}>Decline</button>
              <button className="btn ghost" onClick={() => setDeclining(false)}>Cancel</button>
            </div>
          ) : (
            <div className="row" style={{ flexWrap: "wrap" }}>
              <button className="btn" onClick={() => void showFiles()}>View ID documents</button>
              <button className="btn primary" disabled={busy || missing.length > 0} onClick={() => void run(() => supabase.rpc("approve_member", { p_member_id: id }), `${p.first_name} is approved. Their card is ready.`)}>Approve</button>
              <button className="btn danger" onClick={() => setDeclining(true)}>Decline</button>
            </div>
          )}
        </div>
      )}

      {files && (
        <div className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3>ID documents</h3>
            <span className="small muted">Shown for 60 seconds. This view has been recorded in the audit log.</span>
          </div>
          <div className="docs">
            {(["id_photo", "selfie", "signature"] as FileKind[]).map((k) => (
              <figure key={k}>
                {files[k] ? <img src={files[k]!} alt={k} referrerPolicy="no-referrer" /> : <div className="empty">Missing</div>}
                <figcaption>{k === "id_photo" ? "ID document" : k === "selfie" ? "Member photo" : "Signature"}</figcaption>
              </figure>
            ))}
          </div>
        </div>
      )}

      <div className="profile-grid">
        <div className="card">
          <h3>Details</h3>
          <dl className="facts">
            <dt>Cell</dt><dd className="mono">{formatPhone(p.phone)}</dd>
            <dt>Email</dt><dd>{p.email ?? "–"}</dd>
            <dt>Date of birth</dt><dd>{fmtDate(p.date_of_birth)} <span className="muted">(age {p.age})</span></dd>
            <dt>{p.id_type === "sa_id" ? "SA ID" : `Passport${p.id_country ? ` (${p.id_country})` : ""}`}</dt>
            <dd className="mono">•••• •••• •{p.id_last4}</dd>
            <dt>Signed up by</dt><dd>{p.created_by_name ?? "–"}</dd>
            {p.approved_by_name && <><dt>Approved by</dt><dd>{p.approved_by_name} · {fmtDate(p.approved_at)}</dd></>}
            {p.declined_reason && <><dt>Declined</dt><dd>{p.declined_reason}</dd></>}
            <dt>Privacy notice</dt><dd>{p.consent_version ? `Accepted ${fmtDate(p.consent_at)}` : "–"}</dd>
            <dt>Specials</dt><dd>{p.marketing_opt_in ? "Yes, opted in" : "No"}</dd>
          </dl>
          {!pending && p.can_approve && <button className="btn small" style={{ marginTop: 14 }} onClick={() => void showFiles()}>View ID documents</button>}
        </div>

        {p.status === "active" && qr ? (
          <div className="card member-card-wrap">
            <div className="member-card" id="member-card">
              <div className="mc-top">
                <img src="/brand/kingfisher-logo-dark.webp" alt="KingFisher CannaPOS" className="mc-logo" />
                <span className="mc-label">MEMBER</span>
              </div>
              <img src={qr} alt={`Member QR code for ${fullName(p)}`} className="mc-qr" />
              <div className="mc-name">{fullName(p)}</div>
              <div className="mc-no mono">{p.member_no}</div>
            </div>
            <div className="row" style={{ justifyContent: "center", flexWrap: "wrap" }}>
              <button className="btn small" onClick={() => window.print()}>Print card</button>
              <a className="btn small" href={qr} download={`${p.member_no}-card.png`}>Save QR</a>
              {p.can_manage && <button className="btn small ghost" onClick={() => { if (confirm("Make a new QR code? The old card stops working.")) void run(() => supabase.rpc("reissue_member_qr", { p_member_id: id }), "New card issued"); }}>Lost card</button>}
            </div>
          </div>
        ) : (
          <div className="card">
            <h3>{pending ? "ID evidence" : "Member card"}</h3>
            {pending ? (
              <div className="form" style={{ marginTop: 12 }}>
                <p className="small muted">{missing.length ? `Missing: ${missing.join(", ")}.` : "All three are saved."} You can add or retake them until the member is approved.</p>
                <div className="field"><label>ID document</label><PhotoCapture memberId={id} kind="id_photo" done={p.has_id_photo} onUploaded={() => void load()} /></div>
                <div className="field"><label>Member photo</label><PhotoCapture memberId={id} kind="selfie" done={p.has_selfie} onUploaded={() => void load()} /></div>
                <div className="field"><label>Signature{p.has_signature ? " (saved, sign again to replace it)" : ""}</label>
                  <SignaturePad ref={sig} />
                  <div className="row" style={{ marginTop: 8 }}><button className="btn primary" onClick={() => void saveSignature()}>{p.has_signature ? "Replace signature" : "Save signature"}</button><button className="btn ghost" onClick={() => sig.current?.clear()}>Clear</button></div>
                </div>
              </div>
            ) : <p className="muted" style={{ marginTop: 8 }}>The card is only available for active members.</p>}
          </div>
        )}
      </div>

      {p.status !== "pending" && <MemberRewardsCard memberId={id} canAdjust={state.status === "ready" && state.staff.role !== "budtender"} />}
      {p.status === "active" && <MemberAccountCard memberId={id} canManage={p.can_manage} />}
      {p.status !== "pending" && <MemberTabCard memberId={id} />}

      {!pending && p.can_manage && <MemberPurchases memberId={id} />}

      {p.can_manage && p.status !== "pending" && (
        <div className="card">
          <h3>Manager settings</h3>
          <div className="form-row" style={{ marginTop: 14 }}>
            <div className="field"><label htmlFor="dl">Daily limit (grams)</label><input id="dl" className="input mono" inputMode="decimal" placeholder="Unlimited" value={limits.daily} onChange={(e) => setLimits({ ...limits, daily: e.target.value.replace(/[^0-9.]/g, "") })} /></div>
            <div className="field"><label htmlFor="ml">Monthly limit (grams)</label><input id="ml" className="input mono" inputMode="decimal" placeholder="Unlimited" value={limits.monthly} onChange={(e) => setLimits({ ...limits, monthly: e.target.value.replace(/[^0-9.]/g, "") })} /></div>
            <div><button className="btn" disabled={busy} onClick={() => {
              const parse = (v: string) => (v.trim() === "" ? null : /^\d+(\.\d{1,2})?$/.test(v.trim()) && Number(v) > 0 ? Number(v) : NaN);
              const d = parse(limits.daily), m = parse(limits.monthly);
              if (Number.isNaN(d) || Number.isNaN(m)) return setError("Limits must be a number of grams above 0, like 5 or 2.5. Leave empty for no limit.");
              void run(() => supabase.rpc("set_member_limits", { p_member_id: id, p_daily_g: d, p_monthly_g: m }), "Limits saved");
            }}>Save limits</button></div>
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>Leave empty for no limit. Checkout will enforce these from Stage 4.</p>
          <div className="row" style={{ marginTop: 16, flexWrap: "wrap" }}>
            {p.status === "active" && <button className="btn small danger" onClick={() => { const r = prompt("Reason for suspending?"); if (r !== null) void run(() => supabase.rpc("set_member_status", { p_member_id: id, p_status: "suspended", p_reason: r }), "Member suspended"); }}>Suspend</button>}
            {(p.status === "suspended" || (p.status === "archived" && p.approved_at)) && <button className="btn small" onClick={() => void run(() => supabase.rpc("set_member_status", { p_member_id: id, p_status: "active", p_reason: "" }), "Member is active again")}>Reactivate</button>}
            {p.status !== "archived" && <button className="btn small ghost" onClick={() => { if (confirm("Archive this member?")) void run(() => supabase.rpc("set_member_status", { p_member_id: id, p_status: "archived", p_reason: "" }), "Member archived"); }}>Archive</button>}
          </div>
        </div>
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

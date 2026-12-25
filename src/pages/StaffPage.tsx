import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../lib/auth";
import { staffAdmin } from "../lib/api";
import { supabase, friendlyError, type Shop, type Staff } from "../lib/supabase";
import { describe, loadPresence, type Presence } from "../lib/presence";
import StaffActivity from "../components/StaffActivity";

interface Right { staff_id: string; right: string; revoked_at: string | null }

export default function StaffPage() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const token = state.status === "ready" ? state.session.access_token : "";
  const isOwner = me?.role === "owner";
  const [staff, setStaff] = useState<Staff[]>([]);
  const [activityOf, setActivityOf] = useState<Staff | null>(null);
  const [shops, setShops] = useState<Shop[]>([]);
  const [rights, setRights] = useState<Right[]>([]);
  const [rightsOk, setRightsOk] = useState(false);
  const [presence, setPresence] = useState<Presence[]>([]);
  const [tills, setTills] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [adding, setAdding] = useState(false);
  const [pinNote, setPinNote] = useState("");
  const [form, setForm] = useState({ full_name: "", role: "budtender", shop_id: "", email: "", pin: "" });

  const load = useCallback(async () => {
    const [s, sh, r] = await Promise.all([
      supabase.from("staff").select("*").order("role").order("full_name"),
      supabase.from("shops").select("*").is("archived_at", null).order("name"),
      supabase.from("staff_rights").select("staff_id,right,revoked_at").is("revoked_at", null),
    ]);
    if (s.error || sh.error) setError(friendlyError(s.error ?? sh.error));
    setStaff((s.data ?? []) as Staff[]);
    setShops((sh.data ?? []) as Shop[]);
    // If rights can't be loaded, keep the last known state and lock the switches rather than show them all off.
    if (r.error) { setRightsOk(false); setError(friendlyError(r.error)); } else { setRights((r.data ?? []) as Right[]); setRightsOk(true); }
    setForm((f) => ({ ...f, shop_id: f.shop_id || me?.shop_id || (sh.data?.[0] as Shop | undefined)?.id || "" }));
  }, [me?.shop_id]);

  // Reload whenever the sign-in token changes (e.g. right after a page refresh finishes restoring the session).
  useEffect(() => { if (token) void load(); }, [load, token]);

  // Live "who's signed in", refreshed every 30 seconds.
  useEffect(() => {
    if (!token) return;
    const pull = () => void loadPresence().then((r) => { setPresence(r.presence); setTills(r.tills); });
    pull();
    const t = window.setInterval(pull, 30_000);
    return () => window.clearInterval(t);
  }, [token]);
  const tillName = (id: string | null) => (id ? tills.find((t) => t.id === id)?.name ?? null : null);
  const onlineCount = staff.filter((s) => s.id !== me?.id && describe(presence.find((p) => p.staff_id === s.id), tillName).online).length;

  function flash(msg: string) { setToast(msg); setTimeout(() => setToast(""), 3500); }

  async function add(e: FormEvent) {
    e.preventDefault();
    setError("");
    setAdding(true);
    try {
      const res = await staffAdmin({ action: "create", ...form });
      flash(`Added ${form.full_name}. Staff ID ${String(res.staff_code)}.`);
      setForm((f) => ({ ...f, full_name: "", email: "", pin: "" }));
      await load();
    } catch (err) { setError(friendlyError(err)); } finally { setAdding(false); }
  }

  async function toggleApprove(s: Staff, enabled: boolean) {
    setError("");
    const { error: err } = await supabase.rpc("set_staff_right", { p_staff_id: s.id, p_right: "approve_members", p_enabled: enabled });
    if (err) return setError(friendlyError(err));
    flash(enabled ? `${s.full_name} can now approve new members.` : `${s.full_name} can no longer approve members.`);
    await load();
  }

  async function setActive(s: Staff, active: boolean) {
    try { await staffAdmin({ action: "set_active", staff_id: s.id, active }); flash(active ? `${s.full_name} is active again.` : `${s.full_name} is switched off.`); await load(); }
    catch (err) { setError(friendlyError(err)); }
  }

  async function resetPin(s: Staff) {
    const n = new Uint32Array(1);
    crypto.getRandomValues(n);
    const pin = String(100000 + (n[0]! % 900000));
    try { await staffAdmin({ action: "reset_pin", staff_id: s.id, pin }); setPinNote(s.id === me?.id ? `Your new PIN: ${pin}. Remember it, then close this note.` : `New PIN for ${s.full_name}: ${pin}. Tell them privately, then close this note.`); }
    catch (err) { setError(friendlyError(err)); }
  }

  const shopName = (id: string | null) => (id ? shops.find((x) => x.id === id)?.name ?? "–" : "All shops");
  const canApprove = (id: string) => rights.some((r) => r.staff_id === id && r.right === "approve_members");
  const canManage = (s: Staff) => s.id !== me?.id && s.role !== "owner" && (isOwner || s.role === "budtender");

  return (
    <>
      <div>
        <div className="eyebrow">Team</div>
        <h1 style={{ marginTop: 8 }}>Staff</h1>
        <p className="muted" style={{ marginTop: 6 }}>
          Budtenders sign in on a till with their staff ID and 6-digit PIN. Managers sign in with email and two-step verification.
          {isOwner && " Switch on “Can approve members” for a budtender who covers when the manager is away."}
        </p>
      </div>

      <div className="card">
        <h3>Add a staff member</h3>
        <form className="form" style={{ marginTop: 16 }} onSubmit={add}>
          <div className="form-row">
            <div className="field"><label htmlFor="n">Full name</label><input id="n" className="input" value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} required minLength={2} /></div>
            <div className="field"><label htmlFor="r">Role</label>
              <select id="r" className="input" value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                <option value="budtender">Budtender</option>
                {isOwner && <option value="manager">Manager</option>}
              </select></div>
            <div className="field"><label htmlFor="s">Shop</label>
              <select id="s" className="input" value={form.shop_id} onChange={(e) => setForm({ ...form, shop_id: e.target.value })} disabled={!isOwner}>
                {shops.map((sh) => <option key={sh.id} value={sh.id}>{sh.name}</option>)}
              </select></div>
            {form.role === "manager" && (
              <div className="field"><label htmlFor="em">Email (invite is sent here)</label><input id="em" className="input" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></div>
            )}
            <div className="field"><label htmlFor="p">6-digit PIN</label><input id="p" className="input mono" inputMode="numeric" maxLength={6} value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value.replace(/\D/g, "") })} required pattern="\d{6}" /></div>
          </div>
          {error && <div className="error" role="alert">{error}</div>}
          <div><button className="btn primary" disabled={adding}>{adding ? "Adding…" : "Add staff member"}</button></div>
        </form>
      </div>

      {pinNote && (
        <div className="notice row" style={{ justifyContent: "space-between" }} role="status">
          <span className="mono">{pinNote}</span>
          <button className="btn small" onClick={() => setPinNote("")}>Close</button>
        </div>
      )}

      <div className="card table-wrap">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
          <h3>Your team</h3>
          <span className="pill"><span className={`dot ${onlineCount ? "on" : "idle"}`} />{onlineCount} signed in now</span>
        </div>
        <div className="table-wrap">
        <table className="team-table">
          <thead><tr><th>Name</th><th>Right now</th><th>Staff ID</th><th>Role</th><th>Shop</th>{isOwner && <th>Approves members</th>}<th>Account</th><th /></tr></thead>
          <tbody>
            {staff.map((s) => (
              <tr key={s.id}>
                <td style={{ fontWeight: 600 }}><button type="button" className="linkbtn" style={{ fontWeight: 600 }} onClick={() => setActivityOf(s)} title="See what this person did">{s.full_name}</button>{s.email && <div className="small muted">{s.email}</div>}</td>
                <td>{(() => {
                  const v = s.id === me?.id ? { online: true, label: "You", detail: "signed in now" } : describe(presence.find((p) => p.staff_id === s.id), tillName);
                  return <div className="presence"><span className={`dot ${v.online ? "on" : "idle"}`} /><div><b>{v.label}</b>{v.detail && <div className="small muted">{v.detail}</div>}</div></div>;
                })()}</td>
                <td className="mono">{s.staff_code}</td>
                <td><span className={`badge ${s.role}`}>{s.role[0]!.toUpperCase() + s.role.slice(1)}</span></td>
                <td className="muted">{shopName(s.shop_id)}</td>
                {isOwner && (
                  <td>{s.role === "budtender"
                    ? <button className="switch" role="switch" aria-checked={canApprove(s.id)} aria-label={`Let ${s.full_name} approve members`} onClick={() => void toggleApprove(s, !canApprove(s.id))} disabled={!s.active || !rightsOk} />
                    : <span className="small muted">{s.role === "owner" ? "Always" : "Always (manager)"}</span>}</td>
                )}
                <td>{s.active ? <span className="badge ok">Active</span> : <span className="badge off">Switched off</span>}</td>
                <td style={{ whiteSpace: "nowrap", textAlign: "right" }}>
                  {s.id === me?.id && s.role !== "budtender" && <button className="btn small" title="For approving cash-ups on someone else's till" onClick={() => void resetPin(s)}>New PIN for me</button>}
                  {canManage(s) && (<>
                    {s.role === "budtender" && s.active && <button className="btn small" onClick={() => void resetPin(s)}>New PIN</button>}{" "}
                    <button className={`btn small ${s.active ? "danger" : ""}`} onClick={() => void setActive(s, !s.active)}>{s.active ? "Switch off" : "Switch on"}</button>
                  </>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
      {activityOf && <StaffActivity staffId={activityOf.id} name={activityOf.full_name} onClose={() => setActivityOf(null)} />}
    </>
  );
}

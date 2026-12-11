import { useCallback, useEffect, useState, type FormEvent } from "react";
import Icon from "../components/Icon";
import { useAuth } from "../lib/auth";
import { staffAdmin } from "../lib/api";
import { supabase, friendlyError, type Role, type Shop, type Staff } from "../lib/supabase";

const ROLE_NAME: Record<Role, string> = { owner: "Owner", manager: "Manager", budtender: "Budtender", support: "Support" };
type Dialog = { kind: "edit" | "password" | "pin"; s: Staff } | null;

// Super user only: every account in the business, role changes, sign-in details, password/PIN/authenticator resets,
// and the testing-mode switch for the authenticator step.
export default function UsersPage() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const [staff, setStaff] = useState<Staff[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [mfaOn, setMfaOn] = useState<boolean | null>(null);
  const [q, setQ] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [st, sh, mfa] = await Promise.all([
      supabase.from("staff").select("*").order("active", { ascending: false }).order("role").order("full_name"),
      supabase.from("shops").select("*").is("archived_at", null).order("name"),
      supabase.rpc("mfa_required"),
    ]);
    const err = st.error ?? sh.error;
    if (err) setError(friendlyError(err));
    setStaff((st.data ?? []) as Staff[]);
    setShops((sh.data ?? []) as Shop[]);
    setMfaOn(mfa.error ? null : Boolean(mfa.data));
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function run(label: string, fn: () => Promise<unknown>) {
    setError(""); setMsg(""); setBusy(true);
    try { await fn(); setMsg(label); setDialog(null); await load(); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(false); }
  }

  async function toggleMfa(on: boolean) {
    if (!on && !confirm("Switch OFF the authenticator code for everyone in this business? Only do this while testing.")) return;
    await run(on ? "Authenticator code is required again." : "Testing mode on: no authenticator code needed.", async () => {
      const { error: err } = await supabase.rpc("set_mfa_required", { p_on: on });
      if (err) throw err;
    });
  }

  const shopName = (id: string | null) => shops.find((s) => s.id === id)?.name ?? (id ? "Archived shop" : "All shops");
  const shown = staff.filter((s) => !q.trim() || `${s.full_name} ${s.staff_code} ${s.email ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));

  if (!me?.is_superuser) return <div className="card empty">Only the super user can open this page.</div>;

  return (
    <>
      <div>
        <div className="row" style={{ gap: 10 }}><span className="su-badge"><Icon name="crown" size={13} />Super user</span><span className="eyebrow">Admin</span></div>
        <h1 style={{ marginTop: 8 }}>Users &amp; access</h1>
        <p className="muted" style={{ marginTop: 6 }}>Edit any account, change roles and shops, and reset sign-in details. Every change is recorded in the audit log.</p>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {msg && <div className="notice" role="status">{msg}</div>}

      <div className={`card test-mode ${mfaOn === false ? "on" : ""}`}>
        <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
          <div>
            <h3>{mfaOn === false ? "Testing mode is ON" : "Authenticator code required"}</h3>
            <p className="small muted" style={{ marginTop: 4 }}>
              {mfaOn === false
                ? "Owners and managers sign in with email and password only. Switch this back on before real customers use the system."
                : "Owners and managers enter a 6-digit code from their authenticator app after their password."}
            </p>
          </div>
          {mfaOn !== null && (mfaOn
            ? <button className="btn" disabled={busy} onClick={() => void toggleMfa(false)}>Turn on testing mode</button>
            : <button className="btn primary" disabled={busy} onClick={() => void toggleMfa(true)}>Require authenticator again</button>)}
        </div>
      </div>

      <div className="card table-wrap">
        <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
          <h3>All accounts ({staff.length})</h3>
          <input className="input" style={{ maxWidth: 260, minHeight: 42 }} placeholder="Search name, code or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search accounts" />
        </div>
        <table style={{ marginTop: 8 }}>
          <thead><tr><th>Name</th><th>Role</th><th>Shop</th><th>Sign-in</th><th>Status</th><th /></tr></thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.id}>
                <td><b>{s.full_name}</b><div className="small muted mono">{s.staff_code}{s.is_superuser ? " · Super user" : ""}</div></td>
                <td><span className={`badge ${s.role}`}>{ROLE_NAME[s.role]}</span></td>
                <td className="muted">{shopName(s.shop_id)}</td>
                <td className="muted small">{s.role === "budtender" ? "Staff code + PIN" : s.email ?? "—"}</td>
                <td>{s.active ? <span className="badge ok">Active</span> : <span className="badge off">Off</span>}</td>
                <td>
                  <div className="row" style={{ gap: 6, justifyContent: "flex-end", flexWrap: "wrap" }}>
                    <button className="btn small" onClick={() => setDialog({ kind: "edit", s })}>Edit</button>
                    {s.role !== "budtender" && <button className="btn small ghost" onClick={() => setDialog({ kind: "password", s })}>Password</button>}
                    <button className="btn small ghost" onClick={() => setDialog({ kind: "pin", s })}>PIN</button>
                    {s.role !== "budtender" && (
                      <button className="btn small ghost" disabled={busy} onClick={() => {
                        if (confirm(`Reset ${s.full_name}'s authenticator? They set it up again at their next sign-in.`))
                          void run(`${s.full_name}'s authenticator was reset.`, () => staffAdmin({ action: "reset_mfa", staff_id: s.id }));
                      }}>Reset 2FA</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {dialog?.kind === "edit" && <EditDialog s={dialog.s} shops={shops} self={dialog.s.id === me.id} busy={busy} onClose={() => setDialog(null)}
        onSave={(body) => void run(`${dialog.s.full_name} saved.`, () => staffAdmin({ action: "super_update", staff_id: dialog.s.id, ...body }))} />}
      {dialog?.kind === "password" && <SecretDialog title={`New password for ${dialog.s.full_name}`} hint="At least 8 characters. Tell them in person, not by message." type="password" busy={busy} onClose={() => setDialog(null)}
        onSave={(v) => void run(`${dialog.s.full_name}'s password was changed.`, () => staffAdmin({ action: "set_password", staff_id: dialog.s.id, password: v }))} />}
      {dialog?.kind === "pin" && <SecretDialog title={`New PIN for ${dialog.s.full_name}`} hint="6 digits, used to sign in on a till." type="pin" busy={busy} onClose={() => setDialog(null)}
        onSave={(v) => void run(`${dialog.s.full_name}'s PIN was reset.`, () => staffAdmin({ action: "reset_pin", staff_id: dialog.s.id, pin: v }))} />}
    </>
  );
}

function EditDialog({ s, shops, self, busy, onClose, onSave }: { s: Staff; shops: Shop[]; self: boolean; busy: boolean; onClose: () => void; onSave: (b: Record<string, unknown>) => void }) {
  const [name, setName] = useState(s.full_name);
  const [role, setRole] = useState<Role>(s.role);
  const [shop, setShop] = useState(s.shop_id ?? shops[0]?.id ?? "");
  const [email, setEmail] = useState(s.email ?? "");
  const [password, setPassword] = useState("");
  const [active, setActive] = useState(s.active);
  const promoting = s.role === "budtender" && role !== "budtender";

  function submit(e: FormEvent) {
    e.preventDefault();
    onSave({
      full_name: name.trim(), role, shop_id: role === "owner" ? null : shop, active,
      email: role === "budtender" ? null : email.trim(), ...(promoting || password ? { password } : {}),
    });
  }
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Edit ${s.full_name}`}>
      <form className="modal-card form" onSubmit={submit}>
        <div className="row-between"><h3>Edit {s.full_name}</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        <div className="field"><label htmlFor="u-n">Full name</label><input id="u-n" className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} /></div>
        <div className="field"><label>Role</label>
          <div className="segmented" role="radiogroup" aria-label="Role">
            {(["owner", "manager", "budtender"] as Role[]).map((r) => (
              <button key={r} type="button" role="radio" aria-checked={role === r} disabled={self && r !== "owner"} onClick={() => setRole(r)}>{ROLE_NAME[r]}</button>
            ))}
          </div>
          {self && <span className="small muted">You can't change your own role.</span>}
        </div>
        {role !== "owner" && (
          <div className="field"><label htmlFor="u-s">Shop</label>
            <select id="u-s" className="input" value={shop} onChange={(e) => setShop(e.target.value)}>{shops.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          </div>
        )}
        {role !== "budtender" && (
          <div className="field"><label htmlFor="u-e">Sign-in email</label><input id="u-e" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
        )}
        {role !== "budtender" && (
          <div className="field"><label htmlFor="u-p">{promoting ? "Password (needed to sign in by email)" : "New password (optional)"}</label>
            <input id="u-p" className="input" type="password" autoComplete="new-password" minLength={8} maxLength={72} required={promoting} value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        )}
        {!self && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> <span>Account is active</span></label>}
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
      </form>
    </div>
  );
}

function SecretDialog({ title, hint, type, busy, onClose, onSave }: { title: string; hint: string; type: "password" | "pin"; busy: boolean; onClose: () => void; onSave: (v: string) => void }) {
  const [v, setV] = useState("");
  const ok = type === "pin" ? /^\d{6}$/.test(v) : v.length >= 8 && v.length <= 72;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <form className="modal-card form" onSubmit={(e) => { e.preventDefault(); if (ok) onSave(v); }}>
        <div className="row-between"><h3>{title}</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        <div className="field">
          <label htmlFor="sec">{type === "pin" ? "New 6-digit PIN" : "New password"}</label>
          <input id="sec" className={`input ${type === "pin" ? "mono" : ""}`} autoFocus type="password" autoComplete="new-password"
            inputMode={type === "pin" ? "numeric" : undefined} maxLength={type === "pin" ? 6 : 72}
            value={v} onChange={(e) => setV(type === "pin" ? e.target.value.replace(/\D/g, "") : e.target.value)} />
          <span className="small muted">{hint}</span>
        </div>
        <button className="btn primary" disabled={!ok || busy}>{busy ? "Saving…" : "Save"}</button>
      </form>
    </div>
  );
}

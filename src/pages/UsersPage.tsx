import { useCallback, useEffect, useState, type FormEvent } from "react";
import Icon from "../components/Icon";
import StaffActivity from "../components/StaffActivity";
import PasswordInput from "../components/PasswordInput";
import { useAuth } from "../lib/auth";
import { staffAdmin } from "../lib/api";
import { supabase, friendlyError, type Role, type Shop, type Staff } from "../lib/supabase";

const ROLE_NAME: Record<Role, string> = { owner: "Owner", manager: "Manager", budtender: "Budtender", support: "Support" };
type Dialog = { kind: "edit" | "password" | "pin"; s: Staff } | { kind: "invite" } | { kind: "reset"; staffId?: string; email?: string } | { kind: "create" } | { kind: "purge"; email: string } | null;
type Choice = Role | "super";

// Main admin only (Shane): every account in the business, role changes (incl. super user = owner + licensing portal),
// sign-in details, password/PIN/authenticator resets, and the testing-mode switch for the authenticator step.
export default function UsersPage() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const [staff, setStaff] = useState<Staff[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [mfaOn, setMfaOn] = useState<boolean | null>(null);
  const [q, setQ] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [activityOf, setActivityOf] = useState<Staff | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [resetEmail, setResetEmail] = useState("");
  const [purgeEmail, setPurgeEmail] = useState("");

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
    // Close the dialog so the message is not hidden behind it, and bring it into view.
    // Part of it may have been saved, so the list is read again before anyone can open it to edit.
    catch (e) { await load(); setError(friendlyError(e)); setDialog(null); }
    finally { setBusy(false); window.scrollTo({ top: 0, behavior: "smooth" }); }
  }

  async function toggleMfa(on: boolean) {
    if (!on && !confirm("Switch OFF the authenticator code for every business on CannaPOS, including new sign-ups? Only do this while testing.")) return;
    await run(on ? "Authenticator code is required again." : "Testing mode on: no authenticator code needed.", async () => {
      const { error: err } = await supabase.rpc("set_mfa_required", { p_on: on });
      if (err) throw err;
    });
  }

  const shopName = (id: string | null) => shops.find((s) => s.id === id)?.name ?? (id ? "Archived shop" : "All shops");
  const shown = staff.filter((s) => !q.trim() || `${s.full_name} ${s.staff_code} ${s.email ?? ""}`.toLowerCase().includes(q.trim().toLowerCase()));

  if (!me?.is_main_admin) return <div className="card empty">Only the main admin can open this page.</div>;

  const supers = staff.filter((s) => s.is_superuser && s.active);
  // The account goes first, so a refused change leaves the Console access alone. Making a super user a manager or budtender
  // takes the Console away in the same step (the database does it). Only "owner" and "super user" need a second step.
  // A new password goes last, so a refused password can't hold back the access change. (A budtender who gets a sign-in needs
  // the password in the first step.)
  async function saveEdit(s: Staff, body: Record<string, unknown>, choice: Choice) {
    const wasSuper = !!s.is_superuser;
    const { password, ...details } = body;
    const later = !!password && s.role !== "budtender";
    await staffAdmin({ action: "super_update", staff_id: s.id, ...(later ? details : body) });
    if (wasSuper ? choice === "owner" : choice === "super") {
      const { error: err } = await supabase.rpc("set_super_user", { p_staff_id: s.id, p_on: !wasSuper });
      if (err) throw new Error(`The details were saved, but the licensing portal access${later ? " and the password weren't" : " wasn't"} changed: ${friendlyError(err)}`);
    }
    if (later) try { await staffAdmin({ action: "set_password", staff_id: s.id, password }); }
    catch (e) { throw new Error(`Everything was saved except the password. ${friendlyError(e)}`); }
  }
  async function removeSuper(s: Staff) {
    if (!confirm(`Take the licensing portal away from ${s.full_name}? They stay an owner of the business.`)) return;
    await run(`${s.full_name} is no longer a super user.`, async () => {
      const { error: err } = await supabase.rpc("set_super_user", { p_staff_id: s.id, p_on: false });
      if (err) throw err;
    });
  }

  return (
    <>
      <div>
        <div className="row" style={{ gap: 10 }}><span className="su-badge"><Icon name="crown" size={13} />Main admin</span><span className="eyebrow">Admin</span></div>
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
                ? "Every business on CannaPOS, including brand-new sign-ups, signs in with email and password only. Switch this back on before real customers use the system."
                : "Owners and managers of every business enter a 6-digit code from their authenticator app after their password."}
            </p>
          </div>
          {mfaOn !== null && (mfaOn
            ? <button className="btn" disabled={busy} onClick={() => void toggleMfa(false)}>Turn on testing mode</button>
            : <button className="btn primary" disabled={busy} onClick={() => void toggleMfa(true)}>Require authenticator again</button>)}
        </div>
      </div>

      <div className="card su-card">
        <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
          <div>
            <h3>Licensing portal access</h3>
            <p className="small muted" style={{ marginTop: 4 }}>Super users are owners who can also open the KingFisher Console: licences, billing, market suppliers and support. Only you can add or remove them, and nobody can remove you.</p>
          </div>
          <button className="btn primary" onClick={() => setDialog({ kind: "invite" })}><Icon name="plus" size={16} />Add a super user</button>
        </div>
        <ul className="su-list">
          {supers.map((s) => (
            <li key={s.id}>
              <span className="avatar">{s.full_name.split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase()}</span>
              <span className="su-who"><b>{s.full_name}</b><small>{s.email ?? s.staff_code}</small></span>
              {s.is_main_admin
                ? <span className="su-badge"><Icon name="crown" size={13} />Main admin</span>
                : <button className="btn small ghost" disabled={busy} onClick={() => void removeSuper(s)}>Remove</button>}
            </li>
          ))}
        </ul>
        <p className="small muted">Someone who already has an account? Press <b>Edit</b> on their row below and choose <b>Super user</b>.</p>
      </div>

      <div className="card table-wrap">
        <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
          <h3>All accounts ({staff.length})</h3>
          <input className="input" style={{ maxWidth: 260, minHeight: 42 }} placeholder="Search name, code or email" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search accounts" />
        </div>
        <div className="table-wrap">
        <table className="team-table" style={{ marginTop: 8 }}>
          <thead><tr><th>Name</th><th>Role</th><th>Shop</th><th>Sign-in</th><th>Status</th><th /></tr></thead>
          <tbody>
            {shown.map((s) => (
              <tr key={s.id}>
                <td><button type="button" className="linkbtn" style={{ fontWeight: 700 }} onClick={() => setActivityOf(s)} title="See what this person did">{s.full_name}</button><div className="small muted mono">{s.staff_code}{s.is_main_admin ? " · Main admin" : ""}</div></td>
                <td>{s.is_superuser ? <span className="su-badge"><Icon name="crown" size={12} />Super user</span> : <span className={`badge ${s.role}`}>{ROLE_NAME[s.role]}</span>}</td>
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
      </div>

      <div className="card danger-zone">
        <div className="row-between" style={{ flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
          <div style={{ flex: "1 1 320px" }}>
            <h3>Reset a test account</h3>
            <p className="small muted" style={{ marginTop: 4 }}>Wipes a login so the same email can sign up again from scratch. Type the email of anyone in this business, or of someone who signed up a test business (that whole test business is wiped). You can also press <b>Edit</b> on a row, then <b>Reset account</b>. Paying clients can never be wiped.</p>
          </div>
          <form className="row" style={{ gap: 8, flex: "1 1 320px", justifyContent: "flex-end" }} onSubmit={(e) => { e.preventDefault(); if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(resetEmail.trim())) setDialog({ kind: "reset", email: resetEmail.trim().toLowerCase() }); }}>
            <input className="input" style={{ maxWidth: 280, minHeight: 42 }} type="email" placeholder="their@email.com" value={resetEmail} onChange={(e) => setResetEmail(e.target.value)} aria-label="Email of the account to reset" />
            <button className="btn danger" disabled={busy || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(resetEmail.trim())}>Look up</button>
          </form>
        </div>
      </div>

      <div className="card danger-zone">
        <div className="row-between" style={{ flexWrap: "wrap", gap: 12, alignItems: "flex-end" }}>
          <div style={{ flex: "1 1 320px" }}>
            <h3>Create or purge a login</h3>
            <p className="small muted" style={{ marginTop: 4 }}><b>Create</b> makes a sign-in straight away with a password you hand over (a new business owner, or a super user). <b>Purge</b> removes an email from CannaPOS completely, in any business: the sign-in, staff records, a business they own alone, supplier logins and waiting licences, so the email can start again as a first-time user. Purging can't be undone.</p>
          </div>
          <div className="row" style={{ gap: 8, flex: "1 1 320px", justifyContent: "flex-end", flexWrap: "wrap" }}>
            <button className="btn primary" disabled={busy} onClick={() => setDialog({ kind: "create" })}>Create login</button>
            <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(purgeEmail.trim())) setDialog({ kind: "purge", email: purgeEmail.trim().toLowerCase() }); }}>
              <input className="input" style={{ maxWidth: 260, minHeight: 42 }} type="email" placeholder="their@email.com" value={purgeEmail} onChange={(e) => setPurgeEmail(e.target.value)} aria-label="Email of the login to purge" />
              <button className="btn danger" disabled={busy || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(purgeEmail.trim())}>Purge…</button>
            </form>
          </div>
        </div>
      </div>

      {dialog?.kind === "create" && <CreateLoginDialog busy={busy} onClose={() => setDialog(null)}
        onSave={(b) => void run(b.kind === "owner"
          ? `Login created for ${String(b.email)}. They sign in with that password and land in the setup wizard for ${String(b.business_name)}.`
          : `Super user ${String(b.full_name)} created. They sign in with that password.`, () => staffAdmin({ action: "create_login", ...b }))} />}
      {dialog?.kind === "purge" && <PurgeDialog email={dialog.email} busy={busy} onClose={() => setDialog(null)}
        onPurge={(typed, orgs) => void run(`${dialog.email} was purged. It can now sign up as a first-time user.`, async () => { await staffAdmin({ action: "purge_login", email: dialog.email, confirm: typed, expect_orgs: orgs }); setPurgeEmail(""); })} />}
      {dialog?.kind === "reset" && <ResetDialog staffId={dialog.staffId} email={dialog.email} busy={busy} onClose={() => setDialog(null)}
        onReset={(confirmText, label) => void run(label, async () => { await staffAdmin({ action: "reset_account", staff_id: dialog.staffId ?? null, email: dialog.email ?? null, confirm: confirmText }); setResetEmail(""); })} />}
      {dialog?.kind === "edit" && <EditDialog s={dialog.s} shops={shops} self={dialog.s.id === me.id} busy={busy} onClose={() => setDialog(null)}
        onSave={(body, choice) => void run(`${dialog.s.full_name} saved.`, () => saveEdit(dialog.s, body, choice))}
        onReset={() => setDialog({ kind: "reset", staffId: dialog.s.id })} />}
      {dialog?.kind === "invite" && <InviteDialog busy={busy} onClose={() => setDialog(null)}
        onSave={(name, email) => void run(`Invite sent to ${email}. Once they choose a password from the email, they can open the licensing portal.`, () => staffAdmin({ action: "invite_super", full_name: name, email }))} />}
      {dialog?.kind === "password" && <SecretDialog title={`New password for ${dialog.s.full_name}`} hint="At least 10 characters. Tell them in person, not by message." type="password" busy={busy} onClose={() => setDialog(null)}
        onSave={(v) => void run(`${dialog.s.full_name}'s password was changed.`, () => staffAdmin({ action: "set_password", staff_id: dialog.s.id, password: v }))} />}
      {dialog?.kind === "pin" && <SecretDialog title={`New PIN for ${dialog.s.full_name}`} hint="6 digits, used to sign in on a till." type="pin" busy={busy} onClose={() => setDialog(null)}
        onSave={(v) => void run(`${dialog.s.full_name}'s PIN was reset.`, () => staffAdmin({ action: "reset_pin", staff_id: dialog.s.id, pin: v }))} />}
      {activityOf && <StaffActivity staffId={activityOf.id} name={activityOf.full_name} onClose={() => setActivityOf(null)} />}
    </>
  );
}

function EditDialog({ s, shops, self, busy, onClose, onSave, onReset }: { s: Staff; shops: Shop[]; self: boolean; busy: boolean; onClose: () => void; onSave: (b: Record<string, unknown>, choice: Choice) => void; onReset: () => void }) {
  const [name, setName] = useState(s.full_name);
  const [choice, setChoice] = useState<Choice>(s.is_superuser ? "super" : s.role);
  const role: Role = choice === "super" ? "owner" : choice;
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
    }, choice);
  }
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Edit ${s.full_name}`}>
      <form className="modal-card form" onSubmit={submit}>
        <div className="row-between"><h3>Edit {s.full_name}</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        <div className="field"><label htmlFor="u-n">Full name</label><input id="u-n" className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} /></div>
        <div className="field"><label>Role</label>
          <div className="segmented" role="radiogroup" aria-label="Role">
            {(["super", "owner", "manager", "budtender"] as Choice[]).map((r) => (
              <button key={r} type="button" role="radio" aria-checked={choice === r} disabled={self && r !== choice} onClick={() => setChoice(r)}>{r === "super" ? "Super user" : ROLE_NAME[r]}</button>
            ))}
          </div>
          {self && <p className="small muted" style={{ margin: "6px 0 0" }}>You're the main admin: your role can't change.</p>}
          {!self && choice === "super" && <p className="small muted" style={{ margin: "6px 0 0" }}>Owner of the business, plus the licensing portal (KingFisher Console).</p>}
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
            <PasswordInput id="u-p" className="input" autoComplete="new-password" minLength={10} maxLength={72} required={promoting} value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        )}
        {!self && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> <span>Account is active</span></label>}
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
        {!s.is_main_admin && (
          <div className="reset-row">
            <span className="small muted">Testing? Wipe this login so the email can sign up again from scratch.</span>
            <button type="button" className="btn small danger" disabled={busy} onClick={onReset}>Reset account…</button>
          </div>
        )}
      </form>
    </div>
  );
}

function SecretDialog({ title, hint, type, busy, onClose, onSave }: { title: string; hint: string; type: "password" | "pin"; busy: boolean; onClose: () => void; onSave: (v: string) => void }) {
  const [v, setV] = useState("");
  const ok = type === "pin" ? /^\d{6}$/.test(v) : v.length >= 10 && v.length <= 72;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <form className="modal-card form" onSubmit={(e) => { e.preventDefault(); if (ok) onSave(v); }}>
        <div className="row-between"><h3>{title}</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        <div className="field">
          <label htmlFor="sec">{type === "pin" ? "New 6-digit PIN" : "New password"}</label>
          {type === "pin"
            ? <input id="sec" className="input mono" autoFocus type="password" autoComplete="new-password" inputMode="numeric" maxLength={6}
                value={v} onChange={(e) => setV(e.target.value.replace(/\D/g, ""))} />
            : <PasswordInput id="sec" autoFocus autoComplete="new-password" maxLength={72} value={v} onChange={(e) => setV(e.target.value)} />}
          <span className="small muted">{hint}</span>
        </div>
        <button className="btn primary" disabled={!ok || busy}>{busy ? "Saving…" : "Save"}</button>
      </form>
    </div>
  );
}

function InviteDialog({ busy, onClose, onSave }: { busy: boolean; onClose: () => void; onSave: (name: string, email: string) => void }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const ok = name.trim().length >= 2 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Add a super user">
      <form className="modal-card form" onSubmit={(e) => { e.preventDefault(); if (ok) onSave(name.trim(), email.trim().toLowerCase()); }}>
        <div className="row-between"><h3>Add a super user</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        <p className="small muted">They get an email to choose a password. Then they sign in like you do and see the licensing portal. They join this business as an owner.</p>
        <div className="field"><label htmlFor="iv-n">Full name</label><input id="iv-n" className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></div>
        <div className="field"><label htmlFor="iv-e">Email</label><input id="iv-e" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <button className="btn primary" disabled={!ok || busy}>{busy ? "Sending…" : "Send invite"}</button>
      </form>
    </div>
  );
}

type ResetPreview = {
  error?: string; scope?: "person" | "business" | "login"; confirm?: string; name?: string; email?: string | null; business?: string;
  counts?: { logins: number; shops: number; products: number; members: number; sales: number };
};

// Main admin only: shows exactly what goes, then asks to type the email (or staff code) before anything is wiped.
function ResetDialog({ staffId, email, busy, onClose, onReset }: { staffId?: string; email?: string; busy: boolean; onClose: () => void; onReset: (confirmText: string, label: string) => void }) {
  const [p, setP] = useState<ResetPreview | null>(null);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    let live = true;
    staffAdmin({ action: "reset_preview", staff_id: staffId ?? null, email: email ?? null })
      .then((r) => { if (live) setP(r as ResetPreview); }, (e) => { if (live) setP({ error: friendlyError(e) }); });
    return () => { live = false; };
  }, [staffId, email]);
  const ok = !!p?.confirm && typed.trim().toLowerCase() === p.confirm.toLowerCase();
  const who = p?.name ?? p?.email ?? "this account";
  const label = p?.scope === "business"
    ? `The test business ${p.business} was wiped. ${p.email ?? "They"} can sign up again from scratch.`
    : `${who} was reset. ${p?.email ? `${p.email} can sign up again from scratch.` : ""}`;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Reset account">
      <form className="modal-card form" onSubmit={(e) => { e.preventDefault(); if (ok && p?.confirm) onReset(typed.trim(), label.trim()); }}>
        <div className="row-between"><h3>{p?.scope === "business" ? "Wipe test business" : "Reset account"}</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        {!p && <p className="small muted">Looking up the account…</p>}
        {p?.error && <div className="error" role="alert">{p.error}</div>}
        {p?.scope === "person" && (
          <ul className="reset-list">
            <li><b>{p.name}</b>{p.email ? ` (${p.email})` : ""} loses their sign-in, PIN, authenticator and licensing portal access.</li>
            <li>They leave {p.business}. If they already made sales or other records, those stay, marked "Removed account".</li>
            {p.email && <li>{p.email} can then sign up again at the sign-up page and see the whole process.</li>}
          </ul>
        )}
        {p?.scope === "business" && p.counts && (
          <ul className="reset-list">
            <li><b>{p.email}</b> belongs to the trial business <b>{p.business}</b>.</li>
            <li>Everything in it is deleted for good: {plural(p.counts.shops, "shop")}, {plural(p.counts.products, "product")}, {plural(p.counts.members, "member")}, {plural(p.counts.sales, "sale")}, its history and its trial licence.</li>
            <li>All {plural(p.counts.logins, "login")} of that business are removed. The email can sign up again from scratch.</li>
          </ul>
        )}
        {p?.scope === "login" && (
          <ul className="reset-list">
            <li><b>{p.email}</b> started signing up but never finished. The login and the waiting trial are removed.</li>
            <li>The email can sign up again from scratch.</li>
          </ul>
        )}
        {p?.confirm && (
          <div className="field">
            <label htmlFor="rs-c">To confirm, type {p.confirm.includes("@") ? "the email" : "the staff code"}</label>
            <input id="rs-c" className="input" autoFocus autoComplete="off" spellCheck={false} placeholder={p.confirm} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
        )}
        {p?.confirm && <button className="btn danger solid" disabled={!ok || busy}>{busy ? "Resetting…" : p.scope === "business" ? "Wipe test business" : "Reset account"}</button>}
      </form>
    </div>
  );
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

function CreateLoginDialog({ busy, onClose, onSave }: { busy: boolean; onClose: () => void; onSave: (b: Record<string, unknown>) => void }) {
  const [kind, setKind] = useState<"owner" | "super">("owner");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [business, setBusiness] = useState("");
  const [pkg, setPkg] = useState("trial");
  const ok = name.trim().length >= 2 && EMAIL_RE.test(email.trim()) && password.length >= 10 && password.length <= 72
    && (kind === "super" || business.trim().length >= 2);
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Create a login">
      <form className="modal-card form" onSubmit={(e) => { e.preventDefault(); if (ok) onSave({ kind, full_name: name.trim(), email: email.trim().toLowerCase(), password, business_name: business.trim(), package: pkg }); }}>
        <div className="row-between"><h3>Create a login</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        <div className="field">
          <label htmlFor="cl-k">Who is it for?</label>
          <select id="cl-k" className="input" value={kind} onChange={(e) => setKind(e.target.value as "owner" | "super")}>
            <option value="owner">A new business owner (gets a licence and the setup wizard)</option>
            <option value="super">A super user in this business (licensing portal)</option>
          </select>
        </div>
        <div className="field"><label htmlFor="cl-n">Full name</label><input id="cl-n" className="input" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} /></div>
        <div className="field"><label htmlFor="cl-e">Email</label><input id="cl-e" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
        <div className="field">
          <label htmlFor="cl-p">Password</label>
          <PasswordInput id="cl-p" autoComplete="new-password" maxLength={72} value={password} onChange={(e) => setPassword(e.target.value)} />
          <span className="small muted">At least 10 characters. Hand it over in person, not by message.</span>
        </div>
        {kind === "owner" && (
          <>
            <div className="field"><label htmlFor="cl-b">Business name</label><input id="cl-b" className="input" value={business} onChange={(e) => setBusiness(e.target.value)} maxLength={120} /></div>
            <div className="field">
              <label htmlFor="cl-l">Licence</label>
              <select id="cl-l" className="input" value={pkg} onChange={(e) => setPkg(e.target.value)}>
                <option value="trial">Trial (14 days)</option><option value="monthly">Monthly</option><option value="yearly">Yearly</option><option value="lifetime">Lifetime</option>
              </select>
              <span className="small muted">You can change it later in the Licence console.</span>
            </div>
          </>
        )}
        <button className="btn primary" disabled={!ok || busy}>{busy ? "Creating…" : "Create login"}</button>
      </form>
    </div>
  );
}

type PurgePreview = {
  error?: string; email?: string; confirm?: string; has_login?: boolean; waiting_licences?: number;
  people?: { staff_id: string; name: string; business: string }[];
  businesses?: { organisation_id: string; business: string; shops: number; members: number; products: number; sales: number; logins: number }[];
  suppliers?: { supplier_id: string; name: string }[];
};

// Main admin only: lists everything tied to the email, then asks to type it before anything is deleted.
function PurgeDialog({ email, busy, onClose, onPurge }: { email: string; busy: boolean; onClose: () => void; onPurge: (typed: string, orgs: string[]) => void }) {
  const [p, setP] = useState<PurgePreview | null>(null);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    let live = true;
    staffAdmin({ action: "purge_preview", email })
      .then((r) => { if (live) setP(r as PurgePreview); }, (e) => { if (live) setP({ error: friendlyError(e) }); });
    return () => { live = false; };
  }, [email]);
  const ok = !!p?.confirm && typed.trim().toLowerCase() === p.confirm;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Purge login">
      <form className="modal-card form" onSubmit={(e) => { e.preventDefault(); if (ok) onPurge(typed.trim(), (p?.businesses ?? []).map((b) => b.organisation_id)); }}>
        <div className="row-between"><h3>Purge login</h3><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        {!p && <p className="small muted">Looking up everything tied to {email}…</p>}
        {p?.error && <div className="error" role="alert">{p.error}</div>}
        {p?.confirm && (
          <ul className="reset-list">
            {p.has_login && <li>The sign-in for <b>{p.email}</b> is deleted (password, authenticator, sessions).</li>}
            {(p.people ?? []).map((x) => <li key={x.staff_id}><b>{x.name}</b> leaves {x.business}. If they made sales or other records, those stay, marked "Removed account".</li>)}
            {(p.businesses ?? []).map((b) => <li key={b.organisation_id}>The business <b>{b.business}</b> is wiped for good: {plural(b.shops, "shop")}, {plural(b.products, "product")}, {plural(b.members, "member")}, {plural(b.sales, "sale")}, its licence and all {plural(b.logins, "login")}.</li>)}
            {(p.suppliers ?? []).map((x) => <li key={x.supplier_id}>KingFisher Market supplier <b>{x.name}</b>: the login is removed, and the supplier too if nobody else uses it.</li>)}
            {!!p.waiting_licences && <li>{plural(p.waiting_licences, "waiting licence")} for this email {p.waiting_licences === 1 ? "is" : "are"} removed.</li>}
            <li>Then {p.email} can sign up again as a first-time user.</li>
          </ul>
        )}
        {p?.confirm && (
          <div className="field">
            <label htmlFor="pg-c">To confirm, type the email</label>
            <input id="pg-c" className="input" autoFocus autoComplete="off" spellCheck={false} placeholder={p.confirm} value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
        )}
        {p?.confirm && <button className="btn danger solid" disabled={!ok || busy}>{busy ? "Purging…" : "Purge for good"}</button>}
      </form>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import Icon from "../components/Icon";
import { supabase, friendlyError } from "../lib/supabase";
import { money, toCents } from "../lib/products";
import { fmtTime } from "../lib/checkout";

// KingFisher Console (Shane only): who may use CannaPOS. Manual and simple: the client pays Shane's invoice,
// Shane grants or extends here. Nothing locks by itself; only Suspend does. No member data is ever shown here.

type Pkg = "trial" | "monthly" | "yearly" | "lifetime";
type State = "invited" | "active" | "due_soon" | "overdue" | "suspended";
interface Client {
  id: string; licence_no: number; business_name: string; owner_email: string; package: Pkg; shops_allowed: number;
  starts_at: string; ends_at: string | null; state: State; suspended_reason: string | null; organisation: string | null;
  shops: number; staff: number; last_sale_at: string | null; joined?: boolean;
}
interface Overview { clients: Client[]; income: { month: string; amount_cents: number }[] }
interface LicenceEvent { id: string; action: string; package: Pkg | null; detail: string | null; amount_cents: number | null; invoice_ref: string | null; payment_ref: string | null; note: string | null; ends_at: string | null; at: string }
interface ClientDetail {
  id: string; licence_no: number; business_name: string; owner_email: string; package: Pkg; shops_allowed: number; starts_at: string; ends_at: string | null;
  state: State; suspended_reason: string | null; notes: string | null; organisation: string | null; organisation_id: string | null;
  shops: { name: string; code: string; archived: boolean }[]; staff: Record<string, number>; owners: { name: string; email: string | null; phone: string | null }[];
  last_sale_at: string | null; events: LicenceEvent[]; joined?: boolean; last_active_at?: string | null;
}

export const PKG_LABEL: Record<Pkg, string> = { trial: "Trial · 14 days", monthly: "Monthly", yearly: "Yearly", lifetime: "Lifetime" };
const STATE: Record<State, { label: string; cls: string }> = {
  invited: { label: "Waiting for set-up", cls: "" }, active: { label: "Active", cls: "ok" }, due_soon: { label: "Due soon", cls: "warn" },
  overdue: { label: "Overdue", cls: "danger" }, suspended: { label: "Suspended", cls: "danger" },
};
const ACTION_LABEL: Record<string, string> = {
  grant: "Licence granted", extend: "Extended", change_package: "Package changed", change_shops: "Shops changed", suspend: "Suspended",
  restore: "Restored", change_email: "Owner email changed", resend_invite: "Invite email", set_up: "Business set up", payment: "Payment recorded", note: "Note",
};
type Filter = "all" | "active" | "billing" | "due_soon" | "overdue" | "suspended" | "invited";
const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All clients" }, { id: "active", label: "Active" }, { id: "billing", label: "Overdue / paused" }, { id: "due_soon", label: "Due soon" }, { id: "overdue", label: "Overdue" }, { id: "suspended", label: "Suspended" }, { id: "invited", label: "Waiting for set-up" },
];
const dateOnly = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Johannesburg" }) : "Never");
const daysLeft = (iso: string | null) => (iso ? Math.ceil((Date.parse(iso) - Date.now()) / 86_400_000) : null);

async function sendInvite(licenceId: string): Promise<void> {
  const { error } = await supabase.functions.invoke("licence-admin", { body: { action: "invite", licence_id: licenceId } });
  if (error) {
    let msg = error.message;
    try { const ctx = (error as { context?: Response }).context; if (ctx) msg = ((await ctx.json()) as { error?: string }).error ?? msg; } catch { /* generic */ }
    throw new Error(msg);
  }
}

export default function ConsolePage() {
  const nav = useNavigate();
  const [qp] = useSearchParams();
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState<Filter>(() => (FILTERS.some((f) => f.id === qp.get("filter")) ? (qp.get("filter") as Filter) : "all"));
  const [q, setQ] = useState("");
  const [granting, setGranting] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [toast, setToast] = useState("");

  const load = useCallback(async () => {
    const { data: d, error: err } = await supabase.rpc("console_overview");
    if (err) return setError(friendlyError(err));
    setError(""); setData(d as Overview);
  }, []);
  useEffect(() => { void load(); }, [load]);

  const clients = data?.clients ?? [];
  const count = (s: State) => clients.filter((c) => c.state === s).length;
  const thisMonth = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" }).slice(0, 7);
  const income = data?.income.find((m) => m.month === thisMonth)?.amount_cents ?? 0;
  const shown = useMemo(() => clients
    .filter((c) => filter === "all" || (filter === "active" ? c.state === "active" || c.state === "due_soon" : filter === "billing" ? c.state === "overdue" || c.state === "suspended" : c.state === filter))
    .filter((c) => !q.trim() || [c.business_name, c.owner_email, c.organisation ?? "", `#${c.licence_no}`].some((v) => v.toLowerCase().includes(q.trim().toLowerCase()))),
  [clients, filter, q]);

  if (error && !data) {
    return <div className="card center-card"><img src="/brand/kingfisher-mark-hd.webp" alt="" width={72} /><h2>KingFisher Console</h2><p className="muted">{error}</p></div>;
  }

  return (
    <>
      <div className="console-hero">
        <div>
          <div className="row" style={{ gap: 10 }}><span className="su-badge"><Icon name="crown" size={13} />Super user</span><span className="eyebrow">KingFisher Console · system admin</span></div>
          <h1 style={{ marginTop: 8 }}>Licences</h1>
          <p className="muted" style={{ marginTop: 6, maxWidth: 640 }}>
            Who may use CannaPOS. Grant after your invoice is paid, extend when they renew. Nothing locks by itself: only Suspend does,
            and a suspended business can still view and export. Member data never shows here.
          </p>
        </div>
        <div className="row" style={{ gap: 8 }}><Link className="btn" to="/console/billing"><Icon name="invoice" size={17} />Billing &amp; plans</Link><button className="btn primary" onClick={() => setGranting(true)}>+ Grant licence</button></div>
      </div>

      {toast && <div className="notice row" style={{ justifyContent: "space-between" }} role="status"><span>{toast}</span><button className="btn small" onClick={() => setToast("")}>OK</button></div>}
      {error && <div className="error" role="alert">{error}</div>}

      <div className="grid tiles console-tiles">
        <Tile label="Active" value={count("active") + count("due_soon")} sub={`${clients.filter((c) => c.package === "trial" && c.state !== "suspended").length} on trial`} onClick={() => setFilter("active")} />
        <Tile label="Due soon" value={count("due_soon")} sub="Ending within 14 days" tone={count("due_soon") ? "warn" : undefined} onClick={() => setFilter("due_soon")} />
        <Tile label="Overdue" value={count("overdue")} sub="Still working, needs renewal" tone={count("overdue") ? "danger" : undefined} onClick={() => setFilter("overdue")} />
        <Tile label="Suspended" value={count("suspended")} sub="View and export only" tone={count("suspended") ? "danger" : undefined} onClick={() => setFilter("suspended")} />
        <Tile label="Income this month" value={money(income)} sub="From payments you recorded" mono onClick={() => nav("/console/billing")} />
      </div>

      <div className="card table-wrap">
        <div className="row-between" style={{ flexWrap: "wrap", gap: 12, marginBottom: 12 }}>
          <div className="chips" role="tablist" aria-label="Filter clients">
            {FILTERS.map((f) => <button key={f.id} role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}{f.id !== "all" && count(f.id as State) ? ` · ${count(f.id as State)}` : ""}</button>)}
          </div>
          <input className="input" style={{ maxWidth: 280 }} type="search" placeholder="Search business, email or #" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search clients" />
        </div>
        {!data ? <div className="empty">Loading…</div> : shown.length === 0 ? (
          <div className="empty"><img src="/brand/kingfisher-mark-hd.webp" alt="" />{clients.length ? "No clients match." : "No licences yet. Grant the first one."}</div>
        ) : (
          <table className="clickable">
            <thead><tr><th>#</th><th>Business</th><th>Package</th><th>Shops</th><th>Ends</th><th>Status</th><th>Last sale</th></tr></thead>
            <tbody>
              {shown.map((c) => {
                const d = daysLeft(c.ends_at);
                return (
                  <tr key={c.id} onClick={() => setOpenId(c.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") setOpenId(c.id); }}>
                    <td className="mono muted">#{c.licence_no}</td>
                    <td><b>{c.organisation ?? c.business_name}</b><div className="small muted">{c.owner_email}{c.joined ? " · works inside this business" : ""}</div></td>
                    <td>{PKG_LABEL[c.package]}</td>
                    <td className="mono">{c.organisation ? `${c.shops} / ${c.shops_allowed}` : `– / ${c.shops_allowed}`}</td>
                    <td className="mono nowrap">{c.ends_at ? <>{dateOnly(c.ends_at)}{d !== null && <div className={`small ${d < 0 ? "danger-text" : d <= 14 ? "warn-text" : "muted"}`}>{d < 0 ? `${-d} days ago` : `${d} days`}</div>}</> : "Never"}</td>
                    <td><span className={`badge ${STATE[c.state].cls}`}>{STATE[c.state].label}</span></td>
                    <td className="small muted nowrap">{c.last_sale_at ? fmtTime(c.last_sale_at, true) : "–"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {granting && <GrantDialog onClose={() => setGranting(false)} onDone={(msg, id) => { setGranting(false); setToast(msg); void load(); if (id) setOpenId(id); }} />}
      {openId && <ClientDialog id={openId} onClose={() => setOpenId(null)} onChanged={(msg) => { setToast(msg); void load(); }} />}
    </>
  );
}

export function Tile({ label, value, sub, tone, mono, onClick }: { label: string; value: ReactNode; sub: string; tone?: "warn" | "danger"; mono?: boolean; onClick?: () => void }) {
  const body = <><div className="small muted">{label}</div><div className={`figure ${tone ?? ""} ${mono ? "money" : ""}`}>{value}</div><div className="small muted">{sub}</div></>;
  return onClick ? <button className="card tile" onClick={onClick}>{body}</button> : <div className="card tile">{body}</div>;
}

function PaymentFields({ v, set }: { v: Pay; set: (p: Pay) => void }) {
  return (
    <div className="form-row">
      <div className="field"><label htmlFor="amt">Amount paid (R)</label><input id="amt" className="input mono" inputMode="decimal" placeholder="Optional" value={v.amount} onChange={(e) => set({ ...v, amount: e.target.value })} /></div>
      <div className="field"><label htmlFor="inv">Your invoice no.</label><input id="inv" className="input mono" placeholder="Optional" maxLength={60} value={v.invoice} onChange={(e) => set({ ...v, invoice: e.target.value })} /></div>
      <div className="field"><label htmlFor="pref">Payment reference</label><input id="pref" className="input mono" placeholder="Optional" maxLength={60} value={v.payment} onChange={(e) => set({ ...v, payment: e.target.value })} /></div>
    </div>
  );
}
interface Pay { amount: string; invoice: string; payment: string }
const emptyPay: Pay = { amount: "", invoice: "", payment: "" };
function payJson(p: Pay) {
  const cents = p.amount.trim() ? toCents(p.amount) : null;
  if (cents !== null && (!Number.isFinite(cents) || cents < 0)) throw new Error("Check the amount");
  return { amount_cents: cents, invoice_ref: p.invoice.trim() || null, payment_ref: p.payment.trim() || null };
}

function PackagePicker({ value, onChange, exclude }: { value: Pkg; onChange: (p: Pkg) => void; exclude?: Pkg }) {
  return (
    <div className="segmented" role="radiogroup" aria-label="Package">
      {(["trial", "monthly", "yearly", "lifetime"] as Pkg[]).filter((p) => p !== exclude).map((p) => (
        <button key={p} type="button" role="radio" aria-checked={value === p} onClick={() => onChange(p)}>{p === "trial" ? "Trial" : PKG_LABEL[p]}</button>
      ))}
    </div>
  );
}

function GrantDialog({ onClose, onDone }: { onClose: () => void; onDone: (msg: string, id?: string) => void }) {
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [pkg, setPkg] = useState<Pkg>("monthly");
  const [shops, setShops] = useState("1");
  const [start, setStart] = useState(() => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" }));
  const [pay, setPay] = useState<Pay>(emptyPay);
  const [note, setNote] = useState("");
  const [invite, setInvite] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const { data, error: err } = await supabase.rpc("console_grant", { p: {
        email, business_name: name, package: pkg, shops_allowed: Number(shops), starts_at: `${start}T00:00:00+02:00`, note, ...payJson(pay),
      } });
      if (err) throw err;
      const lic = data as { id: string; licence_no: number };
      let msg = `Licence #${lic.licence_no} granted to ${name}.`;
      if (invite) {
        try { await sendInvite(lic.id); msg += ` Invite email sent to ${email.trim().toLowerCase()}.`; }
        catch (ie) { msg += ` The invite email didn't send (${friendlyError(ie)}): use "Send invite" on the client.`; }
      }
      onDone(msg, lic.id);
    } catch (err) { setError(friendlyError(err)); setBusy(false); }
  }

  return (
    <div className="modal" role="dialog" aria-modal aria-label="Grant licence">
      <form className="modal-card console-card" onSubmit={submit}>
        <div><div className="eyebrow">New client</div><h2 style={{ marginTop: 6 }}>Grant a licence</h2>
          <p className="small muted" style={{ marginTop: 4 }}>The owner gets an email, chooses a password and sets up their business. Only this email can use this licence.</p></div>
        <div className="form-row">
          <div className="field"><label htmlFor="gname">Business name</label><input id="gname" className="input" value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={120} autoFocus /></div>
          <div className="field"><label htmlFor="gemail">Owner's email</label><input id="gemail" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></div>
        </div>
        <div className="field"><label>Package</label><PackagePicker value={pkg} onChange={setPkg} /></div>
        <div className="form-row">
          <div className="field"><label htmlFor="gshops">Shops allowed</label><input id="gshops" className="input mono" inputMode="numeric" value={shops} onChange={(e) => setShops(e.target.value.replace(/\D/g, ""))} required /></div>
          <div className="field"><label htmlFor="gstart">Starts</label><input id="gstart" className="input mono" type="date" value={start} onChange={(e) => setStart(e.target.value)} required /></div>
        </div>
        <PaymentFields v={pay} set={setPay} />
        <div className="field"><label htmlFor="gnote">Note (only you see it)</label><input id="gnote" className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></div>
        <label className="check"><input type="checkbox" checked={invite} onChange={(e) => setInvite(e.target.checked)} /> Send the invite email now</label>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !Number(shops)}>{busy ? "Granting…" : "Grant licence"}</button>
        </div>
      </form>
    </div>
  );
}

type Act = "extend" | "change_package" | "change_shops" | "suspend" | "restore" | "change_email" | "payment" | "note";
const ACT_TITLE: Record<Act, string> = {
  extend: "Extend licence", change_package: "Change package", change_shops: "Change number of shops", suspend: "Suspend business",
  restore: "Restore business", change_email: "Change owner email", payment: "Record a payment", note: "Add a note",
};

function ClientDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (msg: string) => void }) {
  const [c, setC] = useState<ClientDetail | null>(null);
  const [error, setError] = useState("");
  const [act, setAct] = useState<Act | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc("console_client", { p_id: id });
    if (err) return setError(friendlyError(err));
    setC(data as ClientDetail);
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  async function invite() {
    if (!c) return;
    setBusy(true); setError("");
    try { await sendInvite(c.id); onChanged(`Invite email sent to ${c.owner_email}.`); await load(); }
    catch (e) { setError(friendlyError(e)); }
    setBusy(false);
  }

  if (!c) return <div className="modal" role="dialog" aria-modal><div className="modal-card">{error ? <div className="error">{error}</div> : "Loading…"}<button className="btn" onClick={onClose}>Close</button></div></div>;
  const d = daysLeft(c.ends_at);
  const setUp = !!c.organisation_id;
  const staffTotal = Object.values(c.staff).reduce((a, n) => a + Number(n), 0);

  return (
    <div className="modal" role="dialog" aria-modal aria-label={`Licence ${c.licence_no}`}>
      <div className="modal-card console-card wide">
        <div className="row-between" style={{ alignItems: "flex-start" }}>
          <div>
            <div className="eyebrow">Licence #{c.licence_no}</div>
            <h2 style={{ marginTop: 6 }}>{c.organisation ?? c.business_name}</h2>
            <div className="small muted">{c.owner_email}</div>
          </div>
          <div className="row"><span className={`badge ${STATE[c.state].cls}`}>{STATE[c.state].label}</span><button className="btn ghost small" onClick={onClose}>Close</button></div>
        </div>
        {c.state === "suspended" && <div className="error small">Suspended{c.suspended_reason ? `: ${c.suspended_reason}` : ". No reason was recorded."}</div>}
        {c.joined && <div className="notice small">Works inside <b>{c.organisation}</b> as an owner{c.last_active_at ? <>, last active {fmtTime(c.last_active_at, true)}</> : ""}. No separate business is needed.</div>}

        <div className="console-facts">
          <div><small>Package</small><b>{PKG_LABEL[c.package]}</b></div>
          <div><small>Ends</small><b className="mono">{c.ends_at ? dateOnly(c.ends_at) : "Never"}</b>{d !== null && <span className={`small ${d < 0 ? "danger-text" : d <= 14 ? "warn-text" : "muted"}`}>{d < 0 ? `${-d} days overdue` : `${d} days left`}</span>}</div>
          <div><small>Shops</small><b className="mono">{setUp ? `${c.shops.filter((s) => !s.archived).length} of ${c.shops_allowed}` : `${c.shops_allowed} allowed`}</b></div>
          <div><small>Staff</small><b className="mono">{setUp ? staffTotal : "–"}</b>{setUp && <span className="small muted">{Object.entries(c.staff).map(([r, n]) => `${n} ${r}${Number(n) === 1 ? "" : "s"}`).join(" · ")}</span>}</div>
          <div><small>Last sale</small><b className="mono">{c.last_sale_at ? fmtTime(c.last_sale_at, true) : "–"}</b></div>
          <div><small>Since</small><b className="mono">{dateOnly(c.starts_at)}</b></div>
        </div>

        {setUp ? (
          <div className="small muted">
            Shops: {c.shops.map((s) => `${s.name} (${s.code})${s.archived ? " · archived" : ""}`).join(", ") || "none"}
            {c.owners.length > 0 && <> · Owner{c.owners.length > 1 ? "s" : ""}: {c.owners.map((o) => [o.name, o.phone].filter(Boolean).join(" ")).join(", ")}</>}
          </div>
        ) : <div className="notice small">Not set up yet. The owner signs in from the invite email and creates the business.</div>}

        <div className="console-actions">
          {c.package !== "lifetime" && <button className="btn primary" onClick={() => setAct("extend")}>Extend</button>}
          <button className="btn" onClick={() => setAct("change_package")}>{c.package === "lifetime" ? "Change package" : "Change package / lifetime"}</button>
          <button className="btn" onClick={() => setAct("change_shops")}>Shops allowed</button>
          <button className="btn" onClick={() => setAct("payment")}>Record payment</button>
          <button className="btn" onClick={() => setAct("note")}>Add note</button>
          {!setUp && <button className="btn" onClick={() => setAct("change_email")}>Change email</button>}
          {!setUp && c.state !== "suspended" && <button className="btn" disabled={busy} onClick={() => void invite()}>{busy ? "Sending…" : "Send invite"}</button>}
          {c.state === "suspended"
            ? <button className="btn green" onClick={() => setAct("restore")}>Restore</button>
            : <button className="btn danger" onClick={() => setAct("suspend")}>Suspend</button>}
        </div>
        {error && <div className="error" role="alert">{error}</div>}

        <div>
          <h3 style={{ marginBottom: 10 }}>History</h3>
          <ol className="console-history">
            {c.events.map((e) => (
              <li key={e.id}>
                <span className="when mono small muted">{fmtTime(e.at, true, "Africa/Johannesburg")}</span>
                <span><b>{ACTION_LABEL[e.action] ?? e.action}</b>{e.detail ? ` · ${e.detail}` : ""}{e.action === "grant" && e.package ? ` · ${PKG_LABEL[e.package]}` : ""}
                  {e.ends_at && ["grant", "extend", "change_package"].includes(e.action) ? ` · until ${dateOnly(e.ends_at)}` : ""}
                  {e.amount_cents !== null && <> · <span className="mono">{money(e.amount_cents)}</span></>}
                  {(e.invoice_ref || e.payment_ref) && <span className="small muted"> · {[e.invoice_ref && `Inv ${e.invoice_ref}`, e.payment_ref && `Ref ${e.payment_ref}`].filter(Boolean).join(" · ")}</span>}
                  {e.note && <div className="small muted">{e.note}</div>}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
      {act && <ActionDialog c={c} act={act} onClose={() => setAct(null)} onDone={(msg) => { setAct(null); onChanged(msg); void load(); }} />}
    </div>
  );
}

function ActionDialog({ c, act, onClose, onDone }: { c: ClientDetail; act: Act; onClose: () => void; onDone: (msg: string) => void }) {
  const [periods, setPeriods] = useState("1");
  const [pkg, setPkg] = useState<Pkg>(c.package === "lifetime" ? "yearly" : "lifetime");
  const [shops, setShops] = useState(String(c.shops_allowed));
  const [reason, setReason] = useState("");
  const [email, setEmail] = useState(c.owner_email);
  const [pay, setPay] = useState<Pay>(emptyPay);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const withPay = act === "extend" || act === "change_package" || act === "change_shops" || act === "payment";

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const p: Record<string, unknown> = { note: note.trim() || null, ...(withPay ? payJson(pay) : {}) };
      if (act === "extend") p.periods = Number(periods);
      if (act === "change_package") p.package = pkg;
      if (act === "change_shops") p.shops_allowed = Number(shops);
      if (act === "suspend") p.reason = reason;
      if (act === "change_email") p.email = email;
      if (act === "payment" && p.amount_cents === null) throw new Error("Enter the amount");
      const { data, error: err } = await supabase.rpc("console_action", { p_id: c.id, p_action: act, p });
      if (err) throw err;
      const l = data as { ends_at: string | null };
      const name = c.organisation ?? c.business_name;
      onDone({
        extend: `${name} extended until ${dateOnly(l.ends_at)}.`, change_package: `${name} is now ${PKG_LABEL[pkg]}.`, change_shops: `${name} may now have ${shops} shop${shops === "1" ? "" : "s"}.`,
        suspend: `${name} is suspended (view and export only).`, restore: `${name} is back to normal.`, change_email: `Owner email changed to ${email.trim().toLowerCase()}. Send the invite again.`,
        payment: `Payment recorded for ${name}.`, note: "Note added.",
      }[act]);
    } catch (err) { setError(friendlyError(err)); setBusy(false); }
  }

  return (
    <div className="modal" role="dialog" aria-modal aria-label={ACT_TITLE[act]}>
      <form className="modal-card" onSubmit={submit}>
        <div><div className="eyebrow">{c.organisation ?? c.business_name}</div><h2 style={{ marginTop: 6 }}>{ACT_TITLE[act]}</h2></div>
        {act === "extend" && (
          <>
            <div className="field"><label htmlFor="per">How many {c.package === "yearly" ? "years" : c.package === "trial" ? "trial periods (14 days)" : "months"}</label>
              <input id="per" className="input mono" inputMode="numeric" value={periods} onChange={(e) => setPeriods(e.target.value.replace(/\D/g, ""))} autoFocus /></div>
            <p className="small muted">Adds to the current end date ({c.ends_at ? dateOnly(c.ends_at) : "today"}), or to today if it has already passed.</p>
          </>
        )}
        {act === "change_package" && (
          <>
            <PackagePicker value={pkg} onChange={setPkg} exclude={c.package} />
            <p className="small muted">{pkg === "lifetime" ? "Lifetime never ends." : c.package === "lifetime" ? `Starts a ${PKG_LABEL[pkg].toLowerCase()} period from today.` : "The new period is added to the current end date."}</p>
          </>
        )}
        {act === "change_shops" && <div className="field"><label htmlFor="shp">Shops allowed</label><input id="shp" className="input mono" inputMode="numeric" value={shops} onChange={(e) => setShops(e.target.value.replace(/\D/g, ""))} autoFocus /></div>}
        {act === "suspend" && (
          <>
            <div className="notice small">Their tills stop selling and nobody can change anything. Owners and managers can still sign in to view and export. Nothing is deleted. You can restore any time.</div>
            <div className="field"><label htmlFor="rsn">Reason (the owner sees this)</label><input id="rsn" className="input" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} autoFocus placeholder="e.g. Invoice INV-104 unpaid" /></div>
          </>
        )}
        {act === "restore" && <p className="muted">Tills and changes work again straight away.</p>}
        {act === "change_email" && <div className="field"><label htmlFor="cem">New owner email</label><input id="cem" className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus /></div>}
        {withPay && <PaymentFields v={pay} set={setPay} />}
        <div className="field"><label htmlFor="anote">Note (only you see it)</label><input id="anote" className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} required={act === "note"} /></div>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button className={`btn ${act === "suspend" ? "danger" : act === "restore" ? "green" : "primary"}`} disabled={busy}>{busy ? "Saving…" : ACT_TITLE[act]}</button>
        </div>
      </form>
    </div>
  );
}

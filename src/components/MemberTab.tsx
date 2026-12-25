import { rpcOnce } from "../lib/once";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { supabase, friendlyError } from "../lib/supabase";
import { getTill } from "../lib/device";
import { money, toCents } from "../lib/products";
import { newRef } from "../lib/checkout";
import Icon from "./Icon";
import { printDoc } from "../lib/print";
import { openDrawer, useHardware } from "../lib/hardware";

// Member tabs: on-account sales minus refunds and payments. Shown on the member profile and at the till.
export interface TabLine { at: string; kind: "sale" | "refund" | "payment"; ref: string | null; amount_cents: number; method: string; shop_name: string; staff_name: string | null; running: number }
export interface TabAccount { member_id: string; member_no: string; name: string; balance_cents: number; charged_cents: number; paid_cents: number; oldest_unpaid: string | null; lines: TabLine[] }

export const TAB_EVENT = "cannapos-tab";
const KIND: Record<TabLine["kind"], string> = { sale: "On tab", refund: "Refund to tab", payment: "Payment" };
const day = (s: string) => new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });

export function useTab(memberId: string | null) {
  const [tab, setTab] = useState<TabAccount | null>(null);
  const load = useCallback(async () => {
    if (!memberId) { setTab(null); return; }
    const { data } = await supabase.rpc("member_account", { p_member_id: memberId });
    setTab((data as TabAccount | null) ?? null);
  }, [memberId]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(TAB_EVENT, on);
    return () => window.removeEventListener(TAB_EVENT, on);
  }, [load]);
  return { tab: tab && tab.member_id === memberId ? tab : null, reload: load };
}

export function PayTab({ tab, onClose, onDone }: { tab: TabAccount; onClose: () => void; onDone: (balance: number) => void }) {
  const till = getTill();
  const hw = useHardware();
  const [amount, setAmount] = useState((tab.balance_cents / 100).toFixed(2));
  const [method, setMethod] = useState<"cash" | "card">("cash");
  const [note, setNote] = useState("");
  const [form] = useState(newRef);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || !till) return;
    setBusy(true); setError("");
    const { data, error: err } = await rpcOnce(form, "pay_account", { p_till_id: till.tillId, p_member_id: tab.member_id, p_method: method, p_amount_cents: toCents(amount), p_note: note });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    window.dispatchEvent(new Event(TAB_EVENT));
    if (method === "cash" && hw.drawer.onTab) void openDrawer(hw).catch(() => undefined);
    onDone(Number((data as { balance_cents: number }).balance_cents));
  }
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Pay tab">
      <form className="modal-card form" onSubmit={(e) => void submit(e)}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">Pay tab · {tab.member_no}</div><h3 style={{ marginTop: 6 }}>{tab.name} owes {money(tab.balance_cents)}</h3></div>
          <button type="button" className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        {!till ? <div className="error">Tab payments are taken on a registered till, so the money shows in that till's cash-up.</div> : (
          <>
            <div className="segmented" role="radiogroup" aria-label="Paid by">
              {(["cash", "card"] as const).map((m) => <button type="button" key={m} role="radio" aria-checked={method === m} onClick={() => setMethod(m)}>{m === "cash" ? "Cash" : `Card (${hw.card.label || "Yoco"})`}</button>)}
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="ta">Amount paid (R)</label><input id="ta" className="input mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} autoFocus required /></div>
              <div className="field"><label htmlFor="tn">Note (optional)</label><input id="tn" className="input" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} /></div>
            </div>
            {method === "card" && <p className="small muted" style={{ margin: 0 }}>Take the card payment on the card machine first, then confirm here.</p>}
            {error && <div className="error" role="alert">{error}</div>}
            <div className="row"><button className="btn primary" disabled={busy}>{busy ? "Saving…" : `Take ${money(Number.isFinite(toCents(amount)) ? toCents(amount) : 0)}`}</button></div>
          </>
        )}
      </form>
    </div>
  );
}

// Full tab panel for the member profile: balance, pay, statement (printable).
export function MemberTabCard({ memberId }: { memberId: string }) {
  const { tab, reload } = useTab(memberId);
  const [paying, setPaying] = useState(false);
  const [toast, setToast] = useState("");
  if (!tab || (tab.lines.length === 0)) return null;
  return (
    <div className="card tab-card">
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <div>
          <h3>Tab</h3>
          <div className={`tab-bal ${tab.balance_cents > 0 ? "owes" : ""}`}>{money(tab.balance_cents)}<small>{tab.balance_cents > 0 ? `owed${tab.oldest_unpaid ? ` since ${day(tab.oldest_unpaid)}` : ""}` : "settled"}</small></div>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <button className="btn small" onClick={printDoc}><Icon name="invoice" size={16} /> Print statement</button>
          {tab.balance_cents > 0 && <button className="btn small primary" onClick={() => setPaying(true)}><Icon name="cash" size={16} /> Take payment</button>}
        </div>
      </div>
      <div className="tab-lines">
        {tab.lines.slice(0, 12).map((l, i) => (
          <div key={i} className="tab-line">
            <span>{day(l.at)}</span>
            <span><b>{KIND[l.kind]}</b>{l.ref ? ` · ${l.ref}` : l.kind === "payment" ? ` · ${l.method}` : ""}<small>{l.shop_name}{l.staff_name ? ` · ${l.staff_name}` : ""}</small></span>
            <span className={l.amount_cents > 0 ? "up" : "dn"}>{l.amount_cents > 0 ? "+" : "−"}{money(Math.abs(l.amount_cents))}</span>
            <span className="muted">{money(l.running)}</span>
          </div>
        ))}
      </div>
      <TabStatement tab={tab} />
      {paying && <PayTab tab={tab} onClose={() => setPaying(false)} onDone={(b) => { setPaying(false); setToast(b > 0 ? `Payment saved. ${money(b)} still owed.` : "Tab settled 🎉"); setTimeout(() => setToast(""), 3500); void reload(); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

// Printed statement (A4). Hidden on screen.
function TabStatement({ tab }: { tab: TabAccount }) {
  return (
    <div id="print-po" aria-hidden>
      <div className="pp-head">
        <img src="/brand/kingfisher-logo-on-light.webp" alt="KingFisher CannaPOS" />
        <div className="pp-title"><small>TAB STATEMENT</small><b>{tab.member_no}</b><span>{day(new Date().toISOString())}</span></div>
      </div>
      <div className="pp-parties">
        <div><small>MEMBER</small><b>{tab.name}</b><span>{tab.member_no}</span></div>
        <div><small>ON TAB</small><b>{money(tab.charged_cents)}</b><span>Paid and refunded {money(tab.paid_cents)}</span></div>
        <div><small>BALANCE</small><b>{money(tab.balance_cents)}</b></div>
      </div>
      <table>
        <thead><tr><th>Date</th><th>What</th><th>Shop</th><th className="r">Amount</th><th className="r">Balance</th></tr></thead>
        <tbody>
          {[...tab.lines].reverse().map((l, i) => (
            <tr key={i}><td>{day(l.at)}</td><td>{KIND[l.kind]}{l.ref ? ` ${l.ref}` : ""}</td><td>{l.shop_name}</td><td className="r">{l.amount_cents > 0 ? "" : "−"}{money(Math.abs(l.amount_cents))}</td><td className="r">{money(l.running)}</td></tr>
          ))}
        </tbody>
        <tfoot><tr><td colSpan={4} className="r">Balance owed</td><td className="r">{money(tab.balance_cents)}</td></tr></tfoot>
      </table>
      <div className="pp-foot">Made with CannaPOS · KingFisher Retail Solutions</div>
    </div>
  );
}

// ───────── Member account (credit limit) ─────────
// Owners and managers open an account for an approved member, set the limit (up to R5 000), suspend and reactivate it.
interface AccountState { exists: boolean; active: boolean; status?: "active" | "suspended"; reason?: string | null; limit_cents?: number; balance_cents?: number; available_cents?: number }
export function MemberAccountCard({ memberId, canManage }: { memberId: string; canManage: boolean }) {
  const [a, setA] = useState<AccountState | null>(null);
  const [limit, setLimit] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    const { data } = await supabase.rpc("member_account_state", { p_member_id: memberId });
    const st = (data ?? null) as AccountState | null;
    setA(st);
    if (st?.limit_cents) setLimit(String(st.limit_cents / 100));
  }, [memberId]);
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => PromiseLike<{ error: { message: string } | null }>) {
    setBusy(true); setError("");
    const { error: err } = await fn();
    setBusy(false);
    if (err) return setError(friendlyError(err));
    window.dispatchEvent(new Event(TAB_EVENT));
    await load();
  }
  const cents = () => Math.round(Number(limit.replace(",", ".")) * 100);
  const validLimit = Number.isFinite(cents()) && cents() >= 100 && cents() <= 500000;
  if (!a || (!a.exists && !canManage)) return null;

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
        <h3>Member account</h3>
        {a.exists && <span className={`badge ${a.active ? "ok" : "danger"}`}>{a.active ? "Active" : "Suspended"}</span>}
      </div>
      {!a.exists ? (
        <>
          <p className="muted small">No account yet. An account lets this member buy on credit up to a limit and settle at month end. If a month-end payment is missed, the account is suspended.</p>
          <div className="row" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
            <div className="field"><label htmlFor="al">Credit limit (R, up to 5 000)</label><input id="al" className="input mono" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} placeholder="1000" /></div>
            <button className="btn primary" disabled={busy || !validLimit} onClick={() => void run(() => supabase.rpc("open_member_account", { p_member_id: memberId, p_limit_cents: cents() }))}>Open account</button>
          </div>
        </>
      ) : (
        <>
          <dl className="facts">
            <dt>Limit</dt><dd className="mono">{money(Number(a.limit_cents))}</dd>
            <dt>Owes now</dt><dd className="mono">{money(Number(a.balance_cents))}</dd>
            <dt>Can still spend</dt><dd className="mono">{money(Number(a.available_cents))}</dd>
            {!a.active && a.reason && <><dt>Suspended because</dt><dd>{a.reason}</dd></>}
          </dl>
          {canManage && (
            <div className="row" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
              <div className="field"><label htmlFor="al2">New limit (R, up to 5 000)</label><input id="al2" className="input mono" inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></div>
              <button className="btn" disabled={busy || !validLimit} onClick={() => void run(() => supabase.rpc("update_member_account", { p_member_id: memberId, p_limit_cents: cents(), p_status: a.status ?? "active", p_reason: a.reason ?? null }))}>Save limit</button>
              {a.active
                ? <button className="btn danger" disabled={busy || !validLimit} onClick={() => { const r = prompt("Reason for suspending this account?"); if (r) void run(() => supabase.rpc("update_member_account", { p_member_id: memberId, p_limit_cents: cents(), p_status: "suspended", p_reason: r })); }}>Suspend</button>
                : <button className="btn primary" disabled={busy || !validLimit} onClick={() => void run(() => supabase.rpc("update_member_account", { p_member_id: memberId, p_limit_cents: cents(), p_status: "active", p_reason: null }))}>Reactivate</button>}
            </div>
          )}
        </>
      )}
      {error && <div className="error" role="alert">{error}</div>}
    </div>
  );
}

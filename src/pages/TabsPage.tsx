import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { formatPhone } from "../lib/members";
import { money } from "../lib/products";
import Icon from "../components/Icon";

// Every member who owes money on their tab, biggest first.
interface Tab { member_id: string; member_no: string; name: string; phone: string | null; balance_cents: number; last_charge_at: string | null; last_payment_at: string | null }
interface Acct { member_id: string; limit_cents: number; status: "active" | "suspended"; status_reason: string | null; members: { first_name: string; last_name: string; member_no: string } | null }
const day = (s: string | null) => (s ? new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short" }) : "–");
const age = (s: string | null) => (s ? Math.floor((Date.now() - new Date(s).getTime()) / 864e5) : 0);

export default function TabsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const nav = useNavigate();
  const [list, setList] = useState<Tab[] | null>(null);
  const [error, setError] = useState("");
  const [accts, setAccts] = useState<Acct[]>([]);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ id: string; first_name: string; last_name: string; member_no: string }[]>([]);
  useEffect(() => {
    if (!token) return;
    void supabase.from("member_accounts").select("member_id,limit_cents,status,status_reason,members(first_name,last_name,member_no)").order("status").then(({ data }) => setAccts((data ?? []) as unknown as Acct[]));
    void supabase.rpc("member_tabs").then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setList((data ?? []) as Tab[]); });
  }, [token]);
  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) { setFound([]); return; }
    const h = setTimeout(() => {
      void supabase.from("members").select("id,first_name,last_name,member_no").eq("status", "active").or(`first_name.ilike.%${t.replace(/[%,()]/g, "")}%,last_name.ilike.%${t.replace(/[%,()]/g, "")}%,member_no.ilike.%${t.replace(/[%,()]/g, "")}%`).limit(8)
        .then(({ data }) => setFound((data ?? []) as typeof found));
    }, 250);
    return () => clearTimeout(h);
  }, [q]);
  const [only, setOnly] = useState<"all" | "old">("all");
  const owed = (list ?? []).filter((t) => t.balance_cents > 0);
  const total = owed.reduce((s, t) => s + Number(t.balance_cents), 0);
  const old = owed.filter((t) => age(t.last_payment_at ?? t.last_charge_at) > 30);
  return (
    <>
      <div className="ph"><div><h1>Member tabs</h1><p>Members who bought on account and still owe. Payments are taken on a till.</p></div></div>
      <div className="mstats">
        <button className="mstat" onClick={() => setOnly("all")}><span className="ic"><Icon name="invoice" size={24} /></span><div><b>{money(total)}</b><small>Owed on tabs</small></div></button>
        <button className="mstat" onClick={() => setOnly("all")}><span className="ic"><Icon name="members" size={24} /></span><div><b>{owed.length}</b><small>Open tabs</small></div></button>
        <button className="mstat warn" onClick={() => setOnly("old")}><span className="ic"><Icon name="clock" size={24} /></span><div><b>{old.length}</b><small>Nothing paid in 30+ days</small></div></button>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="card">
        <h3>Open an account</h3>
        <p className="muted small">Find an approved member, then open their account on their profile and set a limit (up to R5 000). Paid at month end; one missed payment suspends the account.</p>
        <input className="input" type="search" placeholder="Member name or number" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a member" style={{ maxWidth: 360 }} />
        {found.length > 0 && <ul className="feed">{found.map((m) => <li key={m.id} style={{ gridTemplateColumns: "1fr auto", cursor: "pointer" }} onClick={() => nav(`/members/${m.id}`)}><div><b>{m.first_name} {m.last_name}</b><small>{m.member_no}</small></div><span className="btn small">Open profile</span></li>)}</ul>}
      </div>
      {accts.length > 0 && (
        <div className="card table-wrap">
          <div className="card-head" style={{ marginBottom: 4 }}><div><h3>Accounts</h3><p>{accts.filter((a) => a.status === "active").length} active · {accts.filter((a) => a.status === "suspended").length} suspended</p></div></div>
          <table>
            <thead><tr><th>Member</th><th>Status</th><th className="num">Limit</th></tr></thead>
            <tbody>{accts.map((a) => (
              <tr key={a.member_id} className="clickable" style={{ cursor: "pointer" }} onClick={() => nav(`/members/${a.member_id}`)}>
                <td><b>{a.members ? `${a.members.first_name} ${a.members.last_name}` : "Member"}</b><div className="small muted mono">{a.members?.member_no}</div></td>
                <td>{a.status === "active" ? <span className="badge ok">Active</span> : <span className="badge danger" title={a.status_reason ?? ""}>Suspended{a.status_reason ? ` · ${a.status_reason}` : ""}</span>}</td>
                <td className="mono">{money(Number(a.limit_cents))}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <div className="inv-card">
        <div className="inv-head tb-grid" aria-hidden><span>Member</span><span>Cell</span><span>Last on tab</span><span>Last paid</span><span className="r">Owes</span></div>
        {list && owed.length === 0 && <div className="inv-foot">No open tabs. Everyone is paid up. 🎉</div>}
        {only === "old" && <div className="inv-foot">Showing tabs with nothing paid in 30+ days. <button className="linkbtn" onClick={() => setOnly("all")}>Show all</button></div>}
        {(only === "old" ? old : owed).map((t) => (
          <button key={t.member_id} className="inv-row tb-grid" onClick={() => nav(`/members/${t.member_id}`)}>
            <span className="nm"><b>{t.name}</b><small>{t.member_no}</small></span>
            <span className="dt">{formatPhone(t.phone)}</span>
            <span className="dt">{day(t.last_charge_at)}</span>
            <span className="dt">{t.last_payment_at ? day(t.last_payment_at) : "Never"}{age(t.last_payment_at ?? t.last_charge_at) > 30 && <span className="pill warn" style={{ marginLeft: 8 }}>30+ days</span>}</span>
            <span className="r oh">{money(t.balance_cents)}</span>
          </button>
        ))}
      </div>
    </>
  );
}

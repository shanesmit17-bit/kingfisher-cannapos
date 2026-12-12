import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { formatPhone } from "../lib/members";
import { money } from "../lib/products";
import Icon from "../components/Icon";

// Every member who owes money on their tab, biggest first.
interface Tab { member_id: string; member_no: string; name: string; phone: string | null; balance_cents: number; last_charge_at: string | null; last_payment_at: string | null }
const day = (s: string | null) => (s ? new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short" }) : "–");
const age = (s: string | null) => (s ? Math.floor((Date.now() - new Date(s).getTime()) / 864e5) : 0);

export default function TabsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const nav = useNavigate();
  const [list, setList] = useState<Tab[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!token) return;
    void supabase.rpc("member_tabs").then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setList((data ?? []) as Tab[]); });
  }, [token]);
  const owed = (list ?? []).filter((t) => t.balance_cents > 0);
  const total = owed.reduce((s, t) => s + Number(t.balance_cents), 0);
  const old = owed.filter((t) => age(t.last_payment_at ?? t.last_charge_at) > 30);
  return (
    <>
      <div className="ph"><div><h1>Member tabs</h1><p>Members who bought on account and still owe. Payments are taken on a till.</p></div></div>
      <div className="mstats">
        <div className="mstat"><span className="ic"><Icon name="invoice" size={24} /></span><div><b>{money(total)}</b><small>Owed on tabs</small></div></div>
        <div className="mstat"><span className="ic"><Icon name="members" size={24} /></span><div><b>{owed.length}</b><small>Open tabs</small></div></div>
        <div className="mstat warn"><span className="ic"><Icon name="clock" size={24} /></span><div><b>{old.length}</b><small>Nothing paid in 30+ days</small></div></div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="inv-card">
        <div className="inv-head tb-grid" aria-hidden><span>Member</span><span>Cell</span><span>Last on tab</span><span>Last paid</span><span className="r">Owes</span></div>
        {list && owed.length === 0 && <div className="inv-foot">No open tabs. Everyone is paid up. 🎉</div>}
        {owed.map((t) => (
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

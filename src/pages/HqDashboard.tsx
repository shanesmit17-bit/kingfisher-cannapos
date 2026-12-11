import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import Icon from "../components/Icon";
import Stat from "../components/Stat";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { chooseShop, money } from "../lib/products";
import { setWorkspace } from "../lib/workspace";

// Owner HQ dashboard (restructure Phase C): all branches side by side. Figures come from hq_dashboard().
type Period = "today" | "week" | "month" | "year";
interface Branch { id: string; name: string; code: string; sales_cents: number; net_cents: number; sales_count: number; members_served: number; prev_cents: number; prev_net_cents: number; trend: number[] }
interface Hq {
  totals: { net_cents: number; prev_net_cents: number; sales_count: number; prev_sales_count: number; members_served: number; new_members: number; trend: number[] };
  shops: Branch[];
  attention: { low_stock: number; pending_members: number; cash_short: { shop_name: string; variance_cents: number; period_end: string }[]; offline_flagged: number };
}

const LABEL: Record<Period, string> = { today: "Today", week: "Week", month: "Month", year: "Year" };
const TITLE: Record<Period, string> = { today: "today", week: "last 7 days", month: "last 30 days", year: "last 12 months" };
const VS: Record<Period, string> = { today: "vs same time last week", week: "vs the 7 days before", month: "vs the 30 days before", year: "vs the year before" };
const pct = (now: number, before: number) => (before > 0 ? ((now - before) / before) * 100 : null);
const initials = (n: string) => n.split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();

export default function HqDashboard() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const nav = useNavigate();
  const [period, setPeriod] = useState<Period>("today");
  const [d, setD] = useState<Hq | null>(null);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState<Date | null>(null);

  useEffect(() => {
    if (!token) return;
    let live = true;
    const pull = () => void supabase.rpc("hq_dashboard", { p_period: period }).then(({ data, error: err }) => {
      if (!live) return;
      if (err) return setError(friendlyError(err));
      setError(""); setD(data as Hq); setUpdated(new Date());
    });
    pull();
    const timer = window.setInterval(pull, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [token, period]);

  const t = d?.totals;
  const chg = t ? pct(t.net_cents, t.prev_net_cents) : null;
  const avg = t && t.sales_count ? Math.round(t.net_cents / t.sales_count) : 0;
  const prevAvg = t && t.prev_sales_count ? Math.round(t.prev_net_cents / t.prev_sales_count) : 0;
  const avgChg = t ? pct(avg, prevAvg) : null;
  const arrow = (v: number | null) => (v === null ? null : <b>{v >= 0 ? "▲" : "▼"} {Math.abs(v).toFixed(1)}%</b>);
  const shops = d?.shops ?? [];
  const a = d?.attention;
  const goShop = (id: string, to = "/today") => { chooseShop(id); setWorkspace("shop"); nav(to); };
  const attention = a ? [
    a.low_stock > 0 && { key: "low", icon: "stock" as const, tone: "warn", text: `${a.low_stock} product${a.low_stock === 1 ? "" : "s"} running low`, cta: "Review", to: "/products" },
    a.pending_members > 0 && { key: "mem", icon: "idcard" as const, tone: "blue", text: `${a.pending_members} member${a.pending_members === 1 ? "" : "s"} to approve`, cta: "Open", to: "/approvals" },
    ...a.cash_short.map((c, i) => ({ key: `cash${i}`, icon: "cash" as const, tone: "bad", text: `${c.shop_name} cash-up short ${money(Math.abs(c.variance_cents))}`, cta: "Check", to: "/cash-up" })),
    a.offline_flagged > 0 && { key: "off", icon: "alert" as const, tone: "bad", text: `${a.offline_flagged} offline sale${a.offline_flagged === 1 ? "" : "s"} to check`, cta: "Check", to: "/sales" },
  ].filter(Boolean) as { key: string; icon: "stock" | "idcard" | "cash" | "alert"; tone: string; text: string; cta: string; to: string }[] : [];
  const date = new Date().toLocaleDateString("en-ZA", { weekday: "long", day: "numeric", month: "long" });

  return (
    <>
      <div className="ph">
        <div>
          <h1>All branches, {TITLE[period]}</h1>
          <p>{date} · {shops.length} {shops.length === 1 ? "branch" : "branches"}{updated ? ` · live, updated ${updated.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false })}` : ""}</p>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Period">
          {(Object.keys(LABEL) as Period[]).map((k) => <button key={k} role="radio" aria-checked={period === k} onClick={() => setPeriod(k)}>{LABEL[k]}</button>)}
        </div>
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      <div className="stats">
        <Stat tone="" icon="analytics" label="Net sales" value={t ? money(t.net_cents) : "–"} note={chg !== null ? <>{arrow(chg)}{VS[period]}</> : t ? <>after refunds</> : null}
          spark={t && t.trend.length > 1 ? t.trend : undefined} />
        <Stat tone="dark" icon="checkout" label="Sales" value={t ? t.sales_count.toLocaleString("en-ZA") : "–"}
          note={t ? (t.prev_sales_count ? <><b>{t.sales_count - t.prev_sales_count >= 0 ? "▲" : "▼"} {Math.abs(t.sales_count - t.prev_sales_count)}</b>{VS[period]}</> : <>completed sales</>) : null} />
        <Stat tone="ember" icon="receipt" label="Average sale" value={t ? money(avg) : "–"} note={avgChg !== null ? <>{arrow(avgChg)}{avgChg >= 0 ? "bigger baskets" : "smaller baskets"}</> : null} />
        <Stat tone="green" icon="members" label="Members served" value={t ? t.members_served.toLocaleString("en-ZA") : "–"}
          note={t && t.new_members > 0 ? <><b>+{t.new_members}</b>new sign-ups</> : t ? <>no new sign-ups</> : null} />
      </div>

      <div className="split2">
        <div className="inv-card">
          <div className="inv-top"><h3>Branch leaderboard</h3><Link to="/shops" className="btn small">All branches</Link></div>
          <div className="inv-head lb-grid" aria-hidden><span>#</span><span>Branch</span><span className="r">Net sales</span><span className="r ch">Change</span><span className="tr">Trend</span></div>
          {d && shops.length === 0 && <div className="inv-foot">No branches yet.</div>}
          {shops.map((s, i) => {
            const c = pct(s.net_cents, s.prev_net_cents);
            return (
              <button key={s.id} className="inv-row lb-grid" onClick={() => goShop(s.id)} title={`Open ${s.name}`}>
                <span className="rk">{i + 1}</span>
                <span className="br"><span className={`av-br c${i % 4}`}>{(s.code || initials(s.name)).slice(0, 2).toUpperCase()}</span><span className="nm"><b>{s.name}</b><small>{s.sales_count.toLocaleString("en-ZA")} sale{s.sales_count === 1 ? "" : "s"}</small></span></span>
                <span className="oh">{money(s.net_cents)}</span>
                <span className={`ch ${c === null ? "" : c >= 0 ? "up" : "dn"}`}>{c === null ? "—" : `${c >= 0 ? "+" : "−"}${Math.abs(c).toFixed(1)}%`}</span>
                <span className="tr"><Trend values={s.trend} down={c !== null && c < 0} /></span>
              </button>
            );
          })}
          {shops.length > 1 && t && (
            <div className="lb-grid lb-total"><span /><b>All branches</b><b className="r">{money(t.net_cents)}</b><b className="r ch">{chg === null ? "—" : `${chg >= 0 ? "+" : "−"}${Math.abs(chg).toFixed(1)}%`}</b><span className="tr" /></div>
          )}
        </div>

        <aside className="look">
          <div className="row-between"><h3>Needs your attention</h3>{attention.length > 0 && <span className="pill bad">{attention.length}</span>}</div>
          {d && attention.length === 0 && <div className="empty-note">All clear. Nothing needs you right now. ☕</div>}
          <ul>
            {attention.map((x) => (
              <li key={x.key} className={`att ${x.tone}`}>
                <span><Icon name={x.icon} size={16} /></span>
                <div style={{ flex: 1, minWidth: 0 }}><b>{x.text}</b></div>
                <Link to={x.to} className={`pill ${x.tone}`}>{x.cta}</Link>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </>
  );
}

function Trend({ values, down }: { values: number[]; down: boolean }) {
  if (!values || values.length < 2) return null;
  const max = Math.max(...values, 1), min = Math.min(...values) * 0.8;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * 100).toFixed(1)},${(34 - ((v - min) / (max - min || 1)) * 30).toFixed(1)}`).join(" ");
  const col = down ? "#d4482f" : "#0a8fb8";
  return (
    <svg viewBox="0 0 100 36" preserveAspectRatio="none" className="lb-trend" aria-hidden>
      <polygon points={`0,36 ${pts} 100,36`} fill={col} opacity=".14" />
      <polyline points={pts} fill="none" stroke={col} strokeWidth="1.8" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

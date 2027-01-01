import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import Icon from "../components/Icon";
import Stat from "../components/Stat";
import { useAuth } from "../lib/auth";
import { useBusinessSettings } from "../lib/settings";
import { supabase, friendlyError } from "../lib/supabase";
import { chooseShop, money } from "../lib/products";
import { setWorkspace } from "../lib/workspace";

// Owner HQ dashboard (restructure Phase C): all branches side by side. Figures come from hq_dashboard().
type Period = "today" | "week" | "month" | "year";
interface Branch { id: string; name: string; code: string; sales_cents: number; net_cents: number; sales_count: number; members_served: number; prev_cents: number; prev_net_cents: number; trend: number[] }
interface PayLook { on: boolean; shorts: number; leave: number; missing: number; wages_pct: number | null }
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
  const [ins, setIns] = useState<Insights | null>(null);

  const [pl, setPl] = useState<PayLook | null>(null);
  const payrollOn = useBusinessSettings(false).payroll_on;
  useEffect(() => {
    if (!token) return;
    let live = true;
    const pull = () => {
      void supabase.rpc("hq_dashboard", { p_period: period }).then(({ data, error: err }) => {
        if (!live) return;
        if (err) return setError(friendlyError(err));
        setError(""); setD(data as Hq); setUpdated(new Date());
      });
      // Insights are extras: the dashboard still works if they fail.
      void supabase.rpc("hq_insights", { p_period: period }).then(({ data }) => { if (live && data) setIns(data as Insights); });
      if (payrollOn) void supabase.rpc("payroll_attention").then(({ data }) => { if (live && data) setPl(data as PayLook); });
    };
    pull();
    const timer = window.setInterval(pull, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [token, period, payrollOn]);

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
    !!pl?.on && pl.shorts > 0 && { key: "short", icon: "cash" as const, tone: "warn", text: `${pl.shorts} till short${pl.shorts === 1 ? "" : "s"} waiting: deduct or write off`, cta: "Decide", to: "/payroll/deductions" },
    !!pl?.on && pl.leave > 0 && { key: "leave", icon: "staff" as const, tone: "blue", text: `${pl.leave} leave request${pl.leave === 1 ? "" : "s"} to answer`, cta: "Open", to: "/hours?tab=leave" },
    !!pl?.on && pl.missing > 0 && { key: "clock", icon: "clock" as const, tone: "bad", text: `${pl.missing} shift${pl.missing === 1 ? "" : "s"} without a clock-out`, cta: "Fix", to: "/hours" },
  ].filter(Boolean) as { key: string; icon: "stock" | "idcard" | "cash" | "alert" | "staff" | "clock"; tone: string; text: string; cta: string; to: string }[] : [];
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
        <Stat tone="" icon="analytics" label="Net sales" to="/reports" value={t ? money(t.net_cents) : "–"} note={chg !== null ? <>{arrow(chg)}{VS[period]}</> : t ? <>after refunds</> : null}
          spark={t && t.trend.length > 1 ? t.trend : undefined} />
        <Stat tone="dark" icon="checkout" label="Sales" to="/sales" value={t ? t.sales_count.toLocaleString("en-ZA") : "–"}
          note={t ? (t.prev_sales_count ? <><b>{t.sales_count - t.prev_sales_count >= 0 ? "▲" : "▼"} {Math.abs(t.sales_count - t.prev_sales_count)}</b>{VS[period]}</> : <>completed sales</>) : null} />
        <Stat tone="ember" icon="receipt" label="Average sale" to="/reports" value={t ? money(avg) : "–"} note={avgChg !== null ? <>{arrow(avgChg)}{avgChg >= 0 ? "bigger baskets" : "smaller baskets"}</> : null} />
        <Stat tone="green" icon="members" label="Members served" to="/members" value={t ? t.members_served.toLocaleString("en-ZA") : "–"}
          note={t && t.new_members > 0 ? <><b>+{t.new_members}</b>new sign-ups</> : t ? <>no new sign-ups</> : null} />
        {pl?.on && <Stat tone="violet" icon="cash" label="Wages vs sales" to="/payroll" value={pl.wages_pct !== null ? `${pl.wages_pct}%` : "Locked"} note={<>{pl.wages_pct !== null ? "last pay run, sales without VAT" : "open Payroll to see it"}</>} />}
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

      {ins && <HqInsights ins={ins} />}
    </>
  );
}

// ───────── Insights (Phase 2): what sells, who sells, when, how loyal, what is owed ─────────
interface Insights {
  top_products: { id: string; name: string; sell_by: "gram" | "unit"; qty: number; cents: number }[];
  categories: { name: string; cents: number }[];
  budtenders: { id: string; name: string; role: string; shop: string | null; sales: number; cents: number; avg_cents: number }[];
  heat: { d: number; h: number; n: number }[];
  members: { buyers: number; returning: number; visits_per_member: number | null; spend_per_member_cents: number; walk_in_sales: number };
  owed: { tabs_cents: number; tabs_count: number; points_on: boolean; points: number; points_cents: number; points_paid_cents: number };
}
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const CAT_COL = ["#0a8fb8", "#1fd1e0", "#ff8a2a", "#1f9a49", "#7a5af5", "#c9a227", "#9db8bf"];

function HqInsights({ ins }: { ins: Insights }) {
  const maxP = Math.max(...ins.top_products.map((p) => p.cents), 1);
  const catTotal = ins.categories.reduce((a, c) => a + c.cents, 0);
  const cats = ins.categories.length > 6 ? [...ins.categories.slice(0, 5), { name: "Other", cents: ins.categories.slice(5).reduce((a, c) => a + c.cents, 0) }] : ins.categories;
  const hours = ins.heat.length ? Array.from({ length: Math.max(...ins.heat.map((x) => x.h)) - Math.min(...ins.heat.map((x) => x.h)) + 1 }, (_, i) => Math.min(...ins.heat.map((x) => x.h)) + i) : [];
  const span = hours.length < 8 && hours.length ? Array.from({ length: 8 }, (_, i) => Math.max(0, Math.min(hours[0], 16)) + i) : hours;
  const maxH = Math.max(...ins.heat.map((x) => x.n), 1);
  const cell = (d: number, h: number) => ins.heat.find((x) => x.d === d && x.h === h)?.n ?? 0;
  const busiest = ins.heat.reduce<{ d: number; h: number; n: number } | null>((a, x) => (!a || x.n > a.n ? x : a), null);
  const m = ins.members;
  const retPct = m.buyers ? Math.round((m.returning / m.buyers) * 100) : 0;
  return (
    <>
      <div className="ins-title"><h2>Insights</h2><span className="muted small">Same period, all your branches</span></div>
      <div className="ins-grid">
        <div className="inv-card ins">
          <div className="inv-top"><h3>Best sellers</h3></div>
          {ins.top_products.length === 0 && <div className="empty-note">No sales in this period yet.</div>}
          {ins.top_products.map((p, i) => (
            <Link key={p.id} to={`/products/${p.id}`} className="ins-bar">
              <span className="nm"><b>{i + 1}. {p.name}</b><small>{p.sell_by === "gram" ? `${Number(p.qty).toLocaleString("en-ZA", { maximumFractionDigits: 1 })} g` : `${Number(p.qty).toLocaleString("en-ZA")} sold`}</small></span>
              <span className="v">{money(p.cents)}</span>
              <i style={{ width: `${(p.cents / maxP) * 100}%` }} />
            </Link>
          ))}
        </div>

        <div className="inv-card ins">
          <div className="inv-top"><h3>Top budtenders</h3></div>
          {ins.budtenders.length === 0 && <div className="empty-note">No sales in this period yet.</div>}
          {ins.budtenders.map((b, i) => (
            <div key={b.id} className="ins-bt">
              <span className={`av-br c${i % 4}`}>{initials(b.name)}</span>
              <span className="nm"><b>{b.name}</b><small>{b.shop ?? "All branches"} · {b.sales} sale{b.sales === 1 ? "" : "s"}</small></span>
              <span className="v"><b>{money(b.cents)}</b><small>avg {money(b.avg_cents)}</small></span>
            </div>
          ))}
        </div>

        <div className="inv-card ins">
          <div className="inv-top"><h3>Busiest times</h3>{busiest && <span className="small muted">Peak {DAYS[busiest.d - 1]} {String(busiest.h).padStart(2, "0")}:00</span>}</div>
          {span.length === 0 ? <div className="empty-note">No sales in this period yet.</div> : (
            <div className="heat" style={{ gridTemplateColumns: `34px repeat(${span.length}, minmax(0, 1fr))` }} role="img" aria-label="Sales by weekday and hour">
              {DAYS.map((dn, di) => (
                <div key={dn} className="heat-row">
                  <span className="hd">{dn}</span>
                  {span.map((h) => { const n = cell(di + 1, h); return <span key={h} className="hc" title={`${dn} ${h}:00 · ${n} sale${n === 1 ? "" : "s"}`} style={{ opacity: n ? 0.18 + (n / maxH) * 0.82 : 1, background: n ? "#0a8fb8" : undefined }} />; })}
                </div>
              ))}
              <div className="heat-row foot"><span />{span.map((h, i) => <span key={h} className="hh">{i % 2 === 0 ? String(h).padStart(2, "0") : ""}</span>)}</div>
            </div>
          )}
        </div>

        <div className="inv-card ins">
          <div className="inv-top"><h3>What sells</h3></div>
          {catTotal === 0 ? <div className="empty-note">No sales in this period yet.</div> : (<>
            <div className="mix-bar">{cats.map((c, i) => <span key={c.name} style={{ flex: c.cents, background: CAT_COL[i % CAT_COL.length] }} title={c.name} />)}</div>
            <ul className="mix-legend">
              {cats.map((c, i) => <li key={c.name}><i style={{ background: CAT_COL[i % CAT_COL.length] }} /><span>{c.name}</span><b>{Math.round((c.cents / catTotal) * 100)}%</b></li>)}
            </ul>
          </>)}
        </div>

        <div className="inv-card ins">
          <div className="inv-top"><h3>Member loyalty</h3></div>
          <div className="ins-ring">
            <svg viewBox="0 0 42 42" aria-hidden><circle cx="21" cy="21" r="16" fill="none" stroke="#e3eef0" strokeWidth="6" /><circle cx="21" cy="21" r="16" fill="none" stroke="#1f9a49" strokeWidth="6" strokeDasharray={`${retPct} ${100 - retPct}`} strokeDashoffset="25" pathLength={100} strokeLinecap="round" /></svg>
            <div><b>{retPct}%</b><small>of {m.buyers} member{m.buyers === 1 ? "" : "s"} came back</small></div>
          </div>
          <dl className="ins-dl">
            <dt>Visits per member</dt><dd>{m.visits_per_member ?? "–"}</dd>
            <dt>Spend per member</dt><dd>{money(m.spend_per_member_cents)}</dd>
            <dt>Sales without a member</dt><dd>{m.walk_in_sales}</dd>
          </dl>
        </div>

        <div className="inv-card ins">
          <div className="inv-top"><h3>Money owed</h3></div>
          <Link to="/tabs" className="ins-owed"><span>Member tabs</span><b className={ins.owed.tabs_cents > 0 ? "warn" : ""}>{money(ins.owed.tabs_cents)}</b><small>{ins.owed.tabs_count} open tab{ins.owed.tabs_count === 1 ? "" : "s"} · owed to you</small></Link>
          <Link to="/rewards" className="ins-owed"><span>Reward points</span><b>{money(ins.owed.points_cents)}</b><small>{ins.owed.points_on ? `${ins.owed.points.toLocaleString("en-ZA")} points · owed to members` : "Rewards are off"}</small></Link>
          {ins.owed.points_paid_cents > 0 && <div className="small muted">{money(ins.owed.points_paid_cents)} paid with points in this period</div>}
        </div>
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

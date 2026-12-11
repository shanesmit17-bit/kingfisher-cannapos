import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import Icon, { type IconName } from "../components/Icon";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";
import { money, qty, useShopChoice, type SellBy } from "../lib/products";

interface Recent { sale_no: string; total_cents: number; created_at: string; staff_name: string; member_name: string | null; top_item: string | null; lines: number; paid_by: string | null }
interface Low { product_id: string; name: string; sell_by: SellBy; on_hand: number; low_stock_at: number }
interface ShopToday {
  timezone: string; sales_cents: number; sales_count: number; members_served: number; last_week_cents: number; grams_sold: number; by_hour: number[];
  members_active: number; members_new: number; pending_members: number; recent: Recent[]; low_stock: Low[]; low_stock_count: number;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
const initialsOf = (n: string) => n.split(" ").map((x) => x[0]).slice(0, 2).join("").toUpperCase();
const PAID: Record<string, string> = { cash: "Cash", card: "Card", account: "Account" };

// The shop's "Today" page (restructure Phase A, mockups v2): four figure blocks, quick actions, live sales and stock watch.
export default function Today() {
  const { state } = useAuth();
  const { shops, shopId } = useShopChoice();
  const isLead = state.status === "ready" && state.staff.role !== "budtender";
  const token = state.status === "ready" ? state.session.access_token : "";
  const [t, setT] = useState<ShopToday | null>(null);
  const [members, setMembers] = useState<{ active: number | null; pending: number | null } | null>(null);

  useEffect(() => {
    if (!isLead || !token || !shopId) return;
    let live = true;
    const pull = () => void supabase.rpc("shop_today", { p_shop_id: shopId }).then(({ data }) => { if (live && data) setT(data as ShopToday); });
    pull();
    const timer = window.setInterval(pull, 60_000);
    return () => { live = false; window.clearInterval(timer); };
  }, [isLead, token, shopId]);

  useEffect(() => {
    if (isLead || !token) return;
    Promise.all([
      supabase.from("members").select("id", { count: "exact", head: true }).eq("status", "active"),
      supabase.from("members").select("id", { count: "exact", head: true }).eq("status", "pending"),
    ]).then(([a, p]) => setMembers({ active: a.error ? null : a.count ?? 0, pending: p.error ? null : p.count ?? 0 }));
  }, [isLead, token]);

  if (state.status !== "ready") return null;
  const first = state.staff.full_name.split(" ")[0];
  const shop = shops.find((s) => s.id === shopId);
  const change = t && t.last_week_cents > 0 ? ((t.sales_cents - t.last_week_cents) / t.last_week_cents) * 100 : null;
  const pending = isLead ? t?.pending_members : members?.pending;
  const approvals = state.canApproveMembers ? "/approvals" : "/members";

  return (
    <>
      <div className="ph">
        <div><h1>{greeting()}, {first}</h1><p>{shop?.name ?? "Your shop"}</p></div>
        <div className="ph-actions">
          <Link to="/checkout" className="btn ember"><Icon name="checkout" size={18} />Open till</Link>
        </div>
      </div>

      <div className="stats">
        {isLead ? (
          <>
            <Stat tone="" icon="analytics" label="Today's sales" value={t ? money(t.sales_cents) : "–"}
              note={change !== null ? <><b>{change >= 0 ? "▲" : "▼"} {Math.abs(change).toFixed(1)}%</b>vs last week</> : t ? <>{t.sales_count} {t.sales_count === 1 ? "sale" : "sales"}</> : null}
              spark={t && t.by_hour.length > 1 ? t.by_hour : undefined} />
            <Stat tone="dark" icon="members" label="Active members" value={t ? t.members_active.toLocaleString("en-ZA") : "–"}
              note={t && t.members_new > 0 ? <><b>+{t.members_new}</b>joined today</> : null} />
            <Stat tone="ember" icon="idcard" label="Waiting for approval" value={pending ?? "–"} to={approvals} note={<>tap to review</>} />
            <Stat tone="green" icon="products" label="Flower sold" value={t ? qty(t.grams_sold, "gram") : "–"}
              note={t && t.low_stock_count > 0 ? <><b>{t.low_stock_count}</b>running low</> : t ? <>stock looks good</> : null} />
          </>
        ) : (
          <>
            <Stat tone="dark" icon="members" label="Active members" value={members?.active ?? "–"} />
            <Stat tone="ember" icon="idcard" label="Waiting for approval" value={members?.pending ?? "–"} to={approvals} note={<>tap to review</>} />
          </>
        )}
      </div>

      <div className="acts">
        <Act to="/members/new" icon="plus" tone="">New member</Act>
        {isLead ? <Act to="/stock" icon="truck" tone="dark">Receive stock</Act> : <Act to="/members" icon="search" tone="dark">Find a member</Act>}
        <Act to="/stock-take" icon="target" tone="ember">Stock take</Act>
        <Act to="/cash-up" icon="cash" tone="green">Cash-up</Act>
      </div>

      {isLead && (
        <div className="split2">
          <div className="card">
            <div className="row-between"><h3>Live sales</h3><span className="live-chip"><i />Live</span></div>
            {t && t.recent.length === 0 && <div className="empty-note">No sales yet today.</div>}
            <ul className="feed">
              {t?.recent.map((r) => (
                <li key={r.sale_no}>
                  <span className="av-sm">{initialsOf(r.staff_name)}</span>
                  <span style={{ minWidth: 0 }}>
                    <b>{r.member_name ?? "Walk-in"} · {r.top_item ?? "Sale"}{r.lines > 1 ? ` +${r.lines - 1}` : ""}</b>
                    <small>{r.staff_name.split(" ")[0]} · {new Date(r.created_at).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: t.timezone })}{r.paid_by ? ` · ${r.paid_by.split("+").map((m) => PAID[m] ?? m).join(" + ")}` : ""}</small>
                  </span>
                  <span className="amt">{money(r.total_cents)}</span>
                </li>
              ))}
            </ul>
            <div style={{ marginTop: 10 }}><Link to="/sales" className="small">All sales →</Link></div>
          </div>
          <div className="card">
            <div className="row-between"><h3>Stock watch</h3><Link to="/products" className="small">Inventory →</Link></div>
            {t && t.low_stock.length === 0 && <div className="empty-note">Nothing is running low.</div>}
            {t && t.low_stock.length > 0 && (
              <div className="table-wrap" style={{ marginTop: 10 }}>
                <table>
                  <thead><tr><th>Product</th><th className="num">Left</th><th>Level</th></tr></thead>
                  <tbody>
                    {t.low_stock.map((l) => {
                      const pct = Math.max(3, Math.min(100, (l.on_hand / Math.max(1, l.low_stock_at * 2)) * 100));
                      const col = l.on_hand <= 0 ? "#c93636" : pct < 25 ? "#f26a1b" : "#ffb347";
                      return (
                        <tr key={l.product_id}>
                          <td><Link to={`/products/${l.product_id}`} style={{ color: "inherit", textDecoration: "none", fontWeight: 600 }}>{l.name}</Link></td>
                          <td className="num" style={{ color: l.on_hand <= 0 ? "#c93636" : "#a8560c", fontWeight: 600 }}>{qty(l.on_hand, l.sell_by)}</td>
                          <td><span className="lvl"><i style={{ width: `${pct}%`, background: col }} /></span></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <div className="row" style={{ marginTop: 14 }}><Link to="/stock" className="btn primary small"><Icon name="truck" size={16} />Receive stock</Link></div>
          </div>
        </div>
      )}
    </>
  );
}

function Stat({ tone, icon, label, value, note, spark, to }: { tone: string; icon: IconName; label: string; value: ReactNode; note?: ReactNode; spark?: number[]; to?: string }) {
  const inner = (
    <>
      <div className="stat-k"><span><Icon name={icon} size={18} /></span>{label}</div>
      <div className="stat-v">{value}</div>
      {note && <div className="stat-d">{note}</div>}
      {spark && <StatSpark values={spark} />}
    </>
  );
  return to ? <Link to={to} className={`stat ${tone}`}>{inner}</Link> : <div className={`stat ${tone}`}>{inner}</div>;
}

function StatSpark({ values }: { values: number[] }) {
  const max = Math.max(...values), min = Math.min(...values);
  const d = values.map((v, i) => `${i ? "L" : "M"}${((i / (values.length - 1)) * 100).toFixed(2)} ${(40 - ((v - min) / (max - min || 1)) * 30).toFixed(2)}`).join(" ");
  return (
    <svg className="stat-spark" viewBox="0 0 100 44" preserveAspectRatio="none" aria-hidden>
      <path d={`${d} L100 44 L0 44Z`} fill="rgba(255,255,255,.18)" />
      <path d={d} fill="none" stroke="#fff" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Act({ to, icon, tone, children }: { to: string; icon: IconName; tone: string; children: ReactNode }) {
  return <Link to={to} className="act"><span className={`act-ic ${tone}`}><Icon name={icon} size={24} /></span>{children}</Link>;
}

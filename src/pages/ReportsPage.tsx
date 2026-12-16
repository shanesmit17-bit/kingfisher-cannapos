import { useCallback, useEffect, useRef, useState } from "react";
import { SHOP_TZ, RANGE_LABEL, reportBounds as bounds, type Range } from "../lib/checkout";
import Bars from "../components/Bars";
import Icon from "../components/Icon";
import { HoursChart, Spark, type Insights } from "../components/ReportCharts";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { money, qty, useShopChoice, type SellBy } from "../lib/products";

export interface Report {
  sales_count: number; sales_cents: number; vat_cents: number; refunds_cents: number; grams_sold: number; members_served: number;
  by_till: { till_id: string; till_name: string; sales_count: number; sales_cents: number }[];
  by_staff: { staff_id: string; staff_name: string; role: string; sales_count: number; sales_cents: number; average_cents: number }[];
  top_products: { name: string; sell_by: SellBy; qty: number; sales_cents: number }[];
}
interface Shift { staff_id: string; staff_name: string; staff_code: string; role: string; till_name: string | null; started_at: string; ended_at: string | null; last_seen_at: string }

export default function ReportsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [range, setRange] = useState<Range>("today");
  const [rep, setRep] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [ins, setIns] = useState<Insights | null>(null);
  const [shifts, setShifts] = useState<Shift[]>([]);
  const gen = useRef(0);
  const tz = shops.find((s) => s.id === shopId)?.timezone ?? SHOP_TZ;

  const load = useCallback(async () => {
    if (!shopId) return;
    const mine = ++gen.current; // a late answer for an earlier shop or period is thrown away
    setLoading(true); setRep(null); setIns(null); setShifts([]); setError("");
    const [from, to] = bounds(range, tz);
    const args = { p_shop_id: shopId, p_from: from.toISOString(), p_to: to.toISOString() };
    const [{ data, error: err }, extra, sign] = await Promise.all([
      supabase.rpc("sales_report", args),
      supabase.rpc("sales_report_insights", args), // dashboard extras; the page still works without them
      supabase.rpc("signin_report", args),
    ]);
    if (mine !== gen.current) return;
    setShifts(sign.error ? [] : ((sign.data ?? []) as Shift[]));
    setIns(extra.error ? null : (extra.data as Insights));
    setLoading(false);
    if (err) setError(friendlyError(err));
    setRep((data ?? null) as Report | null);
  }, [shopId, range, tz]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const net = rep ? Number(rep.sales_cents) - Number(rep.refunds_cents) : 0;
  const avg = rep && rep.sales_count ? Math.round(Number(rep.sales_cents) / Number(rep.sales_count)) : 0;
  const prev = ins?.prev;
  const prevNet = prev ? Number(prev.sales_cents) - Number(prev.refunds_cents) : 0;
  const prevAvg = prev && Number(prev.sales_count) ? Math.round(Number(prev.sales_cents) / Number(prev.sales_count)) : 0;
  const shopName = shops.find((x) => x.id === shopId)?.name ?? "";
  const multiDay = range === "week" || range === "month";
  const spark = ins ? (multiDay ? ins.by_day.map((d) => Number(d.sales_cents)) : ins.by_hour.map((h) => Number(h.sales_cents))) : [];
  const sparkN = ins ? (multiDay ? ins.by_day.map((d) => Number(d.sales_count)) : ins.by_hour.map((h) => Number(h.sales_count))) : [];
  const payTotal = ins ? ins.payments.reduce((a, b) => a + Number(b.amount_cents), 0) : 0;
  const topMax = rep && rep.top_products.length ? Math.max(1, ...rep.top_products.map((p) => Number(p.sales_cents))) : 1;
  const staffPay = (id: string) => {
    const rows = (ins?.staff_payments ?? []).filter((p) => p.staff_id === id && Number(p.amount_cents) > 0);
    return rows.length ? " · " + rows.map((p) => `${PAY_LABEL[p.method] ?? p.method} ${money(Number(p.amount_cents))}`).join(" · ") : "";
  };
  const attention = ins ? Number(ins.low_stock_count) + Number(ins.pending_members) + Number(ins.offline_flagged) : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">CannaPOS HQ <b>/ Reports</b></div>
          <h1 style={{ marginTop: 6 }}>Sales reports</h1>
          <p className="muted" style={{ marginTop: 6 }}>Performance per till and per budtender, and what sells best{shopName ? ` at ${shopName}` : ""}.</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <Link className="btn" to="/reports/custom">Custom report</Link>
          {canSwitch && (
            <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <div className="segmented" role="radiogroup" aria-label="Period">
            {(Object.keys(RANGE_LABEL) as Range[]).map((r) => <button key={r} role="radio" aria-checked={range === r} onClick={() => setRange(r)}>{RANGE_LABEL[r]}</button>)}
          </div>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      {loading && !rep && <div className="card empty">Loading the report…</div>}
      {rep && (
        <>
          <div className="kpis">
            <Link to="/sales" className="card kpi hero">
              <div className="kpi-label"><Icon name="analytics" size={16} />Takings after refunds</div>
              <div className="kpi-value">{money(net)}</div>
              <div className="kpi-sub">{prev ? <Delta now={net} before={prevNet} label={VS[range]} /> : <>VAT on sales <span className="mono nowrap">{money(Number(rep.vat_cents))}</span></>}</div>
              {spark.length > 1 && <Spark values={spark} color="#1fd1e0" />}
            </Link>
            <Link to="/sales" className="card kpi">
              <div className="kpi-label"><Icon name="checkout" size={16} />Sales</div>
              <div className="kpi-value">{rep.sales_count}</div>
              <div className="kpi-sub">{prev ? <Delta now={Number(rep.sales_count)} before={Number(prev.sales_count)} label={VS[range]} count /> : <>Average <span className="mono">{money(avg)}</span></>}</div>
              {sparkN.length > 1 && <Spark values={sparkN} color="#0a8fb8" />}
            </Link>
            <Link to="/sales" className="card kpi">
              <div className="kpi-label"><Icon name="invoice" size={16} />Average sale</div>
              <div className="kpi-value">{money(avg)}</div>
              <div className="kpi-sub">{prev && prevAvg ? <Delta now={avg} before={prevAvg} label={VS[range]} /> : <>VAT on sales <span className="mono nowrap">{money(Number(rep.vat_cents))}</span></>}</div>
            </Link>
            <Link to="/stock?kind=sold" className="card kpi">
              <div className="kpi-label"><Icon name="products" size={16} />Flower sold</div>
              <div className="kpi-value">{qty(Number(rep.grams_sold), "gram")}</div>
              <div className="kpi-sub">{prev ? <Delta now={Number(rep.grams_sold)} before={Number(prev.grams_sold)} label={VS[range]} count /> : "Across all flower products"}</div>
            </Link>
            <Link to="/members" className="card kpi">
              <div className="kpi-label"><Icon name="members" size={16} />Members served</div>
              <div className="kpi-value">{rep.members_served}</div>
              <div className="kpi-sub">Refunds <span className="mono nowrap">{money(Number(rep.refunds_cents))}</span></div>
            </Link>
          </div>

          {ins && (
            <div className="report-split">
              <div className="card">
                <div className="card-head">
                  <div><h3>{multiDay ? "Busiest hours" : "Sales by hour"}</h3><p>{multiDay ? "Takings per hour of the day, added up over the period" : "Takings per hour"}{shopName ? `, ${shopName}` : ""}</p></div>
                  <div className="legend"><span><i style={{ background: "var(--turquoise)" }} />{RANGE_LABEL[range]}</span><span><i className="line" style={{ background: "var(--ember)" }} />{PREV[range]}</span></div>
                </div>
                <HoursChart now={ins.by_hour} before={ins.prev_by_hour} liveHour={range === "today" ? currentHour(tz) : null} />
              </div>
              <div className="card">
                <div className="card-head"><div><h3>Payment mix</h3><p>Share of takings by how members paid</p></div></div>
                {payTotal === 0 ? <div className="empty">No sales in this period.</div> : (
                  <>
                    <div className="mix-bar">{ins.payments.map((m) => <i key={m.method} style={{ flex: Number(m.amount_cents), background: PAY_COLOUR[m.method] ?? "#5f7f87" }} />)}</div>
                    <ul className="mix">
                      {ins.payments.map((m) => (
                        <li key={m.method}><span><i style={{ background: PAY_COLOUR[m.method] ?? "#5f7f87" }} />{PAY_LABEL[m.method] ?? m.method}</span>
                          <span><span className="pct mono">{Math.round((Number(m.amount_cents) / payTotal) * 100)}%</span><b className="mono">{money(Number(m.amount_cents))}</b></span></li>
                      ))}
                    </ul>
                    {Number(ins.split_sales) > 0 && <p className="small muted" style={{ marginTop: 14 }}>{ins.split_sales} {Number(ins.split_sales) === 1 ? "sale was" : "sales were"} split across payment types.</p>}
                  </>
                )}
              </div>
            </div>
          )}

          <div className="grid report-grid">
            <div className="card"><div className="card-head"><div><h3>Per budtender</h3><p>Takings, sales and average sale</p></div></div>
              <Bars label="Sales per budtender" rows={rep.by_staff.map((s) => ({ key: s.staff_id, name: s.staff_name, sub: `${s.sales_count} sales · avg ${money(Number(s.average_cents))}${staffPay(s.staff_id)}`, cents: Number(s.sales_cents) }))} />
            </div>
            <div className="card"><div className="card-head"><div><h3>Per till</h3><p>Takings and number of sales</p></div></div>
              <Bars label="Sales per till" rows={rep.by_till.map((t) => ({ key: t.till_id, name: t.till_name, sub: `${t.sales_count} sales`, cents: Number(t.sales_cents) }))} />
            </div>
            {ins && (
              <div className="card">
                <div className="card-head"><div><h3>Needs attention</h3><p>Things to sort out at this shop</p></div>{attention > 0 && <span className="badge warn">{attention}</span>}</div>
                <ul className="attention">
                  {ins.low_stock.map((p) => (
                    <li key={p.product_id}><span className="a-ico"><Icon name="stock" size={17} /></span>
                      <span><b>{p.name}</b><small>Low stock · alert at {qty(Number(p.low_stock_at), p.sell_by)}</small></span>
                      <b className="mono" style={{ color: "var(--warning)" }}>{qty(Number(p.on_hand), p.sell_by)}</b></li>
                  ))}
                  {Number(ins.low_stock_count) > ins.low_stock.length && <li><span className="a-ico"><Icon name="stock" size={17} /></span><span><b>{Number(ins.low_stock_count) - ins.low_stock.length} more low on stock</b></span><Link to="/stock">Stock →</Link></li>}
                  {Number(ins.pending_members) > 0 && <li><span className="a-ico tq"><Icon name="idcard" size={17} /></span><span><b>{ins.pending_members} {Number(ins.pending_members) === 1 ? "member" : "members"} waiting</b><small>ID checks to approve</small></span><Link to="/approvals">Review →</Link></li>}
                  {Number(ins.offline_flagged) > 0 && <li><span className="a-ico em"><Icon name="sync" size={17} /></span><span><b>{ins.offline_flagged} flagged offline {Number(ins.offline_flagged) === 1 ? "sale" : "sales"}</b><small>Made during an outage, worth a check</small></span><Link to="/sales">Check →</Link></li>}
                  {attention === 0 && <li><span className="a-ico tq"><Icon name="shield" size={17} /></span><span><b>All clear</b><small>No low stock, approvals or flagged sales</small></span><span /></li>}
                </ul>
              </div>
            )}
          </div>
          <div className="card table-wrap">
            <div className="card-head" style={{ marginBottom: 4 }}><div><h3>Sign-ins</h3><p>Who signed in, on which till, and for how long. Records start from the day this report went live.</p></div></div>
            {shifts.length === 0 ? <div className="empty">No sign-ins in this period.</div> : (
              <table>
                <thead><tr><th>Person</th><th>Till</th><th>Signed in</th><th>Signed out</th><th className="num">Time on</th></tr></thead>
                <tbody>
                  {shifts.map((x) => {
                    const end = x.ended_at ?? x.last_seen_at;
                    const mins = Math.max(0, Math.round((new Date(end).getTime() - new Date(x.started_at).getTime()) / 60000));
                    const live = !x.ended_at && Date.now() - new Date(x.last_seen_at).getTime() < 3 * 60000;
                    const at = (d: string) => new Date(d).toLocaleString("en-ZA", { timeZone: tz, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
                    return (
                      <tr key={x.staff_id + x.started_at}>
                        <td><b>{x.staff_name}</b><div className="small muted mono">{x.staff_code}</div></td>
                        <td>{x.till_name ?? "–"}</td>
                        <td className="mono">{at(x.started_at)}</td>
                        <td className="mono">{live ? <span className="badge ok">On now</span> : x.ended_at ? at(x.ended_at) : `Last seen ${at(x.last_seen_at)}`}</td>
                        <td className="mono">{Math.floor(mins / 60)}h {String(mins % 60).padStart(2, "0")}m</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
          <div className="card table-wrap">
            <div className="card-head" style={{ marginBottom: 4 }}><div><h3>Top products</h3><p>Best sellers in this period</p></div></div>
            {rep.top_products.length === 0 ? <div className="empty">No sales in this period.</div> : (
              <table>
                <thead><tr><th>#</th><th>Product</th><th className="num">Sold</th><th className="num">Takings</th><th style={{ width: "22%" }}><span className="sr-only">Share</span></th></tr></thead>
                <tbody>
                  {rep.top_products.map((p, i) => (
                    <tr key={p.name}><td className="mono rank">{i + 1}</td><td><b>{p.name}</b></td><td className="mono">{qty(Number(p.qty), p.sell_by)}{p.sell_by === "unit" ? " units" : ""}</td><td className="mono"><b>{money(Number(p.sales_cents))}</b></td>
                      <td><span className="minibar"><span style={{ width: `${(Number(p.sales_cents) / topMax) * 100}%` }} /></span></td></tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </>
  );
}

const VS: Record<Range, string> = { today: "vs yesterday", yesterday: "vs the day before", week: "vs the 7 days before", month: "vs the same days before" };
const PREV: Record<Range, string> = { today: "Yesterday", yesterday: "Day before", week: "7 days before", month: "Period before" };
const PAY_LABEL: Record<string, string> = { cash: "Cash", card: "Card", account: "On account", points: "Reward points" };
const PAY_COLOUR: Record<string, string> = { cash: "var(--plume)", card: "var(--turquoise)", account: "var(--ember)", points: "var(--green)" };

function currentHour(tz: string) {
  return Number(new Date().toLocaleString("en-ZA", { hour: "2-digit", hour12: false, timeZone: tz }).slice(0, 2));
}

function Delta({ now, before, label }: { now: number; before: number; label: string; count?: boolean }) {
  if (!before) return <span className="muted">{now ? `New ${label.replace("vs ", "since ")}` : `No sales ${label.replace("vs ", "")} either`}</span>;
  const diff = now - before;
  const pct = Math.round((diff / Math.abs(before)) * 1000) / 10;
  if (diff === 0) return <span className="muted">Same as {label.replace("vs ", "")}</span>;
  return <><span className={diff > 0 ? "up" : "down"}>{diff > 0 ? "▲" : "▼"} {Math.abs(pct)}%</span> {label}</>;
}

import { useCallback, useEffect, useRef, useState } from "react";
import { SHOP_TZ, addDaysYmd, shopDayStart, shopYmd } from "../lib/checkout";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { money, qty, useShopChoice, type SellBy } from "../lib/products";

interface Report {
  sales_count: number; sales_cents: number; vat_cents: number; refunds_cents: number; grams_sold: number; members_served: number;
  by_till: { till_id: string; till_name: string; sales_count: number; sales_cents: number }[];
  by_staff: { staff_id: string; staff_name: string; role: string; sales_count: number; sales_cents: number; average_cents: number }[];
  top_products: { name: string; sell_by: SellBy; qty: number; sales_cents: number }[];
}
type Range = "today" | "yesterday" | "week" | "month";
const RANGE_LABEL: Record<Range, string> = { today: "Today", yesterday: "Yesterday", week: "Last 7 days", month: "This month" };

// Period boundaries on the shop's own calendar (not the device's clock).
function bounds(r: Range, tz: string): [Date, Date] {
  const today = shopYmd(new Date(), tz);
  const tomorrow = addDaysYmd(today, 1);
  if (r === "today") return [shopDayStart(today, tz), shopDayStart(tomorrow, tz)];
  if (r === "yesterday") return [shopDayStart(addDaysYmd(today, -1), tz), shopDayStart(today, tz)];
  if (r === "week") return [shopDayStart(addDaysYmd(today, -6), tz), shopDayStart(tomorrow, tz)];
  return [shopDayStart(`${today.slice(0, 8)}01`, tz), shopDayStart(tomorrow, tz)];
}

function Bars({ rows, label }: { rows: { key: string; name: string; sub: string; cents: number }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.cents));
  return rows.length === 0 ? <div className="empty">No sales in this period.</div> : (
    <ul className="bars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <div className="row-between"><span><b>{r.name}</b> <span className="small muted">{r.sub}</span></span><span className="mono">{money(r.cents)}</span></div>
          <div className="bar"><span style={{ width: `${Math.max(2, (r.cents / max) * 100)}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

export default function ReportsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [range, setRange] = useState<Range>("today");
  const [rep, setRep] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const gen = useRef(0);
  const tz = shops.find((s) => s.id === shopId)?.timezone ?? SHOP_TZ;

  const load = useCallback(async () => {
    if (!shopId) return;
    const mine = ++gen.current; // a late answer for an earlier shop or period is thrown away
    setLoading(true); setRep(null); setError("");
    const [from, to] = bounds(range, tz);
    const { data, error: err } = await supabase.rpc("sales_report", { p_shop_id: shopId, p_from: from.toISOString(), p_to: to.toISOString() });
    if (mine !== gen.current) return;
    setLoading(false);
    if (err) setError(friendlyError(err));
    setRep((data ?? null) as Report | null);
  }, [shopId, range, tz]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const net = rep ? Number(rep.sales_cents) - Number(rep.refunds_cents) : 0;
  const avg = rep && rep.sales_count ? Math.round(Number(rep.sales_cents) / Number(rep.sales_count)) : 0;

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS HQ</div>
          <h1 style={{ marginTop: 8 }}>Sales reports</h1>
          <p className="muted" style={{ marginTop: 6 }}>Performance per till and per budtender, and what sells best.</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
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
          <div className="grid tiles">
            <div className="card tile"><div className="small muted">Takings after refunds</div><div className="figure">{money(net)}</div><div className="small muted">VAT on sales (before refunds) <span className="nowrap">{money(Number(rep.vat_cents))}</span></div></div>
            <div className="card tile"><div className="small muted">Sales</div><div className="figure">{rep.sales_count}</div><div className="small muted">Average {money(avg)}</div></div>
            <div className="card tile"><div className="small muted">Flower sold</div><div className="figure">{qty(Number(rep.grams_sold), "gram")}</div></div>
            <div className="card tile"><div className="small muted">Members served</div><div className="figure">{rep.members_served}</div><div className="small muted">Refunds {money(Number(rep.refunds_cents))}</div></div>
          </div>
          <div className="grid report-grid">
            <div className="card"><h3 style={{ marginBottom: 12 }}>Per budtender</h3>
              <Bars label="Sales per budtender" rows={rep.by_staff.map((s) => ({ key: s.staff_id, name: s.staff_name, sub: `${s.sales_count} sales · avg ${money(Number(s.average_cents))}`, cents: Number(s.sales_cents) }))} />
            </div>
            <div className="card"><h3 style={{ marginBottom: 12 }}>Per till</h3>
              <Bars label="Sales per till" rows={rep.by_till.map((t) => ({ key: t.till_id, name: t.till_name, sub: `${t.sales_count} sales`, cents: Number(t.sales_cents) }))} />
            </div>
          </div>
          <div className="card table-wrap">
            <h3 style={{ marginBottom: 8 }}>Top products</h3>
            {rep.top_products.length === 0 ? <div className="empty">No sales in this period.</div> : (
              <table>
                <thead><tr><th>#</th><th>Product</th><th>Sold</th><th>Takings</th></tr></thead>
                <tbody>
                  {rep.top_products.map((p, i) => (
                    <tr key={p.name}><td className="mono muted">{i + 1}</td><td><b>{p.name}</b></td><td className="mono">{qty(Number(p.qty), p.sell_by)}{p.sell_by === "unit" ? " units" : ""}</td><td className="mono">{money(Number(p.sales_cents))}</td></tr>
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

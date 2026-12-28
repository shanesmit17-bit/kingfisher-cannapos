import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { deliveryDetail, deliveryName, money, qty, useShopChoice, type Batch, type SellBy } from "../lib/products";
import Icon from "../components/Icon";
import { AdjustStock, PickProduct, REASON_CODE, type PickedProduct } from "../components/StockDialogs";
import ReceiveDelivery from "../components/ReceiveDelivery";

// Stock movements: every gram in and out, with the balance before and after. Replaces the old Stock page.
interface Move {
  id: number; product_id: string; created_at: string; reason: string; reason_code: string | null; note: string | null; qty_delta: number;
  before_qty: number; after_qty: number; product_name: string; sell_by: SellBy; category_name: string | null; supplier_name: string | null; current_qty: number; value_cents: number | null; staff_name: string | null; sale_no: string | null;
}
interface Ledger {
  totals: { in_grams: number; in_units: number; in_count: number; sold_grams: number; sold_units: number; adjust_grams: number; adjust_units: number; adjust_value_cents: number; transfer_grams: number; net_grams: number; net_units: number; moves: number };
  moves: Move[];
  flags: { count_gaps: { name: string; sell_by: SellBy; qty: number }[]; expiring: { name: string; expiry_date: string; sell_by: SellBy; left_qty: number }[] };
}
type Period = "today" | "7" | "30";
type Kind = "all" | "in" | "sold" | "adjust" | "transfer";

const KIND: Record<string, Kind> = { receive: "in", sale: "sold", refund: "sold", count: "adjust", waste: "adjust", correction: "adjust", transfer_in: "transfer", transfer_out: "transfer" };
const CHIP: Record<string, [string, string]> = {
  receive: ["Received", "ok"], sale: ["Sold", "blue"], refund: ["Refund", "ok"], count: ["Count", "warn"], waste: ["Waste", "bad"], correction: ["Correction", "warn"],
  transfer_in: ["Transfer in", "violet"], transfer_out: ["Transfer out", "violet"],
};
const DOT: Record<Kind, string> = { all: "", in: "#2bb5d0", sold: "#5a5fd6", adjust: "#ef6a28", transfer: "#8f6bf0" };

const n = (v: number) => Number(v).toLocaleString("en-ZA", { minimumFractionDigits: 1, maximumFractionDigits: 3 });
const signed = (v: number, sellBy: SellBy) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${qty(Math.abs(v), sellBy)}${sellBy === "unit" ? (Math.abs(v) === 1 ? " unit" : " units") : ""}`;
const initials = (name: string | null) => (name ?? "?").split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase();
const dayLabel = (d: Date) => {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - new Date(d).setHours(0, 0, 0, 0)) / 864e5);
  const date = d.toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short" });
  return diff === 0 ? `Today · ${date}` : diff === 1 ? `Yesterday · ${date}` : date;
};

function reasonText(m: Move) {
  const code = m.reason_code ? REASON_CODE[m.reason_code] : null;
  const base = m.reason === "sale" ? "Sale" : m.reason === "refund" ? "Refund" : m.reason === "receive" ? "Delivery" : code ?? (m.reason === "count" ? "Stock count" : "");
  return [base, m.note].filter(Boolean).join(" · ");
}

export default function StockPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [params, setParams] = useSearchParams();
  const [period, setPeriod] = useState<Period>(() => (["today", "7", "30"].includes(params.get("period") ?? "") ? (params.get("period") as Period) : "7"));
  const [kind, setKind] = useState<Kind>(() => (["in", "sold", "adjust", "transfer"].includes(params.get("kind") ?? "") ? (params.get("kind") as Kind) : "all"));
  const [data, setData] = useState<Ledger | null>(null);
  const [error, setError] = useState("");
  const [picking, setPicking] = useState<"adjust" | null>(null);
  const [receiving, setReceiving] = useState<{ product?: PickedProduct } | null>(null);
  const [adjustFor, setAdjustFor] = useState<{ p: PickedProduct; batches: Batch[] } | null>(null);
  const [adjust, setAdjust] = useState<{ b: Batch; sellBy: SellBy } | null>(null);
  const [toast, setToast] = useState("");
  const [short, setShort] = useState<{ id: string; po_no: string; suppliers: { name: string } | null }[]>([]);
  const gen = useRef(0);
  // Coming back from "Add a new product" on the receive screen: open the delivery form for that product.
  useEffect(() => {
    const id = params.get("receive");
    if (!id || !token) return;
    setParams({}, { replace: true });
    void supabase.from("products").select("id,name,sell_by").eq("id", id).maybeSingle().then(({ data }) => { if (data) setReceiving({ product: data as PickedProduct }); });
  }, [params, setParams, token]);

  const load = useCallback(async () => {
    if (!shopId) return;
    const mine = ++gen.current;
    const to = new Date(Date.now() + 60_000);
    const from = new Date(); from.setHours(0, 0, 0, 0);
    if (period !== "today") from.setDate(from.getDate() - (Number(period) - 1));
    const { data: d, error: err } = await supabase.rpc("stock_movements", { p_shop_id: shopId, p_from: from.toISOString(), p_to: to.toISOString() });
    if (mine !== gen.current) return;
    if (err) { setError(friendlyError(err)); return; }
    setError("");
    setData(d as Ledger);
    // Phase E: orders the supplier delivered short also need a look.
    const { data: po } = await supabase.from("purchase_orders").select("id, po_no, suppliers(name)").eq("shop_id", shopId).eq("status", "part_received").order("sent_at").limit(10);
    if (mine === gen.current) setShort((po ?? []) as unknown as typeof short);
  }, [shopId, period]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const done = (m: string) => { setReceiving(null); setAdjust(null); setToast(m); setTimeout(() => setToast(""), 3500); void load(); };

  async function pickedForAdjust(p: PickedProduct) {
    setPicking(null);
    const { data: b, error: err } = await supabase.rpc("shop_batches", { p_shop_id: shopId, p_product_id: p.id });
    if (err) return setError(friendlyError(err));
    const list = ((b ?? []) as Batch[]).map((x) => ({ ...x, on_hand: Number(x.on_hand), received_qty: Number(x.received_qty) }))
      .sort((a, c) => (c.on_hand > 0 ? 1 : 0) - (a.on_hand > 0 ? 1 : 0) || a.received_at.localeCompare(c.received_at));
    if (list.length === 0) return setError(`${p.name} has no stock yet. Receive stock first.`);
    if (list.length === 1) return setAdjust({ b: list[0]!, sellBy: p.sell_by });
    setAdjustFor({ p, batches: list });
  }

  const t = data?.totals;
  const moves = (data?.moves ?? []).filter((m) => kind === "all" || KIND[m.reason] === kind);
  const counts: Record<Kind, number> = { all: data?.moves.length ?? 0, in: 0, sold: 0, adjust: 0, transfer: 0 };
  (data?.moves ?? []).forEach((m) => { counts[KIND[m.reason] ?? "adjust"]++; });
  const groups: { label: string; list: Move[] }[] = [];
  moves.forEach((m) => {
    const label = dayLabel(new Date(m.created_at));
    const g = groups[groups.length - 1];
    if (g && g.label === label) g.list.push(m); else groups.push({ label, list: [m] });
  });
  const units = (g: number, u: number) => {
    const sg = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "");
    const gs = `${sg(g)}${n(Math.abs(g))} g`, us = `${sg(u)}${Math.abs(u).toLocaleString("en-ZA")} units`;
    return g || !u ? { main: gs, sub: u ? us : "" } : { main: us, sub: "" };
  };
  const shopName = shops.find((s) => s.id === shopId)?.name ?? "";
  const periodText = period === "today" ? "today" : `last ${period} days`;
  const gaps = data?.flags.count_gaps ?? [], expiring = data?.flags.expiring ?? [];

  const inn = units(t?.in_grams ?? 0, t?.in_units ?? 0);
  const sold = units(-(t?.sold_grams ?? 0), -(t?.sold_units ?? 0));
  const adj = units(t?.adjust_grams ?? 0, t?.adjust_units ?? 0);
  const net = units(t?.net_grams ?? 0, t?.net_units ?? 0);

  return (
    <>
      <div className="ph">
        <div>
          <h1>Stock movements</h1>
          <p>{shopName} · {periodText}</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {canSwitch && (
            <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <div className="segmented" role="radiogroup" aria-label="Period">
            {(["today", "7", "30"] as const).map((k) => <button key={k} role="radio" aria-checked={period === k} onClick={() => setPeriod(k)}>{k === "today" ? "Today" : `${k} days`}</button>)}
          </div>
          <button className="btn" onClick={() => setPicking("adjust")}><Icon name="stock" size={18} /> Adjust stock</button>
          <button className="btn primary" onClick={() => setReceiving({})}><Icon name="truck" size={18} /> Receive stock</button>
        </div>
      </div>

      <div className="fstats">
        <button type="button" className={`fstat ${kind === "in" ? "on" : ""}`} onClick={() => setKind(kind === "in" ? "all" : "in")}><div className="k"><span><Icon name="arrowdn" size={16} /></span>Stock in</div><div className="v">{t ? inn.main : "–"}</div><div className="u">{inn.sub || `${t?.in_count ?? 0} deliveries`}</div></button>
        <button type="button" className={`fstat sold ${kind === "sold" ? "on" : ""}`} onClick={() => setKind(kind === "sold" ? "all" : "sold")}><div className="k"><span><Icon name="receipt" size={16} /></span>Sold</div><div className="v">{t ? sold.main : "–"}</div><div className="u">{sold.sub || "less refunds"}</div></button>
        <button type="button" className={`fstat adj ${kind === "adjust" ? "on" : ""}`} onClick={() => setKind(kind === "adjust" ? "all" : "adjust")}><div className="k"><span><Icon name="alert" size={16} /></span>Adjusted &amp; waste</div><div className="v">{t ? adj.main : "–"}</div><div className="u">{adj.sub || (t ? `${money(Math.abs(t.adjust_value_cents))} at cost` : "")}</div></button>
        <button type="button" className={`fstat net ${kind === "all" ? "on" : ""}`} onClick={() => setKind("all")}><div className="k"><span><Icon name="stock" size={16} /></span>Net change</div><div className="v">{t ? net.main : "–"}</div><div className="u">{net.sub || `${t?.moves ?? 0} movements`}</div></button>
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      <div className={`inv-wrap moves ${gaps.length + expiring.length + short.length ? "" : "nopanel"}`}>
        <div className="inv-card">
          <div className="inv-top">
            <div className="ptabs" role="group" aria-label="Show">
              {(["all", "in", "sold", "adjust"] as const).map((k) => (
                <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
                  {k !== "all" && <span className="dot" style={{ background: DOT[k] }} />}
                  {k === "all" ? "All" : k === "in" ? "In" : k === "sold" ? "Sold" : "Adjust & waste"} <i>{counts[k]}</i>
                </button>
              ))}
            </div>
          </div>
          <div className="inv-head mv-grid mv-head" aria-hidden><span>Type</span><span>Product</span><span className="r">Qty</span><span>Before → after</span><span>Reason</span><span>By</span></div>
          {data && moves.length === 0 && <div className="inv-foot">No movements {periodText}{kind !== "all" ? " of this type" : ""}.</div>}
          {groups.map((g) => (
            <div key={g.label}>
              <div className="mv-day">{g.label}</div>
              {g.list.map((m) => {
                const [label, tone] = CHIP[m.reason] ?? [m.reason, "grey"];
                return (
                  <div key={m.id} className="mv-row mv-grid">
                    <span className="t"><span className={`pill ${tone}`}>{label}</span></span>
                    <span className="nm"><b>{m.product_name}</b>
                      <small>{[m.category_name, m.supplier_name, `Now ${qty(Number(m.current_qty), m.sell_by)}${m.sell_by === "unit" ? " units" : ""}`].filter(Boolean).join(" · ")}</small></span>
                    <span className={`q ${m.qty_delta > 0 ? "up" : "dn"}`}>{signed(Number(m.qty_delta), m.sell_by)}</span>
                    <span className="ba">{n(m.before_qty)} → <b>{n(m.after_qty)}</b></span>
                    <span className="rs" title={[reasonText(m), m.sale_no].filter(Boolean).join(" · ")}>{reasonText(m) || "—"}</span>
                    <span className="by"><span className="av-sm" title={m.staff_name ?? ""}>{initials(m.staff_name)}</span>{new Date(m.created_at).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" })}</span>
                  </div>
                );
              })}
            </div>
          ))}
          {data && data.moves.length >= 400 && <div className="inv-foot">Showing the latest 400 movements. Choose a shorter period to see older ones.</div>}
        </div>

        {gaps.length + expiring.length + short.length > 0 && (
          <aside className="look">
            <h3>Needs a look</h3>
            <ul>
              {short.map((o) => (
                <li key={`p${o.id}`} className="exp"><span><Icon name="truck" size={16} /></span>
                  <div><Link to={`/orders/${o.id}`}><b>{o.po_no} · {o.suppliers?.name}</b></Link><small>Delivered short: receive the rest or close it</small></div></li>
              ))}
              {gaps.map((g) => (
                <li key={`g${g.name}`}><span><Icon name="alert" size={16} /></span><div><b>{g.name} {signed(Number(g.qty), g.sell_by)}</b><small>Missing at stock count</small></div></li>
              ))}
              {expiring.map((e, i) => (
                <li key={`e${i}`} className="exp"><span><Icon name="clock" size={16} /></span>
                  <div><b>{e.name}</b><small>{qty(Number(e.left_qty), e.sell_by)} left, expires {new Date(e.expiry_date).toLocaleDateString("en-ZA", { day: "numeric", month: "short" })}</small></div></li>
              ))}
            </ul>
          </aside>
        )}
      </div>

      {picking && <PickProduct shopId={shopId} title="Adjust stock" onClose={() => setPicking(null)} onPick={(p) => void pickedForAdjust(p)} />}
      {adjustFor && (
        <div className="modal" role="dialog" aria-modal="true" aria-label="Choose a delivery">
          <div className="modal-card form">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div><div className="eyebrow">Adjust stock · {adjustFor.p.name}</div><h3 style={{ marginTop: 6 }}>Which delivery?</h3></div>
              <button type="button" className="btn small ghost" onClick={() => setAdjustFor(null)}>Close</button>
            </div>
            <div className="grid" style={{ gap: 8 }}>
              {adjustFor.batches.map((b) => (
                <button key={b.id} className="btn" style={{ justifyContent: "space-between" }} onClick={() => { setAdjust({ b, sellBy: adjustFor.p.sell_by }); setAdjustFor(null); }}>
                  <span style={{ textAlign: "left" }}>{deliveryName(b)}<small className="muted" style={{ display: "block" }}>{deliveryDetail(b, adjustFor.p.sell_by)}</small></span><span className="mono">{qty(b.on_hand, adjustFor.p.sell_by)}</span>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {adjust && <AdjustStock batch={adjust.b} sellBy={adjust.sellBy} onClose={() => setAdjust(null)} onDone={done} />}
      {receiving && <ReceiveDelivery shopId={shopId} product={receiving.product} onClose={() => setReceiving(null)} onDone={done} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

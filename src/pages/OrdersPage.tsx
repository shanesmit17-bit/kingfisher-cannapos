import { qtyCents } from "../lib/checkout";
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { money, useShopChoice } from "../lib/products";
import { PO_STATUS, fmtDay, poTotal, type PoStatus, type PurchaseOrder } from "../lib/orders";
import Icon from "../components/Icon";
import { MARKET_STATUS } from "../lib/market";

// Phase E: purchase orders for one shop. Draft -> Sent -> (Part) received.
type Tab = "open" | "draft" | "received" | "cancelled" | "all";
const IN_TAB: Record<Tab, PoStatus[]> = {
  open: ["sent", "part_received"], draft: ["draft"], received: ["received"], cancelled: ["cancelled"],
  all: ["draft", "sent", "part_received", "received", "cancelled"],
};

type Receipt = { received_at: string; receiver: { full_name: string } | null };
const lastReceipt = (o: PurchaseOrder & { stock_receipts?: Receipt[] }): Receipt | null =>
  [...(o.stock_receipts ?? [])].sort((a, b) => b.received_at.localeCompare(a.received_at))[0] ?? null;

export default function OrdersPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const nav = useNavigate();
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const [list, setList] = useState<PurchaseOrder[] | null>(null);
  const [tab, setTab] = useState<Tab>("open");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!shopId) return;
    const { data, error: err } = await supabase.from("purchase_orders")
      .select("*, suppliers(name, contact_name, phone, email), purchase_order_lines(id, product_id, qty, cost_cents, received_qty), stock_receipts(received_at, receiver:received_by(full_name))")
      .eq("shop_id", shopId).order("created_at", { ascending: false }).limit(300);
    if (err) return setError(friendlyError(err));
    setError("");
    setList((data ?? []) as PurchaseOrder[]);
  }, [shopId]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const all = list ?? [];
  const count = (t: Tab) => all.filter((o) => IN_TAB[t].includes(o.status)).length;
  const rows = all.filter((o) => IN_TAB[tab].includes(o.status));
  const open = all.filter((o) => o.status === "sent" || o.status === "part_received");
  const month = Date.now() - 30 * 864e5;
  const received30 = all.filter((o) => o.status !== "cancelled" && o.sent_at && new Date(o.sent_at).getTime() >= month).flatMap((o) => o.purchase_order_lines ?? [])
    .reduce((s, l) => s + qtyCents(Number(l.received_qty), Number(l.cost_cents)), 0);
  const shopName = shops.find((s) => s.id === shopId)?.name ?? "";

  return (
    <>
      <div className="ph">
        <div>
          <h1>Purchase orders</h1>
          <p>{shopName} · order from suppliers, receive against the order</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {canSwitch && (
            <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <button className="btn" onClick={() => nav("/market")}><Icon name="store" size={18} /> KingFisher Market</button>
          <button className="btn primary" onClick={() => nav("/orders/new")}><Icon name="plus" size={18} /> New order</button>
        </div>
      </div>

      <div className="mstats">
        <button className="mstat" onClick={() => setTab("open")}><span className="ic"><Icon name="truck" size={24} /></span>
          <div><b>{open.length}</b><small>Waiting for delivery · {money(open.reduce((s, o) => s + poTotal(o.purchase_order_lines), 0))}</small></div></button>
        <button className="mstat warn" onClick={() => setTab("open")}><span className="ic"><Icon name="alert" size={24} /></span>
          <div><b>{all.filter((o) => o.status === "part_received").length}</b><small>Delivered short</small></div></button>
        <button className="mstat" onClick={() => setTab("received")}><span className="ic"><Icon name="stock" size={24} /></span>
          <div><b>{money(received30)}</b><small>Received on orders · 30 days</small></div></button>
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      <div className="inv-card">
        <div className="inv-top">
          <div className="ptabs" role="group" aria-label="Show">
            {(["open", "draft", "received", "cancelled", "all"] as const).map((k) => (
              <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
                {k === "open" ? "Open" : k === "draft" ? "Drafts" : k === "received" ? "Received" : k === "cancelled" ? "Cancelled" : "All"} <i>{count(k)}</i>
              </button>
            ))}
          </div>
        </div>
        <div className="inv-head po-grid" aria-hidden><span>Order</span><span>Supplier</span><span>Status</span><span className="r">Lines</span><span className="r">Total</span><span>Placed · expected</span></div>
        {list && rows.length === 0 && (
          <div className="inv-foot">{tab === "open" ? "No orders waiting for delivery." : "Nothing here yet."} Start one with <b>New order</b>; low-stock products are suggested for you.</div>
        )}
        {rows.map((o) => {
          const [label, tone] = o.market_status && o.status !== "received" && o.status !== "part_received" ? MARKET_STATUS[o.market_status] : PO_STATUS[o.status];
          const lines = o.purchase_order_lines ?? [];
          const left = lines.filter((l) => Number(l.received_qty) < Number(l.qty)).length;
          return (
            <button key={o.id} className="inv-row po-grid" onClick={() => nav(`/orders/${o.id}`)}>
              <span className="nm"><b>{o.po_no}{o.market_supplier_id && <em className="mk-tag">Market</em>}</b><small>{o.note ?? ""}</small></span>
              <span className="nm"><b>{o.suppliers?.name ?? "–"}</b><small>{o.suppliers?.contact_name ?? ""}</small></span>
              <span><span className={`pill ${tone}`}>{label}</span>{o.status === "part_received" && <small className="po-left">{left} line{left === 1 ? "" : "s"} short</small>}</span>
              <span className="r cv">{lines.length}</span>
              <span className="r oh">{money(poTotal(lines))}</span>
              <span className="cv">Placed {fmtDay(o.created_at)}
                <small className="po-meta">{o.expected_date ? `Expected ${fmtDay(o.expected_date)}` : "No delivery date set"}{o.closed_at ? ` · closed ${fmtDay(o.closed_at)}` : ""}</small>
                {o.status === "received" && lastReceipt(o) && <small className="po-meta">Received {fmtDay(lastReceipt(o)!.received_at)} by {lastReceipt(o)!.receiver?.full_name ?? "–"}</small>}
                {(o.status === "sent" || o.status === "part_received") && !o.market_supplier_id && o.request_status !== "sent" && <small className="po-meta"><span className="pill warn nosend">Request not sent</span></small>}
                {(o.status === "sent" || o.status === "part_received") && <small className="po-meta"><b>Open to receive →</b></small>}</span>
            </button>
          );
        })}
      </div>
    </>
  );
}

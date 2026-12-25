import { qtyCents } from "../lib/checkout";
import { callFunction } from "../lib/api";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { money, per, qty, toCents, useShopChoice, type SellBy, type Supplier } from "../lib/products";
import { PO_STATUS, fmtDay, lineTotal, poTotal, shareText, waNumber, type PoLine, type PurchaseOrder } from "../lib/orders";
import { PickProduct } from "../components/StockDialogs";
import ReceiveDelivery from "../components/ReceiveDelivery";
import Icon from "../components/Icon";
import { printDoc } from "../lib/print";
import MarketThread, { MarketSteps } from "../components/MarketThread";
import { MARKET_STATUS, stars, type MarketOrder } from "../lib/market";

// Phase E: one purchase order. Draft = editor with low-stock suggestions; sent = share + receive line by line.
interface EditLine { product_id: string; name: string; sell_by: SellBy; qty: string; cost: string }
interface Suggestion { product_id: string; name: string; sell_by: SellBy; on_hand: number; low_stock_at: number; suggested_qty: number; last_cost_cents: number | null; from_supplier: boolean }

interface PoHist {
  ordered_at: string; ordered_by: string | null; expected_date: string | null; closed_at: string | null;
  receipts: { id: string; received_at: string; received_by: string | null; delivery_note: string | null; outcome: "closed" | "kept_open" | null; reason: string | null;
    lines: { name: string; sell_by: SellBy; qty: number; batch: string; cost_cents: number }[] }[];
}

// Ordered, expected and received dates, who received it, the delivery notes and what is still outstanding.
function PoHistory({ po, h, lines }: { po: PurchaseOrder; h: PoHist; lines: PoLine[] }) {
  const last = h.receipts[0];
  const done = po.status === "received";
  const missing = lines.filter((l) => Number(l.qty) - Number(l.received_qty) > 0.0001);
  const day = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("en-ZA", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "–");
  return (
    <div className="card po-history">
      <div className="card-head"><div><h3>Delivery details</h3><p>{done ? "This order is complete." : po.status === "part_received" ? "Part of this order has arrived." : "Nothing has arrived yet."}</p></div></div>
      <div className="two-up po-facts">
        <div><small>Ordered</small><b>{fmtDay(h.ordered_at)}</b>{h.ordered_by && <span className="small muted">by {h.ordered_by}</span>}</div>
        <div><small>Expected</small><b>{h.expected_date ? fmtDay(h.expected_date) : "–"}</b></div>
        <div><small>{done ? "Received" : "Last received"}</small><b>{last ? day(last.received_at) : "–"}</b></div>
        <div><small>Received by</small><b>{last?.received_by ?? "–"}</b></div>
      </div>
      {!done && missing.length > 0 && h.receipts.length > 0 && (
        <div className="po-note"><Icon name="alert" size={16} /> Still outstanding: {missing.map((l) => `${qtyText(Number(l.qty) - Number(l.received_qty), l.products?.sell_by ?? "unit")} ${l.products?.name}`).join(", ")}.
          {h.receipts.find((r) => r.outcome === "kept_open") && <> Kept open because: <b>{h.receipts.find((r) => r.outcome === "kept_open")!.reason}</b></>}</div>
      )}
      {done && missing.length > 0 && <div className="po-note"><Icon name="alert" size={16} /> Closed short: {missing.map((l) => `${qtyText(Number(l.qty) - Number(l.received_qty), l.products?.sell_by ?? "unit")} ${l.products?.name}`).join(", ")} never arrived.</div>}
      {h.receipts.length === 0 ? <p className="muted small">No deliveries yet.</p> : (
        <ul className="po-receipts">
          {h.receipts.map((r) => (
            <li key={r.id}>
              <div className="row-between"><b>{day(r.received_at)}</b><span className="small muted">received by {r.received_by ?? "–"}</span></div>
              <ul className="small">{r.lines.map((l, i) => <li key={i}>{qtyText(Number(l.qty), l.sell_by)} {l.name} · batch {l.batch} · {money(l.cost_cents)} {per(l.sell_by)}</li>)}</ul>
              {r.delivery_note && <p className="small" style={{ margin: "4px 0 0" }}><b>Delivery note:</b> {r.delivery_note}</p>}
              {r.outcome === "kept_open" && <p className="small muted" style={{ margin: "4px 0 0" }}>Order kept open: {r.reason}</p>}
              {r.outcome === "closed" && <p className="small muted" style={{ margin: "4px 0 0" }}>Order closed with this delivery.</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const rand = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));
const qtyText = (n: number, sellBy: SellBy) => (sellBy === "gram" ? qty(n, sellBy) : `${qty(n, sellBy)} unit${Number(n) === 1 ? "" : "s"}`);

export default function OrderPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const { shops, shopId: chosenShop } = useShopChoice();
  const [po, setPo] = useState<PurchaseOrder | null>(null);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [supplierId, setSupplierId] = useState(params.get("supplier") ?? "");
  const [expected, setExpected] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<EditLine[]>([]);
  const [sugg, setSugg] = useState<Suggestion[]>([]);
  const [picking, setPicking] = useState(false);
  const [receiving, setReceiving] = useState(false);
  const [hist, setHist] = useState<PoHist | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [mo, setMo] = useState<MarketOrder | null>(null);

  const shopId = po?.shop_id ?? chosenShop;
  const shop = shops.find((s) => s.id === shopId);
  const editing = !id || po?.status === "draft";
  const supplier = suppliers.find((s) => s.id === supplierId) ?? null;
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(""), 3500); };

  const load = useCallback(async () => {
    const { data: sup } = await supabase.from("suppliers").select("*").order("name");
    setSuppliers((sup ?? []) as Supplier[]);
    if (!id) return;
    const { data, error: err } = await supabase.from("purchase_orders")
      .select("*, suppliers(name, contact_name, phone, email), purchase_order_lines(id, product_id, qty, cost_cents, received_qty, products(name, sell_by))")
      .eq("id", id).maybeSingle();
    if (err || !data) return setError(err ? friendlyError(err) : "Order not found");
    const o = data as PurchaseOrder;
    if (o.market_supplier_id) {
      const { data: m } = await supabase.rpc("market_order", { p_po_id: o.id });
      setMo((m as MarketOrder | null) ?? null);
    }
    if (o.status !== "draft") {
      const { data: h } = await supabase.rpc("po_history", { p_po_id: o.id });
      setHist((h as PoHist | null) ?? null);
    } else setHist(null);
    setPo(o); setSupplierId(o.supplier_id); setExpected(o.expected_date ?? ""); setNote(o.note ?? "");
    setLines((o.purchase_order_lines ?? []).map((l) => ({ product_id: l.product_id, name: l.products?.name ?? "", sell_by: l.products?.sell_by ?? "unit", qty: String(Number(l.qty)), cost: rand(l.cost_cents) })));
  }, [id]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  useEffect(() => {
    if (!token || !editing || !shopId || !supplierId) { setSugg([]); return; }
    void supabase.rpc("po_suggestions", { p_shop_id: shopId, p_supplier_id: supplierId }).then(({ data }) => setSugg((data ?? []) as Suggestion[]));
  }, [token, editing, shopId, supplierId]);

  const total = useMemo(() => lines.reduce((s, l) => s + qtyCents(Number(l.qty.replace(",", ".") || 0), toCents(l.cost || "0")), 0), [lines]);
  const inOrder = new Set(lines.map((l) => l.product_id));
  const openSugg = sugg.filter((s) => !inOrder.has(s.product_id));

  function addLine(l: EditLine) { setLines((cur) => (cur.some((x) => x.product_id === l.product_id) ? cur : [...cur, l])); }
  const fromSugg = (s: Suggestion): EditLine => ({ product_id: s.product_id, name: s.name, sell_by: s.sell_by, qty: String(Number(s.suggested_qty)), cost: rand(s.last_cost_cents) });

  async function save(send: boolean) {
    if (busy) return;
    setError("");
    if (!supplierId) return setError("Choose a supplier");
    if (lines.length === 0) return setError("Add at least one product");
    const bad = lines.find((l) => !(Number(l.qty.replace(",", ".")) > 0) || l.cost === "" || toCents(l.cost) < 0 || Number.isNaN(toCents(l.cost)));
    if (bad) return setError(`Enter the quantity and cost price of ${bad.name}`);
    setBusy(true);
    try {
      const { data, error: err } = await supabase.rpc("save_po", {
        p_id: po?.id ?? null, p_shop_id: shopId, p_supplier_id: supplierId, p_note: note, p_expected: expected || null,
        p_lines: lines.map((l) => ({ product_id: l.product_id, qty: Number(l.qty.replace(",", ".")), cost_cents: toCents(l.cost) })),
      });
      if (err) return setError(friendlyError(err));
      const saved = data as PurchaseOrder;
      if (send) {
        const { error: e2 } = await supabase.rpc("set_po_status", { p_id: saved.id, p_action: "send" });
        if (e2) return setError(friendlyError(e2));
      }
      if (!id) nav(`/orders/${saved.id}`, { replace: true }); else await load();
      flash(send ? `${saved.po_no} marked as sent. Share it with ${supplier?.name ?? "the supplier"} below.` : `${saved.po_no} saved as a draft`);
    } finally { setBusy(false); }
  }

  async function act(action: "cancel" | "close") {
    if (!po || busy) return;
    const ask = action === "cancel" ? `Cancel ${po.po_no}? Nothing has been received on it.` : `Close ${po.po_no} as delivered short? What is still missing will no longer be expected.`;
    if (!window.confirm(ask)) return;
    setBusy(true);
    const { error: err } = await supabase.rpc("set_po_status", { p_id: po.id, p_action: action });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    flash(action === "cancel" ? "Order cancelled" : "Order closed"); void load();
  }

  const market = !!po?.market_supplier_id;
  const ms = mo?.market_status ?? po?.market_status ?? null;
  const [label, tone] = market && ms && po?.status !== "received" && po?.status !== "part_received" ? MARKET_STATUS[ms] : PO_STATUS[po?.status ?? "draft"];
  // A market order is received once the supplier accepted it; the shop can only cancel before that.
  const marketReady = !market || ms === "accepted" || ms === "dispatched" || ms === "delivered";
  const canCancel = po && (po.status === "draft" || po.status === "sent") && (!market || ms === "placed");
  const poLines = po?.purchase_order_lines ?? [];
  const share = po ? shareText(po, shop?.name ?? "", poLines.map((l) => ({ name: l.products?.name ?? "", qty: qtyText(Number(l.qty), l.products?.sell_by ?? "unit") }))) : "";
  const wa = `https://wa.me/${waNumber(po?.suppliers?.phone)}?text=${encodeURIComponent(share)}`;
  const mail = `mailto:${po?.suppliers?.email ?? ""}?subject=${encodeURIComponent(`Purchase order ${po?.po_no ?? ""} · ${shop?.name ?? ""}`)}&body=${encodeURIComponent(share)}`;
  const firstOpen = (po?.status === "sent" || po?.status === "part_received") && marketReady ? poLines.find((l) => Number(l.qty) - Number(l.received_qty) > 0) ?? null : null;
  const [reqMsg, setReqMsg] = useState("");
  const sendRequest = async () => {
    if (!po) return;
    setReqMsg("Sending…");
    try {
      const r = await callFunction("po-send", { po_id: po.id });
      setReqMsg(r.sent ? "Request emailed to the supplier." : String(r.error ?? "Not sent."));
    } catch (e) { setReqMsg((e as Error).message); }
    void load();
  };
  const received = poLines.reduce((s, l) => s + qtyCents(Number(l.received_qty), Number(l.cost_cents)), 0);

  return (
    <>
      <div className="ph">
        <div>
          <Link to="/orders" className="po-back"><Icon name="chev" size={16} /> Purchase orders</Link>
          <h1>{po ? po.po_no : "New purchase order"} {po && <span className={`pill ${tone}`} style={{ verticalAlign: "middle", marginLeft: 8 }}>{label}</span>}</h1>
          <p>{shop?.name ?? ""}{po?.sent_at ? ` · sent ${fmtDay(po.sent_at)}` : po ? ` · started ${fmtDay(po.created_at)}` : " · add products, then send it to your supplier"}</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {editing && <>
            <button className="btn" disabled={busy} onClick={() => void save(false)}>Save draft</button>
            <button className="btn primary" disabled={busy} onClick={() => void save(true)}><Icon name="truck" size={18} /> Save &amp; send</button>
          </>}
          {firstOpen && <button className="btn primary" onClick={() => setReceiving(true)}><Icon name="truck" size={18} /> Receive delivery</button>}
          {po && po.status !== "draft" && po.status !== "cancelled" && <button className="btn" onClick={() => printDoc()}><Icon name="invoice" size={18} /> Print / PDF</button>}
          {canCancel && <button className="btn ghost" disabled={busy} onClick={() => void act("cancel")}>Cancel order</button>}
          {po?.status === "part_received" && <button className="btn" disabled={busy} onClick={() => void act("close")}>Close as short</button>}
        </div>
      </div>

      {error && <div className="error" role="alert">{error}</div>}
      {mo && <MarketSteps order={mo} />}
      {mo && mo.lines.some((l) => l.needs_price) && (
        <div className="mk-needs card">
          <Icon name="alert" size={18} />
          <div><b>Set a selling price before these go on sale</b><p className="small muted">New products from the market are added to your inventory as hidden until you price them.</p>
            <div className="mk-needs-links">{mo.lines.filter((l) => l.needs_price && l.product_id).map((l) => <Link key={l.id} className="btn small" to={`/products/${l.product_id}`}>{l.name} →</Link>)}</div></div>
        </div>
      )}

      <div className="inv-wrap">
        <div className="inv-card">
          {editing ? (
            <>
              <div className="inv-head pol-grid" aria-hidden><span>Product</span><span className="r">Quantity</span><span className="r">Cost price</span><span className="r">Line total</span><span /></div>
              {lines.length === 0 && <div className="inv-foot">No products yet. Add them from the low-stock suggestions, or pick any product.</div>}
              {lines.map((l, i) => (
                <div key={l.product_id} className="inv-row pol-grid po-edit">
                  <span className="nm"><b>{l.name}</b><small>{l.sell_by === "gram" ? "Ordered in grams" : "Ordered in units"}</small></span>
                  <span className="r"><input className="input" inputMode="decimal" aria-label={`Quantity of ${l.name}`} value={l.qty}
                    onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))} /><i>{l.sell_by === "gram" ? "g" : "units"}</i></span>
                  <span className="r"><i>R</i><input className="input" inputMode="decimal" aria-label={`Cost price of ${l.name}`} value={l.cost} placeholder="0.00"
                    onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, cost: e.target.value } : x)))} /><i>{per(l.sell_by)}</i></span>
                  <span className="r oh">{money(qtyCents(Number(l.qty.replace(",", ".") || 0), toCents(l.cost || "0")) || 0)}</span>
                  <button type="button" className="po-x" aria-label={`Remove ${l.name}`} onClick={() => setLines(lines.filter((_, j) => j !== i))}>×</button>
                </div>
              ))}
              <div className="po-foot">
                <button className="btn small" onClick={() => setPicking(true)}><Icon name="plus" size={16} /> Add product</button>
                <span>Order total <b>{money(total || 0)}</b></span>
              </div>
            </>
          ) : (
            <>
              <div className="inv-head polr-grid" aria-hidden><span>Product</span><span className="r">Ordered</span><span className="r">Received</span><span className="r">Cost</span><span className="r">Total</span><span /></div>
              {poLines.map((l) => {
                const sb = l.products?.sell_by ?? "unit";
                const left = Number(l.qty) - Number(l.received_qty);
                const canReceive = (po?.status === "sent" || po?.status === "part_received") && marketReady;
                return (
                  <div key={l.id} className="inv-row polr-grid po-edit">
                    <span className="nm"><b>{l.products?.name}</b><small>{left > 0 && Number(l.received_qty) > 0 ? `${qtyText(left, sb)} still to come` : left <= 0 ? "All in" : ""}</small></span>
                    <span className="r cv">{qtyText(Number(l.qty), sb)}</span>
                    <span className="r"><span className={`pill ${left <= 0 ? "ok" : Number(l.received_qty) > 0 ? "warn" : "grey"}`}>{qtyText(Number(l.received_qty), sb)}</span></span>
                    <span className="r cv">{money(l.cost_cents)} {per(sb)}</span>
                    <span className="r oh">{money(lineTotal(l))}</span>
                    <span className="r">{canReceive && left > 0 && <button className="btn small primary" onClick={() => setReceiving(true)}>Receive</button>}</span>
                  </div>
                );
              })}
              <div className="po-foot"><span>Received so far <b>{money(received)}</b></span><span>Order total <b>{money(poTotal(poLines))}</b></span></div>
            </>
          )}
        </div>

        <aside className="ipanel po-side">
          {editing ? (
            <>
              <div className="field"><label htmlFor="ps">Supplier</label>
                <select id="ps" className="input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                  <option value="">Choose a supplier…</option>
                  {suppliers.filter((s) => !s.archived_at || s.id === supplierId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                {suppliers.length === 0 && <small className="muted">No suppliers yet. <Link to="/suppliers">Add one</Link> first.</small>}
              </div>
              <div className="two-f">
                <div className="field"><label htmlFor="pe">Needed by</label><input id="pe" className="input" type="date" value={expected} onChange={(e) => setExpected(e.target.value)} /></div>
              </div>
              <div className="field"><label htmlFor="pn">Note to supplier</label><textarea id="pn" className="input" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Delivery times, packaging…" /></div>
              <div>
                <div className="po-sh"><h4>Low stock</h4>{openSugg.length > 1 && <button className="btn small ghost" onClick={() => openSugg.forEach((s) => addLine(fromSugg(s)))}>Add all</button>}</div>
                {!supplierId ? <p className="muted small">Choose a supplier to see what is running low.</p>
                  : openSugg.length === 0 ? <p className="muted small">Nothing else is at or below its reorder level.</p> : (
                  <ul className="batches">
                    {openSugg.slice(0, 8).map((s) => (
                      <li key={s.product_id}>
                        <span><b>{s.name}</b><br /><small className="muted">{qty(Number(s.on_hand), s.sell_by)} left · reorder at {qty(Number(s.low_stock_at), s.sell_by)}{s.from_supplier ? "" : " · not bought here before"}</small></span>
                        <button className="btn small" onClick={() => addLine(fromSugg(s))}>+ {qty(Number(s.suggested_qty), s.sell_by)}</button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          ) : po && mo ? (
            <MarketSide po={po} mo={mo} onChange={setMo} />
          ) : po && (
            <>
              <div>
                <small className="muted">Supplier</small>
                <h2 style={{ marginTop: 2 }}><Link to={`/suppliers/${po.supplier_id}`}>{po.suppliers?.name}</Link></h2>
                <div className="sub">{[po.suppliers?.contact_name, po.suppliers?.phone, po.suppliers?.email].filter(Boolean).join(" · ") || "No contact details"}</div>
              </div>
              <div className="two">
                <div><small>Needed by</small><b>{po.expected_date ? fmtDay(po.expected_date) : "–"}</b></div>
                <div><small>Lines</small><b>{poLines.length}</b></div>
              </div>
              {po.note && <p className="small" style={{ margin: 0 }}><b>Note:</b> {po.note}</p>}
              {(po.status === "sent" || po.status === "part_received") && (
                <div className="po-share">
                  <h4>Send it to the supplier</h4>
                  {!market && (
                    <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
                      {po.request_status === "sent" ? <span className="pill ok">Request emailed{po.request_sent_at ? ` ${fmtDay(po.request_sent_at)}` : ""}</span> : <span className="pill warn nosend">Request not sent</span>}
                      {po.request_status !== "sent" && <button className="btn small" onClick={() => void sendRequest()}>Email request</button>}
                    </div>
                  )}
                  {reqMsg && <small className="muted" role="status">{reqMsg}</small>}
                  <a className="btn wa" href={wa} target="_blank" rel="noreferrer"><Icon name="arrowup" size={18} /> WhatsApp</a>
                  <a className={`btn ${po.suppliers?.email ? "" : "disabled"}`} href={po.suppliers?.email ? mail : undefined} aria-disabled={!po.suppliers?.email}><Icon name="invoice" size={18} /> Email{po.suppliers?.email ? "" : " (no address)"}</a>
                  <button className="btn" onClick={() => printDoc()}><Icon name="receipt" size={18} /> Print or save as PDF</button>
                  <small className="muted">When the delivery arrives, tap <b>Receive</b> on each line. Batch, cost and expiry go straight into stock.</small>
                </div>
              )}
            </>
          )}
        </aside>
      </div>

      {po && po.status !== "draft" && hist && <PoHistory po={po} h={hist} lines={poLines} />}
      {mo && <MarketThread order={mo} side="shop" onChange={setMo} />}
      {po && po.status !== "draft" && <PrintablePo po={po} shopName={shop?.name ?? ""} shopAddress={shop?.address ?? null} shopVat={shop?.vat_number ?? null} legal={shop?.legal_name ?? null} />}
      {picking && <PickProduct shopId={shopId} title="Add to order" onClose={() => setPicking(false)}
        onPick={(p) => { setPicking(false); const s = sugg.find((x) => x.product_id === p.id); addLine(s ? fromSugg(s) : { product_id: p.id, name: p.name, sell_by: p.sell_by, qty: "", cost: "" }); }} />}
      {receiving && po && <ReceiveDelivery shopId={po.shop_id} poId={po.id} onClose={() => setReceiving(false)} onDone={(m) => { setReceiving(false); flash(m); void load(); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

// The market side panel: supplier, delivery, waybill and (after delivery) a rating.
function MarketSide({ po, mo, onChange }: { po: PurchaseOrder; mo: MarketOrder; onChange: (o: MarketOrder) => void }) {
  const s = mo.supplier;
  const arrived = po.status === "received" || po.status === "part_received";
  const [rate, setRate] = useState({ stars: mo.rating?.stars ?? 0, comment: mo.rating?.comment ?? "" });
  const [editing, setEditing] = useState(!mo.rating);
  const [error, setError] = useState("");
  async function submit(e: FormEvent) {
    e.preventDefault();
    const { data, error: err } = await supabase.rpc("market_rate", { p_po_id: po.id, p: { stars: rate.stars, comment: rate.comment } });
    if (err) return setError(friendlyError(err));
    onChange(data as MarketOrder); setEditing(false);
  }
  return (
    <>
      <div>
        <small className="muted">KingFisher Market supplier</small>
        <h2 style={{ marginTop: 2 }}><Link to={`/market/s/${s.id}`}>{s.trading_name}</Link>{s.verified && <span className="mk-verified sm"><Icon name="verified" size={14} /></span>}</h2>
        <div className="sub">{[s.contact_name, s.phone, s.email].filter(Boolean).join(" · ")}</div>
      </div>
      <div className="two">
        <div><small>Ordered</small><b>{fmtDay(mo.created_at)}</b></div>
        <div><small>Lines</small><b>{mo.lines.length}</b></div>
      </div>
      {mo.waybill && <div className="mk-waybill"><small>Waybill / tracking</small><b>{mo.waybill}</b></div>}
      {mo.supplier_note && <p className="small" style={{ margin: 0 }}><b>From {s.trading_name}:</b> {mo.supplier_note}</p>}
      {po.note && <p className="small" style={{ margin: 0 }}><b>Your note:</b> {po.note}</p>}
      {mo.market_status === "placed" && <p className="small muted">Waiting for {s.trading_name} to accept. You can still cancel until they do.</p>}
      {(mo.market_status === "accepted" || mo.market_status === "dispatched") && !arrived && <p className="small muted">When the delivery arrives, tap <b>Receive</b> on each line. It goes straight into stock.</p>}
      {s.payment_terms && <p className="small muted" style={{ margin: 0 }}>Payment: {s.payment_terms}</p>}
      {arrived && (
        <div className="mk-rate">
          <h4>Rate {s.trading_name}</h4>
          {!editing && mo.rating ? (
            <div><b className="mk-stars">{stars(mo.rating.stars)}</b>{mo.rating.comment && <p className="small">“{mo.rating.comment}”</p>}<button className="btn small ghost" onClick={() => setEditing(true)}>Change</button></div>
          ) : (
            <form onSubmit={(e) => void submit(e)}>
              <div className="mk-star-pick" role="radiogroup" aria-label="Stars">
                {[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} role="radio" aria-checked={rate.stars === n} className={n <= rate.stars ? "on" : ""} onClick={() => setRate({ ...rate, stars: n })} aria-label={`${n} star${n === 1 ? "" : "s"}`}>★</button>)}
              </div>
              <textarea className="input" rows={2} maxLength={500} value={rate.comment} onChange={(e) => setRate({ ...rate, comment: e.target.value })} placeholder="Quality, accuracy, delivery… (other shops see this, not your name)" />
              {error && <div className="error" role="alert">{error}</div>}
              <button className="btn small primary" disabled={!rate.stars}>Save rating</button>
            </form>
          )}
        </div>
      )}
    </>
  );
}

// Branded A4 order. Hidden on screen; printDoc() shows only this.
function PrintablePo({ po, shopName, shopAddress, shopVat, legal }: { po: PurchaseOrder; shopName: string; shopAddress: string | null; shopVat: string | null; legal: string | null }) {
  const lines = po.purchase_order_lines ?? [];
  return (
    <div id="print-po" aria-hidden>
      <div className="pp-head">
        <img src="/brand/kingfisher-logo-on-light.webp" alt="KingFisher CannaPOS" />
        <div className="pp-title"><small>PURCHASE ORDER</small><b>{po.po_no}</b><span>{fmtDay(po.sent_at ?? po.created_at)}</span></div>
      </div>
      <div className="pp-parties">
        <div><small>FROM</small><b>{legal || shopName}</b>{legal && <span>{shopName}</span>}{shopAddress && <span>{shopAddress}</span>}{shopVat && <span>VAT {shopVat}</span>}</div>
        <div><small>TO</small><b>{po.suppliers?.name}</b>{po.suppliers?.contact_name && <span>{po.suppliers.contact_name}</span>}{po.suppliers?.phone && <span>{po.suppliers.phone}</span>}{po.suppliers?.email && <span>{po.suppliers.email}</span>}</div>
        <div><small>NEEDED BY</small><b>{po.expected_date ? fmtDay(po.expected_date) : "As soon as possible"}</b></div>
      </div>
      <div className="st-scroll"><table>
        <thead><tr><th>#</th><th>Product</th><th className="r">Quantity</th><th className="r">Cost price</th><th className="r">Total</th></tr></thead>
        <tbody>
          {lines.map((l, i) => {
            const sb = l.products?.sell_by ?? "unit";
            return <tr key={l.id}><td>{i + 1}</td><td>{l.products?.name}</td><td className="r">{qtyText(Number(l.qty), sb)}</td><td className="r">{money(l.cost_cents)} {per(sb)}</td><td className="r">{money(lineTotal(l))}</td></tr>;
          })}
        </tbody>
        <tfoot><tr><td colSpan={4} className="r">Order total</td><td className="r">{money(poTotal(lines))}</td></tr></tfoot>
      </table></div>
      {po.note && <p className="pp-note"><b>Note:</b> {po.note}</p>}
      <div className="pp-foot">Please quote <b>{po.po_no}</b> on your delivery note and invoice. · Made with CannaPOS · KingFisher Retail Solutions</div>
    </div>
  );
}

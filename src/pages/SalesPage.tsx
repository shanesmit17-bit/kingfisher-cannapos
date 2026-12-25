import { rpcOnce } from "../lib/once";
import { useSearchParams } from "react-router-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { getTill } from "../lib/device";
import { money, useShopChoice } from "../lib/products";
import { newRef, METHOD_LABEL, SHOP_TZ, addDaysYmd, fmtTime, grams, isYmd, shopDayStart, shopYmd, type PayMethod, type Receipt, refundCents, returnQty } from "../lib/checkout";
import { PrintableReceipt, ReceiptSlip, printReceipt } from "../components/Receipt";

interface SaleRow { id: string; sale_no: string; created_at: string; total_cents: number; status: "completed" | "voided"; staff_id: string; member_id: string | null; till_id: string; offline_at: string | null; offline_flags: string[] | null; tills: { name: string } | null; members: { member_no: string; first_name: string; last_name: string } | null; sale_payments: { method: PayMethod; amount_cents: number }[]; sale_lines: { id: string }[] }
// Why an offline sale needs a manager's eye (the sale is recorded either way: it already happened at the counter).
const FLAG_LABEL: Record<string, string> = {
  stock_short: "sold more than the system had: count the stock",
  over_limit: "member went over a limit",
  price_changed: "price changed while offline: sold at the old price",
  after_cash_up: "sent after the till was cashed up: its money is in the earlier count",
  product_not_for_sale: "a product was taken off sale while offline",
  member_suspended: "member was suspended", member_pending: "member wasn't approved", member_declined: "member was declined", member_archived: "member was archived",
};
export const flagText = (f: string[] | null | undefined) => (f ?? []).map((x) => FLAG_LABEL[x] ?? x.replace(/_/g, " ")).join("; ");

export default function SalesPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const tz = shops.find((s) => s.id === shopId)?.timezone ?? SHOP_TZ;
  const [params] = useSearchParams();
  const [day, setDay] = useState(() => (isYmd(params.get("day") ?? "") ? params.get("day")! : shopYmd()));
  // The tiles filter the list; other pages can open it filtered (?method=card&till=…&view=voided).
  const [view, setView] = useState<"all" | "completed" | "voided">(() => (params.get("view") === "voided" ? "voided" : params.get("view") === "completed" ? "completed" : "all"));
  const [method, setMethod] = useState(() => params.get("method") ?? "");
  const [tillF, setTillF] = useState(() => params.get("till") ?? "");
  // Opening Sales again from the sidebar or from another tile changes the URL while this page stays mounted: follow it.
  const urlKey = params.toString();
  useEffect(() => {
    setDay(isYmd(params.get("day") ?? "") ? params.get("day")! : shopYmd());
    setView(params.get("view") === "voided" ? "voided" : params.get("view") === "completed" ? "completed" : "all");
    setMethod(params.get("method") ?? "");
    setTillF(params.get("till") ?? "");
    const sh = params.get("shop");
    if (sh && shops.some((s) => s.id === sh)) setShopId(sh);   // the page that sent you here was showing this shop
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlKey]);
  const [loading, setLoading] = useState(false);
  const gen = useRef(0);
  const [rows, setRows] = useState<SaleRow[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [refunded, setRefunded] = useState<Record<string, number>>({});
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Receipt | null>(null);
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");

  const load = useCallback(async () => {
    const mine = ++gen.current; // answers for an earlier shop or day are thrown away
    setOpen(null);
    if (!shopId || !isYmd(day)) { setRows([]); setRefunded({}); return; }
    setLoading(true);
    const from = shopDayStart(day, tz).toISOString(), to = shopDayStart(addDaysYmd(day, 1), tz).toISOString();
    // Every sale of the day, a page at a time, so nothing is cut off on a busy day.
    const all: SaleRow[] = [];
    let err: unknown = null;
    for (let page = 0; page < 50; page++) {
      const r = await supabase.from("sales").select("id,sale_no,created_at,total_cents,status,staff_id,member_id,till_id,offline_at,offline_flags,tills(name),members(member_no,first_name,last_name),sale_payments(method,amount_cents),sale_lines(id)").eq("shop_id", shopId)
        .gte("created_at", from).lt("created_at", to).order("created_at", { ascending: false }).range(page * 1000, page * 1000 + 999);
      if (r.error) { err = r.error; break; }
      all.push(...((r.data ?? []) as unknown as SaleRow[]));
      if ((r.data ?? []).length < 1000) break;
    }
    const [st, r] = await Promise.all([
      supabase.from("staff").select("id,full_name"),
      // Refunds made on this day (for the day's takings), same window as the sales.
      supabase.from("refunds").select("sale_id,amount_cents").eq("shop_id", shopId).gte("created_at", from).lt("created_at", to),
    ]);
    if (mine !== gen.current) return;
    setLoading(false);
    setError(err || r.error ? friendlyError(err ?? r.error) : "");
    setRows(all);
    setNames(Object.fromEntries(((st.data ?? []) as { id: string; full_name: string }[]).map((x) => [x.id, x.full_name])));
    const rf: Record<string, number> = {};
    for (const x of (r.data ?? []) as { sale_id: string; amount_cents: number }[]) rf[x.sale_id] = (rf[x.sale_id] ?? 0) + Number(x.amount_cents);
    setRefunded(rf);
  }, [shopId, day, tz]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const openSale = async (id: string) => {
    const { data, error: err } = await supabase.rpc("sale_receipt", { p_sale_id: id });
    if (err) return setError(friendlyError(err));
    setOpen(data as Receipt);
  };
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(""), 3500); };

  const t = q.trim().toLowerCase();
  const shown = rows.filter((r) => (!t || r.sale_no.toLowerCase().includes(t) || (names[r.staff_id] ?? "").toLowerCase().includes(t))
    && (view === "all" || r.status === view) && (!method || (r.sale_payments ?? []).some((x) => x.method === method)) && (!tillF || r.till_id === tillF));
  const done = rows.filter((r) => r.status === "completed");
  const takings = done.reduce((s, r) => s + Number(r.total_cents), 0) - Object.values(refunded).reduce((a, b) => a + b, 0);

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS Checkout</div>
          <h1 style={{ marginTop: 8 }}>Sales</h1>
          <p className="muted" style={{ marginTop: 6 }}>Every sale with its receipt. Reprint, void or refund from here. A reason is always recorded.</p>
        </div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          {canSwitch && (
            <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          )}
          <input className="input" type="date" style={{ width: "auto", minHeight: 44 }} value={day} max={shopYmd()} onChange={(e) => setDay(e.target.value)} aria-label="Day" />
        </div>
      </div>

      <div className="grid tiles">
        <button className={`card tile ${view === "completed" ? "on" : ""}`} onClick={() => { setView(view === "completed" ? "all" : "completed"); setMethod(""); }}><div className="small muted">Sales</div><div className="figure">{done.length}</div></button>
        <button className={`card tile ${view === "all" && !method && !tillF ? "on" : ""}`} onClick={() => { setView("all"); setMethod(""); setTillF(""); }}><div className="small muted">Takings less refunds made this day</div><div className="figure">{money(takings)}</div></button>
        <button className={`card tile ${view === "voided" ? "on" : ""}`} onClick={() => { setView(view === "voided" ? "all" : "voided"); setMethod(""); }}><div className="small muted">Voided</div><div className="figure">{rows.length - done.length}</div></button>
      </div>
      {(method || tillF || view !== "all") && (
        <div className="row small" style={{ gap: 8, flexWrap: "wrap" }}>
          <span className="muted">Showing:</span>
          {view !== "all" && <span className="badge">{view === "voided" ? "Voided sales" : "Completed sales"}</span>}
          {method && <span className="badge">Paid with {METHOD_LABEL[method as PayMethod] ?? method}</span>}
          {tillF && <span className="badge">One till</span>}
          <button className="linkbtn" onClick={() => { setView("all"); setMethod(""); setTillF(""); }}>Show all</button>
        </div>
      )}

      <div className="searchbar">
        <svg viewBox="0 0 24 24" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input className="input" type="search" placeholder="Sale number or budtender" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find sale" />
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <div className="card table-wrap">
        {!isYmd(day) ? <div className="empty">Choose a day.</div> : shown.length === 0 ? <div className="empty"><img src="/brand/kingfisher-mark-hd.webp" alt="" />{loading ? "Loading…" : "No sales on this day yet."}</div> : (
          <table className="clickable">
            <thead><tr><th>Time</th><th>Sale</th><th>Member</th><th>Served by</th><th>Till</th><th>Items</th><th>Paid by</th><th>Total</th><th>Status</th></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.id} style={loading ? { opacity: .5, pointerEvents: "none" } : undefined} onClick={() => void openSale(r.id)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") void openSale(r.id); }}>
                  <td className="mono muted">{fmtTime(r.offline_at ?? r.created_at)}</td>
                  <td className="mono">{r.sale_no}{r.offline_at && <span className={`badge ${r.offline_flags ? "warn" : ""}`} title={flagText(r.offline_flags) || "Sold during an outage"} style={{ marginLeft: 6 }}>Offline{r.offline_flags ? " · check" : ""}</span>}</td>
                  <td>{r.members ? <>{r.members.first_name} {r.members.last_name}<div className="small muted mono">{r.members.member_no}</div></> : <span className="muted">–</span>}</td>
                  <td>{names[r.staff_id] ?? "–"}</td>
                  <td>{r.tills?.name ?? "–"}</td>
                  <td className="mono">{r.sale_lines?.length ?? 0}</td>
                  <td className="small">{[...new Set((r.sale_payments ?? []).map((x) => METHOD_LABEL[x.method] ?? x.method))].join(" + ") || "–"}</td>
                  <td className="mono"><b>{money(Number(r.total_cents))}</b></td>
                  <td>{r.status === "voided" ? <span className="badge danger">Voided</span> : refunded[r.id] ? <span className="badge warn">Refund {money(refunded[r.id]!)}</span> : <span className="badge ok">Paid</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {open && <SaleDialog r={open} onClose={() => setOpen(null)} onChanged={(msg) => { flash(msg); void load(); void openSale(open.id); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function SaleDialog({ r, onClose, onChanged }: { r: Receipt; onClose: () => void; onChanged: (msg: string) => void }) {
  const { state } = useAuth();
  const lead = state.status === "ready" && state.staff.role !== "budtender";
  // Money goes back the way it came in. Only a manager or owner can pick another way (the server checks this too).
  const paidBy = [...new Set(r.payments.map((p) => p.method))];
  const [mode, setMode] = useState<"view" | "void" | "refund">("view");
  const [form, setForm] = useState(newRef); // a new one each time the refund form opens
  const [reason, setReason] = useState("");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [restock, setRestock] = useState(true);
  const [method, setMethod] = useState<PayMethod>(r.payments[0]?.method ?? "cash");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const till = getTill();
  // What can still come back, worked out in whole milligrams so 0.4 − 0.1 is exactly 0.3.
  const left = (l: Receipt["lines"][number]) => (Math.round(Number(l.qty) * 1000) - Math.round(Number(l.refunded_qty) * 1000)) / 1000;
  const anyLeft = r.lines.some((l) => left(l) > 0);
  const refundTotal = r.lines.reduce((s, l) => {
    const n = returnQty(qty[l.id]);
    return s + (n > 0 && n <= left(l) ? refundCents(l, n) : 0);
  }, 0);

  async function doVoid() {
    setBusy(true); setError("");
    const { error: err } = await supabase.rpc("void_sale", { p_sale_id: r.id, p_reason: reason });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setMode("view"); onChanged(`Sale ${r.sale_no} voided. Stock is back on the shelf.`);
  }
  async function doRefund() {
    if (!till) return setError("Refunds are done on a till, so the cash drawer balances.");
    const lines = r.lines.map((l) => ({ sale_line_id: l.id, qty: returnQty(qty[l.id]), restock })).filter((l) => l.qty > 0);
    setBusy(true); setError("");
    const { data, error: err } = await rpcOnce(form, "refund_sale", { p_sale_id: r.id, p_till_id: till.tillId, p_lines: lines, p_method: method, p_reason: reason });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setMode("view"); setQty({}); setReason(""); onChanged(`Refund of ${money(Number((data as { amount_cents: number } | null)?.amount_cents ?? refundTotal))} recorded.`);
  }

  return (
    <div className="modal" role="dialog" aria-modal aria-label={`Sale ${r.sale_no}`}>
      <div className="modal-card sale-card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">Sale</div><h2 className="mono" style={{ marginTop: 6, fontSize: 20 }}>{r.sale_no}</h2></div>
          <button className="btn ghost small" onClick={onClose}>Close</button>
        </div>

        {mode === "view" && (
          <>
            {r.offline_flags && r.offline_flags.length > 0 && <div className="notice small">Sold offline. Please check: {flagText(r.offline_flags)}.</div>}
            <div className="slip-preview"><ReceiptSlip r={r} /></div>
            <div className="row" style={{ flexWrap: "wrap", justifyContent: "flex-end" }}>
              <button className="btn" onClick={printReceipt}>Reprint</button>
              {r.status === "completed" && anyLeft && <button className="btn" onClick={() => { setReason(""); setForm(newRef()); setMode("refund"); }}>Refund items</button>}
              {r.status === "completed" && r.refunds.length === 0 && <button className="btn danger" onClick={() => { setReason(""); setMode("void"); }}>Void sale</button>}
            </div>
          </>
        )}

        {mode === "void" && (
          <>
            <p>Voiding cancels the whole sale and puts all stock back. Use it for mistakes on the same day, before the till is cashed up.</p>
            <div className="field"><label htmlFor="vr">Reason</label><input id="vr" className="input" autoFocus placeholder="e.g. Rang up the wrong product" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setMode("view")}>Back</button>
              <button className="btn danger" disabled={busy || reason.trim().length < 3} onClick={() => void doVoid()}>{busy ? "Voiding…" : `Void ${money(Number(r.total_cents))}`}</button>
            </div>
          </>
        )}

        {mode === "refund" && (
          <>
            <p className="small muted">Enter how much is coming back for each item.</p>
            <ul className="cart">
              {r.lines.map((l) => (
                <li key={l.id}>
                  <div className="cart-top"><b>{l.name}</b><span className="small muted mono">Batch {l.batch_code}</span></div>
                  <div className="cart-bottom">
                    <span className="small muted">{left(l) > 0 ? `Can return ${l.sell_by === "gram" ? grams(left(l)) : left(l)}` : "Already returned"}</span>
                    {left(l) > 0 && (
                      <span className="row" style={{ gap: 6 }}>
                        <input className="input mono" style={{ width: 96, minHeight: 40 }} inputMode="decimal" placeholder="0" value={qty[l.id] ?? ""} onChange={(e) => setQty((c) => ({ ...c, [l.id]: e.target.value }))} aria-label={`Return ${l.name}`} />
                        <button className="btn small" onClick={() => setQty((c) => ({ ...c, [l.id]: String(left(l)) }))}>All</button>
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <label className="check"><input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> Put items back in stock (untick if damaged or opened)</label>
            <div className="segmented" role="radiogroup" aria-label="Refund to">
              {(["cash", "card", "account", "points"] as PayMethod[]).filter((m) => paidBy.includes(m) || ((lead || paidBy.length === 0) && ((m !== "account" && m !== "points") || r.member))).map((m) => <button key={m} role="radio" aria-checked={method === m} onClick={() => setMethod(m)}>{METHOD_LABEL[m]}</button>)}
            </div>
            {!paidBy.includes(method) && paidBy.length > 0 && <div className="notice small">This sale was paid by {paidBy.map((m) => METHOD_LABEL[m].toLowerCase()).join(" and ")}. You are refunding it another way.</div>}
            <div className="field"><label htmlFor="rr">Reason</label><input id="rr" className="input" placeholder="e.g. Member changed their mind" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setMode("view")}>Back</button>
              <button className="btn ember" disabled={busy || refundTotal <= 0 || reason.trim().length < 3} onClick={() => void doRefund()}>{busy ? "Refunding…" : `Refund ${money(refundTotal)}`}</button>
            </div>
          </>
        )}
      </div>
      <PrintableReceipt r={r} copy />
    </div>
  );
}

import { rpcOnce } from "../../lib/once";
import { qtyCents } from "../../lib/checkout";
import { useAuth } from "../../lib/auth";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import Icon from "../../components/Icon";
import { supabase, friendlyError } from "../../lib/supabase";
import { money, useShopChoice } from "../../lib/products";
import { CART_EVENT, fmtQty, getCart, marketPhoto, setCart, snapQty, unitLabel, type CartItem } from "../../lib/market";

interface Placed { po_id: string; po_no: string; supplier: string; total_cents: number }
interface SupplierInfo { min_order_cents: number; trading_name: string }

// One cart for the whole market; placing it makes one purchase order per supplier.
export default function MarketCartPage() {
  const { shops, shopId, setShopId } = useShopChoice();
  const [items, setItems] = useState<CartItem[]>(getCart());
  const [mins, setMins] = useState<Record<string, SupplierInfo>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [placed, setPlaced] = useState<Placed[] | null>(null);
  const { state } = useAuth();
  // The cart outlives this page (also a reload), so for one person it is always the same form.
  const form = `market:${state.status === "ready" ? state.staff.id : ""}`;

  useEffect(() => {
    const on = () => setItems(getCart());
    window.addEventListener(CART_EVENT, on);
    return () => window.removeEventListener(CART_EVENT, on);
  }, []);
  // Each supplier's minimum order (fresh from the market, not from the cart copy).
  const supplierIds = useMemo(() => [...new Set(items.map((i) => i.supplier_id))].sort().join(","), [items]);
  useEffect(() => {
    if (!supplierIds) return;
    let live = true;
    void Promise.all(supplierIds.split(",").map((id) => supabase.rpc("market_supplier", { p_id: id }).then(({ data }) => [id, (data as { supplier?: SupplierInfo } | null)?.supplier] as const)))
      .then((rows) => { if (live) setMins(Object.fromEntries(rows.filter(([, s]) => s).map(([id, s]) => [id, s!]))); });
    return () => { live = false; };
  }, [supplierIds]);

  const groups = useMemo(() => {
    const m = new Map<string, CartItem[]>();
    for (const i of items) m.set(i.supplier_id, [...(m.get(i.supplier_id) ?? []), i]);
    return [...m.entries()].map(([id, list]) => ({ id, name: list[0].supplier, list, total: list.reduce((s, i) => s + qtyCents(i.qty, i.price_cents), 0), min: mins[id]?.min_order_cents ?? 0 }));
  }, [items, mins]);
  const total = groups.reduce((s, g) => s + g.total, 0);
  const short = groups.filter((g) => g.total < g.min);

  const update = (id: string, qty: number | null) => setCart(getCart().flatMap((i) => (i.listing_id !== id ? [i] : qty == null ? [] : [{ ...i, qty }])));
  const step = (i: CartItem, dir: 1 | -1) => update(i.listing_id, Math.max(i.min_qty, snapQty(i.qty + dir * i.step_qty, i.min_qty, i.step_qty)));

  async function place() {
    if (!shopId) return setError("Choose the shop this order is for");
    setBusy(true); setError("");
    const { data, error: err } = await rpcOnce(form, "market_place_order", { p_shop_id: shopId, p_items: items.map((i) => ({ listing_id: i.listing_id, qty: i.qty })), p_note: note.trim() || null });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setCart([]);
    setPlaced(data as Placed[]);
  }

  if (placed) {
    return (
      <div className="mk-done card">
        <img src="/brand/kingfisher-mark-hd.webp" alt="" width={96} />
        <h1>Order{placed.length === 1 ? "" : "s"} placed</h1>
        <p className="muted">Your supplier{placed.length === 1 ? " has" : "s have"} been sent the order. You'll see it move from <b>Accepted</b> to <b>On the way</b>, then receive it straight into stock.</p>
        <ul className="mk-placed">{placed.map((p) => (
          <li key={p.po_id}><Link to={`/orders/${p.po_id}`}><b>{p.po_no}</b><span>{p.supplier}</span><b className="num">{money(p.total_cents)}</b><Icon name="right" size={16} /></Link></li>
        ))}</ul>
        <div className="row" style={{ gap: 8, justifyContent: "center", flexWrap: "wrap" }}><Link className="btn" to="/market">Keep shopping</Link><Link className="btn primary" to="/orders">See purchase orders</Link></div>
      </div>
    );
  }

  return (
    <>
      <div className="ph">
        <div><Link to="/market" className="small muted back">← KingFisher Market</Link><h1>Your cart</h1>
          <p>{items.length ? `${items.length} product${items.length === 1 ? "" : "s"} from ${groups.length} supplier${groups.length === 1 ? "" : "s"}. Each supplier gets their own purchase order.` : "Nothing in your cart yet."}</p></div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      {items.length === 0 ? (
        <div className="card empty-hero"><img src="/brand/kingfisher-mark-hd.webp" alt="" width={84} /><h3>Your cart is empty</h3><p className="muted">Find stock on the market and add it here.</p><Link className="btn primary" to="/market">Browse the market</Link></div>
      ) : (
        <div className="mk-cart">
          <div className="mk-cart-groups">
            {groups.map((g) => (
              <section key={g.id} className="card mk-cart-group">
                <header><Link to={`/market/s/${g.id}`}><Icon name="store" size={17} /><b>{g.name}</b></Link><span className="num">{money(g.total)}</span></header>
                {g.total < g.min && <p className="mk-min"><Icon name="alert" size={15} />{g.name} has a minimum order of {money(g.min)}. Add {money(g.min - g.total)} more.</p>}
                <ul>{g.list.map((i) => (
                  <li key={i.listing_id}>
                    <Link to={`/market/l/${i.listing_id}`} className="mk-cart-photo">{i.photo ? <img src={marketPhoto(i.photo)!} alt="" /> : <Icon name="image" size={22} />}</Link>
                    <div className="mk-cart-name"><Link to={`/market/l/${i.listing_id}`}><b>{i.name}</b></Link><small>{money(i.price_cents)} {i.sell_by === "gram" ? "per gram" : "each"}{i.size_label ? ` · ${i.size_label}` : ""}</small></div>
                    <div className="mk-qty sm">
                      <button onClick={() => step(i, -1)} disabled={i.qty <= i.min_qty} aria-label={`Less ${i.name}`}>−</button>
                      <span>{fmtQty(i.qty, i.sell_by).replace(/ (g|units?)$/, "")} <small>{unitLabel(i)}</small></span>
                      <button onClick={() => step(i, 1)} aria-label={`More ${i.name}`}>+</button>
                    </div>
                    <b className="num mk-cart-line">{money(qtyCents(i.qty, i.price_cents))}</b>
                    <button className="btn ghost sm" onClick={() => update(i.listing_id, null)} aria-label={`Remove ${i.name}`}>✕</button>
                  </li>
                ))}</ul>
              </section>
            ))}
          </div>

          <aside className="card mk-summary">
            <h3>Order summary</h3>
            {shops.length > 1 ? (
              <label className="field">Deliver to
                <select className="input" value={shopId} onChange={(e) => setShopId(e.target.value)}>{shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              </label>
            ) : <p className="small muted">Delivering to <b>{shops[0]?.name ?? "your shop"}</b></p>}
            <label className="field">Note to suppliers <small className="muted">(optional)</small>
              <textarea className="input" rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Deliver before 2 pm, ask for Thabo" />
            </label>
            <ul className="mk-sum-rows">{groups.map((g) => <li key={g.id}><span>{g.name}</span><b className="num">{money(g.total)}</b></li>)}</ul>
            <div className="mk-sum-total"><span>Total</span><b className="num">{money(total)}</b></div>
            <p className="small muted">Prices from suppliers. Pay each supplier on their own terms; KingFisher doesn't take payment for market orders.</p>
            <button className="btn primary big block" disabled={busy || short.length > 0 || !shopId} onClick={() => void place()}>
              {busy ? "Placing…" : groups.length > 1 ? `Place ${groups.length} orders` : "Place order"}
            </button>
            {short.length > 0 && <p className="small danger-text">Top up the orders under a supplier's minimum first.</p>}
          </aside>
        </div>
      )}
    </>
  );
}

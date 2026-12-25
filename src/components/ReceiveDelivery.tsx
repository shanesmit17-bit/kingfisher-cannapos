import { rpcOnce } from "../lib/once";
import { newRef, qtyCents } from "../lib/checkout";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { supabase, friendlyError } from "../lib/supabase";
import { money, per, qty as fmtQty, toCents, type SellBy, type Supplier } from "../lib/products";
import { fmtDay } from "../lib/orders";
import { PickProduct, type PickedProduct } from "./StockDialogs";
import ProductThumb from "./ProductThumb";
import Icon from "./Icon";

// Receive stock, rebuilt (bug list 2). One delivery, several lines. The source is an open order, a supplier, or "Other".
// Every line has its own batch number, quantity, cost price and selling price. A product that is not on sale yet
// (e.g. new from the market) must get its selling price here, which switches it on.

interface Props {
  shopId: string;
  /** Open on this order (the Receive button on a purchase order). */
  poId?: string;
  /** Start the list with this product (the Receive button on a product). */
  product?: PickedProduct;
  onDone: (msg: string) => void;
  onClose: () => void;
}

type Source = "po" | "supplier" | "other";
interface Row {
  key: string;
  po_line_id?: string; product_id: string; name: string; sell_by: SellBy; size_label?: string | null; image?: string | null;
  ordered?: number; already?: number;
  include: boolean; batch: string; qty: string; cost: string; sell: string; sell0: string; expiry: string;
  isNew: boolean;   // not on sale yet: the selling price is needed
}
interface OpenPo { id: string; po_no: string; supplier_id: string; sent_at: string | null; expected_date: string | null; suppliers: { name: string } | null }
interface PoLineRow {
  id: string; product_id: string; qty: number; cost_cents: number; received_qty: number;
  products: { id: string; name: string; sell_by: SellBy; size_label: string | null; price_cents: number; active: boolean; image_path: string | null; market_photo: string | null } | null;
}

const rand = (cents: number | null | undefined) => (cents ? (cents / 100).toFixed(2) : "");
const num = (v: string) => Number(v.replace(",", "."));

export default function ReceiveDelivery({ shopId, poId, product, onDone, onClose }: Props) {
  const [source, setSource] = useState<Source>(poId ? "po" : "supplier");
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [form] = useState(newRef);
  const [supplierId, setSupplierId] = useState("");
  const [newSupplier, setNewSupplier] = useState("");
  const [other, setOther] = useState("");
  const [pos, setPos] = useState<OpenPo[]>([]);
  const [selPo, setSelPo] = useState(poId ?? "");
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState("");
  const [closeIt, setCloseIt] = useState<"close" | "open">("open");
  const [reason, setReason] = useState("");
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);

  // Suppliers and the orders that can be received (sent or part received; a market order once the supplier accepted it).
  useEffect(() => {
    void supabase.from("suppliers").select("*").is("archived_at", null).neq("name", "Other (no supplier)").order("name").then(({ data }) => {
      const list = (data ?? []) as Supplier[];
      setSuppliers(list);
      setSupplierId((cur) => cur || list[0]?.id || "new");
    });
    void supabase.from("purchase_orders").select("id,po_no,supplier_id,sent_at,expected_date,market_supplier_id,market_status,suppliers(name)")
      .eq("shop_id", shopId).in("status", ["sent", "part_received"]).order("sent_at", { ascending: false }).limit(50).then(({ data }) => {
        const list = ((data ?? []) as unknown as (OpenPo & { market_supplier_id: string | null; market_status: string | null })[])
          .filter((o) => !o.market_supplier_id || ["accepted", "dispatched", "delivered"].includes(o.market_status ?? ""));
        setPos(list);
      });
  }, [shopId]);

  // A product to start with.
  useEffect(() => {
    if (!product || poId) return;
    void addProduct(product);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // The lines of the chosen order: what is still outstanding.
  useEffect(() => {
    if (source !== "po" || !selPo) { if (source === "po") setRows([]); return; }
    let live = true;
    setLoading(true);
    void supabase.from("purchase_order_lines")
      .select("id,product_id,qty,cost_cents,received_qty,products(id,name,sell_by,size_label,price_cents,active,image_path,market_photo)").eq("po_id", selPo).then(({ data, error: err }) => {
        if (!live) return;
        setLoading(false);
        if (err) return setError(friendlyError(err));
        const lines = ((data ?? []) as unknown as PoLineRow[]).filter((l) => l.products);
        setRows(lines.map((l): Row => {
          const left = Math.max(Number(l.qty) - Number(l.received_qty), 0);
          const p = l.products!;
          return {
            key: l.id, po_line_id: l.id, product_id: p.id, name: p.name, sell_by: p.sell_by, size_label: p.size_label,
            image: p.image_path ?? (p.market_photo ? `market:${p.market_photo}` : null),
            ordered: Number(l.qty), already: Number(l.received_qty),
            include: left > 0, batch: "", qty: left > 0 ? String(left) : "", cost: rand(l.cost_cents), sell: p.active ? rand(p.price_cents) : "", sell0: p.active ? rand(p.price_cents) : "", expiry: "",
            isNew: !p.active || p.price_cents === 0,
          };
        }).sort((a, b) => Number(b.include) - Number(a.include)));
      });
    return () => { live = false; };
  }, [source, selPo]);

  // Switching source clears lines that belonged to the other kind.
  function pick(s: Source) {
    if (s === source) return;
    setSource(s); setError("");
    if (s === "po") setRows([]);
    else setRows((cur) => cur.filter((r) => !r.po_line_id));
  }

  async function addProduct(p: PickedProduct) {
    const { data } = await supabase.from("products").select("id,name,sell_by,size_label,price_cents,active,image_path,market_photo").eq("id", p.id).maybeSingle();
    const d = data as { id: string; name: string; sell_by: SellBy; size_label: string | null; price_cents: number; active: boolean; image_path: string | null; market_photo: string | null } | null;
    const base = d ?? { id: p.id, name: p.name, sell_by: p.sell_by, size_label: null, price_cents: 0, active: false, image_path: null, market_photo: null };
    setRows((cur) => cur.some((r) => r.product_id === base.id && !r.po_line_id) ? cur : [...cur, {
      key: `p${base.id}${Date.now()}`, product_id: base.id, name: base.name, sell_by: base.sell_by, size_label: base.size_label,
      image: base.image_path ?? (base.market_photo ? `market:${base.market_photo}` : null),
      include: true, batch: "", qty: "", cost: "", sell: base.active ? rand(base.price_cents) : "", sell0: base.active ? rand(base.price_cents) : "", expiry: "", isNew: !base.active || base.price_cents === 0,
    }]);
  }

  const set = (key: string, patch: Partial<Row>) => setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const used = rows.filter((r) => r.include);

  // After this delivery, is something on the order still outstanding?
  const outstanding = useMemo(() => source === "po" && rows.some((r) => (r.ordered ?? 0) - (r.already ?? 0) - (r.include ? Number(num(r.qty) || 0) : 0) > 0.0001), [rows, source]);
  const costTotal = used.reduce((s, r) => s + qtyCents(num(r.qty) || 0, toCents(r.cost || "0") || 0), 0);
  const po = pos.find((o) => o.id === selPo);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError("");
    if (used.length === 0) return setError("Tick at least one item that arrived");
    for (const r of used) {
      if (!(num(r.qty) > 0)) return setError(`Enter how much of ${r.name} arrived`);
      if (!r.batch.trim()) return setError(`Enter the batch or lot number of ${r.name}`);
      if (r.cost === "" || !Number.isFinite(toCents(r.cost)) || toCents(r.cost) < 0) return setError(`Enter the cost price of ${r.name}`);
      if (r.isNew && !(toCents(r.sell || "0") > 0)) return setError(`Enter the selling price of ${r.name}: it isn't on sale yet`);
      if (r.sell !== "" && !(toCents(r.sell) >= 0)) return setError(`The selling price of ${r.name} isn't a number`);
    }
    if (source === "po" && !selPo) return setError("Choose the order");
    if (source === "other" && other.trim().length < 2) return setError("Say where it came from");
    if (outstanding && closeIt === "open" && reason.trim().length < 3) return setError("Say why the order stays open (e.g. “rest comes Friday”)");
    setBusy(true);
    try {
      let sup: string | null = source === "supplier" ? supplierId : null;
      if (source === "supplier" && supplierId === "new") {
        if (newSupplier.trim().length < 2) throw new Error("Enter the new supplier's name");
        const { data, error: err } = await supabase.rpc("save_supplier", { p_id: null, p_name: newSupplier, p_contact_name: "", p_phone: "", p_email: "", p_notes: "", p_archived: false });
        if (err) throw err;
        const created = data as Supplier;
        sup = created.id;
        setSuppliers((cur) => [...cur, created]); setSupplierId(created.id); setNewSupplier("");  // a retry reuses it
      }
      const lines = used.map((r) => ({
        po_line_id: r.po_line_id, product_id: r.product_id, batch_code: r.batch.trim().toUpperCase(), qty: num(r.qty),
        cost_cents: toCents(r.cost), sell_cents: r.sell.trim() === "" || (!r.isNew && r.sell.trim() === r.sell0.trim()) ? null : toCents(r.sell), expiry: r.expiry || null,
      }));
      const { data, error: err } = await rpcOnce(form, "receive_delivery", {
        p_shop_id: shopId, p_po_id: source === "po" ? selPo : null, p_supplier_id: sup, p_other_text: source === "other" ? other : null,
        p_lines: lines, p_delivery_note: note.trim() || null, p_close: source === "po" && outstanding ? closeIt === "close" : false,
        p_keep_open_reason: source === "po" && outstanding && closeIt === "open" ? reason.trim() : null,
      });
      if (err) throw err;
      const r = data as { lines: number; po_no: string | null; po_status: string | null; closed: boolean };
      onDone(source === "po"
        ? (r.closed ? `${r.po_no} is complete. ${r.lines} item${r.lines === 1 ? "" : "s"} are in stock.` : `${r.lines} item${r.lines === 1 ? "" : "s"} received on ${r.po_no}. The order stays open.`)
        : `${r.lines} item${r.lines === 1 ? "" : "s"} received into stock.`);
    } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Receive stock">
      <form className="modal-card form rcv-card" onSubmit={(e) => void submit(e)}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">Receive stock</div><h3 style={{ marginTop: 6 }}>What arrived?</h3></div>
          <button type="button" className="btn small ghost" onClick={onClose}>Close</button>
        </div>

        <div className="field">
          <label>Where did it come from?</label>
          <div className="segmented" role="radiogroup" aria-label="Source">
            {([["po", "An open order"], ["supplier", "A supplier"], ["other", "Other"]] as [Source, string][]).map(([k, t]) => (
              <button type="button" key={k} role="radio" aria-checked={source === k} onClick={() => pick(k)} disabled={!!poId && k !== "po"}>{t}</button>
            ))}
          </div>
        </div>

        {source === "po" && (
          <div className="field"><label htmlFor="rpo">Order</label>
            <select id="rpo" className="input" value={selPo} onChange={(e) => setSelPo(e.target.value)} disabled={!!poId}>
              <option value="">{pos.length ? "Choose the order…" : "No open orders to receive"}</option>
              {pos.map((o) => <option key={o.id} value={o.id}>{o.po_no} · {o.suppliers?.name}{o.sent_at ? ` · sent ${fmtDay(o.sent_at)}` : ""}</option>)}
            </select>
            {po?.expected_date && <small className="muted">Expected {fmtDay(po.expected_date)}</small>}
          </div>
        )}
        {source === "supplier" && (
          <>
            <div className="field"><label htmlFor="rsup">Supplier</label>
              <select id="rsup" className="input" value={supplierId} onChange={(e) => setSupplierId(e.target.value)}>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                <option value="new">+ New supplier…</option>
              </select></div>
            {supplierId === "new" && <div className="field"><label htmlFor="rns">New supplier name</label><input id="rns" className="input" value={newSupplier} onChange={(e) => setNewSupplier(e.target.value)} minLength={2} maxLength={120} /></div>}
          </>
        )}
        {source === "other" && (
          <div className="field"><label htmlFor="rot">Where from?</label><input id="rot" className="input" value={other} onChange={(e) => setOther(e.target.value)} maxLength={120} placeholder="e.g. a grower at the market, a trade-in, a swap" /></div>
        )}

        <div className="rcv-lines">
          {loading && <p className="muted small">Loading the order…</p>}
          {rows.map((r) => {
            const left = r.ordered !== undefined ? Math.max(r.ordered - (r.already ?? 0), 0) : null;
            const off = !r.include;
            return (
              <div key={r.key} className={`rcv-line ${off ? "off" : ""}`}>
                <div className="rcv-head">
                  {r.po_line_id ? <input type="checkbox" checked={r.include} onChange={(e) => set(r.key, { include: e.target.checked })} aria-label={`${r.name} arrived`} /> : null}
                  <ProductThumb path={r.image} icon="box" size="sm" />
                  <span className="rcv-name"><b>{r.name}</b>{r.size_label ? <small> · {r.size_label}</small> : null}
                    {r.isNew && <span className="pill warn" style={{ marginLeft: 8 }}>New · set a price</span>}
                    {left !== null && <small className="muted"> {fmtQty(r.ordered!, r.sell_by)}{r.sell_by === "unit" ? " units" : ""} ordered{(r.already ?? 0) > 0 ? `, ${fmtQty(r.already!, r.sell_by)} already in` : ""}{left <= 0 ? " · all in" : ""}</small>}
                  </span>
                  {!r.po_line_id && <button type="button" className="po-x" aria-label={`Remove ${r.name}`} onClick={() => setRows((cur) => cur.filter((x) => x.key !== r.key))}>×</button>}
                </div>
                {!off && (
                  <div className="rcv-grid">
                    <div className="field"><label>{r.sell_by === "gram" ? "Grams" : "Units"}</label><input className="input mono" inputMode="decimal" value={r.qty} onChange={(e) => set(r.key, { qty: e.target.value.replace(/[^0-9.,]/g, "") })} /></div>
                    <div className="field"><label>Batch no.</label><input className="input mono" value={r.batch} maxLength={40} onChange={(e) => set(r.key, { batch: e.target.value.toUpperCase() })} placeholder="From the label" /></div>
                    <div className="field"><label>Cost (R {per(r.sell_by)})</label><input className="input mono" inputMode="decimal" value={r.cost} onChange={(e) => set(r.key, { cost: e.target.value.replace(/[^0-9.,]/g, "") })} /></div>
                    <div className="field"><label>Sell (R {per(r.sell_by)}){r.isNew ? " *" : ""}</label><input className="input mono" inputMode="decimal" value={r.sell} onChange={(e) => set(r.key, { sell: e.target.value.replace(/[^0-9.,]/g, "") })} placeholder={r.isNew ? "Required" : "Keep"} /></div>
                    <div className="field"><label>Expiry</label><input className="input" type="date" value={r.expiry} onChange={(e) => set(r.key, { expiry: e.target.value })} /></div>
                  </div>
                )}
              </div>
            );
          })}
          {source !== "po" && (
            <button type="button" className="btn small" onClick={() => setPicking(true)}><Icon name="plus" size={16} /> Add {rows.length ? "another item" : "an item"}</button>
          )}
          {source === "po" && selPo && !loading && rows.length === 0 && <p className="muted small">Nothing left to receive on this order.</p>}
        </div>

        {used.length > 0 && costTotal > 0 && <div className="notice mono small">{used.length} item{used.length === 1 ? "" : "s"} · {money(costTotal)} at cost</div>}
        <div className="field"><label htmlFor="rnote">Delivery note (optional)</label><input id="rnote" className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} placeholder="Invoice number, driver, condition…" /></div>

        {outstanding && (
          <div className="po-note rcv-short">
            <b><Icon name="alert" size={16} /> Part of this order is still outstanding.</b>
            <div className="segmented" role="radiogroup" aria-label="What happens to the order">
              <button type="button" role="radio" aria-checked={closeIt === "open"} onClick={() => setCloseIt("open")}>Keep it open</button>
              <button type="button" role="radio" aria-checked={closeIt === "close"} onClick={() => setCloseIt("close")}>Close the order</button>
            </div>
            {closeIt === "open"
              ? <div className="field"><label htmlFor="rrs">Why does it stay open? (required)</label><input id="rrs" className="input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} placeholder="e.g. supplier is bringing the rest on Friday" /></div>
              : <small className="muted">The supplier won't be expected to deliver what is missing.</small>}
          </div>
        )}

        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary" disabled={busy || used.length === 0}>{busy ? "Saving…" : "Receive into stock"}</button>
      </form>
      {picking && <PickProduct shopId={shopId} canAdd title="Add to this delivery" onClose={() => setPicking(false)} onPick={(p) => { setPicking(false); void addProduct(p); }} />}
    </div>
  );
}

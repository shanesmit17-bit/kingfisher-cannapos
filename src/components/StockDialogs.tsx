import { useNavigate } from "react-router-dom";
import { useEffect, useState, type FormEvent } from "react";
import { supabase, friendlyError } from "../lib/supabase";
import { money, qty, toCents, type Batch, type SellBy, type Supplier } from "../lib/products";

interface ReceiveProps {
  shopId: string;
  product: { id: string; name: string; sell_by: SellBy };
  onDone: (msg: string) => void;
  onClose: () => void;
}

// A delivery: supplier, batch, how much, cost price. Creates a batch and its first ledger line.
export function ReceiveStock({ shopId, product, onDone, onClose }: ReceiveProps) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [f, setF] = useState({ supplier_id: "", new_supplier: "", batch: "", qty: "", cost: "", costMode: "per" as "per" | "total", expiry: "", note: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const unit = product.sell_by === "gram" ? "gram" : "unit";

  useEffect(() => {
    void supabase.from("suppliers").select("*").is("archived_at", null).order("name").then(({ data }) => {
      const list = (data ?? []) as Supplier[];
      setSuppliers(list);
      setF((x) => ({ ...x, supplier_id: x.supplier_id || list[0]?.id || "new" }));
    });
  }, []);

  const amount = Number(f.qty.replace(",", ".")) || 0;
  const costCents = f.cost ? (f.costMode === "per" ? toCents(f.cost) : amount ? Math.round(toCents(f.cost) / amount) : 0) : 0;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      let supplierId = f.supplier_id;
      if (supplierId === "new") {
        const { data, error: err } = await supabase.rpc("save_supplier", { p_id: null, p_name: f.new_supplier, p_contact_name: "", p_phone: "", p_email: "", p_notes: "", p_archived: false });
        if (err) throw err;
        const created = data as Supplier;
        supplierId = created.id;
        setSuppliers((cur) => [...cur, created]);
        setF((x) => ({ ...x, supplier_id: created.id, new_supplier: "" })); // a retry reuses it instead of creating it twice
      }
      const { error: err } = await supabase.rpc("receive_stock", {
        p_shop_id: shopId, p_product_id: product.id, p_supplier_id: supplierId, p_batch_code: f.batch, p_qty: amount,
        p_cost_cents: costCents, p_expiry: f.expiry || null, p_note: f.note,
      });
      if (err) throw err;
      onDone(`Received ${qty(amount, product.sell_by)}${product.sell_by === "unit" ? " units" : ""} of ${product.name}`);
    } catch (err) { setError(friendlyError(err)); } finally { setBusy(false); }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Receive stock">
      <form className="modal-card form" onSubmit={submit}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">Receive stock</div><h3 style={{ marginTop: 6 }}>{product.name}</h3></div>
          <button type="button" className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        <div className="field"><label htmlFor="sup">Supplier</label>
          <select id="sup" className="input" value={f.supplier_id} onChange={(e) => setF({ ...f, supplier_id: e.target.value })}>
            {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            <option value="new">+ New supplier…</option>
          </select></div>
        {f.supplier_id === "new" && (
          <div className="field"><label htmlFor="ns">New supplier name</label><input id="ns" className="input" value={f.new_supplier} onChange={(e) => setF({ ...f, new_supplier: e.target.value })} required minLength={2} /></div>
        )}
        <div className="form-row">
          <div className="field"><label htmlFor="bc">Batch or lot number</label><input id="bc" className="input mono" value={f.batch} onChange={(e) => setF({ ...f, batch: e.target.value.toUpperCase() })} required placeholder="e.g. DP-1201" /></div>
          <div className="field"><label htmlFor="q">{product.sell_by === "gram" ? "Grams received" : "Units received"}</label>
            <input id="q" className="input mono" inputMode="decimal" value={f.qty} onChange={(e) => setF({ ...f, qty: e.target.value.replace(/[^0-9.,]/g, "") })} required /></div>
        </div>
        <div className="form-row">
          <div className="field">
            <label htmlFor="c">{f.costMode === "per" ? `Cost per ${unit} (R)` : "Total invoice cost (R)"}</label>
            <input id="c" className="input mono" inputMode="decimal" value={f.cost} onChange={(e) => setF({ ...f, cost: e.target.value.replace(/[^0-9.,]/g, "") })} required />
            <button type="button" className="linkbtn" style={{ margin: 0, justifySelf: "start" }} onClick={() => setF({ ...f, costMode: f.costMode === "per" ? "total" : "per", cost: "" })}>
              {f.costMode === "per" ? "Enter the invoice total instead" : `Enter cost per ${unit} instead`}
            </button>
          </div>
          <div className="field"><label htmlFor="ex">Expiry date (optional)</label><input id="ex" className="input" type="date" value={f.expiry} onChange={(e) => setF({ ...f, expiry: e.target.value })} /></div>
        </div>
        {amount > 0 && costCents > 0 && (
          <div className="notice mono small">{qty(amount, product.sell_by)}{product.sell_by === "unit" ? " units" : ""} × {money(costCents)} = {money(Math.round(amount * costCents))} at cost
            {f.costMode === "total" && Math.round(amount * costCents) !== toCents(f.cost) && (
              <div style={{ color: "var(--warning)", marginTop: 4 }}>Invoice says {money(toCents(f.cost))}. Cost is kept to the cent per {unit}, so the stock value differs by {money(Math.abs(Math.round(amount * costCents) - toCents(f.cost)))}.</div>
            )}
          </div>
        )}
        <div className="field"><label htmlFor="nt">Note (optional)</label><input id="nt" className="input" value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Invoice number, condition…" /></div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Receive into stock"}</button>
      </form>
    </div>
  );
}

interface AdjustProps { batch: Batch; sellBy: SellBy; onDone: (msg: string) => void; onClose: () => void }

// Reason codes stored with each adjustment (see stock_moves.reason_code).
export const REASON_CODE: Record<string, string> = {
  damaged: "Damaged", expired: "Expired", lost: "Lost or stolen", samples: "Samples", recount: "Recount", supplier_return: "Returned to supplier", other: "Other",
};
const CODES_FOR = {
  waste: ["damaged", "expired", "lost", "samples", "supplier_return", "other"],
  count: ["recount", "other"],
  correction: ["recount", "other"],
} as const;

// Waste (breakage, expired, lost), correction (+/-) or a shelf count. Always with a reason, always logged.
export function AdjustStock({ batch, sellBy, onDone, onClose }: AdjustProps) {
  const [reason, setReason] = useState<"count" | "waste" | "correction">("waste");
  const [code, setCode] = useState<string>("damaged");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const n = Number(amount.replace(",", "."));
  const noteNeeded = code === "other";

  function pickType(r: "count" | "waste" | "correction") { setReason(r); setCode(CODES_FOR[r][0]); }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    const { data, error: err } = await supabase.rpc("adjust_stock", { p_batch_id: batch.id, p_reason: reason, p_qty: n, p_note: note, p_reason_code: code });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    onDone(`Batch ${batch.batch_code} now has ${qty(Number(data), sellBy)}${sellBy === "unit" ? " units" : ""}`);
  }

  const u = sellBy === "gram" ? "g" : "units";
  const label = reason === "count" ? `Counted on the shelf (${u})` : reason === "waste" ? `Amount lost (${u})` : `Change in ${u} (use − to remove)`;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Adjust stock">
      <form className="modal-card form" onSubmit={submit}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">Adjust stock · batch {batch.batch_code}</div><h3 style={{ marginTop: 6 }}>System says {qty(batch.on_hand, sellBy)}{sellBy === "unit" ? " units" : ""}</h3></div>
          <button type="button" className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Type">
          {(["waste", "count", "correction"] as const).map((r) => (
            <button type="button" key={r} role="radio" aria-checked={reason === r} onClick={() => pickType(r)}>
              {r === "count" ? "Shelf count" : r === "waste" ? "Waste" : "Correction"}
            </button>
          ))}
        </div>
        <div className="field"><label>Reason</label>
          <div className="reason-chips">
            {CODES_FOR[reason].map((c) => <button type="button" key={c} aria-pressed={code === c} onClick={() => setCode(c)}>{REASON_CODE[c]}</button>)}
          </div></div>
        <div className="field"><label htmlFor="a">{label}</label>
          <input id="a" className="input mono" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.,-]/g, ""))} required autoFocus /></div>
        {reason === "count" && amount !== "" && !Number.isNaN(n) && (
          <div className="notice small mono">Difference: {n - batch.on_hand > 0 ? "+" : ""}{qty(n - batch.on_hand, sellBy)}</div>
        )}
        <div className="field"><label htmlFor="r">{noteNeeded ? "What happened?" : "Note (optional)"}</label>
          <input id="r" className="input" value={note} onChange={(e) => setNote(e.target.value)} required={noteNeeded} minLength={noteNeeded ? 3 : undefined} placeholder={noteNeeded ? "A few words" : "e.g. bag torn in delivery"} /></div>
        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save adjustment"}</button>
        <p className="small muted">Stock is never overwritten. This adds a line to Stock movements with your name and reason.</p>
      </form>
    </div>
  );
}

export interface PickedProduct { id: string; name: string; sell_by: SellBy }

// Find a product by name or code (scanners type into the box), then hand it back.
export function PickProduct({ shopId, title, onPick, onClose, canAdd = false }: { shopId: string; title: string; onPick: (p: PickedProduct) => void; onClose: () => void; canAdd?: boolean }) {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<(PickedProduct & { category_name: string; on_hand: number })[]>([]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void supabase.rpc("find_products", { p_shop_id: shopId, p_query: q.trim(), p_category_id: null }).then(({ data }) => { if (live) setRows((data ?? []) as typeof rows); });
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q, shopId]);
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className="modal-card form">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">{title}</div><h3 style={{ marginTop: 6 }}>Which product?</h3></div>
          <button type="button" className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        <input className="input" type="search" autoFocus placeholder="Name, strain or scan a code" value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && rows.length === 1) onPick(rows[0]!); }} aria-label="Find a product" />
        <ul className="feed" style={{ maxHeight: 360, overflow: "auto" }}>
          {rows.slice(0, 40).map((p) => (
            <li key={p.id} style={{ gridTemplateColumns: "minmax(0,1fr) auto", cursor: "pointer" }} role="button" tabIndex={0}
              onClick={() => onPick(p)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onPick(p); } }}>
              <div><b>{p.name}</b><small>{p.category_name}</small></div>
              <span className="amt">{qty(Number(p.on_hand), p.sell_by)}</span>
            </li>
          ))}
          {rows.length === 0 && <li style={{ gridTemplateColumns: "1fr" }}><small>Nothing matches.</small></li>}
        </ul>
        {canAdd && <button type="button" className="btn" onClick={() => nav("/products/new?receive=1")}>+ Add a new product, then receive stock for it</button>}
      </div>
    </div>
  );
}

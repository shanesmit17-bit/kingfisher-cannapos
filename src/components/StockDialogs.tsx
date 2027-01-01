import { useNavigate } from "react-router-dom";
import { useEffect, useState, type FormEvent } from "react";
import { supabase, friendlyError } from "../lib/supabase";
import { deliveryDetail, deliveryName, qty, type Batch, type SellBy } from "../lib/products";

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
    onDone(`Saved. This delivery now has ${qty(Number(data), sellBy)}${sellBy === "unit" ? " units" : ""}`);
  }

  const u = sellBy === "gram" ? "g" : "units";
  const label = reason === "count" ? `Counted on the shelf (${u})` : reason === "waste" ? `Amount lost (${u})` : `Change in ${u} (use − to remove)`;
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Adjust stock">
      <form className="modal-card form" onSubmit={submit}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">Adjust stock · {deliveryName(batch)} · {deliveryDetail(batch, sellBy)}</div><h3 style={{ marginTop: 6 }}>System says {qty(batch.on_hand, sellBy)}{sellBy === "unit" ? " units" : ""}</h3></div>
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
      void supabase.rpc("inventory_products", { p_shop_id: shopId, p_query: q.trim(), p_category_id: null }).then(({ data }) => { if (live) setRows((data ?? []) as typeof rows); });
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

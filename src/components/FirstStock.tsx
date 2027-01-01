import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { qtyCents } from "../lib/checkout";
import { money, per, toCents, type SellBy, type Supplier } from "../lib/products";
import type { Shop } from "../lib/supabase";

// The "Receive stock" fields on the Add product screen, so one save adds the product and its first stock.
// There is no "open order" source here: a product that doesn't exist yet can't be on an order.
export interface FirstStockForm {
  source: "supplier" | "other"; supplierId: string; newSupplier: string; other: string;
  qty: string; cost: string; expiry: string; note: string;
}
export const NO_STOCK: FirstStockForm = { source: "supplier", supplierId: "", newSupplier: "", other: "", qty: "", cost: "", expiry: "", note: "" };

const num = (v: string) => Number(v.replace(",", "."));

/** What to send with the new product. null = no stock was filled in; `error` says what is missing. */
export function readFirstStock(s: FirstStockForm, sellBy: SellBy, priceCents: number): { stock: Record<string, unknown> | null; error?: string } {
  if (s.qty.trim() === "") {
    return s.cost || s.expiry || s.note.trim() || s.other.trim() || s.newSupplier.trim()
      ? { stock: null, error: "Enter how much stock arrived, or clear the stock fields to add the product without stock" } : { stock: null };
  }
  const n = num(s.qty), cost = s.cost.trim() === "" ? NaN : toCents(s.cost);
  if (!(n > 0)) return { stock: null, error: "Enter how much stock arrived" };
  if (sellBy === "unit" && !Number.isInteger(n)) return { stock: null, error: "Units must be a whole number" };
  if (!(cost >= 0)) return { stock: null, error: "Enter the cost price of the stock" };
  if (!(priceCents > 0)) return { stock: null, error: "Enter a selling price above R0 to add stock" };
  if (s.source === "other" && s.other.trim().length < 2) return { stock: null, error: "Say where the stock came from" };
  if (s.source === "supplier" && !s.supplierId) return { stock: null, error: "Choose the supplier of the stock" };
  if (s.source === "supplier" && s.supplierId === "new" && s.newSupplier.trim().length < 2) return { stock: null, error: "Enter the new supplier's name" };
  return { stock: {
    supplier_id: s.source === "supplier" && s.supplierId !== "new" ? s.supplierId : null,
    new_supplier: s.source === "supplier" && s.supplierId === "new" ? s.newSupplier.trim() : null,
    other_text: s.source === "other" ? s.other.trim() : null,
    qty: n, cost_cents: cost, expiry: s.expiry || null, delivery_note: s.note.trim() || null,
  } };
}

export default function FirstStock({ value, onChange, sellBy, shops, shopId, onShop }: {
  value: FirstStockForm; onChange: (patch: Partial<FirstStockForm>) => void; sellBy: SellBy;
  shops: Shop[]; shopId: string; onShop?: (id: string) => void;
}) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  useEffect(() => {
    void supabase.from("suppliers").select("*").is("archived_at", null).neq("name", "Other (no supplier)").order("name").then(({ data }) => setSuppliers((data ?? []) as Supplier[]));
  }, []);
  const decimal = (v: string) => v.replace(/[^0-9.,]/g, "");
  const total = qtyCents(num(value.qty) || 0, toCents(value.cost || "0") || 0);

  return (
    <fieldset className="first-stock">
      <legend>Add stock now (optional)</legend>
      <p className="small muted">Is the product already here? Fill this in and it goes straight into stock{onShop ? "" : ` at ${shops.find((s) => s.id === shopId)?.name ?? "this shop"}`}. Leave the {sellBy === "gram" ? "grams" : "units"} empty to add only the product.</p>
      <div className="form-row">
        {onShop && (
          <div className="field"><label htmlFor="fs-shop">Shop</label>
            <select id="fs-shop" className="input" value={shopId} onChange={(e) => onShop(e.target.value)}>
              {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select></div>
        )}
        <div className="field"><label>Where did it come from?</label>
          <div className="segmented" role="radiogroup" aria-label="Source">
            {([["supplier", "A supplier"], ["other", "Other"]] as const).map(([k, t]) => (
              <button type="button" key={k} role="radio" aria-checked={value.source === k} onClick={() => { if (k !== value.source) onChange({ source: k, other: "", newSupplier: "" }); }}>{t}</button>
            ))}
          </div></div>
        {value.source === "supplier" ? (
          <div className="field"><label htmlFor="fs-sup">Supplier</label>
            <select id="fs-sup" className="input" value={value.supplierId} onChange={(e) => onChange({ supplierId: e.target.value, newSupplier: "" })}>
              <option value="">Choose a supplier…</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="new">+ New supplier…</option>
            </select></div>
        ) : (
          <div className="field"><label htmlFor="fs-other">Where from?</label><input id="fs-other" className="input" value={value.other} maxLength={120} onChange={(e) => onChange({ other: e.target.value })} placeholder="e.g. a trade-in, a swap" /></div>
        )}
        {value.source === "supplier" && value.supplierId === "new" && (
          <div className="field"><label htmlFor="fs-new">New supplier name</label><input id="fs-new" className="input" value={value.newSupplier} maxLength={120} onChange={(e) => onChange({ newSupplier: e.target.value })} /></div>
        )}
      </div>
      <div className="form-row">
        <div className="field"><label htmlFor="fs-qty">{sellBy === "gram" ? "Grams" : "Units"} arrived</label><input id="fs-qty" className="input mono" inputMode="decimal" value={value.qty} onChange={(e) => onChange({ qty: decimal(e.target.value) })} placeholder="No stock yet" /></div>
        <div className="field"><label htmlFor="fs-cost">Cost (R {per(sellBy)})</label><input id="fs-cost" className="input mono" inputMode="decimal" value={value.cost} onChange={(e) => onChange({ cost: decimal(e.target.value) })} /></div>
        <div className="field"><label htmlFor="fs-exp">Expiry (optional)</label><input id="fs-exp" className="input" type="date" value={value.expiry} onChange={(e) => onChange({ expiry: e.target.value })} /></div>
      </div>
      <div className="field"><label htmlFor="fs-note">Delivery note (optional)</label><input id="fs-note" className="input" value={value.note} maxLength={500} onChange={(e) => onChange({ note: e.target.value })} placeholder="Invoice number, driver, condition…" /></div>
      {total > 0 && <div className="notice mono small">{money(total)} at cost</div>}
    </fieldset>
  );
}

// Turns an audit-log entry into plain words: what was done, to what, and old value to new value.
// Display only. The entries themselves are written by the database and cannot be edited.
export interface AuditEntry {
  id: number; created_at: string; action: string; table_name: string | null; record_id: string | null;
  shop_id?: string | null; shop_name?: string | null; actor_staff_id?: string | null;
  before: Record<string, unknown> | null; after: Record<string, unknown> | null;
}

export const TABLE_LABEL: Record<string, string> = {
  staff: "staff member", staff_rights: "staff right", tills: "till", shops: "shop", organisations: "business", members: "member",
  member_identity: "member ID record", member_consents: "member consent", products: "product", product_codes: "product code", categories: "category",
  stock_batches: "stock delivery", stock_moves: "stock movement", stock_takes: "stock take", suppliers: "supplier", purchase_orders: "purchase order",
  purchase_order_lines: "order line", sales: "sale", refunds: "refund", cash_ups: "cash-up", imports: "import", loyalty_points: "reward points",
  account_payments: "tab payment", billing_invoices: "invoice", subscriptions: "subscription",
};

const FIELD_LABEL: Record<string, string> = {
  price_cents: "price", cost_cents: "cost", low_stock_at: "reorder level", active: "active", status: "status", role: "role", full_name: "name",
  name: "name", phone: "phone", email: "email", shop_id: "shop", archived_at: "archived", vat_rate: "VAT rate", sell_by: "sold by", expected_date: "expected date",
  note: "note", batch_code: "batch", received_qty: "quantity", expiry_date: "expiry", total_cents: "total", credit_limit_cents: "credit limit",
};
// Fields that change all the time or carry no meaning for a person reading the log.
const NOISE = new Set(["updated_at", "last_seen_at", "status_changed_at", "id", "organisation_id", "created_at", "created_by", "image_path"]);
const MONEY = new Set(["price_cents", "cost_cents", "total_cents", "credit_limit_cents", "vat_cents", "amount_cents"]);

const rand = (c: unknown) => `R ${(Number(c) / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const show = (k: string, v: unknown): string => {
  if (v === null || v === undefined || v === "") return "none";
  if (MONEY.has(k)) return rand(v);
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (k.endsWith("_at") && typeof v === "string") return new Date(v).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });
  return String(v);
};
const REASON: Record<string, string> = { receive: "Stock received", count: "Stock count correction", waste: "Waste written off", correction: "Stock correction", transfer_in: "Transfer in", transfer_out: "Transfer out" };

/** Names to look up: products by id, so "stock movement" can say which product. */
export function productIdsOf(entries: AuditEntry[]): string[] {
  const ids = new Set<string>();
  for (const e of entries) {
    const row = e.after ?? e.before ?? {};
    if (e.table_name === "products" && e.record_id) ids.add(e.record_id);
    else if (typeof row.product_id === "string") ids.add(row.product_id);
  }
  return [...ids];
}

export function describeEntry(e: AuditEntry, products: Record<string, string> = {}): { text: string; changes: string[] } {
  const row = e.after ?? e.before ?? {};
  const pname = (typeof row.product_id === "string" ? products[row.product_id] : undefined) ?? "";
  const name = String(row.full_name ?? row.name ?? row.po_no ?? row.sale_no ?? row.batch_code ?? "");
  const what = TABLE_LABEL[e.table_name ?? ""] ?? e.table_name ?? "record";
  const changes: string[] = [];
  const qtyText = (v: unknown) => `${Number(v) > 0 ? "+" : ""}${Number(v)}`;

  switch (e.action) {
    case "PIN_SIGN_IN": case "PIN_ACCEPTED": return { text: "PIN accepted on till", changes };
    case "PIN_FAILED": return { text: "Wrong PIN entered", changes };
    case "PIN_RESET": return { text: "PIN reset", changes };
    case "INSERT":
      if (e.table_name === "staff_rights") return { text: "Granted the right to approve members", changes };
      if (e.table_name === "stock_moves") return { text: `${REASON[String(row.reason)] ?? "Stock movement"}: ${pname || "product"} ${qtyText(row.qty_delta)}${row.note ? ` (${row.note})` : ""}`, changes };
      if (e.table_name === "stock_batches") return { text: `Stock received: ${pname || "product"}, batch ${row.batch_code ?? ""}, ${Number(row.received_qty)}`, changes };
      if (e.table_name === "products") return { text: `Product added: ${name}${row.price_cents != null ? ` at ${rand(row.price_cents)}` : ""}`, changes };
      if (e.table_name === "stock_takes") return { text: "Stock take started", changes };
      if (e.table_name === "sales") return { text: `Sale ${name} for ${rand(row.total_cents)}`, changes };
      if (e.table_name === "refunds") return { text: `Refund of ${rand(row.amount_cents)}`, changes };
      return { text: `Added ${what}${name ? `: ${name}` : ""}`, changes };
    case "UPDATE": {
      const b = e.before ?? {}, a = e.after ?? {};
      if (e.table_name === "staff_rights" && a.revoked_at) return { text: "Removed the right to approve members", changes };
      if (e.table_name === "tills" && a.revoked_at && !b.revoked_at) return { text: `Removed till: ${name}`, changes };
      if (e.table_name === "stock_takes" && a.status !== b.status) return { text: `Stock take ${String(a.status) === "submitted" ? "submitted for approval" : String(a.status)}`, changes };
      if (e.table_name === "members" && a.status !== b.status) return { text: `Member ${name || ""} ${b.status} → ${a.status}`.replace("  ", " "), changes };
      for (const k of Object.keys(a)) {
        if (NOISE.has(k) || JSON.stringify(a[k]) === JSON.stringify(b[k])) continue;
        changes.push(`${FIELD_LABEL[k] ?? k.replace(/_/g, " ")}: ${show(k, b[k])} → ${show(k, a[k])}`);
      }
      return { text: `Changed ${what}${name ? ` ${name}` : ""}${changes.length ? "" : ": no visible fields"}`, changes };
    }
    case "DELETE": return { text: `Deleted ${what}${name ? `: ${name}` : ""}`, changes };
    default: return { text: e.action.replace(/[._]/g, " "), changes };
  }
}

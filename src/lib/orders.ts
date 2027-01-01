import { qtyCents } from "./checkout";
import type { SellBy } from "./products";

// Phase E: purchase orders. Statuses and the share text used for WhatsApp / email.
export type PoStatus = "draft" | "sent" | "part_received" | "received" | "cancelled";
export const PO_STATUS: Record<PoStatus, [string, string]> = {
  draft: ["Draft", "grey"], sent: ["Sent", "blue"], part_received: ["Part received", "warn"], received: ["Received", "ok"], cancelled: ["Cancelled", "bad"],
};

export interface PoLine { id: string; product_id: string; qty: number; cost_cents: number; received_qty: number; products?: { name: string; sell_by: SellBy } | null }
export interface PurchaseOrder {
  id: string; shop_id: string; supplier_id: string; po_no: string; status: PoStatus; note: string | null; expected_date: string | null;
  created_at: string; sent_at: string | null; closed_at: string | null;
  request_status?: "not_sent" | "sent" | "failed"; request_sent_at?: string | null; request_error?: string | null;
  market_supplier_id?: string | null; market_status?: import("./market").MarketStatus | null;
  suppliers?: { name: string; contact_name: string | null; phone: string | null; email: string | null } | null;
  purchase_order_lines?: PoLine[];
}

export const lineTotal = (l: { qty: number; cost_cents: number }) => qtyCents(Number(l.qty), Number(l.cost_cents));
export const poTotal = (lines: { qty: number; cost_cents: number }[] = []) => lines.reduce((s, l) => s + lineTotal(l), 0);
export const fmtDay = (s: string | null) => (s ? new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "–");

// SA numbers to WhatsApp's international form: 082 111 2222 -> 27821112222.
export function waNumber(phone: string | null | undefined) {
  const d = (phone ?? "").replace(/\D/g, "");
  if (!d) return "";
  return d.startsWith("0") ? `27${d.slice(1)}` : d;
}

export function shareText(po: PurchaseOrder, shopName: string, lines: { name: string; qty: string }[]) {
  return [
    `Purchase order ${po.po_no} from ${shopName}`,
    po.expected_date ? `Needed by ${fmtDay(po.expected_date)}` : "",
    "",
    ...lines.map((l) => `• ${l.name}: ${l.qty}`),
    po.note ? `\nNote: ${po.note}` : "",
    "\nPlease confirm. Thank you!",
  ].filter((x, i) => x !== "" || i === 2).join("\n");
}

// CannaPOS billing (road to launch step 3): what owners pay KingFisher for their licence.
export type SubStatus = "pending" | "active" | "past_due" | "paused" | "cancelled";
export type InvoiceStatus = "open" | "paid" | "failed" | "void";
export interface Plan { code: string; name: string; period: "monthly" | "yearly"; price_cents: number; description: string | null; active?: boolean; sort?: number }
export interface InvoiceRow { id: string; invoice_no: string; status: InvoiceStatus; amount_cents: number; period_start: string; period_end: string; paid_at: string | null; created_at: string }
export interface MyBilling {
  licence: { licence_no: number; package: string; state: string; ends_at: string | null; shops_allowed: number; shops_used: number; suspended_reason: string | null; managed: boolean };
  subscription: { plan_code: string; shops: number; status: SubStatus; card_brand: string | null; card_last4: string | null; grace_until: string | null; paused_at: string | null } | null;
  plans: Plan[];
  open_invoice: (InvoiceRow & { attempts?: number }) | null;
  invoices: InvoiceRow[];
  pay: { online: boolean; provider: string | null; eft: { bank: string | null; account_name: string | null; account_no: string; branch_code: string | null; account_type: string | null } | null; company: string; email: string | null; grace_days: number };
}
export interface Invoice extends InvoiceRow {
  licence_id: string; plan_code: string; shops: number; vat_cents: number; paid_via: string | null; payment_ref: string | null;
  lines: { description: string; qty: number; unit_cents: number; amount_cents: number }[];
  bill_to: { business: string; email: string; licence_no: number; vat_number: string | null };
  seller: { name: string; reg: string | null; address: string | null; email: string | null; phone: string | null; vat_number: string | null; vat_rate: number;
    bank: { bank: string | null; account_name: string | null; account_no: string | null; branch_code: string | null; account_type: string | null }; note: string | null };
}
export const SUB_LABEL: Record<SubStatus, [string, string]> = {
  pending: ["Waiting for first payment", "warn"], active: ["Active", "ok"], past_due: ["Payment overdue", "danger"], paused: ["Paused", "danger"], cancelled: ["Cancelled", "off"],
};
export const INV_LABEL: Record<InvoiceStatus, [string, string]> = { open: ["To pay", "warn"], paid: ["Paid", "ok"], failed: ["Card declined", "danger"], void: ["Cancelled", "off"] };
export const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Johannesburg" }) : "–");

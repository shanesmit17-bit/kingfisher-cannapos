import type { SellBy } from "./products";

export type PayMethod = "cash" | "card" | "account" | "points";
export const METHOD_LABEL: Record<PayMethod, string> = { cash: "Cash", card: "Card", account: "On account", points: "Points" };

export interface CartLine {
  productId: string;
  name: string;
  sellBy: SellBy;
  priceCents: number;     // per gram or per unit, VAT included
  vatRate: number;
  qty: number;
  onHand: number;
  limitGrams: number;     // grams per sold qty that count towards a member's limit (0 = none)
  gone?: boolean;         // no longer for sale: must be removed before payment
}

export interface Payment { method: PayMethod; amount_cents: number; tendered_cents?: number }

export interface Allowance {
  status: string;
  daily_limit_g: number | null; monthly_limit_g: number | null;
  today_g: number; month_g: number;
  daily_left_g: number | null; monthly_left_g: number | null;
}

export interface ReceiptLine { id: string; product_id: string; name: string; sell_by: SellBy; qty: number; unit_price_cents: number; line_cents: number; vat_rate: number; refunded_qty: number; refunded_cents?: number; batch_code: string }
export interface Receipt {
  id: string; sale_no: string; status: "completed" | "voided"; created_at: string; total_cents: number; vat_cents: number; change_cents: number;
  limit_grams: number; till_id: string; staff_id: string; member_id: string | null; void_reason: string | null; voided_at: string | null; voided_by_name: string | null;
  business: string; shop: { name: string; address: string | null; vat_number: string | null; timezone: string; phone?: string | null; legal_name?: string | null };
  till_name: string; staff_name: string; member: { member_no: string; name: string } | null;
  lines: ReceiptLine[];
  payments: { method: PayMethod; amount_cents: number; tendered_cents: number | null }[];
  refunds: { amount_cents: number; method: PayMethod; reason: string; created_at: string; staff_name: string }[];
  /** Made on this till without internet: not on the server yet, so no final sale number. */
  offline?: boolean;
  offline_at?: string | null; offline_flags?: string[] | null;
}

/**
 * Quantity × price in whole cents, rounded exactly like the server (half a cent goes up). Quantities have at most
 * 3 decimals, so this works in whole thousandths: 0.29 × R7.50 is 217.5 cents, but plain decimals make it 217.49999….
 */
export const qtyCents = (qty: number, cents: number) => Math.round((Math.round(qty * 1000) * cents) / 1000);
export const lineCents = (l: Pick<CartLine, "qty" | "priceCents">) => qtyCents(l.qty, l.priceCents);
/** A typed quantity to return, in the 3 decimals the database keeps, so the amount shown is the amount paid back. */
export const returnQty = (text: string | undefined) => Math.round(Number((text ?? "").replace(",", ".")) * 1000) / 1000;
/** What refunding `n` more of a sold line gives back: the same sum as the server (private.refund_amount). */
export function refundCents(l: { qty: number; refunded_qty: number; refunded_cents?: number; line_cents: number }, n: number): number {
  const m = (x: number) => Math.round(Number(x) * 1000);
  const upTo = (q: number) => (q >= m(l.qty) ? Number(l.line_cents) : Math.round((Number(l.line_cents) * q) / m(l.qty)));
  return Math.max(0, upTo(m(l.refunded_qty) + m(n)) - Number(l.refunded_cents ?? upTo(m(l.refunded_qty))));
}
export const vatOf = (cents: number, rate: number) => Math.round((cents * rate) / (100 + rate));

export function cartTotals(lines: CartLine[]) {
  let total = 0, vat = 0, grams = 0;
  for (const l of lines) {
    const c = lineCents(l);
    total += c;
    vat += vatOf(c, l.vatRate);
    grams += l.qty * l.limitGrams;
  }
  return { total, vat, grams: Math.round(grams * 1000) / 1000 };
}

export const randCents = (cents: number) => (cents / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const grams = (n: number) => `${Number(n).toLocaleString("en-ZA", { maximumFractionDigits: 2 })} g`;

export function newRef(): string {
  const c = globalThis.crypto;
  if (typeof c.randomUUID === "function") return c.randomUUID();
  const b = c.getRandomValues(new Uint8Array(16));
  b[6] = (b[6]! & 0x0f) | 0x40; b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Cash quick-pick notes for a total: exact, the next R10/R50/R100, and common notes above it.
export function cashSuggestions(total: number): number[] {
  const out = new Set<number>([total]);
  for (const step of [1000, 5000, 10000, 20000]) out.add(Math.ceil(total / step) * step);
  return [...out].filter((x) => x >= total).sort((a, b) => a - b).slice(0, 5);
}

export function fmtTime(iso: string, withDate = false, timeZone?: string) {
  return new Date(iso).toLocaleString("en-ZA", { ...(withDate ? { day: "numeric", month: "short", year: "numeric" } : {}), hour: "2-digit", minute: "2-digit", timeZone } as Intl.DateTimeFormatOptions);
}

// ── Shop calendar: day boundaries in the shop's own timezone, whatever the device's clock is set to ──
export const SHOP_TZ = "Africa/Johannesburg";
function tzOffsetMs(date: Date, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(date).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - Math.floor(date.getTime() / 1000) * 1000;
}
/** The instant a shop-local day (YYYY-MM-DD) starts. */
export function shopDayStart(ymd: string, tz = SHOP_TZ): Date {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - tzOffsetMs(new Date(guess), tz);
  const again = guess - tzOffsetMs(new Date(t), tz);
  if (again !== t) t = again;
  return new Date(t);
}
/** Today's (or a moment's) date in the shop's timezone, as YYYY-MM-DD. */
export function shopYmd(date = new Date(), tz = SHOP_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}
export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const isYmd = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

/** A connection failure (the server may or may not have saved the request), as opposed to the server saying no. */
export function isNetworkError(e: unknown): boolean {
  const msg = typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
  const code = typeof e === "object" && e && "code" in e ? String((e as { code: unknown }).code ?? "") : "";
  return !code && /fetch|network|timeout|abort|load failed/i.test(msg);
}

export type Range = "today" | "yesterday" | "week" | "month";
export const RANGE_LABEL: Record<Range, string> = { today: "Today", yesterday: "Yesterday", week: "Last 7 days", month: "This month" };

// Period boundaries on the shop's own calendar (not the device's clock).
export function reportBounds(r: Range, tz: string): [Date, Date] {
  const today = shopYmd(new Date(), tz);
  const tomorrow = addDaysYmd(today, 1);
  if (r === "today") return [shopDayStart(today, tz), shopDayStart(tomorrow, tz)];
  if (r === "yesterday") return [shopDayStart(addDaysYmd(today, -1), tz), shopDayStart(today, tz)];
  if (r === "week") return [shopDayStart(addDaysYmd(today, -6), tz), shopDayStart(tomorrow, tz)];
  return [shopDayStart(`${today.slice(0, 8)}01`, tz), shopDayStart(tomorrow, tz)];
}


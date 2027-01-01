import { csvCell } from "./csv";
import { getTill } from "./device";
import { supabase, friendlyError } from "./supabase";

// Payroll (1 Jan 2027). All sums and permission checks happen in the database; this file only asks and shows.
export type Basis = "monthly" | "hourly" | "commission";
export type Cycle = "monthly" | "fortnightly" | "weekly";
export interface PayStatus { on: boolean; open_until: string | null; two_step: boolean; has_pin: boolean; managers_view: boolean }
export interface Problem { level: "red" | "amber"; text: string }
export interface PayLine { id: string; section: "earning" | "deduction"; code: string; label: string; qty: number | null; unit: string | null; rate: number | null; amount: number; manual: boolean }
export interface RunPerson {
  staff_id: string; name: string; shop: string | null; job: string | null; included: boolean; skip_reason: string | null; gross: number; paye: number; uif: number; uif_employer: number; sdl: number; deductions: number; net: number;
  minutes: Record<string, number | null>; tax: { year_check?: { runs: number; taken_cents: number; due_cents: number }; flat?: boolean }; problems: Problem[]; pay_method: "eft" | "cash"; paid_at: string | null; slip_id: string | null; email: string | null; emailed_at: string | null; lines: PayLine[];
}
export interface Run {
  id: string; run_no: string; kind: "regular" | "bonus" | "final"; cycle: Cycle; from: string; to: string; pay_date: string; status: "draft" | "approved" | "paid" | "cancelled"; problems: Problem[];
  worked_out_at: string | null; accepted_reason: string | null; approved_at: string | null; approved_by: string | null; cancel_reason: string | null;
  totals: { people: number; paid: number; gross: number; paye: number; uif: number; uif_employer: number; sdl: number; deductions: number; net: number; cost: number };
  people?: RunPerson[]; changed?: boolean;
}
export interface PayPerson { id: string; name: string; role: string; shop: string | null; active: boolean; on_payroll: boolean; has_profile: boolean; job: string | null; end_date: string | null; basis: Basis | null; rate_cents: number | null; commission_pct: number | null; hours_week: number | null; email: string | null; missing: string[] }
export interface PayrollHome { next: { from: string; to: string; pay_date: string }; cycle: Cycle; runs: Run[]; shorts: number; people: PayPerson[] }
export interface Debt {
  id: string; staff_id: string; name: string; kind: "advance" | "loan" | "shortage" | "goods" | "court" | "medical" | "other"; status: "pending" | "active" | "done" | "written_off" | "stopped"; description: string | null; payee: string | null;
  amount_cents: number | null; left_cents: number | null; per_pay_cents: number | null; given_on: string; agreement_on: string | null; heard_note: string | null; shop: string | null; till: string | null; cash_up_note: string | null; cash_up_at: string | null;
  decided_by: string | null; decided_at: string | null; decision_note: string | null;
}
export interface LeaveLeft { annual: number | null; sick: number | null; family: number | null }
export interface Leave { id: string; staff_id: string; name: string; kind: string; from: string; to: string; half_day: boolean; note: string | null; doctor_note_on: string | null; status: "pending" | "approved" | "declined" | "cancelled"; asked_at: string; decided_by: string | null; days: number; can_decide?: boolean }
export interface SlipBody {
  trial?: boolean; slip_no: string; run_no: string; kind: string; from: string; to: string; pay_date: string; tax_year: number;
  employer: { name: string; trading: string; address: string | null; paye_ref: string | null; uif_ref: string | null };
  employee: { name: string; staff_code: string; job: string; address: string | null; start_date: string | null; end_date: string | null; id_last4: string | null; tax_last4: string | null };
  basis: Basis; rate_cents: number; hourly_cents: number; overtime_cents: number; minutes: Record<string, number | null>; lines: Omit<PayLine, "id" | "manual">[];
  gross: number; paye: number; uif: number; uif_employer: number; sdl: number; deductions: number; net: number; pay_method: string; bank: string | null; ytd: { gross: number; paye: number; uif: number; net: number }; leave: LeaveLeft; note: string | null;
}
export interface Slip { id: string; body: SlipBody }
export interface ClockState { ok?: boolean; error?: string; state: "out" | "in" | "break"; name: string; since: string | null; clock_in: string | null; minutes_today: number; now: string; missing: number; next_shift: { day: string; start: string; end: string } | null }
export interface TimeEntry { id: string; in: string; out: string | null; status: "open" | "done" | "missing"; source: string; offline: boolean; edited: boolean; breaks: { start: string; end: string | null }[] }
export interface SheetDay { day: string; worked: number; ordinary: number; overtime: number; sunday: number; holiday: number; holiday_off: number; night_hours: number; leave: string | null; rostered: { start: string; end: string }[] | null; entries: TimeEntry[]; till_log: { from: string; to: string } | null; flags: string[]; approved_at: string | null; approved_by: string | null }
export interface Sheet { staff_id: string; name: string; role: string; staff_code: string; can_approve?: boolean; days: SheetDay[]; totals: { worked: number; ordinary: number; overtime: number; sunday: number; holiday: number; night_hours: number; to_approve: number; problems: number } }

export const BASIS: Record<Basis, string> = { monthly: "Per month", hourly: "Per hour", commission: "Commission only" };
export const CYCLE: Record<Cycle, string> = { monthly: "Monthly", fortnightly: "Every two weeks", weekly: "Weekly" };
export const RUN_KIND = { regular: "Pay run", bonus: "Bonus run", final: "Final pay" };
export const RUN_STATUS: Record<Run["status"], [string, string]> = { draft: ["Open", "warn"], approved: ["Approved, to pay", "manager"], paid: ["Paid", "ok"], cancelled: ["Cancelled", ""] };
export const DEBT_KIND: Record<Debt["kind"], string> = { advance: "Advance", loan: "Loan", shortage: "Till short", goods: "Goods bought", court: "Court order", medical: "Medical aid", other: "Other" };
export const LEAVE_KIND: Record<string, string> = { annual: "Annual", sick: "Sick", family: "Family responsibility", parental: "Parental (unpaid)", unpaid: "Unpaid", other: "Other (unpaid)" };
export const GRADES: [string, string][] = [["general_assistant", "General assistant"], ["security_guard", "Security guard"], ["shop_assistant", "Shop assistant"], ["cashier", "Cashier"], ["sales_assistant", "Sales assistant (budtender)"], ["displayer", "Displayer"], ["supervisor", "Supervisor"],
  ["trainee_manager", "Trainee manager"], ["assistant_manager", "Assistant manager"], ["manager", "Manager"], ["forklift_operator", "Forklift operator"], ["driver_light", "Driver, under 3 500 kg"], ["driver_medium", "Driver, 3 500 to 9 000 kg"], ["driver_heavy", "Driver, 9 000 to 16 000 kg"], ["driver_extra_heavy", "Driver, over 16 000 kg"]];
export const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
export const FLAG: Record<string, [string, string]> = { missing: ["No clock-out", "danger"], open: ["Still clocked in", "manager"], late: ["Late", "warn"], early: ["Early", ""], absent: ["Didn't clock in", "danger"], no_break: ["No full break", "warn"], long: ["Over 12 hours", "warn"], on_leave: ["On leave but worked", "danger"], edited: ["Changed", ""], offline: ["Recorded offline", "warn"] };
export const SARS_CODE: Record<string, string> = { "3601": "Income", "3605": "Annual payments", "3606": "Commission", "3607": "Overtime", "3713": "Allowances", "4001": "Pension", "4003": "Provident", "4005": "Medical aid", "4006": "Retirement annuity", "4102": "PAYE", "4141": "UIF (both halves)", "4142": "SDL", "4149": "Total tax" };

const PAY_LOCKED = "cannapos-pay-locked";
export const onPayLocked = (cb: () => void) => { window.addEventListener(PAY_LOCKED, cb); return () => window.removeEventListener(PAY_LOCKED, cb); };
/** Calls a payroll function. When the 10 minutes are over, the PIN screen comes back on top of whatever was open. */
export async function pay<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) {
    if (error.message.startsWith("PAY_LOCKED")) { window.dispatchEvent(new Event(PAY_LOCKED)); throw new Error("Type your PIN to open pay, then try again."); }
    throw new Error(friendlyError(error));
  }
  return data as T;
}
export const errText = (e: unknown) => friendlyError(e);

/** 570 minutes: "9 h 30" */
export const hm = (min: number | null | undefined) => { const m = Math.round(Number(min ?? 0)); return m % 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}` : `${Math.floor(m / 60)} h`; };
/** 1 hour, 9 hours */
export const unitOf = (qty: number, unit: string | null) => (Number(qty) === 1 && unit?.endsWith("s") ? unit.slice(0, -1) : unit ?? "");
const noon = (d: string) => new Date(`${d.slice(0, 10)}T12:00:00`);
export const dayShort = (d: string) => noon(d).toLocaleDateString("en-ZA", { day: "numeric", month: "short" });
export const dayLong = (d: string) => noon(d).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" });
export const dayName = (d: string) => noon(d).toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short" });
export const span = (a: string, b: string) => `${dayShort(a)} to ${noon(b).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })}`;
export const clockTime = (iso: string) => new Date(iso).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });
export const addDays = (d: string, n: number) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const mondayOf = (d: string) => addDays(d, -((new Date(`${d}T12:00:00Z`).getUTCDay() + 6) % 7));
export const monthEnd = (d: string) => { const [y, m] = d.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m, 0, 12)).toISOString().slice(0, 10); };
/** Shop time on a day as an exact moment. South Africa is always 2 hours ahead of UTC. */
export const shopMoment = (day: string, time: string) => new Date(`${day}T${time}:00+02:00`);
/** "" or a mistake gives null. */
export const centsOrNull = (v: string) => { const t = v.replace(/\s/g, "").replace(",", "."); return /^-?\d+(\.\d{1,2})?$/.test(t) ? Math.round(Number(t) * 100) : null; };
export const randText = (c: number | null | undefined) => (c ? (c / 100).toFixed(2) : "");

/** Pay figures never get saved onto a till. */
export const canExport = () => !getTill();
export function downloadCsv(name: string, rows: (string | number)[][]) {
  const a = document.createElement("a");
  const href = URL.createObjectURL(new Blob(["\ufeff" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n")], { type: "text/csv;charset=utf-8" }));
  a.href = href; a.download = name; a.click();
  window.setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

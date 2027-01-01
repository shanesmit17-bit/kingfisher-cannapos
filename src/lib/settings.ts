import { useEffect, useState } from "react";
import { supabase } from "./supabase";

// Business settings (road to launch, step 1): how this business works, set by the owner.
// Cached on the device so the till, receipts and screen lock follow them offline too.
export interface BusinessSettings {
  members_only: boolean;
  approval: "review" | "instant";
  require_id_photo: boolean; require_selfie: boolean; require_signature: boolean;
  min_age: number;
  default_daily_limit_g: number | null; default_monthly_limit_g: number | null;
  member_prefix: string | null;
  vat_registered: boolean; vat_rate: number;
  receipt_header: string | null; receipt_footer: string | null;
  receipt_logo: boolean; receipt_show_member: boolean;
  idle_lock_minutes: number;
  archive_after_months: number; delete_ids_after_years: number;
  // Payroll. Off until the owner switches it on.
  payroll_on: boolean; pay_cycle: "monthly" | "fortnightly" | "weekly"; pay_day: number;
  pay_hours_week: number; pay_normal_days: number[]; meal_minutes: number; late_after_minutes: number; area_a_shops: string[];
  commission_on: boolean; commission_pct: number; managers_view_payslips: boolean;
  payslip_note: string | null; paye_ref: string | null; uif_ref: string | null; sdl_on: boolean;
  can_edit?: boolean;
}
export const DEFAULT_SETTINGS: BusinessSettings = {
  members_only: false, approval: "review", require_id_photo: true, require_selfie: true, require_signature: true,
  min_age: 18, default_daily_limit_g: null, default_monthly_limit_g: null, member_prefix: null,
  vat_registered: true, vat_rate: 15, receipt_header: null, receipt_footer: null,
  receipt_logo: true, receipt_show_member: true,
  idle_lock_minutes: 15, archive_after_months: 24, delete_ids_after_years: 5,
  payroll_on: false, pay_cycle: "monthly", pay_day: 25, pay_hours_week: 45, pay_normal_days: [1, 2, 3, 4, 5], meal_minutes: 60, late_after_minutes: 10, area_a_shops: [],
  commission_on: false, commission_pct: 1, managers_view_payslips: false, payslip_note: null, paye_ref: null, uif_ref: null, sdl_on: false,
};
const KEY = "cannapos.settings";
export const SETTINGS_EVENT = "cannapos-settings";

export function getSettings(): BusinessSettings {
  try { return { ...DEFAULT_SETTINGS, ...(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<BusinessSettings>) }; } catch { return DEFAULT_SETTINGS; }
}
export function rememberSettings(s: BusinessSettings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode */ }
  window.dispatchEvent(new Event(SETTINGS_EVENT));
}
/** Fetch the latest settings from the server (keeps the cached copy when offline). */
export async function refreshSettings(): Promise<BusinessSettings> {
  const { data } = await supabase.rpc("business_settings");
  if (data) rememberSettings({ ...DEFAULT_SETTINGS, ...(data as Partial<BusinessSettings>) });
  return getSettings();
}

export function useBusinessSettings(fetch = true) {
  const [s, setS] = useState<BusinessSettings>(getSettings);
  useEffect(() => {
    const on = () => setS(getSettings());
    window.addEventListener(SETTINGS_EVENT, on);
    if (fetch) void refreshSettings();
    return () => window.removeEventListener(SETTINGS_EVENT, on);
  }, [fetch]);
  return s;
}

import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { useAuth } from "./auth";

// This business's CannaPOS licence, for the banner (owners and managers) and the suspended lock (budtenders).
// The last answer is kept on the device, so an offline till still knows.
export interface MyLicence { licence_no: number; package: "trial" | "monthly" | "yearly" | "lifetime"; state: "active" | "due_soon" | "overdue" | "suspended" | "invited"; ends_at: string | null; shops_allowed: number; suspended_reason: string | null; billing?: "pending" | "active" | "past_due" | "paused" | "cancelled" | null; grace_until?: string | null; open_invoice?: boolean }
const KEY = "cannapos.licence";

export function useMyLicence(): MyLicence | null {
  const { state } = useAuth();
  const orgId = state.status === "ready" ? state.staff.organisation_id : "";
  const [lic, setLic] = useState<MyLicence | null>(() => {
    try { const c = JSON.parse(localStorage.getItem(KEY) ?? "null") as { orgId: string; lic: MyLicence } | null; return c && c.orgId === orgId ? c.lic : null; } catch { return null; }
  });
  useEffect(() => {
    if (!orgId) return;
    let live = true;
    const load = () => supabase.rpc("my_licence").then(({ data, error }) => {
      if (!live || error) return;
      const l = (data ?? null) as MyLicence | null;
      setLic(l);
      try { localStorage.setItem(KEY, JSON.stringify({ orgId, lic: l })); } catch { /* private mode */ }
    }, () => undefined);
    void load();
    const t = window.setInterval(() => void load(), 30 * 60_000);
    return () => { live = false; window.clearInterval(t); };
  }, [orgId]);
  return lic;
}

import { useCallback, useEffect, useState } from "react";
import { supabase } from "./supabase";

// CannaPOS Rewards (Phase 2): points per rand spent, paid back as a payment method at the till.
export type PointsKind = "earn" | "redeem" | "unearn" | "refund" | "void" | "welcome" | "adjust";
export interface PointsLine { at: string; kind: PointsKind; points: number; ref: string | null; shop_name: string | null; staff_name: string | null; note: string | null; running: number }
export interface MemberPoints {
  member_id: string; on: boolean; balance: number; value_cents: number; point_cents: number; spend_cents: number;
  min_points: number; can_redeem: boolean; lifetime: number; lines: PointsLine[];
}
export interface LoyaltySettings { on: boolean; spend_cents: number; point_cents: number; min_points: number; welcome_points: number }

export const POINTS_EVENT = "cannapos-points";
export const POINTS_KIND: Record<PointsKind, string> = {
  earn: "Earned", redeem: "Paid with points", unearn: "Refund (points taken back)", refund: "Refund as points",
  void: "Sale voided", welcome: "Welcome bonus", adjust: "Adjusted by hand",
};
export const pts = (n: number) => `${n.toLocaleString("en-ZA")} pt${Math.abs(n) === 1 ? "" : "s"}`;

/** Earn rate in words, e.g. "1 point per R10 · 1 point = 10c (1% back)". */
export function rateText(s: Pick<LoyaltySettings, "spend_cents" | "point_cents">) {
  const back = (s.point_cents / s.spend_cents) * 100;
  const pv = s.point_cents >= 100 ? `R${(s.point_cents / 100).toFixed(s.point_cents % 100 ? 2 : 0)}` : `${s.point_cents}c`;
  return `1 point per R${(s.spend_cents / 100).toFixed(s.spend_cents % 100 ? 2 : 0)} · 1 point = ${pv} (${back.toFixed(back < 1 ? 1 : 0)}% back)`;
}

export function useMemberPoints(memberId: string | null) {
  const [data, setData] = useState<MemberPoints | null>(null);
  const load = useCallback(async () => {
    if (!memberId) { setData(null); return; }
    const { data: d } = await supabase.rpc("member_points", { p_member_id: memberId });
    setData((d as MemberPoints | null) ?? null);
  }, [memberId]);
  useEffect(() => {
    void load();
    const on = () => void load();
    window.addEventListener(POINTS_EVENT, on);
    return () => window.removeEventListener(POINTS_EVENT, on);
  }, [load]);
  return { points: data && data.member_id === memberId ? data : null, reload: load };
}

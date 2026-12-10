import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { getTill } from "./device";
import { supabase, type Staff } from "./supabase";

export type AuthState =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "needs-setup"; session: Session }
  | { status: "no-access"; session: Session }
  | { status: "needs-mfa"; session: Session; staff: Staff; hasFactor: boolean }
  | { status: "ready"; session: Session; staff: Staff; canApproveMembers: boolean };

interface AuthApi {
  state: AuthState;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<AuthApi | null>(null);

// Idle lock: everyone after 15 quiet minutes (Shane, 10 Dec).
const IDLE_MS = { budtender: 15 * 60_000, other: 15 * 60_000 };

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  const resolve = useCallback(async (session: Session | null) => {
    if (!session) return setState({ status: "signed-out" });
    const { data: staff } = await supabase.rpc("current_staff").single<Staff>();
    if (!staff?.id) {
      const { data: setUp } = await supabase.rpc("is_system_set_up");
      return setState(setUp ? { status: "no-access", session } : { status: "needs-setup", session });
    }
    if (staff.role !== "budtender") {
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (aal?.currentLevel !== "aal2") {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const hasFactor = (factors?.totp ?? []).some((f) => f.status === "verified");
        return setState({ status: "needs-mfa", session, staff, hasFactor });
      }
    }
    const { data: canApprove } = await supabase.rpc("has_right", { p_right: "approve_members" });
    setState({ status: "ready", session, staff, canApproveMembers: Boolean(canApprove) });
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => resolve(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") setState({ status: "signed-out" });
      else if (event === "SIGNED_IN" || event === "MFA_CHALLENGE_VERIFIED" || event === "USER_UPDATED") {
        // Defer: supabase-js warns against awaiting other calls inside this callback.
        setTimeout(() => resolve(session), 0);
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [resolve]);

  const signOut = useCallback(async () => {
    try { await supabase.rpc("staff_signed_out"); } catch { /* offline: drops off after 3 minutes anyway */ }
    await supabase.auth.signOut({ scope: "local" });
    setState({ status: "signed-out" });
  }, []);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    await resolve(data.session);
  }, [resolve]);

  // Auto-lock after inactivity. Any mouse movement, tap, key or scroll counts as activity.
  // Uses the time of the last activity (not one long timer), so it stays correct after the tablet sleeps.
  const lastActive = useRef(Date.now());
  const ready = state.status === "ready";
  const role = state.status === "ready" ? state.staff.role : null;
  useEffect(() => {
    if (!ready) return;
    const limit = role === "budtender" ? IDLE_MS.budtender : IDLE_MS.other;
    lastActive.current = Date.now();
    const mark = () => { lastActive.current = Date.now(); };
    const check = () => { if (Date.now() - lastActive.current >= limit) void signOut(); };
    const events = ["pointerdown", "pointermove", "keydown", "touchstart", "scroll", "wheel", "input"] as const;
    events.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    const onVisible = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", onVisible);
    const tick = window.setInterval(check, 15_000);
    return () => {
      window.clearInterval(tick);
      document.removeEventListener("visibilitychange", onVisible);
      events.forEach((e) => window.removeEventListener(e, mark));
    };
  }, [ready, role, signOut]);

  // "Still here" signal for the owner's and manager's live staff view.
  useEffect(() => {
    if (!ready) return;
    const beat = () => { void supabase.rpc("staff_heartbeat", { p_till_id: getTill()?.tillId ?? null }); };
    beat();
    const t = window.setInterval(beat, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") beat(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [ready]);

  const api = useMemo(() => ({ state, refresh, signOut }), [state, refresh, signOut]);
  return <Ctx.Provider value={api}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth must be used inside AuthProvider");
  return v;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join("");
}

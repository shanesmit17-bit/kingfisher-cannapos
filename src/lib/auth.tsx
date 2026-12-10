import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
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

// Idle lock: budtenders after 2 minutes, managers and owners after 15.
const IDLE_MS = { budtender: 2 * 60_000, other: 15 * 60_000 };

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
    await supabase.auth.signOut({ scope: "local" });
    setState({ status: "signed-out" });
  }, []);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    await resolve(data.session);
  }, [resolve]);

  // Auto-lock after inactivity.
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (state.status !== "ready") return;
    const limit = state.staff.role === "budtender" ? IDLE_MS.budtender : IDLE_MS.other;
    const reset = () => {
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => void signOut(), limit);
    };
    const events = ["pointerdown", "keydown", "touchstart", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();
    return () => {
      window.clearTimeout(timer.current);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [state, signOut]);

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

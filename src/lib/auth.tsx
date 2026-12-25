import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { getTill } from "./device";
import { supabase, type Staff } from "./supabase";
import { isNetworkError } from "./checkout";
import { isOnline, onNetChange, reachable, reportNetwork } from "./net";
import { canPinUnlock, refreshSnapshot, syncOutbox } from "./offline";
import { getSettings, refreshSettings } from "./settings";

export type AuthState =
  | { status: "loading" }
  | { status: "signed-out" }
  | { status: "needs-setup"; session: Session }
  | { status: "no-access"; session: Session }
  | { status: "needs-mfa"; session: Session; staff: Staff; hasFactor: boolean }
  | { status: "ready"; session: Session; staff: Staff; canApproveMembers: boolean }
  | { status: "supplier"; session: Session; supplier: SupplierSession }
  | { status: "supplier-claim"; session: Session; tradingName: string; contactName: string }
  | { status: "error"; message: string };

interface AuthApi {
  state: AuthState;
  /** Offline lock: the screen is locked and only this staff member's PIN (checked on the device) opens it. */
  locked: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
  /** Lock the till: signs out when online; when the internet is down, locks with the PIN instead. */
  lock: () => Promise<void>;
  unlock: () => void;
  /** Why the last till sign-in was ended, for the sign-in page. It outlives that page being opened and closed. */
  notice: string;
  clearNotice: () => void;
}

// KingFisher Market suppliers sign in with their own account (never staff of a shop).
export interface SupplierSession { supplier_id: string; trading_name: string; status: "pending" | "approved" | "declined" | "suspended"; verified: boolean; role: "owner" | "staff"; full_name: string }

const SESSION_ENDED = "That sign-in has ended. The staff ID was used on another till, or this till was changed. Enter the PIN again.";

const Ctx = createContext<AuthApi | null>(null);

// Idle lock: everyone after the business's quiet minutes (default 15, Business settings). The last activity
// time is kept on the device, so closing and reopening the browser doesn't restart the clock.
const idleMs = () => Math.max(2, getSettings().idle_lock_minutes || 15) * 60_000;
const ACTIVE_KEY = "cannapos.lastActive";
const markActive = () => { try { localStorage.setItem(ACTIVE_KEY, String(Date.now())); } catch { /* private mode */ } };
const lastActiveAt = () => Number(localStorage.getItem(ACTIVE_KEY) ?? Date.now());

// The offline lock is kept on the device too, so reloading the page or opening another tab can't get around it.
const LOCKED_KEY = "cannapos.locked";
/** False when the device couldn't store the lock (storage full or blocked): a reload would then open the till. */
const keepLock = (userId: string | null): boolean => {
  try { if (userId) localStorage.setItem(LOCKED_KEY, userId); else localStorage.removeItem(LOCKED_KEY); return localStorage.getItem(LOCKED_KEY) === userId; } catch { return false; }
};
const wasLocked = (userId: string) => { try { return localStorage.getItem(LOCKED_KEY) === userId; } catch { return false; } };

// Who was signed in last on this device, so the till keeps working when the internet drops (load-shedding).
const STAFF_KEY = "cannapos.staffCache";
interface StaffCache { userId: string; staff: Staff; canApprove: boolean }
function cachedStaff(userId: string): StaffCache | null {
  try { const c = JSON.parse(localStorage.getItem(STAFF_KEY) ?? "null") as StaffCache | null; return c?.userId === userId ? c : null; } catch { return null; }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ status: "loading" });

  // Each sign-in check gets a number; signing out (or a newer check) makes older checks stale so they can't
  // put a signed-out screen back into a signed-in state.
  const gen = useRef(0);

  const [notice, setNotice] = useState("");
  const clearNotice = useCallback(() => setNotice(""), []);

  const [locked, setLocked] = useState(false);
  // Goes up with every unlock, here or in another tab, so a lock that was still being decided on doesn't undo it.
  const unlocks = useRef(0);

  const resolve = useCallback(async (session: Session | null, fresh = false) => {
    const mine = ++gen.current;
    const set = (s: AuthState) => { if (mine === gen.current) setState(s); };
    if (!session) return set({ status: "signed-out" });
    // The idle lock also counts time the browser was closed.
    if (fresh && !wasLocked(session.user.id)) markActive();
    const { data: staff, error: staffErr } = await supabase.rpc("current_staff").single<Staff>();
    // Read after the answer is in: another tab may have been locked or unlocked while we waited.
    const kept = wasLocked(session.user.id);
    const expired = !fresh && Date.now() - lastActiveAt() >= idleMs();
    if (staffErr && isNetworkError(staffErr)) {
      // No internet: carry on as the person who was signed in, if we know them. Locked with their PIN if they were idle.
      reportNetwork(false);
      const c = cachedStaff(session.user.id);
      if (!c) return set({ status: "error", message: "Can't reach CannaPOS right now." });
      if (expired || kept) {
        if (!canPinUnlock(c.staff.staff_code) || (mine === gen.current && !keepLock(session.user.id))) { await supabase.auth.signOut({ scope: "local" }); return set({ status: "signed-out" }); }
        if (mine === gen.current) setLocked(true);
      }
      return set({ status: "ready", session, staff: c.staff, canApproveMembers: c.canApprove });
    }
    if (expired && !kept) {
      await supabase.auth.signOut({ scope: "local" });
      return set({ status: "signed-out" });
    }
    if (staffErr) return set({ status: "error", message: "Can't reach CannaPOS right now." });
    if (!staff?.id) {
      // A KingFisher Market supplier, or a supplier sign-up that still needs its password and name.
      const { data: sup, error: supErr } = await supabase.rpc("supplier_session");
      if (supErr) return set({ status: "error", message: "Can't reach CannaPOS right now." });
      const ss = sup as (SupplierSession & { claim?: boolean; contact_name?: string }) | null;
      if (ss?.claim) return set({ status: "supplier-claim", session, tradingName: ss.trading_name, contactName: ss.contact_name ?? "" });
      if (ss?.supplier_id) return set({ status: "supplier", session, supplier: ss });
      // Only an email Shane granted a licence to may set up a business (KingFisher Console).
      const { data: canSetUp, error: setUpErr } = await supabase.rpc("can_set_up");
      if (setUpErr || typeof canSetUp !== "boolean") return set({ status: "error", message: "Can't reach CannaPOS right now." });
      return set(canSetUp ? { status: "needs-setup", session } : { status: "no-access", session });
    }
    if (staff.role !== "budtender") {
      const { data: aal } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      // Testing mode (Shane, 11 Dec): the business can switch the authenticator step off. Fails safe: asks if unsure.
      const { data: mfaOn, error: mfaErr } = await supabase.rpc("mfa_required");
      if (aal?.currentLevel !== "aal2" && (mfaErr || mfaOn !== false)) {
        const { data: factors } = await supabase.auth.mfa.listFactors();
        const hasFactor = (factors?.totp ?? []).some((f) => f.status === "verified");
        return set({ status: "needs-mfa", session, staff, hasFactor });
      }
    }
    const [{ data: canApprove }, { data: sessionOk }] = await Promise.all([
      supabase.rpc("has_right", { p_right: "approve_members" }),
      staff.role === "budtender" ? supabase.rpc("session_ok") : Promise.resolve({ data: true }),
    ]);
    // A budtender session that a later PIN entry replaced can't do anything: back to the PIN page, with the reason.
    // Only a clear no ends it. A dropped connection doesn't; the check runs again every minute.
    if (sessionOk === false) {
      if (mine !== gen.current) return;
      setNotice(SESSION_ENDED);
      await supabase.auth.signOut({ scope: "local" });
      return set({ status: "signed-out" });
    }
    if (mine === gen.current) {
      try { localStorage.setItem(STAFF_KEY, JSON.stringify({ userId: session.user.id, staff, canApprove: Boolean(canApprove) } satisfies StaffCache)); } catch { /* private mode */ }
      // Locked while the internet was down: stays locked, and the effect below sends waiting sales and signs out.
      setLocked(wasLocked(session.user.id));
    }
    set({ status: "ready", session, staff, canApproveMembers: Boolean(canApprove) });
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => resolve(data.session));
    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") { gen.current++; keepLock(null); setLocked(false); setState({ status: "signed-out" }); }
      else if (event === "SIGNED_IN" || event === "MFA_CHALLENGE_VERIFIED" || event === "USER_UPDATED") {
        gen.current++; // a late answer about the session before this one must not sign this one out
        // Defer: supabase-js warns against awaiting other calls inside this callback.
        setTimeout(() => resolve(session, true), 0);
      }
    });
    return () => sub.subscription.unsubscribe();
  }, [resolve]);

  const signOut = useCallback(async () => {
    gen.current++;
    try { await supabase.rpc("staff_signed_out").then(() => undefined, () => undefined); } catch { /* offline: drops off after 3 minutes anyway */ }
    await supabase.auth.signOut({ scope: "local" });
    keepLock(null);
    setLocked(false);
    setState({ status: "signed-out" });
  }, []);

  const staffCode = state.status === "ready" ? state.staff.staff_code : "";
  const staffId = state.status === "ready" ? state.staff.id : "";
  const userId = state.status === "ready" ? state.session.user.id : "";
  const lock = useCallback(async () => {
    const before = unlocks.current;
    // Signing out without internet would leave nobody able to sign back in, so lock with the PIN instead.
    if (staffCode && canPinUnlock(staffCode)) {
      const online = await reachable();
      if (before !== unlocks.current) return;
      if (!online) {
        setLocked(true);
        if (keepLock(userId)) return;
        // The lock can't be stored, and one that a reload removes protects nothing: sign out after all. There's no internet,
        // so nothing to send or report first; the session on this device goes at once.
        gen.current++;
        await supabase.auth.signOut({ scope: "local" });
        setLocked(false);
        setState({ status: "signed-out" });
        return;
      }
    }
    const till = getTill();
    if (staffId && till) await syncOutbox(staffId, till.tillId).catch(() => 0);
    if (before !== unlocks.current) return; // the right PIN was entered while the waiting sales were being sent
    await signOut();
  }, [staffCode, staffId, userId, signOut]);
  const unlock = useCallback(() => { unlocks.current++; keepLock(null); markActive(); setLocked(false); }, []);

  // Locked or unlocked in another tab: do the same here.
  useEffect(() => {
    if (!userId) return;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== LOCKED_KEY && e.key !== null) return;
      const now = wasLocked(userId);
      if (!now) unlocks.current++;
      setLocked(now);
    };
    window.addEventListener("storage", onStorage);
    setLocked(wasLocked(userId)); // a change from just before we started listening
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  const refresh = useCallback(async () => {
    const { data } = await supabase.auth.getSession();
    await resolve(data.session);
  }, [resolve]);

  // Auto-lock after inactivity. Any mouse movement, tap, key or scroll counts as activity.
  // Uses the time of the last activity (not one long timer), so it stays correct after the tablet sleeps.
  const ready = state.status === "ready";
  const role = state.status === "ready" ? state.staff.role : null;
  useEffect(() => {
    if (!ready) return;
    void refreshSettings();
    if (locked) return; // only the PIN counts as activity on a locked till
    markActive();
    let last = 0;
    const mark = () => { const now = Date.now(); if (now - last > 5_000) { last = now; markActive(); } };
    const check = () => { if (Date.now() - lastActiveAt() >= idleMs()) void lock(); };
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
  }, [ready, role, lock, locked]);

  // Locked offline and the internet is back: send this person's waiting sales, then a normal sign-out (PIN sign-in works again).
  useEffect(() => {
    if (!ready || !locked) return;
    const go = () => { if (isOnline()) void lock(); };
    go();
    return onNetChange(go);
  }, [ready, locked, lock]);

  // Offline mode: keep the till's copy of products and members fresh, and send waiting sales when the internet is back.
  useEffect(() => {
    const till = getTill();
    if (!ready || !staffId || !till) return;
    let stopped = false;
    const sync = async () => {
      if (stopped || !isOnline()) return;
      const sent = await syncOutbox(staffId, till.tillId);
      if (sent > 0 && !stopped) void refreshSnapshot(till.tillId);
    };
    void refreshSnapshot(till.tillId).then(sync);
    const t1 = window.setInterval(() => void sync(), 30_000);
    const t2 = window.setInterval(() => { if (isOnline()) void refreshSnapshot(till.tillId); }, 10 * 60_000);
    const off = onNetChange(() => { if (isOnline()) void sync(); });
    return () => { stopped = true; window.clearInterval(t1); window.clearInterval(t2); off(); };
  }, [ready, staffId]);

  // "Still here" signal for the owner's and manager's live staff view. Also notices when this budtender signed in elsewhere.
  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    let retry = 0;
    const stillMine = async () => {
      window.clearTimeout(retry);
      const mine = gen.current;
      const { data, error } = await supabase.rpc("session_ok");
      // No answer: ask again soon, so a till that was replaced doesn't look signed in for a whole minute.
      if (error && !stopped) { window.clearTimeout(retry); retry = window.setTimeout(() => void stillMine(), 5_000); }
      if (data !== false || stopped || mine !== gen.current) return;
      gen.current++;
      setNotice(SESSION_ENDED);
      await supabase.auth.signOut({ scope: "local" });
    };
    const beat = () => { if (role === "budtender") void stillMine(); void supabase.rpc("staff_heartbeat", { p_till_id: getTill()?.tillId ?? null }).then(() => undefined, () => undefined); }; // .then() is what actually sends it
    beat();
    const t = window.setInterval(beat, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") beat(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => { stopped = true; window.clearTimeout(retry); window.clearInterval(t); document.removeEventListener("visibilitychange", onVisible); };
  }, [ready, role]);

  const api = useMemo(() => ({ state, locked, refresh, signOut, lock, unlock, notice, clearNotice }), [state, locked, refresh, signOut, lock, unlock, notice, clearNotice]);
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

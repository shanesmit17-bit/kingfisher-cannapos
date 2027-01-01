import { useSyncExternalStore } from "react";
import { SUPABASE_KEY, SUPABASE_URL } from "./supabase";

// Is CannaPOS reachable? navigator.onLine alone isn't enough: during load-shedding the Wi-Fi is often still "on"
// while the router behind it has no power. So a failed request also counts as offline, until a check gets through.
let browserOnline = typeof navigator === "undefined" ? true : navigator.onLine;
let serverDown = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const isOnline = () => browserOnline && !serverDown;

function set(next: Partial<{ browserOnline: boolean; serverDown: boolean }>) {
  const before = isOnline();
  if (next.browserOnline !== undefined) browserOnline = next.browserOnline;
  if (next.serverDown !== undefined) serverDown = next.serverDown;
  if (before !== isOnline()) emit();
  if (!isOnline()) startProbe();
}

/** Call after a request: true when the server answered (even with "no"), false on a connection failure. */
export function reportNetwork(reached: boolean) { set({ serverDown: !reached }); }

let probe: number | undefined;
function startProbe() {
  if (probe !== undefined || typeof window === "undefined") return;
  const tick = async () => {
    if (!browserOnline) return;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 6000);
      await fetch(`${SUPABASE_URL}/auth/v1/health`, { headers: { apikey: SUPABASE_KEY }, cache: "no-store", signal: ctl.signal });
      clearTimeout(t);
      set({ serverDown: false });
    } catch { /* still down */ }
    if (isOnline()) { window.clearInterval(probe); probe = undefined; }
  };
  probe = window.setInterval(() => void tick(), 15_000);
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => { set({ browserOnline: true, serverDown: false }); });
  window.addEventListener("offline", () => set({ browserOnline: false }));
}

export function useNet(): boolean {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, isOnline, () => true);
}

export function onNetChange(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/** A quick "can we reach CannaPOS right now?" check (used before signing out, which would need the internet to undo). */
export async function reachable(timeoutMs = 4000): Promise<boolean> {
  if (!browserOnline) return false;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    await fetch(`${SUPABASE_URL}/auth/v1/health`, { headers: { apikey: SUPABASE_KEY }, cache: "no-store", signal: ctl.signal });
    clearTimeout(t);
    set({ serverDown: false });
    return true;
  } catch {
    set({ serverDown: true });
    return false;
  }
}

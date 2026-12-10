import { supabase } from "./supabase";

export interface Presence { staff_id: string; till_id: string | null; signed_in_at: string | null; last_seen_at: string | null; signed_out_at: string | null }
export interface PresenceView { online: boolean; label: string; detail: string }

const ONLINE_MS = 3 * 60_000;
const time = (s: string) => new Date(s).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" });
const when = (s: string) => {
  const d = new Date(s);
  const today = new Date();
  return d.toDateString() === today.toDateString() ? `today ${time(s)}` : d.toLocaleDateString("en-ZA", { day: "numeric", month: "short" }) + ` ${time(s)}`;
};

export function describe(p: Presence | undefined, tillName: (id: string | null) => string | null): PresenceView {
  if (!p?.last_seen_at) return { online: false, label: "Never signed in", detail: "" };
  const fresh = Date.now() - new Date(p.last_seen_at).getTime() < ONLINE_MS;
  const signedOut = p.signed_out_at && (!p.signed_in_at || p.signed_out_at >= p.signed_in_at);
  if (fresh && !signedOut) {
    const till = tillName(p.till_id);
    return { online: true, label: "Signed in", detail: `${till ? `${till} · ` : ""}since ${time(p.signed_in_at ?? p.last_seen_at)}` };
  }
  return { online: false, label: "Signed out", detail: `last seen ${when(p.last_seen_at)}` };
}

export async function loadPresence(): Promise<{ presence: Presence[]; tills: { id: string; name: string }[] }> {
  const [p, t] = await Promise.all([
    supabase.from("staff_presence").select("staff_id,till_id,signed_in_at,last_seen_at,signed_out_at"),
    supabase.from("tills").select("id,name"),
  ]);
  return { presence: (p.data ?? []) as Presence[], tills: (t.data ?? []) as { id: string; name: string }[] };
}

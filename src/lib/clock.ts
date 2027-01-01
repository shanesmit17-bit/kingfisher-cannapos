import { useEffect, useState } from "react";
import { useNet } from "./net";
import type { ClockState } from "./payroll";
import { SUPABASE_KEY, SUPABASE_URL, supabase } from "./supabase";
import type { TillRegistration } from "./device";

export type ClockAction = "status" | "in" | "break" | "resume" | "out";
export const ACTION_LABEL: Record<Exclude<ClockAction, "status">, string> = { in: "Clock in", break: "Start break", resume: "End break", out: "Clock out" };

/** The staff clock on a till: checks the staff ID and PIN, never touches who is signed in. */
export async function tillClock(till: TillRegistration, code: string, pin: string, action: ClockAction): Promise<ClockState> {
  const res = await fetch(`${SUPABASE_URL}/functions/v1/staff-clock`, { method: "POST", headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
    body: JSON.stringify({ staff_code: code, pin, till_id: till.tillId, till_secret: till.tillSecret, action }) });
  const body = (await res.json().catch(() => ({}))) as ClockState;
  if (!body.state) throw new Error(body.error ?? "The staff clock is unavailable. Try again.");
  return body;
}

// A break or clock-out made while the internet is down. Only for the person already signed in on this till, in order, sent when it's back.
interface Waiting { staffId: string; action: Exclude<ClockAction, "status" | "in">; at: string; tried?: boolean }
const KEY = "cannapos.clock-waiting";
const read = (): Waiting[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Waiting[]; } catch { return []; } };
const write = (w: Waiting[]) => localStorage.setItem(KEY, JSON.stringify(w));
export const clockLater = (staffId: string, action: Waiting["action"]) => write([...read(), { staffId, action, at: new Date().toISOString() }]);
export const clockWaiting = (staffId: string) => read().filter((w) => w.staffId === staffId);

let sending = false;
async function sendWaiting(staffId: string): Promise<string | null> {
  if (sending) return null;
  sending = true;
  let problem: string | null = null;
  try {
    for (;;) {
      const all = read(), i = all.findIndex((w) => w.staffId === staffId);
      if (i < 0) break;
      const w = all[i]!;
      const { error } = await supabase.rpc("my_clock", { p_action: w.action, p_at: w.at });
      if (error && !error.code) { write(read().map((x) => (x.at === w.at && x.staffId === staffId ? { ...x, tried: true } : x))); break; } // no answer: try again later
      // After a lost answer, "you are not clocked in" simply means the first try worked.
      if (error && !(w.tried && /^You are (not clocked in|already on a break|not on a break)/.test(error.message))) problem = error.message;
      write(read().filter((x) => !(x.at === w.at && x.staffId === staffId)));
    }
  } finally { sending = false; }
  return problem;
}
/** Sends what this person clocked offline. Returns a message if something couldn't be saved. */
export function useClockQueue(staffId: string, on: boolean) {
  const online = useNet();
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!on || !online) return;
    const go = () => { if (clockWaiting(staffId).length) void sendWaiting(staffId).then((p) => { if (p) setProblem(p); }); };
    go();
    const t = window.setInterval(go, 60_000);
    return () => window.clearInterval(t);
  }, [staffId, on, online]);
  return { problem, clear: () => setProblem(null) };
}

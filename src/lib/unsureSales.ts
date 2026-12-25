// On-account and points sales whose connection dropped. They can't wait in the outbox (the server refuses them when they
// arrive late), so each is noted on the device before it is sent. The note stays, whatever happens to the cart or the tab,
// until the server has said if the sale went through; a note that needs a person to act stays until they tick it off.
import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import { isNetworkError } from "./checkout";
import { reportNetwork } from "./net";
import { changeKv, readKv } from "./offline";
import { closeLostNote, needsChecking, type UnsureSale } from "./unsureRules";

export interface SettledSale { id: string; sale_no: string; total_cents: number; change_cents: number }

const KEY = "unsure";
const listeners = new Set<() => void>();
let cache: UnsureSale[] = [];
const publish = (list: UnsureSale[]) => { cache = list; listeners.forEach((l) => l()); };

export async function getUnsure(): Promise<UnsureSale[]> {
  try { publish((await readKv<UnsureSale[]>(KEY)) ?? []); } catch { /* keep last */ }
  return cache;
}
const change = async (fn: (list: UnsureSale[]) => UnsureSale[]) => publish(await changeKv<UnsureSale[]>(KEY, (cur) => fn(cur ?? [])));

/** Before sending. Throws when the tablet can't store it: the sale must then not be sent, or nobody could follow it up. */
export const noteUnsure = (s: UnsureSale) => change((list) => [...list.filter((x) => x.ref !== s.ref), s]);
/** The answer is in, but a person still has to act on it: the note stays until they tick it off. */
export const keepOutcome = (ref: string, outcome: "saved" | "lost", saleNo?: string) =>
  change((list) => list.map((x) => (x.ref === ref ? { ...x, outcome, saleNo } : x))).catch(() => undefined);
export const forgetUnsure = (ref: string) => change((list) => list.filter((x) => x.ref !== ref)).catch(() => undefined);

/** The cart is still on screen and gets paid again, so only cash or card already taken needs a follow-up. Decided on what is stored, not on what is loaded.
 *  Throws when it can't be stored: the sale must then stay held, or the reminder about that money would be lost. */
export const closeLost = (ref: string) => change((list) => closeLostNote(list, ref));

/** Asks the server for the final answer. `undefined`: no answer yet. `null`: it did not go through, and never will. */
export async function settleSale(tillId: string, ref: string): Promise<{ sale?: SettledSale | null; error?: unknown }> {
  const { data, error } = await supabase.rpc("settle_sale", { p_till_id: tillId, p_ref: ref });
  if (error) { if (isNetworkError(error)) { reportNetwork(false); return {}; } return { error }; }
  return { sale: data as SettledSale | null };
}

/** Finds out about sales whose cart is gone. The cart on screen (`current`) is left to the checkout itself. */
export async function settleLeftBehind(tillId: string, current: string): Promise<void> {
  for (const s of (await getUnsure()).filter((x) => x.ref !== current && needsChecking(x, tillId, Date.now()))) {
    const { sale, error } = await settleSale(tillId, s.ref);
    if (error || sale === undefined) return; // tried again later
    await keepOutcome(s.ref, sale ? "saved" : "lost", sale?.sale_no);
  }
}

export function useUnsure(): UnsureSale[] {
  const [list, setList] = useState(cache);
  useEffect(() => {
    const l = () => setList(cache);
    listeners.add(l);
    // Storage is shared between tabs but this list isn't: look again whenever someone comes back to this one.
    const look = () => { if (document.visibilityState === "visible") void getUnsure(); };
    look();
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => { listeners.delete(l); window.removeEventListener("focus", look); document.removeEventListener("visibilitychange", look); };
  }, []);
  return list;
}

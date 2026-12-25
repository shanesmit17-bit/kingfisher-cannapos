import { newRef } from "./checkout";
import { onceSender, type OnceStore, type Waiting } from "./onceRules";
import { supabase } from "./supabase";

const KEY = "cannapos.unanswered";
// Without storage (full, private browsing) the list lasts until the page is reloaded.
let memory: Waiting[] | null = null;
const store: OnceStore = {
  load: () => {
    if (memory) return memory;
    try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Waiting[]; } catch { return []; }
  },
  save: (list) => {
    if (!memory) try { localStorage.setItem(KEY, JSON.stringify(list)); return; } catch { /* keep it in memory from here */ }
    memory = list;
  },
};

let last: Promise<unknown> = Promise.resolve();
function lock<T>(work: () => Promise<T>): Promise<T> {
  if (navigator.locks) return navigator.locks.request(KEY, work) as Promise<T>;
  const next = last.then(work, work); // older browsers: one at a time in this tab
  last = next.catch(() => undefined);
  return next;
}

/** Sends a request that must never happen twice. `form` is a newRef() made when the form opens. See onceRules.ts. */
export const rpcOnce = onceSender({
  rpc: (fn, args) => supabase.rpc(fn, args),
  sendAnother: (changed) => confirm(changed
    ? "The connection dropped on your last try, but it did go through and is saved with the details from then. Do you want to send this changed version too, as a second, separate one?"
    : "The connection dropped on your last try, but it did go through and is saved. Do you want to send this as a second, separate one?"),
  newRef, store, lock,
});

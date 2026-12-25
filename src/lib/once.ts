import { newRef } from "./checkout";
import { onceSender, type OnceStore, type Waiting } from "./onceRules";
import { supabase } from "./supabase";

const KEY = "cannapos.unanswered";
const store: OnceStore = {
  load: () => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as Waiting[]; } catch { return []; } },
  save: (list) => localStorage.setItem(KEY, JSON.stringify(list)), // throws when storage is full or switched off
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

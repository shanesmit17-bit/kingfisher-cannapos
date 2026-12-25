import { newRef } from "./checkout";
import { deviceStore, onceSender } from "./onceRules";
import { supabase } from "./supabase";

/** Every browser we support has Web Locks. Without them two tabs could both send, so then nothing is sent (NO_LOCK). */
const lock = async <T>(work: () => Promise<T>): Promise<T> => {
  if (!navigator.locks) throw new Error("No Web Locks");
  return await (navigator.locks.request("cannapos.unanswered", work) as Promise<T>);
};

/** Sends a request that must never happen twice. `form` is a newRef() made when the form opens. See onceRules.ts. */
export const rpcOnce = onceSender({
  rpc: (fn, args) => supabase.rpc(fn, args),
  sendAnother: (changed) => confirm(changed
    ? "The connection dropped on your last try, but it did go through and is saved with the details from then. Do you want to send this changed version too, as a second, separate one?"
    : "The connection dropped on your last try, but it did go through and is saved. Do you want to send this as a second, separate one?"),
  newRef, store: deviceStore(() => localStorage), lock,
});

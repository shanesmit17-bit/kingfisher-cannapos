import { newRef } from "./checkout";
import { onceSender } from "./onceRules";
import { supabase } from "./supabase";

/** Sends a request that must never happen twice. `form` is a newRef() made when the form opens. See onceRules.ts. */
export const rpcOnce = onceSender(
  (fn, args) => supabase.rpc(fn, args),
  (changed) => confirm(changed
    ? "The connection dropped on your last try, but it did go through and is saved with the details from then. Do you want to send this changed version too, as a second, separate one?"
    : "The connection dropped on your last try, but it did go through and is saved. Do you want to send this as a second, separate one?"),
  newRef,
);

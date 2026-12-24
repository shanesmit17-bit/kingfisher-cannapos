import { isNetworkError, newRef } from "./checkout";
import { supabase } from "./supabase";

// Requests that must never happen twice (refunds, tab payments, deliveries, market orders). When the connection drops
// we can't know if the first try got through, so pressing the button again sends the same reference and the server
// answers with the first result. After 10 minutes, or once there is an answer, the same details count as something new.
const waiting = new Map<string, { ref: string; at: number }>();

export async function rpcOnce(fn: string, args: Record<string, unknown>) {
  const key = fn + JSON.stringify(args);
  const old = waiting.get(key);
  const ref = old && Date.now() - old.at < 10 * 60_000 ? old.ref : newRef();
  waiting.set(key, { ref, at: Date.now() });
  const res = await supabase.rpc(fn, { p_ref: ref, ...args });
  if (!res.error || !isNetworkError(res.error)) waiting.delete(key);
  return res;
}

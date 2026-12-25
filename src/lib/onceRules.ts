// Requests that must never happen twice (refunds, tab payments, deliveries, market orders). When the connection drops
// we can't know if the first try got through. Every try carries a reference, and the server does the work once for each.
// - Pressed again in the same open form: a retry. It sends the same reference and gets the first answer back.
// - The same details from a form opened later, or changed details in the same form: could be meant as a second one. The
//   server is asked about the first try. If it went through, the person decides. If not, it can't turn up later any more.
//   Saying no with changed details is not a success: what was changed was never sent, so the form must keep it.
export interface OnceError { message: string; code?: string }
export interface OnceResult { data: unknown; error: OnceError | null; status?: number }
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<OnceResult>;
interface Waiting { form: string; fn: string; key: string; ref: string }

export const NOT_SENT = "Your earlier try is saved as it was then. The changes you made since are not sent.";

export function onceSender(rpc: Rpc, sendAnother: (changed: boolean) => boolean, newRef: () => string) {
  const waiting = new Set<Waiting>();
  return async (form: string, fn: string, args: Record<string, unknown>): Promise<OnceResult> => {
    const key = JSON.stringify(args);
    let me = [...waiting].find((w) => w.form === form && w.fn === fn && w.key === key);
    if (!me) {
      for (const w of [...waiting].filter((x) => x.fn === fn && (x.form === form || x.key === key))) {
        const { data, error } = await rpc("settle_once", { p_ref: w.ref });
        if (error) return { data: null, error };
        const first = data as { done: boolean; result: unknown };
        const changed = w.key !== key;
        if (first.done && !sendAnother(changed)) {
          if (changed) return { data: null, error: { message: NOT_SENT, code: "P0001" } }; // still waiting: the next press asks again
          waiting.delete(w);
          return { data: first.result, error: null };
        }
        waiting.delete(w);
      }
      me = { form, fn, key, ref: newRef() };
      waiting.add(me);
    }
    const res = await rpc(fn, { p_ref: me.ref, ...args });
    // Only the database itself answers with a code. Anything else (no connection, a gateway page) leaves it open.
    if (!res.error || (res.error.code && res.status !== 0)) waiting.delete(me);
    return res;
  };
}

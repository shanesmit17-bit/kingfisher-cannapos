// Requests that must never happen twice (refunds, tab payments, deliveries, market orders). When the connection drops
// we can't know if the first try got through. Every try carries a reference, and the server does the work once for each.
// Tries without an answer are remembered on the device, so this also works after a reload.
// - Pressed again in the same open form: a retry. It sends the same reference and gets the first answer back.
// - The same details from a form opened later, or changed details in the same form: could be meant as
//   a second one. The server is asked about the first try. If it went through, the person decides. If not, it can't turn up
//   later any more.
//   Saying no with changed details is not a success: what was changed was never sent, so the form must keep it.
export interface OnceError { message: string; code?: string }
export interface OnceResult { data: unknown; error: OnceError | null; status?: number }
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<OnceResult>;
/** A try without an answer yet. `sum` is a fingerprint of the details: they can hold member ids, which aren't kept on the device. */
export interface Waiting { form: string; fn: string; sum: string; ref: string; at: number }
export interface OnceStore { load: () => Waiting[]; save: (list: Waiting[]) => void }

export const NOT_SENT = "Your earlier try is saved as it was then. The changes you made since are not sent.";
export const NOT_SENT_HIDDEN = "Your earlier try is saved, at a shop you can't open now. Nothing new was sent.";
const KEEP_MS = 6 * 24 * 3600_000; // the server knows a reference for 7 days

const fingerprint = async (ref: string, key: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ref}|${key}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");

export interface OnceDeps {
  rpc: Rpc;
  sendAnother: (changed: boolean) => boolean;
  newRef: () => string;
  store: OnceStore;
  /** One at a time, also across tabs: two forms asking about the same try must not each send a replacement. */
  lock: <T>(work: () => Promise<T>) => Promise<T>;
}

export function onceSender({ rpc, sendAnother, newRef, store, lock }: OnceDeps) {
  const waiting = () => store.load().filter((w) => w.at > Date.now() - KEEP_MS);
  const drop = (ref: string) => store.save(waiting().filter((w) => w.ref !== ref));

  /** The reference to send with, or the answer when nothing should be sent. */
  async function prepare(form: string, fn: string, key: string): Promise<{ ref: string } | { answer: OnceResult }> {
    const mine: { w: Waiting; same: boolean }[] = [];
    for (const w of waiting()) if (w.fn === fn) {
      const same = w.sum === await fingerprint(w.ref, key);
      if (same || w.form === form) mine.push({ w, same });
    }
    const retry = mine.find((x) => x.same && x.w.form === form);
    if (retry) return { ref: retry.w.ref };
    for (const { w, same } of mine) {
      const { data, error } = await rpc("settle_once", { p_ref: w.ref });
      if (error) return { answer: { data: null, error } };
      const first = data as { done: boolean; hidden?: boolean; result?: unknown };
      if (first.done && !sendAnother(!same)) {
        // Still waiting: the next press asks again.
        if (!same || first.hidden) return { answer: { data: null, error: { message: first.hidden ? NOT_SENT_HIDDEN : NOT_SENT, code: "P0001" } } };
        drop(w.ref);
        return { answer: { data: first.result, error: null } };
      }
      drop(w.ref);
    }
    const ref = newRef();
    const sum = await fingerprint(ref, key);
    store.save([...waiting(), { form, fn, sum, ref, at: Date.now() }]); // kept before sending: the page can close at any moment
    return { ref };
  }

  return async (form: string, fn: string, args: Record<string, unknown>): Promise<OnceResult> => {
    const go = await lock(() => prepare(form, fn, JSON.stringify(args)));
    if ("answer" in go) return go.answer;
    const res = await rpc(fn, { p_ref: go.ref, ...args });
    // Only the database itself answers with a code. Anything else (no connection, a gateway page) leaves it open.
    if (!res.error || (res.error.code && res.status !== 0)) drop(go.ref);
    return res;
  };
}

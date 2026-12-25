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
/** A try without an answer yet, or answered (`doneAt`) a moment ago: someone who pressed before that answer didn't know it. `sum` is a fingerprint of the details: they can hold member ids, which aren't kept on the device. */
export interface Waiting { form: string; fn: string; sum: string; ref: string; at: number; doneAt?: number }
/** `save` throws when the device can't store it. */
export interface OnceStore { load: () => Waiting[]; save: (list: Waiting[]) => void }

export const NOT_SENT = "Your earlier try is saved as it was then. The changes you made since are not sent.";
export const NOT_SENT_HIDDEN = "Your earlier try is saved, at a shop you can't open now. Nothing new was sent.";
export const NO_STORAGE = "This device couldn't store the request (storage full or private browsing), so nothing was sent. Free up some space or use another device.";
const DONE_MS = 3600_000;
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
  const waiting = () => store.load().filter((w) => w.at > Date.now() - KEEP_MS && !(w.doneAt && w.doneAt < Date.now() - DONE_MS));
  const change = (list: Waiting[]) => { try { store.save(list); } catch { /* it stays listed: the server is asked about it again */ } };
  const drop = (ref: string) => change(waiting().filter((w) => w.ref !== ref));
  const answered = (ref: string) => change(waiting().map((w) => (w.ref === ref ? { ...w, doneAt: Date.now() } : w)));

  /** The reference to send with, or the answer when nothing should be sent. */
  async function prepare(form: string, fn: string, key: string, known: Set<string>): Promise<{ ref: string } | { answer: OnceResult }> {
    const mine: { w: Waiting; same: boolean }[] = [];
    for (const w of waiting()) if (w.fn === fn && !known.has(w.ref)) {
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
        answered(w.ref);
        return { answer: { data: first.result, error: null } };
      }
      if (first.done) answered(w.ref); else drop(w.ref);
    }
    const ref = newRef();
    const sum = await fingerprint(ref, key);
    // Kept before sending: the page can close at any moment. Without that a lost answer could turn into a second one.
    try { store.save([...waiting(), { form, fn, sum, ref, at: Date.now() }]); }
    catch { return { answer: { data: null, error: { message: NO_STORAGE, code: "P0001" } } }; }
    return { ref };
  }

  return async (form: string, fn: string, args: Record<string, unknown>): Promise<OnceResult> => {
    // Before waiting for our turn: what was answered already when this was pressed. Anything answered later is an overlap.
    const known = new Set(waiting().filter((w) => w.doneAt).map((w) => w.ref));
    const go = await lock(() => prepare(form, fn, JSON.stringify(args), known));
    if ("answer" in go) return go.answer;
    const res = await rpc(fn, { p_ref: go.ref, ...args });
    // Only the database itself answers with a code. Anything else (no connection, a gateway page) leaves it open.
    if (!res.error) answered(go.ref);
    else if (res.error.code && res.status !== 0) drop(go.ref);
    return res;
  };
}

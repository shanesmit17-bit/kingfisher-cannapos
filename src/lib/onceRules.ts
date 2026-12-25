// Requests that must never happen twice (refunds, tab payments, deliveries, market orders). When the connection drops
// we can't know if the first try got through. Every try carries a reference, and the server does the work once for each.
// Tries without an answer are remembered on the device, so this also works after a reload.
// - Pressed again in the same open form: a retry. It sends the same reference and gets the first answer back.
// - The same details from a form opened later, or changed details in the same form: could be meant as
//   a second one. The server is asked about the first try. If it went through, the person decides. If not, it can't turn up
//   later any more.
//   Saying no with changed details is not a success: what was changed was never sent, so the form must keep it.
// - After a refused retry: also asked first, since an earlier send may have gone through.
export interface OnceError { message: string; code?: string }
export interface OnceResult { data: unknown; error: OnceError | null; status?: number }
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<OnceResult>;
/** A try without an answer yet, or answered (`doneAt`) a moment ago: someone who pressed before that answer didn't know it. `sum` is a fingerprint of the details: they can hold member ids, which aren't kept on the device. */
/** `retried`: sent more than once. `refused`: a retry was refused, so whoever pressed it doesn't know if another send went through: the server is asked first. */
export interface Waiting { form: string; fn: string; sum: string; ref: string; at: number; doneAt?: number; retried?: boolean; refused?: boolean }
/** `put` throws when the device can't store it. */
export interface OnceStore { load: () => Waiting[]; put: (w: Waiting) => void; remove: (ref: string) => void }

const PREFIX = "cannapos.unanswered.";
/** Every try has its own key. In one shared list, two tabs writing at the same moment could wipe out each other's try. */
export function deviceStore(storage: () => Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">): OnceStore {
  return {
    load: () => {
      const s = storage();
      const keys = Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k): k is string => !!k?.startsWith(PREFIX));
      return keys.flatMap((k) => { try { const w = JSON.parse(s.getItem(k) ?? "null") as Waiting | null; return w ? [w] : []; } catch { return []; } })
        .sort((a, b) => a.at - b.at);
    },
    put: (w) => storage().setItem(PREFIX + w.ref, JSON.stringify(w)), // throws when storage is full or switched off
    remove: (ref) => storage().removeItem(PREFIX + ref),
  };
}

export const NOT_SENT = "Your earlier try is saved as it was then. The changes you made since are not sent.";
export const NOT_SENT_HIDDEN = "Your earlier try is saved, at a shop you can't open now. Nothing new was sent.";
export const NO_STORAGE = "This device couldn't store the request (storage full or private browsing), so nothing was sent. Free up some space or use another device.";
export const NO_LOCK = "This browser couldn't check for earlier tries, so nothing was sent. Reload the page or update the browser, then try again.";
const DONE_MS = 3600_000;
const KEEP_MS = 6 * 24 * 3600_000; // the server knows a reference for 7 days

const fingerprint = async (ref: string, key: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ref}|${key}`)))].map((b) => b.toString(16).padStart(2, "0")).join("");

export interface OnceDeps {
  rpc: Rpc;
  sendAnother: (changed: boolean) => boolean;
  newRef: () => string;
  store: OnceStore;
  /** One at a time, also across tabs: two forms asking about the same try must not each send a replacement. Rejects when the browser can't do that. */
  lock: <T>(work: () => Promise<T>) => Promise<T>;
}

export function onceSender({ rpc, sendAnother, newRef, store, lock }: OnceDeps) {
  const old = (w: Waiting) => w.at <= Date.now() - KEEP_MS || (!!w.doneAt && w.doneAt < Date.now() - DONE_MS);
  const waiting = () => store.load().filter((w) => { if (old(w)) store.remove(w.ref); return !old(w); });
  // Both only touch their own try, never someone else's.
  const drop = (w: Waiting) => store.remove(w.ref);
  /** The person knows what became of it. */
  const settled = (w: Waiting) => { try { store.put({ ...w, doneAt: Date.now() }); } catch { /* it stays listed: the server is asked about it again */ } };
  // On top of what is stored now: another send of the same try can have changed it since. After a refused retry it stays open.
  const answered = (sent: Waiting) => { const w = waiting().find((x) => x.ref === sent.ref) ?? sent; if (!w.refused) settled(w); };

  /** The try to send, or the answer when nothing should be sent. */
  async function prepare(form: string, fn: string, key: string, known: Set<string>): Promise<{ w: Waiting } | { answer: OnceResult }> {
    const mine: { w: Waiting; same: boolean }[] = [];
    // `known` no longer counts when a refused retry reopened it while we waited for our turn.
    for (const w of waiting()) if (w.fn === fn && !(w.doneAt && known.has(w.ref))) {
      const same = w.sum === await fingerprint(w.ref, key);
      if (same || w.form === form) mine.push({ w, same });
    }
    const retry = mine.find((x) => x.same && x.w.form === form && !x.w.refused);
    if (retry) {
      const w = { ...retry.w, retried: true };
      try { store.put(w); } catch { return { answer: { data: null, error: { message: NO_STORAGE, code: "P0001" } } }; }
      return { w };
    }
    for (const { w, same } of mine) {
      const { data, error } = await rpc("settle_once", { p_ref: w.ref });
      if (error) return { answer: { data: null, error } };
      const first = data as { done: boolean; hidden?: boolean; result?: unknown };
      if (first.done && !sendAnother(!same)) {
        // Still waiting: the next press asks again.
        if (!same || first.hidden) return { answer: { data: null, error: { message: first.hidden ? NOT_SENT_HIDDEN : NOT_SENT, code: "P0001" } } };
        settled(w);
        return { answer: { data: first.result, error: null } };
      }
      if (first.done) settled(w); else drop(w);
    }
    const ref = newRef();
    const w: Waiting = { form, fn, sum: await fingerprint(ref, key), ref, at: Date.now() };
    // Kept before sending: the page can close at any moment. Without that a lost answer could turn into a second one.
    try { store.put(w); }
    catch { return { answer: { data: null, error: { message: NO_STORAGE, code: "P0001" } } }; }
    return { w };
  }

  return async (form: string, fn: string, args: Record<string, unknown>): Promise<OnceResult> => {
    // Before waiting for our turn: what was answered already when this was pressed. Anything answered later is an overlap.
    let go: Awaited<ReturnType<typeof prepare>>;
    try {
      const known = new Set(waiting().filter((w) => w.doneAt).map((w) => w.ref));
      go = await lock(() => prepare(form, fn, JSON.stringify(args), known));
    } catch { return { data: null, error: { message: NO_LOCK, code: "P0001" } }; }
    if ("answer" in go) return go.answer;
    const res = await rpc(fn, { p_ref: go.w.ref, ...args });
    // Only the database itself answers with a code. Anything else (no connection, a gateway page) leaves it open.
    if (!res.error) answered(go.w);
    // A refusal settles a try that was sent once. After a retry it says nothing about the sends before it (the person may have
    // lost access to the shop since), so the try is open again, also when another send got its answer meanwhile.
    // In turn with `prepare`, which marks a retry; the answer needn't wait for it.
    else if (res.error.code && res.status !== 0) {
      const { ref } = go.w;
      void lock(async () => {
        const w = waiting().find((x) => x.ref === ref);
        if (w?.retried) store.put({ ...w, refused: true, doneAt: undefined }); else if (w) drop(w);
      }).catch(() => { /* it stays listed */ });
    }
    return res;
  };
}

// Requests that must never happen twice (refunds, tab payments, deliveries, market orders). When the connection drops
// we can't know if the first try got through. Every try carries a reference, and the server does the work once for each.
// Tries are remembered on the device until everyone who sent them knows the outcome, so this also works after a reload.
// - Pressed again in the same open form, and nobody got an answer yet: a retry. It sends the same reference and gets the first answer back.
// - Anything else that looks like an open try (the same details from a form opened later, changed details in the same form,
//   a try that was answered elsewhere): could be meant as a second one. The server is asked about the first try. If it went
//   through, the person decides. If not, it can't turn up later any more.
//   Saying no with changed details is not a success: what was changed was never sent, so the form must keep it.
export interface OnceError { message: string; code?: string }
export interface OnceResult { data: unknown; error: OnceError | null; status?: number }
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<OnceResult>;
/** One try. `sum` is a fingerprint of the details: they can hold member ids, which aren't kept on the device.
 *  A try can be sent more than once (retries), and each send has its own id. `busy`: sends without an outcome yet (or whose page was
 *  closed). `unsure`: sends that ended without telling the person if the try went through (no answer, or a retry was refused).
 *  Only when both are empty and `doneAt` is set does everyone know, and is the same thing again a new one. */
export interface Waiting { form: string; fn: string; sum: string; ref: string; at: number; busy: string[]; unsure: string[]; doneAt?: number }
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
const DAY_MS = 24 * 3600_000;
const RETRY_MS = 6 * DAY_MS; // the server knows a reference for 7 days; sending it again after that would do the work again
const KEEP_MS = 8 * DAY_MS; // asking about it is always safe, so it stays listed until the server has surely forgotten it
const WAIT_MS = 1000;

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
  const closed = (w: Waiting) => !!w.doneAt && !w.busy.length && !w.unsure.length;
  const old = (w: Waiting) => w.at <= Date.now() - KEEP_MS || (closed(w) && w.doneAt! < Date.now() - DONE_MS);
  const waiting = () => store.load().filter((w) => { if (old(w)) store.remove(w.ref); return !old(w); });

  /** The send to do, or the answer when nothing should be sent. */
  async function prepare(form: string, fn: string, key: string, known: Set<string>): Promise<{ w: Waiting; send: string } | { answer: OnceResult }> {
    const say = (message: string) => ({ answer: { data: null, error: { message, code: "P0001" } } });
    const send = newRef();
    // Kept before sending: the page can close at any moment. Without that a lost answer could turn into a second one.
    const keep = (w: Waiting) => { try { store.put(w); } catch { return say(NO_STORAGE); } return { w, send }; };

    const mine: { w: Waiting; same: boolean }[] = [];
    // `known` no longer counts when a send of it ended without an answer while we waited for our turn.
    for (const w of waiting()) if (w.fn === fn && !(closed(w) && known.has(w.ref))) {
      const same = w.sum === await fingerprint(w.ref, key);
      if (same || w.form === form) mine.push({ w, same });
    }
    const retry = mine.find(({ w, same }) => same && w.form === form && !w.doneAt && w.at > Date.now() - RETRY_MS);
    if (retry) return keep({ ...retry.w, busy: [...retry.w.busy, send] });
    for (const { w, same } of mine) {
      const { data, error } = await rpc("settle_once", { p_ref: w.ref });
      if (error) return { answer: { data: null, error } };
      const first = data as { done: boolean; hidden?: boolean; result?: unknown };
      // Still open: the next press asks again.
      if (first.done && !sendAnother(!same)) {
        if (!same || first.hidden) return say(first.hidden ? NOT_SENT_HIDDEN : NOT_SENT);
        try { store.put({ ...w, busy: [], unsure: [], doneAt: Date.now() }); } catch { /* still open */ }
        return { answer: { data: first.result, error: null } };
      }
      try { if (first.done) store.put({ ...w, busy: [], unsure: [], doneAt: Date.now() }); else store.remove(w.ref); } catch { /* still open */ }
    }
    const ref = newRef();
    return keep({ form, fn, sum: await fingerprint(ref, key), ref, at: Date.now(), busy: [send], unsure: [] });
  }

  /** Writes down how a send ended. When this doesn't happen (page closed, storage gone) the try simply stays open. */
  function finish(before: Waiting, send: string, end: "answered" | "refused" | "lost") {
    const w = waiting().find((x) => x.ref === before.ref);
    if (!w) return;
    const busy = w.busy.filter((x) => x !== send);
    // The answer also settles the sends that had already failed when this one was pressed, not the ones that failed since.
    if (end === "answered") store.put({ ...w, busy, unsure: w.unsure.filter((x) => !before.unsure.includes(x)), doneAt: Date.now() });
    // A refusal settles a try that was sent once. Otherwise it says nothing about the other sends (the person may have lost access to the shop since).
    else if (end === "refused" && !w.doneAt && !busy.length && !w.unsure.length) store.remove(w.ref);
    else store.put({ ...w, busy, unsure: [...w.unsure, send] });
  }

  return async (form: string, fn: string, args: Record<string, unknown>): Promise<OnceResult> => {
    let go: Awaited<ReturnType<typeof prepare>>;
    try {
      // Before waiting for our turn: what everyone knew the outcome of when this was pressed. Anything answered later is an overlap.
      const known = new Set(waiting().filter(closed).map((w) => w.ref));
      go = await lock(() => prepare(form, fn, JSON.stringify(args), known));
    } catch { return { data: null, error: { message: NO_LOCK, code: "P0001" } }; }
    if ("answer" in go) return go.answer;
    const { w, send } = go;
    const res = await rpc(fn, { p_ref: w.ref, ...args });
    // Only the database itself answers with a code. Anything else (no connection, a gateway page) leaves it open.
    const end = !res.error ? "answered" : res.error.code && res.status !== 0 ? "refused" : "lost";
    // The person gets the outcome within a second, even when another tab holds the lock with a question on screen.
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      lock(async () => finish(w, send, end)).catch(() => { /* still open */ }),
      new Promise((r) => { timer = setTimeout(r, WAIT_MS); }),
    ]);
    clearTimeout(timer);
    return res;
  };
}

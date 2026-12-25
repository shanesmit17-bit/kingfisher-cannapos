import test from "node:test";
import assert from "node:assert/strict";
import { deviceStore, NO_LOCK, NO_STORAGE, NOT_SENT, onceSender as make, type OnceDeps, type OnceResult } from "../src/lib/onceRules.ts";

let refs = 0;
/** `device`: what is kept on the device. Giving the same one to a second sender is a reload (or another tab). */
const newDevice = () => { const kept = new Map<string, string>(); let last: Promise<unknown> = Promise.resolve();
  return { ...deviceStore(() => ({ get length() { return kept.size; }, key: (i) => [...kept.keys()][i] ?? null, getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } })),
    lock: <T>(w: () => Promise<T>) => { const n = last.then(w, w); last = n.catch(() => undefined); return n; } }; };
const onceSender = (rpc: OnceDeps["rpc"], ask: (changed: boolean) => boolean, device = newDevice()) =>
  make({ rpc, sendAnother: ask, newRef: () => `r${++refs}`, store: device, lock: device.lock });

const lost: OnceResult = { data: null, error: { message: "Failed to fetch", code: "" }, status: 0 };

/** A server that does each reference once. `drop`: what the next answers turn into (the work itself is still done unless `reach` is false). */
function server() {
  const s = { done: new Map<string, unknown>(), closed: new Set<string>(), drop: [] as { reach: boolean; as: OnceResult }[], n: 0 };
  const rpc = async (fn: string, args: Record<string, unknown>): Promise<OnceResult> => {
    const ref = String(args.p_ref);
    if (fn === "settle_once") {
      if (!s.done.has(ref)) s.closed.add(ref);
      return { data: { done: s.done.has(ref), result: s.done.get(ref) ?? null }, error: null, status: 200 };
    }
    const d = s.drop.shift();
    if (d && !d.reach) return d.as;
    if (s.closed.has(ref)) return { data: null, error: { message: "This was already sent.", code: "P0001" }, status: 400 };
    if (!s.done.has(ref)) s.done.set(ref, ++s.n);
    return d ? d.as : { data: s.done.get(ref), error: null, status: 200 };
  };
  return { s, rpc };
}

test("pressing again in the same form after a lost answer does the work once", async () => {
  const { s, rpc } = server(); const send = onceSender(rpc, () => assert.fail("no question for a retry"));
  s.drop = [{ reach: true, as: lost }];
  assert.ok((await send("f1", "pay", { a: 20 })).error);
  assert.equal((await send("f1", "pay", { a: 20 })).data, 1);
  assert.equal(s.n, 1);
});
test("the same details from a new form: the person decides, and a second one is really done", async () => {
  for (const again of [true, false]) {
    const { s, rpc } = server(); const send = onceSender(rpc, () => again);
    s.drop = [{ reach: true, as: lost }];
    await send("f1", "pay", { a: 20 });
    assert.equal((await send("f2", "pay", { a: 20 })).data, again ? 2 : 1);
    assert.equal(s.n, again ? 2 : 1);
  }
});
test("changed details: saying no is not a success, and saying yes later still sends them", async () => {
  let again = false; const asked: boolean[] = [];
  const { s, rpc } = server(); const send = onceSender(rpc, (changed) => { asked.push(changed); return again; });
  s.drop = [{ reach: true, as: lost }];
  await send("f1", "order", { items: 1 });
  const no = await send("f1", "order", { items: 2 });
  assert.equal(no.data, null);
  assert.equal(no.error?.message, NOT_SENT);
  assert.equal(s.n, 1);
  again = true;
  assert.equal((await send("f1", "order", { items: 2 })).data, 2);
  assert.deepEqual(asked, [true, true]);
});
test("a first try that never arrived is closed off, without a question", async () => {
  const { s, rpc } = server(); const send = onceSender(rpc, () => assert.fail("nothing went through"));
  s.drop = [{ reach: false, as: lost }];
  await send("f1", "pay", { a: 20 });
  assert.equal((await send("f1", "pay", { a: 25 })).data, 1);
  assert.equal(s.closed.size, 1);
});
test("a gateway error page counts as no answer, a refusal by the database as an answer", async () => {
  const { s, rpc } = server(); const send = onceSender(rpc, () => assert.fail("no question"));
  s.drop = [{ reach: true, as: { data: null, error: { message: "Bad Gateway" }, status: 502 } }];
  await send("f1", "pay", { a: 20 });
  await send("f1", "pay", { a: 20 });
  assert.equal(s.n, 1);
  s.drop = [{ reach: false, as: { data: null, error: { message: "Not allowed", code: "P0001" }, status: 400 } }];
  await send("f3", "pay", { a: 30 });
  await send("f4", "pay", { a: 30 });
  assert.equal(s.closed.size, 0);
});
test("two payments of the same amount, both answered, are two payments", async () => {
  const { s, rpc } = server(); const send = onceSender(rpc, () => assert.fail("no question"));
  await send("f1", "pay", { a: 20 }); await send("f1", "pay", { a: 20 });
  assert.equal(s.n, 2);
});
test("after a reload a lost try is still known, without keeping its details on the device", async () => {
  const { s, rpc } = server(); const device = newDevice();
  s.drop = [{ reach: true, as: lost }];
  await onceSender(rpc, () => assert.fail("nothing to ask yet"), device)("f1", "pay", { member: "m-123" });
  assert.ok(!JSON.stringify(device.load()).includes("m-123"));
  let asked = 0; const send = onceSender(rpc, () => { asked++; return false; }, device);
  assert.equal((await send("f2", "pay", { member: "m-123" })).data, 1);
  assert.deepEqual([s.n, asked, device.load().filter((w) => !w.doneAt).length], [1, 1, 0]);
});
test("two forms asking about the same lost try at once send one replacement", async () => {
  const { s, rpc } = server(); const send = onceSender(rpc, () => false);
  s.drop = [{ reach: false, as: lost }];
  await send("f1", "order", { a: 1 });
  await Promise.all([send("f2", "order", { a: 1 }), send("f3", "order", { a: 1 })]);
  assert.equal(s.n, 1);
});
test("a saved try at a shop this person can't open any more: nothing is sent unless they say so", async () => {
  const { s, rpc } = server(); let again = false;
  const send = onceSender(async (fn, args) => (fn === "settle_once" ? { data: { done: true, hidden: true }, error: null, status: 200 } : rpc(fn, args)), () => again);
  s.drop = [{ reach: true, as: lost }];
  await send("f1", "order", { a: 1 });
  assert.ok((await send("f2", "order", { a: 1 })).error);
  assert.equal(s.n, 1);
  again = true;
  assert.equal((await send("f2", "order", { a: 1 })).data, 2);
});
test("someone who pressed before another form's answer came in is asked, even when their turn comes after it", async (t) => {
  t.mock.method(Date, "now", () => 1_800_000_000_000); // all in the same millisecond: the order may not depend on the clock
  for (const again of [false, true]) {
    const { s, rpc } = server(); const device = newDevice(); let asked = 0;
    await onceSender(rpc, () => assert.fail("nothing to ask"), device)("f1", "order", { a: 1 }); // an older, answered order is no reason to ask
    let turn = () => {}; const held = new Promise<void>((r) => { turn = r; });
    const late = make({ rpc, sendAnother: () => { asked++; return again; }, newRef: () => `r${++refs}`, store: device, lock: async (w) => { await held; return w(); } });
    const c = late("f3", "order", { a: 1 });
    await onceSender(rpc, () => assert.fail("nothing to ask"), device)("f2", "order", { a: 1 });
    turn();
    assert.equal((await c).data, again ? 3 : 2);
    assert.deepEqual([s.n, asked], [again ? 3 : 2, 1]);
  }
});
test("nothing is sent when the device can't remember the try", async () => {
  const { s, rpc } = server();
  const send = onceSender(rpc, () => true, { ...newDevice(), put: () => { throw new Error("QuotaExceededError"); } });
  assert.equal((await send("f1", "order", { a: 1 })).error?.message, NO_STORAGE);
  assert.equal(s.n, 0);
});
test("nothing is sent when the browser can't keep tabs apart", async () => {
  const { s, rpc } = server();
  const send = onceSender(rpc, () => true, { ...newDevice(), lock: () => Promise.reject(new Error("No Web Locks")) });
  assert.equal((await send("f1", "order", { a: 1 })).error?.message, NO_LOCK);
  assert.equal(s.n, 0);
});
test("a try another tab saves while this one is writing its answer is not wiped out", async () => {
  for (const as of [undefined, { data: null, error: { message: "Not allowed", code: "P0001" }, status: 400 }]) {
    const { s, rpc } = server(); const device = newDevice();
    const other = { form: "f9", fn: "order", sum: "x", ref: "other", at: Date.now() };
    // The other tab's try lands right after every read, so this tab never knows about it when it writes.
    const racing = { ...device, load: () => { const seen = device.load().filter((w) => w.ref !== "other"); device.put(other); return seen; } };
    if (as) s.drop = [{ reach: false, as }];
    await onceSender(rpc, () => assert.fail("no question"), racing)("f1", "order", { a: 1 });
    assert.ok(device.load().some((w) => w.ref === "other" && !w.doneAt));
  }
});
test("a refused retry keeps the first try, so what it did is still found later", async () => {
  const { s, rpc } = server(); let access = true; let asked = 0;
  const send = onceSender(async (fn, args) => (access ? rpc(fn, args) : { data: null, error: { message: "Not your shop.", code: "P0001" }, status: 400 }), () => { asked++; return false; });
  s.drop = [{ reach: true, as: lost }];
  await send("f1", "order", { a: 1 });
  access = false;
  assert.equal((await send("f1", "order", { a: 1 })).error?.message, "Not your shop.");
  access = true;
  assert.equal((await send("f1", "order", { a: 1 })).data, 1);
  assert.deepEqual([s.n, asked], [1, 0]);
});
test("a first send refused while its retry is still under way doesn't forget the try", async () => {
  const { s, rpc } = server(); const device = newDevice(); let refuse = () => {}; let first = true; let asked = 0;
  const slow: OnceDeps["rpc"] = (fn, args) => {
    if (!first) return rpc(fn, args);
    first = false;
    return new Promise((r) => { refuse = () => r({ data: null, error: { message: "Not enough stock", code: "P0001" }, status: 400 }); });
  };
  const send = onceSender(slow, () => { asked++; return false; }, device);
  const a = send("f1", "order", { a: 1 });
  while (first) await new Promise((r) => setImmediate(r));
  s.drop = [{ reach: true, as: lost }];
  await send("f1", "order", { a: 1 }); // goes through, but its answer is lost
  refuse(); await a;
  assert.equal((await send("f1", "order", { a: 1 })).data, 1);
  assert.deepEqual([s.n, asked], [1, 0]);
});
test("a retry refused while the first send goes through: the next press asks, whichever answer came first", async () => {
  const no: OnceResult = { data: null, error: { message: "Not your shop.", code: "P0001" }, status: 400 };
  for (const refusedFirst of [true, false]) for (const again of [true, false]) {
    const { s, rpc } = server(); const device = newDevice(); const sent: ((r: OnceResult) => void)[] = []; let asked = 0; let held = true;
    const slow: OnceDeps["rpc"] = (fn, args) => {
      if (!held || fn === "settle_once") return rpc(fn, args);
      if (!sent.length) void rpc(fn, args); // the first send does the work
      return new Promise((r) => { sent.push(r); });
    };
    const send = onceSender(slow, () => { asked++; return again; }, device);
    const until = async (n: number) => { while (sent.length < n) await new Promise((r) => setImmediate(r)); };
    const a = send("f1", "order", { a: 1 }); await until(1);
    const b = send("f1", "order", { a: 1 }); await until(2);
    const done: OnceResult = { data: 1, error: null, status: 200 };
    const answers = [async () => { sent[1](no); assert.ok((await b).error); }, async () => { sent[0](done); assert.equal((await a).data, 1); }];
    for (const answer of refusedFirst ? answers : answers.reverse()) await answer();
    held = false;
    assert.equal((await send("f1", "order", { a: 1 })).data, again ? 2 : 1);
    assert.deepEqual([s.n, asked], [again ? 2 : 1, 1]);
    await send("f1", "order", { a: 1 }); // settled now: a new one, without a question
    assert.deepEqual([s.n, asked], [again ? 3 : 2, 1]);
  }
});
test("pressing again while a refused retry still waits for its turn to reopen the try: the person is asked", async () => {
  for (const again of [true, false]) {
    const { s, rpc } = server(); const device = newDevice(); const sent: ((r: OnceResult) => void)[] = []; let asked = 0; let held = true;
    const slow: OnceDeps["rpc"] = (fn, args) => {
      if (!held || fn === "settle_once") return rpc(fn, args);
      if (!sent.length) void rpc(fn, args); // the first send does the work
      return new Promise((r) => { sent.push(r); });
    };
    const send = onceSender(slow, () => { asked++; return again; }, device);
    const until = async (n: number) => { while (sent.length < n) await new Promise((r) => setImmediate(r)); };
    const a = send("f1", "order", { a: 1 }); await until(1);
    const b = send("f1", "order", { a: 1 }); await until(2);
    sent[0]({ data: 1, error: null, status: 200 }); await a;
    let free = () => {}; void device.lock(() => new Promise<void>((r) => { free = r; })); // another operation has the lock
    sent[1]({ data: null, error: { message: "Not your shop.", code: "P0001" }, status: 400 }); await b;
    held = false;
    const c = send("f1", "order", { a: 1 }); // pressed while the try still reads as answered
    assert.ok(device.load()[0].doneAt);
    free();
    assert.equal((await c).data, again ? 2 : 1);
    assert.deepEqual([s.n, asked], [again ? 2 : 1, 1]);
  }
});
test("a try is kept for as long as the server knows it, but only sent again while it surely does", async (t) => {
  const day = 24 * 3600_000; let now = 1_800_000_000_000; t.mock.method(Date, "now", () => now);
  for (const [days, questions] of [[5, 0], [6.5, 1]] as const) {
    const { s, rpc } = server(); let asked = 0; const send = onceSender(rpc, () => { asked++; return false; });
    s.drop = [{ reach: true, as: lost }];
    await send("f1", "order", { a: 1 });
    now += days * day;
    assert.equal((await send("f1", "order", { a: 1 })).data, 1);
    assert.deepEqual([s.n, asked], [1, questions]);
  }
});
test("storage that fails while the request is under way doesn't hide its answer", async () => {
  const { s, rpc } = server(); const device = newDevice(); let broken = false;
  const flaky = { ...device, load: () => { if (broken) throw new Error("SecurityError"); return device.load(); } };
  const send = onceSender(async (fn, args) => { broken = true; return rpc(fn, args); }, () => assert.fail("no question"), flaky);
  assert.equal((await send("f1", "order", { a: 1 })).data, 1);
  assert.equal(s.n, 1);
  assert.equal(device.load()[0].busy.length, 1); // still open: asked about later
});
test("an answer is given within a second when another tab holds the lock, and the try stays open until it is written down", async () => {
  const { s, rpc } = server(); const device = newDevice(); let free = () => {}; let asked = 0;
  const send = onceSender(async (fn, args) => { if (fn === "order" && !s.n) void device.lock(() => new Promise<void>((r) => { free = r; })); return rpc(fn, args); }, () => { asked++; return true; }, device);
  assert.equal((await send("f1", "order", { a: 1 })).data, 1);
  assert.equal(device.load()[0].doneAt, undefined);
  const next = send("f1", "order", { a: 1 }); free();
  assert.equal((await next).data, 2);
  assert.equal(asked, 1);
});
test("whatever the order of presses, answers, refusals, lost answers and reloads: nothing is done again while someone doesn't know the outcome, unless they said so", async () => {
  let seed = 7; const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const settle = () => new Promise((r) => setTimeout(r, 0));
  let doubles = 0, questions = 0;
  for (let round = 0; round < 200; round++) {
    // Per reference: is the work done, which sends are under way, and which ended without telling the person (`at`: step of the failure).
    const refs = new Map<string, { done: boolean; closed: boolean; open: Map<number, number>; failed: number[] }>();
    const device = newDevice(); let step = 0; let sends = 0;
    interface Tab { alive: boolean; busy: boolean; pressed: number; unknown: Set<string>; allowed: Set<string>; end?: (how: "ok" | "refused" | "lost" | "missed") => void; press: () => void }
    const unknown = () => new Set([...refs].filter(([, r]) => r.done && (r.open.size || r.failed.length)).map(([k]) => k));
    const newTab = (): Tab => {
      const tab: Tab = { alive: true, busy: false, pressed: 0, unknown: new Set(), allowed: new Set(), press: () => {
        tab.busy = true; tab.pressed = step; tab.unknown = unknown(); tab.allowed = new Set();
        void send("f1", "order", { a: 1 }).then(() => { tab.busy = false; });
      } };
      let about = "";
      const send = make({ store: device, newRef: () => `x${++sends}`,
        // A closed page never gets its turn any more, and doesn't keep others from theirs.
        lock: (w) => new Promise((res, rej) => { void device.lock(async () => { if (tab.alive) await w().then(res, rej); }); }),
        sendAnother: () => { questions++; const r = refs.get(about)!; r.failed = []; r.open.clear(); tab.allowed.add(about); return rnd(2) === 0; },
        rpc: (fn, args) => {
          const ref = String(args.p_ref);
          if (fn === "settle_once") { about = ref; const r = refs.get(ref)!; if (!r.done) r.closed = true; return Promise.resolve({ data: { done: r.done, result: ref }, error: null, status: 200 }); }
          if (!refs.has(ref)) {
            for (const k of tab.unknown) assert.ok(tab.allowed.has(k) || !unknown().has(k), `round ${round}: sent again without a question`);
            if ([...refs.values()].some((r) => r.done)) doubles++;
            refs.set(ref, { done: false, closed: false, open: new Map(), failed: [] });
          }
          const r = refs.get(ref)!; const id = ++sends; const pressed = tab.pressed; r.open.set(id, pressed);
          return new Promise((res) => { tab.end = (how) => {
            tab.end = undefined; r.open.delete(id);
            if (r.closed && how === "ok") how = "refused";
            if (how === "ok" || (how === "lost" && !r.closed)) r.done = true;
            if (how === "ok") r.failed = r.failed.filter((at) => at > pressed); else r.failed.push(step);
            res(how === "ok" ? { data: ref, error: null, status: 200 } : how === "refused" ? { data: null, error: { message: "no", code: "P0001" }, status: 400 } : lost);
          }; });
        } });
      return tab;
    };
    const tabs = [newTab(), newTab(), newTab()];
    for (step = 1; step <= 14; step++) {
      const i = rnd(3); const tab = tabs[i];
      if (!tab.busy) tab.press();
      else if (rnd(8) === 0) { tab.alive = false; tabs[i] = newTab(); } // reload: what was under way stays under way
      else { tab.end?.((["ok", "ok", "refused", "lost", "missed"] as const)[rnd(5)]); await settle(); continue; }
      if (rnd(3)) await settle();
    }
    for (const tab of tabs) tab.end?.("ok");
    await settle();
  }
  assert.ok(doubles > 30 && questions > 30, `${doubles} second ones, ${questions} questions`);
});

// Offline mode (load-shedding). Two things live on the till in IndexedDB:
//  1. a snapshot of products, prices, stock, categories and members (never ID numbers) to keep selling from;
//  2. an outbox of sales made while the internet was down, sent in order when it's back.
// Each outbox sale keeps its own reference, so it is never recorded twice however often it's sent.
import { productPhotoUrl } from "./productPhotos";
import { useSyncExternalStore } from "react";
import { supabase, friendlyError } from "./supabase";
import { isNetworkError, shopYmd, type Allowance, type PayMethod } from "./checkout";
import type { Category, FoundProduct, SellBy } from "./products";
import { isOnline, reportNetwork } from "./net";
import { ownSale, sendableHere, stampOrigins, type Me } from "./outboxRules";
import { needsAction } from "./unsureRules";

export interface SnapProduct extends FoundProduct { counts_to_limit: boolean; grams_per_unit: number | null; vat_rate: number }
export interface SnapMember {
  id: string; member_no: string; first_name: string; last_name: string; phone: string | null; status: "active"; qr_token: string;
  daily_limit_g: number | null; monthly_limit_g: number | null; today_g: number; month_g: number;
}
export interface SnapShop { id: string; code: string; name: string; address: string | null; vat_number: string | null; timezone: string; phone: string | null; legal_name: string | null }
export interface Snapshot {
  generated_at: string; day: string; month: string;
  till: { id: string; name: string; shop_id: string };
  business: string; shop: SnapShop;
  products: SnapProduct[]; categories: Category[]; codes: { code: string; product_id: string }[]; members: SnapMember[];
}

export interface OutboxLine { product_id: string; name: string; sell_by: SellBy; qty: number; unit_price_cents: number; vat_rate: number; limit_grams: number }
export interface OutboxSale {
  ref: string; tillId: string; shopId?: string; orgId?: string; // shopId and orgId: missing on sales queued before 24 Dec 2026, see identifyOrigins
  staffId: string; staffName: string; memberId: string | null; memberNo: string | null;
  offlineAt: string; totalCents: number; grams: number;
  lines: OutboxLine[]; payments: { method: PayMethod; amount_cents: number; tendered_cents?: number }[];
  error?: string; tries: number;
}

// ───────────── tiny IndexedDB key-value store ─────────────
const DB = "cannapos-offline";
let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  dbp ??= new Promise((ok, fail) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore("kv"); };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { dbp = null; fail(r.error); };
  });
  return dbp;
}
export { kvGet as readKv };
async function kvGet<T>(key: string): Promise<T | undefined> {
  const d = await db();
  return new Promise((ok, fail) => {
    const r = d.transaction("kv").objectStore("kv").get(key);
    r.onsuccess = () => ok(r.result as T | undefined);
    r.onerror = () => fail(r.error);
  });
}
async function kvSet(key: string, value: unknown): Promise<void> {
  const d = await db();
  return new Promise((ok, fail) => {
    const tx = d.transaction("kv", "readwrite");
    tx.objectStore("kv").put(value, key);
    tx.oncomplete = () => ok();
    tx.onerror = () => fail(tx.error);
  });
}

/** Read, change and write in one database transaction, so another tab can never write in between and get lost. */
export async function changeKv<T>(key: string, fn: (cur: T | undefined) => T): Promise<T> {
  const d = await db();
  return new Promise((ok, fail) => {
    const tx = d.transaction("kv", "readwrite");
    const store = tx.objectStore("kv");
    const r = store.get(key);
    let next: T;
    let bad: unknown;
    r.onsuccess = () => { try { next = fn(r.result as T | undefined); store.put(next, key); } catch (e) { bad = e; tx.abort(); } };
    tx.oncomplete = () => ok(next);
    tx.onerror = tx.onabort = () => fail(bad ?? tx.error);
  });
}

// ───────────── snapshot ─────────────
const snapKey = (tillId: string) => `snap:${tillId}`;

export async function getSnapshot(tillId: string): Promise<Snapshot | null> {
  try { return (await kvGet<Snapshot>(snapKey(tillId))) ?? null; } catch { return null; }
}

let refreshing: Promise<Snapshot | null> | null = null;
/** Pull a fresh copy from the server (only works online). Keeps the old copy if it fails. */
export function refreshSnapshot(tillId: string): Promise<Snapshot | null> {
  refreshing ??= (async () => {
    try {
      const { data, error } = await supabase.rpc("offline_snapshot", { p_till_id: tillId });
      if (error) { if (isNetworkError(error)) reportNetwork(false); return null; }
      reportNetwork(true);
      const s = data as Snapshot;
      s.products = s.products.map((p) => ({ ...p, on_hand: Number(p.on_hand), price_cents: Number(p.price_cents), vat_rate: Number(p.vat_rate),
        grams_per_unit: p.grams_per_unit === null ? null : Number(p.grams_per_unit), matched_code: false }));
      s.members = s.members.map((m) => ({ ...m, today_g: Number(m.today_g), month_g: Number(m.month_g),
        daily_limit_g: m.daily_limit_g === null ? null : Number(m.daily_limit_g), monthly_limit_g: m.monthly_limit_g === null ? null : Number(m.monthly_limit_g) }));
      // Sales still waiting to be sent aren't in the server's numbers yet: keep them counted.
      for (const o of (await getOutbox()).filter((x) => x.tillId === tillId)) applySale(s, o.lines, o.memberId, o.grams);
      await kvSet(snapKey(tillId), s);
      warmImages(s);
      return s;
    } catch { return null; } finally { refreshing = null; }
  })();
  return refreshing;
}

// Ask the browser for every product photo once, so the service worker keeps a copy for offline.
let warmed = new Set<string>();
function warmImages(s: Snapshot) {
  for (const p of s.products) {
    if (!p.image_path || warmed.has(p.image_path)) continue;
    warmed.add(p.image_path);
    const url = productPhotoUrl(p.image_path);
    if (!url) continue;
    const img = new Image();
    img.decoding = "async";
    img.src = url;
  }
  if (warmed.size > 2000) warmed = new Set();
}

function applySale(s: Snapshot, lines: { product_id: string; qty: number }[], memberId: string | null, grams: number) {
  for (const l of lines) {
    const p = s.products.find((x) => x.id === l.product_id);
    if (p) p.on_hand = Math.round((p.on_hand - l.qty) * 1000) / 1000;
  }
  if (memberId && grams > 0) {
    const m = s.members.find((x) => x.id === memberId);
    if (m) { m.today_g += grams; m.month_g += grams; }
  }
}

/** Keep the copy on the till in step with a sale just made (online or offline). */
export async function recordSaleInSnapshot(tillId: string, lines: { product_id: string; qty: number }[], memberId: string | null, grams: number) {
  const s = await getSnapshot(tillId);
  if (!s) return;
  applySale(s, lines, memberId, grams);
  await kvSet(snapKey(tillId), s).catch(() => undefined);
}

/** A member's allowance from the copy on the till: last known numbers plus this till's sales since. */
export function snapshotAllowance(s: Snapshot, m: SnapMember): Allowance {
  const today = shopYmd(new Date(), s.shop.timezone);
  const t = s.day === today ? m.today_g : 0;
  const mo = s.month === today.slice(0, 7) ? m.month_g : 0;
  return {
    status: m.status, daily_limit_g: m.daily_limit_g, monthly_limit_g: m.monthly_limit_g, today_g: t, month_g: mo,
    daily_left_g: m.daily_limit_g === null ? null : Math.max(m.daily_limit_g - t, 0),
    monthly_left_g: m.monthly_limit_g === null ? null : Math.max(m.monthly_limit_g - mo, 0),
  };
}

export function searchSnapshot(s: Snapshot, text: string, categoryId: string | null): SnapProduct[] {
  const q = text.trim().toLowerCase();
  const byCode = q ? new Set(s.codes.filter((c) => c.code.toLowerCase() === q).map((c) => c.product_id)) : new Set<string>();
  return s.products
    .filter((p) => (categoryId === null || p.category_id === categoryId)
      && (!q || byCode.has(p.id) || [p.name, p.brand, p.strain].some((v) => v?.toLowerCase().includes(q))))
    .map((p) => ({ ...p, matched_code: byCode.has(p.id) }))
    .sort((a, b) => Number(b.matched_code) - Number(a.matched_code));
}

export function searchSnapshotMembers(s: Snapshot, text: string): SnapMember[] {
  const q = text.trim().toLowerCase();
  if (!q) return [];
  const digits = q.replace(/\D/g, "");
  return s.members.filter((m) => m.qr_token === text.trim() || m.member_no.toLowerCase() === q
    || `${m.first_name} ${m.last_name}`.toLowerCase().includes(q)
    || (digits.length >= 4 && (m.phone ?? "").includes(digits.replace(/^0/, ""))));
}

// ───────────── outbox ─────────────
const OUTBOX = "outbox";
let outboxCache: OutboxSale[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export async function getOutbox(): Promise<OutboxSale[]> {
  try { outboxCache = (await kvGet<OutboxSale[]>(OUTBOX)) ?? []; } catch { /* keep last */ }
  return outboxCache;
}
/** The same, but never from memory: throws when storage can't be read. For decisions that a missed sale would make wrong. */
export async function readOutbox(): Promise<OutboxSale[]> {
  outboxCache = (await kvGet<OutboxSale[]>(OUTBOX)) ?? [];
  emit();
  return outboxCache;
}
async function changeOutbox(fn: (list: OutboxSale[]) => OutboxSale[]): Promise<void> {
  outboxCache = await changeKv<OutboxSale[]>(OUTBOX, (cur) => fn(cur ?? []));
  emit();
}

export function queueSale(sale: OutboxSale): Promise<void> {
  return changeOutbox((list) => (list.some((x) => x.ref === sale.ref) ? list : [...list, sale]));
}
export function discardSale(ref: string): Promise<void> {
  return changeOutbox((list) => list.filter((x) => x.ref !== ref));
}

export function useOutbox(): OutboxSale[] {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => outboxCache, () => outboxCache);
}
void getOutbox().then(emit);

/** Sales queued before they carried their business and shop: look those up from the till that made them. Unknown tills stay unknown. */
export async function identifyOrigins(): Promise<void> {
  const ids = [...new Set((await getOutbox()).filter((o) => !o.orgId).map((o) => o.tillId))];
  if (!ids.length || !isOnline()) return;
  const { data } = await supabase.from("tills").select("id,shop_id,shops!inner(organisation_id)").in("id", ids);
  const tills = ((data ?? []) as unknown as { id: string; shop_id: string; shops: { organisation_id: string } }[])
    .map((t) => ({ id: t.id, shopId: t.shop_id, orgId: t.shops.organisation_id }));
  if (tills.length) await changeOutbox((list) => stampOrigins(list, tills));
}

export const NO_STORAGE = "This device can't read its own storage right now, so we can't tell if a sale is still waiting on it. Reload the page and try again.";

/** Why this device must not stop being a till, or finish its cash-up, yet: a sale on it still has to be sent or followed up. Null when nothing is waiting. */
export async function unsentWarning(tillId: string): Promise<string | null> {
  // Read from storage itself: getOutbox falls back to what this tab last saw, and an empty list there proves nothing.
  let queued: OutboxSale[], notes: { tillId: string; outcome?: string }[];
  try { queued = (await kvGet<OutboxSale[]>(OUTBOX)) ?? []; notes = (await kvGet<typeof notes>("unsure")) ?? []; }
  catch { return NO_STORAGE; }
  const n = queued.filter((o) => o.tillId === tillId).length;
  if (!n) {
    return notes.some((x) => needsAction(x, tillId))
      ? "A sale on this till lost its connection and still needs a follow-up. Open Checkout while the till is online, do what the message at the top says and tap Done, then try again."
      : null;
  }
  return `${n} offline ${n === 1 ? "sale is" : "sales are"} still waiting on this device. Sign in here as a manager or owner, tap the "${n === 1 ? "sale" : "sales"} waiting" button at the top and send ${n === 1 ? "it" : "them"} first.`;
}

export const salePayload = (o: OutboxSale) => ({
  till_id: o.tillId, client_ref: o.ref, member_id: o.memberId, offline_at: o.offlineAt,
  lines: o.lines.map((l) => ({ product_id: l.product_id, qty: l.qty, unit_price_cents: l.unit_price_cents })),
  payments: o.payments,
});

let syncing: Promise<number> | null = null;
let syncState: "idle" | "sending" = "idle";
export const getSyncState = () => syncState;

/** Send waiting sales for this staff member on this till, oldest first. Returns how many went through. */
export function syncOutbox(staffId: string, tillId: string): Promise<number> {
  return send((o) => o.staffId === staffId && o.tillId === tillId, salePayload);
}

/** A manager or owner sends everyone's waiting sales on this device. Each stays with the person and the till (drawer) that made it. */
export async function sendAllWaiting(till: { tillId: string; shopId: string }, me: Me): Promise<number> {
  if (syncing) await syncing.catch(() => 0);
  return send((o) => ownSale(o, me) && sendableHere(o, till), (o) => ({ ...salePayload(o), till_id: till.tillId, sold_till: o.tillId, sold_by: o.staffId }));
}

function send(pick: (o: OutboxSale) => boolean, payload: (o: OutboxSale) => object): Promise<number> {
  syncing ??= (async () => {
    let sent = 0;
    try {
      const mine = (await getOutbox()).filter(pick);
      if (!mine.length || !isOnline()) return 0;
      syncState = "sending"; emit();
      for (const o of mine) {
        const { error } = await supabase.rpc("create_sale", { p: payload(o) });
        if (error && isNetworkError(error)) { reportNetwork(false); break; }
        reportNetwork(true);
        if (error) await changeOutbox((list) => list.map((x) => (x.ref === o.ref ? { ...x, error: friendlyError(error), tries: x.tries + 1 } : x)));
        else { await changeOutbox((list) => list.filter((x) => x.ref !== o.ref)); sent++; }
      }
      return sent;
    } finally { syncState = "idle"; syncing = null; emit(); }
  })();
  return syncing;
}

export function useSyncState() {
  return useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, getSyncState, getSyncState);
}

// ───────────── offline PIN lock ─────────────
// When the till locks while the internet is down, signing out would leave nobody able to sign back in.
// So the budtender's PIN is checked on the device instead: only a slow salted hash is kept, never the PIN.
const LOCK_KEY = "cannapos.pinlock";
interface PinLock { staffCode: string; salt: string; hash: string; iterations: number; fails: number }

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b instanceof Uint8Array ? b : new Uint8Array(b))));
async function pinHash(pin: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, key, 256);
  return b64(bits);
}

export async function rememberPin(staffCode: string, pin: string): Promise<void> {
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iterations = 210_000;
    const hash = await pinHash(pin, salt, iterations);
    localStorage.setItem(LOCK_KEY, JSON.stringify({ staffCode, salt: b64(salt), hash, iterations, fails: 0 } satisfies PinLock));
  } catch { /* no crypto.subtle (http): offline lock just isn't available */ }
}
export function canPinUnlock(staffCode: string): boolean {
  try { return (JSON.parse(localStorage.getItem(LOCK_KEY) ?? "null") as PinLock | null)?.staffCode === staffCode; } catch { return false; }
}
export function forgetPin() { localStorage.removeItem(LOCK_KEY); }

/** "ok", "wrong" (tries left) or "locked-out" (too many tries: sign out). */
export async function checkPin(staffCode: string, pin: string): Promise<{ result: "ok" | "wrong" | "locked-out"; left: number }> {
  const raw = localStorage.getItem(LOCK_KEY);
  const lock = raw ? (JSON.parse(raw) as PinLock) : null;
  if (!lock || lock.staffCode !== staffCode) return { result: "locked-out", left: 0 };
  const salt = Uint8Array.from(atob(lock.salt), (c) => c.charCodeAt(0));
  if ((await pinHash(pin, salt, lock.iterations)) === lock.hash) {
    localStorage.setItem(LOCK_KEY, JSON.stringify({ ...lock, fails: 0 }));
    return { result: "ok", left: 5 };
  }
  const fails = lock.fails + 1;
  if (fails >= 5) { forgetPin(); return { result: "locked-out", left: 0 }; }
  localStorage.setItem(LOCK_KEY, JSON.stringify({ ...lock, fails }));
  return { result: "wrong", left: 5 - fails };
}

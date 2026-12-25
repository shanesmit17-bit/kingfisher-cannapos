import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { getTill } from "../lib/device";
import { money, per, qty as fmtQty, STRAIN_LABEL, type FoundProduct } from "../lib/products";
import { fullName, STATUS_LABEL, type Member } from "../lib/members";
import { cartTotals, fmtTime, grams, isNetworkError, lineCents, newRef, type Allowance, type CartLine, type Payment, type Receipt, qtyCents } from "../lib/checkout";
import { useNet, isOnline, reportNetwork } from "../lib/net";
import { closeLost, forgetUnsure, noteUnsure, settleLeftBehind, settleSale, useUnsure } from "../lib/unsureSales";
import { unsureMessage } from "../lib/unsureRules";
import { getSnapshot, queueSale, recordSaleInSnapshot, refreshSnapshot, searchSnapshot, searchSnapshotMembers, snapshotAllowance, useOutbox, type Snapshot } from "../lib/offline";
import Icon from "../components/Icon";
import ProductThumb from "../components/ProductThumb";
import { SALE_EVENT } from "../components/Shell";
import Scanner from "../components/Scanner";
import { PayTab, useTab } from "../components/MemberTab";
import { POINTS_EVENT, useMemberPoints, type MemberPoints } from "../lib/rewards";
import PaymentDialog from "../components/PaymentDialog";
import CheckIdDialog from "../components/CheckIdDialog";
import { PrintableReceipt, printReceipt } from "../components/Receipt";
import { openDrawer, printReceiptHw, showOnDisplay, useHardware, useScale, useWedgeScanner, type HardwareConfig } from "../lib/hardware";

interface Extra { id: string; counts_to_limit: boolean; grams_per_unit: number | null; vat_rate: number }
// The cart survives a page reload, but only for the same staff member on the same till.
interface Saved { staffId: string; tillId: string; lines: CartLine[]; member: Member | null; ref: string; unsure?: boolean }
interface SavedSale { id: string; sale_no: string; total_cents: number; change_cents: number }
interface SaleDraft { ref: string; payments: Payment[]; payload: Record<string, unknown> }
interface Done { id: string; sale_no: string; total_cents: number; change_cents: number; receipt: Receipt | null; receiptError: string; offline?: boolean; points?: { earned: number; used: number; balance: number } }
const CART_KEY = "cannapos.cart";
const WEIGHTS = [1, 3.5, 7, 14];
interface Usuals { visits: number; last_visit: string | null; avg_basket_cents: number | null; usuals: { product_id: string; name: string; times: number }[] }

function loadSaved(staffId: string, tillId: string): Saved | null {
  try {
    const raw = sessionStorage.getItem(CART_KEY);
    const s = raw ? (JSON.parse(raw) as Saved) : null;
    if (!s || s.staffId !== staffId || s.tillId !== tillId) { sessionStorage.removeItem(CART_KEY); return null; }
    return s;
  } catch { return null; }
}
const HELD = "First find out if the last sale went through. See the message under the cart.";


// Grams that one unit (or one gram) counts towards the member's limit.
const limitOf = (e: Extra | undefined, sellBy: string) => (e?.counts_to_limit ? (sellBy === "gram" ? 1 : e.grams_per_unit ?? 0) : 0);
// Limits and VAT of every product. The server answers at most 1000 rows at a time, so ask until there are no more.
async function allExtras() {
  const data: Extra[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await supabase.from("products").select("id,counts_to_limit,grams_per_unit,vat_rate").is("archived_at", null).order("id").range(from, from + 999);
    if (r.error) return { data, error: r.error };
    data.push(...((r.data ?? []) as Extra[]));
    if ((r.data ?? []).length < 1000) return { data, error: null };
  }
}
// Only what's needed to show and sell to the member again.
const slimMember = (m: Member) => ({ id: m.id, first_name: m.first_name, last_name: m.last_name, member_no: m.member_no, status: m.status }) as Member;

export default function CheckoutPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const till = getTill();
  const staffId = state.status === "ready" ? state.staff.id : "";
  const saved = useMemo(() => loadSaved(staffId, till?.tillId ?? ""), [staffId, till?.tillId]);

  const [products, setProducts] = useState<FoundProduct[]>([]);
  const [searchResults, setResults] = useState<FoundProduct[] | null>(null); // server search results (all products, not just the first 200)
  const known = useRef(new Map<string, FoundProduct>());
  const [extra, setExtra] = useState<Record<string, Extra>>({});
  const [q, setQ] = useState("");
  const [lines, setLines] = useState<CartLine[]>(saved?.lines ?? []);
  // Online, a cart is only paid once its prices, limits and VAT were checked against the server.
  const [cartCheck, setCartCheck] = useState<"checking" | "ok" | "failed">("checking");
  const checkSeq = useRef(0);
  const fresh = useRef(new Map<string, number>()); // prices the server gave us; a cart line with any other price is checked again
  const cartNow = useRef(lines); // the cart as it is right now, for work that finishes later
  cartNow.current = lines;
  const [member, setMember] = useState<Member | null>(saved?.member ?? null);
  const [ref, setRef] = useState(saved?.ref ?? newRef());
  // The connection dropped while an on-account or points sale was being sent, so it may already be on the server.
  const [unsure, setUnsure] = useState(saved?.unsure ? saved.ref : "");
  const [busy, setBusy] = useState(false);
  const refNow = useRef(ref); // the cart on screen now: an answer about an earlier one must not touch it
  refNow.current = ref;
  const sending = useRef(""); // the on-account or points sale being sent right now
  const unsureSales = useUnsure();
  // (Also when the page was reloaded while it was being sent: the device's own note says so.)
  const held = unsure === ref || (!busy && unsureSales.some((s) => s.ref === ref)); // until we know, this sale can't be changed or paid another way
  const [checking, setChecking] = useState(false);
  const [allow, setAllow] = useState<{ memberId: string; data: Allowance } | null>(null);
  const [allowError, setAllowError] = useState("");
  const [allowTry, setAllowTry] = useState(0);
  const [mq, setMq] = useState("");
  const [mResults, setMResults] = useState<Member[]>([]);
  const [scan, setScan] = useState<"member" | "product" | null>(null);
  const [weigh, setWeigh] = useState<{ p: FoundProduct; current: number | null } | null>(null);
  const [paying, setPaying] = useState<"cash" | "card" | "account" | null>(null);
  const [usuals, setUsuals] = useState<{ memberId: string; data: Usuals } | null>(null);
  const payNow = useRef({ paying: false, busy: false }); // is a payment open or being saved right now?
  payNow.current = { paying: !!paying, busy };
  const [payError, setPayError] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [notice, setNotice] = useState("");
  // Offline mode: the till's own copy of products and members, used when the internet is down.
  const net = useNet();
  const offline = !net;
  const hw = useHardware();
  const lastCash = useRef(false);
  const { tab, reload: reloadTab } = useTab(offline ? null : member?.id ?? null);
  // On account is only offered when the member has an active account (the server checks this too).
  const [account, setAccount] = useState<{ active: boolean; available_cents: number; limit_cents: number; last_purchase?: { at: string; on_account: boolean; amount_cents: number; item: string | null; more_items: number } | null } | null>(null);
  const [accountTick, setAccountTick] = useState(0);
  useEffect(() => {
    setAccount(null);
    if (!member?.id || offline) return;
    let live = true;
    void supabase.rpc("member_account_state", { p_member_id: member.id }).then(({ data }) => { if (live) setAccount((data ?? null) as typeof account); });
    return () => { live = false; };
  }, [member?.id, offline, accountTick]);
  const { points } = useMemberPoints(offline ? null : member?.id ?? null);
  const [payingTab, setPayingTab] = useState(false);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  useEffect(() => { if (held) setPaying(null); }, [held]); // found out late (another tab, a slow read): no money for it now
  const outbox = useOutbox();
  const mSeq = useRef(0);

  // While an on-account or points sale is being sent, the saved cart already counts as unsure: if the page closes before the
  // answer, the restored cart starts out held, whether or not the device's own notes can be read by then.
  const saveCart = () => {
    if (!staffId || !till) return;
    sessionStorage.setItem(CART_KEY, JSON.stringify({ staffId, tillId: till.tillId, lines, member: member && slimMember(member), ref, unsure: unsure === ref || sending.current === ref } satisfies Saved));
  };
  useEffect(saveCart, [lines, member, ref, unsure, staffId, till?.tillId]); // eslint-disable-line react-hooks/exhaustive-deps

  const applySnap = useCallback((s: Snapshot | null) => {
    setSnap(s);
    if (!s) { setError("No internet, and this till has no offline copy yet. Connect once so it can download products and members."); return; }
    s.products.forEach((p) => known.current.set(p.id, p));
    setProducts(s.products);
    setExtra(Object.fromEntries(s.products.map((p) => [p.id, { id: p.id, counts_to_limit: p.counts_to_limit, grams_per_unit: p.grams_per_unit, vat_rate: p.vat_rate }])));
  }, []);

  const loadProducts = useCallback(async () => {
    if (!till) return;
    const seq = ++checkSeq.current;
    setCartCheck("checking"); // also after being offline: that cart was built from the till's own copy
    if (!isOnline()) { fresh.current.clear(); return applySnap(await getSnapshot(till.tillId)); }
    // Keep the offline copy fresh (at most every 5 minutes from here; the till also refreshes it every 10).
    void getSnapshot(till.tillId).then((s) => {
      setSnap((cur) => cur ?? s);
      if (!s || Date.now() - Date.parse(s.generated_at) > 5 * 60_000) void refreshSnapshot(till.tillId).then((f) => { if (f) setSnap(f); });
    });
    const [f, x] = await Promise.all([
      supabase.rpc("find_products", { p_shop_id: till.shopId, p_query: "", p_category_id: null }),
      allExtras(),
    ]);
    if (seq !== checkSeq.current) return; // a newer load is on its way
    const failed = async (e: { message: string }) => {
      if (isNetworkError(e)) { reportNetwork(false); return applySnap(await getSnapshot(till.tillId)); }
      setCartCheck("failed"); setError(friendlyError(e));
    };
    if (f.error) return failed(f.error);
    if (x.error) return failed(x.error);
    setError("");
    const list = ((f.data ?? []) as FoundProduct[]).map((p) => ({ ...p, on_hand: Number(p.on_hand) }));
    list.forEach((p) => known.current.set(p.id, p));
    setProducts(list);
    const ex: Record<string, Extra> = Object.fromEntries(x.data.map((e) => [e.id, { ...e, grams_per_unit: e.grams_per_unit === null ? null : Number(e.grams_per_unit), vat_rate: Number(e.vat_rate) }]));
    setExtra(ex);
    // The list stops at 200 products, so cart lines outside it are looked up by themselves.
    const cart = cartNow.current; // anything added after this is already up to date
    const missing = cart.map((l) => l.productId).filter((id) => !list.some((p) => p.id === id));
    const found = new Map<string, { price_cents: number }>();
    if (missing.length) {
      const m = await supabase.from("products").select("id,price_cents").in("id", missing).is("archived_at", null).eq("active", true);
      if (seq !== checkSeq.current) return;
      if (m.error) return failed(m.error);
      for (const p of (m.data ?? []) as { id: string; price_cents: number }[]) {
        found.set(p.id, { price_cents: Number(p.price_cents) });
        const k = known.current.get(p.id);
        if (k) known.current.set(p.id, { ...k, price_cents: Number(p.price_cents) });
      }
    }
    // Bring a saved cart up to date with today's prices and catalogue before any money is taken.
    const changed: string[] = [];
    const now = (l: CartLine) => list.find((p) => p.id === l.productId) ?? found.get(l.productId);
    for (const l of cart) {
      const p = now(l);
      if (!p || !ex[l.productId]) { if (!l.gone) changed.push(`${l.name} is no longer for sale`); }
      else if (p.price_cents !== l.priceCents) changed.push(`${l.name} is now ${money(p.price_cents)} ${per(l.sellBy)}`);
    }
    for (const p of list) fresh.current.set(p.id, p.price_cents);
    for (const [id, p] of found) fresh.current.set(id, p.price_cents);
    const checked = new Set(cart.map((l) => l.productId));
    setLines((cur) => cur.map((l) => {
      if (!checked.has(l.productId)) return l;
      const p = now(l);
      if (!p || !ex[l.productId]) return { ...l, gone: true };
      return { ...l, priceCents: p.price_cents, vatRate: ex[l.productId]!.vat_rate, limitGrams: limitOf(ex[l.productId], l.sellBy), onHand: "on_hand" in p ? Number(p.on_hand) : l.onHand, gone: false };
    }));
    if (changed.length) {
      // A payment that was already open was for the old amount, so it starts again (unless it is being saved right now).
      const open = payNow.current.paying && !payNow.current.busy;
      if (open) setPaying(null);
      setNotice(`Cart updated: ${changed.join("; ")}.${open ? " Start the payment again with the new total. If the card machine already approved the old amount, reverse that first." : ""}`);
    }
    setCartCheck("ok");
  }, [till?.shopId, applySnap]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (token) void loadProducts(); }, [token, loadProducts, net]);

  // Member's allowance (only matters when limits are set on the member). Answers for an earlier member are ignored.
  useEffect(() => {
    setAllowError("");
    if (!member || !token) return;
    let live = true;
    const id = member.id;
    const fromSnapshot = async () => {
      const s = snap ?? (till ? await getSnapshot(till.tillId) : null);
      const m = s?.members.find((x) => x.id === id);
      if (!live) return;
      if (s && m) setAllow({ memberId: id, data: snapshotAllowance(s, m) });
      else setAllowError("Not on this till's offline list");
    };
    if (offline) { void fromSnapshot(); return () => { live = false; }; }
    void supabase.rpc("member_allowance", { p_member_id: id }).then(({ data, error: err }) => {
      if (!live) return;
      if (err && isNetworkError(err)) { reportNetwork(false); void fromSnapshot(); return; }
      if (err || !data) { setAllowError(err ? friendlyError(err) : "No answer"); return; }
      // Sales still waiting to send from this till aren't in the server's numbers yet.
      const waiting = outbox.filter((o) => o.memberId === id).reduce((a, o) => a + o.grams, 0);
      const a = data as Allowance;
      setAllow({ memberId: id, data: waiting ? { ...a,
        daily_left_g: a.daily_left_g === null ? null : Math.max(Number(a.daily_left_g) - waiting, 0),
        monthly_left_g: a.monthly_left_g === null ? null : Math.max(Number(a.monthly_left_g) - waiting, 0) } : a });
    });
    return () => { live = false; };
  }, [member, token, allowTry, offline]); // eslint-disable-line react-hooks/exhaustive-deps

  // "Now serving" card: last visit, average basket, what they usually buy (online only; nice to have, never blocks a sale).
  useEffect(() => {
    if (!member || !token || offline) return;
    let live = true;
    const id = member.id;
    void supabase.rpc("member_usuals", { p_member_id: id }).then(({ data }) => { if (live && data) setUsuals({ memberId: id, data: data as Usuals }); });
    return () => { live = false; };
  }, [member, token, offline]);

  // Searching asks the server, so every product can be found, not only the first 200.
  useEffect(() => {
    if (!till || !token) return;
    const text = q.trim();
    if (!text) { setResults(null); return; }
    if (offline) { setResults(snap ? searchSnapshot(snap, text, null) : []); return; }
    let live = true;
    const t = setTimeout(async () => {
      const { data, error: err } = await supabase.rpc("find_products", { p_shop_id: till.shopId, p_query: text, p_category_id: null });
      if (!live) return;
      if (err && isNetworkError(err)) { reportNetwork(false); return; }
      if (err) return setError(friendlyError(err));
      const list = ((data ?? []) as FoundProduct[]).map((p) => ({ ...p, on_hand: Number(p.on_hand) }));
      list.forEach((p) => { known.current.set(p.id, p); fresh.current.set(p.id, p.price_cents); });
      setResults(list);
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q, till?.shopId, token, offline, snap]); // eslint-disable-line react-hooks/exhaustive-deps

  // Member lookup as you type.
  useEffect(() => {
    const id = ++mSeq.current;
    if (mq.trim().length < 2) { setMResults([]); return; }
    if (offline) { setMResults((snap ? searchSnapshotMembers(snap, mq) : []) as unknown as Member[]); return; }
    const t = setTimeout(async () => {
      const { data, error: err } = await supabase.rpc("find_members", { p_query: mq.trim() });
      if (err && isNetworkError(err)) { reportNetwork(false); return; }
      if (id === mSeq.current) setMResults((data ?? []) as Member[]);
    }, 250);
    return () => clearTimeout(t);
  }, [mq, offline, snap]);

  const chooseMember = (m: Member) => {
    if (m.status !== "active") { setError(`${fullName(m)} is ${STATUS_LABEL[m.status].toLowerCase()} and can't buy right now.`); return; }
    setError(""); setMember(m); setMq(""); setMResults([]);
  };
  const onMemberScan = useCallback(async (text: string) => {
    setScan(null);
    let list: Member[];
    if (!isOnline()) list = (snap ? searchSnapshotMembers(snap, text) : []) as unknown as Member[];
    else {
      const { data, error: err } = await supabase.rpc("find_members", { p_query: text });
      if (err) return setError(friendlyError(err));
      list = (data ?? []) as Member[];
    }
    if (list.length === 1) chooseMember(list[0]!); else setError("That card wasn't recognised. Search by name or cell instead.");
  }, [snap]); // eslint-disable-line react-hooks/exhaustive-deps

  const toLine = (p: FoundProduct, q: number): CartLine => {
    const e = extra[p.id];
    return { productId: p.id, name: p.name + (p.size_label ? ` (${p.size_label})` : ""), sellBy: p.sell_by, priceCents: p.price_cents, vatRate: e?.vat_rate ?? 15, qty: q, onHand: p.on_hand, limitGrams: limitOf(e, p.sell_by) };
  };
  const setQty = (p: FoundProduct, q: number) => {
    if (held) { setError(HELD); return; }
    setError("");
    if (q > p.on_hand && !offline) { setError(`Only ${fmtQty(p.on_hand, p.sell_by)} of ${p.name} in stock.`); return; }
    if (q > p.on_hand) setNotice(`The till's copy shows ${fmtQty(Math.max(p.on_hand, 0), p.sell_by)} of ${p.name}. The sale still goes through and a manager checks the stock later.`);
    setLines((cur) => {
      const i = cur.findIndex((l) => l.productId === p.id);
      if (q <= 0) return cur.filter((l) => l.productId !== p.id);
      if (i < 0) return [...cur, toLine(p, q)];
      return cur.map((l, j) => (j === i ? { ...l, qty: q, onHand: p.on_hand, priceCents: p.price_cents } : l));
    });
  };
  const inCart = (id: string) => lines.find((l) => l.productId === id)?.qty ?? 0;
  const tap = (p: FoundProduct) => {
    if (held) { setError(HELD); return; }
    if (p.on_hand <= 0 && !offline) { setError(`${p.name} is out of stock.`); return; }
    if (p.sell_by === "gram") { setWeigh({ p, current: inCart(p.id) || null }); setQ(""); }
    else setQty(p, inCart(p.id) + 1);
  };
  const byId = (id: string) => known.current.get(id);
  // Taking one off or removing a line never needs the catalogue, so a line that's no longer for sale can always go.
  const lessOne = (id: string) => setLines((cur) => cur.flatMap((l) => (l.productId !== id ? [l] : l.qty > 1 ? [{ ...l, qty: l.qty - 1 }] : [])));
  const removeLine = (id: string) => setLines((cur) => cur.filter((l) => l.productId !== id));

  const findByCode = useCallback(async (code: string) => {
    if (!till || !code.trim()) return;
    let list: FoundProduct[];
    if (!isOnline()) list = snap ? searchSnapshot(snap, code, null) : [];
    else {
      const { data, error: err } = await supabase.rpc("find_products", { p_shop_id: till.shopId, p_query: code.trim(), p_category_id: null });
      if (err) return setError(friendlyError(err));
      list = ((data ?? []) as FoundProduct[]).map((p) => ({ ...p, on_hand: Number(p.on_hand) }));
      list.forEach((p) => { known.current.set(p.id, p); fresh.current.set(p.id, p.price_cents); });
    }
    const hit = list.filter((p) => p.matched_code);
    const pick = hit.length === 1 ? hit[0] : list.length === 1 ? list[0] : null;
    if (pick) { setQ(""); tap(pick); setResults(null); } else if (!list.length) setError(`Nothing matches “${code}”.`);
  }, [till?.shopId, products, extra, lines, snap]); // eslint-disable-line react-hooks/exhaustive-deps

  const totals = cartTotals(lines);
  const allowance = member && allow?.memberId === member.id ? allow.data : null;
  const allowanceReady = !member || !!allowance;
  const dailyLeft = allowance?.daily_left_g ?? null;
  const monthlyLeft = allowance?.monthly_left_g ?? null;
  const overDaily = dailyLeft !== null && totals.grams > Number(dailyLeft);
  const overMonthly = monthlyLeft !== null && totals.grams > Number(monthlyLeft);
  const goneLines = lines.filter((l) => l.gone);
  // A line added while a check was running, or from a window opened while offline, can still have an old price.
  const stale = !offline && cartCheck === "ok" && lines.some((l) => !l.gone && fresh.current.get(l.productId) !== l.priceCents);
  useEffect(() => { if (stale) void loadProducts(); }, [stale, loadProducts]);
  const check = offline ? "ok" : stale ? "checking" : cartCheck;
  const unchecked = check !== "ok";
  const overLimit = overDaily || overMonthly || goneLines.length > 0;
  useEffect(() => { if (overLimit && payNow.current.paying && !payNow.current.busy) setPaying(null); }, [overLimit]); // found by a new check: the cart says why
  const blocked = held || lines.length === 0 || !member || overDaily || overMonthly || !allowanceReady || goneLines.length > 0 || unchecked || busy;
  const rates = [...new Set(lines.map((l) => l.vatRate))];
  const vatLabel = rates.length === 1 ? `VAT included (${rates[0]}%)` : "VAT included";
  const [checkId, setCheckId] = useState(false);
  const modalOpen = !!paying || !!done || !!scan || payingTab || checkId;
  const memberUsuals = member && usuals?.memberId === member.id ? usuals.data : null;
  // Gentle upsell: the member's most frequent buy that isn't in this sale yet and is in stock.
  const hint = memberUsuals?.usuals.map((u) => known.current.get(u.product_id)).find((p) => p && p.on_hand > 0 && !inCart(p.id)) ?? null;
  const addUsual = (id: string, name: string) => { const p = known.current.get(id); if (p) tap(p); else setQ(name); };

  // Enter takes payment when nothing else is open and the cursor isn't in a box.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || modalOpen || blocked) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.tagName === "BUTTON")) return;
      e.preventDefault(); setPayError(""); setPaying("cash");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // ── Hardware (each piece only does something when switched on for this till) ──
  useWedgeScanner(hw.scanner.wedge && !paying && !payingTab, (code) => {
    if (/^KFM:/i.test(code)) void onMemberScan(code); else { setQ(""); void findByCode(code); }
  }, hw.scanner);
  useEffect(() => {
    if (done) return;
    if (lines.length === 0) { showOnDisplay(hw, { kind: "idle", shop: till?.shopName }); return; }
    showOnDisplay(hw, { kind: "cart", member: member?.first_name, total: money(totals.total),
      lines: lines.map((l) => ({ name: l.name, qty: l.sellBy === "gram" ? grams(l.qty) : `${l.qty} ×`, amount: money(lineCents(l)) })) });
  }, [lines, member, done, hw]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!done) return;
    showOnDisplay(hw, { kind: "paid", total: money(done.total_cents), change: done.change_cents > 0 ? money(done.change_cents) : undefined });
    if (lastCash.current && hw.drawer.onCash) void openDrawer(hw).catch((e: Error) => setError(`Cash drawer: ${e.message}`));
    lastCash.current = false;
  }, [done?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (done?.receipt && hw.receipt.autoPrint) void printHw(done.receipt);
  }, [done?.receipt]); // eslint-disable-line react-hooks/exhaustive-deps
  async function printHw(r: Receipt) {
    try { if (!(await printReceiptHw(hw, r, false))) printReceipt(); } catch (e) { setError(`Receipt printer: ${(e as Error).message}. Using the print window instead.`); printReceipt(); }
  }

  async function send(draft: SaleDraft) {
    setBusy(true); setPayError(""); setError("");
    const needsNet = draft.payments.some((x) => x.method === "account" || x.method === "points");
    const stop = (msg: string) => { setBusy(false); setPayError(msg); };
    // Lifts only the mark, and only from this sale's cart: by now the saved cart can be a newer one, started after leaving and coming back.
    const sent = () => {
      if (!sending.current) return;
      sending.current = "";
      try {
        const kept = JSON.parse(sessionStorage.getItem(CART_KEY) ?? "null") as Saved | null;
        if (kept?.ref === draft.ref) sessionStorage.setItem(CART_KEY, JSON.stringify({ ...kept, unsure: false } satisfies Saved));
      } catch { /* storage full: the cart just isn't kept */ }
    };
    if (!isOnline()) {
      if (needsNet) return stop("On-account and points payments need the internet. Take cash or card, or wait for the connection.");
      return saveOffline(draft);
    }
    if (needsNet && till && state.status === "ready") try { sending.current = draft.ref; saveCart(); await noteUnsure({ ref: draft.ref, tillId: till.tillId, orgId: state.staff.organisation_id, who: member ? fullName(member) : "a walk-in", at: new Date().toISOString(), totalCents: totals.total,
      takenCents: draft.payments.filter((x) => x.method !== "account" && x.method !== "points").reduce((a, x) => a + x.amount_cents, 0) });
    } catch { sent(); return stop("This tablet couldn't store the sale (storage full or private browsing), so on-account and points payments don't work on it now. Take cash or card."); }
    const { data, error: err } = await supabase.rpc("create_sale", { p: draft.payload });
    if (needsNet && !(err && isNetworkError(err))) await forgetUnsure(draft.ref);
    if (err && !isNetworkError(err)) sent(); // refused: the cart can be paid another way
    else sending.current = ""; // saved: the cart is cleared below. Dropped: it is held below
    if (err) {
      if (isNetworkError(err)) {
        // We can't tell whether the sale reached the server. Keep it on the till and send it again later with the same
        // reference: the server records each reference once, so it can never be sold twice.
        reportNetwork(false);
        // The server refuses on-account and points sales that arrive late, so those wait here instead of going in the queue.
        // Payment closes, so nobody takes the money a second time before we know.
        if (needsNet) { setBusy(false); setPaying(null); setUnsure(draft.ref); return; }
        return saveOffline(draft);
      }
      setBusy(false); setPayError(friendlyError(err));
      return;
    }
    reportNetwork(true);
    finish(data as SavedSale);
  }

  // Did the sale that lost its connection reach the server? Runs by itself as soon as the till is online.
  // "No" is final: the server waits for a sale still being saved and refuses this reference from then on, so the
  // replacement gets a new one and the first try can't turn up later.
  async function checkHeld() {
    if (!held || checking || !till || !isOnline()) return;
    const asked = ref;
    setChecking(true); setError("");
    const { sale: first, error: findErr } = await settleSale(till.tillId, asked);
    setChecking(false);
    if (refNow.current !== asked) return void settleLeftBehind(till.tillId, refNow.current); // cleared meanwhile: reported next to the new cart
    if (findErr) return setError(friendlyError(findErr));
    if (first === undefined) return;
    if (first) await forgetUnsure(asked);
    else try { await closeLost(asked); } // if money was taken, that stays on screen until someone ticks it off
    catch { return setError("That sale did not go through, but this tablet couldn't store that. Don't take payment yet. Reload the page and tap Check the sale."); }
    if (refNow.current !== asked) return;
    setUnsure("");
    if (first) {
      lastCash.current = false;
      finish(first, true);
      setNotice(`Sale ${first.sale_no} had already gone through the first time, so nothing was charged again.`);
    } else { setRef(newRef()); setNotice("That sale did not go through and nothing went on the account. Take payment again."); }
  }
  // Dropped sales whose cart was cleared, replaced or closed with its tab.
  useEffect(() => {
    if (!net || !token || !till) return;
    const check = () => void settleLeftBehind(till.tillId, refNow.current);
    check();
    const t = window.setInterval(check, 30_000);
    return () => window.clearInterval(t);
  }, [net, token, till?.tillId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (held && net && token) void checkHeld(); }, [held, net, token]); // eslint-disable-line react-hooks/exhaustive-deps

  /** `found`: the server already had this sale, so its fresh numbers include it and it mustn't be taken off the till's copy again. */
  function finish(sale: SavedSale, found = false) {
    if (till && found) void refreshSnapshot(till.tillId).then((s) => { if (s) setSnap(s); });
    else if (till) void recordSaleInSnapshot(till.tillId, lines.map((l) => ({ product_id: l.productId, qty: l.qty })), member?.id ?? null, totals.grams);
    setBusy(false); setPaying(null);
    window.dispatchEvent(new Event(SALE_EVENT));
    setDone({ id: sale.id, sale_no: sale.sale_no, total_cents: Number(sale.total_cents), change_cents: Number(sale.change_cents), receipt: null, receiptError: "" });
    if (member && points?.on) void loadPoints(member.id, sale.id, sale.sale_no);
    setLines([]); setMember(null); setRef(newRef()); setNotice(""); setQ(""); setResults(null);
    void loadReceipt(sale.id);
    void loadProducts();
  }

  // Rewards: what this sale earned and used, for the "Sale complete" card.
  async function loadPoints(memberId: string, saleId: string, saleNo: string) {
    const { data } = await supabase.rpc("member_points", { p_member_id: memberId });
    const p = data as MemberPoints | null;
    if (!p) return;
    const mine = p.lines.filter((l) => l.ref === saleNo);
    const earned = mine.filter((l) => l.kind === "earn").reduce((a, l) => a + l.points, 0);
    const used = -mine.filter((l) => l.kind === "redeem").reduce((a, l) => a + l.points, 0);
    setDone((d) => (d && d.id === saleId ? { ...d, points: { earned, used, balance: p.balance } } : d));
    window.dispatchEvent(new Event(POINTS_EVENT));
  }

  // No internet: the sale is kept on this till and sent by itself when the connection is back.
  async function saveOffline(draft: SaleDraft) {
    if (!till || state.status !== "ready") return;
    const now = new Date().toISOString();
    const cash = draft.payments.filter((x) => x.method === "cash");
    const change = cash.reduce((a, x) => a + (x.tendered_cents ?? x.amount_cents) - x.amount_cents, 0);
    const outLines = lines.map((l) => ({ product_id: l.productId, name: l.name, sell_by: l.sellBy, qty: l.qty, unit_price_cents: l.priceCents, vat_rate: l.vatRate, limit_grams: l.qty * l.limitGrams }));
    try {
      await queueSale({ ref: draft.ref, tillId: till.tillId, shopId: till.shopId, orgId: state.staff.organisation_id, staffId: state.staff.id, staffName: state.staff.full_name, memberId: member?.id ?? null, memberNo: member?.member_no ?? null,
        offlineAt: now, totalCents: totals.total, grams: totals.grams, lines: outLines, payments: draft.payments, tries: 0 });
    } catch {
      setBusy(false); setPayError("This tablet couldn't store the sale (storage full or private browsing). Don't take payment.");
      return;
    }
    await recordSaleInSnapshot(till.tillId, outLines, member?.id ?? null, totals.grams);
    const s = await getSnapshot(till.tillId);
    if (s) setSnap(s);
    const receipt: Receipt = {
      id: draft.ref, sale_no: `OFFLINE-${draft.ref.slice(0, 8).toUpperCase()}`, status: "completed", created_at: now,
      total_cents: totals.total, vat_cents: totals.vat, change_cents: change, limit_grams: totals.grams,
      till_id: till.tillId, staff_id: state.staff.id, member_id: member?.id ?? null, void_reason: null, voided_at: null, voided_by_name: null,
      business: s?.business ?? "KingFisher CannaPOS",
      shop: s?.shop ?? { name: till.shopName, address: null, vat_number: null, timezone: "Africa/Johannesburg" },
      till_name: till.tillName, staff_name: state.staff.full_name,
      member: member ? { member_no: member.member_no, name: fullName(member) } : null,
      lines: outLines.map((l) => ({ id: l.product_id, product_id: l.product_id, name: l.name, sell_by: l.sell_by, qty: l.qty, unit_price_cents: l.unit_price_cents,
        line_cents: lineCents({ qty: l.qty, priceCents: l.unit_price_cents }), vat_rate: l.vat_rate, refunded_qty: 0, batch_code: "" })),
      payments: draft.payments.map((x) => ({ method: x.method, amount_cents: x.amount_cents, tendered_cents: x.tendered_cents ?? null })),
      refunds: [], offline: true,
    };
    setBusy(false); setPaying(null);
    setDone({ id: draft.ref, sale_no: receipt.sale_no, total_cents: totals.total, change_cents: change, receipt, receiptError: "", offline: true });
    setLines([]); setMember(null); setRef(newRef()); setNotice(""); setQ(""); setResults(null);
    if (s) applySnap(s);
  }

  async function loadReceipt(id: string) {
    const r = await supabase.rpc("sale_receipt", { p_sale_id: id });
    setDone((d) => (d && d.id === id ? { ...d, receipt: (r.data ?? null) as Receipt | null, receiptError: r.error ? friendlyError(r.error) : "" } : d));
  }

  function pay(payments: Payment[]) {
    if (!till) return;
    if (isOnline() && (stale || cartCheck !== "ok")) return setPayError("The prices in this cart aren't checked yet.");
    const ps = payments.filter((x) => x.amount_cents > 0);
    lastCash.current = ps.some((x) => x.method === "cash");
    void send({ ref, payments: ps, payload: {
      till_id: till.tillId, client_ref: ref, member_id: member?.id ?? null,
      lines: lines.map((l) => ({ product_id: l.productId, qty: l.qty })),
      payments: ps,
    } });
  }

  function clearSale() {
    if (lines.length && !confirm(held ? "This sale may already be on the member's account: the connection dropped while it was being sent. Clear the cart anyway? The till keeps checking and tells you here if it went through." : "Clear this cart?")) return;
    setLines([]); setMember(null); setError(""); setRef(newRef()); setWeigh(null);
  }

  if (!till) {
    return (
      <div className="card center-card">
        <img src="/brand/kingfisher-mark-hd.webp" alt="" width={72} />
        <h2>This device isn't a till yet</h2>
        <p className="muted">Checkout runs on a registered till so every sale is tied to a till and a cash drawer.</p>
        {state.status === "ready" && state.staff.role !== "budtender" ? <Link className="btn primary" to="/tills">Register this device as a till</Link> : <p className="small muted">Ask your manager to register this device under Tills.</p>}
      </div>
    );
  }

  const results = q.trim() ? (searchResults ?? []) : [];
  const dailyLimit = allowance?.daily_limit_g ?? null;
  const usedToday = allowance ? Number(allowance.today_g) : 0;
  const afterSale = usedToday + totals.grams;
  const fmtDay = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short" });

  return (
    <div className="till">
      {/* ── Now serving ── */}
      <aside className="till-col serve" inert={modalOpen}>
        <div className="till-k">Now serving</div>
        {member ? (
          <div className="serve-card">
            <div className="serve-head">
              <span className="serve-av">{member.first_name[0]}{member.last_name[0]}</span>
              <div style={{ minWidth: 0 }}><b>{fullName(member)}</b><small>{member.member_no} · member</small></div>
            </div>
            <div className="serve-tags">
              {member.id_check_due
                ? <button className="ttag warn" onClick={() => setCheckId(true)}><Icon name="idcard" size={14} />Check ID now</button>
                : <span className="ttag ok"><Icon name="shield" size={14} />ID verified</span>}
              {memberUsuals && memberUsuals.visits >= 5 && <span className="ttag"><Icon name="star" size={14} />Regular</span>}
            </div>
            {points?.on && (
              <div className="serve-points"><span><span className="sp-star" aria-hidden>★</span>Rewards <b>{points.balance.toLocaleString("en-ZA")} pts</b></span><small>{points.can_redeem ? `worth ${money(points.value_cents)}` : `usable from ${points.min_points.toLocaleString("en-ZA")}`}</small></div>
            )}
            {tab && tab.balance_cents > 0 && (
              <div className="serve-tab"><span><Icon name="invoice" size={16} />On tab <b>{money(tab.balance_cents)}</b></span><button className="linkbtn" onClick={() => setPayingTab(true)}>Take payment</button></div>
            )}
            {allowError && !allowance ? (
              <div className="serve-allow"><span className="muted">Allowance unavailable</span><button className="linkbtn" onClick={() => setAllowTry((n) => n + 1)}>Retry</button></div>
            ) : !allowance ? <div className="serve-allow"><span className="muted">Checking allowance…</span></div>
              : dailyLimit !== null ? (
              <div className="serve-allow">
                <div className="row-between"><span>Daily allowance</span><b>{fmtG(usedToday)} / {fmtG(Number(dailyLimit))} g</b></div>
                <span className={`gauge ${overDaily ? "over" : ""}`}><i style={{ width: `${Math.min(100, (usedToday / Math.max(Number(dailyLimit), 0.001)) * 100)}%` }} />
                  {totals.grams > 0 && <i className="add" style={{ width: `${Math.min(100, (totals.grams / Math.max(Number(dailyLimit), 0.001)) * 100)}%` }} />}</span>
                {monthlyLeft !== null && <small className="muted">{grams(Number(monthlyLeft))} left this month</small>}
              </div>
            ) : monthlyLeft !== null ? (
              <div className="serve-allow"><div className="row-between"><span>Left this month</span><b>{grams(Number(monthlyLeft))}</b></div></div>
            ) : <div className="serve-allow"><span className="muted">No limits set for this member</span></div>}
            {memberUsuals && (
              <>
                <div className="serve-two">
                  <div><small>Last visit</small><b>{memberUsuals.last_visit ? fmtDay(memberUsuals.last_visit) : "First visit"}</b></div>
                  <div><small>Avg spend</small><b>{memberUsuals.avg_basket_cents ? `R ${Math.round(memberUsuals.avg_basket_cents / 100)}` : "–"}</b></div>
                </div>
                {memberUsuals.usuals.length > 0 && (
                  <div>
                    <div className="serve-sub">Usually buys</div>
                    <div className="serve-chips">{memberUsuals.usuals.map((u) => <button key={u.product_id} onClick={() => addUsual(u.product_id, u.name)}>{u.name}</button>)}</div>
                  </div>
                )}
              </>
            )}
          </div>
        ) : (
          <div className="serve-find">
            <input className="input" placeholder={offline ? "Name, cell or member no. (offline)" : "Name, cell, ID or member no."} value={mq} onChange={(e) => setMq(e.target.value)} aria-label="Find member" />
            {hw.scanner.camera && <button className="btn block" onClick={() => setScan("member")}><Icon name="scan" size={18} />Scan member card</button>}
            {mResults.length > 0 && (
              <ul className="serve-results">
                {mResults.slice(0, 6).map((m) => (
                  <li key={m.id}><button onClick={() => chooseMember(m)}>
                    <span className="serve-av sm">{m.first_name[0]}{m.last_name[0]}</span>
                    <span style={{ minWidth: 0 }}><b>{fullName(m)}</b><small>{m.member_no}</small></span>
                    {m.status !== "active" && <span className="ttag warn">{STATUS_LABEL[m.status]}</span>}
                  </button></li>
                ))}
              </ul>
            )}
            <p className="small muted">Walk-in? Accessories can be sold without a member.</p>
          </div>
        )}
        {member && !held && <button className="serve-change" onClick={() => { setMember(null); setUsuals(null); }}><Icon name="user" size={18} />Change member</button>}
      </aside>

      {/* ── Search first: products only appear after a search or scan ── */}
      <section className="till-col find" inert={modalOpen}>
        {offline && (
          <div className="offline-strip" role="status">
            <span className="dot off" />
            <span><b>Offline</b> · selling from this till's copy{snap ? ` (updated ${fmtTime(snap.generated_at, true, snap.shop.timezone)})` : ""}. Cash and card only. Sales send themselves when the internet is back.</span>
          </div>
        )}
        <div className={`tsearch ${q ? "on" : ""}`}>
          <Icon name="search" size={22} />
          <input type="search" autoFocus placeholder="Search or scan a product" value={q} aria-label="Find product"
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void findByCode(q); if (e.key === "Escape") setQ(""); }} />
          {q ? <kbd>Esc</kbd> : hw.scanner.camera ? <button className="tscan" onClick={() => setScan("product")} aria-label="Scan with camera"><Icon name="scan" size={20} /></button> : null}
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {unsureSales.filter((s) => state.status === "ready" && s.orgId === state.staff.organisation_id && s.ref !== ref && (s.outcome || Date.now() - Date.parse(s.at) > 60_000 || !net)).map((s) => (
          <div key={s.ref} className="notice small" role="status">{unsureMessage(s, money, till.tillId)} {(s.outcome || s.tillId !== till.tillId) && <button className="linkbtn" onClick={() => void forgetUnsure(s.ref)}>Done</button>}</div>
        ))}
        {notice && <div className="notice-text small" role="status">{notice} <button className="linkbtn" onClick={() => setNotice("")}>OK</button></div>}

        {q.trim() && (
          results.length === 0 ? <div className="tres-empty">{searchResults === null ? "Searching…" : `Nothing matches “${q}”.`}</div> : (
            <ul className="tres" aria-label="Products found">
              {results.slice(0, 8).map((p) => {
                const out = p.on_hand <= 0;
                const n = inCart(p.id);
                return (
                  <li key={p.id} className={out ? "out" : ""}>
                    <span className={`sbar ${p.strain_type ?? ""}`} />
                    <ProductThumb path={p.image_path} icon="box" size="sm" iconSize={20} />
                    <span className="tres-main">
                      <b><Hi text={p.name} q={q} /></b>
                      <small>{[p.strain_type ? STRAIN_LABEL[p.strain_type] : null, p.category_name, p.size_label].filter(Boolean).join(" · ")} · {out ? "out of stock" : `${fmtQty(p.on_hand, p.sell_by)} left`}</small>
                    </span>
                    <span className="tres-price">{money(p.price_cents)}{p.sell_by === "gram" && <small> /g</small>}</span>
                    <button className={`tadd ${n ? "in" : ""}`} disabled={out && !offline} onClick={() => tap(p)}>{n ? (p.sell_by === "gram" ? grams(n) : `× ${n}`) : "Add"}</button>
                  </li>
                );
              })}
            </ul>
          )
        )}

        {weigh && <WeighBar key={weigh.p.id} hw={hw} p={weigh.p} current={weigh.current} allowOver={offline} onClose={() => setWeigh(null)} onSet={(g) => { setQty(weigh.p, g); setWeigh(null); }} />}

        {!q.trim() && !weigh && (
          <div className="tidle">
            <img src="/brand/kingfisher-mark-hd.webp" alt="" />
            <b>{lines.length ? "Anything else?" : member ? `What's ${member.first_name} having today?` : "Ready when you are"}</b>
            <span>Type a product name or scan a barcode or QR label.</span>
          </div>
        )}
      </section>

      {/* ── Sale ── */}
      <aside className="till-col sale" inert={modalOpen}>
        <div className="sale-head">
          <h3>Sale</h3>
          {lines.length > 0 && <span className="tb-pill">{lines.length} {lines.length === 1 ? "item" : "items"}</span>}
          {lines.length > 0 && <button className="linkbtn" onClick={clearSale}>Clear</button>}
        </div>
        {lines.length === 0 ? <div className="sale-empty">Nothing in this sale yet.</div> : (
          <ul className="sale-lines">
            {lines.map((l) => {
              const p = byId(l.productId);
              return (
                <li key={l.productId} className={l.gone ? "gone" : ""}>
                  <span className={`sbar ${p?.strain_type ?? ""}`} />
                  <ProductThumb path={p?.image_path} icon="box" size="sm" iconSize={20} />
                  <span className="sl-main">
                    <b>{l.name}</b>
                    <small>{l.gone ? "No longer for sale" : `${l.sellBy === "gram" ? grams(l.qty) : `${l.qty}`} × ${money(l.priceCents)}`}</small>
                  </span>
                  <span className="sl-amt">{money(lineCents(l))}</span>
                  {!held && <span className="sl-ctl">
                    {l.sellBy === "gram"
                      ? <button disabled={l.gone || !p} onClick={() => p && setWeigh({ p, current: l.qty })} aria-label={`Change weight, now ${grams(l.qty)}`}>Weigh</button>
                      : <><button aria-label="One less" onClick={() => lessOne(l.productId)}>−</button><button aria-label="One more" disabled={!p} onClick={() => p && setQty(p, l.qty + 1)}>+</button></>}
                    <button aria-label={`Remove ${l.name}`} onClick={() => removeLine(l.productId)}>✕</button>
                  </span>}
                </li>
              );
            })}
          </ul>
        )}
        {hint && (
          <div className="upsell">
            <Icon name="spark" size={18} />
            <span>Often adds <b>{hint.name}</b><span className="up-price"> · {money(hint.price_cents)}{hint.sell_by === "gram" ? " /g" : ""}</span></span>
            <button onClick={() => tap(hint)}>Add</button>
          </div>
        )}
        <div className="sale-sum">
          <div className="row-between"><span>Subtotal</span><b>{money(totals.total - totals.vat)}</b></div>
          <div className="row-between"><span>{vatLabel.replace("VAT included", "VAT")}</span><b>{money(totals.vat)}</b></div>
          {member && dailyLimit !== null && totals.grams > 0 && <div className={`row-between ${overDaily ? "over" : ""}`}><span>Allowance after sale</span><b>{fmtG(afterSale)} / {fmtG(Number(dailyLimit))} g</b></div>}
          {!member && <div className="notice-text small">Choose the member first. Every sale needs a registered member.</div>}
          {(overDaily || overMonthly) && <div className="error small">Over the member's {overDaily ? "daily" : "monthly"} limit. Take some off.</div>}
          {goneLines.length > 0 && <div className="error small">Remove items that are no longer for sale.</div>}
          {!offline && cartCheck === "failed" && lines.length > 0 && (
            <div className="error small" role="alert">The prices in this cart couldn't be checked, so don't take payment yet.
              <button className="btn small" style={{ marginTop: 8, width: "100%" }} onClick={() => void loadProducts()}>Check again</button>
            </div>
          )}
          <div className="sale-total"><span>Total</span><b>{money(totals.total)}</b></div>
          {held ? (
            <div className="notice small" role="alert">
              <b>Don't take payment yet.</b> The connection dropped while this sale was being sent, so it may already be saved. {net ? "" : "The till checks by itself as soon as it's online."}
              <button className="btn" style={{ marginTop: 10, width: "100%" }} disabled={!net || checking} onClick={() => void checkHeld()}>{checking ? "Checking…" : net ? "Check the sale" : "Waiting for internet"}</button>
            </div>
          ) : <>
          <div className="sale-methods">
            <button disabled={blocked} onClick={() => { setPayError(""); setPaying("cash"); }}><Icon name="cash" size={20} />Cash</button>
            <button disabled={blocked} onClick={() => { setPayError(""); setPaying("card"); }}><Icon name="invoice" size={20} />Card ({hw.card.label || "Yoco"})</button>
            {!offline && !!member && account?.active && <button disabled={blocked} onClick={() => { setPayError(""); setPaying("account"); }}><Icon name="idcard" size={20} />On account</button>}
          </div>
          <button className="sale-pay" disabled={blocked} onClick={() => { setPayError(""); setPaying("cash"); }}>Pay {lines.length ? money(totals.total) : ""}<kbd>Enter</kbd></button>
          </>}
        </div>
      </aside>

      {scan && <Scanner barcodes={scan === "product"} title={scan === "member" ? "Scan member card" : "Scan product"} hint={scan === "member" ? undefined : "Hold the barcode or CannaPOS QR label inside the frame."}
        onClose={() => setScan(null)} onResult={(t) => { if (scan === "member") void onMemberScan(t); else { setScan(null); void findByCode(t); } }} />}
      {paying && <PaymentDialog cardLabel={hw.card.label || "Yoco"} initial={paying} total={totals.total} hasMember={!!member && !offline} hasAccount={!offline && !!account?.active} accountLeft={account?.available_cents ?? 0} accountLimit={account?.limit_cents ?? 0} lastPurchase={account?.last_purchase ?? null} points={points?.on && !offline ? points : null} busy={busy} check={check} onCheck={() => void loadProducts()} error={payError} onClose={() => setPaying(null)} onPay={(p) => void pay(p)} />}
      {done && (
        <div className="modal" role="dialog" aria-modal aria-label="Sale complete">
          <div className="modal-card success-card" style={{ textAlign: "center" }}>
            <div className="success-mark">✓</div>
            <h2>{done.offline ? "Sale saved on this till" : "Sale complete"}</h2>
            <div className="small muted mono">{done.sale_no}</div>
            {done.offline && <p className="small muted" style={{ margin: 0 }}>No internet right now. It sends by itself when the connection is back and gets its final sale number then.</p>}
            {done.change_cents > 0 ? (
              <div className="pay-change big"><span>Change to give</span><span className="mono">{money(done.change_cents)}</span></div>
            ) : <div className="mono" style={{ fontSize: 28, fontWeight: 700 }}>{money(done.total_cents)}</div>}
            {done.points && (done.points.earned > 0 || done.points.used > 0) && (
              <div className="done-points"><span aria-hidden>★</span>{done.points.earned > 0 && <b>+{done.points.earned.toLocaleString("en-ZA")} points</b>}{done.points.used > 0 && <b>−{done.points.used.toLocaleString("en-ZA")} used</b>}<small>Balance {done.points.balance.toLocaleString("en-ZA")}</small></div>
            )}
            {done.receiptError && <div className="error small">The sale is saved, but the receipt didn't load. <button className="linkbtn" onClick={() => void loadReceipt(done.id)}>Try again</button></div>}
            <div className="row" style={{ justifyContent: "center", flexWrap: "wrap" }}>
              <button className="btn" disabled={!done.receipt} onClick={() => done.receipt && void printHw(done.receipt)}>{done.receipt ? "Print receipt" : "Loading receipt…"}</button>
              <button className="btn green" autoFocus onClick={() => setDone(null)}>Next sale</button>
            </div>
          </div>
          {done.receipt && <PrintableReceipt r={done.receipt} />}
        </div>
      )}
      {checkId && member && <CheckIdDialog member={member} onClose={() => setCheckId(false)} onDone={(m) => { setCheckId(false); setMember(m); }} />}
      {payingTab && tab && <PayTab tab={tab} onClose={() => setPayingTab(false)} onDone={() => { setPayingTab(false); void reloadTab(); setAccountTick((n) => n + 1); }} />}
    </div>
  );
}

const fmtG = (n: number) => Number(n).toLocaleString("en-ZA", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// The search text, highlighted in the product name.
function Hi({ text, q }: { text: string; q: string }) {
  const t = q.trim();
  const i = t ? text.toLowerCase().indexOf(t.toLowerCase()) : -1;
  if (i < 0) return <>{text}</>;
  return <>{text.slice(0, i)}<mark>{text.slice(i, i + t.length)}</mark>{text.slice(i + t.length)}</>;
}

// Weigh bar under the search: quick weights or the exact grams from the scale.
function WeighBar({ hw, p, current, allowOver, onClose, onSet }: { hw: HardwareConfig; p: FoundProduct; current: number | null; allowOver: boolean; onClose: () => void; onSet: (g: number) => void }) {
  const [v, setV] = useState(current ? String(current) : "");
  const touched = useRef(false);
  const { reading, error: scaleError } = useScale(hw, true);
  const usable = reading && reading.grams > 0 && (!hw.scale.stableOnly || reading.stable);
  // A steady reading fills the box until the budtender types something themselves.
  useEffect(() => { if (usable && !touched.current) setV(reading.grams.toFixed(2)); }, [usable, reading?.grams]); // eslint-disable-line react-hooks/exhaustive-deps
  const g = Math.round(Number(v.replace(",", ".")) * 100) / 100;
  const ok = Number.isFinite(g) && g > 0 && g <= 10000 && (allowOver || g <= p.on_hand);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return (
    <div className="weighbar" role="group" aria-label={`Weigh ${p.name}`}>
      <div className="wb-name"><small>Weigh</small><b>{p.name}</b></div>
      <div className="wb-presets">{WEIGHTS.filter((w) => allowOver || w <= p.on_hand).map((w) => <button key={w} aria-pressed={g === w} onClick={() => setV(String(w))}>{grams(w)}</button>)}</div>
      <label className="wb-scale"><small>Grams</small>
        <input ref={ref} inputMode="decimal" placeholder="0.00" value={v} onChange={(e) => { touched.current = true; setV(e.target.value.replace(/[^0-9.,]/g, "")); }}
          onKeyDown={(e) => { if (e.key === "Enter" && ok) onSet(g); if (e.key === "Escape") onClose(); }} aria-label="Grams on the scale" /></label>
      {hw.scale.enabled && (
        <div className={`wb-live ${usable ? "ok" : ""}`}>
          <Icon name="target" size={14} />
          {scaleError ? `Scale: ${scaleError}` : reading ? `Scale ${reading.grams.toFixed(2)} g${reading.stable ? "" : " · settling"}` : "Waiting for the scale…"}
          {usable && touched.current && <button className="linkbtn" onClick={() => { touched.current = false; setV(reading.grams.toFixed(2)); }}>Use scale</button>}
        </div>
      )}
      <div className="wb-foot">
        <span className={Number.isFinite(g) && g > p.on_hand ? (allowOver ? "muted" : "bad") : "muted"}>
          {Number.isFinite(g) && g > p.on_hand ? (allowOver ? `Till copy shows ${fmtQty(Math.max(p.on_hand, 0), "gram")}; a manager checks later.` : `Only ${fmtQty(p.on_hand, "gram")} in stock.`) : `${money(p.price_cents)} /g · ${fmtQty(p.on_hand, "gram")} in stock`}
        </span>
        <span className="row" style={{ gap: 8 }}>
          {current ? <button className="btn ghost small" onClick={() => onSet(0)}>Remove</button> : null}
          <button className="btn ghost small" onClick={onClose}>Cancel</button>
          <button className="btn green" disabled={!ok} onClick={() => onSet(g)}>{ok ? `${current ? "Update" : "Add"} · ${money(qtyCents(g, p.price_cents))}` : current ? "Update" : "Add"}</button>
        </span>
      </div>
    </div>
  );
}

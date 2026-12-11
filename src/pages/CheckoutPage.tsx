import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { getTill } from "../lib/device";
import { money, per, qty as fmtQty, STRAIN_LABEL, type Category, type FoundProduct } from "../lib/products";
import { fullName, STATUS_LABEL, type Member } from "../lib/members";
import { cartTotals, grams, isNetworkError, lineCents, newRef, type Allowance, type CartLine, type Payment, type Receipt } from "../lib/checkout";
import CategoryIcon from "../components/CategoryIcon";
import ProductThumb from "../components/ProductThumb";
import Scanner from "../components/Scanner";
import PaymentDialog from "../components/PaymentDialog";
import { PrintableReceipt, printReceipt } from "../components/Receipt";

interface Extra { id: string; counts_to_limit: boolean; grams_per_unit: number | null; vat_rate: number }
// The cart survives a page reload, but only for the same staff member on the same till.
interface Saved { staffId: string; tillId: string; lines: CartLine[]; member: Member | null; ref: string }
interface SaleDraft { ref: string; payload: Record<string, unknown> }
interface Done { id: string; sale_no: string; total_cents: number; change_cents: number; receipt: Receipt | null; receiptError: string }
const CART_KEY = "cannapos.cart";
const WEIGHTS = [1, 2, 3.5, 5, 7, 14, 28];

function loadSaved(staffId: string, tillId: string): Saved | null {
  try {
    const raw = sessionStorage.getItem(CART_KEY);
    const s = raw ? (JSON.parse(raw) as Saved) : null;
    if (!s || s.staffId !== staffId || s.tillId !== tillId) { sessionStorage.removeItem(CART_KEY); return null; }
    return s;
  } catch { return null; }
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
  const [results, setResults] = useState<FoundProduct[] | null>(null); // server search results (all products, not just the first 200)
  const known = useRef(new Map<string, FoundProduct>());
  const [extra, setExtra] = useState<Record<string, Extra>>({});
  const [cats, setCats] = useState<Category[]>([]);
  const [cat, setCat] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [lines, setLines] = useState<CartLine[]>(saved?.lines ?? []);
  const [member, setMember] = useState<Member | null>(saved?.member ?? null);
  const [ref, setRef] = useState(saved?.ref ?? newRef());
  const [allow, setAllow] = useState<{ memberId: string; data: Allowance } | null>(null);
  const [allowError, setAllowError] = useState("");
  const [allowTry, setAllowTry] = useState(0);
  const [mq, setMq] = useState("");
  const [mResults, setMResults] = useState<Member[]>([]);
  const [scan, setScan] = useState<"member" | "product" | null>(null);
  const [weigh, setWeigh] = useState<{ p: FoundProduct; current: number | null } | null>(null);
  const [paying, setPaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [payError, setPayError] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState<Done | null>(null);
  const [pending, setPending] = useState<SaleDraft | null>(null); // sent, but the answer was lost: retry exactly this
  const [notice, setNotice] = useState("");
  const mSeq = useRef(0);

  useEffect(() => {
    if (!staffId || !till) return;
    sessionStorage.setItem(CART_KEY, JSON.stringify({ staffId, tillId: till.tillId, lines, member: member && slimMember(member), ref } satisfies Saved));
  }, [lines, member, ref, staffId, till?.tillId]); // eslint-disable-line react-hooks/exhaustive-deps

  const loadProducts = useCallback(async () => {
    if (!till) return;
    const [f, x, c] = await Promise.all([
      supabase.rpc("find_products", { p_shop_id: till.shopId, p_query: "", p_category_id: null }),
      supabase.from("products").select("id,counts_to_limit,grams_per_unit,vat_rate").is("archived_at", null),
      supabase.from("categories").select("*").is("archived_at", null).order("sort"),
    ]);
    if (f.error) setError(friendlyError(f.error));
    const list = ((f.data ?? []) as FoundProduct[]).map((p) => ({ ...p, on_hand: Number(p.on_hand) }));
    list.forEach((p) => known.current.set(p.id, p));
    setProducts(list);
    const ex: Record<string, Extra> = Object.fromEntries(((x.data ?? []) as Extra[]).map((e) => [e.id, { ...e, grams_per_unit: e.grams_per_unit === null ? null : Number(e.grams_per_unit), vat_rate: Number(e.vat_rate) }]));
    setExtra(ex);
    // Bring a saved cart up to date with today's prices and catalogue before any money is taken.
    if (!f.error && !x.error) {
      const changed: string[] = [];
      setLines((cur) => cur.map((l) => {
        const p = list.find((q) => q.id === l.productId) ?? known.current.get(l.productId);
        if (!p || !ex[l.productId]) { if (!l.gone) changed.push(`${l.name} is no longer for sale`); return { ...l, gone: true }; }
        if (p.price_cents !== l.priceCents) changed.push(`${l.name} is now ${money(p.price_cents)} ${per(p.sell_by)}`);
        return { ...l, priceCents: p.price_cents, vatRate: ex[l.productId]!.vat_rate, onHand: p.on_hand, gone: false };
      }));
      if (changed.length) setNotice(`Cart updated: ${changed.join("; ")}.`);
    }
    setCats((c.data ?? []) as Category[]);
  }, [till?.shopId]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (token) void loadProducts(); }, [token, loadProducts]);

  // Member's allowance (only matters when limits are set on the member). Answers for an earlier member are ignored.
  useEffect(() => {
    setAllowError("");
    if (!member || !token) return;
    let live = true;
    const id = member.id;
    void supabase.rpc("member_allowance", { p_member_id: id }).then(({ data, error: err }) => {
      if (!live) return;
      if (err || !data) setAllowError(err ? friendlyError(err) : "No answer");
      else setAllow({ memberId: id, data: data as Allowance });
    });
    return () => { live = false; };
  }, [member, token, allowTry]);

  // Searching and category filters ask the server, so every product can be found, not only the first 200.
  useEffect(() => {
    if (!till || !token) return;
    const text = q.trim();
    if (!text && cat === null) { setResults(null); return; }
    let live = true;
    const t = setTimeout(async () => {
      const { data, error: err } = await supabase.rpc("find_products", { p_shop_id: till.shopId, p_query: text, p_category_id: cat });
      if (!live) return;
      if (err) return setError(friendlyError(err));
      const list = ((data ?? []) as FoundProduct[]).map((p) => ({ ...p, on_hand: Number(p.on_hand) }));
      list.forEach((p) => known.current.set(p.id, p));
      setResults(list);
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q, cat, till?.shopId, token]); // eslint-disable-line react-hooks/exhaustive-deps

  // Member lookup as you type.
  useEffect(() => {
    const id = ++mSeq.current;
    if (mq.trim().length < 2) { setMResults([]); return; }
    const t = setTimeout(async () => {
      const { data } = await supabase.rpc("find_members", { p_query: mq.trim() });
      if (id === mSeq.current) setMResults((data ?? []) as Member[]);
    }, 250);
    return () => clearTimeout(t);
  }, [mq]);

  const chooseMember = (m: Member) => {
    if (m.status !== "active") { setError(`${fullName(m)} is ${STATUS_LABEL[m.status].toLowerCase()} and can't buy right now.`); return; }
    setError(""); setMember(m); setMq(""); setMResults([]);
  };
  const onMemberScan = useCallback(async (text: string) => {
    setScan(null);
    const { data, error: err } = await supabase.rpc("find_members", { p_query: text });
    if (err) return setError(friendlyError(err));
    const list = (data ?? []) as Member[];
    if (list.length === 1) chooseMember(list[0]!); else setError("That card wasn't recognised. Search by name or cell instead.");
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const toLine = (p: FoundProduct, q: number): CartLine => {
    const e = extra[p.id];
    const lim = e?.counts_to_limit ? (p.sell_by === "gram" ? 1 : e.grams_per_unit ?? 0) : 0;
    return { productId: p.id, name: p.name + (p.size_label ? ` (${p.size_label})` : ""), sellBy: p.sell_by, priceCents: p.price_cents, vatRate: e?.vat_rate ?? 15, qty: q, onHand: p.on_hand, limitGrams: lim };
  };
  const setQty = (p: FoundProduct, q: number) => {
    setError("");
    if (pending) return;
    if (q > p.on_hand) { setError(`Only ${fmtQty(p.on_hand, p.sell_by)} of ${p.name} in stock.`); return; }
    setLines((cur) => {
      const i = cur.findIndex((l) => l.productId === p.id);
      if (q <= 0) return cur.filter((l) => l.productId !== p.id);
      if (i < 0) return [...cur, toLine(p, q)];
      return cur.map((l, j) => (j === i ? { ...l, qty: q, onHand: p.on_hand, priceCents: p.price_cents } : l));
    });
  };
  const inCart = (id: string) => lines.find((l) => l.productId === id)?.qty ?? 0;
  const tap = (p: FoundProduct) => {
    if (pending) return;
    if (p.on_hand <= 0) { setError(`${p.name} is out of stock.`); return; }
    if (p.sell_by === "gram") setWeigh({ p, current: inCart(p.id) || null });
    else setQty(p, inCart(p.id) + 1);
  };
  const byId = (id: string) => known.current.get(id);
  // Taking one off or removing a line never needs the catalogue, so a line that's no longer for sale can always go.
  const lessOne = (id: string) => setLines((cur) => cur.flatMap((l) => (l.productId !== id ? [l] : l.qty > 1 ? [{ ...l, qty: l.qty - 1 }] : [])));
  const removeLine = (id: string) => setLines((cur) => cur.filter((l) => l.productId !== id));

  const findByCode = useCallback(async (code: string) => {
    if (!till || !code.trim()) return;
    const { data, error: err } = await supabase.rpc("find_products", { p_shop_id: till.shopId, p_query: code.trim(), p_category_id: null });
    if (err) return setError(friendlyError(err));
    const list = ((data ?? []) as FoundProduct[]).map((p) => ({ ...p, on_hand: Number(p.on_hand) }));
    const hit = list.filter((p) => p.matched_code);
    const pick = hit.length === 1 ? hit[0] : list.length === 1 ? list[0] : null;
    if (pick) { setQ(""); tap(pick); } else if (!list.length) setError(`Nothing matches “${code}”.`);
  }, [till?.shopId, products, extra, lines]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = results ?? products;

  const totals = cartTotals(lines);
  const needsMember = lines.some((l) => extra[l.productId]?.counts_to_limit);
  const allowance = member && allow?.memberId === member.id ? allow.data : null;
  const allowanceReady = !member || !!allowance;
  const dailyLeft = allowance?.daily_left_g ?? null;
  const monthlyLeft = allowance?.monthly_left_g ?? null;
  const overDaily = dailyLeft !== null && totals.grams > Number(dailyLeft);
  const overMonthly = monthlyLeft !== null && totals.grams > Number(monthlyLeft);
  const goneLines = lines.filter((l) => l.gone);
  const blocked = lines.length === 0 || (needsMember && !member) || overDaily || overMonthly || !allowanceReady || goneLines.length > 0 || !!pending;
  const rates = [...new Set(lines.map((l) => l.vatRate))];
  const vatLabel = rates.length === 1 ? `VAT included (${rates[0]}%)` : "VAT included";
  const modalOpen = paying || !!weigh || !!done || !!scan;

  async function send(draft: SaleDraft) {
    setBusy(true); setPayError(""); setError("");
    const { data, error: err } = await supabase.rpc("create_sale", { p: draft.payload });
    if (err) {
      setBusy(false);
      if (isNetworkError(err)) {
        // We can't tell whether the sale was saved. Freeze the cart and retry exactly this sale (same reference = never sold twice).
        setPending(draft); setPaying(false);
      } else { setPending(null); setPayError(friendlyError(err)); }
      return;
    }
    const sale = data as { id: string; sale_no: string; total_cents: number; change_cents: number };
    setBusy(false); setPaying(false); setPending(null);
    setDone({ id: sale.id, sale_no: sale.sale_no, total_cents: Number(sale.total_cents), change_cents: Number(sale.change_cents), receipt: null, receiptError: "" });
    setLines([]); setMember(null); setRef(newRef()); setNotice("");
    void loadReceipt(sale.id);
    void loadProducts();
  }

  async function loadReceipt(id: string) {
    const r = await supabase.rpc("sale_receipt", { p_sale_id: id });
    setDone((d) => (d && d.id === id ? { ...d, receipt: (r.data ?? null) as Receipt | null, receiptError: r.error ? friendlyError(r.error) : "" } : d));
  }

  function pay(payments: Payment[]) {
    if (!till) return;
    void send({ ref, payload: {
      till_id: till.tillId, client_ref: ref, member_id: member?.id ?? null,
      lines: lines.map((l) => ({ product_id: l.productId, qty: l.qty })),
      payments: payments.filter((x) => x.amount_cents > 0),
    } });
  }

  function clearSale() {
    if (pending) return;
    if (lines.length && !confirm("Clear this cart?")) return;
    setLines([]); setMember(null); setError(""); setRef(newRef());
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

  return (
    <div className="pos">
      <section className="pos-main" inert={modalOpen}>
        <div className="pos-member card">
          {member ? (
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
              <div className="row">
                <span className="avatar lg">{member.first_name[0]}{member.last_name[0]}</span>
                <div>
                  <div className="eyebrow" style={{ fontSize: 11 }}>Member</div>
                  <b style={{ fontSize: 17 }}>{fullName(member)}</b>
                  <div className="small muted mono">{member.member_no}</div>
                </div>
              </div>
              <div className="row" style={{ flexWrap: "wrap" }}>
                {allowError && !allowance ? (
                  <span className="badge danger">Allowance unavailable <button className="linkbtn" onClick={() => setAllowTry((n) => n + 1)}>Retry</button></span>
                ) : !allowance ? <span className="badge">Checking allowance…</span>
                  : allowance.daily_limit_g !== null || allowance.monthly_limit_g !== null ? (
                  <>
                    {allowance.daily_left_g !== null && <span className={`allow ${overDaily ? "over" : ""}`}><small>Left today</small><b className="mono">{grams(Number(allowance.daily_left_g))}</b></span>}
                    {allowance.monthly_left_g !== null && <span className={`allow ${overMonthly ? "over" : ""}`}><small>Left this month</small><b className="mono">{grams(Number(allowance.monthly_left_g))}</b></span>}
                  </>
                ) : <span className="badge ok">No limits set</span>}
                <button className="btn small ghost" disabled={!!pending} onClick={() => setMember(null)}>Change</button>
              </div>
            </div>
          ) : (
            <div className="pos-member-find">
              <div className="searchbar" style={{ margin: 0 }}>
                <svg viewBox="0 0 24 24" aria-hidden><circle cx="12" cy="8" r="4" /><path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" /></svg>
                <input className="input" placeholder="Member: name, cell, ID or member number" value={mq} onChange={(e) => setMq(e.target.value)} aria-label="Find member" />
                <button className="btn primary" onClick={() => setScan("member")}>Scan card</button>
              </div>
              {mResults.length > 0 && (
                <ul className="pick-list">
                  {mResults.slice(0, 6).map((m) => (
                    <li key={m.id}><button onClick={() => chooseMember(m)}>
                      <span className="avatar">{m.first_name[0]}{m.last_name[0]}</span>
                      <span><b>{fullName(m)}</b><br /><span className="small muted mono">{m.member_no}</span></span>
                      <span className={`badge ${m.status === "active" ? "ok" : "warn"}`}>{STATUS_LABEL[m.status]}</span>
                    </button></li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>

        <div className="searchbar">
          <svg viewBox="0 0 24 24" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
          <input className="input" type="search" placeholder="Find product, or scan barcode / QR" value={q}
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void findByCode(q); }} aria-label="Find product" />
          <button className="btn primary" onClick={() => setScan("product")}>
            <svg viewBox="0 0 24 24" aria-hidden className="ico"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 9v6M10 9v6M13 9v6M16 9v6" /></svg>
            Scan
          </button>
        </div>
        <div className="chips" role="tablist" aria-label="Categories">
          <button role="tab" aria-selected={cat === null} onClick={() => setCat(null)}>All</button>
          {cats.filter((c) => products.some((p) => p.category_id === c.id)).map((c) => (
            <button key={c.id} role="tab" aria-selected={cat === c.id} onClick={() => setCat(cat === c.id ? null : c.id)}><CategoryIcon icon={c.icon} size={18} />{c.name}</button>
          ))}
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {notice && <div className="notice-text small" role="status">{notice} <button className="linkbtn" onClick={() => setNotice("")}>OK</button></div>}

        {shown.length === 0 ? (
          <div className="card empty"><img src="/brand/kingfisher-mark-hd.webp" alt="" />{products.length ? `Nothing matches “${q}”.` : "No products yet. A manager adds them under Products."}</div>
        ) : (
          <div className="pos-grid">
            {shown.map((p) => {
              const c = cats.find((x) => x.id === p.category_id);
              const n = inCart(p.id);
              return (
                <button key={p.id} className={`pos-item ${n ? "in" : ""} ${p.on_hand <= 0 ? "out" : ""}`} onClick={() => tap(p)}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <ProductThumb path={p.image_path} icon={c?.icon ?? "box"} size="lg" />
                    {n > 0 ? <span className="pos-count mono">{p.sell_by === "gram" ? grams(n) : `× ${n}`}</span> : p.strain_type ? <span className={`badge strain ${p.strain_type}`}>{STRAIN_LABEL[p.strain_type]}</span> : null}
                  </div>
                  <b className="pos-name">{p.name}</b>
                  <span className="small muted">{[p.size_label, p.strain].filter(Boolean).join(" · ") || p.category_name}</span>
                  <span className="pos-foot">
                    <span className="mono price">{money(p.price_cents)}<small> {per(p.sell_by)}</small></span>
                    <span className={`small mono ${p.on_hand <= 0 ? "stock out" : "muted"}`}>{p.on_hand <= 0 ? "Out" : fmtQty(p.on_hand, p.sell_by)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <aside className="pos-cart card" inert={modalOpen}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3>Current sale</h3>
          {lines.length > 0 && <button className="linkbtn" onClick={clearSale}>Clear</button>}
        </div>
        {lines.length === 0 ? (
          <div className="pos-empty"><img src="/brand/kingfisher-mark-hd.webp" alt="" /><span>Tap a product or scan to start.</span></div>
        ) : (
          <ul className="cart">
            {lines.map((l) => {
              const p = byId(l.productId);
              return (
                <li key={l.productId}>
                  <div className="cart-top"><b>{l.name}{l.gone && <span className="badge danger" style={{ marginLeft: 8 }}>No longer for sale</span>}</b><span className="mono">{money(lineCents(l))}</span></div>
                  <div className="cart-bottom">
                    <span className="small muted mono">{money(l.priceCents)} {per(l.sellBy)}</span>
                    {l.sellBy === "gram" ? (
                      <span className="row" style={{ gap: 6 }}>
                        <button className="btn small" disabled={l.gone || !p} onClick={() => p && setWeigh({ p, current: l.qty })}>{grams(l.qty)} · change</button>
                        <button className="qty-btn" aria-label="Remove" onClick={() => removeLine(l.productId)}>×</button>
                      </span>
                    ) : (
                      <span className="stepper">
                        <button aria-label="One less" onClick={() => lessOne(l.productId)}>−</button>
                        <span className="mono">{l.qty}</span>
                        <button aria-label="One more" onClick={() => p && setQty(p, l.qty + 1)}>+</button>
                      </span>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="cart-sum">
          {totals.grams > 0 && <div className="row-between"><span className="muted">Counts to limits</span><span className="mono">{grams(totals.grams)}</span></div>}
          <div className="row-between"><span className="muted">{vatLabel}</span><span className="mono">{money(totals.vat)}</span></div>
          <div className="row-between cart-total"><span>Total</span><span className="mono">{money(totals.total)}</span></div>
          {needsMember && !member && <div className="notice-text small">Choose the member first: this sale has products that need a member.</div>}
          {(overDaily || overMonthly) && <div className="error small">Over the member's {overDaily ? "daily" : "monthly"} limit. Take some off.</div>}
          {goneLines.length > 0 && <div className="error small">Remove items that are no longer for sale.</div>}
          {pending && (
            <div className="error small" role="alert">
              The connection dropped while saving this sale, so we can't tell if it went through. Don't take money again yet.
              <div className="row" style={{ marginTop: 8 }}><button className="btn small primary" disabled={busy} onClick={() => void send(pending)}>{busy ? "Checking…" : "Check and finish sale"}</button></div>
            </div>
          )}
          <button className="btn green block pay-go" disabled={blocked} onClick={() => { setPayError(""); setPaying(true); }}>Pay {lines.length ? money(totals.total) : ""}</button>
        </div>
      </aside>

      {weigh && <WeighDialog p={weigh.p} current={weigh.current} onClose={() => setWeigh(null)} onSet={(g) => { setQty(weigh.p, g); setWeigh(null); }} />}
      {scan && <Scanner barcodes={scan === "product"} title={scan === "member" ? "Scan member card" : "Scan product"} hint={scan === "member" ? undefined : "Hold the barcode or CannaPOS QR label inside the frame."}
        onClose={() => setScan(null)} onResult={(t) => { if (scan === "member") void onMemberScan(t); else { setScan(null); void findByCode(t); } }} />}
      {paying && <PaymentDialog total={totals.total} hasMember={!!member} busy={busy} error={payError} onClose={() => setPaying(false)} onPay={(p) => void pay(p)} />}
      {done && (
        <div className="modal" role="dialog" aria-modal aria-label="Sale complete">
          <div className="modal-card success-card" style={{ textAlign: "center" }}>
            <div className="success-mark">✓</div>
            <h2>Sale complete</h2>
            <div className="small muted mono">{done.sale_no}</div>
            {done.change_cents > 0 ? (
              <div className="pay-change big"><span>Change to give</span><span className="mono">{money(done.change_cents)}</span></div>
            ) : <div className="mono" style={{ fontSize: 28, fontWeight: 700 }}>{money(done.total_cents)}</div>}
            {done.receiptError && <div className="error small">The sale is saved, but the receipt didn't load. <button className="linkbtn" onClick={() => void loadReceipt(done.id)}>Try again</button></div>}
            <div className="row" style={{ justifyContent: "center", flexWrap: "wrap" }}>
              <button className="btn" disabled={!done.receipt} onClick={printReceipt}>{done.receipt ? "Print receipt" : "Loading receipt…"}</button>
              <button className="btn green" autoFocus onClick={() => setDone(null)}>Next sale</button>
            </div>
          </div>
          {done.receipt && <PrintableReceipt r={done.receipt} />}
        </div>
      )}
    </div>
  );
}

function WeighDialog({ p, current, onClose, onSet }: { p: FoundProduct; current: number | null; onClose: () => void; onSet: (g: number) => void }) {
  const [v, setV] = useState(current ? String(current) : "");
  const g = Math.round(Number(v.replace(",", ".")) * 100) / 100;
  const ok = Number.isFinite(g) && g > 0 && g <= p.on_hand;
  return (
    <div className="modal" role="dialog" aria-modal aria-label={`Weigh ${p.name}`}>
      <div className="modal-card">
        <div><div className="eyebrow">Weigh at the counter</div><h2 style={{ marginTop: 6 }}>{p.name}</h2><p className="small muted mono" style={{ marginTop: 4 }}>{money(p.price_cents)} /g · {fmtQty(p.on_hand, "gram")} in stock</p></div>
        <div className="chips wrap">{WEIGHTS.filter((w) => w <= p.on_hand).map((w) => <button key={w} aria-selected={g === w} onClick={() => setV(String(w))}>{grams(w)}</button>)}</div>
        <div className="field">
          <label htmlFor="weigh">Grams on the scale</label>
          <input id="weigh" className="input mono pay-input" inputMode="decimal" autoFocus placeholder="0.00" value={v} onChange={(e) => setV(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && ok) onSet(g); }} />
        </div>
        <div className="pay-change"><span>Price</span><span className="mono">{ok ? money(Math.round(g * p.price_cents)) : "–"}</span></div>
        {Number.isFinite(g) && g > p.on_hand && <div className="error">Only {fmtQty(p.on_hand, "gram")} in stock.</div>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          {current ? <button className="btn ghost" onClick={() => onSet(0)}>Remove</button> : null}
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn green" disabled={!ok} onClick={() => onSet(g)}>{current ? "Update" : "Add to sale"}</button>
        </div>
      </div>
    </div>
  );
}

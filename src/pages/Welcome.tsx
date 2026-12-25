import { qtyCents } from "../lib/checkout";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Logo } from "../components/Brand";
import Icon, { type IconName } from "../components/Icon";
import CategoryPicker from "../components/CategoryPicker";
import { Card, Choice } from "../components/Controls";
import { ReceiptSlip } from "../components/Receipt";
import { useAuth } from "../lib/auth";
import { staffAdmin } from "../lib/api";
import { getTill, saveTill } from "../lib/device";
import { setupReturn, downloadTemplate } from "../lib/importer";
import { money } from "../lib/products";
import { refreshSettings, type BusinessSettings } from "../lib/settings";
import { supabase, friendlyError } from "../lib/supabase";
import type { Receipt } from "../lib/checkout";

type Step = "business" | "questions" | "products" | "members" | "staff" | "till" | "practice" | "finish";
const STEPS: [Step, string, IconName, string][] = [
  ["business", "Your business", "shops", "Name, shop and VAT number"],
  ["questions", "How you work", "target", "Three quick questions"],
  ["products", "Products", "products", "Categories and your product list"],
  ["members", "Members", "members", "Bring your member list"],
  ["staff", "Staff", "staff", "Budtenders and their PINs"],
  ["till", "Till", "checkout", "Make a tablet your counter"],
  ["practice", "Practice sale", "receipt", "Try it. Nothing is saved"],
  ["finish", "Ready", "spark", "Open your shop"],
];
interface Status {
  done: boolean; needs_wizard: boolean; progress: Record<string, string>; business_name: string; trial_ends_at: string | null;
  shop: { id: string; name: string; code: string; vat_number: string | null; address: string | null } | null;
  counts: { categories: number; products: number; members: number; staff: number; tills: number; imports: number };
}
interface PracticeItem { id: string; name: string; price_cents: number; sell_by: "gram" | "unit"; vat_rate: number }

// Road to launch step 2: a new owner sets up the business in about 15 minutes. Progress is saved after every step.
export default function Welcome() {
  const { state } = useAuth();
  const nav = useNavigate();
  const token = state.status === "ready" ? state.session.access_token : "";
  const me = state.status === "ready" ? state.staff : null;
  const [st, setSt] = useState<Status | null>(null);
  const [step, setStep] = useState<Step>("business");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(async (jump: boolean) => {
    const { data, error: err } = await supabase.rpc("setup_status");
    if (err) return setError(friendlyError(err));
    const s = data as Status;
    setSt(s);
    if (jump) setStep(STEPS.find(([k]) => !s.progress[k])?.[0] ?? "finish");
  }, []);
  useEffect(() => { if (token) { setupReturn.set(); void load(true); } }, [token, load]);

  const idx = STEPS.findIndex(([k]) => k === step);
  const go = (s: Step) => { setError(""); setNote(""); setStep(s); window.scrollTo({ top: 0 }); };
  async function next(mark = true) {
    if (mark) {
      const { data, error: err } = await supabase.rpc("save_setup_step", { p_step: step });
      if (err) return setError(friendlyError(err));
      setSt(data as Status);
    }
    go(STEPS[Math.min(idx + 1, STEPS.length - 1)]![0]);
  }
  async function finish() {
    setBusy(true);
    const { error: err } = await supabase.rpc("save_setup_step", { p_step: "finish" });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setupReturn.clear();
    nav("/start", { replace: true });
  }
  const later = () => { sessionStorage.setItem("cannapos.setupLater", "1"); setupReturn.clear(); nav("/start", { replace: true }); };
  const openImport = (kind: string) => { setupReturn.set(); nav(`/import?kind=${kind}`); };

  if (!me || !st) return <div className="shell office wiz"><div className="wiz-main"><p className="muted">{error || "Loading your setup…"}</p></div></div>;
  const doneCount = STEPS.filter(([k]) => k !== "finish" && st.progress[k]).length;
  const trialDays = st.trial_ends_at ? Math.max(0, Math.ceil((new Date(st.trial_ends_at).getTime() - Date.now()) / 86400000)) : null;

  return (
    <div className="shell office wiz">
      <aside className="wiz-rail">
        <Logo className="wiz-logo" />
        <div className="wiz-hello">
          <div className="eyebrow">Setup · {doneCount} of {STEPS.length - 1} done</div>
          <h2>Welcome, {me.full_name.split(" ")[0]}.</h2>
          <p>Let's get {st.business_name} ready to trade.</p>
          <div className="wiz-bar" aria-hidden><i style={{ width: `${(doneCount / (STEPS.length - 1)) * 100}%` }} /></div>
        </div>
        <ol className="wiz-steps">
          {STEPS.map(([k, l, ic, sub], i) => (
            <li key={k}>
              <button className={`${k === step ? "now" : ""} ${st.progress[k] ? "done" : ""}`} onClick={() => go(k)} aria-current={k === step ? "step" : undefined}>
                <i>{st.progress[k] ? <Icon name="spark" size={14} /> : <Icon name={ic} size={15} />}</i>
                <span><b>{i + 1}. {l}</b><small>{sub}</small></span>
              </button>
            </li>
          ))}
        </ol>
        <div className="wiz-foot">
          {trialDays !== null && <span className="wiz-trial"><Icon name="clock" size={15} />{trialDays} days left in your free trial</span>}
          <button className="btn ghost small" onClick={later}>Finish later</button>
        </div>
        <img className="wiz-bird" src="/brand/kingfisher-mark-hd.webp" alt="" width={1400} height={1309} />
      </aside>

      <main className="wiz-main">
        <div className="wiz-head">
          <div className="eyebrow">Step {idx + 1} of {STEPS.length}</div>
          <h1>{STEPS[idx]![1]}</h1>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {note && <div className="notice" role="status">{note}</div>}

        {step === "business" && <BusinessStep st={st} orgId={me.organisation_id} onSaved={async () => { await load(false); await next(); }} setError={setError} />}

        {step === "questions" && <QuestionsStep onSaved={() => void next()} setError={setError} />}

        {step === "products" && (<>
          <Card icon="products" title="What do you sell?" sub="Tick your categories. You can rename or add more later under Inventory.">
            <CategoryPicker onError={setError} onAdded={(n) => { setNote(`${n} categor${n === 1 ? "y" : "ies"} added.`); void load(false); }} />
          </Card>
          <ImportCard kind="products" icon="products" have={st.counts.products} noun="products"
            text="Have a product list in Excel or from your old till? Bring it in with prices, barcodes and the stock on your shelves." onImport={openImport} />
          <Nav onBack={() => go("questions")} onNext={() => void next()} nextLabel={st.counts.products ? "Continue" : "Skip for now"} />
        </>)}

        {step === "members" && (<>
          <ImportCard kind="members" icon="members" have={st.counts.members} noun="members"
            text="Moving from another system? Import your member list: they stay active, and the till asks staff to check each member's ID and privacy notice on their first visit." onImport={openImport} />
          <Card icon="idcard" title="Starting fresh?" sub="No list to bring? Members sign up at the counter: ID, photo and signature on the tablet, in about two minutes.">
            <p className="muted small">You'll find this under Members, New member, once you're set up.</p>
          </Card>
          <Nav onBack={() => go("products")} onNext={() => void next()} nextLabel={st.counts.members ? "Continue" : "Skip for now"} />
        </>)}

        {step === "staff" && <StaffStep shopId={st.shop?.id ?? ""} onDone={() => void next()} onBack={() => go("members")} reload={() => void load(false)} />}

        {step === "till" && <TillStep st={st} onDone={() => void next()} onBack={() => go("staff")} reload={() => void load(false)} setError={setError} />}

        {step === "practice" && <PracticeStep st={st} onDone={() => void next()} onBack={() => go("till")} />}

        {step === "finish" && (
          <section className="wiz-done">
            <span className="wiz-done-ic"><Icon name="spark" size={34} /></span>
            <h2>{st.business_name} is ready to trade.</h2>
            <p className="muted">Here's what's set up. Anything skipped can be done any time from the menu.</p>
            <ul className="wiz-sum">
              <li className={st.shop?.vat_number ? "ok" : ""}><Icon name="shops" size={18} /><span><b>{st.shop?.name}</b> · {st.shop?.vat_number ? `VAT ${st.shop.vat_number}` : "No VAT number yet (slips say SALES SLIP)"}</span></li>
              <li className={st.counts.categories ? "ok" : ""}><Icon name="products" size={18} /><span><b>{st.counts.products}</b> products in <b>{st.counts.categories}</b> categories</span></li>
              <li className={st.counts.members ? "ok" : ""}><Icon name="members" size={18} /><span><b>{st.counts.members}</b> members</span></li>
              <li className={st.counts.staff > 1 ? "ok" : ""}><Icon name="staff" size={18} /><span><b>{st.counts.staff}</b> {st.counts.staff === 1 ? "person (you)" : "people on the team"}</span></li>
              <li className={st.counts.tills ? "ok" : ""}><Icon name="checkout" size={18} /><span><b>{st.counts.tills}</b> {st.counts.tills === 1 ? "till" : "tills"} registered</span></li>
            </ul>
            <div className="row" style={{ justifyContent: "center" }}>
              <button className="btn" onClick={() => go("business")}>Check a step again</button>
              <button className="btn primary wiz-go" disabled={busy} onClick={() => void finish()}>Open my CannaPOS <Icon name="right" size={18} /></button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

function Nav({ onBack, onNext, nextLabel = "Continue", busy = false, submit = false }: { onBack?: () => void; onNext?: () => void; nextLabel?: string; busy?: boolean; submit?: boolean }) {
  return (
    <div className="wiz-nav">
      {onBack ? <button type="button" className="btn ghost" onClick={onBack}>Back</button> : <span />}
      <button type={submit ? "submit" : "button"} className="btn primary" disabled={busy} onClick={submit ? undefined : onNext}>{busy ? "Saving…" : nextLabel} <Icon name="right" size={17} /></button>
    </div>
  );
}

function ImportCard({ kind, icon, have, noun, text, onImport }: { kind: string; icon: IconName; have: number; noun: string; text: string; onImport: (k: string) => void }) {
  return (
    <Card icon={icon} title={`Import your ${noun}`} sub={text}>
      <div className="wiz-imp">
        <span className={`pill ${have ? "ok" : ""}`}>{have ? `${have.toLocaleString("en-ZA")} ${noun} in CannaPOS` : `No ${noun} yet`}</span>
        <div className="row">
          <button type="button" className="btn ghost" onClick={() => downloadTemplate(kind as "members" | "products")}><Icon name="arrowdn" size={16} />Template</button>
          <button type="button" className="btn primary" onClick={() => onImport(kind)}><Icon name="arrowup" size={16} />Import from a file</button>
        </div>
      </div>
    </Card>
  );
}

function BusinessStep({ st, orgId, onSaved, setError }: { st: Status; orgId: string; onSaved: () => Promise<void>; setError: (m: string) => void }) {
  const [biz, setBiz] = useState(st.business_name);
  const [shop, setShop] = useState(st.shop?.name ?? "");
  const [vat, setVat] = useState(st.shop?.vat_number ?? "");
  const [addr, setAddr] = useState(st.shop?.address ?? "");
  const [busy, setBusy] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    const v = vat.replace(/\s/g, "");
    if (v && !/^4\d{9}$/.test(v)) return setError("A South African VAT number is 10 digits and starts with 4. Leave it empty if you're not registered.");
    setBusy(true); setError("");
    const org = await supabase.from("organisations").update({ name: biz.trim() }).eq("id", orgId);
    const sh = st.shop ? await supabase.from("shops").update({ name: shop.trim(), vat_number: v || null, address: addr.trim() || null }).eq("id", st.shop.id) : { error: null };
    setBusy(false);
    if (org.error || sh.error) return setError(friendlyError(org.error ?? sh.error));
    await onSaved();
  }
  return (
    <form className="wiz-form" onSubmit={save}>
      <Card icon="shops" title="Business and first shop" sub="This is what customers see on receipts. You can add more shops later under Branches.">
        <div className="form-row">
          <div className="field"><label htmlFor="w-biz">Business name</label><input id="w-biz" className="input" value={biz} onChange={(e) => setBiz(e.target.value)} required minLength={2} /></div>
          <div className="field"><label htmlFor="w-shop">First shop</label><input id="w-shop" className="input" value={shop} onChange={(e) => setShop(e.target.value)} required minLength={2} /></div>
        </div>
        <div className="form-row">
          <div className="field"><label htmlFor="w-vat">VAT number <span className="muted">(if registered)</span></label><input id="w-vat" className="input mono" inputMode="numeric" value={vat} onChange={(e) => setVat(e.target.value)} placeholder="4xxxxxxxxx" /></div>
          <div className="field"><label htmlFor="w-addr">Shop address</label><input id="w-addr" className="input" value={addr} onChange={(e) => setAddr(e.target.value)} placeholder="Street, town" /></div>
        </div>
        <p className="muted small">With a VAT number, slips print as TAX INVOICE. Without one they say SALES SLIP.</p>
      </Card>
      <Nav submit busy={busy} nextLabel="Save and continue" />
    </form>
  );
}

function QuestionsStep({ onSaved, setError }: { onSaved: () => void; setError: (m: string) => void }) {
  const [s, setS] = useState<BusinessSettings | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { void supabase.rpc("business_settings").then(({ data }) => setS(data as BusinessSettings)); }, []);
  if (!s) return <p className="muted">Loading…</p>;
  async function save() {
    if (!s) return;
    setBusy(true); setError("");
    const { error } = await supabase.rpc("set_business_settings", { p: { members_only: s.members_only, approval: s.approval, vat_registered: s.vat_registered } });
    setBusy(false);
    if (error) return setError(friendlyError(error));
    await refreshSettings();
    onSaved();
  }
  return (<>
    <Card icon="members" title="1. Who can buy?" sub="Clubs sell to members only. Open shops let walk-ins buy accessories and glass; cannabis always needs a member.">
      <Choice value={s.members_only ? "club" : "open"} onChange={(v) => setS({ ...s, members_only: v === "club" })} options={[
        ["club", "Members-only club", "Every sale needs a member"], ["open", "Open shop", "Walk-ins welcome for non-cannabis items"]]} />
    </Card>
    <Card icon="idcard" title="2. How do new members join?" sub="Either way, staff check ID at the counter and the member signs the privacy notice.">
      <Choice value={s.approval} onChange={(v) => setS({ ...s, approval: v as BusinessSettings["approval"] })} options={[
        ["review", "A manager approves", "New members wait on an approvals list"], ["instant", "Straight away", "Active as soon as the sign-up is done"]]} />
    </Card>
    <Card icon="receipt" title="3. Are you VAT registered?" sub="Prices are always shown with VAT included. This sets the VAT on every product and slip.">
      <Choice value={s.vat_registered ? "yes" : "no"} onChange={(v) => setS({ ...s, vat_registered: v === "yes" })} options={[
        ["yes", "Yes, 15% VAT", "Slips show the VAT part"], ["no", "Not registered", "No VAT on slips"]]} />
    </Card>
    <p className="muted small">Everything else (limits, receipts, privacy periods) has sensible defaults. Fine-tune it any time under Business settings.</p>
    <Nav onNext={() => void save()} busy={busy} nextLabel="Save and continue" />
  </>);
}

interface StaffRow { id: string; full_name: string; staff_code: string; role: string }
function StaffStep({ shopId, onDone, onBack, reload }: { shopId: string; onDone: () => void; onBack: () => void; reload: () => void }) {
  const [team, setTeam] = useState<StaffRow[]>([]);
  const [f, setF] = useState({ full_name: "", role: "budtender", pin: "", email: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState("");
  const loadTeam = useCallback(() => void supabase.from("staff").select("id, full_name, staff_code, role").order("created_at").then(({ data }) => setTeam((data ?? []) as StaffRow[])), []);
  useEffect(loadTeam, [loadTeam]);
  function randomPin() { const n = new Uint32Array(1); crypto.getRandomValues(n); setF({ ...f, pin: String(100000 + (n[0]! % 900000)) }); }
  async function add(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(""); setAdded("");
    try {
      const res = await staffAdmin({ action: "create", ...f, shop_id: shopId });
      setAdded(`${f.full_name} added. Staff ID ${String(res.staff_code)}, PIN ${f.pin}. Tell them privately.`);
      setF({ full_name: "", role: "budtender", pin: "", email: "" });
      loadTeam(); reload();
    } catch (err) { setError(friendlyError(err)); }
    setBusy(false);
  }
  return (<>
    <Card icon="staff" title="Add your team" sub="Budtenders sign in on the till with a staff ID and a 6-digit PIN. Managers use email and two-step sign-in.">
      <form className="form" onSubmit={add}>
        <div className="form-row">
          <div className="field"><label htmlFor="s-n">Full name</label><input id="s-n" className="input" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} required minLength={2} /></div>
          <div className="field"><label htmlFor="s-r">Role</label>
            <select id="s-r" className="input" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}><option value="budtender">Budtender</option><option value="manager">Manager</option></select></div>
          {f.role === "manager" && <div className="field"><label htmlFor="s-e">Email (invite goes here)</label><input id="s-e" className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></div>}
          <div className="field"><label htmlFor="s-p">6-digit PIN</label>
            <div className="row" style={{ gap: 6, flexWrap: "nowrap" }}>
              <input id="s-p" className="input mono" inputMode="numeric" maxLength={6} value={f.pin} onChange={(e) => setF({ ...f, pin: e.target.value.replace(/\D/g, "") })} required pattern="\d{6}" />
              <button type="button" className="btn" onClick={randomPin}>Make one</button>
            </div></div>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {added && <div className="notice mono small" role="status">{added}</div>}
        <div><button className="btn primary" disabled={busy}><Icon name="plus" size={16} />{busy ? "Adding…" : "Add to the team"}</button></div>
      </form>
      <ul className="wiz-team">
        {team.map((t) => <li key={t.id}><span className="av">{t.full_name.slice(0, 1)}</span><b>{t.full_name}</b><span className="mono small muted">{t.staff_code}</span><span className={`badge ${t.role}`}>{t.role}</span></li>)}
      </ul>
    </Card>
    <Nav onBack={onBack} onNext={onDone} nextLabel={team.length > 1 ? "Continue" : "Skip for now"} />
  </>);
}

function TillStep({ st, onDone, onBack, reload, setError }: { st: Status; onDone: () => void; onBack: () => void; reload: () => void; setError: (m: string) => void }) {
  const [name, setName] = useState("Till 1");
  const [busy, setBusy] = useState(false);
  const [mine, setMine] = useState(getTill());
  async function register() {
    if (!st.shop) return;
    setBusy(true); setError("");
    const { data, error } = await supabase.rpc("register_till", { p_shop_id: st.shop.id, p_name: name.trim() }).single<{ till_id: string; till_secret: string }>();
    setBusy(false);
    if (error || !data) return setError(friendlyError(error));
    const reg = { tillId: data.till_id, tillSecret: data.till_secret, tillName: name.trim(), shopId: st.shop.id, shopName: st.shop.name };
    saveTill(reg); setMine(reg); reload();
  }
  return (<>
    <div className="wiz-two">
      <Card icon="checkout" title="Is this the counter tablet?" sub="Register this device as a till. Staff can then sign in here with their PIN and sell.">
        {mine ? <div className="notice"><b>{mine.tillName}</b> is registered on this device for {mine.shopName}. ✓</div> : (
          <div className="form">
            <div className="field"><label htmlFor="t-n">Till name</label><input id="t-n" className="input" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><button className="btn primary" disabled={busy || name.trim().length < 2} onClick={() => void register()}>{busy ? "Registering…" : "Make this device a till"}</button></div>
          </div>
        )}
      </Card>
      <Card icon="sync" title="Using another tablet?" sub="On the tablet: open CannaPOS, sign in as owner, then Tills, Register this device. Your phone or PC can stay a back-office screen.">
        <p className="muted small">{st.counts.tills ? `${st.counts.tills} till${st.counts.tills === 1 ? "" : "s"} registered so far.` : "No tills yet."} Scanners, slip printers and cash drawers are set per till under Tills, Hardware.</p>
      </Card>
    </div>
    <Nav onBack={onBack} onNext={onDone} nextLabel={st.counts.tills || mine ? "Continue" : "Skip for now"} />
  </>);
}

function PracticeStep({ st, onDone, onBack }: { st: Status; onDone: () => void; onBack: () => void }) {
  const [items, setItems] = useState<PracticeItem[]>([]);
  const [cart, setCart] = useState<{ p: PracticeItem; qty: number }[]>([]);
  const [paid, setPaid] = useState<Receipt | null>(null);
  useEffect(() => {
    void supabase.from("products").select("id, name, price_cents, sell_by, vat_rate").is("archived_at", null).eq("active", true).order("name").limit(8)
      .then(({ data }) => setItems((data ?? []) as PracticeItem[]));
  }, []);
  const demo: PracticeItem[] = items.length ? items : [
    { id: "d1", name: "Durban Poison", price_cents: 12000, sell_by: "gram", vat_rate: 15 },
    { id: "d2", name: "King-size papers", price_cents: 2500, sell_by: "unit", vat_rate: 15 },
    { id: "d3", name: "Glass pipe", price_cents: 18000, sell_by: "unit", vat_rate: 15 }];
  const add = (p: PracticeItem) => setCart((c) => { const x = c.find((l) => l.p.id === p.id); return x ? c.map((l) => (l.p.id === p.id ? { ...l, qty: l.qty + 1 } : l)) : [...c, { p, qty: 1 }]; });
  const total = cart.reduce((a, l) => a + qtyCents(l.qty, l.p.price_cents), 0);
  const tendered = Math.ceil(total / 10000) * 10000 || total;
  function pay() {
    const vat = cart.reduce((a, l) => a + Math.round((qtyCents(l.qty, l.p.price_cents) * l.p.vat_rate) / (100 + l.p.vat_rate)), 0);
    setPaid({
      id: "practice", sale_no: "PRACTICE", status: "completed", created_at: new Date().toISOString(), total_cents: total, vat_cents: vat, change_cents: tendered - total,
      limit_grams: 0, till_id: "", staff_id: "", member_id: null, void_reason: null, voided_at: null, voided_by_name: null,
      business: st.business_name, shop: { name: st.shop?.name ?? "", address: st.shop?.address ?? null, vat_number: st.shop?.vat_number ?? null, timezone: "Africa/Johannesburg" },
      till_name: getTill()?.tillName ?? "Practice", staff_name: "You", member: null,
      lines: cart.map((l, i) => ({ id: String(i), product_id: l.p.id, name: l.p.name, sell_by: l.p.sell_by, qty: l.qty, unit_price_cents: l.p.price_cents, line_cents: qtyCents(l.qty, l.p.price_cents), vat_rate: l.p.vat_rate, refunded_qty: 0, batch_code: "" })),
      payments: [{ method: "cash", amount_cents: total, tendered_cents: tendered }], refunds: [],
    });
  }
  return (<>
    <p className="muted">A dry run of the counter. Tap products, take cash, see the slip. Nothing is saved, nothing counts in reports.{!items.length && " (You have no products yet, so these are examples.)"}</p>
    <div className="wiz-practice">
      <div className="wp-till">
        <div className="wp-label">Tap to add</div>
        <div className="wp-items">
          {demo.map((p) => <button key={p.id} className="wp-item" onClick={() => add(p)} disabled={!!paid}><b>{p.name}</b><small>{money(p.price_cents)}{p.sell_by === "gram" ? "/g" : ""}</small></button>)}
        </div>
        <div className="wp-cart">
          {cart.length === 0 ? <p className="muted small">The sale is empty.</p> : cart.map((l) => (
            <div key={l.p.id} className="wp-line"><span>{l.p.sell_by === "gram" ? `${l.qty} g` : `${l.qty} ×`} {l.p.name}</span><b>{money(qtyCents(l.qty, l.p.price_cents))}</b></div>
          ))}
        </div>
        <div className="wp-total"><span>Total</span><b>{money(total)}</b></div>
        {!paid
          ? <button className="btn primary wp-pay block" disabled={!cart.length} onClick={pay}>Cash {money(tendered)} · Pay</button>
          : <button className="btn block" onClick={() => { setPaid(null); setCart([]); }}>Try another one</button>}
      </div>
      <div className="wp-slip">{paid ? <div className="wp-slipwrap"><ReceiptSlip r={paid} /><span className="wp-stamp">PRACTICE · NOT A SALE</span></div>
        : <div className="wp-empty"><Icon name="receipt" size={30} /><p>The slip appears here.</p></div>}</div>
    </div>
    <Nav onBack={onBack} onNext={onDone} nextLabel={paid ? "Continue" : "Skip"} />
    <p className="muted small">Real sales happen on a registered till: <Link to="/checkout">Open till</Link>.</p>
  </>);
}

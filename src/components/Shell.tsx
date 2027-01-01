import { Suspense, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { setupReturn } from "../lib/importer";
import { Logo } from "./Brand";
import Icon from "./Icon";
import { OnlineStatus } from "./Online";
import OutboxBanner from "./OutboxBanner";
import QuickSearch from "./QuickSearch";
import { HelpButton, HelpHost } from "./HelpCenter";
import TourHost from "./Tour";
import ClockDialog from "./payroll/ClockDialog";
import { useClockQueue } from "../lib/clock";
import { useBusinessSettings } from "../lib/settings";
import { useOutbox } from "../lib/offline";
import { useNet } from "../lib/net";
import { useMyLicence } from "../lib/licence";
import { initials, useAuth } from "../lib/auth";
import { getTill } from "../lib/device";
import { chooseShop, useShopChoice } from "../lib/products";
import { supabase, type Role } from "../lib/supabase";
import { getWorkspace, HQ_MENU, HQ_ONLY, SHOP_MENU, SHOP_ONLY, setWorkspace, type MenuItem, type Workspace } from "../lib/workspace";

const ROLE_NAME: Record<Role, string> = { owner: "Owner", manager: "Manager", budtender: "Budtender", support: "Support" };

export default function Shell() {
  const { state, lock } = useAuth();
  const outbox = useOutbox();
  const online = useNet();
  const licence = useMyLicence();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState(false);
  const [clockOpen, setClockOpen] = useState(false);
  const payrollOn = useBusinessSettings(false).payroll_on;
  const clockQueue = useClockQueue(state.status === "ready" ? state.staff.id : "", payrollOn && state.status === "ready");
  const loc = useLocation();
  const { shops, shopId } = useShopChoice();
  const isOwner = state.status === "ready" && state.staff.role === "owner";
  // The menu follows the workspace: HQ-only screens switch to HQ, shop-only screens to the shop.
  const [ws, setWs] = useState<Workspace>(() => (isOwner ? getWorkspace() : "shop"));
  useEffect(() => {
    if (!isOwner) return;
    const p = loc.pathname;
    const next: Workspace | null = HQ_ONLY.some((x) => p.startsWith(x)) ? "hq" : SHOP_ONLY.some((x) => p.startsWith(x)) ? "shop" : null;
    if (next && next !== ws) { setWs(next); setWorkspace(next); }
  }, [loc.pathname, isOwner, ws]);
  useEffect(() => { setOpen(false); }, [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setSearch(true); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const [pending, setPending] = useState(0);
  const token = state.status === "ready" ? state.session.access_token : "";
  const approver = state.status === "ready" && state.canApproveMembers;
  useEffect(() => {
    if (!token || !approver) return;
    void supabase.from("members").select("id", { count: "exact", head: true }).eq("status", "pending").then(({ count }) => setPending(count ?? 0));
  }, [token, approver, loc.pathname]);
  if (state.status !== "ready") return null;
  const { staff } = state;
  const allowed = (i: MenuItem) => i.roles.includes(staff.role) && (!i.approvers || state.canApproveMembers || staff.role !== "budtender") && (!i.superuser || !!staff.is_superuser) && (!i.mainAdmin || !!staff.is_main_admin) && (!i.payroll || payrollOn);
  const source = ws === "hq" && isOwner ? HQ_MENU : SHOP_MENU;
  const groups = source.map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length > 0);
  const till = getTill();
  const lockLabel = staff.role === "budtender" ? "Lock till" : "Sign out";
  // Counter look: at the till the menu shrinks to an icon rail so products get the room.
  const counter = loc.pathname.startsWith("/checkout");
  const shop = shops.find((x) => x.id === shopId);
  const current = [...HQ_MENU, ...SHOP_MENU].flatMap((g) => g.items).sort((a, b) => b.to.length - a.to.length).find((i) => !i.soon && (loc.pathname === i.to || loc.pathname.startsWith(i.to + "/")));
  const place = ws === "hq" && isOwner ? "Owner HQ" : shop?.name ?? till?.shopName ?? "Shop";

  const menu = (
    <>
      <WorkspaceCard ws={isOwner ? ws : "shop"} shops={shops} shopId={shopId} role={staff.role}
        onPick={(next, id) => { setWs(next); setWorkspace(next); if (id) chooseShop(id); }} />
      <nav className="nav" aria-label="Main">
        {groups.map((g, n) => (
          <div key={g.label ?? n} className="nav-group">
            {g.label && <div className="nav-label">{g.label}</div>}
            {g.items.map((i) => i.soon
              ? <span key={i.to} className="soon"><Icon name={i.icon} size={19} /><span>{i.label}</span><span className="soon-tag">SOON</span></span>
              : <NavLink key={i.to} to={i.to} end={i.to === "/today" || i.to === "/console"} title={i.label}><Icon name={i.icon} size={19} /><span>{i.label}</span>
                  {i.count === "approvals" && pending > 0 && <span className="nav-count">{pending}</span>}</NavLink>)}
          </div>
        ))}
      </nav>
      <div className="who">
        <div className="row">
          <span className="avatar">{initials(staff.full_name)}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>{staff.full_name}</div>
            <div className="small muted">{ROLE_NAME[staff.role]}{staff.is_main_admin ? " · Main admin" : staff.is_superuser ? " · Super user" : ""}</div>
          </div>
        </div>
        <button className="btn small block lock-btn" title={lockLabel} onClick={() => {
          const mine = outbox.filter((o) => o.staffId === staff.id && o.tillId === till?.tillId).length;
          if (mine && !online && !confirm(`${mine} offline ${mine === 1 ? "sale is" : "sales are"} still waiting. ${lockLabel} anyway? They send next time you sign in on this till.`)) return;
          void lock();
        }}><Icon name="lock" size={16} /><span>{lockLabel}</span></button>
      </div>
    </>
  );

  return (
    <div className={`shell${counter ? " counter" : " office"}`}>
      <aside className="side"><Logo /><img className="side-mark" src="/brand/kingfisher-mark-hd.webp" alt="KingFisher" width={1400} height={1309} />{menu}</aside>
      <div>
        <header className="mobile-bar">
          <button className="btn small ghost menu-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
            <span aria-hidden>☰</span> Menu
          </button>
          <Logo />
          <span className="row" style={{ gap: 6 }}><span className="pill"><OnlineStatus /></span><HelpButton /></span>
        </header>
        <div className="mobile-outbox"><OutboxBanner /></div>
        {open && (
          <div className="drawer-wrap" onClick={() => setOpen(false)}>
            <aside className="drawer" role="dialog" aria-modal="true" aria-label="Menu" onClick={(e) => e.stopPropagation()}>
              <div className="row-between"><Logo /><button className="btn small ghost" onClick={() => setOpen(false)} aria-label="Close menu">✕</button></div>
              {menu}
            </aside>
          </div>
        )}
        <main className="main">
          {counter ? (
            <div className="till-bar">
              <button className="tb-menu" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open}><span aria-hidden>☰</span></button>
              <Logo />
              <span className="tb-pill"><Icon name="checkout" size={16} />{till ? `${till.tillName} · ${till.shopName}` : "Not a till"}</span>
              <span className="tb-pill desk-only"><OnlineStatus /></span>
              <Clock />
              <span className="tb-gap" />
              <span className="desk-only"><OutboxBanner /></span>
              {till && <ShiftPill shopId={till.shopId} />}
              {till && payrollOn && <button className="tb-pill tb-clock" onClick={() => setClockOpen(true)} aria-label="Staff clock"><Icon name="clock" size={16} /><span className="desk-only">Staff clock</span></button>}
              <HelpButton dark />
              <span className="tb-who"><span className="avatar">{initials(staff.full_name)}</span><span className="desk-only"><b>{staff.full_name.split(" ").map((w, i) => (i ? `${w[0]}.` : w)).join(" ")}</b><small>{ROLE_NAME[staff.role]}</small></span></span>
              <button className="tb-lock" title={lockLabel} aria-label={lockLabel} onClick={() => {
                const mine = outbox.filter((o) => o.staffId === staff.id && o.tillId === till?.tillId).length;
                if (mine && !online && !confirm(`${mine} offline ${mine === 1 ? "sale is" : "sales are"} still waiting. ${lockLabel} anyway? They send next time you sign in on this till.`)) return;
                void lock();
              }}><Icon name="lock" size={18} /></button>
            </div>
          ) : (
            <div className="office-bar">
              <span className="crumbs">{place}{current && <> / <b>{current.label}</b></>}</span>
              <button className="qs-btn" onClick={() => setSearch(true)} aria-label="Quick search"><Icon name="search" size={17} /><span className="qs-label">Search products, members, screens</span><kbd>Ctrl K</kbd></button>
              <span className="row desk-only" style={{ gap: 8 }}><OutboxBanner />{till && <span className="pill"><Icon name="checkout" size={15} />{till.tillName}</span>}<span className="pill"><OnlineStatus /></span></span>
              <HelpButton />
            </div>
          )}
          <LicenceBanner />
          {clockQueue.problem && <div className="licence-banner red" role="alert"><span><b>A clock time from when the internet was down wasn't saved.</b> {clockQueue.problem}. Ask your manager to add it.</span><button className="btn small" onClick={clockQueue.clear}>OK</button></div>}
          {setupReturn.get() && staff.role === "owner" && (
            <div className="setup-back"><Icon name="spark" size={16} /><span>You're setting up your business.</span><Link to="/welcome" className="btn small primary">Back to setup</Link></div>
          )}
          {licence?.state === "suspended" && staff.role === "budtender" ? (
            <div className="card center-card">
              <img src="/brand/kingfisher-mark-hd.webp" alt="" width={72} />
              <h2>Till locked</h2>
              <p className="muted">This shop's CannaPOS licence is on hold. Please ask your manager.</p>
            </div>
          ) : <Suspense fallback={<div className="page-loading" aria-busy="true" />}><Outlet /></Suspense>}
        </main>
      </div>
      {clockOpen && <ClockDialog me={{ id: staff.id, code: staff.staff_code }} onClose={() => setClockOpen(false)} />}
      <HelpHost />
      <TourHost />
      {search && <QuickSearch onClose={() => setSearch(false)} shopId={shopId} items={[...HQ_MENU, ...SHOP_MENU].flatMap((g) => g.items).filter((i) => !i.soon && allowed(i) && (isOwner || !HQ_ONLY.includes(i.to)))} />}
    </div>
  );
}

// The card at the top of the menu: where you are, and a quick switch to another workspace or branch.
function WorkspaceCard({ ws, shops, shopId, role, onPick }: {
  ws: Workspace; shops: { id: string; name: string; code: string }[]; shopId: string; role: Role; onPick: (ws: Workspace, shopId?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", off); window.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); window.removeEventListener("keydown", esc); };
  }, [open]);
  const shop = shops.find((s) => s.id === shopId);
  const lead = role === "owner" || role === "manager";
  const hq = ws === "hq";
  const badge = hq ? "HQ" : (shop?.code || shop?.name || "").slice(0, 2).toUpperCase() || "KF";
  const title = hq ? "Owner HQ" : shop?.name ?? "Your shop";
  const sub = hq ? `${shops.length} ${shops.length === 1 ? "branch" : "branches"}` : role === "owner" && shops.length > 1 ? `Branch ${Math.max(1, shops.findIndex((s) => s.id === shopId) + 1)} of ${shops.length}` : "Your branch";
  const body = <><span className="ws-badge">{badge}</span><span style={{ minWidth: 0 }}><b>{title}</b><small>{sub}</small></span></>;
  if (!lead) return <div className="ws"><div className="ws-btn" style={{ cursor: "default" }}>{body}</div></div>;
  return (
    <div className="ws" ref={ref}>
      <button className="ws-btn" aria-expanded={open} aria-haspopup="menu" onClick={() => setOpen((v) => !v)}>{body}<Icon name="chev" size={16} /></button>
      {open && (
        <div className="ws-menu" role="menu">
          {role === "owner" && <button role="menuitem" className={hq ? "on" : ""} onClick={() => { onPick("hq"); setOpen(false); nav("/hq"); }}><Icon name="analytics" size={17} />Owner HQ</button>}
          {role === "owner" && shops.map((s) => (
            <button key={s.id} role="menuitem" className={!hq && s.id === shopId ? "on" : ""} onClick={() => { onPick("shop", s.id); setOpen(false); nav("/today"); }}><Icon name="shops" size={17} />{s.name}</button>
          ))}
          {role === "owner" && <div className="sep" />}
          <Link role="menuitem" to="/start" onClick={() => setOpen(false)}><Icon name="home" size={17} />All workspaces</Link>
        </div>
      )}
    </div>
  );
}

// Till top bar: what the signed-in staff member sold today. Refreshes after each sale (event from the till) and every minute.
export const SALE_EVENT = "cannapos-sale";
function ShiftPill({ shopId }: { shopId: string }) {
  const online = useNet();
  const [s, setS] = useState<{ sales_count: number; sales_cents: number } | null>(null);
  useEffect(() => {
    if (!online) return;
    let live = true;
    const pull = () => void supabase.rpc("my_shift_sales", { p_shop_id: shopId }).then(({ data }) => { if (live && data) setS(data as typeof s); });
    pull();
    const t = window.setInterval(pull, 60_000);
    window.addEventListener(SALE_EVENT, pull);
    return () => { live = false; window.clearInterval(t); window.removeEventListener(SALE_EVENT, pull); };
  }, [shopId, online]);
  if (!s) return null;
  const rand = `R ${Math.round(Number(s.sales_cents) / 100).toLocaleString("en-ZA")}`;
  return <span className="tb-pill tb-shift">Shift sales <b>{rand}</b><span className="muted">· {s.sales_count} {Number(s.sales_count) === 1 ? "sale" : "sales"}</span></span>;
}

// Shop clock for the till status bar.
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 15_000); return () => window.clearInterval(t); }, []);
  const time = now.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });
  const day = now.toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: "Africa/Johannesburg" });
  return <span className="tb-pill clock" title={day}><Icon name="clock" size={15} /><b>{time}</b></span>;
}

const dateOnly = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });

// Owners and managers: a reminder from 14 days before the licence ends, red once it has ended or is suspended.
function LicenceBanner() {
  const { state } = useAuth();
  const lic = useMyLicence();
  if (state.status !== "ready" || state.staff.role === "budtender" || !lic) return null;
  const owner = state.staff.role === "owner";
  const days = lic.ends_at ? Math.ceil((Date.parse(lic.ends_at) - Date.now()) / 86_400_000) : null;
  const self = lic.package !== "lifetime" && (lic.billing != null || lic.package === "trial");
  // Owners on self-service billing fix it themselves on the Billing screen; managers are asked to tell the owner.
  const act = self
    ? owner ? <Link to="/billing" className="btn small primary">{lic.open_invoice ? "Pay now" : "Choose a plan"}</Link> : <span> Please let the owner know.</span>
    : <span> Please contact KingFisher.</span>;
  if (lic.state === "suspended") {
    const paid = self && (lic.billing === "paused" || (lic.suspended_reason ?? "").startsWith("Payment overdue"));
    return <div className="licence-banner red" role="alert"><span><b>{paid ? "Paused for payment." : "Licence on hold."}</b> You can view and export, but tills can't sell and nothing can be changed{paid ? ". Paying reopens everything straight away." : lic.suspended_reason ? `: ${lic.suspended_reason}` : "."}</span>{act}</div>;
  }
  if (lic.billing === "past_due") {
    return <div className="licence-banner red" role="status"><span><b>Payment didn't go through.</b> Everything still works{lic.grace_until ? <> until <b>{dateOnly(lic.grace_until)}</b></> : ""}, then the tills pause until it's paid.</span>{act}</div>;
  }
  if (lic.state === "overdue" && lic.ends_at) {
    return <div className="licence-banner red" role="status"><span><b>Your CannaPOS {lic.package === "trial" ? "trial" : "licence"} ended on {dateOnly(lic.ends_at)}.</b> Everything still works for a few days.</span>{act}</div>;
  }
  if (lic.state === "due_soon" && lic.ends_at && days !== null && lic.billing !== "active") {
    return <div className="licence-banner" role="status"><span>Your CannaPOS {lic.package === "trial" ? "trial" : "licence"} ends on <b>{dateOnly(lic.ends_at)}</b> ({days} {days === 1 ? "day" : "days"}).</span>{act}</div>;
  }
  return null;
}

import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { Logo } from "./Brand";
import Icon, { type IconName } from "./Icon";
import { OnlineStatus } from "./Online";
import OutboxBanner from "./OutboxBanner";
import { useOutbox } from "../lib/offline";
import { useNet } from "../lib/net";
import { useMyLicence } from "../lib/licence";
import { initials, useAuth } from "../lib/auth";
import { getTill } from "../lib/device";
import type { Role } from "../lib/supabase";

interface Item { to: string; label: string; icon: IconName; roles: Role[]; approvers?: boolean; superuser?: boolean }
interface Group { label: string | null; items: Item[] }
const ALL: Role[] = ["owner", "manager", "budtender"];
const LEAD: Role[] = ["owner", "manager"];
// Menu grouped by job (Shane, 11 Dec): sell, run the shop, see the numbers, admin.
const GROUPS: Group[] = [
  { label: null, items: [{ to: "/", label: "Today", icon: "home", roles: ALL }] },
  { label: "Sell", items: [
    { to: "/checkout", label: "Checkout", icon: "checkout", roles: ALL },
    { to: "/cash-up", label: "Cash-up", icon: "cash", roles: ALL },
  ] },
  { label: "Shop", items: [
    { to: "/products", label: "Products", icon: "products", roles: ALL },
    { to: "/stock", label: "Stock", icon: "stock", roles: LEAD },
    { to: "/stock-take", label: "Stock take", icon: "target", roles: ALL },
    { to: "/suppliers", label: "Suppliers", icon: "supplier", roles: LEAD },
    { to: "/members", label: "Members", icon: "members", roles: ALL },
    { to: "/approvals", label: "Approvals", icon: "idcard", roles: ALL, approvers: true },
  ] },
  { label: "Reports", items: [
    { to: "/reports", label: "Reports", icon: "analytics", roles: LEAD },
    { to: "/sales", label: "Sales", icon: "receipt", roles: ALL },
  ] },
  { label: "Admin", items: [
    { to: "/shops", label: "Shops", icon: "shops", roles: ["owner"] },
    { to: "/tills", label: "Tills", icon: "checkout", roles: LEAD },
    { to: "/staff", label: "Staff", icon: "staff", roles: LEAD },
    { to: "/users", label: "Users & access", icon: "key", roles: ["owner"], superuser: true },
    { to: "/audit", label: "Audit log", icon: "shield", roles: LEAD },
  ] },
  { label: "KingFisher", items: [
    { to: "/console", label: "Licence console", icon: "crown", roles: ["owner"], superuser: true },
  ] },
];
const SOON: string[] = [];
const ROLE_NAME: Record<Role, string> = { owner: "Owner", manager: "Manager", budtender: "Budtender", support: "Support" };

export default function Shell() {
  const { state, lock } = useAuth();
  const outbox = useOutbox();
  const online = useNet();
  const licence = useMyLicence();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => { setOpen(false); }, [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (state.status !== "ready") return null;
  const { staff } = state;
  const allowed = (i: Item) => i.roles.includes(staff.role) && (!i.approvers || state.canApproveMembers) && (!i.superuser || !!staff.is_superuser);
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter(allowed) })).filter((g) => g.items.length > 0);
  const till = getTill();
  const lockLabel = staff.role === "budtender" ? "Lock till" : "Sign out";
  // Counter look (brand revamp): at the till the menu shrinks to an icon rail so products get the room.
  const counter = loc.pathname.startsWith("/checkout");

  const menu = (
    <>
      <nav className="nav" aria-label="Main">
        {groups.map((g, n) => (
          <div key={g.label ?? n} className="nav-group">
            {g.label && <div className="nav-label">{g.label}</div>}
            {g.items.map((i) => <NavLink key={i.to} to={i.to} end={i.to === "/"} title={i.label}><Icon name={i.icon} size={19} /><span>{i.label}</span></NavLink>)}
          </div>
        ))}
        {SOON.length > 0 && (
          <div className="nav-group">
            <div className="nav-label">Coming next</div>
            {SOON.map((s) => <span key={s} className="soon">{s}<small>Soon</small></span>)}
          </div>
        )}
      </nav>
      <div className="who">
        <div className="row">
          <span className="avatar">{initials(staff.full_name)}</span>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600 }}>{staff.full_name}</div>
            <div className="small muted mono">{staff.staff_code} · {ROLE_NAME[staff.role]}{staff.is_superuser ? " · Super user" : ""}</div>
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
    <div className={`shell${counter ? " counter" : ""}`}>
      <aside className="side"><Logo /><img className="side-mark" src="/brand/kingfisher-mark-hd.webp" alt="KingFisher" width={1400} height={1309} />{menu}</aside>
      <div>
        <header className="mobile-bar">
          <button className="btn small ghost menu-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}>
            <span aria-hidden>☰</span> Menu
          </button>
          <Logo />
          <span className="pill"><OnlineStatus /></span>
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
            <div className="topbar counter-bar">
              <span className="counter-title">Checkout{till && <small>{till.shopName}</small>}</span>
              <span className="row counter-pills">
                <span className="desk-only"><OutboxBanner /></span>
                <span className="pill"><Icon name="checkout" size={15} /><b>{till ? till.tillName : "Not a till"}</b></span>
                <span className="pill desk-only"><OnlineStatus /></span>
                <Clock />
                <span className="pill who-pill"><span className="avatar xs">{initials(staff.full_name)}</span><b>{staff.full_name.split(" ")[0]}</b><span className="muted">{ROLE_NAME[staff.role]}</span></span>
              </span>
            </div>
          ) : (
            <div className="topbar">
              <span className="small muted row" style={{ gap: 8 }}>{till && <Icon name="checkout" size={15} />}{till ? `${till.tillName} · ${till.shopName}` : "Not a till device"}</span>
              <span className="row desk-only" style={{ gap: 8 }}><OutboxBanner /><span className="pill"><OnlineStatus /></span></span>
            </div>
          )}
          <LicenceBanner />
          {licence?.state === "suspended" && staff.role === "budtender" ? (
            <div className="card center-card">
              <img src="/brand/kingfisher-mark-hd.webp" alt="" width={72} />
              <h2>Till locked</h2>
              <p className="muted">This shop's CannaPOS licence is on hold. Please ask your manager.</p>
            </div>
          ) : <Outlet />}
        </main>
      </div>
    </div>
  );
}

// Shop clock for the till status bar.
function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const t = window.setInterval(() => setNow(new Date()), 15_000); return () => window.clearInterval(t); }, []);
  const time = now.toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Africa/Johannesburg" });
  const day = now.toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", timeZone: "Africa/Johannesburg" });
  return <span className="pill clock"><Icon name="clock" size={15} /><b className="mono">{time}</b><span className="muted desk-only">{day}</span></span>;
}

const dateOnly = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric", timeZone: "Africa/Johannesburg" });

// Owners and managers: a reminder from 14 days before the licence ends, red once it has ended or is suspended.
function LicenceBanner() {
  const { state } = useAuth();
  const lic = useMyLicence();
  if (state.status !== "ready" || state.staff.role === "budtender" || !lic) return null;
  const days = lic.ends_at ? Math.ceil((Date.parse(lic.ends_at) - Date.now()) / 86_400_000) : null;
  if (lic.state === "suspended") {
    return <div className="licence-banner red" role="alert"><span><b>Licence on hold.</b> You can view and export, but tills can't sell and nothing can be changed{lic.suspended_reason ? `: ${lic.suspended_reason}` : ""}. Please contact KingFisher.</span></div>;
  }
  if (lic.state === "overdue" && lic.ends_at) {
    return <div className="licence-banner red" role="status"><span><b>Your CannaPOS licence ended on {dateOnly(lic.ends_at)}.</b> Everything still works for now. Please contact KingFisher to renew.</span></div>;
  }
  if (lic.state === "due_soon" && lic.ends_at && days !== null) {
    return <div className="licence-banner" role="status"><span>Your CannaPOS {lic.package === "trial" ? "trial" : "licence"} ends on <b>{dateOnly(lic.ends_at)}</b> ({days} {days === 1 ? "day" : "days"}). Contact KingFisher to renew.</span></div>;
  }
  return null;
}

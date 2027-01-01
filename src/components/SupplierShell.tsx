import { Suspense, useEffect, useState } from "react";
import { NavLink, Outlet, useLocation } from "react-router-dom";
import { Logo } from "./Brand";
import Icon, { type IconName } from "./Icon";
import { initials, useAuth } from "../lib/auth";
import { SUPPLIER_STATUS } from "../lib/market";
import { HelpButton, HelpHost } from "./HelpCenter";
import TourHost from "./Tour";

// The supplier portal (KingFisher Market): same light back office, its own short menu.
const MENU: { to: string; label: string; icon: IconName }[] = [
  { to: "/supplier", label: "Dashboard", icon: "home" },
  { to: "/supplier/orders", label: "Orders", icon: "truck" },
  { to: "/supplier/listings", label: "My listings", icon: "products" },
  { to: "/supplier/profile", label: "Business profile", icon: "supplier" },
  { to: "/supplier/help", label: "Help centre", icon: "doc" },
];

export default function SupplierShell() {
  const { state, signOut } = useAuth();
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  if (state.status !== "supplier") return null;
  const s = state.supplier;
  const [label, cls] = SUPPLIER_STATUS[s.status] ?? ["", ""];
  const current = [...MENU].sort((a, b) => b.to.length - a.to.length).find((m) => loc.pathname === m.to || loc.pathname.startsWith(m.to + "/"));

  const menu = (
    <>
      <div className="ws"><div className="ws-btn" style={{ cursor: "default" }}>
        <span className="ws-badge">{initials(s.trading_name) || "KF"}</span>
        <span style={{ minWidth: 0 }}><b>{s.trading_name}</b><small>{s.verified ? "KingFisher Verified" : "Supplier"}</small></span>
      </div></div>
      <nav className="nav" aria-label="Main">
        <div className="nav-group">
          <div className="nav-label">KingFisher Market</div>
          {MENU.map((m) => <NavLink key={m.to} to={m.to} end={m.to === "/supplier"}><Icon name={m.icon} size={19} /><span>{m.label}</span></NavLink>)}
        </div>
      </nav>
      <div className="who">
        <div className="row">
          <span className="avatar">{initials(s.full_name)}</span>
          <div style={{ minWidth: 0 }}><div style={{ fontWeight: 600 }}>{s.full_name}</div><div className="small muted">{s.role === "owner" ? "Account owner" : "Supplier staff"}</div></div>
        </div>
        <button className="btn small block lock-btn" onClick={() => void signOut()}><Icon name="lock" size={16} /><span>Sign out</span></button>
      </div>
    </>
  );

  return (
    <div className="shell office supplier-shell">
      <aside className="side"><Logo /><img className="side-mark" src="/brand/kingfisher-mark-hd.webp" alt="KingFisher" width={1400} height={1309} />{menu}</aside>
      <div>
        <header className="mobile-bar">
          <button className="btn small ghost menu-btn" aria-label="Open menu" aria-expanded={open} onClick={() => setOpen(true)}><span aria-hidden>☰</span> Menu</button>
          <Logo />
          <span className="row" style={{ gap: 6 }}><span className={`badge ${cls}`}>{s.status === "approved" ? "Live" : label}</span><HelpButton /></span>
        </header>
        {open && (
          <div className="drawer-wrap" onClick={() => setOpen(false)}>
            <aside className="drawer" role="dialog" aria-modal="true" aria-label="Menu" onClick={(e) => e.stopPropagation()}>
              <div className="row-between"><Logo /><button className="btn small ghost" onClick={() => setOpen(false)} aria-label="Close menu">✕</button></div>
              {menu}
            </aside>
          </div>
        )}
        <main className="main">
          <div className="office-bar">
            <span className="crumbs">Supplier portal{current && <> / <b>{current.label}</b></>}</span>
            <span className={`badge ${cls} desk-only`}>{label}</span>
            <span className="tb-gap" style={{ flex: 1 }} />
            <HelpButton />
          </div>
          {s.status === "pending" && (
            <div className="licence-banner" role="status"><span><b>KingFisher is reviewing your application.</b> Add your listings now: shops see them as soon as you're approved.</span></div>
          )}
          <Suspense fallback={<div className="page-loading" aria-busy="true" />}><Outlet /></Suspense>
        </main>
      </div>
      <HelpHost />
      <TourHost />
    </div>
  );
}

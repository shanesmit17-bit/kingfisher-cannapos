import { NavLink, Outlet } from "react-router-dom";
import { Logo } from "./Brand";
import { OnlineStatus } from "./Online";
import { initials, useAuth } from "../lib/auth";
import { getTill } from "../lib/device";
import type { Role } from "../lib/supabase";

interface Item { to: string; label: string; roles: Role[]; approvers?: boolean }
const ITEMS: Item[] = [
  { to: "/", label: "Today", roles: ["owner", "manager", "budtender"] },
  { to: "/checkout", label: "Checkout", roles: ["owner", "manager", "budtender"] },
  { to: "/sales", label: "Sales", roles: ["owner", "manager", "budtender"] },
  { to: "/cash-up", label: "Cash-up", roles: ["owner", "manager", "budtender"] },
  { to: "/reports", label: "Reports", roles: ["owner", "manager"] },
  { to: "/members", label: "Members", roles: ["owner", "manager", "budtender"] },
  { to: "/approvals", label: "Approvals", roles: ["owner", "manager", "budtender"], approvers: true },
  { to: "/products", label: "Products", roles: ["owner", "manager", "budtender"] },
  { to: "/stock", label: "Stock", roles: ["owner", "manager"] },
  { to: "/suppliers", label: "Suppliers", roles: ["owner", "manager"] },
  { to: "/staff", label: "Staff", roles: ["owner", "manager"] },
  { to: "/tills", label: "Tills", roles: ["owner", "manager"] },
  { to: "/shops", label: "Shops", roles: ["owner"] },
  { to: "/audit", label: "Audit log", roles: ["owner", "manager"] },
];
const SOON = ["Offline mode"];
const ROLE_NAME: Record<Role, string> = { owner: "Owner", manager: "Manager", budtender: "Budtender", support: "Support" };

export default function Shell() {
  const { state, signOut } = useAuth();
  if (state.status !== "ready") return null;
  const { staff } = state;
  const items = ITEMS.filter((i) => i.roles.includes(staff.role) && (!i.approvers || state.canApproveMembers));
  const till = getTill();

  return (
    <div className="shell">
      <aside className="side">
        <Logo />
        <nav className="nav" aria-label="Main">
          {items.map((i) => <NavLink key={i.to} to={i.to} end={i.to === "/"}>{i.label}</NavLink>)}
          <div className="nav-label">Coming next</div>
          {SOON.map((s) => <span key={s} className="soon">{s}<small>Soon</small></span>)}
        </nav>
        <div className="who">
          <div className="row">
            <span className="avatar">{initials(staff.full_name)}</span>
            <div>
              <div style={{ fontWeight: 600 }}>{staff.full_name}</div>
              <div className="small muted mono">{staff.staff_code} · {ROLE_NAME[staff.role]}</div>
            </div>
          </div>
          <button className="btn small block" onClick={() => void signOut()}>{staff.role === "budtender" ? "Lock till" : "Sign out"}</button>
        </div>
      </aside>
      <div>
        <nav className="mobile-nav" aria-label="Main">
          {items.map((i) => <NavLink key={i.to} to={i.to} end={i.to === "/"}>{i.label}</NavLink>)}
          <a href="#" onClick={(e) => { e.preventDefault(); void signOut(); }}>{staff.role === "budtender" ? "Lock" : "Sign out"}</a>
        </nav>
        <main className="main">
          <div className="topbar">
            <span className="small muted">{till ? `${till.tillName} · ${till.shopName}` : "Not a till device"}</span>
            <span className="pill"><OnlineStatus /></span>
          </div>
          <Outlet />
        </main>
      </div>
    </div>
  );
}

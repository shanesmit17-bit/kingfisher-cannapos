import type { IconName } from "../components/Icon";
import type { Role } from "./supabase";

// Restructure Phase A (Shane, 11 Dec): after sign-in owners choose a workspace.
// "hq" = all branches (owners), "shop" = one branch. The side menu follows the workspace.
export type Workspace = "hq" | "shop";
const WS_KEY = "cannapos.workspace";
export const getWorkspace = (): Workspace => (localStorage.getItem(WS_KEY) === "hq" ? "hq" : "shop");
export const setWorkspace = (ws: Workspace) => localStorage.setItem(WS_KEY, ws);

export interface MenuItem { to: string; label: string; icon: IconName; roles: Role[]; approvers?: boolean; superuser?: boolean; mainAdmin?: boolean; soon?: boolean; payroll?: boolean; count?: "approvals" }
export interface MenuGroup { label: string | null; items: MenuItem[] }
const ALL: Role[] = ["owner", "manager", "budtender"];
const LEAD: Role[] = ["owner", "manager"];
const OWNER: Role[] = ["owner"];

export const SHOP_MENU: MenuGroup[] = [
  { label: null, items: [
    { to: "/today", label: "Today", icon: "home", roles: ALL },
    { to: "/checkout", label: "Open till", icon: "checkout", roles: ALL },
  ] },
  { label: "Shop", items: [
    { to: "/products", label: "Inventory", icon: "products", roles: ALL },
    { to: "/stock", label: "Stock movements", icon: "stock", roles: LEAD },
    { to: "/orders", label: "Purchase orders", icon: "truck", roles: LEAD },
    { to: "/market", label: "KingFisher Market", icon: "store", roles: LEAD },
    { to: "/stock-take", label: "Stock take", icon: "target", roles: ALL },
    { to: "/suppliers", label: "Suppliers", icon: "supplier", roles: LEAD },
    { to: "/import", label: "Import data", icon: "arrowup", roles: LEAD },
  ] },
  { label: "People", items: [
    { to: "/members", label: "Members", icon: "members", roles: ALL },
    { to: "/approvals", label: "Approvals", icon: "idcard", roles: ALL, approvers: true, count: "approvals" },
    { to: "/staff", label: "Staff & shifts", icon: "staff", roles: LEAD },
    { to: "/hours", label: "Hours & roster", icon: "clock", roles: LEAD, payroll: true },
    { to: "/my-time", label: "My time & pay", icon: "clock", roles: ALL, payroll: true },
    { to: "/tills", label: "Tills", icon: "checkout", roles: LEAD },
  ] },
  { label: "Money", items: [
    { to: "/cash-up", label: "Cash-ups", icon: "cash", roles: ALL },
    { to: "/sales", label: "Sales", icon: "receipt", roles: ALL },
    { to: "/tabs", label: "Member tabs", icon: "invoice", roles: LEAD },
    { to: "/rewards", label: "Rewards", icon: "star", roles: LEAD },
    { to: "/reports", label: "Reports", icon: "analytics", roles: LEAD },
    { to: "/audit", label: "Audit log", icon: "shield", roles: LEAD },
  ] },
];

export const HQ_MENU: MenuGroup[] = [
  { label: null, items: [
    { to: "/hq", label: "Owner dashboard", icon: "analytics", roles: OWNER },
    { to: "/shops", label: "Branches", icon: "shops", roles: OWNER },
    { to: "/reports", label: "Reports", icon: "analytics", roles: OWNER },
  ] },
  { label: "People", items: [
    { to: "/staff", label: "People & logins", icon: "staff", roles: OWNER },
    { to: "/payroll", label: "Payroll", icon: "cash", roles: OWNER, payroll: true },
    { to: "/hours", label: "Hours & roster", icon: "clock", roles: OWNER, payroll: true },
    { to: "/users", label: "Users & access", icon: "key", roles: OWNER, mainAdmin: true },
    { to: "/audit", label: "Audit log", icon: "shield", roles: OWNER },
  ] },
  { label: "Growth", items: [
    { to: "/rewards", label: "Rewards", icon: "star", roles: OWNER },
    { to: "/market", label: "KingFisher Market", icon: "store", roles: OWNER },
  ] },
  { label: "Business", items: [
    { to: "/settings", label: "Business settings", icon: "key", roles: OWNER },
    { to: "/import", label: "Import data", icon: "arrowup", roles: OWNER },
    { to: "/billing", label: "Billing & plan", icon: "invoice", roles: OWNER },
  ] },
  { label: "KingFisher", items: [
    { to: "/console", label: "Licensing portal", icon: "crown", roles: OWNER, superuser: true },
    { to: "/console/billing", label: "Billing & plans", icon: "invoice", roles: OWNER, superuser: true },
    { to: "/console/market", label: "Market suppliers", icon: "store", roles: OWNER, superuser: true },
    { to: "/console/payroll", label: "Payroll rates", icon: "cash", roles: OWNER, superuser: true },
    { to: "/console/support", label: "Support inbox", icon: "chat", roles: OWNER, superuser: true },
  ] },
];

// Screens that only exist in Owner HQ switch the menu to HQ when opened directly.
export const HQ_ONLY = ["/hq", "/shops", "/users", "/console", "/console/billing", "/console/market", "/console/support", "/console/payroll", "/payroll", "/settings", "/billing"];
export const SHOP_ONLY = ["/today", "/checkout", "/products", "/stock", "/members", "/approvals", "/tills", "/cash-up", "/sales", "/suppliers", "/orders", "/tabs"];

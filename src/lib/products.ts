import { useEffect, useState } from "react";
import { supabase, type Shop } from "./supabase";
import { getTill } from "./device";
import { useAuth } from "./auth";

export type SellBy = "gram" | "unit";
export interface Category { id: string; name: string; sell_by: SellBy; counts_to_limit: boolean; icon: string; sort: number; archived_at: string | null }
export interface Supplier { id: string; name: string; contact_name: string | null; phone: string | null; email: string | null; notes: string | null; archived_at: string | null }
export interface Product {
  id: string; category_id: string; name: string; brand: string | null; strain: string | null; strain_type: string | null;
  thc_pct: number | null; cbd_pct: number | null; size_label: string | null; sell_by: SellBy; price_cents: number; vat_rate: number;
  counts_to_limit: boolean; grams_per_unit: number | null; low_stock_at: number | null; description: string | null; active: boolean; archived_at: string | null;
  organisation_id?: string; image_path?: string | null; market_photo?: string | null;
}
export interface FoundProduct {
  id: string; name: string; brand: string | null; strain: string | null; strain_type: string | null; category_id: string; category_name: string;
  sell_by: SellBy; size_label: string | null; price_cents: number; thc_pct: number | null; cbd_pct: number | null; on_hand: number; low_stock_at: number | null; matched_code: boolean; image_path?: string | null; active?: boolean;
}
// One delivery of a product. Sales take from the oldest first; people know it by its date and supplier.
export interface Batch {
  id: string; product_id: string; supplier_id: string; supplier_name: string; cost_cents: number;
  received_qty: number; on_hand: number; expiry_date: string | null; received_at: string; received_by_name: string | null;
}

export const money = (cents: number) => `R ${(cents / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const toCents = (rand: string) => Math.round(Number(rand.replace(",", ".")) * 100);
export const qty = (n: number, sellBy: SellBy) =>
  sellBy === "gram" ? `${Number(n).toLocaleString("en-ZA", { maximumFractionDigits: 3 })} g` : `${Number(n).toLocaleString("en-ZA", { maximumFractionDigits: 0 })}`;
export const per = (sellBy: SellBy) => (sellBy === "gram" ? "/g" : "each");

export const deliveryName = (b: Batch) => `${new Date(b.received_at).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: new Date(b.received_at).getFullYear() === new Date().getFullYear() ? undefined : "numeric" })} · ${b.supplier_name}`;
/** Tells apart two deliveries from the same supplier on the same day. For owners and managers: it shows the cost. */
export const deliveryDetail = (b: Batch, sellBy: SellBy) =>
  `${money(b.cost_cents)} ${per(sellBy)}${b.expiry_date ? ` · expires ${new Date(`${b.expiry_date}T12:00:00`).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" })}` : ""}`;

export function isLow(onHand: number, lowAt: number | null) { return lowAt !== null && onHand <= lowAt; }

export const STRAIN_LABEL: Record<string, string> = { indica: "Indica", sativa: "Sativa", hybrid: "Hybrid", cbd: "CBD" };

// Which shop the stock screens show: the till's shop, the staff member's shop, or the owner's last choice.
export const SHOP_KEY = "cannapos.shop";
const SHOP_EVENT = "cannapos-shop";
// The owner picks a shop in the side menu; every open screen follows.
export function chooseShop(id: string) { localStorage.setItem(SHOP_KEY, id); window.dispatchEvent(new CustomEvent(SHOP_EVENT, { detail: id })); }
export function useShopChoice() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const token = state.status === "ready" ? state.session.access_token : "";
  const [shops, setShops] = useState<Shop[]>([]);
  // Owners keep the shop they last picked (across screens); everyone else stays on their own shop or this till's shop.
  const [shopId, setShopIdState] = useState<string>(
    (me?.role === "owner" ? localStorage.getItem(SHOP_KEY) ?? getTill()?.shopId : me?.shop_id ?? getTill()?.shopId ?? localStorage.getItem(SHOP_KEY)) ?? "");
  useEffect(() => {
    if (!token) return;
    void supabase.from("shops").select("*").is("archived_at", null).order("name").then(({ data }) => {
      const list = (data ?? []) as Shop[];
      setShops(list);
      setShopIdState((cur) => (list.some((s) => s.id === cur) ? cur : list[0]?.id ?? ""));
    });
  }, [token]);
  useEffect(() => {
    if (me?.role !== "owner") return;
    const on = (e: Event) => setShopIdState((e as CustomEvent<string>).detail);
    window.addEventListener(SHOP_EVENT, on);
    return () => window.removeEventListener(SHOP_EVENT, on);
  }, [me?.role]);
  const setShopId = (id: string) => chooseShop(id);
  return { shops, shopId, setShopId, canSwitch: me?.role === "owner" && shops.length > 1 };
}

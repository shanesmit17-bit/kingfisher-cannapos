// KingFisher Market (road to launch step 4): suppliers list stock, shops order it straight into CannaPOS.
// A market order is a normal purchase order (same numbering, same receiving), plus the supplier's side of it.
import { supabase } from "./supabase";
import { compressPhoto } from "./members";
import type { SellBy } from "./products";

export const PROVINCES = ["Eastern Cape", "Free State", "Gauteng", "KwaZulu-Natal", "Limpopo", "Mpumalanga", "North West", "Northern Cape", "Western Cape"];
// Same list as the shop categories, without seeds and clones (Shane, 10 Dec).
export const MARKET_CATEGORIES: { name: string; sell_by: SellBy; grp: string; lim: boolean }[] = [
  { name: "Flower", sell_by: "gram", grp: "Cannabis", lim: true }, { name: "Pre-rolls", sell_by: "unit", grp: "Cannabis", lim: true },
  { name: "Hash", sell_by: "gram", grp: "Cannabis", lim: true }, { name: "Concentrates", sell_by: "gram", grp: "Cannabis", lim: true },
  { name: "Edibles", sell_by: "unit", grp: "Infused", lim: false }, { name: "Drinks", sell_by: "unit", grp: "Infused", lim: false },
  { name: "THC oil", sell_by: "unit", grp: "Infused", lim: false }, { name: "Tinctures", sell_by: "unit", grp: "Infused", lim: false },
  { name: "Topicals", sell_by: "unit", grp: "Infused", lim: false }, { name: "CBD", sell_by: "unit", grp: "Infused", lim: false },
  { name: "Vapes", sell_by: "unit", grp: "Vape", lim: false }, { name: "Vape refills", sell_by: "unit", grp: "Vape", lim: false },
  { name: "Grow supplies", sell_by: "unit", grp: "Grow", lim: false },
  { name: "Glass", sell_by: "unit", grp: "Gear", lim: false }, { name: "Papers & wraps", sell_by: "unit", grp: "Gear", lim: false },
  { name: "Grinders", sell_by: "unit", grp: "Gear", lim: false }, { name: "Accessories", sell_by: "unit", grp: "Gear", lim: false },
  { name: "Merchandise", sell_by: "unit", grp: "Gear", lim: false },
];
export const STRAIN: Record<string, string> = { indica: "Indica", sativa: "Sativa", hybrid: "Hybrid", cbd: "CBD" };
export const GROW: Record<string, string> = { indoor: "Indoor", greenhouse: "Greenhouse", outdoor: "Outdoor", hydro: "Hydroponic", living_soil: "Living soil" };
export const BUSINESS_TYPES: [string, string][] = [["individual", "Individual grower"], ["sole_prop", "Sole proprietor"], ["pty_ltd", "(Pty) Ltd"], ["co_op", "Co-operative"], ["club", "Private club"], ["other", "Other"]];
export const DOC_KINDS: [string, string][] = [["cipc", "CIPC registration"], ["id", "Director ID"], ["vat", "VAT certificate"], ["permit", "Permit or licence"], ["lab", "Lab certificate (COA)"], ["bank", "Bank letter"], ["other", "Other"]];

export type MarketStatus = "placed" | "accepted" | "declined" | "dispatched" | "delivered" | "cancelled";
export const MARKET_STATUS: Record<MarketStatus, [string, string]> = {
  placed: ["New", "warn"], accepted: ["Accepted", "ok"], declined: ["Declined", "danger"], dispatched: ["On the way", "ok"], delivered: ["Delivered", "ok"], cancelled: ["Cancelled", "off"],
};
export const SUPPLIER_STATUS: Record<string, [string, string]> = {
  pending: ["Waiting for review", "warn"], approved: ["Live on the market", "ok"], declined: ["Declined", "danger"], suspended: ["Paused by KingFisher", "danger"],
};

export interface Rating { avg: number | null; count: number }
export interface Listing {
  id: string; supplier_id: string; category: string; sell_by: SellBy; name: string; brand: string | null; strain: string | null; strain_type: string | null;
  thc_pct: number | null; cbd_pct: number | null; size_label: string | null; grams_per_unit: number | null; grow_method: string | null;
  lab_tested: boolean; harvest_date: string | null; batch_no: string | null; description: string | null; details: { label: string; value: string }[];
  photos: string[]; price_cents: number; min_qty: number; step_qty: number; qty_available: number; lead_days: number | null;
  status: "live" | "paused" | "archived"; sold_out: boolean; updated_at: string; created_at: string;
  // market_browse adds:
  supplier?: string; verified?: boolean; province?: string | null; rating?: Rating; ordered_30d?: number;
}
export interface SupplierCard {
  id: string; trading_name: string; about: string | null; logo_path: string | null; province: string | null; city: string | null;
  collection: boolean; delivers_to: string[]; delivery_note: string | null; supply_types: string[]; min_order_cents: number; lead_days: number;
  payment_terms: string | null; verified: boolean; since: string | null; rating: Rating;
  contact_name: string; phone: string | null; whatsapp: string | null; email: string; website: string | null;
}
export interface MarketOrder {
  id: string; po_no: string; status: string; market_status: MarketStatus; note: string | null; supplier_note: string | null; waybill: string | null;
  created_at: string; accepted_at: string | null; dispatched_at: string | null; delivered_at: string | null; total_cents: number;
  lines: { id: string; listing_id: string | null; product_id?: string | null; name: string; sell_by: SellBy; size_label: string | null; photo: string | null; qty: number; cost_cents: number; received_qty: number; needs_price: boolean }[];
  shop: { name: string; business: string; address: string | null; phone: string | null; email: string | null; ordered_by: string | null };
  supplier: SupplierCard;
  messages: { from: "shop" | "supplier"; author: string; body: string; at: string }[];
  rating: { stars: number; quality: number | null; accuracy: number | null; delivery: number | null; comment: string | null } | null;
}

const PHOTOS = "market-photos";
const DOCS = "supplier-docs";
export const marketPhoto = (path: string | null | undefined) => (path ? supabase.storage.from(PHOTOS).getPublicUrl(path).data.publicUrl : null);

// Listing photos and the supplier logo: shrunk on the device (max 1280 px JPEG), stored under the supplier's own folder.
export async function uploadMarketPhoto(supplierId: string, file: Blob): Promise<string> {
  const small = await compressPhoto(file, 1280);
  const path = `${supplierId}/${crypto.randomUUID()}-${Date.now()}.jpg`;
  const { error } = await supabase.storage.from(PHOTOS).upload(path, small, { contentType: "image/jpeg", cacheControl: "31536000", upsert: false });
  if (error) throw error;
  return path;
}
export async function removeMarketPhotos(paths: string[]) {
  if (paths.length) await supabase.storage.from(PHOTOS).remove(paths).then(() => undefined, () => undefined);
}
export async function uploadSupplierDoc(supplierId: string, kind: string, file: File): Promise<void> {
  if (file.size > 10 * 1024 * 1024) throw new Error("Files up to 10 MB");
  const ext = file.type === "application/pdf" ? "pdf" : file.type === "image/png" ? "png" : "jpg";
  const path = `${supplierId}/${kind}-${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from(DOCS).upload(path, file, { contentType: file.type || "application/pdf", upsert: false });
  if (error) throw error;
  const { error: err } = await supabase.rpc("supplier_add_document", { p_kind: kind, p_path: path, p_name: file.name });
  if (err) throw err;
}
export async function openSupplierDoc(path: string) {
  const { data, error } = await supabase.storage.from(DOCS).createSignedUrl(path, 300);
  if (error || !data) throw error ?? new Error("Couldn't open the file");
  window.open(data.signedUrl, "_blank", "noopener");
}

export const unitLabel = (l: { sell_by: SellBy }) => (l.sell_by === "gram" ? "g" : "units");
export const priceLabel = (l: { sell_by: SellBy }) => (l.sell_by === "gram" ? "per gram" : "each");
export const fmtQty = (n: number, sellBy: SellBy) => (sellBy === "gram" ? `${Number(n).toLocaleString("en-ZA", { maximumFractionDigits: 3 })} g` : `${Number(n).toLocaleString("en-ZA")} ${Number(n) === 1 ? "unit" : "units"}`);
export const stars = (n: number | null | undefined) => (n ? "★".repeat(Math.round(n)) + "☆".repeat(5 - Math.round(n)) : "");

// ───────── Cart: kept on this device, one cart for all suppliers ─────────
export interface CartItem { listing_id: string; supplier_id: string; supplier: string; name: string; photo: string | null; sell_by: SellBy; price_cents: number; min_qty: number; step_qty: number; qty: number; size_label: string | null }
const CART_KEY = "cannapos.marketCart";
export const CART_EVENT = "cannapos-cart";
export function getCart(): CartItem[] {
  try { return JSON.parse(localStorage.getItem(CART_KEY) ?? "[]") as CartItem[]; } catch { return []; }
}
export function setCart(items: CartItem[]) {
  try { localStorage.setItem(CART_KEY, JSON.stringify(items)); } catch { /* private mode */ }
  window.dispatchEvent(new CustomEvent(CART_EVENT));
}
export function addToCart(l: Listing, qty: number) {
  const items = getCart();
  const at = items.findIndex((i) => i.listing_id === l.id);
  const item: CartItem = { listing_id: l.id, supplier_id: l.supplier_id, supplier: l.supplier ?? "", name: l.name, photo: l.photos[0] ?? null, sell_by: l.sell_by,
    price_cents: l.price_cents, min_qty: Number(l.min_qty), step_qty: Number(l.step_qty), qty, size_label: l.size_label };
  if (at >= 0) items[at] = item; else items.push(item);
  setCart(items);
}
// The nearest allowed quantity: at least the minimum, then in steps.
export function snapQty(q: number, min: number, step: number) {
  if (!(q > 0)) return min;
  if (q <= min) return min;
  return Math.round((min + Math.round((q - min) / step) * step) * 1000) / 1000;
}

import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isConfigured = Boolean(url && key);

// The anon key is public by design. Every table is protected by row-level security in the database.
export const supabase = createClient(url ?? "https://not-configured.supabase.co", key ?? "not-configured", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
});

export type Role = "owner" | "manager" | "budtender" | "support";

export interface Staff {
  id: string;
  user_id: string | null;
  organisation_id: string;
  shop_id: string | null;
  staff_code: string;
  full_name: string;
  role: Role;
  email: string | null;
  active: boolean;
  created_at: string;
}

export interface Shop {
  id: string;
  organisation_id: string;
  name: string;
  code: string;
  address: string | null;
  vat_number: string | null;
}

export function friendlyError(e: unknown): string {
  const msg = typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
  if (/Failed to fetch|NetworkError/i.test(msg)) return "Can't reach the server. Check the internet connection and try again.";
  if (/Invalid login credentials/i.test(msg)) return "Email or password is wrong.";
  return msg.replace(/^.*?ERROR:\s*/, "");
}

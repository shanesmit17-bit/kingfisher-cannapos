import { createClient } from "@supabase/supabase-js";

// The project URL is public; the build variable can override it (e.g. for a test project).
const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || "https://otshboeqfefccrodshwq.supabase.co";
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isConfigured = Boolean(url && key);
export const SUPABASE_URL = url;
export const SUPABASE_KEY = key ?? "";

// The anon key is public by design. Every table is protected by row-level security in the database.
export const supabase = createClient(url, key || "not-configured", {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "implicit" },
});

const OVERTAKEN = "This staff ID just signed in on another till. Enter the PIN again to use this one.";

/** Finishes a PIN sign-in. The new session claims its PIN entry before it becomes this device's session, and is checked
 *  once more after, so the till doesn't stay open on a session that a later PIN entry elsewhere has replaced. */
export async function finishPinSignIn(tokenHash: string, entry: string): Promise<void> {
  const once = createClient(url, key || "not-configured", {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "cannapos-pin-sign-in" },
  });
  try {
    const { data, error } = await once.auth.verifyOtp({ token_hash: tokenHash, type: "magiclink" });
    if (error) throw error;
    if (!data.session) throw new Error("Sign-in failed. Try again.");
    const { data: claimed, error: claimErr } = await once.rpc("claim_pin_session", { p_entry: entry });
    if (claimErr || claimed !== true) {
      await once.auth.signOut({ scope: "local" }).catch(() => undefined);
      throw claimErr ?? new Error(OVERTAKEN);
    }
    const { error: setErr } = await supabase.auth.setSession(data.session);
    if (setErr) throw new Error("Sign-in didn't finish. Enter the PIN again.");
    // Claiming again answers "still mine?". Only a clear no signs out; a dropped connection doesn't.
    const { data: still } = await supabase.rpc("claim_pin_session", { p_entry: entry });
    if (still === false) {
      await supabase.auth.signOut({ scope: "local" });
      throw new Error(OVERTAKEN);
    }
  } finally {
    await once.auth.stopAutoRefresh(); // also removes the page listener this client added
  }
}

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
  phone?: string | null;
  is_superuser?: boolean;
  is_main_admin?: boolean;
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
  timezone?: string;
  legal_name?: string | null;
  reg_number?: string | null;
  licence_number?: string | null;
  phone?: string | null;
  email?: string | null;
  website?: string | null;
  facebook?: string | null;
  instagram?: string | null;
  tiktok?: string | null;
  whatsapp?: string | null;
  opening_hours?: Record<string, string> | null;
  archived_at?: string | null;
}

export function friendlyError(e: unknown): string {
  const msg = typeof e === "object" && e && "message" in e ? String((e as { message: unknown }).message) : String(e);
  if (/Failed to fetch|NetworkError/i.test(msg)) return "Can't reach the server. Check the internet connection and try again.";
  if (/Invalid login credentials/i.test(msg)) return "Email or password is wrong.";
  return msg.replace(/^.*?ERROR:\s*/, "");
}

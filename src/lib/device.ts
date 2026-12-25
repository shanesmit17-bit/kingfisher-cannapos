// This device's till registration. The secret proves the device is a registered till; only its hash is in the database.
const KEY = "cannapos.till";

export interface TillRegistration {
  tillId: string;
  tillSecret: string;
  tillName: string;
  shopId: string;
  shopName: string;
}

export function getTill(): TillRegistration | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const t = JSON.parse(raw) as TillRegistration;
    return t.tillId && t.tillSecret ? t : null;
  } catch {
    return null;
  }
}

export function saveTill(t: TillRegistration): void {
  localStorage.setItem(KEY, JSON.stringify(t));
}

export function forgetTill(): void {
  localStorage.removeItem(KEY);
}

/**
 * Checks this device's till pairing with the server. If the till was removed, unpaired or its shop deleted,
 * the device forgets it, signs out and reloads into the normal sign-in. Offline or any error: keeps the pairing (load-shedding safe).
 */
export async function verifyTill(
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>,
  signOut: () => Promise<unknown>,
): Promise<void> {
  const t = getTill();
  if (!t || !navigator.onLine) return;
  try {
    const { data, error } = await rpc("till_check", { p_till_id: t.tillId, p_till_secret: t.tillSecret });
    const now = getTill();
    if (!error && data === "gone" && now?.tillId === t.tillId && now.tillSecret === t.tillSecret) {
      forgetTill();
      await signOut().catch(() => undefined); // a till session can't outlive its till
      location.reload();
    }
  } catch { /* offline or server busy: try again next start */ }
}

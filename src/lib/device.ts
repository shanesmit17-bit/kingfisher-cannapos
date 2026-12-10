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

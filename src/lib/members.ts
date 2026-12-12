import { supabase } from "./supabase";

export type MemberStatus = "pending" | "active" | "declined" | "suspended" | "archived";

export interface Member {
  id: string;
  organisation_id: string;
  home_shop_id: string;
  member_no: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  email: string | null;
  date_of_birth: string;
  status: MemberStatus;
  daily_limit_g: number | null;
  monthly_limit_g: number | null;
  created_at: string;
  created_by: string | null;
  approved_at: string | null;
  declined_reason: string | null;
  last_visit_at: string | null;
  /** Imported from another system: check the ID and take the privacy notice on the first visit. */
  id_check_due?: boolean;
}

export interface MemberProfile extends Member {
  home_shop_name: string;
  created_by_name: string | null;
  approved_by_name: string | null;
  age: number;
  id_type: "sa_id" | "passport";
  id_last4: string;
  id_country: string | null;
  has_id_photo: boolean;
  has_selfie: boolean;
  has_signature: boolean;
  consent_version: string | null;
  consent_at: string | null;
  marketing_opt_in: boolean;
  can_approve: boolean;
  can_manage: boolean;
  qr_token?: string;
}

export type FileKind = "id_photo" | "selfie" | "signature";

export const PRIVACY_VERSION = "privacy-v1";

export const STATUS_LABEL: Record<MemberStatus, string> = {
  pending: "Waiting for approval",
  active: "Active",
  declined: "Declined",
  suspended: "Suspended",
  archived: "Archived",
};
export const STATUS_CLASS: Record<MemberStatus, string> = {
  pending: "warn", active: "ok", declined: "danger", suspended: "danger", archived: "off",
};

export const fullName = (m: Pick<Member, "first_name" | "last_name">) => `${m.first_name} ${m.last_name}`;

// 27821234567 → 082 123 4567 (other countries shown as +digits)
export function formatPhone(p: string | null): string {
  if (!p) return "–";
  if (/^27\d{9}$/.test(p)) return `0${p.slice(2, 4)} ${p.slice(4, 7)} ${p.slice(7)}`;
  return `+${p}`;
}

// Same rules as the database: 13 digits, real birth date, Luhn check digit. Returns the birth date or null.
export function saIdBirthDate(id: string): Date | null {
  if (!/^\d{13}$/.test(id)) return null;
  let sum = 0;
  for (let i = 0; i < 13; i++) {
    let d = Number(id[12 - i]);
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  if (sum % 10 !== 0) return null;
  const yy = Number(id.slice(0, 2));
  const now = new Date();
  let year = 2000 + yy;
  if (year > now.getFullYear()) year = 1900 + yy;
  const month = Number(id.slice(2, 4));
  const day = Number(id.slice(4, 6));
  let date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  if (date > now) date = new Date(Date.UTC(year - 100, month - 1, day));
  return date;
}

export function ageOn(dob: Date, today = new Date()): number {
  let age = today.getFullYear() - dob.getUTCFullYear();
  const m = today.getMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && today.getDate() < dob.getUTCDate())) age--;
  return age;
}

export const fmtDate = (s: string | null) =>
  s ? new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" }) : "–";

async function functionError(error: unknown): Promise<Error> {
  let msg = (error as Error).message;
  try {
    const ctx = (error as { context?: Response }).context;
    if (ctx) msg = ((await ctx.json()) as { error?: string }).error ?? msg;
  } catch { /* keep the generic message */ }
  return new Error(msg);
}

export async function uploadMemberFile(memberId: string, kind: FileKind, blob: Blob): Promise<void> {
  const form = new FormData();
  form.append("member_id", memberId);
  form.append("kind", kind);
  form.append("file", blob, kind === "signature" ? "signature.png" : `${kind}.jpg`);
  const { error } = await supabase.functions.invoke("member-files", { body: form });
  if (error) throw await functionError(error);
}

export async function viewMemberFiles(memberId: string): Promise<Record<FileKind, string | null>> {
  const { data, error } = await supabase.functions.invoke("member-files", { body: { action: "view", member_id: memberId } });
  if (error) throw await functionError(error);
  return (data as { files: Record<FileKind, string | null> }).files;
}

// Shrinks a photo to max 1600px JPEG without loading the full-size picture into memory.
// Redrawing on a canvas also strips location and other EXIF data.
export async function compressPhoto(file: Blob, maxSide = 1600): Promise<Blob> {
  const { w, h } = await imageSize(file);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const tw = Math.max(1, Math.round(w * scale));
  const th = Math.max(1, Math.round(h * scale));
  let source: CanvasImageSource;
  let cleanup = () => {};
  try {
    // Decodes straight to the small size (big phone photos can be 50+ megapixels).
    const bmp = await createImageBitmap(file, { resizeWidth: tw, resizeHeight: th, resizeQuality: "high", imageOrientation: "from-image" });
    source = bmp;
    cleanup = () => bmp.close();
  } catch {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.src = url;
    await img.decode();
    source = img;
    cleanup = () => URL.revokeObjectURL(url);
  }
  return canvasToJpeg(source, tw, th, cleanup);
}

// Reads the picture's width and height without decoding every pixel.
async function imageSize(file: Blob): Promise<{ w: number; h: number }> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error("That file isn't a photo we can read. Try the camera instead.")); });
    return { w: img.naturalWidth, h: img.naturalHeight };
  } finally { URL.revokeObjectURL(url); }
}

export async function canvasToJpeg(source: CanvasImageSource, w: number, h: number, cleanup = () => {}): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  try {
    canvas.getContext("2d")!.drawImage(source, 0, 0, w, h);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not process that photo. Try again."))), "image/jpeg", 0.88));
  } finally {
    cleanup();
    canvas.width = 0; canvas.height = 0; // frees the memory straight away on phones
  }
}

// Remembers an unfinished sign-up on this device (only the member's record id and the step, never personal details).
const SIGNUP_KEY = "cannapos.signup";
export function getSignupProgress(): { memberId: string; step: number } | null {
  try { return JSON.parse(sessionStorage.getItem(SIGNUP_KEY) ?? "null"); } catch { return null; }
}
export function saveSignupProgress(memberId: string, step: number) { sessionStorage.setItem(SIGNUP_KEY, JSON.stringify({ memberId, step })); }
export function clearSignupProgress() { sessionStorage.removeItem(SIGNUP_KEY); }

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

// Shrinks a camera photo to max 1600px JPEG. Redrawing on a canvas also strips location and other EXIF data.
export async function compressPhoto(file: Blob, maxSide = 1600): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not read that photo"))), "image/jpeg", 0.85));
}

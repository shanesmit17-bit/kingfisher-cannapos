// Road to launch step 5: Support. "Report a problem" from any screen, with the details that help to fix it.
import { supabase } from "./supabase";

export type TicketKind = "problem" | "question" | "idea";
export type TicketStatus = "open" | "answered" | "waiting" | "closed";
export const KIND_LABEL: Record<TicketKind, string> = { problem: "Something's wrong", question: "A question", idea: "An idea" };
export const STATUS_LABEL: Record<TicketStatus, [string, string]> = {
  open: ["With KingFisher", "warn"], answered: ["Answered", "ok"], waiting: ["Waiting for you", "warn"], closed: ["Closed", "off"],
};
export interface TicketMessage { from: "user" | "kingfisher"; author: string; body: string; at: string }
export interface Ticket {
  id: string; ticket_no: string; kind: TicketKind; subject: string; body: string; status: TicketStatus; priority?: "normal" | "urgent";
  page_path: string | null; device: Record<string, unknown>; screenshot_path: string | null; reporter_name: string; reporter_role: string;
  business: string | null; shop: string | null; supplier: string | null; email?: string | null; unread: boolean;
  created_at: string; updated_at: string; closed_at: string | null; messages: TicketMessage[];
}
export interface TicketRow { id: string; ticket_no: string; kind: TicketKind; subject: string; status: TicketStatus; unread: boolean; created_at: string; updated_at: string; replies: number }

// The last few errors on this device, so a report says what actually went wrong.
const errors: { at: string; message: string }[] = [];
export function installErrorLog() {
  const push = (message: string) => { errors.push({ at: new Date().toISOString(), message: message.slice(0, 300) }); if (errors.length > 8) errors.shift(); };
  window.addEventListener("error", (e) => push(e.message || String(e.error)));
  window.addEventListener("unhandledrejection", (e) => push(e.reason instanceof Error ? e.reason.message : String(e.reason)));
}

export const APP_VERSION = typeof __APP_BUILD__ === "string" ? __APP_BUILD__ : "dev";

export function deviceInfo(): Record<string, unknown> {
  const ua = navigator.userAgent;
  const browser = /Edg\/(\d+)/.exec(ua) ? `Edge ${/Edg\/(\d+)/.exec(ua)![1]}` : /SamsungBrowser\/(\d+)/.exec(ua) ? `Samsung Internet ${/SamsungBrowser\/(\d+)/.exec(ua)![1]}`
    : /Firefox\/(\d+)/.exec(ua) ? `Firefox ${/Firefox\/(\d+)/.exec(ua)![1]}` : /Chrome\/(\d+)/.exec(ua) ? `Chrome ${/Chrome\/(\d+)/.exec(ua)![1]}`
    : /Version\/(\d+).*Safari/.exec(ua) ? `Safari ${/Version\/(\d+)/.exec(ua)![1]}` : "Other";
  const os = /Android (\d+)/.exec(ua) ? `Android ${/Android (\d+)/.exec(ua)![1]}` : /iPhone|iPad/.test(ua) ? "iOS / iPadOS" : /Windows/.test(ua) ? "Windows"
    : /Mac OS X/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Other";
  let till: string | null = null;
  try { till = (JSON.parse(localStorage.getItem("cannapos.till") ?? "null") as { tillName?: string } | null)?.tillName ?? null; } catch { /* none */ }
  return {
    browser, os, screen: `${window.innerWidth}x${window.innerHeight} @${window.devicePixelRatio}x`, touch: navigator.maxTouchPoints > 0,
    online: navigator.onLine, language: navigator.language, app: APP_VERSION, till, user_agent: ua.slice(0, 300), errors: [...errors],
    at: new Date().toISOString(),
  };
}

// A picture of the screen as it is now (the help panel and dialogs are left out). Never fails: no picture is fine.
export async function captureScreen(): Promise<Blob | null> {
  try {
    const { toJpeg } = await import("html-to-image");
    const root = document.getElementById("root");
    if (!root) return null;
    const scale = Math.min(1, 1600 / Math.max(1, window.innerWidth));
    const url = await toJpeg(root, {
      quality: 0.82, pixelRatio: scale, backgroundColor: "#f3f7f8", cacheBust: false, skipFonts: false,
      width: window.innerWidth, height: window.innerHeight,
      style: { transform: `translateY(-${window.scrollY}px)` },
      filter: (n) => !(n instanceof HTMLElement && (n.dataset.noShot !== undefined)),
    });
    // data: URL to a file without fetch (the security policy only lets the app fetch from itself and Supabase).
    const [head, b64] = url.split(",");
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: /data:([^;]+)/.exec(head)?.[1] ?? "image/jpeg" });
  } catch {
    return null;
  }
}

export async function uploadShot(blob: Blob): Promise<string> {
  const { data } = await supabase.auth.getUser();
  const uid = data.user?.id;
  if (!uid) throw new Error("Sign in first");
  const path = `${uid}/${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from("support-shots").upload(path, blob, { contentType: "image/jpeg", upsert: false });
  if (error) throw error;
  return path;
}
export async function shotUrl(path: string): Promise<string | null> {
  const { data } = await supabase.storage.from("support-shots").createSignedUrl(path, 600);
  return data?.signedUrl ?? null;
}

// The help panel and the report dialog open from anywhere (menus, the till, the help centre).
export const HELP_EVENT = "cannapos-help";
export const openHelp = (mode: "help" | "report" = "help") => window.dispatchEvent(new CustomEvent(HELP_EVENT, { detail: mode }));

export const fmtWhen = (s: string) => new Date(s).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

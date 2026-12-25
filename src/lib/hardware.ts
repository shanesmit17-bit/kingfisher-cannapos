import { useEffect, useRef, useState } from "react";
import { supabase } from "./supabase";
import { getTill } from "./device";
import { METHOD_LABEL, fmtTime, type Receipt } from "./checkout";
import { getSettings } from "./settings";

// ───────────────────────── Hardware layer ─────────────────────────
// Every shop works differently, so each till has its own hardware settings. Everything is OFF by default,
// except what CannaPOS already did before (camera scanning, the browser's print window, card on a separate machine).
// Settings live on the till (tills.hardware) so a manager can set them from any device; pairing a USB or serial
// device is done once on the till itself, because the browser only lets that device talk to its own ports.

export type LinkKind = "usb" | "serial";
export interface HardwareConfig {
  scanner: { wedge: boolean; camera: boolean; minLength: number; maxGapMs: number };
  scale: { enabled: boolean; protocol: "continuous" | "cas" | "toledo" | "adam" | "generic"; baud: number; stableOnly: boolean };
  receipt: { mode: "browser" | "escpos"; link: LinkKind; baud: number; width: 58 | 80; autoPrint: boolean; copies: 1 | 2 };
  drawer: { enabled: boolean; via: "printer" | "serial"; pin: 0 | 1; onCash: boolean; onTab: boolean };
  label: { mode: "browser" | "zpl" | "tspl"; link: LinkKind; baud: number; size: "50x25" | "40x30" | "38x25" | "62x29" };
  card: { mode: "manual" | "yoco" | "other"; label: string };
  display: { mode: "off" | "screen" | "pole"; baud: number; welcome: string };
}

export const DEFAULT_HW: HardwareConfig = {
  scanner: { wedge: false, camera: true, minLength: 6, maxGapMs: 35 },
  scale: { enabled: false, protocol: "continuous", baud: 9600, stableOnly: true },
  receipt: { mode: "browser", link: "usb", baud: 9600, width: 80, autoPrint: false, copies: 1 },
  drawer: { enabled: false, via: "printer", pin: 0, onCash: true, onTab: true },
  label: { mode: "browser", link: "usb", baud: 9600, size: "50x25" },
  card: { mode: "manual", label: "Yoco" },
  display: { mode: "off", baud: 9600, welcome: "Welcome to CannaPOS" },
};

export function mergeHw(raw: unknown): HardwareConfig {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof HardwareConfig, object>>;
  const out = { ...DEFAULT_HW } as Record<keyof HardwareConfig, object>;
  (Object.keys(DEFAULT_HW) as (keyof HardwareConfig)[]).forEach((k) => { out[k] = { ...DEFAULT_HW[k], ...(r[k] ?? {}) }; });
  return out as unknown as HardwareConfig;
}

const cacheKey = (tillId: string) => `cannapos.hw.${tillId}`;
export function cachedHw(tillId: string | undefined): HardwareConfig {
  if (!tillId) return DEFAULT_HW;
  try { return mergeHw(JSON.parse(localStorage.getItem(cacheKey(tillId)) ?? "{}")); } catch { return DEFAULT_HW; }
}
export const HW_EVENT = "cannapos-hw";

// This till's settings: the cached copy at once (works offline), then the saved copy from the server.
export function useHardware(): HardwareConfig {
  const tillId = getTill()?.tillId;
  const [hw, setHw] = useState<HardwareConfig>(() => cachedHw(tillId));
  useEffect(() => {
    if (!tillId) return;
    let live = true;
    void supabase.from("tills").select("hardware").eq("id", tillId).maybeSingle().then(({ data }) => {
      if (!live || !data) return;
      localStorage.setItem(cacheKey(tillId), JSON.stringify((data as { hardware: unknown }).hardware ?? {}));
      setHw(mergeHw((data as { hardware: unknown }).hardware));
    });
    const on = () => setHw(cachedHw(tillId));
    window.addEventListener(HW_EVENT, on);
    return () => { live = false; window.removeEventListener(HW_EVENT, on); };
  }, [tillId]);
  return hw;
}
export function rememberHw(tillId: string, cfg: HardwareConfig) {
  localStorage.setItem(cacheKey(tillId), JSON.stringify(cfg));
  window.dispatchEvent(new Event(HW_EVENT));
}

// ───────── Browser device access (Web Serial / WebUSB; Chrome and Edge on desktop and Android tablets) ─────────
interface SerialPortLike { open(o: { baudRate: number }): Promise<void>; close(): Promise<void>; readable: ReadableStream<Uint8Array> | null; writable: WritableStream<Uint8Array> | null; getInfo(): { usbVendorId?: number; usbProductId?: number } }
interface UsbEndpoint { direction: "in" | "out"; type: string; endpointNumber: number }
interface UsbDeviceLike {
  vendorId: number; productId: number; productName?: string; opened: boolean; configuration: { interfaces: { interfaceNumber: number; alternate: { endpoints: UsbEndpoint[] } }[] } | null;
  open(): Promise<void>; selectConfiguration(n: number): Promise<void>; claimInterface(n: number): Promise<void>; transferOut(ep: number, data: Uint8Array): Promise<unknown>;
}
const nav = navigator as unknown as {
  serial?: { requestPort(o?: object): Promise<SerialPortLike>; getPorts(): Promise<SerialPortLike[]> };
  usb?: { requestDevice(o: object): Promise<UsbDeviceLike>; getDevices(): Promise<UsbDeviceLike[]> };
};
export const support = { serial: !!nav.serial, usb: !!nav.usb };

// What this device can do, in plain words (iPads and iPhones can't reach USB or serial devices from any browser).
export function deviceHint(): string {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  if (ios) return "iPads and iPhones can't connect to USB or serial devices from a browser. Use Print window (AirPrint) for slips, a Bluetooth scanner in keyboard mode, and type the weight.";
  if (support.serial && support.usb) return "This browser can pair USB printers and serial devices (scales, pole displays, cash drawers).";
  if (support.usb) return "This browser can pair USB printers. Serial devices (scales, pole displays) need Chrome or Edge on a Windows, Mac or Linux computer.";
  return "This browser can't pair USB or serial devices. Use Chrome or Edge on Windows, Mac, Linux or Android, or keep Print window and typed weights.";
}

export type Role = "scale" | "receipt" | "drawer" | "label" | "display";
const pairKey = (role: Role) => `cannapos.pair.${role}`;
interface Pairing { link: LinkKind; vendorId?: number; productId?: number; name?: string }
export const pairedInfo = (role: Role): Pairing | null => { try { return JSON.parse(localStorage.getItem(pairKey(role)) ?? "null") as Pairing | null; } catch { return null; } };
export const forgetPairing = (role: Role) => localStorage.removeItem(pairKey(role));

export async function pair(role: Role, link: LinkKind): Promise<Pairing> {
  if (link === "serial") {
    if (!nav.serial) throw new Error(deviceHint());
    const p = await nav.serial.requestPort();
    const i = p.getInfo();
    const info: Pairing = { link, vendorId: i.usbVendorId, productId: i.usbProductId, name: i.usbVendorId ? `USB-serial ${hex(i.usbVendorId)}:${hex(i.usbProductId ?? 0)}` : "Serial port" };
    localStorage.setItem(pairKey(role), JSON.stringify(info));
    return info;
  }
  if (!nav.usb) throw new Error(deviceHint());
  const d = await nav.usb.requestDevice({ filters: [{ classCode: 7 }, {}] }).catch(() => nav.usb!.requestDevice({ filters: [] }));
  const info: Pairing = { link, vendorId: d.vendorId, productId: d.productId, name: d.productName || `USB ${hex(d.vendorId)}:${hex(d.productId)}` };
  localStorage.setItem(pairKey(role), JSON.stringify(info));
  return info;
}
const hex = (n: number) => n.toString(16).padStart(4, "0");

async function serialPort(role: Role): Promise<SerialPortLike> {
  const info = pairedInfo(role);
  const ports = (await nav.serial?.getPorts()) ?? [];
  const p = ports.find((x) => !info?.vendorId || (x.getInfo().usbVendorId === info.vendorId && x.getInfo().usbProductId === info.productId)) ?? null;
  if (!p) throw new Error("Pair the device on this till first (Tills > Hardware).");
  return p;
}
async function usbDevice(role: Role): Promise<{ d: UsbDeviceLike; ep: number }> {
  const info = pairedInfo(role);
  const list = (await nav.usb?.getDevices()) ?? [];
  const d = list.find((x) => x.vendorId === info?.vendorId && x.productId === info?.productId);
  if (!d) throw new Error("Pair the printer on this till first (Tills > Hardware).");
  if (!d.opened) await d.open();
  if (!d.configuration) await d.selectConfiguration(1);
  for (const itf of d.configuration?.interfaces ?? []) {
    const out = itf.alternate.endpoints.find((e) => e.direction === "out" && e.type === "bulk");
    if (out) { await d.claimInterface(itf.interfaceNumber).catch(() => undefined); return { d, ep: out.endpointNumber }; }
  }
  throw new Error("That USB device has no printer connection.");
}

// Sends raw bytes to a paired device.
export async function sendBytes(role: Role, link: LinkKind, baud: number, bytes: Uint8Array) {
  if (link === "usb") {
    const { d, ep } = await usbDevice(role);
    for (let i = 0; i < bytes.length; i += 4096) await d.transferOut(ep, bytes.slice(i, i + 4096));
    return;
  }
  const p = await serialPort(role);
  await p.open({ baudRate: baud }).catch(() => undefined);   // already open is fine
  const w = p.writable?.getWriter();
  if (!w) throw new Error("The serial device is busy");
  try { await w.write(bytes); } finally { w.releaseLock(); }
}

// ───────── ESC/POS (receipt printers, cash drawer kick, pole displays) ─────────
const enc = (s: string) => Uint8Array.from([...s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")].map((c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : 63)));
export class Esc {
  private parts: number[] = [];
  constructor(public cols = 48) { this.raw(0x1b, 0x40); }
  raw(...b: number[]) { this.parts.push(...b); return this; }
  text(s: string) { this.parts.push(...enc(s)); return this; }
  line(s = "") { return this.text(s).raw(0x0a); }
  align(a: "l" | "c" | "r") { return this.raw(0x1b, 0x61, a === "l" ? 0 : a === "c" ? 1 : 2); }
  bold(on: boolean) { return this.raw(0x1b, 0x45, on ? 1 : 0); }
  big(on: boolean) { return this.raw(0x1d, 0x21, on ? 0x11 : 0); }
  pair(l: string, r: string) { const w = this.cols - r.length - 1; return this.line(`${l.slice(0, w).padEnd(w)} ${r}`); }
  rule() { return this.line("-".repeat(this.cols)); }
  qr(data: string) {
    const d = enc(data), n = d.length + 3;
    return this.raw(0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0).raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, 6).raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31)
      .raw(0x1d, 0x28, 0x6b, n & 0xff, n >> 8, 0x31, 0x50, 0x30, ...d).raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);
  }
  kick(pin: 0 | 1) { return this.raw(0x1b, 0x70, pin, 25, 250); }
  cut() { return this.raw(0x0a, 0x0a, 0x0a, 0x1d, 0x56, 0x42, 0x00); }
  bytes() { return Uint8Array.from(this.parts); }
}
const r2 = (c: number) => (c / 100).toFixed(2);

export function receiptBytes(r: Receipt, width: 58 | 80, opts: { kick?: 0 | 1 | null; copy?: boolean } = {}) {
  const e = new Esc(width === 58 ? 32 : 48);
  const st = getSettings();
  e.align("c");
  if (st.receipt_logo) e.bold(true).big(true).line("KingFisher").big(false).bold(false).line("CANNAPOS - RETAIL SOLUTIONS").line();
  if (st.receipt_header) for (const t of st.receipt_header.split("\n")) e.line(t);
  e.bold(true).line(r.business).bold(false).line(r.shop.name);
  if (r.shop.legal_name && r.shop.legal_name !== r.shop.name) e.line(r.shop.legal_name);
  if (r.shop.address) e.line(r.shop.address);
  if (r.shop.phone) e.line(`Tel ${r.shop.phone}`);
  if (r.shop.vat_number) e.line(`VAT no. ${r.shop.vat_number}`);
  e.bold(true).line(`${r.status === "voided" ? "VOIDED" : r.shop.vat_number ? "TAX INVOICE" : "SALES SLIP"}${opts.copy ? " - COPY" : ""}`).bold(false);
  e.align("l").pair("Sale", r.sale_no).pair("Date", fmtTime(r.created_at, true, r.shop.timezone)).pair("Till", r.till_name).pair("Served by", r.staff_name);
  if (r.member && st.receipt_show_member) e.pair("Member", r.member.member_no);
  e.rule();
  for (const l of r.lines) {
    e.pair(l.name, r2(l.line_cents));
    e.line(`  ${l.sell_by === "gram" ? `${Number(l.qty)} g` : `${Number(l.qty)} x`} @ ${r2(l.unit_price_cents)}${l.sell_by === "gram" ? "/g" : ""}${l.batch_code && st.receipt_show_batch ? ` Batch ${l.batch_code}` : ""}`);
  }
  e.rule().bold(true).pair("TOTAL", `R ${r2(r.total_cents)}`).bold(false).bold(false);
  if (r.vat_cents > 0 || st.vat_registered) e.pair("Incl. VAT", r2(r.vat_cents)).pair("Excl. VAT", r2(r.total_cents - r.vat_cents));
  e.rule();
  for (const p of r.payments) e.pair(METHOD_LABEL[p.method], r2(p.amount_cents));
  if (r.change_cents > 0) e.pair("Change", r2(r.change_cents));
  e.line().align("c");
  for (const t of (st.receipt_footer || `Thank you for visiting ${r.shop.name}.\nKeep this slip for returns.`).split("\n")) e.line(t);
  e.qr(r.sale_no).line("CannaPOS - KingFisher Retail Solutions");
  if (opts.kick != null) e.kick(opts.kick);
  return e.cut().bytes();
}

// Prints a receipt the way this till is set up. Returns false when the browser print window should be used.
export async function printReceiptHw(hw: HardwareConfig, r: Receipt, kickDrawer: boolean): Promise<boolean> {
  if (hw.receipt.mode !== "escpos") return false;
  const kick = kickDrawer && hw.drawer.enabled && hw.drawer.via === "printer" ? hw.drawer.pin : null;
  for (let i = 0; i < hw.receipt.copies; i++) await sendBytes("receipt", hw.receipt.link, hw.receipt.baud, receiptBytes(r, hw.receipt.width, { kick: i === 0 ? kick : null, copy: i > 0 }));
  return true;
}

// Opens the cash drawer (through the receipt printer, or a serial drawer box).
export async function openDrawer(hw: HardwareConfig) {
  if (!hw.drawer.enabled) return;
  const bytes = new Esc().kick(hw.drawer.pin).bytes();
  if (hw.drawer.via === "printer") await sendBytes("receipt", hw.receipt.link, hw.receipt.baud, bytes);
  else await sendBytes("drawer", "serial", 9600, bytes);
}

// ───────── Labels (ZPL: Zebra and compatibles; TSPL: TSC, Xprinter, most cheap label printers) ─────────
const LABEL_MM: Record<HardwareConfig["label"]["size"], [number, number]> = { "50x25": [50, 25], "40x30": [40, 30], "38x25": [38, 25], "62x29": [62, 29] };
const clean = (s: string) => s.replace(/[\^~"\\]/g, " ").slice(0, 40);
export function labelBytes(kind: "zpl" | "tspl", size: HardwareConfig["label"]["size"], l: { name: string; price: string; code: string; meta?: string }) {
  const [w, h] = LABEL_MM[size], dots = (mm: number) => Math.round(mm * 8);   // 203 dpi
  if (kind === "zpl") {
    return enc(`^XA^CI28^PW${dots(w)}^LL${dots(h)}^FO16,14^A0N,26,26^FD${clean(l.name)}^FS^FO16,46^A0N,20,20^FD${clean(l.meta ?? "")}^FS` +
      `^FO16,${dots(h) - 50}^A0N,34,34^FD${clean(l.price)}^FS^FO${dots(w) - dots(h) + 4},10^BQN,2,${h >= 29 ? 4 : 3}^FDQA,${clean(l.code)}^FS^XZ`);
  }
  return enc(`SIZE ${w} mm,${h} mm\r\nGAP 2 mm,0 mm\r\nDIRECTION 1\r\nCLS\r\nTEXT 12,12,"3",0,1,1,"${clean(l.name)}"\r\nTEXT 12,44,"2",0,1,1,"${clean(l.meta ?? "")}"\r\n` +
    `TEXT 12,${dots(h) - 44},"4",0,1,1,"${clean(l.price)}"\r\nQRCODE ${dots(w) - dots(h) + 8},12,L,${h >= 29 ? 5 : 4},A,0,"${clean(l.code)}"\r\nPRINT 1,1\r\n`);
}
export async function printLabelHw(hw: HardwareConfig, l: { name: string; price: string; code: string; meta?: string }): Promise<boolean> {
  if (hw.label.mode === "browser") return false;
  await sendBytes("label", hw.label.link, hw.label.baud, labelBytes(hw.label.mode, hw.label.size, l));
  return true;
}

// ───────── Scales (RS-232 / USB-serial) ─────────
// continuous: the scale streams readings (most retail scales, e.g. "ST,GS,+0003.50 g").
// cas / toledo / adam / generic: the till asks for a reading with the brand's command.
const ASK: Record<HardwareConfig["scale"]["protocol"], string | null> = { continuous: null, cas: "W", toledo: "W\r", adam: "P\r\n", generic: "W\r\n" };
export interface ScaleReading { grams: number; stable: boolean; at: number }
export function parseScale(line: string): ScaleReading | null {
  const m = line.match(/([+-]?)\s*(\d+(?:[.,]\d+)?)\s*(kg|g|lb|oz)?/i);
  if (!m) return null;
  const n = Number(m[2]!.replace(",", ".")) * (m[1] === "-" ? -1 : 1);
  const unit = (m[3] ?? "g").toLowerCase();
  const grams = unit === "kg" ? n * 1000 : unit === "lb" ? n * 453.592 : unit === "oz" ? n * 28.3495 : n;
  const unstable = /\b(US|MO|M)\b|unstable|\?/i.test(line);
  return { grams: Math.round(grams * 100) / 100, stable: !unstable, at: Date.now() };
}

export function useScale(hw: HardwareConfig, on: boolean) {
  const [reading, setReading] = useState<ScaleReading | null>(null);
  const [error, setError] = useState("");
  const stop = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!on || !hw.scale.enabled) return;
    let cancelled = false;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let timer = 0;
    (async () => {
      try {
        const p = await serialPort("scale");
        await p.open({ baudRate: hw.scale.baud }).catch(() => undefined);
        const ask = ASK[hw.scale.protocol];
        if (ask) {
          timer = window.setInterval(() => {
            const w = p.writable?.getWriter();
            if (w) void w.write(enc(ask)).finally(() => w.releaseLock());
          }, 300);
        }
        reader = p.readable?.getReader() ?? null;
        let buf = "";
        while (!cancelled && reader) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += new TextDecoder().decode(value);
          const parts = buf.split(/[\r\n\x02\x03]+/);
          buf = parts.pop() ?? "";
          for (const part of parts) { const r = parseScale(part); if (r) setReading(r); }
        }
      } catch (e) { if (!cancelled) setError(e instanceof Error ? e.message : "Scale not connected"); }
    })();
    stop.current = () => { cancelled = true; clearInterval(timer); const r = reader; void r?.cancel().catch(() => undefined).finally(() => { try { r.releaseLock(); } catch { /* already released */ } }); };
    return () => stop.current();
  }, [on, hw.scale.enabled, hw.scale.baud, hw.scale.protocol]);
  return { reading, error };
}

// ───────── Keyboard-wedge scanners (USB or Bluetooth scanners that "type" the code and press Enter) ─────────
export function useWedgeScanner(enabled: boolean, onScan: (code: string) => void, opts: { minLength: number; maxGapMs: number }) {
  const cb = useRef(onScan);
  cb.current = onScan;
  useEffect(() => {
    if (!enabled) return;
    let buf = "", last = 0;
    const onKey = (e: KeyboardEvent) => {
      const now = performance.now();
      if (now - last > opts.maxGapMs * 3) buf = "";
      last = now;
      if (e.key === "Enter" || e.key === "Tab") {
        if (buf.length >= opts.minLength) {
          e.preventDefault(); e.stopPropagation();
          const code = buf; buf = "";
          // Remove what the scanner typed into a focused box, if anything.
          const t = e.target as HTMLInputElement | null;
          if (t && "value" in t && typeof t.value === "string" && t.value.endsWith(code)) t.value = t.value.slice(0, -code.length);
          cb.current(code);
        }
        buf = "";
        return;
      }
      if (e.key.length === 1) buf += e.key;
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled, opts.minLength, opts.maxGapMs]);
}

// ───────── Customer display (second screen facing the customer, or a 2×20 pole display) ─────────
export interface DisplayState { kind: "idle" | "cart" | "paid"; shop?: string; member?: string; lines?: { name: string; qty: string; amount: string }[]; total?: string; change?: string; welcome?: string }
const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("cannapos-display") : null;
export function showOnDisplay(hw: HardwareConfig, s: DisplayState) {
  if (hw.display.mode === "off") return;
  if (hw.display.mode === "screen") { channel?.postMessage({ ...s, welcome: hw.display.welcome }); return; }
  const fit = (t: string) => t.slice(0, 20).padEnd(20);
  const top = s.kind === "idle" ? hw.display.welcome : s.kind === "paid" ? "Thank you!" : (s.lines?.[s.lines.length - 1]?.name ?? "");
  const bottom = s.kind === "idle" ? "" : s.kind === "paid" ? (s.change ? `Change ${s.change}` : `Paid ${s.total ?? ""}`) : `Total ${s.total ?? ""}`;
  void sendBytes("display", "serial", hw.display.baud, Uint8Array.from([0x0c, ...enc(fit(top)), 0x0d, 0x0a, ...enc(fit(bottom))])).catch(() => undefined);
}
export function onDisplay(cb: (s: DisplayState) => void) {
  const h = (e: MessageEvent<DisplayState>) => cb(e.data);
  channel?.addEventListener("message", h);
  return () => channel?.removeEventListener("message", h);
}

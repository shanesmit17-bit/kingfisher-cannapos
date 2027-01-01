import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { useAuth } from "../lib/auth";

// Guided tours (road to launch step 5): a few highlighted steps the first time someone opens a key screen.
// Steps whose element isn't on screen (e.g. the side menu on a phone) are skipped. Seen tours are kept per login on this device.
interface Step { sel: string; title: string; text: string }
const TOURS: [string, Step[]][] = [
  ["/today", [
    { sel: ".side .nav", title: "Your menu", text: "Everything you can do lives here, grouped by Sell, Shop, People and Money." },
    { sel: ".qs-btn", title: "Find anything", text: "Search products, members or screens. Shortcut: Ctrl K." },
    { sel: "[data-tour=help]", title: "Help is right here", text: "Help for the screen you're on, every how-to, and a direct line to KingFisher support." },
  ]],
  ["/hq", [
    { sel: ".ws", title: "Owner HQ and your branches", text: "Switch between all branches together and one shop's day-to-day." },
    { sel: ".side .nav", title: "Run the business", text: "People, rewards, the KingFisher Market, settings and billing." },
    { sel: "[data-tour=help]", title: "Help is right here", text: "How-tos for every screen, and a direct line to KingFisher support." },
  ]],
  ["/checkout", [
    { sel: ".till-col.serve", title: "Who you're serving", text: "Scan the member's QR or search them first. Their allowance shows here." },
    { sel: ".tsearch", title: "Search or scan", text: "Products appear only when you search or scan, so the screen stays clean." },
    { sel: ".sale-pay", title: "Take payment", text: "Tap Pay or press Enter. Cash, card, account or a split." },
  ]],
  ["/products", [
    { sel: ".ptabs", title: "Filter your stock", text: "Low stock, out of stock and more, one tap away." },
    { sel: ".ph .btn.primary", title: "Add a product", text: "Sold by the gram or per unit, with barcodes and photos." },
  ]],
  ["/market", [
    { sel: ".mk-search", title: "Find stock", text: "Search strains, products or suppliers across KingFisher Market." },
    { sel: ".mk-cats", title: "Browse by category", text: "Filter by province, verified suppliers and what's in stock below." },
    { sel: ".mk-cart-btn", title: "One cart", text: "Order from several suppliers at once. Each gets its own purchase order." },
  ]],
  ["/hours", [
    { sel: ".bs-tabs", title: "Hours, roster and leave", text: "Check hours, plan shifts and answer leave requests, all in one place." },
    { sel: ".pr-sheet-grid.inv-row", title: "Tap a person", text: "See each day, fix a forgotten clock-out, then approve. Approved hours are locked and count for pay." },
  ]],
  ["/my-time", [
    { sel: ".pr-mine", title: "Your time", text: "See if you're clocked in and how long you've worked today." },
    { sel: ".pr-pinbox", title: "Your payslips", text: "Type your PIN to see them." },
  ]],
  ["/supplier", [
    { sel: ".mk-hero.sup .ph-actions, .mk-hero.sup .btn.primary", title: "Add your products", text: "Listings with photos and good details sell best." },
    { sel: ".side .nav", title: "Your portal", text: "Orders, listings and your business profile, where you can also earn the Verified badge." },
    { sel: "[data-tour=help]", title: "Help is right here", text: "How-tos for suppliers and a direct line to KingFisher." },
  ]],
];
const RESTART = "cannapos-tour";
const stepsFor = (path: string) => TOURS.find(([p]) => path === p)?.[1];
export const hasTour = (path: string) => !!stepsFor(path);
export const restartTour = (path: string) => window.dispatchEvent(new CustomEvent(RESTART, { detail: path }));

function seenKey(uid: string) { return `cannapos.tours.${uid}`; }
function seen(uid: string): string[] { try { return JSON.parse(localStorage.getItem(seenKey(uid)) ?? "[]") as string[]; } catch { return []; } }
function markSeen(uid: string, path: string) { try { localStorage.setItem(seenKey(uid), JSON.stringify([...new Set([...seen(uid), path])])); } catch { /* private mode */ } }
const visible = (el: Element | null): el is HTMLElement => !!el && el instanceof HTMLElement && el.getClientRects().length > 0 && el.getBoundingClientRect().width > 0;

export default function TourHost() {
  const { state } = useAuth();
  const uid = state.status === "ready" || state.status === "supplier" ? state.session.user.id : "";
  const loc = useLocation();
  const [steps, setSteps] = useState<Step[] | null>(null);
  const [at, setAt] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [tourPath, setTourPath] = useState("");

  const start = useCallback((path: string) => {
    const all = stepsFor(path);
    if (!all) return;
    const live = all.filter((s) => visible(document.querySelector(s.sel)));
    if (!live.length) return;
    setTourPath(path); setSteps(live); setAt(0);
  }, []);

  // First visit: wait for the screen to draw, then start.
  useEffect(() => {
    setSteps(null);
    if (!uid || !stepsFor(loc.pathname) || seen(uid).includes(loc.pathname)) return;
    const t = window.setTimeout(() => start(loc.pathname), 1200);
    return () => window.clearTimeout(t);
  }, [loc.pathname, uid, start]);
  useEffect(() => {
    const on = (e: Event) => start((e as CustomEvent<string>).detail);
    window.addEventListener(RESTART, on);
    return () => window.removeEventListener(RESTART, on);
  }, [start]);

  const step = steps?.[at];
  useLayoutEffect(() => {
    if (!step) return;
    const el = document.querySelector(step.sel);
    if (!visible(el)) return;
    el.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const place = () => setRect(el.getBoundingClientRect());
    place();
    window.addEventListener("resize", place); window.addEventListener("scroll", place, true);
    return () => { window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); };
  }, [step]);

  const end = useCallback(() => { if (uid) markSeen(uid, tourPath); setSteps(null); setRect(null); }, [uid, tourPath]);
  useEffect(() => {
    if (!steps) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") end();
      if (e.key === "ArrowRight") setAt((n) => Math.min(n + 1, steps.length - 1));
      if (e.key === "ArrowLeft") setAt((n) => Math.max(n - 1, 0));
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [steps, end]);

  if (!steps || !step || !rect) return null;
  const pad = 8;
  const W = Math.min(340, window.innerWidth - 24);
  const below = rect.bottom + 180 < window.innerHeight || rect.top < 200;
  const right = rect.left + W + 12 <= window.innerWidth;
  const sideways = rect.height > window.innerHeight * 0.5 && rect.right + W + 24 < window.innerWidth;
  const top = sideways ? Math.max(12, Math.min(rect.top + 20, window.innerHeight - 220)) : below ? Math.min(rect.bottom + 14, window.innerHeight - 200) : Math.max(12, rect.top - 14 - 170);
  const left = sideways ? rect.right + 16 : Math.max(12, Math.min(right ? rect.left : rect.right - W, window.innerWidth - W - 12));
  return (
    <div className="tour" data-no-shot role="dialog" aria-modal="true" aria-label={`Tour: ${step.title}`}>
      <div className="tour-hole" style={{ top: rect.top - pad, left: rect.left - pad, width: rect.width + pad * 2, height: rect.height + pad * 2 }} />
      <div className="tour-card" style={{ top, left, width: W }}>
        <small>{at + 1} of {steps.length}</small>
        <h3>{step.title}</h3>
        <p>{step.text}</p>
        <div className="tour-act">
          <button className="btn small ghost" onClick={end}>Skip tour</button>
          <span className="tour-dots" aria-hidden>{steps.map((_, i) => <i key={i} className={i === at ? "on" : ""} />)}</span>
          {at > 0 && <button className="btn small" onClick={() => setAt(at - 1)}>Back</button>}
          <button className="btn small primary" autoFocus onClick={() => (at + 1 < steps.length ? setAt(at + 1) : end())}>{at + 1 < steps.length ? "Next" : "Got it"}</button>
        </div>
      </div>
    </div>
  );
}

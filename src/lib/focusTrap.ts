// Keyboard users stay inside an open pop-up: Tab and Shift+Tab wrap around within the top-most dialog,
// and opening a dialog moves focus into it. One listener covers every .modal in the app.
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function topDialog(): HTMLElement | null {
  const all = document.querySelectorAll<HTMLElement>('[aria-modal="true"]');
  return all.length ? all[all.length - 1]! : null;
}

export function installFocusTrap() {
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Tab") return;
    const d = topDialog();
    if (!d) return;
    const items = [...d.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
    if (items.length === 0) { e.preventDefault(); return; }
    const first = items[0]!, last = items[items.length - 1]!;
    const active = document.activeElement as HTMLElement | null;
    if (!active || !d.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  });
  // A new dialog takes focus unless something inside it already asked for it (autoFocus).
  new MutationObserver(() => {
    const d = topDialog();
    if (d && !d.contains(document.activeElement)) d.querySelector<HTMLElement>(FOCUSABLE)?.focus();
  }).observe(document.body, { childList: true, subtree: true });
}

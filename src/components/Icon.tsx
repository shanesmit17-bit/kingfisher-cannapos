// KingFisher line icons (brand book: 24px grid, 1.75px stroke, round caps). Colour = currentColor.
// The first twelve are the brand book's own icon set; the rest are drawn in the same style.
const ICONS = {
  checkout: '<rect x="6" y="2.5" width="12" height="19" rx="2.2"/><rect x="8.5" y="5" width="7" height="4.5" rx="1"/><path d="M9.2 12.6h.01M12 12.6h.01M14.8 12.6h.01M9.2 15.4h.01M12 15.4h.01M14.8 15.4h.01"/><path d="M9.5 18.6h5"/>',
  members: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19.5c0-3.4 2.7-5.3 6-5.3s6 1.9 6 5.3"/><circle cx="17" cy="9" r="2.5"/><path d="M16.2 14.3c2.8.1 4.8 1.8 4.8 4.7"/>',
  products: '<path d="M3.5 7.6 12 3.3l8.5 4.3v8.8L12 20.7l-8.5-4.3z"/><path d="M3.5 7.6 12 11.9l8.5-4.3M12 11.9v8.8M7.7 5.45l8.5 4.3"/>',
  analytics: '<path d="M3.5 20.5h17"/><path d="M6.5 17v-3.5M11 17v-6M15.5 17V9"/><path d="M4.5 10.5 9 6.5l3.5 2.5 6.5-5.5"/><path d="M15.5 3.5H19V7"/>',
  shops: '<path d="M4.5 10.5V20h15v-9.5"/><path d="M3 10 4.6 4h14.8L21 10"/><path d="M3 10a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0"/><path d="M10 20v-5h4v5"/>',
  shield: '<path d="M12 3 19 6v5.2c0 4.4-2.9 8.1-7 9.8-4.1-1.7-7-5.4-7-9.8V6z"/><path d="m8.8 12 2.3 2.3 4.2-4.3"/>',
  idcard: '<rect x="3" y="5" width="18" height="14" rx="2.2"/><circle cx="8.6" cy="10.8" r="2"/><path d="M5.6 16.2c.6-1.5 1.7-2.2 3-2.2s2.4.7 3 2.2M14 10h4M14 13.2h3"/>',
  star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
  invoice: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 11h7M9 14h7M9 17h4"/>',
  supplier: '<path d="M12 21v-8.5"/><path d="M12 12.5C12 8.6 9.2 6.5 5 6.5c0 3.9 2.9 6 7 6z"/><path d="M12 10.5c0-3.6 2.6-6 6.8-6 0 3.6-2.6 6-6.8 6z"/><path d="M7 21h10"/>',
  sync: '<path d="M7 17.5a4.5 4.5 0 0 1-.4-9A6 6 0 0 1 18 9.6a4 4 0 0 1-.6 7.9"/><path d="M12 11.5v8M9.5 17l2.5 2.5 2.5-2.5"/>',
  target: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><path d="M12 11.9h.01"/>',
  home: '<path d="M3.5 11 12 4l8.5 7"/><path d="M5.5 9.5V20h13V9.5"/><path d="M10 20v-5h4v5"/>',
  stock: '<path d="M4 20V9l8-5 8 5v11"/><path d="M8 20v-7h8v7M8 16h8"/>',
  cash: '<rect x="3" y="6" width="18" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6.5 9.5h.01M17.5 14.5h.01"/>',
  receipt: '<path d="M6 3h12v18l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4L6 21z"/><path d="M9 8h6M9 11.5h6M9 15h4"/>',
  staff: '<circle cx="12" cy="8" r="3.4"/><path d="M5 20c0-3.7 3.1-6 7-6s7 2.3 7 6"/>',
  key: '<circle cx="8" cy="15" r="3.8"/><path d="m10.8 12.2 8.2-8.2M16 7l2.6 2.6M13.6 9.4l2 2"/>',
  log: '<path d="M5 4h14v16H5z"/><path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4"/>',
  crown: '<path d="m4 8 4 4 4-6 4 6 4-4-1.5 10h-13z"/><path d="M5.5 21h13"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 9v6M10 9v6M13 9v6M16 9v6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  alert: '<path d="M12 4 21 19.5H3z"/><path d="M12 10v4M12 17h.01"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  chev: '<path d="m8 10 4 4 4-4"/>',
  right: '<path d="M5 12h14M13 6l6 6-6 6"/>',
  down: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  transfer: '<path d="M4 8h13l-3-3M20 16H7l3 3"/>',
  truck: '<path d="M3 6h11v10H3zM14 9h4l3 3v4h-7"/><circle cx="7" cy="18" r="1.8"/><circle cx="17" cy="18" r="1.8"/>',
  leaf: '<path d="M12 21v-7M12 14c-1-4-4-6-8-6 1 4 4 6 8 6zm0 0c1-4 4-6 8-6-1 4-4 6-8 6zm0 0c-2-3-2-7 0-11 2 4 2 8 0 11z"/>',
  filter: '<path d="M4 5h16l-6 7v6l-4 2v-8z"/>',
  arrowup: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  arrowdn: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  user: '<circle cx="12" cy="8" r="3.4"/><path d="M5 20c0-3.7 3.1-6 7-6s7 2.3 7 6"/>',
  store: '<path d="M4 9.5V20h16V9.5"/><path d="M3 4h18l-1.5 5.5a2.6 2.6 0 0 1-5 0 2.6 2.6 0 0 1-5 0 2.6 2.6 0 0 1-5 0Z"/><path d="M10 20v-5h4v5"/>',
  cart: '<path d="M3 4h2.2l2.3 11h10.8l2.2-8H6.6"/><circle cx="9.5" cy="19.5" r="1.4"/><circle cx="17" cy="19.5" r="1.4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="m4 18 5.5-5.5 4 4L16 14l4 4"/>',
  chat: '<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3h11A2.5 2.5 0 0 1 20 5.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A2.5 2.5 0 0 1 4 13.5Z"/><path d="M8 8.5h8M8 12h5"/>',
  verified: '<path d="m12 2.8 2.3 1.7 2.8-.1.9 2.7 2.3 1.6-.9 2.7.9 2.7-2.3 1.6-.9 2.7-2.8-.1L12 21.2l-2.3-1.7-2.8.1-.9-2.7-2.3-1.6.9-2.7-.9-2.7 2.3-1.6.9-2.7 2.8.1Z"/><path d="m8.6 12.2 2.3 2.3 4.6-4.8"/>',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="2.8"/>',
  eyeoff: '<path d="M3 3l18 18M10.6 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-2.9 3.6M6.3 7.6C3.9 9.3 2.5 12 2.5 12S6 18 12 18c1.6 0 3-.4 4.2-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  left: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
  okcircle: '<circle cx="12" cy="12" r="8.5"/><path d="m8.3 12.2 2.6 2.6 4.8-5"/>',
  tablet: '<rect x="3" y="4.5" width="18" height="12" rx="2"/><path d="M8.5 20h7M12 16.5V20"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
} as const;
export type IconName = keyof typeof ICONS;

export default function Icon({ name, size = 20, className = "kfi" }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.75}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable="false" dangerouslySetInnerHTML={{ __html: ICONS[name] }} />
  );
}

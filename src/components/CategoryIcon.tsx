// Line icons for product categories (24px grid, stroke = currentColor).
const PATHS: Record<string, string> = {
  flower: "M12 21v-7M12 14c-1-4-4-6-8-6 1 4 4 6 8 6zm0 0c1-4 4-6 8-6-1 4-4 6-8 6zm0 0c-2-3-2-7 0-11 2 4 2 8 0 11z",
  preroll: "M4 17 17 4l3 3L7 20zM14 7l3 3M4 17l3 3",
  edible: "M12 3a9 9 0 1 0 9 9 3 3 0 0 1-3-3 3 3 0 0 1-3-3 3 3 0 0 1-3-3zM8 12h.01M12 16h.01M15 13h.01",
  vape: "M9 3h6v4H9zM10 7h4v14h-4zM10 12h4",
  cartridge: "M9 2h6v3H9zM8 5h8v12a4 4 0 0 1-8 0zM8 11h8",
  concentrate: "M12 3 4 9l8 12 8-12zM4 9h16M9 9l3 12 3-12",
  oil: "M10 2h4v3h-4zM8 5h8v3l1 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V10l1-2zM12 12c-1.5 2-1.5 3.5 0 4 1.5-.5 1.5-2 0-4z",
  cbd: "M12 3c5 3 7 7 7 10a7 7 0 0 1-14 0c0-3 2-7 7-10zM12 9v8M9 13h6",
  glass: "M9 3h6M10 3v6l-4 9a2 2 0 0 0 2 3h8a2 2 0 0 0 2-3l-4-9V3M7 15h10",
  accessory: "M5 4h10l4 4v12H5zM15 4v4h4M8 12h8M8 16h5",
  box: "M3 7l9-4 9 4-9 4zM3 7v10l9 4 9-4V7M12 11v10",
};
export default function CategoryIcon({ icon, size = 22 }: { icon: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[icon] ?? PATHS.box} />
    </svg>
  );
}

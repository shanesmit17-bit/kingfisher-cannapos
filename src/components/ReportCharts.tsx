import { useEffect, useRef, useState } from "react";
import { money } from "../lib/products";

export interface Insights {
  timezone: string;
  by_hour: { hour: number; sales_cents: number; sales_count: number }[];
  prev_by_hour: { hour: number; sales_cents: number }[];
  by_day: { day: string; sales_cents: number; sales_count: number }[];
  payments: { method: string; amount_cents: number; sales_count: number }[];
  split_sales: number;
  staff_payments: { staff_id: string; method: string; amount_cents: number; sales_count: number }[];
  prev: { sales_count: number; sales_cents: number; refunds_cents: number; grams_sold: number };
  low_stock: { product_id: string; name: string; sell_by: "gram" | "unit"; on_hand: number; low_stock_at: number }[];
  low_stock_count: number;
  pending_members: number;
  offline_flagged: number;
}

/** Small trend line under a figure (display only). */
export function Spark({ values, color }: { values: number[]; color: string }) {
  const max = Math.max(...values), min = Math.min(...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * 100, 28 - ((v - min) / (max - min || 1)) * 24]);
  const d = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(2)} ${p[1].toFixed(2)}`).join(" ");
  const id = `sp${color.replace(/[^a-z0-9]/gi, "")}`;
  return (
    <svg className="kpi-spark" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".28" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
      <path d={`${d} L100 30 L0 30Z`} fill={`url(#${id})`} />
      <path d={d} fill="none" stroke={color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Takings per hour: bars for this period, an ember line for the period before. Drawn at the card's own width. */
export function HoursChart({ now, before, liveHour }: { now: Insights["by_hour"]; before: Insights["prev_by_hour"]; liveHour: number | null }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(Math.max(280, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const nowMap = new Map(now.map((h) => [Number(h.hour), Number(h.sales_cents)]));
  const prevMap = new Map(before.map((h) => [Number(h.hour), Number(h.sales_cents)]));
  const used = [...nowMap.keys(), ...prevMap.keys()];
  const first = Math.min(8, ...used), last = Math.max(20, ...used);
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const top = Math.max(1, ...nowMap.values(), ...prevMap.values());
  const step = niceStep(top / 4);
  const max = Math.ceil(top / step) * step;
  const H = 250, pl = 56, pb = 26, pt = 12, plotH = H - pb - pt;
  const bw = (w - pl - 14) / hours.length;
  const y = (c: number) => H - pb - (c / max) * plotH;
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  const pk = [...prevMap.keys()];
  const line = pk.length === 0 ? "" : hours.filter((h) => h >= Math.min(...pk) && h <= Math.max(...pk))
    .map((h, i) => `${i ? "L" : "M"}${(pl + (h - first) * bw + bw / 2).toFixed(1)} ${y(prevMap.get(h) ?? 0).toFixed(1)}`).join(" ");
  const label = (h: number) => `${String(h).padStart(2, "0")}:00`;
  const every = bw < 34 ? 2 : 1;
  return (
    <div ref={box} style={{ width: "100%" }}>
      <svg className="hours-chart" width={w} height={H} viewBox={`0 0 ${w} ${H}`} role="img"
        aria-label={`Takings per hour. ${hours.filter((h) => nowMap.has(h)).map((h) => `${label(h)} ${money(nowMap.get(h) ?? 0)}`).join(", ") || "No sales yet"}.`}>
        <defs><linearGradient id="kfbar" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#2ee6f0" /><stop offset="1" stopColor="#0a8fb8" /></linearGradient></defs>
        {ticks.map((t, i) => (
          <g key={t}>
            <line x1={pl} x2={w} y1={y(t)} y2={y(t)} stroke="#d5e4e7" strokeDasharray={i ? "2 4" : undefined} />
            <text x={pl - 10} y={y(t) + 4} textAnchor="end" fill="#6b8990" fontFamily="Inter, sans-serif" fontSize="11">{short(t)}</text>
          </g>
        ))}
        {hours.map((h, i) => {
          const x = pl + i * bw;
          const v = nowMap.get(h);
          return (
            <g key={h}>
              {i % every === 0 && <text x={x + bw / 2} y={H - 6} textAnchor="middle" fill="#6b8990" fontFamily="Inter, sans-serif" fontSize="11">{label(h)}</text>}
              {v ? <rect x={x + bw * 0.2} y={y(v)} width={bw * 0.6} height={Math.max(2, H - pb - y(v))} rx={Math.min(5, bw * 0.15)} fill="url(#kfbar)"><title>{`${label(h)}: ${money(v)}`}</title></rect>
                : <rect x={x + bw * 0.2} y={H - pb - 3} width={bw * 0.6} height={3} rx={1.5} fill="#dbe7ea" />}
            </g>
          );
        })}
        {line && <path d={line} fill="none" stroke="#ff8a2a" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" opacity=".9" />}
        {liveHour !== null && liveHour >= first && liveHour <= last && (
          <g>
            <line x1={pl + (liveHour - first + 1) * bw} x2={pl + (liveHour - first + 1) * bw} y1={pt} y2={H - pb} stroke="#0a8fb8" strokeOpacity=".45" strokeDasharray="3 3" />
            <text x={pl + (liveHour - first + 1) * bw + 6} y={pt + 10} fill="#0a8fb8" fontSize="11" fontWeight="600" fontFamily="Inter, sans-serif">Now</text>
          </g>
        )}
      </svg>
    </div>
  );
}

function niceStep(raw: number) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1)));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p;
}
function short(cents: number) {
  const r = cents / 100;
  return r >= 1000 ? `R${(r / 1000).toFixed(r % 1000 ? 1 : 0)}k` : `R${Math.round(r)}`;
}

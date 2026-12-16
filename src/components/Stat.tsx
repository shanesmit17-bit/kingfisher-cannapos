import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import Icon, { type IconName } from "./Icon";

// Gradient figure block used on Today and the Owner HQ dashboard (tones: "", dark, ember, green, violet).
export default function Stat({ tone, icon, label, value, note, spark, to }: { tone: string; icon: IconName; label: string; value: ReactNode; note?: ReactNode; spark?: number[]; to?: string }) {
  const inner = (
    <>
      <div className="stat-k"><span><Icon name={icon} size={18} /></span>{label}</div>
      <div className="stat-v">{value}</div>
      {note && <div className="stat-d">{note}</div>}
      {spark && <StatSpark values={spark} />}
    </>
  );
  return to ? <Link to={to} className={`stat ${tone}`}>{inner}</Link> : <div className={`stat ${tone}`}>{inner}</div>;
}

function StatSpark({ values }: { values: number[] }) {
  const max = Math.max(...values), min = Math.min(...values);
  const d = values.map((v, i) => `${i ? "L" : "M"}${((i / (values.length - 1)) * 100).toFixed(2)} ${(40 - ((v - min) / (max - min || 1)) * 30).toFixed(2)}`).join(" ");
  return (
    <svg className="stat-spark" viewBox="0 0 100 44" preserveAspectRatio="none" aria-hidden>
      <path d={`${d} L100 44 L0 44Z`} fill="rgba(255,255,255,.18)" />
      <path d={d} fill="none" stroke="#fff" strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}


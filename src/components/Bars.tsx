import { money } from "../lib/products";

export default function Bars({ rows, label }: { rows: { key: string; name: string; sub: string; cents: number }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.cents));
  return rows.length === 0 ? <div className="empty">No sales in this period.</div> : (
    <ul className="bars" aria-label={label}>
      {rows.map((r) => (
        <li key={r.key}>
          <div className="row-between"><span><b>{r.name}</b> <span className="small muted">{r.sub}</span></span><span className="mono">{money(r.cents)}</span></div>
          <div className="bar"><span style={{ width: `${Math.max(2, (r.cents / max) * 100)}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

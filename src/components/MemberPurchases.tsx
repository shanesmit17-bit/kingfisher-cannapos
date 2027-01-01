import { useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { money } from "../lib/products";
import { METHOD_LABEL } from "../lib/checkout";
import { fmtDate } from "../lib/members";

interface Data { visits: number; spent_cents: number; average_cents: number; first_at: string | null; last_at: string | null;
  recent: { id: string; sale_no: string; created_at: string; total_cents: number; paid_by: string | null; items: number }[] }

// Totals and the last purchases of one member. Managers and owners only (the database checks too).
export default function MemberPurchases({ memberId }: { memberId: string }) {
  const [d, setD] = useState<Data | null>(null);
  useEffect(() => {
    let live = true;
    void supabase.rpc("member_purchases", { p_member_id: memberId }).then(({ data }) => { if (live) setD((data ?? null) as Data | null); });
    return () => { live = false; };
  }, [memberId]);
  if (!d) return null;
  return (
    <div className="card">
      <h3>Purchases</h3>
      <div className="grid tiles" style={{ margin: "10px 0" }}>
        <div className="card tile"><div className="small muted">Visits</div><div className="figure">{d.visits}</div></div>
        <div className="card tile"><div className="small muted">Total spent</div><div className="figure">{money(Number(d.spent_cents))}</div></div>
        <div className="card tile"><div className="small muted">Average sale</div><div className="figure">{money(Number(d.average_cents))}</div></div>
        <div className="card tile"><div className="small muted">Last visit</div><div className="figure" style={{ fontSize: 20 }}>{d.last_at ? fmtDate(d.last_at) : "–"}</div></div>
      </div>
      {d.recent.length === 0 ? <p className="muted">No purchases yet.</p> : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Sale</th><th>Date</th><th>Items</th><th>Paid by</th><th className="num">Total</th></tr></thead>
            <tbody>{d.recent.map((r) => (
              <tr key={r.id}><td className="mono">{r.sale_no}</td><td>{fmtDate(r.created_at)}</td><td className="mono">{r.items}</td>
                <td className="small">{(r.paid_by ?? "").split(" + ").map((m) => METHOD_LABEL[m as keyof typeof METHOD_LABEL] ?? m).join(" + ") || "–"}</td>
                <td className="mono"><b>{money(Number(r.total_cents))}</b></td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

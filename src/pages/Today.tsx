import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { supabase } from "../lib/supabase";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function Today() {
  const { state } = useAuth();
  const [counts, setCounts] = useState<{ staff: number; tills: number; events: number } | null>(null);
  const isLead = state.status === "ready" && state.staff.role !== "budtender";

  useEffect(() => {
    if (!isLead) return;
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    Promise.all([
      supabase.from("staff").select("id", { count: "exact", head: true }).eq("active", true),
      supabase.from("tills").select("id", { count: "exact", head: true }).is("revoked_at", null),
      supabase.from("audit_log").select("id", { count: "exact", head: true }).gte("created_at", since),
    ]).then(([s, t, a]) => setCounts({ staff: s.count ?? 0, tills: t.count ?? 0, events: a.count ?? 0 }));
  }, [isLead]);

  if (state.status !== "ready") return null;
  const first = state.staff.full_name.split(" ")[0];

  return (
    <>
      <div>
        <div className="eyebrow">Today</div>
        <h1 style={{ marginTop: 8 }}>{greeting()}, {first}</h1>
        <p className="muted" style={{ marginTop: 6 }}>Calm counter, sharp numbers. Checkout, members and stock arrive in the next stages.</p>
      </div>
      {isLead && (
        <div className="grid tiles">
          <div className="card tile"><div className="small muted">Active staff</div><div className="figure">{counts?.staff ?? "–"}</div></div>
          <div className="card tile"><div className="small muted">Registered tills</div><div className="figure">{counts?.tills ?? "–"}</div></div>
          <div className="card tile"><div className="small muted">Logged actions, last 24 h</div><div className="figure">{counts?.events ?? "–"}</div></div>
        </div>
      )}
      <div className="card">
        <h3>Your access</h3>
        <ul className="muted" style={{ margin: "10px 0 0", paddingLeft: 18, display: "grid", gap: 6 }}>
          {state.staff.role === "owner" && <li>Everything across all shops, including staff rights and shop settings.</li>}
          {state.staff.role === "manager" && <li>Your shop's staff, tills and audit log. You can add budtenders and reset their PINs.</li>}
          {state.staff.role === "budtender" && <li>Selling and member sign-ups (coming in the next stages).</li>}
          <li>Member approvals: {state.canApproveMembers ? <b className="online">allowed</b> : "not allowed"}.</li>
          <li>This screen locks itself after {state.staff.role === "budtender" ? "2" : "15"} quiet minutes.</li>
        </ul>
      </div>
    </>
  );
}

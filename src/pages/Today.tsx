import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, type Staff } from "../lib/supabase";
import { describe, loadPresence, type Presence } from "../lib/presence";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

export default function Today() {
  const { state } = useAuth();
  const [counts, setCounts] = useState<{ staff: number | null; tills: number | null; events: number | null } | null>(null);
  const isLead = state.status === "ready" && state.staff.role !== "budtender";
  const [members, setMembers] = useState<{ active: number | null; pending: number | null } | null>(null);
  const token = state.status === "ready" ? state.session.access_token : "";
  const [team, setTeam] = useState<{ staff: Staff[]; presence: Presence[]; tills: { id: string; name: string }[] } | null>(null);

  useEffect(() => {
    if (!isLead || !token) return;
    const pull = () => void Promise.all([supabase.from("staff").select("*").eq("active", true).neq("role", "owner").order("full_name"), loadPresence()])
      .then(([s, p]) => setTeam({ staff: (s.data ?? []) as Staff[], presence: p.presence, tills: p.tills }));
    pull();
    const t = window.setInterval(pull, 30_000);
    return () => window.clearInterval(t);
  }, [isLead, token]);

  useEffect(() => {
    if (!token) return;
    Promise.all([
      supabase.from("members").select("id", { count: "exact", head: true }).eq("status", "active"),
      supabase.from("members").select("id", { count: "exact", head: true }).eq("status", "pending"),
    ]).then(([a, p]) => setMembers({ active: a.error ? null : a.count ?? 0, pending: p.error ? null : p.count ?? 0 }));
  }, [token]);

  useEffect(() => {
    if (!isLead || !token) return;
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    Promise.all([
      supabase.from("staff").select("id", { count: "exact", head: true }).eq("active", true),
      supabase.from("tills").select("id", { count: "exact", head: true }).is("revoked_at", null),
      supabase.from("audit_log").select("id", { count: "exact", head: true }).gte("created_at", since),
    ]).then(([s, t, a]) => setCounts({ staff: s.error ? null : s.count ?? 0, tills: t.error ? null : t.count ?? 0, events: a.error ? null : a.count ?? 0 }));
  }, [isLead, token]);

  if (state.status !== "ready") return null;
  const first = state.staff.full_name.split(" ")[0];

  return (
    <>
      <div>
        <div className="eyebrow">Today</div>
        <h1 style={{ marginTop: 8 }}>{greeting()}, {first}</h1>
        <p className="muted" style={{ marginTop: 6 }}>Calm counter, sharp numbers. Members, stock and checkout are live, and the till keeps selling through load-shedding.</p>
      </div>
      <div className="grid tiles">
        <Link to="/members/new" className="card tile action"><div className="small muted">Counter</div><div className="action-title">+ New member</div></Link>
        <Link to="/members" className="card tile action"><div className="small muted">Find or scan</div><div className="action-title">Members</div></Link>
        <div className="card tile"><div className="small muted">Active members</div><div className="figure">{members?.active ?? "–"}</div></div>
        <Link to={state.canApproveMembers ? "/approvals" : "/members"} className="card tile action"><div className="small muted">Waiting for approval</div><div className="figure" style={{ color: members?.pending ? "var(--ember)" : undefined }}>{members?.pending ?? "–"}</div></Link>
      </div>
      {isLead && (
        <div className="grid tiles">
          <div className="card tile"><div className="small muted">Active staff</div><div className="figure">{counts?.staff ?? "–"}</div></div>
          <div className="card tile"><div className="small muted">Registered tills</div><div className="figure">{counts?.tills ?? "–"}</div></div>
          <div className="card tile"><div className="small muted">Logged actions, last 24 h</div><div className="figure">{counts?.events ?? "–"}</div></div>
        </div>
      )}
      {isLead && team && (() => {
        const tillName = (id: string | null) => (id ? team.tills.find((t) => t.id === id)?.name ?? null : null);
        const rows = team.staff.filter((s) => s.id !== state.staff.id).map((s) => ({ s, v: describe(team.presence.find((p) => p.staff_id === s.id), tillName) }))
          .sort((a, b) => Number(b.v.online) - Number(a.v.online));
        const on = rows.filter((r) => r.v.online).length;
        return (
          <div className="card">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h3>On shift now</h3>
              <Link to="/staff" className="small">All staff →</Link>
            </div>
            <p className="small muted" style={{ marginTop: 4 }}>{on === 0 ? "Nobody else is signed in right now." : `${on} of ${rows.length} signed in. Updates every 30 seconds.`}</p>
            <ul className="shift">
              {rows.map(({ s, v }) => (
                <li key={s.id} className={v.online ? "" : "off"}>
                  <span className="avatar">{s.full_name.split(" ").map((x) => x[0]).slice(0, 2).join("")}</span>
                  <div><b>{s.full_name}</b><div className="small muted">{s.role === "manager" ? "Manager" : "Budtender"} · {v.detail || v.label}</div></div>
                  <span className={`badge ${v.online ? "ok" : "off"}`}><span className={`dot ${v.online ? "on" : "idle"}`} />{v.label}</span>
                </li>
              ))}
            </ul>
          </div>
        );
      })()}

      <div className="card">
        <h3>Your access</h3>
        <ul className="muted" style={{ margin: "10px 0 0", paddingLeft: 18, display: "grid", gap: 6 }}>
          {state.staff.role === "owner" && <li>Everything across all shops, including staff rights and shop settings.</li>}
          {state.staff.role === "manager" && <li>Your shop's staff, tills and audit log. You can add budtenders and reset their PINs.</li>}
          {state.staff.role === "budtender" && <li>Member sign-ups and look-ups. Selling arrives with Checkout.</li>}
          <li>Member approvals: {state.canApproveMembers ? <b className="online">allowed</b> : "not allowed"}.</li>
          <li>This screen locks itself after 15 quiet minutes.</li>
        </ul>
      </div>
    </>
  );
}

import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { fmtDate, formatPhone, fullName, type Member } from "../lib/members";

interface Row extends Member { shops?: { name: string } | null }
interface Done { id: string; first_name: string; last_name: string; member_no: string; approved_at: string; approver: { full_name: string } | null }

export default function ApprovalsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Done[]>([]);

  useEffect(() => {
    if (!token) return;
    void (async () => {
      const { data, error: err } = await supabase.from("members").select("*, shops:home_shop_id(name)").eq("status", "pending").order("created_at");
      if (err) setError(friendlyError(err));
      setRows((data ?? []) as Row[]);
      const r = await supabase.from("members").select("id,first_name,last_name,member_no,approved_at,approver:approved_by(full_name)").not("approved_at", "is", null).order("approved_at", { ascending: false }).limit(20);
      setDone((r.data ?? []) as unknown as Done[]);
    })();
  }, [token]);

  return (
    <>
      <div>
        <div className="eyebrow">Members</div>
        <h1 style={{ marginTop: 8 }}>Approvals</h1>
        <p className="muted" style={{ marginTop: 6 }}>New sign-ups wait here. Open each one, compare the ID photo with the member's photo and the details, then approve or decline. Oldest first.</p>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {rows && rows.length === 0 && (
        <div className="card empty"><img src="/brand/kingfisher-mark-hd.webp" alt="" />All caught up. Nobody is waiting for approval.</div>
      )}
      <div className="grid approvals">
        {rows?.map((m) => (
          <Link key={m.id} to={`/members/${m.id}`} className="card approval">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <span className="avatar">{m.first_name[0]}{m.last_name[0]}</span>
              <span className="badge warn">Waiting since {fmtDate(m.created_at)}</span>
            </div>
            <h3>{fullName(m)}</h3>
            <div className="small muted mono">{m.member_no} · {formatPhone(m.phone)}</div>
            <div className="small muted">{m.shops?.name}</div>
            <span className="btn small primary" style={{ marginTop: 6 }}>Review</span>
          </Link>
        ))}
      </div>
      {done.length > 0 && (
        <div className="card table-wrap">
          <div className="card-head" style={{ marginBottom: 4 }}><div><h3>Recently approved</h3><p>The last {done.length} approvals and who made them</p></div></div>
          <table>
            <thead><tr><th>Member</th><th>Approved by</th><th>When</th></tr></thead>
            <tbody>
              {done.map((m) => (
                <tr key={m.id}><td><Link to={`/members/${m.id}`}><b>{m.first_name} {m.last_name}</b></Link><div className="small muted mono">{m.member_no}</div></td>
                  <td>{m.approver?.full_name ?? "–"}</td>
                  <td className="mono small">{new Date(m.approved_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

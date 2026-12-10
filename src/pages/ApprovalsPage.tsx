import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { fmtDate, formatPhone, fullName, type Member } from "../lib/members";

interface Row extends Member { shops?: { name: string } | null }

export default function ApprovalsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) return;
    void (async () => {
      const { data, error: err } = await supabase.from("members").select("*, shops:home_shop_id(name)").eq("status", "pending").order("created_at");
      if (err) setError(friendlyError(err));
      setRows((data ?? []) as Row[]);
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
    </>
  );
}

import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { fmtDate, formatPhone, fullName, STATUS_CLASS, STATUS_LABEL, type Member } from "../lib/members";
import Scanner from "../components/Scanner";

export default function MembersPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const canApprove = state.status === "ready" && state.canApproveMembers;
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Member[]>([]);
  const [recent, setRecent] = useState<Member[]>([]);
  const [pending, setPending] = useState(0);
  const [total, setTotal] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [searching, setSearching] = useState(false);
  const [scan, setScan] = useState(false);
  const seq = useRef(0);
  const openNext = useRef(false); // a scan or Enter opens the member if exactly one matches
  useEffect(() => () => { seq.current++; }, []); // leaving the page cancels any lookup still running

  useEffect(() => {
    if (!token) return;
    void (async () => {
      const [r, p, t] = await Promise.all([
        supabase.from("members").select("*").order("created_at", { ascending: false }).limit(12),
        supabase.from("members").select("id", { count: "exact", head: true }).eq("status", "pending"),
        supabase.from("members").select("id", { count: "exact", head: true }).eq("status", "active"),
      ]);
      if (r.error) setError(friendlyError(r.error));
      setRecent((r.data ?? []) as Member[]);
      setPending(p.count ?? 0);
      setTotal(t.count ?? 0);
    })();
  }, [token]);

  const search = useCallback(async (text: string, openSingle = false) => {
    const id = ++seq.current;
    if (openSingle) openNext.current = true;
    setError("");
    if (text.trim().length < 2) { setRows([]); setSearching(false); return; }
    setSearching(true);
    const { data, error: err } = await supabase.rpc("find_members", { p_query: text.trim() });
    if (id !== seq.current) return;
    setSearching(false);
    if (err) return setError(friendlyError(err));
    const list = (data ?? []) as Member[];
    setRows(list);
    if (openNext.current) { openNext.current = false; if (list.length === 1) nav(`/members/${list[0]!.id}`); }
  }, [nav]);

  useEffect(() => {
    const t = setTimeout(() => void search(q), 250);
    return () => clearTimeout(t);
  }, [q, search]);

  // The search box's own (debounced) lookup does the work; it just remembers to open the match.
  const onScan = useCallback((text: string) => { setScan(false); openNext.current = true; setQ(text); }, []);

  const list = q.trim().length >= 2 ? rows : recent;

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS Members</div>
          <h1 style={{ marginTop: 8 }}>Members</h1>
          <p className="muted" style={{ marginTop: 6 }}>Find a member by name, cell number, ID number, member number or their card's QR code.</p>
        </div>
        <Link className="btn ember" to="/members/new">+ New member</Link>
      </div>

      {canApprove && pending > 0 && (
        <Link to="/approvals" className="banner">
          <span className="banner-count mono">{pending}</span>
          <span><b>{pending === 1 ? "1 member is" : `${pending} members are`} waiting for approval.</b><br /><span className="small muted">Check their ID and photo, then approve.</span></span>
          <span className="banner-go">Review →</span>
        </Link>
      )}

      <div className="searchbar">
        <svg viewBox="0 0 24 24" aria-hidden><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input className="input" type="search" placeholder="Name, cell, ID number or member number" value={q} autoFocus
          onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void search(q, true); }} aria-label="Find a member" />
        <button className="btn primary" onClick={() => setScan(true)}>
          <svg viewBox="0 0 24 24" aria-hidden className="ico"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3M7 12h10" /></svg>
          Scan card
        </button>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <div className="card table-wrap">
        <div className="row" style={{ justifyContent: "space-between", marginBottom: 8 }}>
          <h3>{q.trim().length >= 2 ? (searching ? "Searching…" : `${rows.length} found`) : "Recently signed up"}</h3>
          {total !== null && <span className="small muted mono">{total} active members</span>}
        </div>
        {list.length === 0 ? (
          <div className="empty">
            <img src="/brand/kingfisher-mark-hd.webp" alt="" />
            {q.trim().length >= 2 ? <>No member matches “{q}”. <Link to="/members/new">Sign them up</Link>.</> : "No members yet. Sign up your first member."}
          </div>
        ) : (
          <table className="clickable">
            <thead><tr><th>Member</th><th>Member no.</th><th>Cell</th><th>Status</th><th>Joined</th></tr></thead>
            <tbody>
              {list.map((m) => (
                <tr key={m.id} onClick={() => nav(`/members/${m.id}`)} tabIndex={0} onKeyDown={(e) => { if (e.key === "Enter") nav(`/members/${m.id}`); }}>
                  <td><div className="row"><span className="avatar">{m.first_name[0]}{m.last_name[0]}</span><b>{fullName(m)}</b></div></td>
                  <td className="mono">{m.member_no}</td>
                  <td className="mono muted">{formatPhone(m.phone)}</td>
                  <td><span className={`badge ${STATUS_CLASS[m.status]}`}>{STATUS_LABEL[m.status]}</span></td>
                  <td className="muted">{fmtDate(m.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {scan && <Scanner onResult={onScan} onClose={() => setScan(false)} />}
    </>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { money, useShopChoice } from "../lib/products";
import { METHOD_LABEL, SHOP_TZ, addDaysYmd, fmtTime, isYmd, shopDayStart, shopYmd, type PayMethod } from "../lib/checkout";

// Money > Reports: pull your own report. Pick dates and filters, see the sales, download a CSV.
// Read-only: it only reads the sales of the shop you choose, and the database limits that to your own business.
interface Row {
  id: string; sale_no: string; created_at: string; total_cents: number; status: "completed" | "voided"; staff_id: string;
  tills: { name: string } | null;
  members: { member_no: string; first_name: string; last_name: string } | null;
  sale_payments: { method: PayMethod; amount_cents: number }[];
  sale_lines: { product_id: string; name: string; qty: number; line_cents: number }[];
}
const csvCell = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export default function CustomReportPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const { shops, shopId, setShopId, canSwitch } = useShopChoice();
  const tz = shops.find((s) => s.id === shopId)?.timezone ?? SHOP_TZ;
  const today = shopYmd();
  const [from, setFrom] = useState(() => addDaysYmd(today, -6));
  const [to, setTo] = useState(today);
  const [staffId, setStaffId] = useState("");
  const [method, setMethod] = useState("");
  const [productId, setProductId] = useState("");
  const [memberQ, setMemberQ] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const gen = useRef(0);

  const load = useCallback(async () => {
    const mine = ++gen.current;
    if (!shopId || !isYmd(from) || !isYmd(to) || to < from) { setRows([]); return; }
    if (addDaysYmd(from, 92) < to) { setError("Choose a period of up to 3 months."); return; }
    setLoading(true); setError("");
    const a = shopDayStart(from, tz).toISOString(), b = shopDayStart(addDaysYmd(to, 1), tz).toISOString();
    const all: Row[] = [];
    let err: unknown = null;
    for (let page = 0; page < 50; page++) {
      const r = await supabase.from("sales")
        .select("id,sale_no,created_at,total_cents,status,staff_id,tills(name),members(member_no,first_name,last_name),sale_payments(method,amount_cents),sale_lines(product_id,name,qty,line_cents)")
        .eq("shop_id", shopId).gte("created_at", a).lt("created_at", b).order("created_at", { ascending: false }).range(page * 1000, page * 1000 + 999);
      if (r.error) { err = r.error; break; }
      all.push(...((r.data ?? []) as unknown as Row[]));
      if ((r.data ?? []).length < 1000) break;
    }
    const st = await supabase.from("staff").select("id,full_name");
    if (mine !== gen.current) return;
    setLoading(false);
    if (err) setError(friendlyError(err));
    setRows(all);
    setNames(Object.fromEntries(((st.data ?? []) as { id: string; full_name: string }[]).map((x) => [x.id, x.full_name])));
  }, [shopId, from, to, tz]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const products = useMemo(() => {
    const m = new Map<string, string>();
    rows.forEach((r) => r.sale_lines.forEach((l) => m.set(l.product_id, l.name)));
    return [...m.entries()].sort((x, y) => x[1].localeCompare(y[1]));
  }, [rows]);
  const staff = useMemo(() => [...new Set(rows.map((r) => r.staff_id))].map((id) => [id, names[id] ?? "Unknown"] as const).sort((x, y) => x[1].localeCompare(y[1])), [rows, names]);

  const shown = useMemo(() => {
    const q = memberQ.trim().toLowerCase();
    return rows.filter((r) =>
      (!staffId || r.staff_id === staffId) &&
      (!method || r.sale_payments.some((p) => p.method === method)) &&
      (!productId || r.sale_lines.some((l) => l.product_id === productId)) &&
      (!q || (r.members && `${r.members.first_name} ${r.members.last_name} ${r.members.member_no}`.toLowerCase().includes(q))));
  }, [rows, staffId, method, productId, memberQ]);
  const done = shown.filter((r) => r.status === "completed");
  const total = done.reduce((s, r) => s + Number(r.total_cents), 0);

  const payText = (r: Row) => [...new Set(r.sale_payments.map((p) => METHOD_LABEL[p.method] ?? p.method))].join(" + ");
  function download() {
    const head = ["Date", "Time", "Sale", "Status", "Member no", "Member", "Budtender", "Till", "Paid by", "Items", "Total (R)"];
    const lines = shown.map((r) => [
      new Date(r.created_at).toLocaleDateString("en-ZA", { timeZone: tz }), fmtTime(r.created_at), r.sale_no, r.status,
      r.members?.member_no ?? "", r.members ? `${r.members.first_name} ${r.members.last_name}` : "", names[r.staff_id] ?? "", r.tills?.name ?? "", payText(r),
      r.sale_lines.map((l) => `${l.name} x${l.qty}`).join("; "), (Number(r.total_cents) / 100).toFixed(2),
    ]);
    const csv = [head, ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n");
    const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = `sales-${from}-to-${to}.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <div className="crumb">CannaPOS HQ <b>/ <Link to="/reports">Reports</Link> / Custom report</b></div>
          <h1 style={{ marginTop: 6 }}>Custom report</h1>
          <p className="muted" style={{ marginTop: 6 }}>Pick the dates and filters you want, then download the result as a CSV for Excel.</p>
        </div>
        {canSwitch && (
          <select className="input" style={{ width: "auto", minHeight: 44 }} value={shopId} onChange={(e) => setShopId(e.target.value)} aria-label="Shop">
            {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        )}
      </div>

      <div className="card">
        <div className="row" style={{ flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="field"><label htmlFor="cr-from">From</label><input id="cr-from" className="input" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} /></div>
          <div className="field"><label htmlFor="cr-to">To</label><input id="cr-to" className="input" type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} /></div>
          <div className="field"><label htmlFor="cr-staff">Budtender</label>
            <select id="cr-staff" className="input" value={staffId} onChange={(e) => setStaffId(e.target.value)}><option value="">Everyone</option>{staff.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
          <div className="field"><label htmlFor="cr-method">Payment type</label>
            <select id="cr-method" className="input" value={method} onChange={(e) => setMethod(e.target.value)}><option value="">All</option>{(["cash", "card", "account", "points"] as const).map((m) => <option key={m} value={m}>{METHOD_LABEL[m] ?? m}</option>)}</select></div>
          <div className="field"><label htmlFor="cr-prod">Product</label>
            <select id="cr-prod" className="input" value={productId} onChange={(e) => setProductId(e.target.value)}><option value="">All products</option>{products.map(([id, n]) => <option key={id} value={id}>{n}</option>)}</select></div>
          <div className="field"><label htmlFor="cr-mem">Member</label><input id="cr-mem" className="input" placeholder="Name or number" value={memberQ} onChange={(e) => setMemberQ(e.target.value)} /></div>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <div className="grid tiles">
        <div className="card tile"><div className="small muted">Sales</div><div className="figure">{done.length}</div></div>
        <div className="card tile"><div className="small muted">Total</div><div className="figure">{money(total)}</div></div>
        <div className="card tile"><div className="small muted">Voided</div><div className="figure">{shown.length - done.length}</div></div>
      </div>

      <div className="card table-wrap">
        <div className="card-head" style={{ marginBottom: 4 }}>
          <div><h3>Sales in this report</h3><p>{loading ? "Loading…" : `${shown.length} ${shown.length === 1 ? "sale" : "sales"}`}</p></div>
          <button className="btn" disabled={shown.length === 0} onClick={download}>Download CSV</button>
        </div>
        {shown.length === 0 ? <div className="empty">{loading ? "Loading…" : "No sales match these filters."}</div> : (
          <table>
            <thead><tr><th>Time</th><th>Sale</th><th>Member</th><th>Budtender</th><th>Till</th><th>Paid by</th><th className="num">Total</th></tr></thead>
            <tbody>
              {shown.slice(0, 500).map((r) => (
                <tr key={r.id}>
                  <td className="mono muted">{new Date(r.created_at).toLocaleDateString("en-ZA", { timeZone: tz, day: "numeric", month: "short" })} {fmtTime(r.created_at)}</td>
                  <td className="mono">{r.sale_no}{r.status === "voided" && <span className="badge danger" style={{ marginLeft: 6 }}>Voided</span>}</td>
                  <td>{r.members ? `${r.members.first_name} ${r.members.last_name}` : "–"}</td>
                  <td>{names[r.staff_id] ?? "–"}</td>
                  <td>{r.tills?.name ?? "–"}</td>
                  <td className="small">{payText(r) || "–"}</td>
                  <td className="mono"><b>{money(Number(r.total_cents))}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {shown.length > 500 && <p className="small muted">Showing the first 500 here. The CSV has all {shown.length}.</p>}
      </div>
    </>
  );
}

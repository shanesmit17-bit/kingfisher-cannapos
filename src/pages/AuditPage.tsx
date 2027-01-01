import { useEffect, useMemo, useState } from "react";
import { supabase, friendlyError, type Staff } from "../lib/supabase";
import { describeEntry, productIdsOf, type AuditEntry } from "../lib/audit";

type Entry = AuditEntry & { actor_staff_id: string | null; shop_id: string | null };

export default function AuditPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [shopNames, setShopNames] = useState<Record<string, string>>({});
  const [products, setProducts] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    Promise.all([
      supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(300),
      supabase.from("staff").select("id,full_name,staff_code"),
      supabase.from("shops").select("id,name"),
    ]).then(async ([a, s, sh]) => {
      if (a.error) setLoadError(friendlyError(a.error));
      const list = (a.data ?? []) as Entry[];
      setEntries(list);
      setStaff((s.data ?? []) as Staff[]);
      setShopNames(Object.fromEntries(((sh.data ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name])));
      const ids = productIdsOf(list);
      if (ids.length) {
        const { data: p } = await supabase.from("products").select("id,name").in("id", ids.slice(0, 200));
        setProducts(Object.fromEntries(((p ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name])));
      }
      setLoading(false);
    });
  }, []);

  const who = (id: string | null) => staff.find((s) => s.id === id)?.full_name ?? (id ? "Unknown" : "System");
  // Payroll entries name the person they were about, like whose payslips were opened.
  const about = (e: Entry) => (/^(PAY|LEAVE_)/.test(e.action) && e.record_id !== e.actor_staff_id && staff.find((s) => s.id === e.record_id)?.full_name) || "";
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? entries.filter((e) => `${describeEntry(e, products).text} ${about(e)} ${describeEntry(e, products).changes.join(" ")} ${who(e.actor_staff_id)} ${e.shop_id ? shopNames[e.shop_id] ?? "" : ""}`.toLowerCase().includes(q)) : entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, staff, filter, products, shopNames]);

  return (
    <>
      <div>
        <div className="eyebrow">Security</div>
        <h1 style={{ marginTop: 8 }}>Audit log</h1>
        <p className="muted" style={{ marginTop: 6 }}>Every change, who made it and when. Nobody can edit or delete this list, the owner included.</p>
      </div>
      <input className="input" placeholder="Search by person or action…" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Search the audit log" style={{ maxWidth: 420 }} />
      <div className="card table-wrap">
        <table>
          <thead><tr><th>When</th><th>Who</th><th>Shop</th><th>What happened</th></tr></thead>
          <tbody>
            {loading && <tr><td colSpan={4} className="empty">Loading…</td></tr>}
            {!loading && !loadError && shown.length === 0 && <tr><td colSpan={4} className="empty">{filter ? "Nothing matches in the latest 300 entries." : "Nothing logged yet."}</td></tr>}
            {loadError && <tr><td colSpan={4}><div className="error">The audit log couldn't load: {loadError}. Refresh to try again.</div></td></tr>}
            {shown.map((e) => (
              <tr key={e.id}>
                <td className="mono small" style={{ whiteSpace: "nowrap" }}>{new Date(e.created_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "medium" })}</td>
                <td style={{ whiteSpace: "nowrap" }}>{who(e.actor_staff_id)}</td>
                <td className="muted" style={{ whiteSpace: "nowrap" }}>{e.shop_id ? shopNames[e.shop_id] ?? "" : "–"}</td>
                <td>{describeEntry(e, products).text}{about(e) && `: ${about(e)}`}{describeEntry(e, products).changes.map((c) => <small key={c} className="muted" style={{ display: "block" }}>{c}</small>)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

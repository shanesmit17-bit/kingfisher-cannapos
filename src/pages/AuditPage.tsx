import { useEffect, useMemo, useState } from "react";
import { supabase, friendlyError, type Staff } from "../lib/supabase";

interface Entry { id: number; created_at: string; action: string; table_name: string | null; actor_staff_id: string | null; record_id: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null }

const TABLE_NAME: Record<string, string> = { staff: "Staff", staff_rights: "Staff right", tills: "Till", shops: "Shop", organisations: "Business", members: "Member", member_identity: "Member ID record", member_consents: "Privacy consent", categories: "Category", suppliers: "Supplier", products: "Product", product_codes: "Product code", stock_batches: "Stock batch" };

function describe(e: Entry): string {
  const row = e.after ?? e.before ?? {};
  const name = (row.full_name ?? row.name ?? "") as string;
  switch (e.action) {
    case "PIN_SIGN_IN":
    case "PIN_ACCEPTED": return "PIN accepted on till";
    case "PIN_FAILED": return "Wrong PIN entered";
    case "PIN_RESET": return "PIN reset";
    case "INSERT":
      if (e.table_name === "staff_rights") return "Granted the right to approve members";
      return `Added ${TABLE_NAME[e.table_name ?? ""]?.toLowerCase() ?? "record"}${name ? `: ${name}` : ""}`;
    case "UPDATE": {
      if (e.table_name === "staff_rights" && e.after?.revoked_at) return "Removed the right to approve members";
      if (e.table_name === "tills" && e.after?.revoked_at && !e.before?.revoked_at) return `Removed till: ${name}`;
      if (e.table_name === "tills" && e.after?.last_seen_at !== e.before?.last_seen_at) return `Till used: ${name}`;
      const changed = Object.keys(e.after ?? {}).filter((k) => JSON.stringify(e.after?.[k]) !== JSON.stringify(e.before?.[k]));
      return `Changed ${TABLE_NAME[e.table_name ?? ""]?.toLowerCase() ?? "record"}${name ? ` ${name}` : ""}: ${changed.join(", ") || "no visible fields"}`;
    }
    case "DELETE": return `Deleted ${e.table_name}`;
    default: return e.action;
  }
}

export default function AuditPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [staff, setStaff] = useState<Staff[]>([]);
  const [filter, setFilter] = useState("");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  useEffect(() => {
    Promise.all([
      supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(300),
      supabase.from("staff").select("id,full_name,staff_code"),
    ]).then(([a, s]) => {
      if (a.error) setLoadError(friendlyError(a.error));
      setEntries((a.data ?? []) as Entry[]);
      setStaff((s.data ?? []) as Staff[]);
      setLoading(false);
    });
  }, []);

  const who = (id: string | null) => staff.find((s) => s.id === id)?.full_name ?? (id ? "Unknown" : "System");
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? entries.filter((e) => `${describe(e)} ${who(e.actor_staff_id)}`.toLowerCase().includes(q)) : entries;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, staff, filter]);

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
          <thead><tr><th>When</th><th>Who</th><th>What happened</th></tr></thead>
          <tbody>
            {loading && <tr><td colSpan={3} className="empty">Loading…</td></tr>}
            {!loading && !loadError && shown.length === 0 && <tr><td colSpan={3} className="empty">{filter ? "Nothing matches in the latest 300 entries." : "Nothing logged yet."}</td></tr>}
            {loadError && <tr><td colSpan={3}><div className="error">The audit log couldn't load: {loadError}. Refresh to try again.</div></td></tr>}
            {shown.map((e) => (
              <tr key={e.id}>
                <td className="mono small" style={{ whiteSpace: "nowrap" }}>{new Date(e.created_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "medium" })}</td>
                <td style={{ whiteSpace: "nowrap" }}>{who(e.actor_staff_id)}</td>
                <td>{describe(e)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

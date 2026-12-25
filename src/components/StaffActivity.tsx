import { useEffect, useState } from "react";
import { supabase, friendlyError } from "../lib/supabase";
import { describeEntry, productIdsOf, type AuditEntry } from "../lib/audit";

// One person's activity on the system (from the audit log). Managers and owners only; the database checks it too.
export default function StaffActivity({ staffId, name, onClose }: { staffId: string; name: string; onClose: () => void }) {
  const [rows, setRows] = useState<AuditEntry[] | null>(null);
  const [products, setProducts] = useState<Record<string, string>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    void (async () => {
      const { data, error: err } = await supabase.rpc("staff_activity", { p_staff_id: staffId, p_limit: 150 });
      if (!live) return;
      if (err) { setError(friendlyError(err)); setRows([]); return; }
      const list = ((data ?? []) as (AuditEntry & { shop_name: string | null })[]);
      setRows(list);
      const ids = productIdsOf(list);
      if (ids.length) {
        const { data: p } = await supabase.from("products").select("id,name").in("id", ids);
        if (live) setProducts(Object.fromEntries(((p ?? []) as { id: string; name: string }[]).map((x) => [x.id, x.name])));
      }
    })();
    return () => { live = false; };
  }, [staffId]);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={`Activity of ${name}`}>
      <div className="modal-card form" style={{ maxWidth: 720 }}>
        <div className="row-between"><div><div className="eyebrow">Activity</div><h3 style={{ marginTop: 6 }}>{name}</h3></div><button type="button" className="btn small ghost" onClick={onClose}>Close</button></div>
        {error && <div className="error" role="alert">{error}</div>}
        {rows === null ? <p className="muted">Loading…</p> : rows.length === 0 && !error ? <p className="muted">Nothing recorded for this person yet.</p> : (
          <ul className="feed" style={{ maxHeight: 460, overflow: "auto" }}>
            {rows.map((e) => {
              const d = describeEntry(e, products);
              return (
                <li key={e.id} style={{ gridTemplateColumns: "1fr" }}>
                  <div><b>{d.text}</b>{d.changes.map((c) => <small key={c} style={{ display: "block" }}>{c}</small>)}
                    <small>{new Date(e.created_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}{(e as { shop_name?: string | null }).shop_name ? ` · ${(e as { shop_name?: string | null }).shop_name}` : ""}</small></div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

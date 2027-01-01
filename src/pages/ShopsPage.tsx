import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase, friendlyError, type Shop } from "../lib/supabase";

interface Counts { staff: Record<string, number>; tills: Record<string, number> }

export default function ShopsPage() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [counts, setCounts] = useState<Counts>({ staff: {}, tills: {} });
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setError("");
    const [sh, st, ti] = await Promise.all([
      supabase.from("shops").select("*").order("name"),
      supabase.from("staff").select("shop_id").eq("active", true),
      supabase.from("tills").select("shop_id").is("revoked_at", null),
    ]);
    setLoading(false);
    const err = sh.error ?? st.error ?? ti.error;
    if (err) setError(friendlyError(err));
    const tally = (rows: { shop_id: string | null }[] | null) =>
      (rows ?? []).reduce<Record<string, number>>((m, r) => { if (r.shop_id) m[r.shop_id] = (m[r.shop_id] ?? 0) + 1; return m; }, {});
    setShops((sh.data ?? []) as Shop[]);
    setCounts({ staff: tally(st.data), tills: tally(ti.data) });
  }, []);
  useEffect(() => { void load(); }, [load]);

  const open = shops.filter((s) => !s.archived_at);
  const archived = shops.filter((s) => s.archived_at);

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">Business</div>
          <h1 style={{ marginTop: 8 }}>Shops</h1>
          <p className="muted" style={{ marginTop: 6 }}>Each shop's details, team, tills and performance in one place.</p>
        </div>
        <Link to="/shops/new" className="btn ember">+ Add shop</Link>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {loading && <div className="card empty">Loading shops…</div>}

      <div className="grid shop-grid">
        {open.map((s) => <ShopCard key={s.id} s={s} staff={counts.staff[s.id] ?? 0} tills={counts.tills[s.id] ?? 0} />)}
      </div>

      {archived.length > 0 && (
        <div>
          <button className="btn ghost small" onClick={() => setShowArchived((v) => !v)} aria-expanded={showArchived}>
            {showArchived ? "Hide" : "Show"} archived shops ({archived.length})
          </button>
          {showArchived && (
            <div className="grid shop-grid" style={{ marginTop: 12 }}>
              {archived.map((s) => <ShopCard key={s.id} s={s} staff={0} tills={0} />)}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function ShopCard({ s, staff, tills }: { s: Shop; staff: number; tills: number }) {
  const socials = [s.facebook && "Facebook", s.instagram && "Instagram", s.tiktok && "TikTok", s.whatsapp && "WhatsApp"].filter(Boolean);
  return (
    <Link to={`/shops/${s.id}`} className={`card shop-card${s.archived_at ? " archived" : ""}`}>
      <div className="row-between">
        <h3>{s.name}</h3>
        <span className="badge mono">{s.code}</span>
      </div>
      <div className="small muted">{s.address || "No address yet"}</div>
      <div className="shop-meta">
        {s.archived_at ? <span className="badge off">Archived</span> : (
          <>
            <span><b className="mono">{staff}</b> staff</span>
            <span><b className="mono">{tills}</b> {tills === 1 ? "till" : "tills"}</span>
            <span className={`badge ${s.vat_number ? "ok" : "warn"}`}>{s.vat_number ? "VAT set" : "No VAT number"}</span>
          </>
        )}
      </div>
      {(s.phone || socials.length > 0) && <div className="small muted">{[s.phone, ...socials].filter(Boolean).join(" · ")}</div>}
      <span className="shop-open">Open shop →</span>
    </Link>
  );
}

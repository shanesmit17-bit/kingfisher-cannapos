import { Link } from "react-router-dom";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../lib/auth";
import { forgetTill, getTill, saveTill } from "../lib/device";
import { supabase, friendlyError, type Shop } from "../lib/supabase";

interface Till { id: string; shop_id: string; name: string; registered_at: string; last_seen_at: string | null; revoked_at: string | null }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" }) : "Never");

export default function TillsPage() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const token = state.status === "ready" ? state.session.access_token : "";
  const [tills, setTills] = useState<Till[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [name, setName] = useState("Till 01");
  const [shopId, setShopId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [thisTill, setThisTill] = useState(getTill());

  const load = useCallback(async () => {
    const [t, s] = await Promise.all([
      supabase.from("tills").select("*").order("registered_at"),
      supabase.from("shops").select("*").is("archived_at", null).order("name"),
    ]);
    if (t.error || s.error) setError(friendlyError(t.error ?? s.error));
    const tillRows = (t.data ?? []) as Till[];
    setTills(tillRows);
    // This device's till was removed elsewhere: forget the registration here too.
    const mine = getTill();
    if (mine && tillRows.some((x) => x.id === mine.tillId && x.revoked_at)) { forgetTill(); setThisTill(null); }
    const list = (s.data ?? []) as Shop[];
    setShops(list);
    setShopId((cur) => cur || me?.shop_id || list[0]?.id || "");
  }, [me?.shop_id]);

  // Reload whenever the sign-in token changes (e.g. right after a page refresh finishes restoring the session).
  useEffect(() => { if (token) void load(); }, [load, token]);

  async function register(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { data, error: err } = await supabase.rpc("register_till", { p_shop_id: shopId, p_name: name }).single<{ till_id: string; till_secret: string }>();
    setBusy(false);
    if (err || !data) return setError(friendlyError(err));
    const reg = { tillId: data.till_id, tillSecret: data.till_secret, tillName: name.trim(), shopId, shopName: shops.find((s) => s.id === shopId)?.name ?? "" };
    saveTill(reg);
    setThisTill(reg);
    await load();
  }

  async function revoke(t: Till) {
    const { error: err } = await supabase.rpc("revoke_till", { p_till_id: t.id });
    if (err) return setError(friendlyError(err));
    if (thisTill?.tillId === t.id) { forgetTill(); setThisTill(null); }
    await load();
  }

  const shopName = (id: string) => shops.find((s) => s.id === id)?.name ?? "–";

  return (
    <>
      <div>
        <div className="eyebrow">Devices</div>
        <h1 style={{ marginTop: 8 }}>Tills</h1>
        <p className="muted" style={{ marginTop: 6 }}>Budtenders can only sign in on a registered till. Lost a tablet? Remove it here and it stops working at once.</p>
      </div>

      <div className="card">
        <h3>This device</h3>
        {thisTill ? (
          <p style={{ marginTop: 10 }}>Registered as <b>{thisTill.tillName}</b> at <b>{thisTill.shopName}</b>. Sign out and budtenders can open it with their PIN.</p>
        ) : (
          <form className="form" style={{ marginTop: 16 }} onSubmit={register}>
            <div className="form-row">
              <div className="field"><label htmlFor="tn">Till name</label><input id="tn" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></div>
              <div className="field"><label htmlFor="ts">Shop</label>
                <select id="ts" className="input" value={shopId} onChange={(e) => setShopId(e.target.value)} disabled={me?.role !== "owner"}>
                  {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select></div>
              <div><button className="btn primary block" disabled={busy || !shopId}>Register this device as a till</button></div>
            </div>
            {shops.length === 0 && <p className="small muted">No shops found yet.{me?.role === "owner" ? " Add one under Shops first." : " Ask the owner to add your shop."}</p>}
            <div style={{ display: "none" }}>
            </div>
          </form>
        )}
        {error && <div className="error" style={{ marginTop: 14 }} role="alert">{error}</div>}
      </div>

      <div className="card table-wrap">
        <table>
          <thead><tr><th>Till</th><th>Shop</th><th>Registered</th><th>Last sign-in</th><th>Status</th><th /></tr></thead>
          <tbody>
            {tills.length === 0 && <tr><td colSpan={6} className="empty">No tills yet. Register the counter tablet above.</td></tr>}
            {tills.map((t) => (
              <tr key={t.id}>
                <td style={{ fontWeight: 600 }}>{t.name}{thisTill?.tillId === t.id && <span className="badge ok" style={{ marginLeft: 8 }}>This device</span>}</td>
                <td className="muted">{shopName(t.shop_id)}</td>
                <td className="muted">{when(t.registered_at)}</td>
                <td className="muted">{when(t.last_seen_at)}</td>
                <td>{t.revoked_at ? <span className="badge off">Removed</span> : <span className="badge ok">Active</span>}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>{!t.revoked_at && <><Link className="btn small" to={`/tills/${t.id}/hardware`}>Hardware</Link>{" "}<button className="btn small danger" onClick={() => void revoke(t)}>Remove</button></>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

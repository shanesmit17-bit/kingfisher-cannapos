import { Link } from "react-router-dom";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { useAuth } from "../lib/auth";
import { forgetTill, getTill, saveTill } from "../lib/device";
import { unsentWarning, useOutbox } from "../lib/offline";
import { ownSale } from "../lib/outboxRules";
import { supabase, friendlyError, type Shop } from "../lib/supabase";

interface Till { id: string; shop_id: string; name: string; registered_at: string; last_seen_at: string | null; revoked_at: string | null; paired_at: string | null }

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" }) : "Never");

export default function TillsPage() {
  const { state } = useAuth();
  const me = state.status === "ready" ? state.staff : null;
  const isOwner = me?.role === "owner";
  const token = state.status === "ready" ? state.session.access_token : "";
  const [tills, setTills] = useState<Till[]>([]);
  const [shops, setShops] = useState<Shop[]>([]);
  const [name, setName] = useState("Till 01");
  const [shopId, setShopId] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [thisTill, setThisTill] = useState(getTill());
  const [showRemoved, setShowRemoved] = useState(false);
  const [edit, setEdit] = useState<{ id: string; name: string; shopId: string } | null>(null);

  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    const before = getTill();
    const [t, s] = await Promise.all([
      supabase.from("tills").select("*").order("registered_at"),
      supabase.from("shops").select("*").is("archived_at", null).order("name"),
    ]);
    if (seq !== loadSeq.current) return; // a newer load (after a pair/unpair/edit) has started: drop this older answer
    if (t.error || s.error) setError(friendlyError(t.error ?? s.error));
    const tillRows = (t.data ?? []) as Till[];
    setTills(tillRows);
    // This device's till was removed or unpaired elsewhere: forget the registration here too. (Deleted tills are caught on start-up.)
    // Only if the registration didn't change while the list loaded (e.g. paired in another tab).
    const mine = getTill();
    if (mine && before && mine.tillId === before.tillId && mine.tillSecret === before.tillSecret
      && tillRows.some((x) => x.id === mine.tillId && (x.revoked_at || x.paired_at === null))) { forgetTill(); setThisTill(null); }
    const list = (s.data ?? []) as Shop[];
    setShops(list);
    setShopId((cur) => (list.some((x) => x.id === cur) ? cur : me?.shop_id || list[0]?.id || ""));
  }, [me?.shop_id]);

  // Reload whenever the sign-in token changes (e.g. right after a page refresh finishes restoring the session).
  useEffect(() => { if (token) void load(); }, [load, token]);

  const outbox = useOutbox();

  /** Runs one change, shows any error, then reloads the list. */
  async function run(fn: () => PromiseLike<{ error: unknown }>, done?: string): Promise<boolean> {
    setBusy(true); setError(""); setNote("");
    const { error: err } = await fn();
    setBusy(false);
    if (err) { setError(friendlyError(err)); return false; }
    if (done) setNote(done);
    await load();
    return true;
  }

  /** True (and says why) when this device still holds offline sales, so it mustn't leave its till yet. */
  async function holdsUnsent(tillId: string | undefined): Promise<boolean> {
    const unsent = tillId ? await unsentWarning(tillId) : null;
    if (unsent) { setNote(""); setError(unsent); }
    return Boolean(unsent);
  }

  const shopName = (id: string) => shops.find((s) => s.id === id)?.name ?? "–";
  const remember = (t: { id: string; name: string; shop_id: string }, secret: string) => {
    const reg = { tillId: t.id, tillSecret: secret, tillName: t.name, shopId: t.shop_id, shopName: shopName(t.shop_id) };
    saveTill(reg);
    setThisTill(reg);
  };

  async function registerHere(e: FormEvent) {
    e.preventDefault();
    if (getTill()) { await addOnly(); return; } // already a till: Enter adds an unpaired till, never re-pairs this device
    setBusy(true); setError(""); setNote("");
    loadSeq.current++; // any list still loading is now out of date
    const { data, error: err } = await supabase.rpc("register_till", { p_shop_id: shopId, p_name: name }).single<{ till_id: string; till_secret: string }>();
    setBusy(false);
    if (err || !data) return setError(friendlyError(err));
    remember({ id: data.till_id, name: name.trim(), shop_id: shopId }, data.till_secret);
    setNote(`This device is now ${name.trim()}.`);
    await load();
  }

  async function addOnly() {
    if (!name.trim() || !shopId) return;
    await run(() => supabase.rpc("add_till", { p_shop_id: shopId, p_name: name }), `${name.trim()} added. Open CannaPOS on the till device, sign in and tap "Pair this device" next to it.`);
  }

  async function pairHere(t: Till) {
    const cur = getTill()?.tillId;
    if (cur !== t.id && await holdsUnsent(cur)) return;
    if (t.paired_at && !confirm(`${t.name} is already paired to another device. Pair it to this device instead? The other device stops working as a till.`)) return;
    setBusy(true); setError(""); setNote("");
    loadSeq.current++;
    const { data, error: err } = await supabase.rpc("pair_till", { p_till_id: t.id });
    setBusy(false);
    if (err || typeof data !== "string") return setError(friendlyError(err));
    remember(t, data);
    setNote(`This device is now ${t.name}.`);
    await load();
  }

  async function unpair(t: Till) {
    if (await holdsUnsent(getTill()?.tillId === t.id ? t.id : undefined)) return;
    if (!confirm(`Unpair the device from ${t.name}? It goes back to a normal sign-in screen. The till stays in the list so you can pair a new device.`)) return;
    if (await run(() => supabase.rpc("unpair_till", { p_till_id: t.id }), `${t.name} unpaired.`) && thisTill?.tillId === t.id) { forgetTill(); setThisTill(null); }
  }

  async function remove(t: Till) {
    if (await holdsUnsent(getTill()?.tillId === t.id ? t.id : undefined)) return;
    if (!confirm(`Remove ${t.name}? Its device stops working as a till at once. Sales history is kept.`)) return;
    setBusy(true); setError(""); setNote("");
    const { data, error: err } = await supabase.rpc("delete_till", { p_till_id: t.id });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    if (thisTill?.tillId === t.id) { forgetTill(); setThisTill(null); }
    setNote(data === "deleted" ? `${t.name} deleted.` : `${t.name} removed. It has been used, so it's kept under "Show removed" for your records.`);
    await load();
  }

  async function saveEdit(e: FormEvent) {
    e.preventDefault();
    if (!edit) return;
    const moved = tills.find((x) => x.id === edit.id)?.shop_id !== edit.shopId;
    if (moved && await holdsUnsent(getTill()?.tillId === edit.id ? edit.id : undefined)) return;
    const ok = await run(() => supabase.rpc("update_till", { p_till_id: edit.id, p_name: edit.name, p_shop_id: edit.shopId }), moved ? "Till moved. Pair a device to it again." : "Till saved.");
    if (!ok) return;
    const cur = getTill(); // re-read: the reload may have cleared it
    if (moved && cur?.tillId === edit.id) { forgetTill(); setThisTill(null); }
    else if (cur?.tillId === edit.id) {
      const reg = { ...cur, tillName: edit.name.trim(), shopId: edit.shopId, shopName: shopName(edit.shopId) };
      saveTill(reg); setThisTill(reg);
    }
    setEdit(null);
  }

  const own = outbox.filter((o) => !!me && ownSale(o, me));
  const left = own.filter((o) => o.tillId !== thisTill?.tillId).length;
  // Only the number is shown for these: another business's sales, and older ones whose till we can't look up.
  const foreign = outbox.filter((o) => o.orgId && me && !ownSale(o, me)).length;
  const unknown = outbox.length - own.length - foreign;
  const active = tills.filter((t) => !t.revoked_at);
  const removed = tills.filter((t) => t.revoked_at);
  const rows = showRemoved ? [...active, ...removed] : active;

  return (
    <>
      <div>
        <div className="eyebrow">Devices</div>
        <h1 style={{ marginTop: 8 }}>Tills</h1>
        <p className="muted" style={{ marginTop: 6 }}>Add, rename, pair and remove your tills. Budtenders can only sign in on a paired till. Lost a tablet? Unpair or remove it here and it stops working at once.</p>
      </div>

      <div className="card">
        <h3>This device</h3>
        {thisTill ? (
          <div style={{ marginTop: 10, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <p style={{ margin: 0, flex: 1 }}>Paired as <b>{thisTill.tillName}</b> at <b>{thisTill.shopName}</b>. Sign out and budtenders can open it with their PIN.</p>
            <button className="btn small" disabled={busy} onClick={() => { const t = tills.find((x) => x.id === thisTill.tillId); if (t) void unpair(t); else void holdsUnsent(thisTill.tillId).then((held) => { if (!held) { forgetTill(); setThisTill(null); } }); }}>Unpair this device</button>
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 10 }}>Not a till. Register it as a new till below, or tap <b>Pair this device</b> next to an existing till.</p>
        )}
        {left > 0 && <p className="notice" style={{ marginTop: 12 }}>{left} offline {left === 1 ? "sale is" : "sales are"} still stored on this device from an earlier till. {thisTill ? "Tap the waiting sales button at the top to send them." : "Pair the device to a till in the same shop, then send them from the button at the top."}</p>}
        {foreign > 0 && <p className="notice" style={{ marginTop: 12 }}>This device also holds {foreign} offline {foreign === 1 ? "sale" : "sales"} of another business. {foreign === 1 ? "It stays" : "They stay"} stored until the business that made {foreign === 1 ? "it" : "them"} signs in here.</p>}
        {unknown > 0 && <p className="notice" style={{ marginTop: 12 }}>This device holds {unknown} older offline {unknown === 1 ? "sale" : "sales"} and we can't tell which shop {unknown === 1 ? "it's" : "they're"} from. The person who made {unknown === 1 ? "it" : "them"}, the owner, or a manager of that shop can sign in here so the till can look it up.</p>}
      </div>

      <div className="card">
        <h3>Add a till</h3>
        <form className="form" style={{ marginTop: 16 }} onSubmit={registerHere}>
          <div className="form-row">
            <div className="field"><label htmlFor="tn">Till name</label><input id="tn" className="input" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} /></div>
            <div className="field"><label htmlFor="ts">Shop</label>
              <select id="ts" className="input" value={shopId} onChange={(e) => setShopId(e.target.value)} disabled={!isOwner}>
                {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select></div>
          </div>
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {!thisTill && <button className="btn primary" disabled={busy || !shopId}>Add and pair this device</button>}
            <button type="button" className={thisTill ? "btn primary" : "btn"} disabled={busy || !shopId || !name.trim()} onClick={() => void addOnly()}>Add till (pair a device later)</button>
          </div>
          {shops.length === 0 && <p className="small muted">No shops found yet.{isOwner ? " Add one under Shops first." : " Ask the owner to add your shop."}</p>}
        </form>
        {note && <p className="small" style={{ marginTop: 12 }} role="status">{note}</p>}
        {error && <div className="error" style={{ marginTop: 14 }} role="alert">{error}</div>}
      </div>

      <div className="card table-wrap">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 8 }}>
          <h3 style={{ margin: 0 }}>Your tills</h3>
          {removed.length > 0 && <label className="small"><input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.target.checked)} /> Show removed ({removed.length})</label>}
        </div>
        <table>
          <thead><tr><th>Till</th><th>Shop</th><th>Device</th><th>Last sign-in</th><th /></tr></thead>
          <tbody>
            {rows.length === 0 && <tr><td colSpan={5} className="empty">No tills yet. Add one above.</td></tr>}
            {rows.map((t) => edit?.id === t.id ? (
              <tr key={t.id}>
                <td colSpan={5}>
                  <form className="form-row" onSubmit={saveEdit} style={{ alignItems: "end" }}>
                    <div className="field"><label htmlFor={`en-${t.id}`}>Till name</label><input id={`en-${t.id}`} className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} required maxLength={60} autoFocus /></div>
                    <div className="field"><label htmlFor={`es-${t.id}`}>Shop</label>
                      <select id={`es-${t.id}`} className="input" value={edit.shopId} onChange={(e) => setEdit({ ...edit, shopId: e.target.value })} disabled={!isOwner}>
                        {shops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                      </select></div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button className="btn small primary" disabled={busy || !edit.name.trim()}>Save</button>
                      <button type="button" className="btn small" onClick={() => setEdit(null)}>Cancel</button>
                    </div>
                  </form>
                </td>
              </tr>
            ) : (
              <tr key={t.id}>
                <td style={{ fontWeight: 600 }}>{t.name}{thisTill?.tillId === t.id && <span className="badge ok" style={{ marginLeft: 8 }}>This device</span>}</td>
                <td className="muted">{shopName(t.shop_id)}</td>
                <td>{t.revoked_at ? <span className="badge off">Removed</span> : t.paired_at ? <span className="badge ok">Paired {when(t.paired_at)}</span> : <span className="badge warn">No device</span>}</td>
                <td className="muted">{when(t.last_seen_at)}</td>
                <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                  {t.revoked_at ? (
                    <button className="btn small" disabled={busy} onClick={() => void run(() => supabase.rpc("restore_till", { p_till_id: t.id }), `${t.name} restored. Pair a device to use it.`)}>Restore</button>
                  ) : (
                    <>
                      <button className="btn small" disabled={busy} onClick={() => setEdit({ id: t.id, name: t.name, shopId: t.shop_id })}>Edit</button>{" "}
                      {!thisTill && <><button className="btn small primary" disabled={busy} onClick={() => void pairHere(t)}>Pair this device</button>{" "}</>}
                      {t.paired_at && <><button className="btn small" disabled={busy} onClick={() => void unpair(t)}>Unpair</button>{" "}</>}
                      <Link className="btn small" to={`/tills/${t.id}/hardware`}>Hardware</Link>{" "}
                      <button className="btn small danger" disabled={busy} onClick={() => void remove(t)}>Remove</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

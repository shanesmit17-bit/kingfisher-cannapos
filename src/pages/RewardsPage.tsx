import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import Stat from "../components/Stat";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { money } from "../lib/products";
import { POINTS_KIND, rateText, type LoyaltySettings, type PointsKind } from "../lib/rewards";

// CannaPOS Rewards (Phase 2): the owner sets the rates; managers see what is owed and who collects.
interface Overview {
  settings: LoyaltySettings; can_edit: boolean;
  outstanding: number; outstanding_cents: number; members_with_points: number;
  earned_30d: number; redeemed_30d: number; redeemed_30d_cents: number;
  top: { id: string; member_no: string; name: string; balance: number; value_cents: number; last_visit_at: string | null }[];
  recent: { at: string; kind: PointsKind; points: number; member_no: string; name: string; ref: string | null; note: string | null }[];
}
const rands = (c: number) => (c / 100).toFixed(c % 100 ? 2 : 0);
const ago = (s: string) => {
  const m = Math.round((Date.now() - new Date(s).getTime()) / 60000);
  return m < 60 ? `${Math.max(m, 1)} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short" });
};

export default function RewardsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [o, setO] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ on: false, spend: "10", value: "0.10", min: "100", welcome: "0" });
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");

  const apply = (d: Overview) => {
    setO(d);
    const s = d.settings;
    setForm({ on: s.on, spend: rands(s.spend_cents), value: (s.point_cents / 100).toFixed(2), min: String(s.min_points), welcome: String(s.welcome_points) });
  };
  useEffect(() => {
    if (!token) return;
    void supabase.rpc("loyalty_overview").then(({ data, error: err }) => (err ? setError(friendlyError(err)) : apply(data as Overview)));
  }, [token]);

  const spendC = Math.round(parseFloat(form.spend) * 100), pointC = Math.round(parseFloat(form.value) * 100);
  const valid = spendC >= 100 && pointC >= 1 && pointC * 2 <= spendC;
  const example = valid ? Math.floor(50000 / spendC) : 0;
  async function save() {
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("set_loyalty", { p_on: form.on, p_spend_cents: spendC, p_point_cents: pointC, p_min_points: parseInt(form.min, 10) || 0, p_welcome_points: parseInt(form.welcome, 10) || 0 });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    apply(data as Overview);
    setToast(form.on ? "Rewards saved. Members earn from their next sale. ★" : "Saved. Rewards are off."); setTimeout(() => setToast(""), 3500);
  }
  const s = o?.settings;
  const edit = !!o?.can_edit;

  return (
    <>
      <div className="ph">
        <div><h1>CannaPOS Rewards</h1><p>{s ? (s.on ? rateText(s) : "Switched off. Members keep the points they have.") : "Loading…"}</p></div>
        {s && <span className={`pill ${s.on ? "ok" : ""}`}>{s.on ? "● Live" : "Off"}</span>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <div className="stats">
        <Stat tone="" icon="star" label="Points owed to members" to="/members" value={o ? money(o.outstanding_cents) : "–"} note={o ? <><b>{o.outstanding.toLocaleString("en-ZA")}</b>points not used yet</> : null} />
        <Stat tone="dark" icon="members" label="Members collecting" to="/members" value={o ? o.members_with_points.toLocaleString("en-ZA") : "–"} note={<>with points to spend</>} />
        <Stat tone="green" icon="arrowup" label="Earned, 30 days" to="/reports" value={o ? o.earned_30d.toLocaleString("en-ZA") : "–"} note={<>points given out</>} />
        <Stat tone="ember" icon="cash" label="Paid with points, 30 days" to="/sales?method=points" value={o ? money(o.redeemed_30d_cents) : "–"} note={o ? <><b>{o.redeemed_30d.toLocaleString("en-ZA")}</b>points used</> : null} />
      </div>

      <div className="split2">
        <div className="inv-card rw-set">
          <div className="inv-top"><h3>How members earn</h3>{!edit && <span className="small muted">Only the owner can change this</span>}</div>
          <fieldset disabled={!edit || busy} className="rw-form">
            <label className="hw-toggle">
              <span><b>Rewards on</b><small>Earn on every member sale, pay with points at the till</small></span>
              <input type="checkbox" role="switch" checked={form.on} onChange={(e) => setForm({ ...form, on: e.target.checked })} /><i aria-hidden />
            </label>
            <div className="form-row">
              <div className="field"><label htmlFor="rs">Spend per point (R)</label><input id="rs" className="input mono" inputMode="decimal" value={form.spend} onChange={(e) => setForm({ ...form, spend: e.target.value })} /></div>
              <div className="field"><label htmlFor="rv">One point is worth (R)</label><input id="rv" className="input mono" inputMode="decimal" value={form.value} onChange={(e) => setForm({ ...form, value: e.target.value })} /></div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="rm">Use points from</label><input id="rm" className="input mono" inputMode="numeric" value={form.min} onChange={(e) => setForm({ ...form, min: e.target.value.replace(/\D/g, "") })} /></div>
              <div className="field"><label htmlFor="rw">Welcome points</label><input id="rw" className="input mono" inputMode="numeric" value={form.welcome} onChange={(e) => setForm({ ...form, welcome: e.target.value.replace(/\D/g, "") })} /></div>
            </div>
          </fieldset>
          <div className={`rw-example ${valid ? "" : "bad"}`}>
            {valid ? <>A member who spends <b>R500</b> earns <b>{example} points</b>, worth <b>{money(example * pointC)}</b> next time ({((pointC / spendC) * 100).toFixed(1)}% back).</>
              : <>A point can be worth at most half of what it takes to earn it.</>}
          </div>
          {edit && <div className="row"><button className="btn primary" disabled={busy || !valid} onClick={() => void save()}>{busy ? "Saving…" : "Save rewards"}</button></div>}
        </div>

        <aside className="look">
          <div className="row-between"><h3>Top collectors</h3></div>
          {o && o.top.length === 0 && <div className="empty-note">No one has points yet. They start with the first member sale. ★</div>}
          <ul className="rw-top">
            {o?.top.map((m, i) => (
              <li key={m.id}><Link to={`/members/${m.id}`}>
                <span className="rk">{i + 1}</span>
                <span className="nm"><b>{m.name}</b><small>{m.member_no}</small></span>
                <span className="r"><b>{m.balance.toLocaleString("en-ZA")}</b><small>{money(m.value_cents)}</small></span>
              </Link></li>
            ))}
          </ul>
        </aside>
      </div>

      {o && o.recent.length > 0 && (
        <div className="inv-card">
          <div className="inv-top"><h3>Latest points activity</h3></div>
          {o.recent.map((r, i) => (
            <div key={i} className="inv-row rw-row">
              <span className="nm"><b>{r.name}</b><small>{r.member_no}</small></span>
              <span>{POINTS_KIND[r.kind]}{r.ref ? ` · ${r.ref}` : r.note ? ` · ${r.note}` : ""}</span>
              <span className={`oh ${r.points > 0 ? "up" : "dn"}`}>{r.points > 0 ? "+" : "−"}{Math.abs(r.points).toLocaleString("en-ZA")}</span>
              <span className="muted dt">{ago(r.at)}</span>
            </div>
          ))}
        </div>
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

import { useState, type FormEvent } from "react";
import { supabase, friendlyError } from "../lib/supabase";
import { money } from "../lib/products";
import { POINTS_EVENT, POINTS_KIND, useMemberPoints } from "../lib/rewards";

const day = (s: string) => new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });

// CannaPOS Rewards on the member profile: balance, what it is worth, history, and a manual adjust for leads.
export default function MemberRewardsCard({ memberId, canAdjust }: { memberId: string; canAdjust: boolean }) {
  const { points, reload } = useMemberPoints(memberId);
  const [adjusting, setAdjusting] = useState(false);
  const [toast, setToast] = useState("");
  if (!points || (!points.on && points.lines.length === 0)) return null;
  const toGo = Math.max(points.min_points - points.balance, 0);
  return (
    <div className="card rw-card">
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-start" }}>
        <div className="rw-bal">
          <span className="rw-star" aria-hidden>★</span>
          <div>
            <h3>Rewards</h3>
            <div className="rw-num">{points.balance.toLocaleString("en-ZA")} <small>points</small></div>
            <div className="small muted">{points.on ? (points.can_redeem ? `Worth ${money(points.value_cents)} at the till` : `${toGo.toLocaleString("en-ZA")} more to start using them`) : "Rewards are switched off"} · {points.lifetime.toLocaleString("en-ZA")} earned in total</div>
          </div>
        </div>
        {canAdjust && <button className="btn small" onClick={() => setAdjusting(true)}>Adjust points</button>}
      </div>
      {points.on && points.min_points > 0 && !points.can_redeem && (
        <div className="rw-meter" aria-label="Progress to first use"><span style={{ width: `${Math.min(100, (points.balance / points.min_points) * 100)}%` }} /></div>
      )}
      {points.lines.length > 0 && (
        <div className="tab-lines">
          {points.lines.slice(0, 8).map((l, i) => (
            <div key={i} className="tab-line">
              <span>{day(l.at)}</span>
              <span><b>{POINTS_KIND[l.kind]}</b>{l.ref ? ` · ${l.ref}` : ""}<small>{[l.shop_name, l.staff_name, l.kind === "adjust" ? l.note : null].filter(Boolean).join(" · ")}</small></span>
              <span className={l.points > 0 ? "dn" : "up"}>{l.points > 0 ? "+" : "−"}{Math.abs(l.points).toLocaleString("en-ZA")}</span>
              <span className="muted">{l.running.toLocaleString("en-ZA")}</span>
            </div>
          ))}
        </div>
      )}
      {adjusting && <AdjustPoints memberId={memberId} balance={points.balance} onClose={() => setAdjusting(false)}
        onDone={(b) => { setAdjusting(false); setToast(`Saved. New balance ${b.toLocaleString("en-ZA")} points.`); setTimeout(() => setToast(""), 3500); void reload(); window.dispatchEvent(new Event(POINTS_EVENT)); }} />}
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}

function AdjustPoints({ memberId, balance, onClose, onDone }: { memberId: string; balance: number; onClose: () => void; onDone: (balance: number) => void }) {
  const [dir, setDir] = useState<"add" | "take">("add");
  const [n, setN] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const v = parseInt(n, 10);
    if (!v || v <= 0) return setError("Enter the number of points");
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("adjust_points", { p_member_id: memberId, p_points: dir === "add" ? v : -v, p_note: note });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    onDone(Number((data as { balance: number }).balance));
  }
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Adjust points">
      <form className="modal-card form" onSubmit={(e) => void submit(e)}>
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">Rewards</div><h3 style={{ marginTop: 6 }}>Adjust points · balance {balance.toLocaleString("en-ZA")}</h3></div>
          <button type="button" className="btn small ghost" onClick={onClose}>Close</button>
        </div>
        <div className="segmented" role="radiogroup" aria-label="Add or take off">
          <button type="button" role="radio" aria-checked={dir === "add"} onClick={() => setDir("add")}>Add points</button>
          <button type="button" role="radio" aria-checked={dir === "take"} onClick={() => setDir("take")}>Take off</button>
        </div>
        <div className="form-row">
          <div className="field"><label htmlFor="ap">Points</label><input id="ap" className="input mono" inputMode="numeric" value={n} onChange={(e) => setN(e.target.value.replace(/\D/g, ""))} autoFocus required /></div>
          <div className="field"><label htmlFor="an">Reason</label><input id="an" className="input" maxLength={200} placeholder="e.g. Birthday gift" value={note} onChange={(e) => setNote(e.target.value)} required /></div>
        </div>
        <p className="small muted" style={{ margin: 0 }}>Every adjustment is kept in the member's points history with your name.</p>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row"><button className="btn primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button></div>
      </form>
    </div>
  );
}

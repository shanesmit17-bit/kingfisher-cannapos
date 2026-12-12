import { useEffect, useMemo, useState } from "react";
import { Link, useParams } from "react-router-dom";
import Icon from "../components/Icon";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { money } from "../lib/products";
import { printDoc } from "../lib/print";
import { METHOD_LABEL, type PayMethod } from "../lib/checkout";

// Member statement (Phase 2): purchases, refunds, tab and reward points for a period. Printable A4.
interface Statement {
  member: { id: string; member_no: string; name: string; phone: string | null; email: string | null; since: string; home_shop: string };
  business: string; from: string; to: string; timezone: string;
  purchases: { id: string; at: string; sale_no: string; shop_name: string; total_cents: number; limit_grams: number; items: string | null; paid_by: string | null; points: number }[];
  refunds: { at: string; sale_no: string; amount_cents: number; method: PayMethod }[];
  totals: { spent_cents: number; refunded_cents: number; visits: number; sales: number; grams: number };
  tab: { opening_cents: number; charged_cents: number; paid_cents: number; closing_cents: number };
  points: { on: boolean; point_cents: number; opening: number; added: number; used: number; closing: number };
}
type Preset = "month" | "last" | "3m" | "12m";
const LABEL: Record<Preset, string> = { month: "This month", last: "Last month", "3m": "3 months", "12m": "12 months" };
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
function range(p: Preset): [string, string] {
  const now = new Date();
  if (p === "month") return [ymd(new Date(now.getFullYear(), now.getMonth(), 1)), ymd(now)];
  if (p === "last") return [ymd(new Date(now.getFullYear(), now.getMonth() - 1, 1)), ymd(new Date(now.getFullYear(), now.getMonth(), 0))];
  const back = p === "3m" ? 3 : 12;
  return [ymd(new Date(now.getFullYear(), now.getMonth() - back, now.getDate() + 1)), ymd(now)];
}
const long = (s: string) => new Date(`${s}T12:00:00`).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" });
const short = (s: string) => new Date(s).toLocaleDateString("en-ZA", { day: "numeric", month: "short" });
const paid = (s: string | null) => (s ?? "").split(" + ").map((m) => METHOD_LABEL[m as PayMethod] ?? m).join(" + ");

export default function StatementPage() {
  const { id = "" } = useParams();
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [preset, setPreset] = useState<Preset>("month");
  const [from, to] = useMemo(() => range(preset), [preset]);
  const [st, setSt] = useState<Statement | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) return;
    let live = true;
    void supabase.rpc("member_statement", { p_member_id: id, p_from: from, p_to: to }).then(({ data, error: err }) => {
      if (!live) return;
      if (err) return setError(friendlyError(err));
      setError(""); setSt(data as Statement);
    });
    return () => { live = false; };
  }, [token, id, from, to]);

  const t = st?.totals;
  return (
    <>
      <Link to={`/members/${id}`} className="small muted back">← {st?.member.name ?? "Member"}</Link>
      <div className="ph">
        <div><h1>Statement</h1><p>{st ? `${st.member.name} · ${st.member.member_no}` : "Loading…"}</p></div>
        <div className="row" style={{ flexWrap: "wrap" }}>
          <div className="segmented" role="radiogroup" aria-label="Period">
            {(Object.keys(LABEL) as Preset[]).map((k) => <button key={k} role="radio" aria-checked={preset === k} onClick={() => setPreset(k)}>{LABEL[k]}</button>)}
          </div>
          <button className="btn primary" onClick={printDoc} disabled={!st}><Icon name="invoice" size={16} /> Print or save PDF</button>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      {st && t && (
        <div id="print-po" className="stmt-sheet">
          <div className="pp-head">
            <img src="/brand/kingfisher-logo-on-light.webp" alt="KingFisher CannaPOS" />
            <div className="pp-title"><small>MEMBER STATEMENT</small><b>{st.member.member_no}</b><span>{long(st.from)} – {long(st.to)}</span></div>
          </div>
          <div className="pp-parties">
            <div><small>MEMBER</small><b>{st.member.name}</b><span>{st.member.member_no}</span>{st.member.phone && <span>{st.member.phone}</span>}</div>
            <div><small>FROM</small><b>{st.business}</b><span>{st.member.home_shop}</span><span>Member since {new Date(st.member.since).toLocaleDateString("en-ZA", { month: "long", year: "numeric" })}</span></div>
            <div><small>ISSUED</small><b>{new Date().toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" })}</b></div>
          </div>

          <div className="st-sum">
            <div><small>Spent</small><b>{money(t.spent_cents - t.refunded_cents)}</b><span>{t.sales} sale{t.sales === 1 ? "" : "s"} · {t.visits} visit{t.visits === 1 ? "" : "s"}</span></div>
            <div><small>Grams</small><b>{Number(t.grams).toLocaleString("en-ZA", { maximumFractionDigits: 2 })} g</b><span>towards limits</span></div>
            <div className={st.tab.closing_cents > 0 ? "owes" : ""}><small>Tab balance</small><b>{money(st.tab.closing_cents)}</b><span>{st.tab.closing_cents > 0 ? "owed" : "settled"}</span></div>
            {(st.points.on || st.points.closing > 0) && <div className="pts"><small>Reward points</small><b>{st.points.closing.toLocaleString("en-ZA")}</b><span>worth {money(st.points.closing * st.points.point_cents)}</span></div>}
          </div>

          <h4 className="st-h">Purchases</h4>
          {st.purchases.length === 0 ? <p className="st-empty">No purchases in this period.</p> : (
            <div className="st-scroll"><table>
              <thead><tr><th>Date</th><th>Sale</th><th>Items</th><th>Paid by</th>{st.points.on && <th className="r">Points</th>}<th className="r">Amount</th></tr></thead>
              <tbody>
                {st.purchases.map((p) => (
                  <tr key={p.id}><td>{short(p.at)}</td><td>{p.sale_no}<div className="st-sub">{p.shop_name}</div></td><td className="st-items">{p.items}</td><td>{paid(p.paid_by)}</td>{st.points.on && <td className="r">{p.points > 0 ? `+${p.points}` : "–"}</td>}<td className="r">{money(p.total_cents)}</td></tr>
                ))}
              </tbody>
              <tfoot><tr><td colSpan={st.points.on ? 5 : 4} className="r">Total purchases</td><td className="r">{money(t.spent_cents)}</td></tr></tfoot>
            </table></div>
          )}

          {st.refunds.length > 0 && (<>
            <h4 className="st-h">Refunds</h4>
            <div className="st-scroll"><table>
              <thead><tr><th>Date</th><th>Sale</th><th>Paid back as</th><th className="r">Amount</th></tr></thead>
              <tbody>{st.refunds.map((r, i) => <tr key={i}><td>{short(r.at)}</td><td>{r.sale_no}</td><td>{METHOD_LABEL[r.method] ?? r.method}</td><td className="r">−{money(r.amount_cents)}</td></tr>)}</tbody>
            </table></div>
          </>)}

          <div className="st-two">
            <div>
              <h4 className="st-h">Tab</h4>
              <dl className="st-dl">
                <dt>Opening balance</dt><dd>{money(st.tab.opening_cents)}</dd>
                <dt>Put on tab</dt><dd>+{money(st.tab.charged_cents)}</dd>
                <dt>Paid and refunded</dt><dd>−{money(st.tab.paid_cents)}</dd>
                <dt className="b">Closing balance</dt><dd className="b">{money(st.tab.closing_cents)}</dd>
              </dl>
            </div>
            {(st.points.on || st.points.closing > 0) && (
              <div>
                <h4 className="st-h">Reward points</h4>
                <dl className="st-dl">
                  <dt>Opening balance</dt><dd>{st.points.opening.toLocaleString("en-ZA")}</dd>
                  <dt>Earned and added</dt><dd>+{st.points.added.toLocaleString("en-ZA")}</dd>
                  <dt>Used and taken back</dt><dd>−{st.points.used.toLocaleString("en-ZA")}</dd>
                  <dt className="b">Closing balance</dt><dd className="b">{st.points.closing.toLocaleString("en-ZA")}</dd>
                </dl>
              </div>
            )}
          </div>
          <div className="pp-foot">Questions about this statement? Ask at {st.member.home_shop}. · Made with CannaPOS · KingFisher Retail Solutions</div>
        </div>
      )}
    </>
  );
}

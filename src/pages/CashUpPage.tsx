import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { getTill } from "../lib/device";
import { money, toCents } from "../lib/products";
import { fmtTime } from "../lib/checkout";
import { useOutbox } from "../lib/offline";

interface Summary { till_id: string; till_name: string; since: string; sales_count: number; sales_cents: number; vat_cents: number; cash_cents: number; card_cents: number; account_cents: number; cash_refunds_cents: number; refunds_cents: number; voids_count: number; last_sale_at: string | null; tab_cash_cents?: number; tab_card_cents?: number }
interface CashUp { id: string; till_id: string; staff_id: string; period_start: string; period_end: string; float_cents: number; expected_cash_cents: number; counted_cash_cents: number; variance_cents: number; card_cents: number; sales_count: number; sales_cents: number; notes: string | null }
interface Till { id: string; name: string; shop_id: string }

export default function CashUpPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const lead = state.status === "ready" && state.staff.role !== "budtender";
  const device = getTill();
  const [tills, setTills] = useState<Till[]>([]);
  const [tillId, setTillId] = useState(device?.tillId ?? "");
  const [sum, setSum] = useState<Summary | null>(null);
  const [history, setHistory] = useState<CashUp[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [float, setFloat] = useState("");
  const [counted, setCounted] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CashUp | null>(null);
  const [historyError, setHistoryError] = useState("");
  const gen = useRef(0);
  // Offline sales not yet on the server would make the drawer look over: send them first.
  const waiting = useOutbox().filter((o) => o.tillId === tillId).length;

  useEffect(() => {
    if (!token || !lead) return;
    void supabase.from("tills").select("id,name,shop_id").is("revoked_at", null).order("name").then(({ data }) => {
      const list = (data ?? []) as Till[];
      setTills(list);
      // Keep the saved till only while it is still active; otherwise move to the first active till.
      setTillId((cur) => (list.some((t) => t.id === cur) ? cur : list[0]?.id ?? ""));
    });
  }, [token, lead]);

  const load = useCallback(async () => {
    if (!tillId) return;
    const mine = ++gen.current;
    const [s, h, st] = await Promise.all([
      supabase.rpc("till_summary", { p_till_id: tillId }),
      supabase.from("cash_ups").select("*").eq("till_id", tillId).order("period_end", { ascending: false }).limit(10),
      supabase.from("staff").select("id,full_name"),
    ]);
    if (mine !== gen.current) return; // an answer for a till that is no longer selected
    setError(s.error ? friendlyError(s.error) : "");
    setSum((s.data ?? null) as Summary | null);
    setHistoryError(h.error ? friendlyError(h.error) : "");
    setHistory((h.data ?? []) as CashUp[]);
    setNames(Object.fromEntries(((st.data ?? []) as { id: string; full_name: string }[]).map((x) => [x.id, x.full_name])));
  }, [tillId]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const floatC = float.trim() ? toCents(float) : 0;   // a blank float means none
  const countedC = counted.trim() ? toCents(counted) : NaN;
  const floatOk = Number.isFinite(floatC) && floatC >= 0;
  const countedOk = Number.isFinite(countedC) && countedC >= 0;
  const sumOk = !!sum && sum.till_id === tillId;      // the figures on screen belong to the selected till
  const expected = sumOk && floatOk ? floatC + Number(sum!.cash_cents) - Number(sum!.cash_refunds_cents) : 0;
  const variance = sumOk && floatOk && countedOk ? countedC - expected : null;

  async function submit() {
    if (variance === null || !sumOk) return;
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("cash_up_till", { p_till_id: sum!.till_id, p_float_cents: floatC, p_counted_cash_cents: countedC, p_notes: notes });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setResult(data as CashUp); setFloat(""); setCounted(""); setNotes("");
    void load();
  }

  if (!tillId && !lead) {
    return <div className="card center-card"><img src="/brand/kingfisher-mark-hd.webp" alt="" width={72} /><h2>Cash-up runs on a till</h2><p className="muted">Open this page on the till you want to cash up.</p></div>;
  }

  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <div className="eyebrow">CannaPOS Checkout</div>
          <h1 style={{ marginTop: 8 }}>Cash-up</h1>
          <p className="muted" style={{ marginTop: 6 }}>End of shift: count the drawer, and CannaPOS tells you if it balances.</p>
        </div>
        {lead && tills.length > 1 && (
          <select className="input" style={{ width: "auto", minHeight: 44 }} value={tillId} onChange={(e) => { setTillId(e.target.value); setResult(null); setSum(null); setFloat(""); setCounted(""); setNotes(""); }} aria-label="Till">
            {tills.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {waiting > 0 && <div className="error" role="alert">{waiting} offline {waiting === 1 ? "sale from this till hasn't" : "sales from this till haven't"} reached the server yet. Their cash is in the drawer, so cash-up waits until they've sent (tap the "waiting to send" button at the top).</div>}

      {sumOk && sum && (
        <>
          <div className="grid tiles">
            <div className="card tile"><div className="small muted">Sales since {fmtTime(sum.since, true)}</div><div className="figure">{money(Number(sum.sales_cents))}</div><div className="small muted">{sum.sales_count} sales · {sum.voids_count} voided</div></div>
            <div className="card tile"><div className="small muted">Cash taken</div><div className="figure">{money(Number(sum.cash_cents))}</div><div className="small muted">less {money(Number(sum.cash_refunds_cents))} cash refunds{Number(sum.tab_cash_cents ?? 0) > 0 ? ` · incl. ${money(Number(sum.tab_cash_cents))} tab payments` : ""}</div></div>
            <div className="card tile"><div className="small muted">Card</div><div className="figure">{money(Number(sum.card_cents))}</div><div className="small muted">Check against the card machine's batch total</div></div>
            <div className="card tile"><div className="small muted">On account</div><div className="figure">{money(Number(sum.account_cents))}</div></div>
          </div>

          <div className="card form" style={{ maxWidth: 640 }}>
            <h3>Count the drawer · {sum.till_name}</h3>
            <div className="form-row">
              <div className="field"><label htmlFor="fl">Float at start (R)</label><input id="fl" className="input mono" inputMode="decimal" placeholder="0.00" value={float} onChange={(e) => setFloat(e.target.value)} /></div>
              <div className="field"><label htmlFor="ct">Cash counted now (R)</label><input id="ct" className="input mono" inputMode="decimal" placeholder="0.00" value={counted} onChange={(e) => setCounted(e.target.value)} /></div>
            </div>
            {!floatOk && <div className="error small">The float must be an amount like 500.00.</div>}
            {counted.trim() !== "" && !countedOk && <div className="error small">The cash counted must be an amount like 1250.00.</div>}
            <div className="pay-change"><span>Expected in drawer</span><span className="mono">{money(expected)}</span></div>
            {variance !== null && (
              <div className={`pay-change ${variance === 0 ? "" : "short"}`}><span>{variance === 0 ? "Balances exactly" : variance > 0 ? "Over by" : "Short by"}</span><span className="mono">{money(Math.abs(variance))}</span></div>
            )}
            <div className="field"><label htmlFor="nt">Notes (optional)</label><input id="nt" className="input" placeholder="e.g. R20 note torn, kept in drawer" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
            <button className="btn primary" disabled={busy || variance === null || waiting > 0} onClick={() => void submit()}>{busy ? "Saving…" : "Finish cash-up"}</button>
            <p className="small muted">After cash-up a new period starts on this till. Sales before it can only be refunded, not voided.</p>
          </div>
        </>
      )}

      {result && (
        <div className="toast" role="status">Cash-up saved: {result.variance_cents === 0 ? "balanced" : `${result.variance_cents > 0 ? "over" : "short"} ${money(Math.abs(result.variance_cents))}`}.</div>
      )}

      <div className="card table-wrap">
        <h3 style={{ marginBottom: 8 }}>Earlier cash-ups</h3>
        {historyError ? <div className="error" role="alert">Earlier cash-ups couldn't load: {historyError} <button className="linkbtn" onClick={() => void load()}>Try again</button></div> : history.length === 0 ? <div className="empty">None yet. {lead && <Link to="/reports">See sales reports</Link>}</div> : (
          <table>
            <thead><tr><th>Closed</th><th>By</th><th>Sales</th><th>Expected cash</th><th>Counted</th><th>Difference</th></tr></thead>
            <tbody>
              {history.map((c) => (
                <tr key={c.id}>
                  <td className="small muted">{fmtTime(c.period_end, true)}</td>
                  <td>{names[c.staff_id] ?? "–"}</td>
                  <td className="mono">{money(Number(c.sales_cents))}</td>
                  <td className="mono">{money(Number(c.expected_cash_cents))}</td>
                  <td className="mono">{money(Number(c.counted_cash_cents))}</td>
                  <td className="mono" style={{ color: Number(c.variance_cents) === 0 ? "var(--green)" : "var(--danger)" }}>{Number(c.variance_cents) > 0 ? "+" : ""}{money(Number(c.variance_cents))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

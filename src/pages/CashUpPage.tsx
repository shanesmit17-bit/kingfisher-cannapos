import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { getTill } from "../lib/device";
import { money, toCents } from "../lib/products";
import { fmtTime } from "../lib/checkout";
import { NO_STORAGE, readOutbox, unsentWarning, useOutbox } from "../lib/offline";
import { useUnsure } from "../lib/unsureSales";
import { needsAction } from "../lib/unsureRules";
import { sendableHere } from "../lib/outboxRules";
import CashUpApprove from "../components/CashUpApprove";

interface Summary { till_id: string; till_name: string; since: string; sales_count: number; sales_cents: number; vat_cents: number; cash_cents: number; card_cents: number; account_cents: number; cash_refunds_cents: number; refunds_cents: number; voids_count: number; last_sale_at: string | null; tab_cash_cents?: number; tab_card_cents?: number; late_cash_cents?: number }
interface CashUp { id: string; till_name: string; by_name: string | null; period_start: string; period_end: string; float_cents: number; expected_cash_cents: number; counted_cash_cents: number; variance_cents: number; card_cents: number; card_counted_cents: number | null; card_variance_cents: number; account_cents: number; account_counted_cents: number | null; account_variance_cents: number; sales_count: number; sales_cents: number; notes: string | null; status: "balanced" | "pending" | "approved" | "old"; approved_by_name: string | null; approved_at: string | null }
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
  const [float, setFloat] = useState("");
  const [counted, setCounted] = useState("");
  const [cardCounted, setCardCounted] = useState("");
  const [acctCounted, setAcctCounted] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<CashUp | null>(null);
  const [historyError, setHistoryError] = useState("");
  const gen = useRef(0);
  // Offline sales not yet on the server would make the drawer look over: send them first.
  // Another active till keeps its own sales in its own drawer; only a removed till's sales count here (see create_sale).
  const [activeIds, setActiveIds] = useState<string[] | null>(null);
  const outbox = useOutbox();
  const countWaiting = (list: typeof outbox, active: string[] | null) => list.filter((o) => o.tillId === tillId
    || (device?.tillId === tillId && sendableHere(o, device) && !active?.includes(o.tillId))).length;
  const waiting = countWaiting(outbox, activeIds);
  // An on-account or points sale whose connection dropped can have put cash in this drawer that the server doesn't know about.
  const dropped = useUnsure().some((s) => needsAction(s, tillId));
  /** Asked again right before finishing: a till can be removed elsewhere while this page is open. No answer: count everything. */
  const readActive = useCallback(async () => {
    const { data } = await supabase.from("tills").select("id").is("revoked_at", null);
    const ids = data ? (data as { id: string }[]).map((t) => t.id) : null;
    setActiveIds(ids);
    return ids;
  }, []);
  useEffect(() => { if (token) void readActive(); }, [token, readActive]);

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
    const [s, h] = await Promise.all([
      supabase.rpc("till_summary", { p_till_id: tillId }),
      supabase.rpc("cash_up_list", { p_till_id: tillId, p_pending_only: false, p_limit: 20 }),
    ]);
    if (mine !== gen.current) return; // an answer for a till that is no longer selected
    setError(s.error ? friendlyError(s.error) : "");
    setSum((s.data ?? null) as Summary | null);
    setHistoryError(h.error ? friendlyError(h.error) : "");
    setHistory((h.data ?? []) as CashUp[]);
  }, [tillId]);
  useEffect(() => { if (token) void load(); }, [load, token]);

  const floatC = float.trim() ? toCents(float) : 0;   // a blank float means none
  const countedC = counted.trim() ? toCents(counted) : NaN;
  const floatOk = Number.isFinite(floatC) && floatC >= 0;
  const countedOk = Number.isFinite(countedC) && countedC >= 0;
  const shopOfTill = tills.find((t) => t.id === tillId)?.shop_id ?? device?.shopId ?? "";
  const cardSys = sum ? Number(sum.card_cents) : 0;
  const acctSys = sum ? Number(sum.account_cents) : 0;
  const cardC = cardCounted.trim() ? toCents(cardCounted) : NaN;
  const acctC = acctCounted.trim() ? toCents(acctCounted) : NaN;
  // A blank box is only allowed when the system total is R0 (nothing to count).
  const cardOk = cardSys === 0 ? (cardCounted.trim() === "" || (Number.isFinite(cardC) && cardC >= 0)) : Number.isFinite(cardC) && cardC >= 0;
  const acctOk = acctSys === 0 ? (acctCounted.trim() === "" || (Number.isFinite(acctC) && acctC >= 0)) : Number.isFinite(acctC) && acctC >= 0;
  const cardVar = cardCounted.trim() && Number.isFinite(cardC) ? cardC - cardSys : cardSys === 0 ? 0 : null;
  const acctVar = acctCounted.trim() && Number.isFinite(acctC) ? acctC - acctSys : acctSys === 0 ? 0 : null;
  const sumOk = !!sum && sum.till_id === tillId;      // the figures on screen belong to the selected till
  const expected = sumOk && floatOk ? floatC + Number(sum!.cash_cents) - Number(sum!.cash_refunds_cents) : 0;
  const variance = sumOk && floatOk && countedOk ? countedC - expected : null;

  async function submit() {
    if (variance === null || !sumOk || !cardOk || !acctOk) return;
    setBusy(true); setError("");
    // Everything here comes straight from storage, and a failed read blocks too: a missed sale would make the count wrong.
    try { if (countWaiting(await readOutbox(), await readActive()) > 0) { setBusy(false); return; } } // the notice above says why
    catch { setBusy(false); return setError(NO_STORAGE); }
    const why = await unsentWarning(tillId);
    if (why) { setBusy(false); return setError(why); }
    const { data, error: err } = await supabase.rpc("cash_up_till", { p_till_id: sum!.till_id, p_float_cents: floatC, p_counted_cash_cents: countedC, p_card_counted_cents: Number.isFinite(cardC) ? cardC : null, p_account_counted_cents: Number.isFinite(acctC) ? acctC : null, p_notes: notes, p_since: sum!.since });
    setBusy(false);
    if (err) { await load(); return setError(friendlyError(err)); } // the figures may have moved on: show the latest
    setResult(data as CashUp); setFloat(""); setCounted(""); setCardCounted(""); setAcctCounted(""); setNotes("");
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
          <select className="input" style={{ width: "auto", minHeight: 44 }} value={tillId} onChange={(e) => { setTillId(e.target.value); setResult(null); setSum(null); setFloat(""); setCounted(""); setCardCounted(""); setAcctCounted(""); setNotes(""); }} aria-label="Till">
            {tills.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {waiting > 0 && <div className="error" role="alert">{waiting} offline {waiting === 1 ? "sale from this till hasn't" : "sales from this till haven't"} reached the server yet. Their cash is in the drawer, so cash-up waits until they've sent (tap the "waiting to send" button at the top).</div>}
      {dropped && <div className="error" role="alert">A sale on this till lost its connection, and cash from it may be in the drawer. Cash-up waits until that's sorted: <Link to="/checkout">open Checkout</Link>, do what the message at the top says and tap Done.</div>}

      {sumOk && sum && (
        <>
          {Number(sum.late_cash_cents ?? 0) > 0 && <div className="notice">{money(Number(sum.late_cash_cents))} of the cash below came from offline sales made before the last cash-up. That money was already in the earlier count, so expect this count to be short by that amount.</div>}
          <div className="grid tiles">
            <Link className="card tile" to={`/sales?shop=${shopOfTill}&till=${sum.till_id}`}><div className="small muted">Sales since {fmtTime(sum.since, true)}</div><div className="figure">{money(Number(sum.sales_cents))}</div><div className="small muted">{sum.sales_count} sales · {sum.voids_count} voided</div></Link>
            <Link className="card tile" to={`/sales?shop=${shopOfTill}&till=${sum.till_id}&method=cash`}><div className="small muted">Cash taken</div><div className="figure">{money(Number(sum.cash_cents))}</div><div className="small muted">less {money(Number(sum.cash_refunds_cents))} cash refunds{Number(sum.tab_cash_cents ?? 0) > 0 ? ` · incl. ${money(Number(sum.tab_cash_cents))} tab payments` : ""}</div></Link>
            <Link className="card tile" to={`/sales?shop=${shopOfTill}&till=${sum.till_id}&method=card`}><div className="small muted">Card</div><div className="figure">{money(Number(sum.card_cents))}</div><div className="small muted">Check against the card machine's batch total</div></Link>
            <Link className="card tile" to={`/sales?shop=${shopOfTill}&till=${sum.till_id}&method=account`}><div className="small muted">On account</div><div className="figure">{money(Number(sum.account_cents))}</div></Link>
          </div>

          <div className="card form" style={{ maxWidth: 640 }}>
            <h3>Count the drawer · {sum.till_name}</h3>
            <div className="form-row">
              <div className="field"><label htmlFor="fl">Float at start (R)</label><input id="fl" className="input mono" inputMode="decimal" placeholder="0.00" value={float} onChange={(e) => setFloat(e.target.value)} /></div>
              <div className="field"><label htmlFor="ct">Cash counted now (R)</label><input id="ct" className="input mono" inputMode="decimal" placeholder="0.00" value={counted} onChange={(e) => setCounted(e.target.value)} /></div>
            </div>
            <div className="form-row">
              <div className="field"><label htmlFor="cc">Card total from the machine batch (R)</label><input id="cc" className="input mono" inputMode="decimal" placeholder={cardSys === 0 ? "No card sales" : "0.00"} value={cardCounted} onChange={(e) => setCardCounted(e.target.value)} /></div>
              <div className="field"><label htmlFor="ac">On-account total you counted (R)</label><input id="ac" className="input mono" inputMode="decimal" placeholder={acctSys === 0 ? "No account sales" : "0.00"} value={acctCounted} onChange={(e) => setAcctCounted(e.target.value)} /></div>
            </div>
            {!floatOk && <div className="error small">The float must be an amount like 500.00.</div>}
            {counted.trim() !== "" && !countedOk && <div className="error small">The cash counted must be an amount like 1250.00.</div>}
            <div className="pay-change"><span>Expected in drawer</span><span className="mono">{money(expected)}</span></div>
            {variance !== null && (
              <div className={`pay-change ${variance === 0 ? "" : "short"}`}><span>{variance === 0 ? "Balances exactly" : variance > 0 ? "Over by" : "Short by"}</span><span className="mono">{money(Math.abs(variance))}</span></div>
            )}
            <div className="pay-change"><span>Card · system says</span><span className="mono">{money(cardSys)}</span></div>
            {cardVar !== null && <div className={`pay-change ${cardVar === 0 ? "" : "short"}`}><span>{cardVar === 0 ? "Card matches" : cardVar > 0 ? "Card over by" : "Card short by"}</span><span className="mono">{money(Math.abs(cardVar))}</span></div>}
            <div className="pay-change"><span>On account · system says</span><span className="mono">{money(acctSys)}</span></div>
            {acctVar !== null && <div className={`pay-change ${acctVar === 0 ? "" : "short"}`}><span>{acctVar === 0 ? "Account matches" : acctVar > 0 ? "Account over by" : "Account short by"}</span><span className="mono">{money(Math.abs(acctVar))}</span></div>}
            {((variance ?? 0) !== 0 || (cardVar ?? 0) !== 0 || (acctVar ?? 0) !== 0) && <p className="small muted">A difference needs a manager or owner to approve it. You can do that right after saving, or it waits in Approvals.</p>}
            <div className="field"><label htmlFor="nt">Notes (optional)</label><input id="nt" className="input" placeholder="e.g. R20 note torn, kept in drawer" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
            <button className="btn primary" disabled={busy || variance === null || !cardOk || !acctOk || cardVar === null || acctVar === null || waiting > 0 || dropped} onClick={() => void submit()}>{busy ? "Saving…" : "Finish cash-up"}</button>
            <p className="small muted">After cash-up a new period starts on this till. Sales before it can only be refunded, not voided.</p>
          </div>
        </>
      )}

      {result && (
        <div className="card" role="status">
          <h3>Cash-up saved</h3>
          {(Number(result.variance_cents) !== 0 || Number(result.card_variance_cents) !== 0 || Number(result.account_variance_cents) !== 0) ? (
            <>
              <p className="muted">There is a difference, so a manager or owner must approve it.</p>
              <CashUpApprove id={result.id} lead={lead} onDone={() => { setResult(null); void load(); }} />
            </>
          ) : <p className="muted">Everything balances.</p>}
        </div>
      )}

      <div className="card table-wrap">
        <h3 style={{ marginBottom: 8 }}>Earlier cash-ups</h3>
        {historyError ? <div className="error" role="alert">Earlier cash-ups couldn't load: {historyError} <button className="linkbtn" onClick={() => void load()}>Try again</button></div> : history.length === 0 ? <div className="empty">None yet. {lead && <Link to="/reports">See sales reports</Link>}</div> : (
          <table>
            <thead><tr><th>Closed</th><th>By</th><th>Till</th><th>Sales</th><th>Cash (exp / counted)</th><th>Card (sys / counted)</th><th>Account (sys / counted)</th><th>Status</th></tr></thead>
            <tbody>
              {history.map((c) => {
                const d = (n: number) => <span style={{ color: n === 0 ? "var(--green)" : "var(--danger)" }}>{n > 0 ? "+" : ""}{money(n)}</span>;
                return (
                  <tr key={c.id}>
                    <td className="small muted">{fmtTime(c.period_end, true)}</td>
                    <td>{c.by_name ?? "–"}</td>
                    <td>{c.till_name}</td>
                    <td className="mono">{money(Number(c.sales_cents))}</td>
                    <td className="mono small">{money(Number(c.expected_cash_cents))} / {money(Number(c.counted_cash_cents))}<br />{d(Number(c.variance_cents))}</td>
                    <td className="mono small">{money(Number(c.card_cents))} / {c.card_counted_cents == null ? "–" : money(Number(c.card_counted_cents))}<br />{d(Number(c.card_variance_cents))}</td>
                    <td className="mono small">{money(Number(c.account_cents))} / {c.account_counted_cents == null ? "–" : money(Number(c.account_counted_cents))}<br />{d(Number(c.account_variance_cents))}</td>
                    <td>
                      {c.status === "balanced" && <span className="badge ok">Balanced</span>}
                      {c.status === "old" && <span className="badge">Closed</span>}
                      {c.status === "approved" && <><span className="badge ok">Approved</span><div className="small muted">{c.approved_by_name ?? "–"}{c.approved_at ? ` · ${fmtTime(c.approved_at, true)}` : ""}</div></>}
                      {c.status === "pending" && <><span className="badge warn">Needs approval</span>{c.notes && <div className="small muted">{c.notes}</div>}</>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}

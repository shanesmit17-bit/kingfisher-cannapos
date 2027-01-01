import { useMemo, useState } from "react";
import { METHOD_LABEL, cashSuggestions, randCents, type PayMethod, type Payment } from "../lib/checkout";
import { money, toCents } from "../lib/products";

interface Props {
  total: number;
  hasMember: boolean;
  hasAccount: boolean;
  accountLeft?: number;
  accountLimit?: number;
  lastPurchase?: { at: string; on_account: boolean; amount_cents: number; item: string | null; more_items: number } | null;
  busy: boolean;
  error: string;
  /** Online, nothing is paid until the cart's prices were checked (again, after the till was offline). */
  check?: "checking" | "ok" | "failed";
  onCheck?: () => void;
  onPay: (payments: Payment[]) => void;
  onClose: () => void;
  /** Which method the dialog opens on (the till's Cash / Card buttons). */
  initial?: "cash" | "card" | "account";
  /** Name of the card machine on the buttons (Tills > Hardware). */
  cardLabel?: string;
  /** The member's reward points (online, rewards on). Points pay like money. */
  points?: { balance: number; value_cents: number; point_cents: number; can_redeem: boolean; min_points: number } | null;
}

type Mode = PayMethod | "split";

export default function PaymentDialog({ total, hasMember, hasAccount, accountLeft = 0, accountLimit = 0, lastPurchase = null, busy, error, check = "ok", onCheck, onPay, onClose, initial = "cash", cardLabel = "Yoco", points = null }: Props) {
  const [mode, setMode] = useState<Mode>(initial);
  const [given, setGiven] = useState("");
  const [split, setSplit] = useState<{ method: PayMethod; amount: string }[]>([{ method: "card", amount: "" }, { method: "cash", amount: "" }]);

  const givenCents = given ? toCents(given) : total;
  const change = givenCents - total;

  // Blank rows are unused; anything else must be a valid, positive amount. The balance and what is sent use the same rows.
  const splitRows = split.map((s) => ({ method: s.method, blank: !s.amount.trim(), cents: s.amount.trim() ? toCents(s.amount) : 0 }));
  const splitBad = splitRows.some((r) => !r.blank && (!Number.isFinite(r.cents) || r.cents <= 0));
  const splitPaid = splitBad ? NaN : splitRows.reduce((a, r) => a + r.cents, 0);
  const splitLeft = total - splitPaid;

  const canPoints = !!points && points.can_redeem && hasMember;
  const pointsFull = canPoints && points!.value_cents >= total;
  const pointsFor = (cents: number) => Math.ceil(cents / (points?.point_cents || 1));

  const payments = useMemo<Payment[] | null>(() => {
    if (mode === "cash") return Number.isFinite(givenCents) && givenCents >= total ? [{ method: "cash", amount_cents: total, tendered_cents: givenCents }] : null;
    if (mode === "card") return [{ method: "card", amount_cents: total }];
    if (mode === "account") return hasAccount && total <= accountLeft ? [{ method: "account", amount_cents: total }] : null;
    if (mode === "points") return pointsFull ? [{ method: "points", amount_cents: total }] : null;
    if (splitBad || splitLeft !== 0) return null;
    const rows = splitRows.filter((r) => !r.blank).map((r) => ({ method: r.method, amount_cents: r.cents }));
    if (rows.length === 0) return null;
    if (rows.some((p) => p.method === "account") && !hasAccount) return null;
    const ptsCents = rows.filter((p) => p.method === "points").reduce((a, p) => a + p.amount_cents, 0);
    if (ptsCents > 0 && (!canPoints || pointsFor(ptsCents) > points!.balance)) return null;
    return rows;
  }, [mode, givenCents, total, hasMember, splitRows, splitBad, splitLeft, canPoints, pointsFull, points]); // eslint-disable-line react-hooks/exhaustive-deps

  // Points cover part of the bill: put what they are worth on a points row and the rest on cash.
  const usePointsInSplit = () => {
    if (!points) return;
    const p = Math.min(points.value_cents, total);
    setSplit([{ method: "points", amount: (p / 100).toFixed(2) }, { method: "cash", amount: ((total - p) / 100).toFixed(2) }]);
    setMode("split");
  };

  const fillRest = (i: number) => setSplit((cur) => {
    const others = cur.reduce((a, x, k) => a + (k === i || !x.amount || !Number.isFinite(toCents(x.amount)) ? 0 : toCents(x.amount)), 0);
    return cur.map((s, j) => (j === i ? { ...s, amount: (Math.max(0, total - others) / 100).toFixed(2) } : s));
  });

  return (
    <div className="modal" role="dialog" aria-modal aria-label="Take payment">
      <div className="modal-card pay-card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <div><div className="eyebrow">CannaPOS Checkout</div><h2 style={{ marginTop: 6 }}>Take payment</h2></div>
          <button className="btn ghost small" onClick={onClose} disabled={busy}>Back to cart</button>
        </div>
        <div className="pay-total"><span className="small muted">Amount due</span><span className="mono">{money(total)}</span></div>

        <div className="segmented pay-modes" role="radiogroup" aria-label="Payment method">
          {(["cash", "card", ...(hasAccount ? ["account"] : []), ...(canPoints ? ["points"] : []), "split"] as Mode[]).map((m) => (
            <button key={m} role="radio" aria-checked={mode === m} onClick={() => (m === "points" && !pointsFull ? usePointsInSplit() : setMode(m))} disabled={m === "account" && !hasAccount}>
              {m === "split" ? "Split" : METHOD_LABEL[m]}
            </button>
          ))}
        </div>

        {mode === "cash" && (
          <div className="grid" style={{ gap: 12 }}>
            <label className="field"><span>Cash handed over (R)</span>
              <input className="input mono pay-input" inputMode="decimal" autoFocus placeholder={randCents(total)} value={given} onChange={(e) => setGiven(e.target.value)} />
            </label>
            <div className="chips wrap">
              {cashSuggestions(total).map((c) => <button key={c} onClick={() => setGiven((c / 100).toFixed(2))} aria-selected={givenCents === c}>{c === total ? "Exact" : money(c)}</button>)}
            </div>
            <div className={`pay-change ${change < 0 ? "short" : ""}`}>
              <span>{change < 0 ? "Still short" : "Change to give"}</span>
              <span className="mono">{Number.isFinite(change) ? money(Math.abs(change)) : "–"}</span>
            </div>
          </div>
        )}
        {mode === "card" && check === "ok" && <p className="notice-text">Key <b className="mono">{money(total)}</b> into the card machine. When it says <b>Approved</b>, confirm below.</p>}
        {mode === "account" && hasAccount && (
          <div className="acct-info">
            <div className="pay-change"><span>Account left to spend</span><span className="mono">{money(accountLeft)}{accountLimit > 0 ? ` of ${money(accountLimit)}` : ""}</span></div>
            {lastPurchase && <div className="small muted">Last purchase: <b>{lastPurchase.item ?? "Sale"}{lastPurchase.more_items > 0 ? ` +${lastPurchase.more_items} more` : ""}</b> · {money(lastPurchase.amount_cents)}{lastPurchase.on_account ? " on account" : ""} · {new Date(lastPurchase.at).toLocaleDateString("en-ZA", { day: "numeric", month: "short" })}</div>}
          </div>
        )}
        {mode === "account" && total > accountLeft && <p className="error small">Over the account limit: only {money(accountLeft)} is left on this account.</p>}
        {mode === "account" && total <= accountLeft && <p className="notice-text">Puts <b className="mono">{money(total)}</b> on the member's account, to be settled later.</p>}
        {points && hasMember && (
          <div className={`pay-points ${canPoints ? "" : "off"}`}>
            <span className="pp-star" aria-hidden>★</span>
            <div><b>{points.balance.toLocaleString("en-ZA")} points</b><small>{canPoints ? `worth ${money(points.value_cents)}` : `can be used from ${points.min_points.toLocaleString("en-ZA")} points`}</small></div>
            {canPoints && mode !== "points" && !(mode === "split" && split.some((x) => x.method === "points")) && <button className="btn small" onClick={() => (pointsFull ? setMode("points") : usePointsInSplit())}>{pointsFull ? "Pay with points" : "Use points"}</button>}
          </div>
        )}
        {mode === "points" && <p className="notice-text">Pays <b className="mono">{money(total)}</b> with <b>{pointsFor(total).toLocaleString("en-ZA")} points</b>. {(points!.balance - pointsFor(total)).toLocaleString("en-ZA")} points left after this.</p>}
        {mode === "split" && (
          <div className="grid" style={{ gap: 10 }}>
            {split.map((s, i) => (
              <div key={i} className="row split-row">
                <select className="input" value={s.method} onChange={(e) => setSplit((cur) => cur.map((x, j) => (j === i ? { ...x, method: e.target.value as PayMethod } : x)))} aria-label="Method">
                  <option value="cash">Cash</option><option value="card">Card</option>{hasAccount && <option value="account">On account</option>}{canPoints && <option value="points">Points</option>}
                </select>
                <input className="input mono" inputMode="decimal" placeholder="0.00" value={s.amount} onChange={(e) => setSplit((cur) => cur.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} aria-label="Amount (R)" />
                <button className="btn small" onClick={() => fillRest(i)}>Rest</button>
                {split.length > 2 && <button className="btn small ghost" onClick={() => setSplit((cur) => cur.filter((_, j) => j !== i))} aria-label="Remove">×</button>}
              </div>
            ))}
            {split.length < 4 && <button className="linkbtn" onClick={() => setSplit((cur) => [...cur, { method: "cash", amount: "" }])}>+ Add another payment</button>}
            {splitBad ? <div className="error small">Amounts must be numbers above zero. Leave a row empty if it isn't used.</div> : (
              <div className={`pay-change ${splitLeft !== 0 ? "short" : ""}`}><span>{splitLeft > 0 ? "Still to pay" : splitLeft < 0 ? "Too much by" : "All paid"}</span><span className="mono">{money(Math.abs(splitLeft))}</span></div>
            )}
            <p className="small muted">Cash in a split must be the exact amount. Give change before entering it.</p>
          </div>
        )}

        {check === "checking" && !busy && <p className="notice-text" role="status">Checking the prices in this cart. Don't take payment yet.</p>}
        {check === "failed" && !busy && (
          <div className="error" role="alert">The prices in this cart couldn't be checked, so don't take payment yet.
            <button className="btn small" style={{ marginTop: 8, width: "100%" }} onClick={onCheck}>Check again</button>
          </div>
        )}
        {error && check === "ok" && <div className="error" role="alert">{error}</div>}
        <button className="btn green block pay-go" disabled={!payments || busy || check !== "ok"} onClick={() => payments && onPay(payments)}>
          {busy ? "Recording sale…" : mode === "card" ? `Card (${cardLabel}) approved · complete sale` : "Complete sale"}
        </button>
      </div>
    </div>
  );
}

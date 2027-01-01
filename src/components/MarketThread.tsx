import { useState, type FormEvent } from "react";
import Icon from "./Icon";
import { supabase, friendlyError } from "../lib/supabase";
import type { MarketOrder } from "../lib/market";

// Messages on a market order, the same for the shop and the supplier.
export default function MarketThread({ order, side, onChange }: { order: MarketOrder; side: "shop" | "supplier"; onChange: (o: MarketOrder) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function send(e: FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("market_message", { p_po_id: order.id, p_body: text.trim() });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setText("");
    onChange(data as MarketOrder);
  }
  return (
    <section className="card mk-thread">
      <h3><Icon name="chat" size={18} />Messages</h3>
      {order.messages.length === 0 ? <p className="small muted">No messages yet. Ask about delivery times, swaps or anything else.</p> : (
        <ul>
          {order.messages.map((m, i) => (
            <li key={i} className={m.from === side ? "me" : ""}>
              <div className="bubble">{m.body}</div>
              <small>{m.author} · {new Date(m.at).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</small>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={send} className="mk-send">
        <input className="input" value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={side === "shop" ? `Message ${order.supplier.trading_name}…` : `Message ${order.shop.name}…`} aria-label="Message" />
        <button className="btn primary" disabled={busy || !text.trim()}>Send</button>
      </form>
      {error && <div className="error" role="alert">{error}</div>}
    </section>
  );
}

// Where the order is: placed → accepted → on the way → delivered.
export function MarketSteps({ order }: { order: MarketOrder }) {
  if (order.market_status === "declined" || order.market_status === "cancelled") {
    return <div className={`mk-steps-bar stopped`}><b>{order.market_status === "declined" ? "Declined by the supplier" : "Cancelled"}</b>{order.supplier_note && <span>“{order.supplier_note}”</span>}</div>;
  }
  const at = ["placed", "accepted", "dispatched", "delivered"].indexOf(order.market_status);
  const steps: [string, string | null][] = [["Ordered", order.created_at], ["Accepted", order.accepted_at], ["On the way", order.dispatched_at], ["Delivered", order.delivered_at]];
  return (
    <ol className="mk-steps-bar">
      {steps.map(([label, when], i) => (
        <li key={label} className={i <= at ? "done" : ""}><i>{i < at || (i === at && i === 3) ? "✓" : i + 1}</i><span><b>{label}</b><small>{when ? new Date(when).toLocaleDateString("en-ZA", { day: "numeric", month: "short" }) : ""}</small></span></li>
      ))}
    </ol>
  );
}

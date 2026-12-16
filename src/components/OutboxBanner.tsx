import { useState } from "react";
import { useAuth } from "../lib/auth";
import { getTill } from "../lib/device";
import { useNet } from "../lib/net";
import { discardSale, syncOutbox, useOutbox, useSyncState } from "../lib/offline";
import { fmtTime } from "../lib/checkout";
import { money } from "../lib/products";

// "Offline · 3 sales waiting" in the top bar, with the list behind it.
export default function OutboxBanner() {
  const { state } = useAuth();
  const online = useNet();
  const sending = useSyncState() === "sending";
  const till = getTill();
  const all = useOutbox().filter((o) => o.tillId === till?.tillId);
  const [open, setOpen] = useState(false);
  if (state.status !== "ready" || !till || all.length === 0) return null;
  const me = state.staff;
  const lead = me.role === "owner" || me.role === "manager";
  const problems = all.filter((o) => o.error).length;
  const others = all.filter((o) => o.staffId !== me.id).length;
  const label = sending ? `Sending ${all.length} offline ${all.length === 1 ? "sale" : "sales"}…`
    : problems ? `${problems} offline ${problems === 1 ? "sale needs" : "sales need"} attention`
    : `${online ? "" : "Offline · "}${all.length} ${all.length === 1 ? "sale" : "sales"} waiting to send`;

  return (
    <>
      <button className={`outbox-pill ${problems ? "bad" : ""}`} onClick={() => setOpen(true)} aria-label={label}>
        <span className={`dot ${problems ? "off" : sending ? "on" : "idle"}`} />{label}
      </button>
      {open && (
        <div className="modal" role="dialog" aria-modal aria-label="Offline sales">
          <div className="modal-card">
            <div>
              <div className="eyebrow">Offline sales on {till.tillName}</div>
              <h2 style={{ marginTop: 6 }}>{all.length} waiting to send</h2>
              <p className="small muted" style={{ marginTop: 4 }}>They send by themselves, oldest first, as soon as the internet is back. Each sale is only ever recorded once.</p>
            </div>
            <ul className="outbox-list">
              {all.map((o) => (
                <li key={o.ref}>
                  <div className="row-between">
                    <b className="mono">OFFLINE-{o.ref.slice(0, 8).toUpperCase()}</b>
                    <span className="mono">{money(o.totalCents)}</span>
                  </div>
                  <div className="small muted">{fmtTime(o.offlineAt, true)} · {o.staffName}{o.memberNo ? ` · ${o.memberNo}` : ""} · {o.lines.length} {o.lines.length === 1 ? "item" : "items"}</div>
                  {o.staffId !== me.id && <div className="small notice-text">Sends when {o.staffName.split(" ")[0]} signs in on this till.</div>}
                  {o.error && (
                    <div className="error small">
                      {o.error}
                      {lead && <div className="row" style={{ marginTop: 6 }}>
                        <button className="btn small ghost" onClick={() => {
                          if (confirm("Remove this sale from the till? It will NOT be recorded. Only do this if it was rung up by mistake and no money was taken.")) void discardSale(o.ref);
                        }}>Remove</button>
                      </div>}
                    </div>
                  )}
                </li>
              ))}
            </ul>
            {others > 0 && <p className="small muted">Sales are recorded under the person who made them, so each one waits for that person to sign in here.</p>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setOpen(false)}>Close</button>
              <button className="btn primary" disabled={!online || sending} onClick={() => void syncOutbox(me.id, till.tillId)}>
                {sending ? "Sending…" : online ? "Send now" : "Waiting for internet"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

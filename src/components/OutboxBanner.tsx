import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import { getTill } from "../lib/device";
import { useNet } from "../lib/net";
import { discardSale, identifyOrigins, sendAllWaiting, syncOutbox, useOutbox, useSyncState, type OutboxSale } from "../lib/offline";
import { ownSale, sendableHere } from "../lib/outboxRules";
import { fmtTime } from "../lib/checkout";
import { money } from "../lib/products";

// "Offline · 3 sales waiting" in the top bar, with the list behind it.
export default function OutboxBanner() {
  const { state } = useAuth();
  const online = useNet();
  const sending = useSyncState() === "sending";
  const till = getTill();
  const outbox = useOutbox();
  const orgId = state.status === "ready" ? state.staff.organisation_id : "";
  // Everything this business has waiting on this device, also from an earlier till. Another business's sales never show.
  const all = state.status === "ready" ? outbox.filter((o) => ownSale(o, state.staff)) : [];
  const [open, setOpen] = useState(false);
  const unknown = outbox.some((o) => !o.orgId);
  useEffect(() => { if (orgId && online && unknown) void identifyOrigins(orgId).catch(() => undefined); }, [orgId, online, unknown]);
  if (state.status !== "ready" || !till || all.length === 0) return null;
  const me = state.staff;
  const lead = me.role === "owner" || me.role === "manager";
  const problems = all.filter((o) => o.error).length;
  const mine = (o: OutboxSale) => o.staffId === me.id && o.tillId === till.tillId;
  const others = all.filter((o) => !mine(o)).length;
  const canSend = all.some((o) => (lead ? sendableHere(o, till) : mine(o)));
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
                  {!sendableHere(o, till) ? <div className="small notice-text">Made at another shop. Pair this device to a till there to send it.</div>
                    : lead || mine(o) ? null
                    : o.tillId !== till.tillId ? <div className="small notice-text">Made on an earlier till. A manager or owner can send it from here.</div>
                    : <div className="small notice-text">Sends when {o.staffName.split(" ")[0]} signs in on this till, or when a manager sends it.</div>}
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
            {others > 0 && <p className="small muted">{lead ? "Send all now also sends the sales other people made here. Each one stays with the person and the till that made it." : "Each sale is recorded under the person who made it. They sign in here to send it, or a manager can send them all."}</p>}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <button className="btn" onClick={() => setOpen(false)}>Close</button>
              <button className="btn primary" disabled={!online || sending || !canSend} onClick={() => void (lead ? sendAllWaiting(till, me) : syncOutbox(me.id, till.tillId))}>
                {sending ? "Sending…" : online ? (lead && others > 0 ? "Send all now" : "Send now") : "Waiting for internet"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

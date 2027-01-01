import { useState } from "react";
import { Field, Toggle } from "../Controls";
import { Modal } from "./parts";
import { newRef, shopYmd } from "../../lib/checkout";
import { errText, LEAVE_KIND, pay } from "../../lib/payroll";

// One form for your own leave and for leave a manager adds for someone.
export default function LeaveForm({ people, onClose, onDone }: { people?: { id: string; name: string }[]; onClose: () => void; onDone: () => void }) {
  const [ref] = useState(newRef);
  const [f, setF] = useState({ who: people?.[0]?.id ?? "", kind: "annual", from: shopYmd(), to: shopYmd(), half: false, note: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const plain = !["sick", "family", "parental"].includes(f.kind), one = f.from === f.to;
  async function go() { setBusy(true); setError(""); try { await pay("ask_leave", { p_ref: ref, p_staff_id: f.who || null, p_kind: f.kind, p_from: f.from, p_to: f.to, p_half: one && f.half, p_note: plain ? f.note : null }); onDone(); } catch (e) { setError(errText(e)); setBusy(false); } }
  return (
    <Modal title={people ? "Add leave" : "Ask for leave"} onClose={onClose}>
      {people && <Field label="Who"><select className="input" value={f.who} onChange={(e) => setF({ ...f, who: e.target.value })}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>}
      <Field label="Kind of leave"><select className="input" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(LEAVE_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
      <div className="form-row"><Field label="First day"><input type="date" className="input" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} /></Field><Field label="Last day"><input type="date" className="input" value={f.to} min={f.from} onChange={(e) => setF({ ...f, to: e.target.value })} /></Field></div>
      {one && <Toggle label="Only half a day" value={f.half} onChange={(v) => setF({ ...f, half: v })} />}
      {plain ? <Field label="Note (optional)"><input className="input" maxLength={200} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field> : <p className="small muted">{f.kind === "sick" ? "Don't write what is wrong. Show a doctor's note to the manager if it's more than two days." : "No details needed here. Show the manager the paper if they ask."}</p>}
      {error && <div className="error" role="alert">{error}</div>}
      <button className="btn primary block" disabled={busy || !f.from || !f.to || f.to < f.from || (!!people && !f.who)} onClick={() => void go()}>{busy ? "Sending…" : people ? "Add, then approve it in the list" : "Send request"}</button>
    </Modal>
  );
}

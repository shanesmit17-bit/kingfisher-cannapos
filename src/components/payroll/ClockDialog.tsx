import { useEffect, useState, type FormEvent } from "react";
import Icon from "../Icon";
import { PinInput } from "../PinInput";
import { ACTION_LABEL, clockLater, clockWaiting, tillClock, type ClockAction } from "../../lib/clock";
import { getTill } from "../../lib/device";
import { useNet } from "../../lib/net";
import { checkPin } from "../../lib/offline";
import { clockTime, dayName, errText, hm, type ClockState } from "../../lib/payroll";

type Act = Exclude<ClockAction, "status">;
const NEXT: Record<ClockState["state"], Act[]> = { out: ["in"], in: ["break", "out"], break: ["resume", "out"] };
const DONE: Record<Act, string> = { in: "You're clocked in", break: "Enjoy your break", resume: "Welcome back", out: "You're clocked out" };

// Clock in and out on a till. Anyone who works at this shop can use it; the person selling stays signed in.
export default function ClockDialog({ onClose, me }: { onClose: () => void; me?: { id: string; code: string } }) {
  const till = getTill();
  const online = useNet();
  const [code, setCode] = useState(me?.code ?? "");
  const [pin, setPin] = useState("");
  const [s, setS] = useState<ClockState | null>(null);
  const [did, setDid] = useState<Act | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", esc); return () => window.removeEventListener("keydown", esc); }, [onClose]);
  // Nobody's hours stay on the screen.
  useEffect(() => { if (!s && !offline) return; const t = window.setTimeout(onClose, did ? 8_000 : 30_000); return () => window.clearTimeout(t); }, [s, offline, did, onClose]);
  if (!till) return null;

  async function send(action: ClockAction) {
    if (!till) return;
    setBusy(true); setError("");
    try {
      const r = await tillClock(till, code, pin, action);
      setS(r);
      if (r.ok === false) setError(r.error ?? "That didn't work.");
      else if (action !== "status") setDid(action);
    } catch (e) { setError(errText(e)); if (!s) setPin(""); }
    setBusy(false);
  }
  async function open(e: FormEvent) {
    e.preventDefault();
    if (online) return send("status");
    if (!me || code !== me.code) return setError("The internet is down. Only the person signed in on this till can clock right now. Your manager can add your time later.");
    setBusy(true); setError("");
    const r = await checkPin(me.code, pin);
    setBusy(false);
    if (r.result === "ok") setOffline(true); else { setPin(""); setError(r.result === "wrong" ? "That PIN is wrong." : "Too many wrong PINs. Ask your manager."); }
  }
  const later = (a: "break" | "resume" | "out") => { if (!me) return; clockLater(me.id, a); setDid(a); };
  const last = me && clockWaiting(me.id).at(-1)?.action;

  return (
    <div className="modal pr-clock" role="dialog" aria-modal="true" aria-label="Staff clock" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="row-between"><h2><Icon name="clock" size={22} /> Staff clock</h2><button className="btn small ghost" onClick={onClose} aria-label="Close">✕</button></div>
        {did ? (
          <div className="pr-clock-done" role="status">
            <Icon name="okcircle" size={52} />
            <h3>{DONE[did]}{s ? `, ${s.name.split(" ")[0]}` : ""}</h3>
            <p>{offline ? "Saved on this till. It goes through when the internet is back, and your manager will see it was offline." : <><b>{clockTime(s!.now)}</b> · {hm(s!.minutes_today)} today</>}</p>
            <button className="btn primary block" onClick={onClose}>Done</button>
          </div>
        ) : s || offline ? (
          <>
            {s && <div className={`pr-clock-state ${s.state}`}><b>{s.name}</b><span>{s.state === "out" ? "Not clocked in" : s.state === "in" ? `Working since ${clockTime(s.clock_in!)}` : `On a break since ${clockTime(s.since!)}`}</span><small>{hm(s.minutes_today)} today</small></div>}
            {s && s.missing > 0 && <div className="notice small">You forgot to clock out on {s.missing} shift{s.missing === 1 ? "" : "s"}. Tell your manager what time you left.</div>}
            {s?.next_shift && s.state === "out" && <p className="small muted">Your next shift: {dayName(s.next_shift.day)}, {s.next_shift.start} to {s.next_shift.end}</p>}
            {error && <div className="error" role="alert">{error}</div>}
            <div className="pr-clock-acts">
              {(s ? NEXT[s.state] : last === "break" ? (["resume", "out"] as Act[]) : (["break", "resume", "out"] as Act[])).map((a) => (
                <button key={a} className={`btn big ${a === "in" || a === "resume" ? "green" : a === "out" ? "ember" : ""}`} disabled={busy} onClick={() => (s ? void send(a) : later(a as "break"))}>{ACTION_LABEL[a]}</button>))}
            </div>
          </>
        ) : (
          <form className="form" onSubmit={(e) => void open(e)}>
            <p className="muted small">Clocking here doesn't change who is selling on this till.</p>
            <div className="field"><label htmlFor="ck-code">Staff ID</label><input id="ck-code" className="input staff-id" autoCapitalize="characters" autoComplete="off" placeholder="GSBT02" value={code} onChange={(e) => setCode(e.target.value.toUpperCase().trim())} autoFocus={!me} /></div>
            <div className="field"><label htmlFor="ck-pin">PIN</label><PinInput id="ck-pin" value={pin} onChange={setPin} /></div>
            {error && <div className="error" role="alert">{error}</div>}
            <button className="btn primary block" disabled={busy || pin.length !== 6 || !code}>{busy ? "Checking…" : "Next"}</button>
          </form>
        )}
      </div>
    </div>
  );
}

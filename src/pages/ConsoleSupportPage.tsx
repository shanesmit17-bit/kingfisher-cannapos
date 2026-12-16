import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import Icon from "../components/Icon";
import { Tile } from "./ConsolePage";
import { friendlyError, supabase } from "../lib/supabase";
import { fmtWhen, KIND_LABEL, shotUrl, STATUS_LABEL, type Ticket, type TicketKind, type TicketStatus } from "../lib/support";

// KingFisher Console > Support inbox (Shane only): every request from shops and suppliers, with screenshot and device details.
interface Row { id: string; ticket_no: string; kind: TicketKind; subject: string; status: TicketStatus; priority: "normal" | "urgent"; unread: boolean; reporter_name: string; reporter_role: string; business: string | null; page_path: string | null; has_shot: boolean; created_at: string; updated_at: string }
interface Data { totals: { open: number; unread: number; urgent: number; week: number; closed_week: number }; tickets: Row[] }
const ROLE: Record<string, string> = { owner: "Owner", manager: "Manager", budtender: "Budtender", supplier: "Supplier", support: "Support" };

export default function ConsoleSupportPage() {
  const [filter, setFilter] = useState<"open" | "answered" | "closed" | "all">("open");
  const [d, setD] = useState<Data | null>(null);
  const [open, setOpen] = useState<Ticket | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const { data, error: err } = await supabase.rpc("console_support", { p_filter: filter });
    if (err) return setError(friendlyError(err));
    setD(data as Data);
  }, [filter]);
  useEffect(() => { void load(); }, [load]);
  async function pick(id: string) {
    const { data, error: err } = await supabase.rpc("console_support_ticket", { p_id: id });
    if (err) return setError(friendlyError(err));
    setOpen(data as Ticket); void load();
  }
  if (!d) return error ? <div className="error">{error}</div> : <p className="muted">Loading the inbox…</p>;
  const t = d.totals;
  return (
    <>
      <div className="console-hero">
        <div>
          <div className="row" style={{ gap: 10 }}><span className="su-badge"><Icon name="crown" size={13} />Super user</span><Link className="small" to="/console">← Licences</Link></div>
          <h1 style={{ marginTop: 8 }}>Support inbox</h1>
          <p className="muted" style={{ marginTop: 6, maxWidth: 680 }}>Problems, questions and ideas from shops and suppliers, with their screenshot, screen and device. Reply here: they see it under <b>My requests</b>.</p>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="grid tiles console-tiles">
        <Tile label="Open" value={t.open} sub="Waiting on KingFisher" tone={t.open ? "warn" : undefined} onClick={() => setFilter("open")} />
        <Tile label="Unread" value={t.unread} sub="New or with a new message" tone={t.unread ? "warn" : undefined} onClick={() => setFilter("open")} />
        <Tile label="Urgent" value={t.urgent} sub="Marked urgent" tone={t.urgent ? "danger" : undefined} onClick={() => setFilter("open")} />
        <Tile label="This week" value={t.week} sub={`${t.closed_week} closed`} onClick={() => setFilter("all")} />
      </div>
      <div className="cm-grid">
        <section className="card">
          <div className="cm-head">
            <h3>Requests</h3>
            <div className="seg-tabs" role="group" aria-label="Show">
              {(["open", "answered", "closed", "all"] as const).map((k) => <button key={k} aria-pressed={filter === k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{k === "open" ? "Open" : k === "answered" ? "Answered" : k === "closed" ? "Closed" : "All"}</button>)}
            </div>
          </div>
          {d.tickets.length === 0 ? <p className="muted" style={{ padding: "12px 0" }}>Nothing here. Inbox zero! 🎉</p> : (
            <ul className="cs-list">{d.tickets.map((r) => {
              const [label, cls] = STATUS_LABEL[r.status];
              return (
                <li key={r.id}><button className={`${open?.id === r.id ? "on" : ""}${r.unread ? " unread" : ""}`} onClick={() => void pick(r.id)}>
                  <span className="cs-top">{r.unread && <i className="help-dot inline" aria-label="Unread" />}<b>{r.subject}</b>{r.priority === "urgent" && <span className="badge danger">Urgent</span>}</span>
                  <small>{r.ticket_no} · {r.business ?? "–"} · {r.reporter_name} ({ROLE[r.reporter_role] ?? r.reporter_role}) · {KIND_LABEL[r.kind]}{r.has_shot ? " · 📷" : ""}</small>
                  <span className="cs-meta"><span className={`badge ${cls}`}>{label}</span><small>{fmtWhen(r.updated_at)}</small></span>
                </button></li>
              );
            })}</ul>
          )}
        </section>
        {open ? <TicketPanel key={open.id} t={open} onChange={(x) => { setOpen(x); void load(); }} onClose={() => setOpen(null)} />
          : <aside className="card cm-empty"><Icon name="chat" size={28} /><p className="muted">Pick a request to read it and reply.</p></aside>}
      </div>
    </>
  );
}

function TicketPanel({ t, onChange, onClose }: { t: Ticket; onChange: (t: Ticket) => void; onClose: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shot, setShot] = useState<string | null>(null);
  useEffect(() => { if (t.screenshot_path) void shotUrl(t.screenshot_path).then(setShot); }, [t.screenshot_path]);
  async function act(action: string, p: Record<string, unknown>) {
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("console_support_action", { p_id: t.id, p_action: action, p });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    onChange(data as Ticket); if (action === "reply") setText("");
  }
  const reply = (e: FormEvent, close = false) => { e.preventDefault(); void act("reply", { body: text.trim(), close }); };
  const dv = t.device as Record<string, unknown>;
  const errs = (dv.errors as { at: string; message: string }[] | undefined) ?? [];
  return (
    <aside className="card cm-detail cs-detail">
      <div className="cm-dhead" style={{ gridTemplateColumns: "minmax(0, 1fr) auto" }}>
        <div><small className="muted">{t.ticket_no} · {KIND_LABEL[t.kind]}</small><h2>{t.subject}</h2>
          <span className={`badge ${STATUS_LABEL[t.status][1]}`}>{STATUS_LABEL[t.status][0]}</span></div>
        <button className="btn small ghost" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <p className="small"><b>{t.reporter_name}</b> ({ROLE[t.reporter_role] ?? t.reporter_role}) · {t.business ?? t.supplier ?? "–"}{t.shop ? ` · ${t.shop}` : ""}{t.email ? <> · <a href={`mailto:${t.email}?subject=${encodeURIComponent(`${t.ticket_no}: ${t.subject}`)}`}>{t.email}</a></> : null}</p>
      <div className="cm-actions">
        <button className="btn small" disabled={busy} onClick={() => void act("priority", { priority: t.priority === "urgent" ? "normal" : "urgent" })}>{t.priority === "urgent" ? "Not urgent" : "Mark urgent"}</button>
        {t.status !== "waiting" && t.status !== "closed" && <button className="btn small" disabled={busy} onClick={() => void act("status", { status: "waiting" })}>Waiting for them</button>}
        {t.status !== "closed" ? <button className="btn small ghost" disabled={busy} onClick={() => void act("status", { status: "closed" })}>Close</button>
          : <button className="btn small" disabled={busy} onClick={() => void act("status", { status: "open" })}>Reopen</button>}
      </div>
      <section className="mk-thread sp-thread cs-thread">
        <ul>
          <li><div className="bubble">{t.body}</div><small>{t.reporter_name} · {fmtWhen(t.created_at)}</small></li>
          {t.messages.map((m, i) => <li key={i} className={m.from === "kingfisher" ? "me" : ""}><div className="bubble">{m.body}</div><small>{m.author} · {fmtWhen(m.at)}</small></li>)}
        </ul>
        <form onSubmit={reply} className="cs-reply">
          <textarea className="input" rows={3} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} placeholder={`Reply to ${t.reporter_name.split(" ")[0]}…`} aria-label="Reply" />
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy || !text.trim()}>Send reply</button>
            <button type="button" className="btn" disabled={busy || !text.trim()} onClick={(e) => reply(e as unknown as FormEvent, true)}>Reply and close</button>
          </div>
        </form>
        {error && <div className="error" role="alert">{error}</div>}
      </section>
      <h4>Screenshot</h4>
      {shot ? <a href={shot} target="_blank" rel="noreferrer" className="sp-shot"><img src={shot} alt="Screenshot from the request" /></a> : <p className="small muted">{t.screenshot_path ? "Loading…" : "None sent."}</p>}
      <h4>Device</h4>
      <dl className="mk-dl compact">
        {([["Screen", t.page_path], ["Browser", dv.browser], ["System", dv.os], ["Screen size", dv.screen], ["Touch", dv.touch ? "Yes" : "No"], ["Online", dv.online === false ? "Offline" : "Online"],
          ["Till", dv.till], ["App version", dv.app], ["Language", dv.language]] as [string, unknown][]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v == null || v === "" ? "–" : String(v)}</dd></div>)}
      </dl>
      {errs.length > 0 && (<>
        <h4>Recent errors on the device</h4>
        <ul className="cs-errs">{errs.map((x, i) => <li key={i}><code>{x.message}</code><small>{fmtWhen(x.at)}</small></li>)}</ul>
      </>)}
    </aside>
  );
}

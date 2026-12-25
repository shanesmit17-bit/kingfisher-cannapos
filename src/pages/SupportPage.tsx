import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import Icon from "../components/Icon";
import { supportBase, useAudience } from "../components/HelpCenter";
import { friendlyError, supabase } from "../lib/supabase";
import { fmtWhen, KIND_LABEL, openHelp, shotUrl, STATUS_LABEL, type Ticket, type TicketRow } from "../lib/support";

// "My requests": what you've sent KingFisher support, and the replies. Same screen for staff and suppliers.
export default function SupportPage() {
  const { id } = useParams();
  return id ? <TicketView key={id} id={id} /> : <TicketList />;
}

function TicketList() {
  const who = useAudience();
  const [rows, setRows] = useState<TicketRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    void supabase.rpc("my_support_tickets").then(({ data, error: err }) => { if (err) setError(friendlyError(err)); else setRows((data ?? []) as TicketRow[]); });
  }, []);
  return (
    <>
      <div className="ph">
        <div><h1>My requests</h1><p>Problems, questions and ideas you've sent to KingFisher support.</p></div>
        <div className="ph-actions">
          <Link className="btn" to={who === "supplier" ? "/supplier/help" : "/help"}><Icon name="doc" size={17} />Help centre</Link>
          <button className="btn primary" onClick={() => openHelp("report")}><Icon name="plus" size={17} />New request</button>
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {rows && rows.length === 0 ? (
        <div className="card empty-hero">
          <img src="/brand/kingfisher-mark-hd.webp" alt="" width={84} />
          <h3>No requests yet</h3>
          <p className="muted">Something not working, or not sure how? Tap the <b>?</b> button on the screen where it happens and we'll take it from there.</p>
        </div>
      ) : (
        <section className="card sp-tickets">
          {!rows ? <p className="muted">Loading…</p> : (
            <ul>{rows.map((t) => {
              const [label, cls] = STATUS_LABEL[t.status];
              return (
                <li key={t.id} className={t.unread ? "unread" : ""}>
                  <Link to={`${supportBase(who)}/${t.id}`}>
                    <span className="sp-kind">{t.unread && <i className="help-dot inline" aria-label="New reply" />}{t.ticket_no}</span>
                    <span className="sp-sub"><b>{t.subject}</b><small>{KIND_LABEL[t.kind]} · sent {fmtWhen(t.created_at)}{t.replies ? ` · ${t.replies} message${t.replies === 1 ? "" : "s"}` : ""}</small></span>
                    <span className={`badge ${cls}`}>{t.unread ? "New reply" : label}</span>
                    <Icon name="right" size={16} />
                  </Link>
                </li>
              );
            })}</ul>
          )}
        </section>
      )}
    </>
  );
}

function TicketView({ id }: { id: string }) {
  const who = useAudience();
  const [t, setT] = useState<Ticket | null>(null);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [shot, setShot] = useState<string | null>(null);
  useEffect(() => {
    void supabase.rpc("my_support_ticket", { p_id: id }).then(({ data, error: err }) => {
      if (err) return setError(friendlyError(err));
      const x = data as Ticket; setT(x);
      if (x.screenshot_path) void shotUrl(x.screenshot_path).then(setShot);
    });
  }, [id]);
  async function send(e: FormEvent | null, close = false) {
    e?.preventDefault();
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("support_reply", { p_id: id, p_body: text.trim(), p_close: close });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setT(data as Ticket); setText("");
  }
  if (!t) return error ? <div className="error" role="alert">{error}</div> : <p className="muted">Loading…</p>;
  const [label, cls] = STATUS_LABEL[t.status];
  return (
    <>
      <div className="ph">
        <div><Link to={supportBase(who)} className="small muted back">← My requests</Link>
          <h1>{t.subject} <span className={`badge ${cls}`} style={{ verticalAlign: "middle" }}>{label}</span></h1>
          <p>{t.ticket_no} · {KIND_LABEL[t.kind]} · sent {fmtWhen(t.created_at)}</p></div>
        {t.status !== "closed" && <div className="ph-actions"><button className="btn" disabled={busy} onClick={() => void send(null, true)}><Icon name="verified" size={17} />It's sorted, close it</button></div>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="sp-ticket">
        <section className="card mk-thread sp-thread">
          <ul>
            <li className="me"><div className="bubble">{t.body}</div><small>{t.reporter_name} · {fmtWhen(t.created_at)}</small></li>
            {t.messages.map((m, i) => (
              <li key={i} className={m.from === "user" ? "me" : "kf"}>
                {m.from === "kingfisher" && <span className="sp-kf"><img src="/brand/kingfisher-mark-hd.webp" alt="" width={22} />KingFisher Support</span>}
                <div className="bubble">{m.body}</div><small>{m.from === "user" ? m.author : ""}{m.from === "user" ? " · " : ""}{fmtWhen(m.at)}</small>
              </li>
            ))}
          </ul>
          {t.status === "closed" ? <p className="small muted">This request is closed. Add a message below to open it again.</p>
            : t.messages.length === 0 ? <p className="small muted">KingFisher support usually replies within one working day. You'll see a dot on the Help button when they do.</p> : null}
          <form onSubmit={(e) => void send(e)} className="mk-send">
            <input className="input" value={text} maxLength={4000} onChange={(e) => setText(e.target.value)} placeholder="Add a message…" aria-label="Message" />
            <button className="btn primary" disabled={busy || !text.trim()}>Send</button>
          </form>
        </section>
        <aside className="card sp-details">
          <h4>Sent with your request</h4>
          {shot ? <a href={shot} target="_blank" rel="noreferrer" className="sp-shot"><img src={shot} alt="Your screenshot" /></a> : <p className="small muted">No screenshot.</p>}
          <dl className="mk-dl compact">
            <div><dt>Screen</dt><dd>{t.page_path ?? "–"}</dd></div>
            <div><dt>Device</dt><dd>{String(t.device.browser ?? "–")} · {String(t.device.os ?? "")}</dd></div>
            <div><dt>App version</dt><dd>{String(t.device.app ?? "–")}</dd></div>
          </dl>
        </aside>
      </div>
    </>
  );
}

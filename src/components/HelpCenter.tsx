import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import Icon from "./Icon";
import { useAuth } from "../lib/auth";
import { friendlyError, supabase } from "../lib/supabase";
import { ARTICLES, articleFor, forAudience, searchArticles, TOPICS, type Article, type Audience } from "../help/articles";
import { captureScreen, deviceInfo, HELP_EVENT, KIND_LABEL, openHelp, uploadShot, type Ticket, type TicketKind } from "../lib/support";
import { hasTour, restartTour } from "./Tour";

// Who the help is for: the signed-in staff role, or a market supplier.
export function useAudience(): Audience {
  const { state } = useAuth();
  if (state.status === "supplier") return "supplier";
  if (state.status === "ready") return state.staff.role === "owner" ? "owner" : state.staff.role === "manager" ? "manager" : "budtender";
  return "budtender";
}
export const helpBase = (who: Audience) => (who === "supplier" ? "/supplier/help" : "/help");
export const supportBase = (who: Audience) => (who === "supplier" ? "/supplier/support" : "/support");

// **bold** in help text.
export function Rich({ text }: { text: string }) {
  const parts = text.split(/\*\*(.+?)\*\*/g);
  return <>{parts.map((p, i) => (i % 2 ? <b key={i}>{p}</b> : p))}</>;
}
export function ArticleBody({ a }: { a: Article }) {
  return (
    <div className="hc-body">
      {a.body.map((b, i) => (
        <div key={i}>
          {b.h && <h3>{b.h}</h3>}
          {b.p && <p><Rich text={b.p} /></p>}
          {b.steps && <ol className="hc-steps">{b.steps.map((s, j) => <li key={j}><span>{j + 1}</span><p><Rich text={s} /></p></li>)}</ol>}
          {b.list && <ul className="hc-list">{b.list.map((s, j) => <li key={j}><Rich text={s} /></li>)}</ul>}
          {b.tip && <p className="hc-tip"><Icon name="spark" size={16} /><span><Rich text={b.tip} /></span></p>}
        </div>
      ))}
    </div>
  );
}

// The "?" button: help for this screen, search, report a problem.
export function HelpButton({ dark }: { dark?: boolean }) {
  const unread = useUnreadReplies();
  return (
    <button className={`help-btn${dark ? " dark" : ""}`} data-tour="help" onClick={() => openHelp("help")} aria-label={unread ? "Help and support: KingFisher replied" : "Help and support"} title="Help and support">
      <span aria-hidden>?</span><span className="help-label">Help</span>{unread > 0 && <i className="help-dot" aria-hidden />}
    </button>
  );
}

// A dot on the Help button when KingFisher has replied. Checked on load and when the app comes back into view.
function useUnreadReplies() {
  const [n, setN] = useState(0);
  const loc = useLocation();
  useEffect(() => {
    let live = true;
    const check = () => void supabase.rpc("my_support_tickets").then(({ data }) => { if (live) setN(((data ?? []) as { unread: boolean }[]).filter((t) => t.unread).length); });
    check();
    const vis = () => { if (document.visibilityState === "visible") check(); };
    document.addEventListener("visibilitychange", vis);
    return () => { live = false; document.removeEventListener("visibilitychange", vis); };
  }, [loc.pathname.startsWith("/support") || loc.pathname.startsWith("/supplier/support")]);
  return n;
}

// Mounted once per shell: the help drawer and the report dialog.
export function HelpHost() {
  const [mode, setMode] = useState<"" | "help" | "report">("");
  const [shot, setShot] = useState<Blob | null>(null);
  const loc = useLocation();
  useEffect(() => {
    const on = (e: Event) => {
      const want = (e as CustomEvent<"help" | "report">).detail;
      if (want === "report") {
        // Take the picture first, without the help drawer in it.
        setMode("");
        requestAnimationFrame(() => requestAnimationFrame(() => {
          void captureScreen().then((b) => { setShot(b); setMode("report"); });
        }));
      } else setMode("help");
    };
    window.addEventListener(HELP_EVENT, on);
    return () => window.removeEventListener(HELP_EVENT, on);
  }, []);
  useEffect(() => { setMode((m) => (m === "help" ? "" : m)); }, [loc.pathname]);
  if (mode === "help") return <HelpDrawer onClose={() => setMode("")} />;
  if (mode === "report") return <ReportDialog shot={shot} onClose={() => { setMode(""); setShot(null); }} />;
  return null;
}

function HelpDrawer({ onClose }: { onClose: () => void }) {
  const loc = useLocation();
  const who = useAudience();
  const [q, setQ] = useState("");
  const here = articleFor(loc.pathname);
  const herefits = here && here.who.includes(who) ? here : undefined;
  const results = useMemo(() => searchArticles(q, who), [q, who]);
  const popular = forAudience(who).filter((a) => a.slug !== herefits?.slug).slice(0, 4);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  const base = helpBase(who);
  return (
    <div className="hc-wrap" data-no-shot onClick={onClose}>
      <aside className="hc-drawer" role="dialog" aria-modal="true" aria-label="Help" onClick={(e) => e.stopPropagation()}>
        <header className="hc-head">
          <img src="/brand/kingfisher-mark-hd.webp" alt="" width={40} />
          <div><b>Help &amp; support</b><small>How-tos, answers and a direct line to KingFisher</small></div>
          <button className="btn small ghost" onClick={onClose} aria-label="Close help">✕</button>
        </header>
        <div className="hc-search">
          <Icon name="search" size={18} />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={who === "supplier" ? "Search help, e.g. listing, order" : "Search help, e.g. refund, stock take"} aria-label="Search help" />
        </div>
        <div className="hc-scroll">
          {q ? (
            results.length ? <ul className="hc-links">{results.map((a) => <ArticleLink key={a.slug} a={a} base={base} />)}</ul>
              : <p className="muted small" style={{ padding: "4px 2px" }}>No article matches “{q}”. Ask us instead: we answer every request.</p>
          ) : (<>
            {herefits && (
              <section className="hc-here">
                <small className="hc-k">On this screen</small>
                <h2>{herefits.title}</h2>
                <ArticleBody a={herefits} />
                {hasTour(loc.pathname) && <button className="btn small" onClick={() => { onClose(); restartTour(loc.pathname); }}><Icon name="target" size={15} />Show me around this screen</button>}
              </section>
            )}
            <small className="hc-k">Popular</small>
            <ul className="hc-links">{popular.map((a) => <ArticleLink key={a.slug} a={a} base={base} />)}</ul>
            <Link className="hc-all" to={base} onClick={onClose}>Browse all {forAudience(who).length} help articles →</Link>
          </>)}
        </div>
        <footer className="hc-foot">
          <button className="btn primary block" onClick={() => openHelp("report")}><Icon name="alert" size={17} />Report a problem or ask a question</button>
          <Link className="btn ghost block" to={supportBase(who)} onClick={onClose}><Icon name="chat" size={17} />My requests</Link>
        </footer>
      </aside>
    </div>
  );
}
function ArticleLink({ a, base }: { a: Article; base: string }) {
  return <li><Link to={`${base}/${a.slug}`}><b>{a.title}</b><small>{a.summary}</small><Icon name="right" size={16} /></Link></li>;
}

// Screens that show member details: the screenshot is off unless the person turns it on.
const PRIVATE = ["/members", "/approvals", "/tabs", "/checkout"];

function ReportDialog({ shot, onClose }: { shot: Blob | null; onClose: () => void }) {
  const loc = useLocation();
  const who = useAudience();
  const [kind, setKind] = useState<TicketKind>("problem");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [withShot, setWithShot] = useState(!!shot && !PRIVATE.some((p) => loc.pathname.startsWith(p)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Ticket | null>(null);
  const preview = useMemo(() => (shot ? URL.createObjectURL(shot) : null), [shot]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const device = useMemo(() => deviceInfo(), []);

  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const path = withShot && shot ? await uploadShot(shot).catch(() => null) : null;
      const { data, error: err } = await supabase.rpc("report_problem", { p: { kind, subject: subject.trim(), body: body.trim(), page_path: loc.pathname, device, screenshot_path: path } });
      if (err) throw err;
      setDone(data as Ticket);
    } catch (x) {
      setError(friendlyError(x as Error));
    } finally { setBusy(false); }
  }

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Report a problem" data-no-shot>
      {done ? (
        <div className="modal-card rp-done">
          <span className="rp-ok"><Icon name="verified" size={30} /></span>
          <h2>Thanks, we've got it</h2>
          <p className="muted">Your request <b>{done.ticket_no}</b> is with KingFisher support. We reply under <b>My requests</b>, and a dot shows on the Help button when we have.</p>
          <div className="row" style={{ gap: 8, justifyContent: "center" }}>
            <Link className="btn" to={`${supportBase(who)}/${done.id}`} onClick={onClose}>View request</Link>
            <button className="btn primary" onClick={onClose}>Done</button>
          </div>
        </div>
      ) : (
        <form className="modal-card form rp-card" onSubmit={(e) => void send(e)}>
          <div className="row-between">
            <div><div className="eyebrow">KingFisher support</div><h3 style={{ marginTop: 6 }}>Tell us what happened</h3></div>
            <button type="button" className="btn small ghost" onClick={onClose} aria-label="Close">✕</button>
          </div>
          <div className="segmented rp-kinds" role="radiogroup" aria-label="What is it?">
            {(Object.keys(KIND_LABEL) as TicketKind[]).map((k) => <button type="button" key={k} role="radio" aria-checked={kind === k} onClick={() => setKind(k)}>{KIND_LABEL[k]}</button>)}
          </div>
          <div className="field"><label htmlFor="rp-s">Short title</label>
            <input id="rp-s" className="input" required minLength={3} maxLength={120} value={subject} onChange={(e) => setSubject(e.target.value)}
              placeholder={kind === "problem" ? "e.g. Receipt didn't print" : kind === "question" ? "e.g. How do I change a member's limit?" : "e.g. Show low stock on the till"} /></div>
          <div className="field"><label htmlFor="rp-b">{kind === "problem" ? "What were you doing, and what went wrong?" : kind === "question" ? "Your question" : "Your idea"}</label>
            <textarea id="rp-b" className="input" required rows={4} maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} /></div>
          {shot && preview && (
            <div className={`rp-shot${withShot ? " on" : ""}`}>
              <img src={preview} alt="Screenshot of this screen" />
              <label className="rp-check"><input type="checkbox" checked={withShot} onChange={(e) => setWithShot(e.target.checked)} />
                <span><b>Include this screenshot</b><small>Only KingFisher support sees it. Leave it off if it shows a member's private details.</small></span></label>
            </div>
          )}
          <p className="small muted rp-meta"><Icon name="shield" size={14} />Also sent: this screen ({loc.pathname}), {String(device.browser)} on {String(device.os)}, screen {String(device.screen)}, app version {String(device.app)}.</p>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row" style={{ gap: 8 }}><button className="btn primary" disabled={busy}>{busy ? "Sending…" : "Send to KingFisher"}</button><button type="button" className="btn ghost" onClick={onClose}>Cancel</button></div>
        </form>
      )}
    </div>
  );
}

// Help centre screen: /help and /help/:slug (and the same under /supplier/help).
export function HelpHome({ slug }: { slug?: string }) {
  const who = useAudience();
  const base = helpBase(who);
  const [q, setQ] = useState("");
  const list = forAudience(who);
  const article = slug ? ARTICLES.find((a) => a.slug === slug && a.who.includes(who)) : undefined;
  const results = useMemo(() => searchArticles(q, who), [q, who]);
  if (slug) {
    if (!article) return <div className="card empty-hero"><h3>That article isn't here</h3><Link className="btn" to={base}>All help articles</Link></div>;
    const related = list.filter((a) => a.topic === article.topic && a.slug !== article.slug).slice(0, 4);
    return <HelpArticle a={article} related={related} base={base} />;
  }
  const topics = [...new Set(list.map((a) => a.topic))];
  return (
    <>
      <section className="hc-hero">
        <div>
          <div className="eyebrow">CannaPOS help centre</div>
          <h1>How can we help?</h1>
          <div className="mk-search">
            <Icon name="search" size={19} />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={who === "supplier" ? "Search, e.g. listing photos, orders, verified" : "Search, e.g. refund, stock take, printer"} aria-label="Search help" />
            {q && <button onClick={() => setQ("")} aria-label="Clear search">✕</button>}
          </div>
        </div>
        <img className="mk-bird" src="/brand/kingfisher-mark-hd.webp" alt="" width={220} />
      </section>
      {q ? (
        <section className="card"><h3>{results.length ? `${results.length} article${results.length === 1 ? "" : "s"}` : "Nothing found"}</h3>
          {results.length ? <ul className="hc-links big">{results.map((a) => <ArticleLink key={a.slug} a={a} base={base} />)}</ul>
            : <p className="muted">Ask us instead: <button className="linkbtn" onClick={() => openHelp("report")}>send a question</button>.</p>}
        </section>
      ) : (
        <div className="hc-topics">
          {topics.map((t) => <TopicCard key={t} name={t} articles={list.filter((a) => a.topic === t)} base={base} />)}
        </div>
      )}
      <StillStuck />
    </>
  );
}
function TopicCard({ name, articles, base }: { name: string; articles: Article[]; base: string }) {
  const meta = TOPIC_META[name];
  return (
    <section className="card hc-topic">
      <header><span className="ic">{meta && <Icon name={meta.icon} size={20} />}</span><div><h3>{name}</h3>{meta && <small>{meta.blurb}</small>}</div></header>
      <ul>{articles.map((a) => <li key={a.slug}><Link to={`${base}/${a.slug}`}>{a.title}</Link></li>)}</ul>
    </section>
  );
}
const TOPIC_META = Object.fromEntries(TOPICS.map((t) => [t.name, t]));

function HelpArticle({ a, related, base }: { a: Article; related: Article[]; base: string }) {
  const [vote, setVote] = useState<"" | "yes" | "no">(() => (localStorage.getItem(`cannapos.helpVote.${a.slug}`) as "" | "yes" | "no") ?? "");
  const cast = (v: "yes" | "no") => { setVote(v); try { localStorage.setItem(`cannapos.helpVote.${a.slug}`, v); } catch { /* private mode */ } };
  return (
    <div className="hc-article-wrap">
      <article className="card hc-article">
        <Link to={base} className="small muted back">← Help centre</Link>
        <small className="hc-k" style={{ marginTop: 14 }}>{a.topic}</small>
        <h1>{a.title}</h1>
        <p className="hc-sum">{a.summary}</p>
        <ArticleBody a={a} />
        <div className="hc-vote">
          {vote ? <span className="muted">{vote === "yes" ? "Glad it helped!" : "Sorry about that. Tell us what was missing and we'll help directly."}</span> : (<>
            <span>Did this help?</span>
            <button className="btn small" onClick={() => cast("yes")}>Yes</button>
            <button className="btn small" onClick={() => cast("no")}>Not really</button>
          </>)}
          {vote === "no" && <button className="btn small primary" onClick={() => openHelp("report")}>Ask KingFisher</button>}
        </div>
      </article>
      <aside className="hc-side">
        {related.length > 0 && <section className="card"><h4>Related</h4><ul className="hc-links">{related.map((r) => <ArticleLink key={r.slug} a={r} base={base} />)}</ul></section>}
        <StillStuck compact />
      </aside>
    </div>
  );
}

function StillStuck({ compact }: { compact?: boolean }): ReactNode {
  const who = useAudience();
  return (
    <section className={`card hc-stuck${compact ? " compact" : ""}`}>
      <span className="ic"><Icon name="chat" size={22} /></span>
      <div><h3>Still stuck?</h3><p className="muted">Send us a message from any screen with the <b>?</b> button. A screenshot and your device details go with it, so we can fix it faster.</p></div>
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button className="btn primary" onClick={() => openHelp("report")}>Report a problem</button>
        <Link className="btn" to={supportBase(who)}>My requests</Link>
      </div>
    </section>
  );
}

export function HelpRoute() {
  const { slug } = useParams();
  return <HelpHome key={slug ?? "home"} slug={slug} />;
}

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { supabase, friendlyError, type Shop, type Staff } from "../lib/supabase";
import { SHOP_TZ, RANGE_LABEL, reportBounds, fmtTime, type Range } from "../lib/checkout";
import { money } from "../lib/products";
import Bars from "../components/Bars";
import Stat from "../components/Stat";
import type { Report } from "./ReportsPage";

const DAYS = [["mon", "Monday"], ["tue", "Tuesday"], ["wed", "Wednesday"], ["thu", "Thursday"], ["fri", "Friday"], ["sat", "Saturday"], ["sun", "Sunday"], ["hol", "Public holidays"]] as const;
type DayKey = (typeof DAYS)[number][0];
interface Hours { open: boolean; from: string; to: string }

const TEXT_FIELDS = ["name", "legal_name", "reg_number", "vat_number", "licence_number", "address", "phone", "email", "website", "facebook", "instagram", "tiktok", "whatsapp"] as const;
type Field = (typeof TEXT_FIELDS)[number];
type Form = Record<Field, string> & { code: string; hours: Record<DayKey, Hours> };

interface Till { id: string; name: string; registered_at: string; last_seen_at: string | null; revoked_at: string | null }
interface Presence { staff_id: string; last_seen_at: string; signed_out_at: string | null }

function hoursFrom(o: Record<string, string> | null | undefined): Record<DayKey, Hours> {
  const out = {} as Record<DayKey, Hours>;
  for (const [k] of DAYS) {
    const v = o?.[k];
    const m = v ? /^(\d\d:\d\d)-(\d\d:\d\d)$/.exec(v) : null;
    out[k] = m ? { open: true, from: m[1], to: m[2] } : { open: !o && k !== "hol" && k !== "sun", from: "09:00", to: k === "sat" ? "14:00" : "18:00" };
  }
  return out;
}
function formFrom(s: Shop | null): Form {
  const f = { code: s?.code ?? "", hours: hoursFrom(s?.opening_hours) } as Form;
  for (const k of TEXT_FIELDS) f[k] = ((s?.[k] as string | null | undefined) ?? "").toString();
  return f;
}

// Turn "@handle", "instagram.com/x" or a full link into a proper web link.
function asLink(v: string, site?: "facebook" | "instagram" | "tiktok"): string | null {
  const t = v.trim();
  if (!t) return null;
  if (/^https?:\/\//i.test(t)) return t;
  if (site && /^@?[\w.]+$/.test(t)) {
    const h = t.replace(/^@/, "");
    return site === "tiktok" ? `https://www.tiktok.com/@${h}` : `https://www.${site}.com/${h}`;
  }
  return `https://${t.replace(/^\/+/, "")}`;
}
const PHONE = /^\+?[0-9 ()-]{9,20}$/;

export default function ShopPage() {
  const { id = "new" } = useParams();
  const isNew = id === "new";
  const nav = useNavigate();
  const [shop, setShop] = useState<Shop | null>(null);
  const [f, setF] = useState<Form>(formFrom(null));
  const [staff, setStaff] = useState<Staff[]>([]);
  const [tills, setTills] = useState<Till[]>([]);
  const [presence, setPresence] = useState<Record<string, Presence>>({});
  const [phones, setPhones] = useState<Record<string, string>>({});
  const [tillNames, setTillNames] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(!isNew);

  const load = useCallback(async () => {
    if (isNew) return;
    const [sh, st, ti, pr] = await Promise.all([
      supabase.from("shops").select("*").eq("id", id).maybeSingle(),
      supabase.from("staff").select("*").eq("shop_id", id).order("role").order("full_name"),
      supabase.from("tills").select("id,name,registered_at,last_seen_at,revoked_at").eq("shop_id", id).is("revoked_at", null).order("registered_at"),
      supabase.from("staff_presence").select("staff_id,last_seen_at,signed_out_at").eq("shop_id", id),
    ]);
    setLoading(false);
    const err = sh.error ?? st.error ?? ti.error ?? pr.error;
    if (err) setError(friendlyError(err));
    if (!sh.data) { if (!sh.error) setError("Shop not found."); return; }
    setShop(sh.data as Shop);
    setF(formFrom(sh.data as Shop));
    setStaff((st.data ?? []) as Staff[]);
    setTills((ti.data ?? []) as Till[]);
    setPresence(Object.fromEntries(((pr.data ?? []) as Presence[]).map((p) => [p.staff_id, p])));
  }, [id, isNew]);
  useEffect(() => { void load(); }, [load]);

  const set = (k: Field | "code", v: string) => setF((x) => ({ ...x, [k]: v }));
  const setDay = (k: DayKey, h: Partial<Hours>) => setF((x) => ({ ...x, hours: { ...x.hours, [k]: { ...x.hours[k], ...h } } }));

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(""); setMsg("");
    const vat = f.vat_number.replace(/\s/g, "");
    if (vat && !/^4\d{9}$/.test(vat)) return setError("A South African VAT number is 10 digits and starts with 4.");
    for (const [k, label] of [["phone", "Shop phone"], ["whatsapp", "WhatsApp number"]] as const)
      if (f[k].trim() && !PHONE.test(f[k].trim())) return setError(`${label} doesn't look like a phone number.`);
    if (f.email.trim() && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email.trim())) return setError("Check the shop email address.");
    const hours: Record<string, string> = {};
    for (const [k, label] of DAYS) {
      const h = f.hours[k];
      if (!h.open) continue;
      if (!h.from || !h.to || h.from >= h.to) return setError(`${label}: closing time must be after opening time.`);
      hours[k] = `${h.from}-${h.to}`;
    }
    const clean = (v: string) => v.trim() || null;
    const row = {
      name: f.name.trim(), legal_name: clean(f.legal_name), reg_number: clean(f.reg_number), vat_number: vat || null,
      licence_number: clean(f.licence_number), address: clean(f.address), phone: clean(f.phone), email: clean(f.email)?.toLowerCase() ?? null,
      website: asLink(f.website), facebook: asLink(f.facebook, "facebook"), instagram: asLink(f.instagram, "instagram"),
      tiktok: asLink(f.tiktok, "tiktok"), whatsapp: clean(f.whatsapp), opening_hours: hours,
    };
    setBusy(true);
    if (isNew) {
      const { data: org } = await supabase.rpc("my_org_id");
      const code = f.code.toUpperCase();
      // No .select() here: the new row can't be read back in the same step, so look it up by its code afterwards.
      const { error: err } = await supabase.from("shops").insert({ ...row, organisation_id: org, code });
      if (err) { setBusy(false); return setError(/duplicate|unique/i.test(err.message) ? "That shop code is already used. Pick another." : friendlyError(err)); }
      const { data } = await supabase.from("shops").select("id").eq("code", code).maybeSingle();
      setBusy(false);
      nav(data ? `/shops/${data.id}` : "/shops", { replace: true });
      return;
    }
    const { error: err } = await supabase.from("shops").update(row).eq("id", id);
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setMsg("Shop details saved.");
    await load();
  }

  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiveCode, setArchiveCode] = useState("");
  const [staffOff, setStaffOff] = useState(false);
  const [openShops, setOpenShops] = useState<number | null>(null);
  const [dzError, setDzError] = useState("");
  const activeStaff = staff.filter((s) => s.active && !s.is_main_admin);
  async function startArchive() {
    setDzError(""); setArchiveCode(""); setStaffOff(false); setConfirmArchive(true); setOpenShops(null);
    const { count } = await supabase.from("shops").select("id", { count: "exact", head: true }).is("archived_at", null);
    setOpenShops(count ?? null);
  }
  async function archive(on: boolean) {
    if (!shop) return;
    setError(""); setMsg(""); setDzError(""); setBusy(true);
    const { error: err } = await supabase.rpc("set_shop_archived", { p_shop_id: shop.id, p_archived: on, p_staff_off: on && staffOff });
    setBusy(false);
    // Archive lives at the bottom of the page: show what happened right there, not only at the top.
    if (err) { if (on) setDzError(friendlyError(err)); else setError(friendlyError(err)); return; }
    setConfirmArchive(false);
    setMsg(on ? `${shop.name} is archived. Its tills are switched off${staffOff && activeStaff.length ? " and so are its staff" : ""}. You can restore it any time.` : "Shop restored. Register a till for it under Tills.");
    await load();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function savePhone(s: Staff) {
    setError(""); setMsg("");
    const v = (phones[s.id] ?? "").trim();
    if (v && !PHONE.test(v)) return setError(`${s.full_name}: that doesn't look like a phone number.`);
    const { error: err } = await supabase.rpc("set_staff_phone", { p_staff_id: s.id, p_phone: v });
    if (err) return setError(friendlyError(err));
    setMsg(`${s.full_name}'s phone saved.`);
    setPhones((p) => { const n = { ...p }; delete n[s.id]; return n; });
    await load();
  }

  async function renameTill(t: Till) {
    setError(""); setMsg("");
    const v = (tillNames[t.id] ?? "").trim();
    if (!v) return setError("Give the till a name.");
    const { error: err } = await supabase.rpc("rename_till", { p_till_id: t.id, p_name: v });
    if (err) return setError(friendlyError(err));
    setMsg(`Till renamed to ${v}.`);
    setTillNames((p) => { const n = { ...p }; delete n[t.id]; return n; });
    await load();
  }

  const onShift = (sid: string) => {
    const p = presence[sid];
    return !!p && !p.signed_out_at && Date.now() - new Date(p.last_seen_at).getTime() < 20 * 60_000;
  };
  const tz = shop?.timezone ?? SHOP_TZ;
  const field = (k: Field, label: string, extra: Record<string, unknown> = {}) => (
    <div className="field"><label htmlFor={`f-${k}`}>{label}</label><input id={`f-${k}`} className="input" value={f[k]} onChange={(e) => set(k, e.target.value)} {...extra} /></div>
  );

  if (loading) return <div className="card empty">Loading the shop…</div>;
  if (!isNew && !shop) return <><Link to="/shops" className="back small muted">← Shops</Link>{error && <div className="error" role="alert">{error}</div>}</>;

  return (
    <>
      <div>
        <Link to="/shops" className="back small muted">← Shops</Link>
        <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "flex-end", marginTop: 8 }}>
          <div>
            <div className="eyebrow">{isNew ? "New shop" : `Shop · ${shop?.code}`}</div>
            <h1 style={{ marginTop: 8 }}>{isNew ? "Add a shop" : shop?.name}</h1>
            {shop?.archived_at && <span className="badge off" style={{ marginTop: 8 }}>Archived</span>}
          </div>
          {shop?.archived_at && <button className="btn primary" disabled={busy} onClick={() => void archive(false)}>Restore shop</button>}
        </div>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {msg && <div className="notice" role="status">{msg}</div>}

      {shop && !shop.archived_at && <Performance shopId={shop.id} tz={tz} />}

      <form className="grid" onSubmit={save}>
        <div className="card">
          <h3>Business</h3>
          <div className="form-row" style={{ marginTop: 16 }}>
            {field("name", "Shop name", { required: true, minLength: 2, maxLength: 120 })}
            {isNew && <div className="field"><label htmlFor="f-code">Shop code (2–4 letters)</label><input id="f-code" className="input mono" maxLength={4} minLength={2} required value={f.code} onChange={(e) => set("code", e.target.value.replace(/[^a-z]/gi, "").toUpperCase())} /></div>}
            {field("legal_name", "Registered company name", { placeholder: "e.g. Green Street (Pty) Ltd" })}
            {field("reg_number", "Company reg number", { placeholder: "2024/123456/07" })}
            <div className="field"><label htmlFor="f-vat">VAT number</label><input id="f-vat" className="input mono" inputMode="numeric" placeholder="4xxxxxxxxx" value={f.vat_number} onChange={(e) => set("vat_number", e.target.value)} /></div>
            {field("licence_number", "Licence or permit number")}
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>The shop name, company name, address, phone and VAT number print on receipts. With a VAT number, receipts say "Tax invoice".</p>
        </div>

        <div className="card">
          <h3>Contact</h3>
          <div className="form-row" style={{ marginTop: 16 }}>
            {field("address", "Street address")}
            {field("phone", "Shop phone", { type: "tel", placeholder: "021 555 1234" })}
            {field("email", "Shop email", { type: "email", placeholder: "hello@yourshop.co.za" })}
            {field("website", "Website", { placeholder: "yourshop.co.za" })}
          </div>
        </div>

        <div className="card">
          <h3>Social media</h3>
          <p className="small muted" style={{ marginTop: 4 }}>Paste a link or just type the @handle.</p>
          <div className="form-row" style={{ marginTop: 16 }}>
            {field("facebook", "Facebook", { placeholder: "@yourshop" })}
            {field("instagram", "Instagram", { placeholder: "@yourshop" })}
            {field("tiktok", "TikTok", { placeholder: "@yourshop" })}
            {field("whatsapp", "WhatsApp number", { type: "tel", placeholder: "082 555 1234" })}
          </div>
        </div>

        <div className="card">
          <h3>Opening hours</h3>
          <ul className="hours">
            {DAYS.map(([k, label]) => {
              const h = f.hours[k];
              return (
                <li key={k}>
                  <label className="check"><input type="checkbox" checked={h.open} onChange={(e) => setDay(k, { open: e.target.checked })} /> <span>{label}</span></label>
                  {h.open ? (
                    <span className="row">
                      <input type="time" className="input" aria-label={`${label} opens`} value={h.from} onChange={(e) => setDay(k, { from: e.target.value })} />
                      <span className="muted">to</span>
                      <input type="time" className="input" aria-label={`${label} closes`} value={h.to} onChange={(e) => setDay(k, { to: e.target.value })} />
                    </span>
                  ) : <span className="muted">Closed</span>}
                </li>
              );
            })}
          </ul>
        </div>

        <div className="row" style={{ justifyContent: "flex-end" }}>
          <button className="btn primary" disabled={busy}>{busy ? "Saving…" : isNew ? "Add shop" : "Save shop details"}</button>
        </div>
      </form>

      {shop && (
        <div className="card table-wrap">
          <div className="row-between"><h3>Team</h3><Link to="/staff" className="btn small">Add or change staff</Link></div>
          {staff.length === 0 ? <div className="empty">No staff in this shop yet.</div> : (
            <table style={{ marginTop: 8 }}>
              <thead><tr><th>Name</th><th>Role</th><th>Code</th><th>Email</th><th>Phone</th><th>Status</th></tr></thead>
              <tbody>
                {staff.map((s) => {
                  const draft = phones[s.id];
                  return (
                    <tr key={s.id}>
                      <td><b>{s.full_name}</b></td>
                      <td><span className={`badge ${s.role}`}>{s.role}</span></td>
                      <td className="mono muted">{s.staff_code}</td>
                      <td className="muted">{s.role !== "budtender" && s.email ? <a href={`mailto:${s.email}`}>{s.email}</a> : "—"}</td>
                      <td>
                        <span className="row" style={{ gap: 6 }}>
                          <input className="input" style={{ minHeight: 38, width: 150 }} type="tel" aria-label={`${s.full_name} phone`} placeholder="Add phone"
                            value={draft ?? s.phone ?? ""} onChange={(e) => setPhones((p) => ({ ...p, [s.id]: e.target.value }))} />
                          {draft !== undefined && draft !== (s.phone ?? "") && <button className="btn small primary" onClick={() => void savePhone(s)}>Save</button>}
                        </span>
                      </td>
                      <td>{!s.active ? <span className="badge off">Inactive</span> : onShift(s.id) ? <span className="badge ok">On shift</span> : <span className="badge off">Off</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      {shop && !shop.archived_at && (
        <div className="card table-wrap">
          <div className="row-between"><h3>Tills</h3><Link to="/tills" className="btn small">Register a till</Link></div>
          {tills.length === 0 ? <div className="empty">No tills yet. Register the counter tablet under Tills.</div> : (
            <table style={{ marginTop: 8 }}>
              <thead><tr><th>Device name</th><th>Registered</th><th>Last used</th></tr></thead>
              <tbody>
                {tills.map((t) => {
                  const draft = tillNames[t.id];
                  return (
                    <tr key={t.id}>
                      <td>
                        <span className="row" style={{ gap: 6 }}>
                          <input className="input" style={{ minHeight: 38, maxWidth: 240 }} maxLength={60} aria-label="Till name" value={draft ?? t.name}
                            onChange={(e) => setTillNames((p) => ({ ...p, [t.id]: e.target.value }))} />
                          {draft !== undefined && draft.trim() !== t.name && <button className="btn small primary" onClick={() => void renameTill(t)}>Rename</button>}
                        </span>
                      </td>
                      <td className="muted">{fmtTime(t.registered_at, true, tz)}</td>
                      <td className="muted">{t.last_seen_at ? fmtTime(t.last_seen_at, true, tz) : "Not yet"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      )}
      {shop && !shop.archived_at && (
        <div className="card danger-zone">
          <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
            <div><h3>Archive this shop</h3><p className="muted small">Its tills switch off and it leaves your menus. Sales history is kept, and you can restore it any time.</p></div>
            {!confirmArchive && <button className="btn danger" onClick={() => void startArchive()}>Archive shop…</button>}
          </div>
          {confirmArchive && openShops === 1 && (
            <div className="dz-confirm">
              <div className="error" role="alert">This is your only open shop, so it can't be archived. Add your new shop first, then archive this one.</div>
              <div><button className="btn ghost" onClick={() => setConfirmArchive(false)}>OK</button></div>
            </div>
          )}
          {confirmArchive && openShops !== 1 && (
            <div className="dz-confirm">
              {activeStaff.length > 0 && (
                <label className="check dz-staff">
                  <input type="checkbox" checked={staffOff} onChange={(e) => setStaffOff(e.target.checked)} />
                  <span>Also switch off its {activeStaff.length === 1 ? "staff member" : `${activeStaff.length} staff`} ({activeStaff.map((s) => s.full_name).join(", ")}). You can switch them on again, or move them to another shop, under People &amp; logins.</span>
                </label>
              )}
              <label htmlFor="dz-code">Type the shop code <b className="mono">{shop.code}</b> to confirm</label>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <input id="dz-code" className="input mono" autoComplete="off" value={archiveCode} onChange={(e) => setArchiveCode(e.target.value.toUpperCase())} style={{ maxWidth: 160 }} />
                <button className="btn danger solid" disabled={busy || archiveCode.trim() !== shop.code || (activeStaff.length > 0 && !staffOff)} onClick={() => void archive(true)}>{busy ? "Archiving…" : `Archive ${shop.name}`}</button>
                <button className="btn ghost" onClick={() => setConfirmArchive(false)}>Keep it open</button>
              </div>
              {activeStaff.length > 0 && !staffOff && <p className="small muted">Tick the box above first: a shop can't be archived while its staff can still sign in to it.</p>}
              {dzError && <div className="error" role="alert">{dzError}</div>}
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Performance({ shopId, tz }: { shopId: string; tz: string }) {
  const [range, setRange] = useState<Range>("today");
  const [rep, setRep] = useState<Report | null>(null);
  const [error, setError] = useState("");
  const gen = useRef(0);
  useEffect(() => {
    const mine = ++gen.current;
    setRep(null); setError("");
    const [from, to] = reportBounds(range, tz);
    void supabase.rpc("sales_report", { p_shop_id: shopId, p_from: from.toISOString(), p_to: to.toISOString() }).then(({ data, error: err }) => {
      if (mine !== gen.current) return;
      if (err) setError(friendlyError(err));
      setRep((data ?? null) as Report | null);
    });
  }, [shopId, range, tz]);
  const net = rep ? Number(rep.sales_cents) - Number(rep.refunds_cents) : 0;
  return (
    <div className="card">
      <div className="row-between" style={{ flexWrap: "wrap", gap: 12 }}>
        <h3>Performance</h3>
        <div className="segmented" role="radiogroup" aria-label="Period">
          {(["today", "week", "month"] as Range[]).map((r) => <button key={r} type="button" role="radio" aria-checked={range === r} onClick={() => setRange(r)}>{RANGE_LABEL[r]}</button>)}
        </div>
      </div>
      {error && <div className="error" role="alert" style={{ marginTop: 12 }}>{error}</div>}
      {!rep && !error && <div className="empty">Loading…</div>}
      {rep && (
        <>
          <div className="stats" style={{ marginTop: 16 }}>
            <Stat tone="" icon="analytics" label="Takings after refunds" to="/reports" value={money(net)} />
            <Stat tone="dark" icon="checkout" label="Sales" to={`/sales?shop=${shopId}`} value={rep.sales_count} />
            <Stat tone="green" icon="members" label="Members served" to="/members" value={rep.members_served} />
          </div>
          <div className="grid report-grid" style={{ marginTop: 16 }}>
            <div><h4 className="small muted" style={{ marginBottom: 10 }}>PER BUDTENDER</h4>
              <Bars label="Sales per budtender" rows={rep.by_staff.map((s) => ({ key: s.staff_id, name: s.staff_name, sub: `${s.sales_count} sales · avg ${money(Number(s.average_cents))}`, cents: Number(s.sales_cents) }))} />
            </div>
            <div><h4 className="small muted" style={{ marginBottom: 10 }}>PER TILL</h4>
              <Bars label="Sales per till" rows={rep.by_till.map((t) => ({ key: t.till_id, name: t.till_name, sub: `${t.sales_count} sales`, cents: Number(t.sales_cents) }))} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

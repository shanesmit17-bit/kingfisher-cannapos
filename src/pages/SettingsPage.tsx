import { useEffect, useMemo, useState, type ReactNode } from "react";
import Icon, { type IconName } from "../components/Icon";
import CategoryIcon from "../components/CategoryIcon";
import { Choice, Field, Toggle } from "../components/Controls";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { DEFAULT_SETTINGS, rememberSettings, type BusinessSettings } from "../lib/settings";

// Business settings (road to launch, step 1): everything that used to be fixed to Green Street's way of working.
type Tab = "business" | "members" | "receipts" | "products" | "privacy";
const TABS: [Tab, string, IconName][] = [
  ["business", "Business", "shops"], ["members", "Members", "members"], ["receipts", "Tax & receipts", "receipt"],
  ["products", "Products", "products"], ["privacy", "Privacy & security", "shield"],
];
interface CatalogueItem { name: string; sell_by: "gram" | "unit"; counts_to_limit: boolean; icon: string; grp: string; added: boolean }
type Draft = Omit<BusinessSettings, "can_edit">;
const numOrNull = (v: string) => (v.trim() === "" ? null : Number(v.replace(",", ".")));

export default function SettingsPage() {
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [tab, setTab] = useState<Tab>("business");
  const [saved, setSaved] = useState<BusinessSettings | null>(null);
  const [d, setD] = useState<Draft>(DEFAULT_SETTINGS);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState("");
  const [cat, setCat] = useState<CatalogueItem[]>([]);
  const [pick, setPick] = useState<string[]>([]);

  const load = (s: BusinessSettings) => { setSaved(s); const { can_edit: _c, ...rest } = s; void _c; setD({ ...DEFAULT_SETTINGS, ...rest }); rememberSettings(s); };
  useEffect(() => {
    if (!token) return;
    void supabase.rpc("business_settings").then(({ data, error: err }) => (err ? setError(friendlyError(err)) : load(data as BusinessSettings)));
    void supabase.rpc("category_catalogue").then(({ data }) => setCat((data as CatalogueItem[] | null) ?? []));
  }, [token]);

  const edit = !!saved?.can_edit;
  const changes = useMemo(() => {
    if (!saved) return {};
    return Object.fromEntries(Object.entries(d).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((saved as unknown as Record<string, unknown>)[k])));
  }, [d, saved]);
  const dirty = Object.keys(changes).length > 0;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }));
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(""), 3500); };

  async function save() {
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("set_business_settings", { p: changes });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    load(data as BusinessSettings);
    flash("Saved. Every till picks this up straight away. ✓");
  }
  async function addCats() {
    setBusy(true); setError("");
    const { data, error: err } = await supabase.rpc("add_starter_categories", { p_names: pick });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setPick([]);
    void supabase.rpc("category_catalogue").then(({ data: c }) => setCat((c as CatalogueItem[] | null) ?? []));
    flash(`${data as number} categor${data === 1 ? "y" : "ies"} added to Inventory.`);
  }
  const groups = [...new Set(cat.map((c) => c.grp))];

  return (
    <>
      <div className="ph">
        <div><h1>Business settings</h1><p>How your business works. Every shop, till and receipt follows these.</p></div>
        {!edit && saved && <span className="pill">Only the owner can change these</span>}
      </div>
      <div className="bs-tabs" role="tablist">
        {TABS.map(([k, l, ic]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}><Icon name={ic} size={17} />{l}</button>)}
      </div>
      {error && <div className="error" role="alert">{error}</div>}

      <fieldset className="bs-body" disabled={!edit || busy}>
        {tab === "business" && (
          <Card icon="shops" title="Who can buy" sub="Clubs sell to members only. Open shops let anyone buy items that don't count to a member limit.">
            <Choice value={d.members_only ? "club" : "open"} onChange={(v) => set("members_only", v === "club")} options={[
              ["club", "Members-only club", "Every sale needs a member"],
              ["open", "Open shop", "Walk-ins can buy accessories, glass and other items; cannabis still needs a member"],
            ]} />
          </Card>
        )}

        {tab === "members" && (<>
          <Card icon="idcard" title="Joining" sub="What new members need before they can buy.">
            <Choice value={d.approval} onChange={(v) => set("approval", v as Draft["approval"])} options={[
              ["review", "A manager approves", "New members wait on the Approvals list"],
              ["instant", "Straight away", "The budtender checks ID at the counter; no approval step"],
            ]} />
            <Toggle label="ID document photo" hint="Photo of the SA ID or passport" value={d.require_id_photo} onChange={(v) => set("require_id_photo", v)} />
            <Toggle label="Member photo" hint="A photo of the member's face" value={d.require_selfie} onChange={(v) => set("require_selfie", v)} />
            <Toggle label="Signature" hint="Signed on the tablet under the privacy notice" value={d.require_signature} onChange={(v) => set("require_signature", v)} />
            <div className="form-row">
              <Field label="Minimum age"><input className="input mono" inputMode="numeric" value={d.min_age} onChange={(e) => set("min_age", Number(e.target.value.replace(/\D/g, "")) || 0)} /></Field>
              <Field label="Member numbers start with"><input className="input mono" maxLength={5} placeholder="Shop code (e.g. GS)" value={d.member_prefix ?? ""} onChange={(e) => set("member_prefix", e.target.value.toUpperCase().replace(/[^A-Z]/g, "") || null)} /></Field>
            </div>
            <p className="small muted bs-eg">Next member number: <b className="mono">{(d.member_prefix || "GS")}-M00413</b></p>
          </Card>
          <Card icon="target" title="Default limits" sub="Given to every new member. Managers can still change one member's limits on their profile. Leave empty for no limit.">
            <div className="form-row">
              <Field label="Per day (grams)"><input className="input mono" inputMode="decimal" placeholder="No limit" value={d.default_daily_limit_g ?? ""} onChange={(e) => set("default_daily_limit_g", numOrNull(e.target.value))} /></Field>
              <Field label="Per month (grams)"><input className="input mono" inputMode="decimal" placeholder="No limit" value={d.default_monthly_limit_g ?? ""} onChange={(e) => set("default_monthly_limit_g", numOrNull(e.target.value))} /></Field>
            </div>
          </Card>
        </>)}

        {tab === "receipts" && (
          <div className="bs-split">
            <div className="bs-col">
              <Card icon="invoice" title="VAT" sub="Changing this updates the VAT on every product.">
                <Toggle label="VAT registered" hint="Receipts become tax invoices once a shop has its VAT number" value={d.vat_registered} onChange={(v) => set("vat_registered", v)} />
                {d.vat_registered && <Field label="VAT rate (%)"><input className="input mono" inputMode="decimal" value={d.vat_rate} onChange={(e) => set("vat_rate", Number(e.target.value.replace(",", ".")) || 0)} /></Field>}
              </Card>
              <Card icon="receipt" title="Receipts" sub="What prints on every slip, in every shop.">
                <Field label="Top line (optional)"><textarea className="input" rows={2} maxLength={200} placeholder="e.g. Private members' club · Members only" value={d.receipt_header ?? ""} onChange={(e) => set("receipt_header", e.target.value || null)} /></Field>
                <Field label="Bottom line (optional)"><textarea className="input" rows={2} maxLength={200} placeholder="Thank you for visiting. Keep this slip for returns." value={d.receipt_footer ?? ""} onChange={(e) => set("receipt_footer", e.target.value || null)} /></Field>
                <Toggle label="KingFisher logo" value={d.receipt_logo} onChange={(v) => set("receipt_logo", v)} />
                <Toggle label="Member number" value={d.receipt_show_member} onChange={(v) => set("receipt_show_member", v)} />
                <Toggle label="Batch numbers" hint="Useful for recalls and lab results" value={d.receipt_show_batch} onChange={(v) => set("receipt_show_batch", v)} />
              </Card>
            </div>
            <SlipPreview d={d} />
          </div>
        )}

        {tab === "products" && (
          <Card icon="products" title="Product categories" sub="Tick what you sell and add it to Inventory. Categories you already have are marked.">
            {groups.map((g) => (
              <div key={g} className="bs-grp">
                <h4>{g}</h4>
                <div className="bs-cats">
                  {cat.filter((c) => c.grp === g).map((c) => {
                    const on = c.added || pick.includes(c.name);
                    return (
                      <button type="button" key={c.name} className={`bs-cat ${c.added ? "have" : on ? "on" : ""}`} aria-pressed={on} disabled={c.added}
                        onClick={() => setPick((p) => (p.includes(c.name) ? p.filter((x) => x !== c.name) : [...p, c.name]))}>
                        <CategoryIcon icon={c.icon} size={22} />
                        <span><b>{c.name}</b><small>{c.sell_by === "gram" ? "by weight" : "by unit"}{c.counts_to_limit ? " · counts to limit" : ""}</small></span>
                        <i aria-hidden>{c.added ? "In use" : on ? "✓" : "+"}</i>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="row"><button type="button" className="btn primary" disabled={pick.length === 0 || busy} onClick={() => void addCats()}>Add {pick.length || ""} to Inventory</button></div>
          </Card>
        )}

        {tab === "privacy" && (<>
          <Card icon="lock" title="Screen lock" sub="Screens lock after this many quiet minutes. Staff unlock with their PIN or password.">
            <Field label="Lock after (minutes)"><input className="input mono" inputMode="numeric" value={d.idle_lock_minutes} onChange={(e) => set("idle_lock_minutes", Number(e.target.value.replace(/\D/g, "")) || 0)} /></Field>
          </Card>
          <Card icon="shield" title="Keeping member data" sub="The nightly privacy clean-up follows these, in line with your privacy notice (POPIA).">
            <div className="form-row">
              <Field label="Archive members who haven't visited for (months)"><input className="input mono" inputMode="numeric" value={d.archive_after_months} onChange={(e) => set("archive_after_months", Number(e.target.value.replace(/\D/g, "")) || 0)} /></Field>
              <Field label="Delete ID photos after membership ends (years)"><input className="input mono" inputMode="numeric" value={d.delete_ids_after_years} onChange={(e) => set("delete_ids_after_years", Number(e.target.value.replace(/\D/g, "")) || 0)} /></Field>
            </div>
            <p className="small muted bs-eg">If you change these, update the privacy notice members sign so it says the same.</p>
          </Card>
        </>)}
      </fieldset>

      {edit && dirty && tab !== "products" && (
        <div className="bs-save" role="region" aria-label="Unsaved changes">
          <span><b>{Object.keys(changes).length}</b> unsaved change{Object.keys(changes).length === 1 ? "" : "s"}</span>
          <button className="btn ghost" onClick={() => saved && load(saved)} disabled={busy}>Undo</button>
          <button className="btn primary" onClick={() => void save()} disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
        </div>
      )}
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function Card({ icon, title, sub, children }: { icon: IconName; title: string; sub: string; children: ReactNode }) {
  return (
    <section className="hw-card on bs-card">
      <header><span className="ic"><Icon name={icon} size={20} /></span><div><h3>{title}</h3><small>{sub}</small></div></header>
      <div className="hw-body">{children}</div>
    </section>
  );
}

// A live slip so the owner sees what members get.
function SlipPreview({ d }: { d: Draft }) {
  const total = 46000, vat = d.vat_registered ? Math.round((total * d.vat_rate) / (100 + d.vat_rate)) : 0;
  const r = (c: number) => (c / 100).toFixed(2);
  return (
    <aside className="bs-preview" aria-label="Receipt preview">
      <div className="small muted">Preview</div>
      <div className="slip">
        {d.receipt_logo && <img className="slip-logo" src="/brand/kingfisher-logo-light.webp" alt="" />}
        {d.receipt_header && <div className="slip-center slip-note">{d.receipt_header}</div>}
        <div className="slip-center"><b>Your business</b><div>Main Road</div>{d.vat_registered && <div>VAT no. 4123456789</div>}<div className="slip-title">{d.vat_registered ? "TAX INVOICE" : "SALES SLIP"}</div></div>
        <div className="slip-row"><span>Sale</span><span>MR-261212-00031</span></div>
        {d.receipt_show_member && <div className="slip-row"><span>Member</span><span>{d.member_prefix || "MR"}-M00412</span></div>}
        <hr />
        <div className="slip-line"><div className="slip-row"><b>Durban Poison</b><span>420.00</span></div><div className="slip-sub">3.5 g @ 120.00/g{d.receipt_show_batch ? " · Batch DP-1204" : ""}</div></div>
        <div className="slip-line"><div className="slip-row"><b>RAW King Size</b><span>40.00</span></div><div className="slip-sub">1 × @ 40.00</div></div>
        <hr />
        <div className="slip-row slip-total"><span>TOTAL</span><span>R {r(total)}</span></div>
        {d.vat_registered && <><div className="slip-row"><span>Incl. VAT {d.vat_rate}%</span><span>{r(vat)}</span></div><div className="slip-row"><span>Excl. VAT</span><span>{r(total - vat)}</span></div></>}
        <hr />
        <div className="slip-center slip-foot">{d.receipt_footer ? <div className="slip-note">{d.receipt_footer}</div> : <>Thank you for visiting Main Road.<br />Keep this slip for returns.<br /></>}<span>CannaPOS · KingFisher Retail Solutions</span></div>
      </div>
    </aside>
  );
}

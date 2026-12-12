import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { useAuth } from "../lib/auth";
import { supabase, friendlyError } from "../lib/supabase";
import { getTill } from "../lib/device";
import {
  DEFAULT_HW, mergeHw, rememberHw, pair, pairedInfo, forgetPairing, support, sendBytes, Esc, openDrawer, labelBytes, useScale, showOnDisplay,
  type HardwareConfig, type LinkKind, type Role,
} from "../lib/hardware";
import Icon, { type IconName } from "../components/Icon";

// Hardware for one till. Settings are saved on the till; pairing and tests only work on the till device itself.
export default function HardwarePage() {
  const { id = "" } = useParams();
  const { state } = useAuth();
  const token = state.status === "ready" ? state.session.access_token : "";
  const [name, setName] = useState("");
  const [hw, setHw] = useState<HardwareConfig>(DEFAULT_HW);
  const [saved, setSaved] = useState("");
  const [error, setError] = useState("");
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const here = getTill()?.tillId === id;
  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(""), 3500); };

  useEffect(() => {
    if (!token) return;
    void supabase.from("tills").select("name, hardware").eq("id", id).maybeSingle().then(({ data, error: err }) => {
      if (err || !data) return setError(err ? friendlyError(err) : "Till not found");
      const d = data as { name: string; hardware: unknown };
      setName(d.name); const m = mergeHw(d.hardware); setHw(m); setSaved(JSON.stringify(m));
    });
  }, [token, id]);

  function set<K extends keyof HardwareConfig>(k: K, patch: Partial<HardwareConfig[K]>) { setHw((h) => ({ ...h, [k]: { ...h[k], ...patch } })); }
  const dirty = saved !== "" && JSON.stringify(hw) !== saved;

  async function save() {
    setBusy(true); setError("");
    const { error: err } = await supabase.rpc("set_till_hardware", { p_till_id: id, p_config: hw });
    setBusy(false);
    if (err) return setError(friendlyError(err));
    setSaved(JSON.stringify(hw));
    if (here) rememberHw(id, hw);
    flash("Hardware saved for this till");
  }
  async function attempt(label: string, fn: () => Promise<unknown>) {
    setError("");
    try { await fn(); flash(label); } catch (e) { setError(e instanceof Error ? e.message : "That didn't work"); }
  }

  const on = { scan: hw.scanner.wedge || hw.scanner.camera, scale: hw.scale.enabled, receipt: hw.receipt.mode !== "browser", drawer: hw.drawer.enabled, label: hw.label.mode !== "browser", card: hw.card.mode !== "manual", display: hw.display.mode !== "off" };
  const count = Object.values(on).filter(Boolean).length;

  return (
    <>
      <div className="ph">
        <div>
          <Link to="/tills" className="po-back"><Icon name="chev" size={16} /> Tills</Link>
          <h1>Hardware · {name || "Till"}</h1>
          <p>Switch on only what this counter has. Everything else stays off and out of the way.</p>
        </div>
        <div className="row"><button className="btn primary" disabled={!dirty || busy} onClick={() => void save()}>{busy ? "Saving…" : dirty ? "Save changes" : "Saved"}</button></div>
      </div>

      <div className={`hw-here ${here ? "yes" : ""}`}>
        <Icon name={here ? "checkout" : "alert"} size={20} />
        <div>{here
          ? <><b>You're on this till.</b> You can pair devices and run tests here. Chrome or Edge is needed for USB and serial devices{support.serial || support.usb ? "" : ", and this browser doesn't support them"}.</>
          : <><b>You're not on this till.</b> You can change the settings, but pairing a device and testing it must be done on the till tablet or PC itself.</>}</div>
        <span className="pill blue">{count} of 7 in use</span>
      </div>

      {error && <div className="error" role="alert">{error}</div>}

      <div className="hw-grid">
        <Section icon="scan" title="Barcode and QR scanners" on={on.scan} sub="Find products and members by scanning">
          <Toggle label="Handheld scanner (USB or Bluetooth)" hint="Scanners that type the code and press Enter. Works on any page of the till." value={hw.scanner.wedge} onChange={(v) => set("scanner", { wedge: v })} />
          <Toggle label="Tablet camera" hint="Scan with the camera on the till screen." value={hw.scanner.camera} onChange={(v) => set("scanner", { camera: v })} />
          {hw.scanner.wedge && <div className="hw-row"><Field label="Shortest code"><input className="input" type="number" min={3} max={30} value={hw.scanner.minLength} onChange={(e) => set("scanner", { minLength: Number(e.target.value) || 6 })} /></Field>
            {here && <Field label="Test: scan anything into this box"><input className="input mono" placeholder="Scan a barcode…" onKeyDown={(e) => { if (e.key === "Enter") flash(`Scanner read: ${(e.target as HTMLInputElement).value}`); }} /></Field>}</div>}
        </Section>

        <Section icon="target" title="Scale" on={on.scale} sub="Read the weight straight into the sale">
          <Toggle label="Connected scale" hint="RS-232 or USB-serial scale. Typing the weight keeps working as a backup." value={hw.scale.enabled} onChange={(v) => set("scale", { enabled: v })} />
          {hw.scale.enabled && <>
            <div className="hw-row">
              <Field label="How it talks"><select className="input" value={hw.scale.protocol} onChange={(e) => set("scale", { protocol: e.target.value as HardwareConfig["scale"]["protocol"] })}>
                <option value="continuous">Sends weight all the time (most scales)</option><option value="cas">CAS (asks with W)</option><option value="toledo">Mettler Toledo (8217)</option><option value="adam">Adam Equipment</option><option value="generic">Other (asks with W + Enter)</option></select></Field>
              <Field label="Speed (baud)"><Baud value={hw.scale.baud} onChange={(b) => set("scale", { baud: b })} /></Field>
            </div>
            <Toggle label="Only use a steady reading" hint="Waits until the scale has settled." value={hw.scale.stableOnly} onChange={(v) => set("scale", { stableOnly: v })} />
            {here && <PairRow role="scale" link="serial" onError={setError} extra={<ScaleTest hw={hw} />} />}
          </>}
        </Section>

        <Section icon="receipt" title="Receipt printer" on={on.receipt} sub="80 mm or 58 mm till slips">
          <Choice value={hw.receipt.mode} onChange={(v) => set("receipt", { mode: v as "browser" | "escpos" })} options={[["browser", "Print window", "Any printer the tablet can print to"], ["escpos", "Direct to receipt printer", "ESC/POS printers (Epson, Star, Xprinter, Rongta…)"]]} />
          {hw.receipt.mode === "escpos" && <>
            <div className="hw-row">
              <Field label="Connected by"><select className="input" value={hw.receipt.link} onChange={(e) => set("receipt", { link: e.target.value as LinkKind })}><option value="usb">USB</option><option value="serial">Serial / Bluetooth serial</option></select></Field>
              <Field label="Paper"><select className="input" value={hw.receipt.width} onChange={(e) => set("receipt", { width: Number(e.target.value) as 58 | 80 })}><option value={80}>80 mm</option><option value={58}>58 mm</option></select></Field>
              <Field label="Copies"><select className="input" value={hw.receipt.copies} onChange={(e) => set("receipt", { copies: Number(e.target.value) as 1 | 2 })}><option value={1}>1</option><option value={2}>2 (shop copy)</option></select></Field>
            </div>
            <Toggle label="Print after every sale" hint="No need to tap Print receipt." value={hw.receipt.autoPrint} onChange={(v) => set("receipt", { autoPrint: v })} />
            {here && <PairRow role="receipt" link={hw.receipt.link} onError={setError} extra={<button className="btn small" onClick={() => void attempt("Test slip sent", () => sendBytes("receipt", hw.receipt.link, hw.receipt.baud, new Esc(hw.receipt.width === 58 ? 32 : 48).align("c").bold(true).line("CannaPOS test slip").bold(false).line(name).line(new Date().toLocaleString("en-ZA")).cut().bytes()))}>Print test slip</button>} />}
          </>}
        </Section>

        <Section icon="cash" title="Cash drawer" on={on.drawer} sub="Opens on cash sales">
          <Toggle label="Cash drawer" hint="Most drawers plug into the receipt printer." value={hw.drawer.enabled} onChange={(v) => set("drawer", { enabled: v })} />
          {hw.drawer.enabled && <>
            <div className="hw-row">
              <Field label="Plugged into"><select className="input" value={hw.drawer.via} onChange={(e) => set("drawer", { via: e.target.value as "printer" | "serial" })}><option value="printer">Receipt printer (RJ11)</option><option value="serial">Its own USB/serial box</option></select></Field>
              <Field label="Drawer port"><select className="input" value={hw.drawer.pin} onChange={(e) => set("drawer", { pin: Number(e.target.value) as 0 | 1 })}><option value={0}>Pin 2 (usual)</option><option value={1}>Pin 5</option></select></Field>
            </div>
            <Toggle label="Open on cash sales" value={hw.drawer.onCash} onChange={(v) => set("drawer", { onCash: v })} />
            <Toggle label="Open on cash tab payments" value={hw.drawer.onTab} onChange={(v) => set("drawer", { onTab: v })} />
            {hw.drawer.via === "printer" && hw.receipt.mode !== "escpos" && <p className="hw-warn">Set the receipt printer to “Direct to receipt printer” so it can open the drawer.</p>}
            {here && <PairRow role={hw.drawer.via === "printer" ? "receipt" : "drawer"} link={hw.drawer.via === "printer" ? hw.receipt.link : "serial"} onError={setError}
              extra={<button className="btn small" onClick={() => void attempt("Drawer opened", () => openDrawer(hw))}>Open drawer</button>} />}
          </>}
        </Section>

        <Section icon="products" title="Label printer" on={on.label} sub="Shelf and product QR labels">
          <Choice value={hw.label.mode} onChange={(v) => set("label", { mode: v as HardwareConfig["label"]["mode"] })} options={[["browser", "Print window", "Any printer"], ["zpl", "Zebra (ZPL)", "Zebra and compatibles"], ["tspl", "TSC / Xprinter (TSPL)", "Most budget label printers"]]} />
          {hw.label.mode !== "browser" && <>
            <div className="hw-row">
              <Field label="Connected by"><select className="input" value={hw.label.link} onChange={(e) => set("label", { link: e.target.value as LinkKind })}><option value="usb">USB</option><option value="serial">Serial / Bluetooth serial</option></select></Field>
              <Field label="Label size"><select className="input" value={hw.label.size} onChange={(e) => set("label", { size: e.target.value as HardwareConfig["label"]["size"] })}><option value="50x25">50 × 25 mm</option><option value="40x30">40 × 30 mm</option><option value="38x25">38 × 25 mm</option><option value="62x29">62 × 29 mm</option></select></Field>
            </div>
            {here && <PairRow role="label" link={hw.label.link} onError={setError} extra={<button className="btn small" onClick={() => void attempt("Test label sent", () => sendBytes("label", hw.label.link, hw.label.baud, labelBytes(hw.label.mode as "zpl" | "tspl", hw.label.size, { name: "Test label", meta: name, price: "R 0.00", code: "CANNAPOS-TEST" })))}>Print test label</button>} />}
          </>}
        </Section>

        <Section icon="invoice" title="Card machine" on={on.card} sub="How card payments are taken">
          <Choice value={hw.card.mode} onChange={(v) => set("card", { mode: v as HardwareConfig["card"]["mode"] })} options={[["manual", "Separate card machine", "Staff confirm the payment on the till (how it works now)"], ["yoco", "Yoco, linked", "Amount sent to the machine automatically: needs Yoco's go-ahead"], ["other", "Other bank machine, linked", "For a future link with your bank's terminal"]]} />
          <div className="hw-row"><Field label="Name shown on the till button"><input className="input" maxLength={20} value={hw.card.label} onChange={(e) => set("card", { label: e.target.value })} /></Field></div>
          {hw.card.mode !== "manual" && <p className="hw-warn">The link is prepared but not connected yet. Until it is, the till works like a separate machine: take the card, then confirm.</p>}
        </Section>

        <Section icon="spark" title="Customer display" on={on.display} sub="Let the customer see the sale">
          <Choice value={hw.display.mode} onChange={(v) => set("display", { mode: v as HardwareConfig["display"]["mode"] })} options={[["off", "None", ""], ["screen", "Second screen", "A tablet or monitor facing the customer"], ["pole", "Pole display", "2 × 20 character display (serial)"]]} />
          {hw.display.mode !== "off" && <div className="hw-row"><Field label="Welcome message"><input className="input" maxLength={40} value={hw.display.welcome} onChange={(e) => set("display", { welcome: e.target.value })} /></Field></div>}
          {here && hw.display.mode === "screen" && <div className="hw-acts"><a className="btn small" href="/display" target="_blank" rel="noreferrer">Open customer screen</a>
            <button className="btn small" onClick={() => showOnDisplay(hw, { kind: "cart", lines: [{ name: "Test product", qty: "1", amount: "R 100,00" }], total: "R 100,00" })}>Send test</button></div>}
          {here && hw.display.mode === "pole" && <PairRow role="display" link="serial" onError={setError} extra={<button className="btn small" onClick={() => showOnDisplay(hw, { kind: "idle" })}>Show welcome</button>} />}
        </Section>
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}

function Section({ icon, title, sub, on, children }: { icon: IconName; title: string; sub: string; on: boolean; children: ReactNode }) {
  return (
    <section className={`hw-card ${on ? "on" : ""}`}>
      <header><span className="ic"><Icon name={icon} size={20} /></span><div><h3>{title}</h3><small>{sub}</small></div><span className={`pill ${on ? "ok" : "grey"}`}>{on ? "On" : "Off"}</span></header>
      <div className="hw-body">{children}</div>
    </section>
  );
}
function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="hw-toggle">
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={value} onChange={(e) => onChange(e.target.checked)} /><i aria-hidden />
    </label>
  );
}
function Choice({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string, string][] }) {
  return (
    <div className="hw-choice" role="radiogroup">
      {options.map(([v, l, h]) => <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}><b>{l}</b>{h && <small>{h}</small>}</button>)}
    </div>
  );
}
function Field({ label, children }: { label: string; children: ReactNode }) { return <div className="field"><label>{label}</label>{children}</div>; }
function Baud({ value, onChange }: { value: number; onChange: (b: number) => void }) {
  return <select className="input" value={value} onChange={(e) => onChange(Number(e.target.value))}>{[2400, 4800, 9600, 19200, 38400, 115200].map((b) => <option key={b} value={b}>{b}</option>)}</select>;
}
function PairRow({ role, link, onError, extra }: { role: Role; link: LinkKind; onError: (m: string) => void; extra?: ReactNode }) {
  const [info, setInfo] = useState(pairedInfo(role));
  return (
    <div className="hw-acts">
      <span className="hw-paired">{info ? <><Icon name="shield" size={14} />{info.name}</> : "No device paired on this till"}</span>
      <button className="btn small" onClick={() => void pair(role, link).then(setInfo).catch((e: Error) => { if (!/No device selected/i.test(e.message)) onError(e.message); })}>{info ? "Pair again" : "Pair device"}</button>
      {info && <button className="btn small ghost" onClick={() => { forgetPairing(role); setInfo(null); }}>Forget</button>}
      {info && extra}
    </div>
  );
}
function ScaleTest({ hw }: { hw: HardwareConfig }) {
  const [on, setOn] = useState(false);
  const { reading, error } = useScale(hw, on);
  if (!on) return <button className="btn small" onClick={() => setOn(true)}>Read scale</button>;
  return <span className="hw-scale">{error ? error : reading ? `${reading.grams.toFixed(2)} g${reading.stable ? "" : " (settling)"}` : "Waiting for the scale…"}</span>;
}

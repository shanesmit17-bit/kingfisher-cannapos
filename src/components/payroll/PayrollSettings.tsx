import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Card, Choice, Field, Toggle } from "../Controls";
import { DAYS } from "../../lib/payroll";
import type { BusinessSettings } from "../../lib/settings";
import { supabase } from "../../lib/supabase";

type D = Omit<BusinessSettings, "can_edit">;
const whole = (v: string) => Number(v.replace(/\D/g, "")) || 0;
/** Keeps what is typed ("7.") until it is a full number. */
function Num({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [t, setT] = useState(String(value));
  useEffect(() => { setT((x) => (Number(x.replace(",", ".")) === value ? x : String(value))); }, [value]);
  return <input className="input mono" inputMode="decimal" value={t} onChange={(e) => { setT(e.target.value); const n = Number(e.target.value.replace(",", ".")); if (e.target.value.trim() && Number.isFinite(n)) onChange(n); }} />;
}

export default function PayrollSettings({ d, set, saved }: { d: D; set: <K extends keyof D>(k: K, v: D[K]) => void; saved: boolean }) {
  const [shops, setShops] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => { void supabase.from("shops").select("id,name").order("name").then(({ data }) => setShops((data ?? []) as { id: string; name: string }[])); }, []);
  const flip = (list: number[], n: number) => (list.includes(n) ? list.filter((x) => x !== n) : [...list, n].sort());
  return (<>
    <Card icon="cash" title="Payroll" sub="Staff clock, hours, leave, pay runs and payslips. Nothing shows to anyone while this is off.">
      <Toggle label="Use payroll" hint="You can switch it off again. Nothing gets lost" value={d.payroll_on} onChange={(v) => set("payroll_on", v)} />
      {saved && d.payroll_on && <Link className="btn small primary pr-fit" to="/payroll">Open payroll</Link>}
    </Card>
    {d.payroll_on && (<>
      <Card icon="lock" title="Who sees payslips" sub="You see everyone's. Each person always sees their own, behind their PIN.">
        <Toggle label="Managers can view payslips" hint="Only the budtenders in their own shop, behind the manager's PIN. Never another manager's or yours. You can see when they looked" value={d.managers_view_payslips} onChange={(v) => set("managers_view_payslips", v)} />
      </Card>
      <Card icon="clock" title="Pay days and hours" sub="What new people start with. You can change hours and pay per person.">
        <Choice value={d.pay_cycle} onChange={(v) => { set("pay_cycle", v as D["pay_cycle"]); set("pay_day", v === "monthly" ? 25 : 5); }} options={[["monthly", "Monthly", ""], ["fortnightly", "Every two weeks", ""], ["weekly", "Weekly", ""]]} />
        <div className="form-row">
          {d.pay_cycle === "monthly" ? <Field label="Pay day (day of the month)"><select className="input" value={d.pay_day} onChange={(e) => set("pay_day", Number(e.target.value))}>{Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i === 30 ? "Last day" : i + 1}</option>)}</select></Field>
            : <Field label="Pay day"><select className="input" value={d.pay_day} onChange={(e) => set("pay_day", Number(e.target.value))}>{DAYS.map((x, i) => <option key={x} value={i + 1}>{x}</option>)}</select></Field>}
          <Field label="Hours a week"><Num value={d.pay_hours_week} onChange={(n) => set("pay_hours_week", n)} /></Field>
          <Field label="Meal break (minutes)"><input className="input mono" inputMode="numeric" value={d.meal_minutes} onChange={(e) => set("meal_minutes", whole(e.target.value))} /></Field>
          <Field label="Late after (minutes)"><input className="input mono" inputMode="numeric" value={d.late_after_minutes} onChange={(e) => set("late_after_minutes", whole(e.target.value))} /></Field>
        </div>
        <div className="field"><label>Normal working days</label><div className="pr-days">{DAYS.map((x, i) => <button key={x} type="button" aria-pressed={d.pay_normal_days.includes(i + 1)} onClick={() => set("pay_normal_days", flip(d.pay_normal_days, i + 1))}>{x}</button>)}</div></div>
      </Card>
      <Card icon="star" title="Commission" sub="On each person's own sales, without VAT, after refunds.">
        <Toggle label="Pay commission" value={d.commission_on} onChange={(v) => set("commission_on", v)} />
        {d.commission_on && <Field label="Normal percentage for new people"><Num value={d.commission_pct} onChange={(n) => set("commission_pct", n)} /></Field>}
      </Card>
      <Card icon="shops" title="Minimum wage area" sub="The law has two wage tables for shop workers. Tick shops in a big city or larger town. Not sure? Ask your accountant, or tick it: that is the higher table.">
        {shops.map((s) => <Toggle key={s.id} label={s.name} hint={d.area_a_shops.includes(s.id) ? "Area A, bigger towns and cities" : "Area B, smaller towns"} value={d.area_a_shops.includes(s.id)} onChange={(v) => set("area_a_shops", v ? [...d.area_a_shops, s.id] : d.area_a_shops.filter((x) => x !== s.id))} />)}
      </Card>
      <Card icon="invoice" title="SARS and payslips" sub="Your own numbers. You file on SARS eFiling yourself.">
        <div className="form-row"><Field label="PAYE number"><input className="input mono" maxLength={10} placeholder="7xxxxxxxxx" value={d.paye_ref ?? ""} onChange={(e) => set("paye_ref", e.target.value.replace(/\D/g, "") || null)} /></Field><Field label="UIF number"><input className="input mono" maxLength={12} value={d.uif_ref ?? ""} onChange={(e) => set("uif_ref", e.target.value.trim() || null)} /></Field></div>
        <Toggle label="Pay the skills levy (SDL)" hint="Needed when your yearly wages go over R500 000" value={d.sdl_on} onChange={(v) => set("sdl_on", v)} />
        <Field label="Note on every payslip (optional)"><input className="input" maxLength={200} value={d.payslip_note ?? ""} onChange={(e) => set("payslip_note", e.target.value || null)} /></Field>
      </Card>
    </>)}
  </>);
}

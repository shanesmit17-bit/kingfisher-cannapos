import type { ReactNode } from "react";

// Shared settings controls (Tills > Hardware, Business settings).
export function Toggle({ label, hint, value, onChange }: { label: string; hint?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="hw-toggle">
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={value} onChange={(e) => onChange(e.target.checked)} /><i aria-hidden />
    </label>
  );
}
export function Choice({ value, onChange, options }: { value: string; onChange: (v: string) => void; options: [string, string, string][] }) {
  return (
    <div className="hw-choice" role="radiogroup">
      {options.map(([v, l, h]) => <button key={v} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)}><b>{l}</b>{h && <small>{h}</small>}</button>)}
    </div>
  );
}
export function Field({ label, children }: { label: string; children: ReactNode }) { return <div className="field"><label>{label}</label>{children}</div>; }

import { useState } from "react";

export function PinInput({ value, onChange, id, length = 6 }: { value: string; onChange: (v: string) => void; id: string; length?: number }) {
  const [focused, setFocused] = useState(false);
  return (
    <div className="pin">
      {Array.from({ length }, (_, i) => (
        <span key={i} className={(i < value.length ? "filled " : "") + (focused && i === Math.min(value.length, length - 1) ? "active" : "")} />
      ))}
      <input
        id={id}
        type="password"
        inputMode="numeric"
        autoComplete="off"
        pattern="[0-9]*"
        maxLength={length}
        value={value}
        aria-label="PIN"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, length))}
      />
    </div>
  );
}

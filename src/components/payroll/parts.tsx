import { useEffect, type ReactNode } from "react";
import { NavLink } from "react-router-dom";
import Icon, { type IconName } from "../Icon";
import { initials } from "../../lib/auth";
import type { Problem } from "../../lib/payroll";

export function Tabs({ items, label }: { items: [string, string, IconName, number?][]; label: string }) {
  return <nav className="bs-tabs pr-tabs" aria-label={label}>{items.map(([to, l, ic, n]) => <NavLink key={to} to={to} end><Icon name={ic} size={17} />{l}{!!n && <i>{n}</i>}</NavLink>)}</nav>;
}
export const PayTabs = ({ shorts }: { shorts?: number }) => <Tabs label="Payroll" items={[["/payroll", "Pay runs", "cash"], ["/payroll/people", "People & pay", "staff"], ["/payroll/deductions", "Shorts & loans", "transfer", shorts], ["/payroll/sars", "SARS figures", "invoice"]]} />;

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; window.addEventListener("keydown", esc); return () => window.removeEventListener("keydown", esc); }, [onClose]);
  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`modal-card${wide ? " pr-wide" : ""}`}>
        <div className="row-between"><h2>{title}</h2><button type="button" className="btn small ghost" onClick={onClose} aria-label="Close">✕</button></div>
        {children}
      </div>
    </div>
  );
}
export function Problems({ list }: { list: Problem[] }) {
  if (!list.length) return null;
  return <ul className="pr-problems">{[...list].sort((a, b) => (a.level === b.level ? 0 : a.level === "red" ? -1 : 1)).map((p, i) => <li key={i} className={p.level}><Icon name="alert" size={15} /><span>{p.text}</span></li>)}</ul>;
}
export const Avatar = ({ name, i }: { name: string; i: number }) => <span className={`av-br c${i % 4}`}>{initials(name)}</span>;

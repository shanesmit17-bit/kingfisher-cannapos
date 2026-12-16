import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import Icon from "./Icon";
import { supabase } from "../lib/supabase";
import { money, per, type FoundProduct } from "../lib/products";
import type { MenuItem } from "../lib/workspace";

interface Hit { key: string; section: string; label: string; hint?: string; icon: MenuItem["icon"]; to: string }
interface MemberHit { id: string; first_name: string; last_name: string; member_no: string | null; status: string }

// Ctrl K: jump to any screen, product or member from anywhere in the back office.
export default function QuickSearch({ onClose, items, shopId }: { onClose: () => void; items: MenuItem[]; shopId: string }) {
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const [on, setOn] = useState(0);
  const [products, setProducts] = useState<FoundProduct[]>([]);
  const [members, setMembers] = useState<MemberHit[]>([]);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setProducts([]); setMembers([]); return; }
    let live = true;
    const t = window.setTimeout(() => {
      void Promise.all([
        shopId ? supabase.rpc("find_products", { p_shop_id: shopId, p_query: text, p_category_id: null }) : Promise.resolve({ data: [] }),
        supabase.rpc("find_members", { p_query: text }),
      ]).then(([p, m]) => {
        if (!live) return;
        setProducts(((p.data ?? []) as FoundProduct[]).slice(0, 5));
        setMembers(((m.data ?? []) as MemberHit[]).slice(0, 5));
      });
    }, 220);
    return () => { live = false; window.clearTimeout(t); };
  }, [q, shopId]);

  const hits = useMemo<Hit[]>(() => {
    const text = q.trim().toLowerCase();
    const seen = new Set<string>();
    const pages = items.filter((i) => (!text || i.label.toLowerCase().includes(text)) && !seen.has(i.to) && seen.add(i.to))
      .slice(0, text ? 6 : 8).map((i) => ({ key: "s" + i.to, section: "Screens", label: i.label, icon: i.icon, to: i.to }));
    const prods = products.map((p) => ({ key: "p" + p.id, section: "Products", label: p.name, hint: `${money(p.price_cents)} ${per(p.sell_by)}`, icon: "products" as const, to: `/products/${p.id}` }));
    const mems = members.map((m) => ({ key: "m" + m.id, section: "Members", label: `${m.first_name} ${m.last_name}`, hint: m.member_no ?? m.status, icon: "members" as const, to: `/members/${m.id}` }));
    return [...pages, ...prods, ...mems];
  }, [q, items, products, members]);
  useEffect(() => { setOn(0); }, [q]);

  const go = (h: Hit | undefined) => { if (!h) return; onClose(); nav(h.to); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") { e.preventDefault(); setOn((v) => Math.min(hits.length - 1, v + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setOn((v) => Math.max(0, v - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); go(hits[on]); }
  };

  let last = "";
  return (
    <div className="qs-wrap" onMouseDown={onClose}>
      <div className="qs" role="dialog" aria-modal="true" aria-label="Quick search" onMouseDown={(e) => e.stopPropagation()}>
        <div className="qs-in"><Icon name="search" size={20} />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder="Search products, members or screens"
            role="combobox" aria-expanded="true" aria-controls="qs-list" aria-activedescendant={hits[on] ? `qs-${hits[on].key}` : undefined} />
          <kbd>Esc</kbd></div>
        <div className="qs-list" id="qs-list" role="listbox">
          {hits.length === 0 && <div className="qs-none">{q.trim().length < 2 ? "Type to search" : "Nothing found"}</div>}
          {hits.map((h, i) => {
            const head = h.section !== last ? <div className="qs-sec">{h.section}</div> : null;
            last = h.section;
            return (
              <div key={h.key}>{head}
                <button id={`qs-${h.key}`} role="option" aria-selected={i === on} className={`qs-item${i === on ? " on" : ""}`} onMouseEnter={() => setOn(i)} onClick={() => go(h)}>
                  <Icon name={h.icon} size={18} /><span>{h.label}</span>{h.hint && <small>{h.hint}</small>}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

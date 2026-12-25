import { useEffect, useState } from "react";
import CategoryIcon from "./CategoryIcon";
import { supabase, friendlyError } from "../lib/supabase";

interface CatalogueItem { name: string; sell_by: "gram" | "unit"; counts_to_limit: boolean; icon: string; grp: string; added: boolean }

// Starter categories for every kind of shop (Business settings > Products, setup wizard). Already-added ones are marked.
export default function CategoryPicker({ onAdded, onError }: { onAdded?: (n: number) => void; onError?: (msg: string) => void }) {
  const [cat, setCat] = useState<CatalogueItem[]>([]);
  const [pick, setPick] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const load = () => void supabase.rpc("category_catalogue").then(({ data }) => setCat((data as CatalogueItem[] | null) ?? []));
  useEffect(load, []);

  async function add() {
    setBusy(true);
    const { data, error } = await supabase.rpc("add_starter_categories", { p_names: pick });
    setBusy(false);
    if (error) return onError?.(friendlyError(error));
    setPick([]);
    load();
    onAdded?.(data as number);
  }
  const groups = [...new Set(cat.map((c) => c.grp))];
  return (
    <>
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
      <div className="row"><button type="button" className="btn primary" disabled={pick.length === 0 || busy} onClick={() => void add()}>Add {pick.length || ""} to Inventory</button></div>
    </>
  );
}

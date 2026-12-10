import { useCallback, useEffect, useState, type FormEvent } from "react";
import { supabase, friendlyError, type Shop } from "../lib/supabase";

export default function ShopsPage() {
  const [shops, setShops] = useState<Shop[]>([]);
  const [edit, setEdit] = useState<Record<string, Partial<Shop>>>({});
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const [newShop, setNewShop] = useState({ name: "", code: "", address: "" });

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.from("shops").select("*").is("archived_at", null).order("name");
    if (err) setError(friendlyError(err));
    setShops((data ?? []) as Shop[]);
  }, []);

  async function addShop(e: FormEvent) {
    e.preventDefault();
    setError(""); setMsg("");
    const { data: org } = await supabase.rpc("my_org_id");
    const { error: err } = await supabase.from("shops").insert({
      organisation_id: org, name: newShop.name.trim(), code: newShop.code.toUpperCase(), address: newShop.address.trim() || null,
    });
    if (err) return setError(/duplicate|unique/i.test(err.message) ? "That shop code is already used. Pick another." : friendlyError(err));
    setMsg(`${newShop.name} added. Register its till under Tills.`);
    setNewShop({ name: "", code: "", address: "" });
    await load();
  }
  useEffect(() => { void load(); }, [load]);

  async function save(s: Shop) {
    setError(""); setMsg("");
    const changes = edit[s.id] ?? {};
    const vat = (changes.vat_number ?? s.vat_number ?? "").replace(/\s/g, "");
    if (vat && !/^4\d{9}$/.test(vat)) return setError("A South African VAT number is 10 digits and starts with 4.");
    const { error: err } = await supabase.from("shops").update({
      name: (changes.name ?? s.name).trim(),
      address: (changes.address ?? s.address ?? "").trim() || null,
      vat_number: vat || null,
    }).eq("id", s.id);
    if (err) return setError(friendlyError(err));
    setMsg(`${s.name} saved.`);
    // Only clear the draft if nothing was typed while saving.
    setEdit((e) => (JSON.stringify(e[s.id] ?? {}) === JSON.stringify(changes) ? { ...e, [s.id]: {} } : e));
    await load();
  }

  const val = (s: Shop, k: "name" | "address" | "vat_number") => (edit[s.id]?.[k] ?? s[k] ?? "") as string;
  const set = (s: Shop, k: "name" | "address" | "vat_number", v: string) => setEdit((e) => ({ ...e, [s.id]: { ...e[s.id], [k]: v } }));

  return (
    <>
      <div>
        <div className="eyebrow">Business</div>
        <h1 style={{ marginTop: 8 }}>Shops</h1>
        <p className="muted" style={{ marginTop: 6 }}>Shop details print on receipts. Add the VAT number whenever you have it.</p>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {msg && <div className="notice" role="status">{msg}</div>}
      <div className="card">
        <h3>Add a shop</h3>
        <form className="form-row" style={{ marginTop: 16 }} onSubmit={addShop}>
          <div className="field"><label htmlFor="ns-n">Shop name</label><input id="ns-n" className="input" value={newShop.name} onChange={(e) => setNewShop({ ...newShop, name: e.target.value })} required minLength={2} /></div>
          <div className="field"><label htmlFor="ns-c">Shop code (2–4 letters)</label><input id="ns-c" className="input mono" maxLength={4} value={newShop.code} onChange={(e) => setNewShop({ ...newShop, code: e.target.value.replace(/[^a-z]/gi, "").toUpperCase() })} required minLength={2} /></div>
          <div className="field"><label htmlFor="ns-a">Address</label><input id="ns-a" className="input" value={newShop.address} onChange={(e) => setNewShop({ ...newShop, address: e.target.value })} /></div>
          <div><button className="btn primary block">Add shop</button></div>
        </form>
      </div>
      {shops.map((s) => (
        <div key={s.id} className="card">
          <div className="row" style={{ justifyContent: "space-between" }}>
            <h3>{s.name}</h3><span className="badge mono">{s.code}</span>
          </div>
          <div className="form-row" style={{ marginTop: 16 }}>
            <div className="field"><label htmlFor={`n-${s.id}`}>Shop name</label><input id={`n-${s.id}`} className="input" value={val(s, "name")} onChange={(e) => set(s, "name", e.target.value)} /></div>
            <div className="field"><label htmlFor={`a-${s.id}`}>Address</label><input id={`a-${s.id}`} className="input" value={val(s, "address")} onChange={(e) => set(s, "address", e.target.value)} /></div>
            <div className="field"><label htmlFor={`v-${s.id}`}>VAT number</label><input id={`v-${s.id}`} className="input mono" inputMode="numeric" placeholder="4xxxxxxxxx" value={val(s, "vat_number")} onChange={(e) => set(s, "vat_number", e.target.value)} /></div>
            <div><button className="btn primary block" onClick={() => void save(s)}>Save</button></div>
          </div>
        </div>
      ))}
    </>
  );
}

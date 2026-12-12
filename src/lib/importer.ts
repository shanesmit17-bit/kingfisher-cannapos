// Bring data in from another system: read a CSV or Excel file, guess which column is which, tidy the values,
// and hand the rows to the database (import_products / import_members / import_stock), which checks every row.
export type ImportKind = "members" | "products" | "stock";

export interface FieldDef { key: string; label: string; required?: boolean; hint?: string; synonyms: string[]; date?: boolean }

export const FIELDS: Record<ImportKind, FieldDef[]> = {
  members: [
    { key: "first_name", label: "First name", required: true, synonyms: ["first name", "firstname", "name", "given name", "voornaam", "first"] },
    { key: "last_name", label: "Surname", required: true, synonyms: ["surname", "last name", "lastname", "family name", "van", "last"] },
    { key: "id_number", label: "ID or passport number", hint: "13-digit SA ID or passport", synonyms: ["id number", "id no", "id", "sa id", "identity number", "rsa id", "passport", "passport number", "id/passport", "document number"] },
    { key: "id_country", label: "Passport country", synonyms: ["country", "nationality", "passport country", "issuing country"] },
    { key: "date_of_birth", label: "Date of birth", date: true, hint: "Not needed with a SA ID", synonyms: ["date of birth", "dob", "birthday", "birth date", "birthdate", "born"] },
    { key: "phone", label: "Phone", synonyms: ["phone", "cell", "cellphone", "mobile", "cell number", "phone number", "contact number", "tel", "whatsapp"] },
    { key: "email", label: "Email", synonyms: ["email", "e-mail", "email address", "mail"] },
    { key: "old_number", label: "Old member number", synonyms: ["member number", "member no", "membership number", "member id", "card number", "account number", "customer number", "customer id", "number", "no"] },
    { key: "daily_limit", label: "Daily limit (g)", synonyms: ["daily limit", "daily allowance", "limit per day", "day limit"] },
    { key: "monthly_limit", label: "Monthly limit (g)", synonyms: ["monthly limit", "monthly allowance", "limit per month", "month limit"] },
    { key: "notes", label: "Notes", synonyms: ["notes", "note", "comments", "comment", "remarks"] },
  ],
  products: [
    { key: "name", label: "Product name", required: true, synonyms: ["name", "product", "product name", "item", "item name", "description", "title", "strain name"] },
    { key: "category", label: "Category", required: true, synonyms: ["category", "type", "group", "department", "product type", "class"] },
    { key: "price", label: "Selling price (R)", required: true, hint: "Per gram or per item, VAT included", synonyms: ["price", "selling price", "sell price", "retail price", "retail", "unit price", "price incl", "price incl vat", "amount"] },
    { key: "sell_by", label: "Sold by", hint: "grams or units", synonyms: ["sold by", "sell by", "unit of measure", "uom", "unit", "measure", "sold as"] },
    { key: "barcode", label: "Barcode", synonyms: ["barcode", "bar code", "ean", "upc", "sku", "code", "plu", "item code", "product code"] },
    { key: "brand", label: "Brand", synonyms: ["brand", "manufacturer", "producer", "make"] },
    { key: "strain", label: "Strain", synonyms: ["strain", "cultivar", "genetics"] },
    { key: "strain_type", label: "Strain type", hint: "indica, sativa, hybrid or CBD", synonyms: ["strain type", "indica/sativa", "dominance", "lineage", "type of strain"] },
    { key: "thc", label: "THC %", synonyms: ["thc", "thc %", "thc%", "thc percent", "thc content"] },
    { key: "cbd", label: "CBD %", synonyms: ["cbd", "cbd %", "cbd%", "cbd percent", "cbd content"] },
    { key: "size", label: "Size", hint: "e.g. 1 ml, 10 mg", synonyms: ["size", "pack size", "weight", "volume", "variant"] },
    { key: "low_stock", label: "Low-stock level", synonyms: ["low stock", "reorder level", "reorder point", "min stock", "minimum", "par"] },
    { key: "qty", label: "Stock on hand", hint: "Optional opening stock", synonyms: ["stock", "qty", "quantity", "on hand", "stock on hand", "soh", "in stock", "count", "available"] },
    { key: "cost", label: "Cost price (R)", synonyms: ["cost", "cost price", "unit cost", "buy price", "purchase price", "cost incl"] },
    { key: "supplier", label: "Supplier", synonyms: ["supplier", "vendor", "grower", "supplied by"] },
    { key: "expiry", label: "Expiry date", date: true, synonyms: ["expiry", "expiry date", "best before", "expires", "exp"] },
    { key: "batch", label: "Batch", synonyms: ["batch", "batch number", "lot", "lot number", "batch code"] },
  ],
  stock: [
    { key: "barcode", label: "Barcode", hint: "Barcode or name is needed", synonyms: ["barcode", "bar code", "ean", "upc", "sku", "code", "plu", "item code", "product code"] },
    { key: "name", label: "Product name", synonyms: ["name", "product", "product name", "item", "item name", "description"] },
    { key: "size", label: "Size", synonyms: ["size", "pack size", "variant"] },
    { key: "qty", label: "Quantity", required: true, synonyms: ["qty", "quantity", "stock", "on hand", "stock on hand", "soh", "count", "received", "amount"] },
    { key: "cost", label: "Cost price (R)", synonyms: ["cost", "cost price", "unit cost", "buy price", "purchase price"] },
    { key: "supplier", label: "Supplier", synonyms: ["supplier", "vendor", "grower"] },
    { key: "expiry", label: "Expiry date", date: true, synonyms: ["expiry", "expiry date", "best before", "expires", "exp"] },
    { key: "batch", label: "Batch", synonyms: ["batch", "batch number", "lot", "lot number", "batch code"] },
  ],
};

export const KIND_LABEL: Record<ImportKind, string> = { members: "Members", products: "Products", stock: "Stock" };

export interface Sheet { headers: string[]; rows: string[][] }

// ── Reading files ──
export async function readFile(file: File): Promise<Sheet> {
  const name = file.name.toLowerCase();
  let grid: string[][];
  if (name.endsWith(".xlsx")) {
    const { readSheet } = await import("read-excel-file/browser");
    const data = await readSheet(file);
    grid = data.map((r) => r.map(cellText));
  } else if (name.endsWith(".xls")) {
    throw new Error("This is an old Excel file (.xls). Open it in Excel and choose Save As, then .xlsx or CSV.");
  } else {
    grid = parseCsv(await file.text());
  }
  grid = grid.filter((r) => r.some((c) => c.trim() !== ""));
  if (grid.length < 2) throw new Error("The file needs a header row and at least one row of data.");
  // Header row: the first row that has at least two filled cells (some exports start with a title line).
  const h = grid.findIndex((r) => r.filter((c) => c.trim()).length >= 2);
  const headers = grid[h]!.map((c, i) => c.trim() || `Column ${i + 1}`);
  const rows = grid.slice(h + 1).map((r) => headers.map((_, i) => (r[i] ?? "").trim()));
  if (rows.length === 0) throw new Error("The file has a header row but no data under it.");
  if (rows.length > 5000) throw new Error(`The file has ${rows.length} rows. Up to 5000 at a time: split it into smaller files.`);
  return { headers, rows };
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return iso(v);
  return String(v);
}
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// CSV with quotes, commas or semicolons (Excel in South Africa often saves with ;) or tabs.
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^﻿/, "");
  const first = t.split(/\r?\n/, 1)[0] ?? "";
  const counts = [",", ";", "\t"].map((d) => [d, first.split(d).length] as const);
  const delim = counts.sort((a, b) => b[1] - a[1])[0]![0];
  const out: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; }
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && t[i + 1] === "\n") i++;
      row.push(cell); out.push(row); row = []; cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) { row.push(cell); out.push(row); }
  return out;
}

// ── Guessing columns ──
const norm = (s: string) => s.toLowerCase().replace(/[_\-./()]+/g, " ").replace(/\s+/g, " ").trim();

export function guessMapping(kind: ImportKind, headers: string[]): Record<string, number | null> {
  const map: Record<string, number | null> = {};
  const used = new Set<number>();
  const hs = headers.map(norm);
  // Exact synonym matches first, then "contains" matches, so "first name" beats "name".
  for (const pass of [0, 1] as const) {
    for (const f of FIELDS[kind]) {
      if (map[f.key] != null) continue;
      const idx = hs.findIndex((h, i) => !used.has(i) && f.synonyms.some((s) => (pass === 0 ? h === s : h.includes(s) && s.length >= 3)));
      if (idx >= 0) { map[f.key] = idx; used.add(idx); }
    }
  }
  // "Full name" / "Name" holding both names: split it when there's no separate surname.
  if (kind === "members" && map.last_name == null) {
    const full = hs.findIndex((h) => ["full name", "name", "member name", "client name", "customer name", "member"].includes(h));
    if (full >= 0) { map.first_name = full; map.last_name = full; }
  }
  for (const f of FIELDS[kind]) if (map[f.key] === undefined) map[f.key] = null;
  return map;
}

// ── Building rows for the database ──
export function buildRows(kind: ImportKind, sheet: Sheet, map: Record<string, number | null>): Record<string, string>[] {
  const fields = FIELDS[kind];
  const splitName = kind === "members" && map.first_name != null && map.first_name === map.last_name;
  return sheet.rows.map((r) => {
    const o: Record<string, string> = {};
    for (const f of fields) {
      const i = map[f.key];
      if (i == null) continue;
      let v = r[i] ?? "";
      if (f.date) v = toIsoDate(v);
      if (f.key === "id_number" || f.key === "barcode") v = v.replace(/\.0$/, "");   // Excel shows long numbers as 9.2E+12 or "123.0"
      if (v !== "") o[f.key] = v;
    }
    if (splitName) {
      const parts = (r[map.first_name!] ?? "").trim().split(/\s+/);
      o.first_name = parts.slice(0, -1).join(" ") || parts[0] || "";
      o.last_name = parts.length > 1 ? parts[parts.length - 1]! : "";
    }
    return o;
  });
}

// Dates arrive as 2024-03-01, 01/03/2024 (South African day-first), 1 Mar 2024, or Excel serial numbers.
export function toIsoDate(v: string): string {
  const s = v.trim();
  if (!s) return "";
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) return s.slice(0, 10);
  let m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    let y = Number(m[3]); if (y < 100) y += y > (new Date().getFullYear() % 100) ? 1900 : 2000;
    let d = Number(m[1]), mo = Number(m[2]);
    if (mo > 12 && d <= 12) [d, mo] = [mo, d];   // month-first file
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
  m = s.match(/^(\d{4})[/.](\d{1,2})[/.](\d{1,2})$/);
  if (m) return `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  if (/^\d{4,5}(\.\d+)?$/.test(s)) {   // Excel serial date
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 86400000);
    return d.toISOString().slice(0, 10);
  }
  const p = Date.parse(s);
  return Number.isNaN(p) ? s : iso(new Date(p));
}

// ── Templates: ready-made files so owners know what to fill in ──
const TEMPLATES: Record<ImportKind, string[][]> = {
  members: [
    ["First name", "Surname", "ID or passport number", "Passport country", "Date of birth", "Phone", "Email", "Old member number", "Daily limit (g)", "Monthly limit (g)", "Notes"],
    ["Lebo", "Mokoena", "8001015009087", "", "", "082 123 4567", "lebo@example.co.za", "GS-0012", "", "", ""],
    ["Pieter", "Botha", "A1234567", "Namibia", "1985-03-02", "073 555 1234", "", "GS-0013", "10", "300", "Prefers sativa"],
  ],
  products: [
    ["Product name", "Category", "Selling price (R)", "Sold by", "Barcode", "Brand", "Strain", "Strain type", "THC %", "CBD %", "Size", "Low-stock level", "Stock on hand", "Cost price (R)", "Supplier", "Expiry date", "Batch"],
    ["Durban Poison", "Flower", "120.00", "grams", "", "", "Durban Poison", "sativa", "22", "", "", "50", "250", "45.00", "Cape Growers", "", "DP-001"],
    ["King-size papers", "Accessories", "25.00", "units", "6001234567890", "RAW", "", "", "", "", "32 leaves", "10", "40", "12.50", "", "", ""],
    ["Choc chip cookie", "Edibles", "45.00", "units", "", "", "", "", "", "", "10 mg", "5", "30", "20.00", "", "2027-03-31", "CK-07"],
  ],
  stock: [
    ["Barcode", "Product name", "Size", "Quantity", "Cost price (R)", "Supplier", "Expiry date", "Batch"],
    ["6001234567890", "King-size papers", "32 leaves", "100", "12.50", "RAW SA", "", "INV-2041"],
    ["", "Durban Poison", "", "500", "45.00", "Cape Growers", "2027-06-30", "DP-002"],
  ],
};

export function downloadTemplate(kind: ImportKind): void {
  const csv = TEMPLATES[kind].map((r) => r.map((c) => (/[",;\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\r\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `cannapos-${kind}-template.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export interface RowResult { row: number; status: "new" | "duplicate" | "error"; name: string | null; message: string }
export interface ImportResult { rows: RowResult[]; new: number; duplicate: number; error: number; import_id: string | null }
export const IMPORT_RPC: Record<ImportKind, string> = { members: "import_members", products: "import_products", stock: "import_stock" };

// Setup wizard hand-off: pages opened from the wizard show a "Back to setup" bar.
const SETUP_KEY = "cannapos.setupReturn";
export const setupReturn = { get: () => sessionStorage.getItem(SETUP_KEY), set: () => sessionStorage.setItem(SETUP_KEY, "/welcome"), clear: () => sessionStorage.removeItem(SETUP_KEY) };

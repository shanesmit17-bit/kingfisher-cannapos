// Money and weights must look the same on every device: "R 8 420,50" and "12,5 g" (South African style).
// Most browsers know the en-ZA format, but some (older Safari/iPad builds, some Linux and Android web views)
// ship without it and quietly fall back to US style ("8,420.50"). On those devices only, this teaches
// Number.toLocaleString("en-ZA") the right format. Devices that already get it right are left alone.

const NBSP = " ";

function formatZA(n: number, opts?: Intl.NumberFormatOptions): string {
  if (!Number.isFinite(n)) return String(n);
  const max = Math.min(20, Math.max(opts?.maximumFractionDigits ?? Math.max(3, opts?.minimumFractionDigits ?? 0), opts?.minimumFractionDigits ?? 0));
  const min = Math.min(opts?.minimumFractionDigits ?? 0, max);
  let [int, frac = ""] = Math.abs(n).toFixed(max).split(".");
  while (frac.length > min && frac.endsWith("0")) frac = frac.slice(0, -1);
  if (opts?.useGrouping !== false && int.length > 3) int = int.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
  const neg = n < 0 && /[1-9]/.test(int + frac);
  return (neg ? "-" : "") + int + (frac ? "," + frac : "");
}

export function installNumberFormatFix() {
  try {
    const probe = (1234.5).toLocaleString("en-ZA", { minimumFractionDigits: 2 });
    if (probe === `1${NBSP}234,50` || probe === "1 234,50") return; // this browser already formats en-ZA properly
  } catch { /* no Intl at all: fall through */ }
  const native = Number.prototype.toLocaleString;
  // eslint-disable-next-line no-extend-native
  Number.prototype.toLocaleString = function (this: number, locales?: string | string[], options?: Intl.NumberFormatOptions) {
    const plain = !options || (!options.style || options.style === "decimal") && !options.notation && !options.minimumIntegerDigits && !options.maximumSignificantDigits;
    if (locales === "en-ZA" && plain) return formatZA(Number(this), options);
    return native.call(this, locales, options);
  } as typeof Number.prototype.toLocaleString;
}

export const __test = { formatZA };

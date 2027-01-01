// Shared helpers for CannaPOS edge functions: CORS limited to our own sites, JSON replies.
const allowed = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",")
  .map((o) => o.trim())
  // The site moved from Cloudflare Pages to a Worker. The old address isn't ours any more, even if the setting still lists it.
  .filter((o) => o && !o.endsWith(".pages.dev"));

export function isAllowedOrigin(origin: string): boolean {
  return allowed.includes(origin) || /^https:\/\/([a-z0-9-]+-)?kingfisher-cannapos\.smitspty\.workers\.dev$/.test(origin);
}

// Parses a JSON request body and accepts only a plain object.
export async function readObject(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const v = await req.json();
    return v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function corsHeaders(req: Request): HeadersInit {
  const origin = req.headers.get("origin") ?? "";
  const ok = isAllowedOrigin(origin);
  // Unknown origins get no Access-Control-Allow-Origin header at all, so browsers block them.
  return {
    ...(ok ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export function preflight(req: Request): Response | null {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(req) });
  if (req.method !== "POST") return json(req, { error: "Method not allowed" }, 405);
  return null;
}

// Supabase provides keys either as the newer JSON dictionaries or as legacy single keys.
function pick(jsonVar: string, legacyVar: string): string {
  const raw = Deno.env.get(jsonVar);
  if (raw) {
    try {
      const keys = JSON.parse(raw) as Record<string, string>;
      if (keys.default) return keys.default;
      const first = Object.values(keys)[0];
      if (first) return first;
    } catch { /* fall back to the legacy variable */ }
  }
  const legacy = Deno.env.get(legacyVar);
  if (!legacy) throw new Error(`Missing ${jsonVar} / ${legacyVar}`);
  return legacy;
}

export const SECRET_KEY = () => pick("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
export const PUBLISHABLE_KEY = () => pick("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");

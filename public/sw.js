/* KingFisher CannaPOS service worker: lets the till open and keep selling without internet (load-shedding).
   The build fills in the file list and version below. The Supabase API is never cached: only the app's own
   files and product photos are. */
const VERSION = "__SW_VERSION__";
const PRECACHE = __SW_PRECACHE__;
const APP = `cannapos-app-${VERSION}`;
const IMAGES = "cannapos-images-v1";
const IMAGE_PATH = "/storage/v1/object/public/product-images/";
const MAX_IMAGES = 600;

// The website answers unknown addresses with the app's page, so a missing file comes back as a web page, not an error.
const isPage = (res) => (res.headers.get("content-type") ?? "").includes("text/html");

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(APP);
    // Save every file. If the page or an app file is missing, this version isn't used: the till keeps the complete
    // version it has, and the browser tries again later (files already saved here are not downloaded twice).
    const failed = [];
    await Promise.all(PRECACHE.map(async (url) => {
      try {
        if (await cache.match(url)) return;
        const res = await fetch(new Request(url, { cache: "reload" }));
        if (!res.ok || (url !== "/" && isPage(res))) throw new Error("missing");
        // A redirected answer can't be used to open a page, so keep a clean copy of it.
        await cache.put(url, res.redirected ? new Response(await res.blob(), { status: 200, headers: res.headers }) : res);
      } catch { if (url === "/" || url.startsWith("/assets/")) failed.push(url); /* pictures are fetched again when used */ }
    }));
    if (failed.length) throw new Error(`Offline copy incomplete: ${failed.length} files missing`);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith("cannapos-app-") && key !== APP) await caches.delete(key);
    await self.clients.claim();
  })());
});

async function trimImages() {
  const cache = await caches.open(IMAGES);
  const keys = await cache.keys();
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_IMAGES))) await cache.delete(k);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);

  // Product photos (Supabase public storage): show the saved copy at once, refresh it in the background.
  if (url.pathname.startsWith(IMAGE_PATH)) {
    event.respondWith((async () => {
      const cache = await caches.open(IMAGES);
      const hit = await cache.match(req, { ignoreVary: true });
      const fresh = fetch(req).then(async (res) => {
        if (res.ok || res.type === "opaque") { await cache.put(req, res.clone()); void trimImages(); }
        return res;
      }).catch(() => undefined);
      if (hit) { event.waitUntil(fresh); return hit; }
      return (await fresh) ?? Response.error();
    })());
    return;
  }

  if (url.origin !== self.location.origin) return; // the API and everything else: straight to the network

  // Opening a page: the newest app when online, the saved app when not.
  if (req.mode === "navigate") {
    event.respondWith((async () => {
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 5000);
        const res = await fetch(req, { signal: ctl.signal });
        clearTimeout(t);
        return res;
      } catch {
        const cache = await caches.open(APP);
        return (await cache.match("/", { ignoreVary: true })) ?? Response.error();
      }
    })());
    return;
  }

  // App files have a content hash in their name, so a saved copy is always right.
  event.respondWith((async () => {
    const cache = await caches.open(APP);
    const hit = await cache.match(req, { ignoreSearch: url.pathname.startsWith("/assets/"), ignoreVary: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (url.pathname.startsWith("/assets/") && isPage(res)) return Response.error(); // an old file that's gone
      if (res.ok && !isPage(res) && (url.pathname.startsWith("/assets/") || url.pathname.startsWith("/brand/") || /\.(png|svg|webp|woff2|webmanifest)$/.test(url.pathname))) {
        await cache.put(req, res.clone());
      }
      return res;
    } catch {
      return Response.error();
    }
  })());
});

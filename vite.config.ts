import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const DEFAULT_SUPABASE_URL = "https://otshboeqfefccrodshwq.supabase.co";

// Fills the security headers (public/_headers) with the Supabase project this build talks to,
// so the Content-Security-Policy always matches VITE_SUPABASE_URL.
function securityHeaders(supabaseUrl: string): Plugin {
  return {
    name: "cannapos-security-headers",
    apply: "build",
    closeBundle() {
      const origin = new URL(supabaseUrl).origin;
      if (!/^https:\/\/[a-z0-9.-]+$/.test(origin)) throw new Error(`VITE_SUPABASE_URL must be an https origin, got ${origin}`);
      const file = resolve(__dirname, "dist/_headers");
      const out = readFileSync(file, "utf8")
        .replaceAll("__SUPABASE_HTTPS__", origin)
        .replaceAll("__SUPABASE_WSS__", origin.replace(/^https:/, "wss:"));
      writeFileSync(file, out);
    },
  };
}

// Offline mode: fills the service worker (public/sw.js) with every file the app needs to open without internet,
// and a version from their names, so each deploy replaces the saved copy on the tills.
function serviceWorker(): Plugin {
  return {
    name: "cannapos-service-worker",
    apply: "build",
    closeBundle() {
      const dist = resolve(__dirname, "dist");
      const files: string[] = [];
      const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
          const full = join(dir, name);
          if (statSync(full).isDirectory()) walk(full);
          else files.push("/" + relative(dist, full).split("\\").join("/"));
        }
      };
      walk(dist);
      // Old browsers' .woff duplicates of the .woff2 fonts aren't needed on the till.
      const precache = files.filter((f) => !["/_headers", "/sw.js", "/index.html"].includes(f) && !f.endsWith(".woff") && !f.endsWith(".map")).sort();
      precache.unshift("/"); // the app's page (Cloudflare serves index.html at /)
      const version = createHash("sha256").update(files.sort().join("|") + readFileSync(join(dist, "index.html")) + readFileSync(join(dist, "sw.js"))).digest("hex").slice(0, 12);
      const sw = join(dist, "sw.js");
      writeFileSync(sw, readFileSync(sw, "utf8").replace("__SW_VERSION__", version).replace("__SW_PRECACHE__", JSON.stringify(precache)));
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const supabaseUrl = env.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  return {
    plugins: [react(), securityHeaders(supabaseUrl), serviceWorker()],
    // Shown in problem reports, so KingFisher knows which version a till was running.
    define: { __APP_BUILD__: JSON.stringify(new Date().toISOString().slice(0, 16).replace("T", " ")) },
    build: {
      sourcemap: false,
      // Oldest browsers CannaPOS supports (docs/DEVICES.md): about 3+ years of Chrome/Edge/Samsung/Brave,
      // Safari on iPadOS 15.4+, Firefox ESR. esbuild lowers newer syntax and adds -webkit- prefixes for these.
      target: ["chrome92", "edge92", "firefox115", "safari15.4", "ios15.4"],
      cssTarget: ["chrome92", "edge92", "firefox115", "safari15.4", "ios15.4"],
      rollupOptions: { output: { manualChunks: { react: ["react", "react-dom", "react-router-dom"], supabase: ["@supabase/supabase-js"] } } },
    },
  };
});

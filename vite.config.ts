import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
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

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const supabaseUrl = env.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL;
  return {
    plugins: [react(), securityHeaders(supabaseUrl)],
    build: {
      sourcemap: false,
      target: "es2022",
      rollupOptions: { output: { manualChunks: { react: ["react", "react-dom", "react-router-dom"], supabase: ["@supabase/supabase-js"] } } },
    },
  };
});

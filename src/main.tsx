import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource/inter/400.css";
import "@fontsource/inter/500.css";
import "@fontsource/inter/600.css";
import "@fontsource/inter/700.css";
import "@fontsource/plus-jakarta-sans/600.css";
import "@fontsource/plus-jakarta-sans/700.css";
import "@fontsource/plus-jakarta-sans/800.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "./styles/tokens.css";
import "./styles/app.css";
import "./styles/brand.css";
import "./styles/office.css";
import "./styles/payroll.css";
import App from "./App";
import { installFocusTrap } from "./lib/focusTrap";
import { installErrorLog } from "./lib/support";
import { installNumberFormatFix } from "./lib/locale";
import { verifyTill } from "./lib/device";
import { supabase, isConfigured } from "./lib/supabase";

installNumberFormatFix();
installFocusTrap();
installErrorLog();
// A phone or tablet paired to a till that no longer exists drops back to the normal sign-in.
if (isConfigured) void verifyTill((fn, args) => supabase.rpc(fn, args), () => supabase.auth.signOut({ scope: "local" }));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Offline mode: the service worker keeps a copy of the app so the till opens during load-shedding.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { void navigator.serviceWorker.register("/sw.js").catch(() => undefined); });
}

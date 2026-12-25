import { lazy, type ComponentType } from "react";

// Screens most people rarely open load on demand, so a budget tablet starts the till faster.
// The offline copy (service worker) still keeps every screen. If an update replaced the file a tab
// was about to load, reload once to pick up the new version instead of showing an error.
export function lazyPage<T extends ComponentType<object>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().then(
      (m) => { sessionStorage.removeItem("cannapos.chunkReload"); return m; },
      (err: unknown) => {
        if (!sessionStorage.getItem("cannapos.chunkReload")) {
          sessionStorage.setItem("cannapos.chunkReload", "1");
          window.location.reload();
          return new Promise<{ default: T }>(() => undefined);
        }
        throw err;
      },
    ),
  );
}

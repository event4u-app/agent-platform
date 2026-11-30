import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { LangKeyed } from "../../i18n/LangKeyed.js";
import { AcRoot } from "../../ui/AcRoot.js";
import { storedUsage } from "../../ipc.js";
import { createActions } from "../../vm/actions.js";
import { withStoredUsage } from "../../vm/build.js";
import { emptyViewModel, loadViewModel } from "../../vm/load.js";
import { resweepToolsIfStale } from "../../vm/slow-cache.js";
import { ASProvider, useAS } from "../../vm/store.js";
import type { ViewModel } from "../../vm/types.js";
import { withSwitchEffects } from "../engines/switch-effects.js";
import { forwardedOverlay, forwardToMain, goInMain, openAppFromTray, openMainWindow } from "./bridge.js";
import { Tray } from "./Tray.js";

export { TRAY_MAX_HEIGHT } from "./tray-height.js";
import { trayMaxHeight } from "./tray-height.js";

/** Overlays opened in the popover go to the main window. */
export function TrayBridge() {
  const s = useAS();
  const { overlay, close } = s;
  useEffect(() => {
    if (overlay.kind === "none") return;
    const o = forwardedOverlay(overlay);
    if (o) void forwardToMain(o);
    close();
  }, [overlay, close]);
  return null;
}

/** Re-read on every show — the slow parts (tooling sweep, latest versions,
 *  doctor) come from the cache, the sweep re-runs only when a minute old;
 *  Escape hides the popover. */
/** How often the hidden tray takes the CLI's stored readouts (the daemon polls every minute). */
export const STORED_USAGE_MS = 60_000;

export function TrayLifecycle() {
  const { reload, update } = useAS();
  // `update` is rebuilt with every view model; the effect must not restart on it.
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(() => {
    // The readouts the CLI already holds, at once and without a fetch: the bars
    // are current when the tray opens, while the full reload runs behind them.
    const freshen = () =>
      void storedUsage()
        .then((stored) => updateRef.current((vm) => ({ accounts: withStoredUsage(vm.accounts, stored) })))
        .catch(() => {});
    freshen();
    const tick = window.setInterval(freshen, STORED_USAGE_MS);
    let unlisten: (() => void) | null = null;
    let gone = false;
    try {
      getCurrentWebviewWindow()
        .onFocusChanged(({ payload: focused }) => {
          if (!focused) return;
          resweepToolsIfStale();
          freshen();
          void reload();
        })
        .then((u) => (gone ? u() : (unlisten = u)))
        .catch(() => {});
    } catch {
      /* non-Tauri env */
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void invoke("tray_hide").catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => {
      gone = true;
      unlisten?.();
      window.clearInterval(tick);
      window.removeEventListener("keydown", onKey);
    };
  }, [reload]);
  return null;
}

/** The window follows the card's height (Rust keeps it anchored to the icon). */
export function useFitWindow() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const r = el.getBoundingClientRect();
      const height = Math.min(Math.ceil(r.height), trayMaxHeight());
      // The width too: the v2 card is 340 px, the v3 card 360 px.
      if (height > 0) void invoke("tray_resize", { width: Math.ceil(r.width), height }).catch(() => {});
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, []);
  return ref;
}

function TrayFrame() {
  const ref = useFitWindow();
  return (
    <div ref={ref} className="w-[340px]">
      <TrayBridge />
      <TrayLifecycle />
      <Tray
        onOpenApp={() => void openMainWindow()}
        onGo={(screen) => void goInMain(screen)}
        onOpenAccountApp={(appId, accountId) => void openAppFromTray(appId, accountId)}
        onQuit={() => void forwardToMain({ kind: "quit" })}
      />
    </div>
  );
}

/** Switching from the tray carries the same notice + relink as in the window. */
export function trayActions(getVm: () => ViewModel, reload: () => Promise<void>) {
  return withSwitchEffects(createActions(getVm, reload), getVm);
}

/** Second entry (tray.html): the tray popover over the same view model. */
export default function TrayApp() {
  return (
    <AcRoot>
      <ASProvider initial={emptyViewModel()} load={loadViewModel} actions={trayActions}>
        <LangKeyed>
          <TrayFrame />
        </LangKeyed>
      </ASProvider>
    </AcRoot>
  );
}

import React from "react";
import { createRoot } from "react-dom/client";
import RedesignApp from "./redesign/RedesignApp.js";
import V3App from "./v3/adapter/V3App.js";
import { getUiWindow } from "./settings-store.js";
import { applyAppearance, loadAppearance } from "./v3/adapter/appearance.js";
import "./index.css";
import { applyTheme, getTheme } from "./theme.js";
import { installDebugLog } from "./debug-log.js";
import { startEngineNotices } from "./v3/adapter/engine-notices.js";

// The debug log: the last 100 actions and errors of this window, for bug reports (Settings › General).
installDebugLog();

// Apply the saved theme before first paint so there is no flash.
applyTheme(getTheme());
if (getUiWindow() === "v3") applyAppearance(loadAppearance(), typeof matchMedia !== "undefined" && matchMedia("(prefers-color-scheme: dark)").matches);
// Told instead of asking (views-that-are-told 2.3): this window holds one `engine watch`; its loops
// re-read on a notice and poll slowly while it holds. index.html is the main window's page, the only
// window the allow-list gives `engine watch` to.
startEngineNotices();
// The launch-at-login default follows the start-up claim (redesign/engines/startup.ts).

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {getUiWindow() === "v3" ? <V3App /> : <RedesignApp />}
  </React.StrictMode>,
);

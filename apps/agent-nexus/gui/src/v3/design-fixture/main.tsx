/**
 * Design fixture: the real v3 window with the demo data of the reference
 * boards, so the app and the design can be compared screen by screen.
 * Open /design.html?theme=darcula&view=…&health=down|ready&away=1.
 * Not shipped: design.html is not in vite's build inputs.
 */
import { createRoot } from "react-dom/client";
import type { Accent } from "../themes/resolve.js";
import { Scene } from "./scene.js";
import { pinLanguage } from "../../i18n/index.js";

/** Machine values the page falls back to, not copy. */
const DEFAULT_VIEW = "main";
const DEFAULT_THEME = "darcula";

const q = new URLSearchParams(location.search);
// The page compares against the English reference boards.
pinLanguage("en");

createRoot(document.getElementById("root")!).render(
  <Scene view={q.get("view") ?? DEFAULT_VIEW} theme={q.get("theme") || DEFAULT_THEME} accent={(q.get("accent") || "theme") as Accent} health={q.get("health") ?? undefined} away={!!q.get("away")} />,
);

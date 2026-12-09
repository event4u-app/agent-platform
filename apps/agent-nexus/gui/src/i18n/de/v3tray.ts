import type { v3tray as en } from "../en/v3tray.js";

/** German copy — `v3tray` namespace (see en/v3tray.ts). Informal "du"; every English key, no extras. */
export const v3tray: { readonly [K in keyof typeof en]: string } = {
  "v3tray.openApp": "Agent Nexus öffnen",
  "v3tray.tool": "Tool",
  "v3tray.more": "{count} weitere ›",
  "v3tray.limits": "Limits",
};

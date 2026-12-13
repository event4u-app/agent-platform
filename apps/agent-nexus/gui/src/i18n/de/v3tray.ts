import type { v3tray as en } from "../en/v3tray.js";

/** German copy — `v3tray` namespace (see en/v3tray.ts). Informal "du"; every English key, no extras. */
export const v3tray: { readonly [K in keyof typeof en]: string } = {
  "v3tray.openApp": "Agent Nexus öffnen",
  "v3tray.tool": "Tool",
  "v3tray.more": "{count} weitere ›",
  "v3tray.limits": "Limits",
  "v3tray.env.title": "Umgebungen",
  "v3tray.env.copy": "Adresse von {env} kopieren",
  "v3tray.env.warned": "Endet bald",
  "v3tray.env.copyFailed": "Die Adresse ließ sich nicht kopieren.",
  "v3tray.env.copied": "Kopiert",
  "v3tray.env.extend": "{env} um 1 h verlängern",
  "v3tray.env.stop": "{env} stoppen",
  "v3tray.env.share": "{env} teilen…",
  "v3tray.env.unshare": "Freigabe von {env} beenden",
  "v3tray.env.failed": "Das hat nicht geklappt: {message}",
};

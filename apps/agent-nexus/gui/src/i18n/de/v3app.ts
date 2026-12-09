import type { v3app as en } from "../en/v3app.js";

/** German copy — `v3app` namespace (see en/v3app.ts). Informal "du"; every English key, no extras. */
export const v3app: { readonly [K in keyof typeof en]: string } = {
  "v3app.noChatTarget": "Noch kein Claude-Konto oder Ordner, in dem ein Chat starten könnte",
  "v3app.switchesAfterTurn": "Wechselt nach dieser Antwort zum {view}",
  "v3app.view.terminal": "Terminal",
  "v3app.view.chat": "Chat",
  "v3app.yourTerminal": "deinem Terminal",
  "v3app.yourTerminalAlone": "Dein Terminal",
  "v3app.focusFailed": "Fokussieren fehlgeschlagen: {error}",
  "v3app.thisSession": "diese Sitzung",
  "v3app.takenOver": "„{title}“ läuft jetzt in Agent Nexus",
};

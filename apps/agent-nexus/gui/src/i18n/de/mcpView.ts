import type { mcpView as en } from "../en/mcpView.js";

/** German copy — `mcpView` namespace (see en/mcpView.ts). Informal "du"; every English key, no extras. */
export const mcpView: { readonly [K in keyof typeof en]: string } = {
  "mcpView.loading": "Die Konfiguration jedes Kontos wird gelesen …",
  "mcpView.none": "Noch kein Claude- oder Codex-Konto.",
  "mcpView.intro": "Aus der eigenen Konfiguration jedes Tools gelesen. Um einen Server oder ein Plugin hinzuzufügen oder zu ändern, bearbeite diese Datei oder nutze den eigenen Befehl des Tools (claude mcp add, codex mcp add) – Agent Nexus installiert nichts.",
  "mcpView.reveal": "Konfiguration zeigen",
  "mcpView.empty": "Keine MCP-Server oder Plugins eingerichtet.",
  "mcpView.scope.user": "jedes Projekt",
  "mcpView.plugin": "Plugin",
  "mcpView.pluginOff": "Plugin · aus",
  "mcpView.readFailed": "Die MCP-Konfiguration konnte nicht gelesen werden: {reason}",
};

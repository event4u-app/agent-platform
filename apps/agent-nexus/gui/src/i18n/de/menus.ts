import type { menus as en } from "../en/menus.js";

/** German copy – `menus` namespace. Informal "du"; every English key, no extras. */
export const menus: { readonly [K in keyof typeof en]: string } = {
  "menus.open.button": "Öffnen",
  "menus.open.titleDefault": "In {label} öffnen (Standard) · ⌘O",
  "menus.open.titleNone": "Kein Standardziel — wähle eins unter Einstellungen › Öffnen in",
  "menus.open.in": "Öffnen in…",
  "menus.open.menu": "Öffnen in",
  "menus.hint.default": "Standard",
  "menus.hint.last": "zuletzt benutzt",
  "menus.hint.notInstalled": "nicht installiert",
  "menus.hint.pr": "PR #{number}",
  "menus.hint.opensOn": "öffnet mit {account}",
  "menus.sub.editor": "Editor",
  "menus.sub.app": "Agent-App",
  "menus.sub.terminal": "Terminal",
  "menus.sub.files": "Dateien",
  "menus.sub.web": "Web",
  "menus.configure": "Ziele einrichten…",
  "menus.pr.open": "PR auf GitHub öffnen",
  "menus.pr.on": "PR #{number} auf GitHub",
  "menus.pr.checks": "Checks",
  "menus.app.note": "Angeboten wird nur die App des Tools dieser Sitzung. Dieselbe Unterhaltung dort fortzusetzen geht nur, wo die App das unterstützt.",
  "menus.terminal.attach": "Im Terminal anhängen",
  "menus.terminal.attachNote": "Eine gemeinsame Sitzung: Eingaben auf beiden Seiten gehen an denselben Agenten.",
  "menus.terminal.focus": "Sein Terminal nach vorn holen",
  "menus.empty": "Auf diesem Mac nichts gefunden.",
};

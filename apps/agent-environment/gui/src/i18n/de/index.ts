import type { en } from "../en/index.js";

/** German: informal "du"; every English key, no extras. */
export const de: { readonly [K in keyof typeof en]: string } = {
  "app.title": "Agent Environment",
  "app.tabs": "Ansichten",
  "app.tab.environments": "Umgebungen",
  "app.tab.start": "Neu starten",
  "app.tab.machines": "Rechner",
  "app.tab.settings": "Einstellungen",
  "app.refresh": "Aktualisieren",
  "app.loading": "Liest von agent-environment …",
  "app.error.cli": "agent-environment hat mit einem Fehler geantwortet: {message}",
  "app.copied": "Adresse kopiert.",
  "app.start.manifest": "Manifest",
  "app.start.manifestHint": "Der vollständige Pfad zur agent-environment.yml des Projekts.",
  "app.start.tree": "Baum",
  "app.start.continue": "Weiter",
  "app.start.invalid": "Gib den vollständigen Pfad einer agent-environment.yml und einen Baumnamen an.",
  "app.start.started": "Gestartet. Die Umgebung erscheint hier, sobald agent-environment sie meldet.",
  "app.settings.unavailable": "Die Einstellungen konnten nicht gelesen werden: {message}",
  "app.settings.saved": "Gespeichert. Laufende Umgebungen behalten die Werte, mit denen sie gestartet sind.",
  "tray.title": "Laufende Umgebungen",
  "tray.none": "Keine Umgebung läuft.",
  "tray.open": "Fenster öffnen",
  "tray.quit": "Beenden",
};

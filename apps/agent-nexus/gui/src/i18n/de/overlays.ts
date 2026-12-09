import type { overlays as en } from "../en/overlays.js";

/** German copy – `overlays` namespace. Informal "du"; every English key, no extras. */
export const overlays: { readonly [K in keyof typeof en]: string } = {
  "overlays.recent": "Zuletzt genutzte Sitzungen",
  "overlays.recentAside": "halte ⌃, drücke Tab",
  "overlays.noRepo": "kein Repo",
  "overlays.needsYouChip": "braucht dich",
  "overlays.needsYou": "Braucht dich",
  "overlays.inboxKeys": "⌘J weiter · ↵ erledigen · L später",
  "overlays.allLater": "Alle später",
  "overlays.nothing": "Im Moment braucht dich nichts.",
  "overlays.earlier": "Früher heute",
  "overlays.children_one": "{count} Untereintrag",
  "overlays.children_other": "{count} Untereinträge",
};

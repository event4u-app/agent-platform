import type { kit as en } from "../en/kit.js";

/** German copy – `kit` namespace. Informal "du"; every English key, no extras. */
export const kit: { readonly [K in keyof typeof en]: string } = {
  "kit.dur.d": "{n}T",
  "kit.dur.h": "{n}h",
  "kit.dur.m": "{n}m",
  "kit.dur.s": "{n}s",
  "kit.age": "{age} alt",
  "kit.checked.now": "soeben geprüft",
  "kit.checked.ago": "geprüft vor {age}",
  "kit.batch.clear": "Auswahl aufheben  Esc",
  "kit.batch.selected": "{count} ausgewählt",
  "kit.batch.selectFirst": "{label} · wähle zuerst Sitzungen aus",
  "kit.batch.pinSelected": "Ausgewählte anheften",
  "kit.batch.pinCount": "{count} ausgewählte anheften",
  "kit.batch.archiveSelected": "Ausgewählte archivieren",
  "kit.batch.archiveCount": "{count} ausgewählte archivieren",
  "kit.batch.cleanTip": "Worktrees aufräumen (nur gemergte PRs; solche mit Änderungen werden übersprungen)",
  "kit.batch.pin": "Anheften",
  "kit.batch.archive": "Archivieren",
  "kit.batch.clean": "Worktrees aufräumen",
  "kit.batch.cleanTitle": "Entfernt Worktrees, deren PR gemergt wurde; solche mit Änderungen werden übersprungen",
  "kit.batch.end": "Beenden…",
  "kit.later": "Später (L) — zurückstellen, bis sich etwas ändert",
} as const;

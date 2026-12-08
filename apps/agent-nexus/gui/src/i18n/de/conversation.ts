/** German copy — `conversation` namespace (see en/conversation.ts). */
import type { conversation as en } from "../en/conversation.js";

export const conversation: { [K in keyof typeof en]: string } = {
  "conversation.cleared": "Kontext hier geleert – der Agent kennt das Obige nicht mehr",
  "conversation.cleared.tip": "Die Nachrichten darüber bleiben zum Lesen stehen; der Agent beginnt ab hier neu",
  "conversation.carry.handoff": "Übergabe",
  "conversation.carry.note": "Notiz",
  "conversation.carry.none": "nichts",
  "conversation.carry.pins_one": "{count} angeheftete Nachricht",
  "conversation.carry.pins_other": "{count} angeheftete Nachrichten",
  "conversation.carry.automatic": "automatisch",
  "conversation.carry.line": "Mitgenommen: {what}",
  "conversation.partMissing": "Ein früherer Teil liegt nicht mehr auf dem Datenträger",
  "conversation.partMissing.tip": "Sein Verlauf wurde entfernt, deshalb beginnt der Verlauf oben später als die Unterhaltung",
  "conversation.info.label": "Kontext geleert",
  "conversation.info.cleared_one": "einmal",
  "conversation.info.cleared_other": "{count}-mal",
} as const;

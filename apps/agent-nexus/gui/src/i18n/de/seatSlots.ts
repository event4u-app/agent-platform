import type { seatSlots as en } from "../en/seatSlots.js";

/** German copy — `seatSlots` namespace (see en/seatSlots.ts). Informal "du"; every English key, no extras. */
export const seatSlots: { readonly [K in keyof typeof en]: string } = {
  "seatSlots.folder": "Ordner",
  "seatSlots.branch": "Branch",
  "seatSlots.model": "Modell",
  "seatSlots.account": "Konto",
  "seatSlots.reading": "Die Unterhaltung wird gelesen…",
  "seatSlots.unreadable": "Die Unterhaltung konnte nicht gelesen werden: {error}",
  "seatSlots.newer": "Claude Code {version} ist neuer als die Versionen, mit denen Agent Nexus getestet wurde – manche Schritte werden hier womöglich nicht angezeigt. Hol das Terminal nach vorn, um alles zu sehen.",
  "seatSlots.answerFocus": "Beantworte sie in {where} – Terminal fokussieren holt es nach vorn.",
  "seatSlots.answer": "Beantworte sie in {where}.",
  "seatSlots.openFailed": "Konnte nicht im Browser geöffnet werden: {error}",
  "seatSlots.opensIn": "{account} öffnet sich jetzt in {browser}",
};

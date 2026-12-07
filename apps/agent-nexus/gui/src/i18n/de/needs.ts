import type { needs as en } from "../en/needs.js";

/** German copy – `needs` namespace. Informal "du"; every English key, no extras. */
export const needs: { readonly [K in keyof typeof en]: string } = {
  "needs.project.relinked": "Verschobenen Ordner von {project} neu verknüpft",
  "needs.project.imported": "Die von den IDE-Dateien verknüpften Ordner zu {project} hinzugefügt",
  "needs.proposal.badge": "MCP-Client",
  "needs.proposal.clientHint": "Diesen Namen hat sich der Client selbst gegeben; er beweist nicht, wer es ist",
  "needs.proposal.start": "schlägt vor, eine Sitzung zu starten",
  "needs.proposal.message": "schlägt eine Nachricht vor",
  "needs.proposal.folder": "Ordner",
  "needs.proposal.account": "Account",
  "needs.proposal.defaultAccount": "Standard",
  "needs.proposal.session": "Sitzung",
  "needs.proposal.foreign": "Von {client} geschrieben, nicht von dir",
  "needs.proposal.accept": "Annehmen",
  "needs.proposal.decline": "Ablehnen",
  "needs.proposal.decide": "Entscheiden",
  "needs.proposal.keys": "Mit den Knöpfen annehmen oder ablehnen · L später",
  "needs.proposal.done.started": "Angenommen: die Sitzung läuft ({session})",
  "needs.proposal.done.startedBare": "Angenommen: die Sitzung läuft",
  "needs.proposal.done.sent": "Angenommen: die Nachricht ist gesendet",
  "needs.proposal.done.failed": "Angenommen, aber es lief nicht: {reason}",
  "needs.proposal.done.declined": "Abgelehnt: nichts wurde gestartet oder gesendet",
  "needs.proposal.done.expired": "Dieser Vorschlag ist abgelaufen: nichts wurde gestartet oder gesendet",
  "needs.proposal.done.alreadyAccepted": "Schon anderswo angenommen; nichts geändert",
  "needs.proposal.done.alreadyDeclined": "Schon anderswo abgelehnt; nichts geändert",
  "needs.proposal.done.error": "Der Vorschlag ließ sich nicht beantworten: {reason}",
};

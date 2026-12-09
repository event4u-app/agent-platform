import type { webSeat as en } from "../en/webSeat.js";

/** German copy – `webSeat` namespace. Informal "du"; every English key, no extras. */
export const webSeat: { readonly [K in keyof typeof en]: string } = {
  "webSeat.notChosen": "Noch nicht gewählt — beim ersten Öffnen entsteht ein eigener Ordner",
  "webSeat.ownFolderIn": "Eigener Ordner in {browser}",
  "webSeat.ownFolderLater": "Eigener Ordner (beim nächsten Öffnen wird der Browser festgelegt)",
  "webSeat.linked": "{browser}-Profil „{name}“",
  "webSeat.linkedEmail": "{browser}-Profil „{name}“ · {email}",
  "webSeat.agentBrowser": "Ein Agent-Browser-Profil, das agent-nexus noch nicht öffnen kann",
  "webSeat.noneSeat": "Absichtlich kein Browser",
  "webSeat.inUse": "In Benutzung",
  "webSeat.kicker": "Browser für dieses Konto",
  "webSeat.done": "Fertig",
  "webSeat.opensIn": "{host} als {who} öffnet in:",
  "webSeat.notSignedHere": "Hier noch nicht angemeldet — melde dich dort einmal an, dann bleibt es so.",
  "webSeat.pickAnother": "{problem} — wähle unten einen anderen.",
  "webSeat.noBrowser": "Es ist kein unterstützter Browser installiert. Installiere Chrome, Brave, Edge, Vivaldi oder Chromium.",
  "webSeat.ownFolder": "Eigener Ordner",
  "webSeat.noProfile": "Kein eigenes Profil",
  "webSeat.armed": "Löscht den alten Ordner und die Web-Anmeldung darin — noch einmal klicken",
  "webSeat.ownDetail": "Ein Ordner nur für dieses Konto; melde dich dort einmal an",
  "webSeat.noEmail": "keine E-Mail angemeldet",
  "webSeat.taken": "Öffnet schon {name}",
  "webSeat.note": "Die Trennung der Browserdaten ist eine Bequemlichkeit, keine Sicherheitsgrenze. Ein verknüpftes Profil bleibt deins: agent-nexus schreibt oder löscht darin nie etwas.",
};

import type { voice as en } from "../en/voice.js";

/** German copy – `voice` namespace. Informal "du"; every English key, no extras. */
export const voice: { readonly [K in keyof typeof en]: string } = {
  "voice.mic.aria": "Mikrofon",
  "voice.mic.title": "Halten zum Sprechen, tippen zum Ein- und Ausschalten",
  "voice.state.off": "Mikrofon aus",
  "voice.state.muted": "Stumm",
  "voice.state.armed": "Bereit",
  "voice.state.listening": "Hört zu",
  "voice.state.pause": "Pause",
  "voice.state.writing": "Schreibt",
  "voice.state.sending_one": "Senden in {count} Sekunde",
  "voice.state.sending_other": "Senden in {count} Sekunden",
  "voice.state.speaking": "Spricht",
  "voice.level.aria": "Eingangspegel",
  "voice.device.aria": "Mikrofon-Gerät",
  "voice.done": "Fertig",
  "voice.done.title": "Diktat jetzt beenden",
  "voice.mute": "Mikrofon stummschalten",
  "voice.unmute": "Mikrofon wieder einschalten",
  "voice.unavailable": "Spracheingabe ist in dieser Version nicht enthalten",
  "voice.startFailed": "Spracheingabe konnte nicht starten",
  "voice.error.owner_busy": "Ein anderes Agent Nexus nutzt die Spracheingabe gerade, zum Beispiel in einem Terminal. Drück aufs Mikrofon, um es noch mal zu versuchen",
  "voice.error.no_device": "Kein Mikrofon gefunden. Drück aufs Mikrofon, um es noch mal zu versuchen",
  "voice.error.no_model": "Kein Sprachmodell installiert. Drück aufs Mikrofon, um es noch mal zu versuchen",
  "voice.error.io": "Die Spracheingabe ist mit einem Fehler beendet. Drück aufs Mikrofon, um es noch mal zu versuchen",
  "voice.error.busy": "Die Spracheingabe antwortet nicht. Drück aufs Mikrofon, um es noch mal zu versuchen",
};

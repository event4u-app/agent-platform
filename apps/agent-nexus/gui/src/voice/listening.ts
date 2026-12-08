/**
 * App side of listening: one reducer over the ear's events and the person's
 * actions. It returns the commands to send to the ear instead of sending them,
 * so the window, the tray and the pet drive the same ear the same way.
 * End of listening is never "send": a final only hands its text out.
 */

import type { VoiceCommand, VoiceEvent, VoiceLang, VoiceState } from "./protocol.js";

/** A press shorter than this is a tap (toggle); longer is a hold (stop on release). */
export const TAP_MS = 300;

export type ElementState = VoiceState | "sending-in";

export interface ListeningState {
  ear: VoiceState;
  lang: VoiceLang;
  pressedAt: number | null;
  /** Tap-to-toggle left listening on. */
  latched: boolean;
  /** The draft as it was when listening started, for Esc. */
  draftBefore: string | null;
  /** After Esc, a final that was already on its way is dropped. */
  discarding: boolean;
  countdown: { seconds: number } | null;
}

export type ListeningInput =
  | { type: "ear"; event: VoiceEvent }
  | { type: "press"; at: number; draft: string }
  | { type: "release"; at: number }
  | { type: "esc" }
  /** The utterance's chat is no longer the one shown: drop it without touching the draft. */
  | { type: "abandon" }
  | { type: "done" }
  | { type: "key" }
  | { type: "countdown"; seconds: number }
  | { type: "lang"; lang: VoiceLang };

export interface FinalText {
  text: string;
  lang: string;
  engine: string;
  start: number;
}

export interface ListeningResult {
  state: ListeningState;
  commands: VoiceCommand[];
  /** Esc: the draft to put back. */
  restore?: string;
  /** A final arrived with text to insert. */
  insert: FinalText | null;
}

export const initialListening = (lang: VoiceLang): ListeningState => ({
  ear: "off",
  lang,
  pressedAt: null,
  latched: false,
  draftBefore: null,
  discarding: false,
  countdown: null,
});

export function elementState(s: ListeningState): ElementState {
  return s.countdown ? "sending-in" : s.ear;
}

const active = (s: ListeningState) => s.pressedAt !== null || s.latched || s.ear === "listening" || s.ear === "pause" || s.ear === "writing";

const idle = (s: ListeningState): ListeningState => ({ ...s, pressedAt: null, latched: false, draftBefore: null });

export function reduceListening(s: ListeningState, input: ListeningInput): ListeningResult {
  const none = (state: ListeningState, commands: VoiceCommand[] = []): ListeningResult => ({ state, commands, insert: null });
  switch (input.type) {
    case "lang":
      return none({ ...s, lang: input.lang });
    case "countdown":
      return none({ ...s, countdown: { seconds: input.seconds } });
    case "key":
      return none({ ...s, countdown: null });
    case "press": {
      if (s.ear === "off") return none(s);
      // Only the main window drives this reducer, and only it may reopen the mic.
      if (s.ear === "muted") return none(s, [{ cmd: "mute", on: false }]);
      if (s.latched) return none({ ...s, latched: false, pressedAt: null }, [{ cmd: "stop" }]);
      return none({ ...s, pressedAt: input.at, draftBefore: input.draft, discarding: false, countdown: null }, [{ cmd: "listen", lang: s.lang }]);
    }
    case "release": {
      if (s.pressedAt === null) return none(s);
      if (input.at - s.pressedAt < TAP_MS) return none({ ...s, pressedAt: null, latched: true });
      return none({ ...s, pressedAt: null, latched: false }, [{ cmd: "stop" }]);
    }
    case "esc": {
      if (s.countdown) return none({ ...s, countdown: null });
      if (!active(s)) return none(s);
      const restore = s.draftBefore ?? undefined;
      const next = { ...idle(s), discarding: true };
      return restore === undefined ? { state: next, commands: [{ cmd: "cancel" }], insert: null } : { state: next, commands: [{ cmd: "cancel" }], restore, insert: null };
    }
    case "abandon": {
      if (!active(s)) return none({ ...s, countdown: null });
      return none({ ...idle(s), countdown: null, discarding: true }, [{ cmd: "cancel" }]);
    }
    case "done":
      if (!active(s)) return none(s);
      return none({ ...s, pressedAt: null, latched: false }, [{ cmd: "stop" }]);
    case "ear": {
      const e = input.event;
      if (e.t === "voice.state") {
        // `listen` itself answers armed (source open) before listening, so armed ends nothing.
        const ended = e.state === "off" || e.state === "muted";
        return none(ended ? { ...idle(s), ear: e.state } : { ...s, ear: e.state });
      }
      if (e.t === "voice.final") {
        const base = idle({ ...s, discarding: false });
        if (s.discarding || e.text === "") return none(base);
        return { state: base, commands: [], insert: { text: e.text, lang: e.lang, engine: e.engine, start: e.start } };
      }
      return none(s);
    }
  }
}

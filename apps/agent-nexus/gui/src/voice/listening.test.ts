import { describe, expect, it } from "vitest";
import type { VoiceEvent } from "./protocol.js";
import { elementState, initialListening, reduceListening, TAP_MS, type ListeningInput, type ListeningState } from "./listening.js";

const ear = (event: VoiceEvent): ListeningInput => ({ type: "ear", event });
const state = (s: "off" | "muted" | "armed" | "listening" | "pause" | "writing" | "speaking"): ListeningInput => ear({ v: 1, t: "voice.state", state: s });
const final = (text: string): ListeningInput => ear({ v: 1, t: "voice.final", utt: "u", text, lang: "en", engine: "file", start: 1, reason: "stop" });

function run(inputs: ListeningInput[], from: ListeningState = initialListening("en")) {
  let s = from;
  const out = inputs.map((i) => {
    const r = reduceListening(s, i);
    s = r.state;
    return r;
  });
  return { s, out };
}

describe("element state", () => {
  it("follows the ear's states", () => {
    for (const k of ["off", "muted", "armed", "listening", "pause", "writing", "speaking"] as const) {
      expect(elementState(run([state(k)]).s)).toBe(k);
    }
  });
  it("shows sending-in while the countdown runs", () => {
    const { s } = run([state("armed"), { type: "countdown", seconds: 3 }]);
    expect(elementState(s)).toBe("sending-in");
    expect(elementState(run([{ type: "countdown", seconds: 3 }, { type: "key" }], s).s)).toBe("armed");
  });
});

describe("one key: hold and tap", () => {
  const armed = state("armed");
  it("a press under 300 ms is a tap: listening stays on, the next tap stops it", () => {
    const { out, s } = run([armed, { type: "press", at: 1000, draft: "d" }, { type: "release", at: 1000 + TAP_MS - 1 }]);
    expect(out[1]!.commands).toEqual([{ cmd: "listen", lang: "en" }]);
    expect(out[2]!.commands).toEqual([]);
    expect(s.latched).toBe(true);
    const next = run([{ type: "press", at: 5000, draft: "d" }, { type: "release", at: 5050 }], s);
    expect(next.out[0]!.commands).toEqual([{ cmd: "stop" }]);
    expect(next.out[1]!.commands).toEqual([]);
    expect(next.s.latched).toBe(false);
  });
  it("a hold of 300 ms or more stops on release", () => {
    const { out, s } = run([armed, { type: "press", at: 0, draft: "" }, { type: "release", at: TAP_MS }]);
    expect(out[2]!.commands).toEqual([{ cmd: "stop" }]);
    expect(s.latched).toBe(false);
  });
  it("does nothing while off", () => {
    expect(run([state("off"), { type: "press", at: 0, draft: "" }]).out[1]!.commands).toEqual([]);
  });
  it("a press while muted only unmutes: it does not listen, and the release sends nothing", () => {
    const { out, s } = run([state("muted"), { type: "press", at: 0, draft: "" }, { type: "release", at: 900 }]);
    expect(out[1]!.commands).toEqual([{ cmd: "mute", on: false }]);
    expect(out[2]!.commands).toEqual([]);
    expect(s.pressedAt).toBeNull();
    expect(s.latched).toBe(false);
  });
  it("uses the language it was given", () => {
    const r = reduceListening({ ...initialListening("de"), ear: "armed" }, { type: "press", at: 0, draft: "" });
    expect(r.commands).toEqual([{ cmd: "listen", lang: "de" }]);
  });
});

describe("Esc, Done and the final", () => {
  it("Esc cancels, restores the draft as it was, and ignores a late final", () => {
    const { out, s } = run([state("armed"), { type: "press", at: 0, draft: "before" }, { type: "release", at: 10 }, state("listening"), { type: "esc" }, final("late")]);
    expect(out[4]!.commands).toEqual([{ cmd: "cancel" }]);
    expect(out[4]!.restore).toBe("before");
    expect(out[5]!.insert).toBeNull();
    expect(s.latched).toBe(false);
  });
  it("Esc with no utterance does nothing", () => {
    const r = run([state("armed"), { type: "esc" }]).out[1]!;
    expect(r.commands).toEqual([]);
    expect(r.restore).toBeUndefined();
  });
  it("Esc during the countdown only stops the countdown", () => {
    const { out, s } = run([state("armed"), { type: "countdown", seconds: 3 }, { type: "esc" }]);
    expect(out[2]!.commands).toEqual([]);
    expect(out[2]!.restore).toBeUndefined();
    expect(s.countdown).toBeNull();
  });
  it("Done sends stop", () => {
    const { out, s } = run([state("armed"), { type: "press", at: 0, draft: "" }, { type: "release", at: 10 }, { type: "done" }]);
    expect(out[3]!.commands).toEqual([{ cmd: "stop" }]);
    expect(s.latched).toBe(false);
  });
  it("a final hands its text out once and ends the utterance", () => {
    const { out, s } = run([state("armed"), { type: "press", at: 0, draft: "x" }, { type: "release", at: 500 }, final("hello there")]);
    expect(out[3]!.insert).toEqual({ text: "hello there", lang: "en", engine: "file", start: 1 });
    expect(s.draftBefore).toBeNull();
  });
  it("an empty final inserts nothing", () => {
    expect(run([state("armed"), final("")]).out[1]!.insert).toBeNull();
  });
});

describe("the ear's real listen sequence", () => {
  it("listen answers armed then listening; a hold released after 300 ms still sends stop", () => {
    const { out, s } = run([state("armed"), { type: "press", at: 0, draft: "" }, state("armed"), state("listening"), { type: "release", at: TAP_MS + 200 }]);
    expect(out[1]!.commands).toEqual([{ cmd: "listen", lang: "en" }]);
    expect(out[4]!.commands).toEqual([{ cmd: "stop" }]);
    expect(s.pressedAt).toBeNull();
  });

  it("a tap stays latched through armed, and the next tap stops", () => {
    const { s } = run([state("armed"), { type: "press", at: 0, draft: "" }, { type: "release", at: 10 }, state("armed"), state("listening")]);
    expect(s.latched).toBe(true);
    expect(run([{ type: "press", at: 900, draft: "" }], s).out[0]!.commands).toEqual([{ cmd: "stop" }]);
  });

  it("off and muted still end listening", () => {
    for (const k of ["off", "muted"] as const) {
      const { s } = run([state("armed"), { type: "press", at: 0, draft: "" }, state("listening"), state(k)]);
      expect(s.pressedAt).toBeNull();
      expect(s.latched).toBe(false);
    }
  });
});

describe("abandon (the chat changed under the utterance)", () => {
  it("cancels a running utterance, keeps the draft as it is, and drops its late final", () => {
    const { out, s } = run([state("armed"), { type: "press", at: 0, draft: "before" }, { type: "release", at: 10 }, state("listening"), { type: "abandon" }, final("late")]);
    expect(out[4]!.commands).toEqual([{ cmd: "cancel" }]);
    expect(out[4]!.restore).toBeUndefined();
    expect(out[5]!.insert).toBeNull();
    expect(s.latched).toBe(false);
  });

  it("stops a countdown and sends nothing when idle", () => {
    const r = run([state("armed"), { type: "countdown", seconds: 3 }, { type: "abandon" }]);
    expect(r.s.countdown).toBeNull();
    expect(r.out[2]!.commands).toEqual([]);
  });
});

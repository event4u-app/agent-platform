import { describe, expect, it } from "vitest";
import { countWords, decideSend, markSeen, SEEN_MIN_MS, seenAt, stopsCountdown, type AutoSendSettings, type VoiceInput } from "./autosend.js";

const on: AutoSendSettings = { autoSend: true, countdownMs: 3000 };
const off: AutoSendSettings = { autoSend: false, countdownMs: 3000 };
const meta = { start: 42, engine: "file" };

describe("auto-send", () => {
  it("inserts by default", () => {
    expect(decideSend({ text: "please run the tests now", settings: off, openQuestion: false, ...meta }).action).toBe("insert");
    expect(decideSend({ text: "please run the tests now", settings: off, openQuestion: true, ...meta }).action).toBe("insert");
  });
  it("counts down for three words or more, when on", () => {
    const d = decideSend({ text: "run the tests", settings: on, openQuestion: false, ...meta });
    expect(d.action).toBe("countdown");
    expect(d.countdownMs).toBe(3000);
  });
  it("inserts under three words", () => {
    expect(decideSend({ text: "run tests", settings: on, openQuestion: false, ...meta }).action).toBe("insert");
  });
  it("an answer to an open question sends at once", () => {
    expect(decideSend({ text: "yes please do", settings: on, openQuestion: true, ...meta }).action).toBe("send-now");
    expect(decideSend({ text: "yes please", settings: on, openQuestion: true, ...meta }).action).toBe("send-now");
  });
  it("one word is never sent alone, whatever the settings", () => {
    for (const settings of [on, off, { autoSend: true, countdownMs: 0 }]) {
      for (const openQuestion of [true, false]) {
        for (const text of ["yes", " yes ", "ja.", "stop"]) {
          expect(decideSend({ text, settings, openQuestion, ...meta }).action).toBe("insert");
        }
      }
    }
  });
  it("empty text is inserted (nothing)", () => {
    expect(decideSend({ text: "   ", settings: on, openQuestion: true, ...meta }).action).toBe("insert");
  });
  it("the input is unseen until the person sends it", () => {
    const d = decideSend({ text: "run the tests", settings: on, openQuestion: false, ...meta });
    expect(d.input).toEqual({ mode: "voice", seen: false, start: 42, engine: "file" });
    expect(markSeen(d.input)).toEqual({ mode: "voice", seen: true, start: 42, engine: "file" });
    expect(d.input.seen).toBe(false);
  });
  it("wait / warte or any key stops the countdown", () => {
    expect(stopsCountdown({ kind: "speech", text: "Wait" })).toBe(true);
    expect(stopsCountdown({ kind: "speech", text: "warte." })).toBe(true);
    expect(stopsCountdown({ kind: "speech", text: "wait for the build" })).toBe(false);
    expect(stopsCountdown({ kind: "key" })).toBe(true);
  });
  it("counts words across whitespace", () => {
    expect(countWords("  a  b\tc\n")).toBe(3);
    expect(countWords("")).toBe(0);
  });

  it("a send counts as seen only once the latest final had 800 ms on screen", () => {
    const i: VoiceInput = { mode: "voice", seen: true, start: 42, engine: "file" };
    expect(SEEN_MIN_MS).toBe(800);
    expect(seenAt(i, 1000, 1799).seen).toBe(false);
    expect(seenAt(i, 1000, 1800).seen).toBe(true);
    expect(seenAt(i, 1000, 900).seen).toBe(false);
  });
});

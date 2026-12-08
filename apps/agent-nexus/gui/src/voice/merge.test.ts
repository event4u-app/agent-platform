import { describe, expect, it } from "vitest";
import type { VoiceEvent } from "./protocol.js";
import { display, emptyUtterance, insertAtCaret, joinSegments, reduceUtterance, type Utterance } from "./merge.js";

const partial = (utt: string, text: string): VoiceEvent => ({ v: 1, t: "voice.partial", utt, text });
const final = (utt: string, text: string): VoiceEvent => ({ v: 1, t: "voice.final", utt, text, lang: "en", engine: "file", start: 1, reason: "silence" });

describe("live text", () => {
  it("shows a partial dimmed at the caret and never in the draft value", () => {
    const u = reduceUtterance(emptyUtterance, partial("u1", "hello wor")).utterance;
    const segs = display("say  now", 4, u.partial);
    expect(segs).toEqual([
      { text: "say ", dim: false },
      { text: "hello wor", dim: true },
      { text: " now", dim: false },
    ]);
    expect(joinSegments(segs.filter((s) => !s.dim))).toBe("say  now");
  });

  it("a later partial replaces the earlier one", () => {
    let u: Utterance = emptyUtterance;
    u = reduceUtterance(u, partial("u1", "hel")).utterance;
    u = reduceUtterance(u, partial("u1", "hello there")).utterance;
    expect(u.partial).toBe("hello there");
  });

  it("typed, spoken, typed gives one line in order", () => {
    let draft = "first ";
    let caret = draft.length;
    let u: Utterance = emptyUtterance;
    u = reduceUtterance(u, partial("u1", "second")).utterance;
    // typing continues at the caret while the partial is shown
    draft = draft + "typed";
    caret = draft.length;
    expect(joinSegments(display(draft, caret, u.partial))).toBe("first typed second");
    const r = reduceUtterance(u, final("u1", "second"));
    expect(r.utterance).toEqual(emptyUtterance);
    const merged = insertAtCaret(draft, caret, r.insert!);
    expect(merged.text).toBe("first typed second");
    const after = insertAtCaret(merged.text, merged.caret, " third");
    expect(after.text).toBe("first typed second third");
    expect(after.text.includes("\n")).toBe(false);
  });

  it("inserts at the caret in the middle and keeps the caret after the final", () => {
    const m = insertAtCaret("ab cd", 3, "xx");
    expect(m.text).toBe("ab xx cd");
    expect(m.caret).toBe(5);
  });

  it("an empty final inserts nothing and clears the partial", () => {
    const u = reduceUtterance(emptyUtterance, partial("u1", "um")).utterance;
    const r = reduceUtterance(u, final("u1", ""));
    expect(r.insert).toBeNull();
    expect(r.utterance.partial).toBe("");
  });

  it("clamps a caret outside the draft", () => {
    expect(insertAtCaret("ab", 99, "c").text).toBe("ab c");
    expect(insertAtCaret("ab", -3, "c").text).toBe("c ab");
  });

  it("ignores events of a stale utterance", () => {
    let u = reduceUtterance(emptyUtterance, partial("u2", "new")).utterance;
    u = reduceUtterance(u, partial("u1", "old")).utterance;
    expect(u.partial).toBe("new");
    expect(reduceUtterance(u, final("u1", "old")).insert).toBeNull();
  });
});

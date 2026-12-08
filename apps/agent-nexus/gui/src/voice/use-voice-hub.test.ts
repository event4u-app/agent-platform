import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { VoiceEvent } from "./protocol.js";

// Handles commands as ear.rs does: a listen while an utterance runs changes nothing and says nothing.
const ear = vi.hoisted(() => ({
  sink: null as ((e: VoiceEvent) => void) | null,
  utt: false,
  start: vi.fn(async (cb: (e: VoiceEvent) => void) => {
    ear.sink = cb;
    cb({ v: 1, t: "voice.state", state: "off" });
    return { pid: 1, already: false, dropped: 0 };
  }),
  command: vi.fn(async (c: { cmd: string }) => {
    if (c.cmd !== "listen" || ear.utt) return;
    ear.utt = true;
    ear.sink?.({ v: 1, t: "voice.state", state: "listening" });
  }),
  stop: vi.fn(async () => {}),
}));
vi.mock("./bridge.js", () => ({ voiceStart: ear.start, voiceCommand: ear.command, voiceMute: vi.fn(), voiceStop: ear.stop }));

import { useVoice } from "./use-voice.js";
import { voiceHub, VOICE_IN_USE } from "./hub.js";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  ear.utt = false;
});

const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const finalLine = (text: string): VoiceEvent => ({ v: 1, t: "voice.final", utt: "u1", text, lang: "en", engine: "t", start: 1, reason: "silence" });

function speak(text: string) {
  act(() => {
    ear.utt = false;
    ear.sink?.(finalLine(text));
    ear.sink?.({ v: 1, t: "voice.state", state: "armed" });
  });
}

function composer() {
  let draft = { text: "", caret: 0 };
  const hook = renderHook(() => useVoice({ draft: () => draft, setDraft: (text, caret) => void (draft = { text, caret }), autoSend: vi.fn(), lang: "en" }));
  return { ...hook, draft: () => draft.text };
}

describe("use-voice by default holds the ear through the window's hub", () => {
  it("one start for both; while dictation records, the conversation's Talk is refused and the words land in the draft", async () => {
    const heard: VoiceEvent[] = [];
    const off = voiceHub.subscribe("conversation", (e) => heard.push(e));
    await voiceHub.ensure();
    const c = composer();
    act(() => c.result.current.press());
    await flush();
    expect(ear.start).toHaveBeenCalledTimes(1);
    expect(voiceHub.listenOwner()).toBe("dictation");
    await expect(voiceHub.command("conversation", { cmd: "listen", lang: "en" })).rejects.toThrow(VOICE_IN_USE);
    act(() => c.result.current.release());
    speak("two");
    expect(c.draft()).toBe("two");
    expect(heard.some((e) => e.t === "voice.final")).toBe(false);
    c.unmount();
    off();
  });

  it("while the conversation listens, a dictation press is refused: the answer never reaches the draft", async () => {
    const heard: VoiceEvent[] = [];
    const off = voiceHub.subscribe("conversation", (e) => heard.push(e));
    await voiceHub.ensure();
    const c = composer();
    act(() => c.result.current.release());
    await flush();
    await voiceHub.command("conversation", { cmd: "listen", lang: "en" });
    act(() => c.result.current.press());
    await flush();
    expect(c.result.current.unavailable).toBe(VOICE_IN_USE);
    speak("yes");
    expect(c.draft()).toBe("");
    expect(heard.filter((e) => e.t === "voice.final").map((e) => (e as { text: string }).text)).toEqual(["yes"]);
    c.unmount();
    off();
  });

  it("way out: with the composer gone and conversation mode off, the hub stops the ear", async () => {
    const off = voiceHub.subscribe("conversation", vi.fn());
    const c = composer();
    act(() => c.result.current.press());
    await flush();
    speak("hi");
    c.unmount();
    off();
    await flush();
    expect(ear.stop).toHaveBeenCalledTimes(1);
  });
});

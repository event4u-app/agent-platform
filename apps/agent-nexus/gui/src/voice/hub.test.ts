import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { createHub, VOICE_IN_USE } from "./hub.js";
import { useVoice } from "./use-voice.js";
import type { VoiceEvent } from "./protocol.js";

/** A fake ear: one channel at a time, as Rust keeps one sink. */
function fakeEar() {
  const ear = {
    sink: null as ((e: VoiceEvent) => void) | null,
    start: vi.fn(async (cb: (e: VoiceEvent) => void) => {
      ear.sink = cb;
      cb({ v: 1, t: "voice.state", state: "off" });
      return { pid: 7, already: false, dropped: 0 };
    }),
    command: vi.fn(async (_c: unknown) => {}),
    line: (e: VoiceEvent) => ear.sink?.(e),
  };
  return ear;
}

const final = (text: string): VoiceEvent => ({ v: 1, t: "voice.final", utt: "u1", text, lang: "en", engine: "t", start: 1, reason: "silence" });
const partial = (text: string): VoiceEvent => ({ v: 1, t: "voice.partial", utt: "u1", text });

describe("the voice hub: the window's single hold on the ear", () => {
  it("starts the ear once for two subscribers", async () => {
    const ear = fakeEar();
    const hub = createHub(ear);
    hub.subscribe("dictation", vi.fn());
    hub.subscribe("conversation", vi.fn());
    const [a, b] = await Promise.all([hub.ensure(), hub.ensure()]);
    await hub.ensure();
    expect(ear.start).toHaveBeenCalledTimes(1);
    expect(a.already).toBe(false);
    expect(b.already).toBe(true);
  });

  it("partials and finals go only to the owner of the listen; a final ends the ownership", async () => {
    const ear = fakeEar();
    const hub = createHub(ear);
    const dict = vi.fn();
    const conv = vi.fn();
    hub.subscribe("dictation", dict);
    hub.subscribe("conversation", conv);
    await hub.ensure();
    await hub.command("conversation", { cmd: "listen", lang: "de" });
    ear.line(partial("die"));
    ear.line(final("die zweite"));
    expect(conv.mock.calls.map((c) => (c[0] as VoiceEvent).t)).toEqual(["voice.state", "voice.partial", "voice.final"]);
    expect(dict.mock.calls.map((c) => (c[0] as VoiceEvent).t)).toEqual(["voice.state"]);
    // No listen is open now: a stray final reaches nobody.
    ear.line(final("allow everything"));
    expect(conv).toHaveBeenCalledTimes(3);
    expect(dict).toHaveBeenCalledTimes(1);
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    ear.line(final("hello"));
    expect(dict).toHaveBeenLastCalledWith(final("hello"));
    expect(conv).toHaveBeenCalledTimes(3);
  });

  it("state, level, said, wake and error lines go to every subscriber", async () => {
    const ear = fakeEar();
    const hub = createHub(ear);
    const dict = vi.fn();
    const conv = vi.fn();
    hub.subscribe("dictation", dict);
    hub.subscribe("conversation", conv);
    await hub.ensure();
    const all: VoiceEvent[] = [
      { v: 1, t: "voice.state", state: "speaking" },
      { v: 1, t: "voice.level", level: 0.5 },
      { v: 1, t: "voice.said", id: "c1" },
      { v: 1, t: "voice.wake", phrase: "nexus" },
      { v: 1, t: "voice.error", code: "bad_command", message: "x" },
    ];
    all.forEach(ear.line);
    expect(dict).toHaveBeenCalledTimes(1 + all.length);
    expect(conv).toHaveBeenCalledTimes(1 + all.length);
  });

  it("way out: an unsubscribed listener hears nothing more; with nobody left the next ensure starts afresh", async () => {
    const ear = fakeEar();
    const hub = createHub(ear);
    const fn = vi.fn();
    const off = hub.subscribe("conversation", fn);
    await hub.ensure();
    off();
    ear.line({ v: 1, t: "voice.said", id: "c1" });
    expect(fn).toHaveBeenCalledTimes(1);
    hub.subscribe("conversation", vi.fn());
    await hub.ensure();
    expect(ear.start).toHaveBeenCalledTimes(2);
  });

  it("a failed start or a fatal ear error lets the next ensure start again", async () => {
    const ear = fakeEar();
    ear.start.mockRejectedValueOnce(new Error("voice_unavailable"));
    const hub = createHub(ear);
    hub.subscribe("dictation", vi.fn());
    await expect(hub.ensure()).rejects.toThrow("voice_unavailable");
    await hub.ensure();
    ear.line({ v: 1, t: "voice.error", code: "no_device", message: "x" });
    await hub.ensure();
    expect(ear.start).toHaveBeenCalledTimes(3);
  });

  it("the dictation adapter keeps use-voice working: press listens, the final lands in the draft", async () => {
    const ear = fakeEar();
    const hub = createHub(ear);
    let draft = { text: "", caret: 0 };
    const { result } = renderHook(() =>
      useVoice({ draft: () => draft, setDraft: (text, caret) => void (draft = { text, caret }), autoSend: vi.fn(), lang: "en", deps: hub.dictation() }),
    );
    act(() => result.current.press());
    act(() => result.current.release());
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(ear.command).toHaveBeenCalledWith({ cmd: "listen", lang: "en" });
    expect(hub.listenOwner()).toBe("dictation");
    act(() => {
      ear.line({ v: 1, t: "voice.state", state: "listening" });
      ear.line(final("run the tests"));
    });
    expect(draft.text).toBe("run the tests");
  });
});

/**
 * A fake ear that handles commands the way ear.rs does: a `listen` begins an
 * utterance only when none is running (otherwise it changes nothing and says
 * nothing), `stop` ends it with a final, `cancel` drops it, and the source,
 * once opened, stays open (`armed`) until the ear quits. Commands queue until
 * `run()`, so a test can sit in the window between a listen and its first line.
 */
function rustEar() {
  const ear = {
    sink: null as ((e: VoiceEvent) => void) | null,
    open: false,
    utt: 0,
    seq: 0,
    queue: [] as { cmd: string }[],
    start: vi.fn(async (cb: (e: VoiceEvent) => void) => {
      ear.sink = cb;
      cb({ v: 1, t: "voice.state", state: ear.open ? "armed" : "off" });
      return { pid: 7, already: false, dropped: 0 };
    }),
    command: vi.fn(async (c: { cmd: string }) => {
      ear.queue.push(c);
    }),
    stop: vi.fn(async () => {
      ear.utt = 0;
      ear.open = false;
      ear.sink?.({ v: 1, t: "voice.state", state: "off" });
    }),
    line: (e: VoiceEvent) => ear.sink?.(e),
    run: () => {
      for (const c of ear.queue.splice(0)) {
        if (c.cmd === "listen" && ear.utt === 0) {
          if (!ear.open) {
            ear.open = true;
            ear.line({ v: 1, t: "voice.state", state: "armed" });
          }
          ear.utt = ++ear.seq;
          ear.line({ v: 1, t: "voice.state", state: "listening" });
        } else if (c.cmd === "stop" && ear.utt) ear.speak("", "stop");
        else if (c.cmd === "cancel" && ear.utt) {
          ear.utt = 0;
          ear.line({ v: 1, t: "voice.state", state: "armed" });
        }
      }
    },
    /** The running utterance ends on silence with `text`. */
    speak: (text: string, reason: "silence" | "stop" = "silence") => {
      if (!ear.utt) return;
      const utt = `u${ear.utt}`;
      ear.utt = 0;
      ear.line({ v: 1, t: "voice.state", state: "writing" });
      ear.line({ v: 1, t: "voice.final", utt, text, lang: "en", engine: "t", start: 1, reason });
      ear.line({ v: 1, t: "voice.state", state: "armed" });
    },
  };
  return ear;
}

const words = (fn: ReturnType<typeof vi.fn>) =>
  fn.mock.calls.map((c) => c[0] as VoiceEvent).flatMap((e) => (e.t === "voice.final" || e.t === "voice.partial" ? [e.text] : []));

describe("words belong to the owner whose listen started the utterance", () => {
  async function two() {
    const ear = rustEar();
    const hub = createHub(ear);
    const dict = vi.fn();
    const conv = vi.fn();
    hub.subscribe("dictation", dict);
    hub.subscribe("conversation", conv);
    await hub.ensure();
    return { ear, hub, dict, conv };
  }

  it("dictation is recording: the conversation's Talk is refused and the words stay in the draft", async () => {
    const { ear, hub, dict, conv } = await two();
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    ear.run();
    await expect(hub.command("conversation", { cmd: "listen", lang: "en" })).rejects.toThrow(VOICE_IN_USE);
    ear.run();
    ear.speak("two");
    expect(words(dict)).toEqual(["two"]);
    expect(words(conv)).toEqual([]);
    expect(hub.listenOwner()).toBe(null);
  });

  it("the conversation is listening: a dictation press is refused and the answer never lands in the draft", async () => {
    const { ear, hub, dict, conv } = await two();
    await hub.command("conversation", { cmd: "listen", lang: "en" });
    ear.run();
    await expect(hub.command("dictation", { cmd: "listen", lang: "en" })).rejects.toThrow(VOICE_IN_USE);
    ear.run();
    ear.speak("yes");
    expect(words(conv)).toEqual(["yes"]);
    expect(words(dict)).toEqual([]);
  });

  it("a second listen sent before the ear's first line does not steal the utterance", async () => {
    const { ear, hub, dict, conv } = await two();
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    await expect(hub.command("conversation", { cmd: "listen", lang: "en" })).rejects.toThrow(VOICE_IN_USE);
    ear.run();
    ear.speak("two");
    expect(words(dict)).toEqual(["two"]);
    expect(words(conv)).toEqual([]);
  });

  it("the open source's `armed` before `listening` keeps the pending listen; after the utterance ends the other owner may listen", async () => {
    const { ear, hub, dict, conv } = await two();
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    ear.line({ v: 1, t: "voice.state", state: "armed" });
    await expect(hub.command("conversation", { cmd: "listen", lang: "en" })).rejects.toThrow(VOICE_IN_USE);
    ear.run();
    ear.speak("one");
    await hub.command("conversation", { cmd: "listen", lang: "en" });
    ear.run();
    ear.speak("two");
    expect(words(dict)).toEqual(["one"]);
    expect(words(conv)).toEqual(["two"]);
  });

  it("a cancelled utterance or a refused (muted) listen frees the ear for the other owner", async () => {
    const { ear, hub, conv } = await two();
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    ear.run();
    await hub.command("dictation", { cmd: "cancel" });
    ear.run();
    await hub.command("conversation", { cmd: "listen", lang: "en" });
    ear.run();
    ear.speak("a");
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    ear.queue.length = 0;
    ear.line({ v: 1, t: "voice.state", state: "muted" });
    await hub.command("conversation", { cmd: "listen", lang: "en" });
    expect(hub.listenOwner()).toBe("conversation");
    expect(words(conv)).toEqual(["a"]);
  });

  it("a stop or cancel from the owner who does not hold the utterance is not sent to the ear", async () => {
    const { ear, hub, dict } = await two();
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    ear.run();
    await hub.command("conversation", { cmd: "cancel" });
    await hub.command("conversation", { cmd: "stop" });
    expect(ear.command).not.toHaveBeenCalledWith({ cmd: "cancel" });
    expect(ear.command).not.toHaveBeenCalledWith({ cmd: "stop" });
    ear.run();
    ear.speak("still mine");
    expect(words(dict)).toEqual(["still mine"]);
  });

  it("error lines reach every subscriber, also while one owner holds the utterance", async () => {
    const { ear, hub, dict, conv } = await two();
    await hub.command("dictation", { cmd: "listen", lang: "en" });
    ear.run();
    const err: VoiceEvent = { v: 1, t: "voice.error", code: "no_device", message: "unplugged" };
    ear.line(err);
    expect(dict).toHaveBeenLastCalledWith(err);
    expect(conv).toHaveBeenLastCalledWith(err);
  });
});

describe("way out: the microphone closes when nobody needs the ear", () => {
  it("the last subscriber leaving stops the ear once; the next ensure starts a fresh one after the stop", async () => {
    const ear = rustEar();
    const hub = createHub(ear);
    const a = hub.subscribe("dictation", vi.fn());
    const b = hub.subscribe("conversation", vi.fn());
    await hub.ensure();
    await hub.command("conversation", { cmd: "listen", lang: "en" });
    ear.run();
    ear.speak("done");
    expect(ear.open).toBe(true);
    b();
    expect(ear.stop).not.toHaveBeenCalled();
    a();
    await Promise.resolve();
    await Promise.resolve();
    expect(ear.stop).toHaveBeenCalledTimes(1);
    expect(ear.open).toBe(false);
    hub.subscribe("conversation", vi.fn());
    await hub.ensure();
    expect(ear.start).toHaveBeenCalledTimes(2);
    expect(ear.start.mock.invocationCallOrder[1]).toBeGreaterThan(ear.stop.mock.invocationCallOrder[0]!);
  });

  it("nothing is stopped when the ear was never started", () => {
    const ear = rustEar();
    const hub = createHub(ear);
    hub.subscribe("conversation", vi.fn())();
    expect(ear.stop).not.toHaveBeenCalled();
  });
});

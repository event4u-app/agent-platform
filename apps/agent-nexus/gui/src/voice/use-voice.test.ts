import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useVoice, type VoiceDeps } from "./use-voice.js";
import type { VoiceCommand, VoiceEvent } from "./protocol.js";
import type { AutoSendSettings } from "./autosend.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

type Started = { pid: number; already: boolean; dropped: number };
/** A fresh ear says its first state (off: no source open yet) before anything else, as the real one does. */
function fakeEar(start: (cb: (e: VoiceEvent) => void) => Promise<Started> = async (cb) => (cb({ v: 1, t: "voice.state", state: "off" }), { pid: 1, already: false, dropped: 0 })) {
  let cb: (e: VoiceEvent) => void = () => {};
  const commands: VoiceCommand[] = [];
  const deps: VoiceDeps = {
    start: vi.fn(async (f: (e: VoiceEvent) => void) => {
      cb = f;
      return start(f);
    }),
    command: vi.fn(async (c: VoiceCommand) => void commands.push(c)),
  };
  return { deps, commands, line: (e: VoiceEvent) => act(() => cb(e)) };
}

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});
const final = (text: string, utt = "u1"): VoiceEvent => ({ v: 1, t: "voice.final", utt, text, lang: "en", engine: "file", start: 42, reason: "stop" });
const state = (s: "armed" | "listening" | "off" | "muted"): VoiceEvent => ({ v: 1, t: "voice.state", state: s });

function setup(o: { settings?: AutoSendSettings; ear?: ReturnType<typeof fakeEar>; session?: string; now?: () => number } = {}) {
  const ear = o.ear ?? fakeEar();
  const draft = { text: "", caret: 0 };
  const autoSend = vi.fn();
  const h = renderHook(({ session }: { session?: string }) =>
    useVoice({
      draft: () => draft,
      setDraft: (text, caret) => Object.assign(draft, { text, caret }),
      autoSend,
      settings: o.settings,
      lang: "en",
      deps: ear.deps,
      session,
      now: o.now,
    }),
    { initialProps: { session: o.session } },
  );
  return { ...ear, draft, autoSend, h };
}

describe("useVoice", () => {
  it("does not touch the ear before the first press; the first press starts it, then listens", async () => {
    const v = setup();
    expect(v.deps.start).not.toHaveBeenCalled();
    expect(v.h.result.current.state).toBe("off");
    act(() => v.h.result.current.press());
    await flush();
    expect(v.deps.start).toHaveBeenCalledTimes(1);
    expect(v.commands).toEqual([{ cmd: "listen", lang: "en" }]);
    v.line(state("listening"));
    expect(v.h.result.current.state).toBe("listening");
  });

  it("an ear that is unavailable leaves the element off with a reason, and sends nothing", async () => {
    const v = setup({ ear: fakeEar(() => Promise.reject("voice_unavailable")) });
    act(() => v.h.result.current.press());
    await flush();
    expect(v.h.result.current.state).toBe("off");
    expect(v.h.result.current.unavailable).toBe("voice_unavailable");
    expect(v.commands).toEqual([]);
  });

  it("puts a final at the caret, keeps the partial out of the draft, and marks the draft as spoken", async () => {
    let now = 1000;
    const v = setup({ now: () => now });
    v.draft.text = "fix  please";
    v.draft.caret = 4;
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.line({ v: 1, t: "voice.partial", utt: "u1", text: "the tes" });
    expect(v.h.result.current.partial).toBe("the tes");
    expect(v.draft.text).toBe("fix  please");
    v.line(final("the tests"));
    expect(v.draft.text).toBe("fix the tests please");
    expect(v.h.result.current.partial).toBe("");
    now += 800;
    expect(v.h.result.current.takeInput()).toEqual({ mode: "voice", seen: true, start: 42, engine: "file" });
    expect(v.h.result.current.takeInput()).toBeNull();
  });

  it("Esc restores the draft from before listening and drops the late final", async () => {
    const v = setup();
    v.draft.text = "keep this";
    v.draft.caret = 9;
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    expect(v.h.result.current.active).toBe(true);
    v.draft.text = "keep this and more";
    act(() => void v.h.result.current.key("Escape"));
    expect(v.draft.text).toBe("keep this");
    expect(v.commands.at(-1)).toEqual({ cmd: "cancel" });
    v.line(final("late words"));
    expect(v.draft.text).toBe("keep this");
    expect(v.h.result.current.takeInput()).toBeNull();
  });

  it("with auto-send on, three words count down and send with seen false; one word never sends", async () => {
    vi.useFakeTimers();
    const v = setup({ settings: { autoSend: true, countdownMs: 3000 } });
    act(() => v.h.result.current.press());
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    v.line(state("listening"));
    v.line(final("hello"));
    expect(v.h.result.current.state).not.toBe("sending-in");
    act(() => void vi.advanceTimersByTime(10_000));
    expect(v.autoSend).not.toHaveBeenCalled();
    v.line(state("armed"));
    act(() => v.h.result.current.press());
    v.line(state("listening"));
    v.line(final("run the tests", "u2"));
    expect(v.h.result.current.state).toBe("sending-in");
    expect(v.h.result.current.seconds).toBe(3);
    act(() => void vi.advanceTimersByTime(1000));
    expect(v.h.result.current.seconds).toBe(2);
    act(() => void vi.advanceTimersByTime(2000));
    expect(v.autoSend).toHaveBeenCalledTimes(1);
    expect(v.autoSend).toHaveBeenCalledWith("hello run the tests", { mode: "voice", seen: false, start: 42, engine: "file" });
    expect(v.h.result.current.state).not.toBe("sending-in");
    expect(v.h.result.current.takeInput()).toBeNull();
  });

  it("a typed key stops the countdown", async () => {
    vi.useFakeTimers();
    const v = setup({ settings: { autoSend: true, countdownMs: 3000 } });
    act(() => v.h.result.current.press());
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    v.line(state("listening"));
    v.line(final("run the tests"));
    expect(v.h.result.current.state).toBe("sending-in");
    act(() => v.h.result.current.typed());
    act(() => void vi.advanceTimersByTime(5000));
    expect(v.autoSend).not.toHaveBeenCalled();
    expect(v.h.result.current.takeInput()?.seen).toBe(true);
  });

  it("emptying the draft forgets that it held spoken words", async () => {
    const v = setup();
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.line(final("hello there"));
    act(() => v.h.result.current.draftChanged(""));
    expect(v.h.result.current.takeInput()).toBeNull();
  });

  it("a hold through the ear's real answer (armed, then listening) sends stop on release", async () => {
    let now = 0;
    const v = setup({ now: () => now });
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("armed"));
    v.line(state("listening"));
    now = 600;
    act(() => v.h.result.current.release());
    expect(v.commands).toEqual([{ cmd: "listen", lang: "en" }, { cmd: "stop" }]);
  });

  it("the ear's first state, arriving after start answered, does not end the first hold", async () => {
    let now = 0;
    let first: (e: VoiceEvent) => void = () => {};
    const v = setup({ now: () => now, ear: fakeEar(async (cb) => ((first = cb), { pid: 1, already: false, dropped: 0 })) });
    act(() => v.h.result.current.press());
    await flush();
    expect(v.commands).toEqual([]);
    act(() => first({ v: 1, t: "voice.state", state: "off" }));
    expect(v.commands).toEqual([{ cmd: "listen", lang: "en" }]);
    v.line(state("armed"));
    v.line(state("listening"));
    now = 600;
    act(() => v.h.result.current.release());
    expect(v.commands.at(-1)).toEqual({ cmd: "stop" });
  });

  it("owner_busy at start: the reason is shown, the element is off, and the next press tries again", async () => {
    let busy = true;
    const v = setup({
      ear: fakeEar(async (cb) => {
        if (busy) {
          cb({ v: 1, t: "voice.error", code: "owner_busy", message: "taken", owner: { pid: 9, kind: "cli", since: 1, beat: 1 } });
          cb({ v: 1, t: "voice.state", state: "off" });
        } else cb({ v: 1, t: "voice.state", state: "off" });
        return { pid: 1, already: false, dropped: 0 };
      }),
    });
    act(() => v.h.result.current.press());
    await flush();
    expect(v.h.result.current.state).toBe("off");
    expect(v.h.result.current.unavailable).toBe("owner_busy");
    expect(v.commands).toEqual([]);
    busy = false;
    act(() => v.h.result.current.press());
    await flush();
    expect(v.deps.start).toHaveBeenCalledTimes(2);
    expect(v.commands).toEqual([{ cmd: "listen", lang: "en" }]);
    v.line(state("listening"));
    expect(v.h.result.current.unavailable).toBeNull();
  });

  it("no_device on listen: the reason is shown and the next press listens again", async () => {
    const v = setup();
    act(() => v.h.result.current.press());
    await flush();
    expect(v.commands).toEqual([{ cmd: "listen", lang: "en" }]);
    v.line({ v: 1, t: "voice.error", code: "no_device", message: "no microphone" });
    expect(v.h.result.current.unavailable).toBe("no_device");
    expect(v.h.result.current.active).toBe(false);
    act(() => v.h.result.current.press());
    await flush();
    expect(v.commands.filter((c) => c.cmd === "listen")).toHaveLength(2);
  });

  it("an ear that died (off) is started again by the next press", async () => {
    const v = setup();
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.line(final("hi"));
    v.line(state("off"));
    act(() => v.h.result.current.press());
    await flush();
    expect(v.deps.start).toHaveBeenCalledTimes(2);
    expect(v.commands.filter((c) => c.cmd === "listen")).toHaveLength(2);
  });

  it("a final that belongs to another chat is cancelled, never inserted", async () => {
    const v = setup({ session: "claude/a/1" });
    v.draft.text = "draft";
    v.draft.caret = 5;
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.h.rerender({ session: "claude/a/2" });
    expect(v.commands.at(-1)).toEqual({ cmd: "cancel" });
    v.line(final("words for chat one"));
    expect(v.draft.text).toBe("draft");
    expect(v.h.result.current.takeInput()).toBeNull();
    v.line(state("armed"));
    expect(v.h.result.current.active).toBe(false);
  });

  it("a countdown does not follow a tab switch", async () => {
    vi.useFakeTimers();
    const v = setup({ settings: { autoSend: true, countdownMs: 2000 }, session: "a" });
    act(() => v.h.result.current.press());
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    v.line(state("listening"));
    v.line(final("run the tests"));
    expect(v.h.result.current.state).toBe("sending-in");
    v.h.rerender({ session: "b" });
    act(() => void vi.advanceTimersByTime(5000));
    expect(v.autoSend).not.toHaveBeenCalled();
    expect(v.h.result.current.state).not.toBe("sending-in");
  });

  it("a send by key or button within 800 ms of a final is not seen; at 800 ms it is", async () => {
    let now = 5000;
    const v = setup({ now: () => now });
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.line(final("run the tests"));
    now += 799;
    expect(v.h.result.current.takeInput()).toEqual({ mode: "voice", seen: false, start: 42, engine: "file" });
    v.line(state("armed"));
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.line(final("and the build", "u2"));
    now += 800;
    expect(v.h.result.current.takeInput()).toEqual({ mode: "voice", seen: true, start: 42, engine: "file" });
  });

  it("the clock counts from the latest final: an earlier one long on screen does not make a fresh one seen", async () => {
    let now = 0;
    const v = setup({ now: () => now });
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.line(final("first part"));
    now = 10_000;
    v.line(state("armed"));
    act(() => v.h.result.current.press());
    await flush();
    v.line(state("listening"));
    v.line(final("second part", "u2"));
    now += 100;
    expect(v.h.result.current.takeInput()?.seen).toBe(false);
  });

  it("Esc while the ear is still starting drops the queued press: nothing listens afterwards", async () => {
    let go: () => void = () => {};
    const v = setup({ ear: fakeEar((cb) => new Promise((r) => (go = () => (cb(state("off")), r({ pid: 1, already: false, dropped: 0 }))))) });
    act(() => v.h.result.current.press());
    await flush();
    let used = false;
    act(() => void (used = v.h.result.current.key("Escape")));
    expect(used).toBe(true);
    await act(async () => go());
    await flush();
    expect(v.commands).toEqual([]);
    expect(v.h.result.current.active).toBe(false);
  });

  it("a chat switch while the ear is still starting drops the queued press", async () => {
    let go: () => void = () => {};
    const v = setup({ session: "a", ear: fakeEar((cb) => new Promise((r) => (go = () => (cb(state("off")), r({ pid: 1, already: false, dropped: 0 }))))) });
    act(() => v.h.result.current.press());
    await flush();
    v.h.rerender({ session: "b" });
    await act(async () => go());
    await flush();
    expect(v.commands).toEqual([]);
    expect(v.h.result.current.active).toBe(false);
  });

  it("hears the ear only through the start callback: it subscribes to no event", async () => {
    const v = setup();
    act(() => v.h.result.current.press());
    await flush();
    expect(Object.keys(v.deps).sort()).toEqual(["command", "start"]);
    expect(v.deps.start).toHaveBeenCalledWith(expect.any(Function));
  });
});

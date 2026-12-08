import { beforeEach, describe, expect, it, vi } from "vitest";

const { invoke, listen, handlers, unlisten, Channel } = vi.hoisted(() => {
  const handlers: Array<(e: { payload: unknown }) => void> = [];
  const unlisten = vi.fn();
  class Channel<T> {
    onmessage: (m: T) => void = () => {};
  }
  return {
    handlers,
    unlisten,
    Channel,
    invoke: vi.fn(async (..._a: unknown[]): Promise<unknown> => undefined),
    listen: vi.fn(async (_name: string, h: (e: { payload: unknown }) => void) => {
      handlers.push(h);
      return unlisten;
    }),
  };
});
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

import { onVoiceLine, voiceCommand, voiceMute, voiceStart, voiceState, voiceStop, VOICE_LINE_EVENT } from "./bridge";

beforeEach(() => {
  invoke.mockClear();
  listen.mockClear();
  unlisten.mockClear();
  handlers.length = 0;
});

describe("voice bridge: commands", () => {
  it("starts the ear without naming a path or a binary: its only argument is the channel the lines come back on", async () => {
    invoke.mockResolvedValueOnce({ pid: 7, already: false, dropped: 0 });
    await expect(voiceStart(() => {})).resolves.toEqual({ pid: 7, already: false, dropped: 0 });
    const [name, args] = invoke.mock.calls[0]!;
    expect(name).toBe("voice_start");
    expect(Object.keys(args as object)).toEqual(["onLine"]);
    expect((args as { onLine: unknown }).onLine).toBeInstanceOf(Channel);
  });

  it("hands on the channel's lines that pass the contract check and drops the rest", async () => {
    const got: unknown[] = [];
    await voiceStart((e) => got.push(e));
    const ch = (invoke.mock.calls[0]![1] as { onLine: { onmessage: (m: unknown) => void } }).onLine;
    ch.onmessage({ v: 1, t: "voice.state", state: "armed" });
    ch.onmessage({ v: 1, t: "voice.partial", utt: "u1", text: "hi", samples: [1] });
    ch.onmessage({ v: 1, t: "voice.final", utt: "u1", text: "hi", lang: "en", engine: "file", start: 1, reason: "stop" });
    ch.onmessage("nonsense");
    expect(got).toEqual([
      { v: 1, t: "voice.state", state: "armed" },
      { v: 1, t: "voice.final", utt: "u1", text: "hi", lang: "en", engine: "file", start: 1, reason: "stop" },
    ]);
  });

  it("sends a typed command as an object, never as a pre-built line", async () => {
    await voiceCommand({ cmd: "listen", lang: "de" });
    expect(invoke).toHaveBeenCalledWith("voice_command", { cmd: { cmd: "listen", lang: "de" } });
  });

  it("refuses a command the contract does not have before it reaches Rust", async () => {
    await expect(voiceCommand({ cmd: "say", id: "", text: "x" })).rejects.toThrow();
    await expect(voiceCommand({ cmd: "listen", lang: "fr" } as never)).rejects.toThrow();
    await expect(voiceCommand({ cmd: "quit" })).rejects.toThrow(/voice_stop/);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("voiceMute only mutes: it passes no value; unmuting is a mute command from the main window", async () => {
    await voiceMute();
    await voiceCommand({ cmd: "mute", on: false });
    expect(invoke.mock.calls).toEqual([["voice_mute"], ["voice_command", { cmd: { cmd: "mute", on: false } }]]);
  });

  it("reads the ear's last state, and nothing that is not one", async () => {
    invoke.mockResolvedValueOnce("listening");
    await expect(voiceState()).resolves.toBe("listening");
    expect(invoke).toHaveBeenLastCalledWith("voice_state");
    invoke.mockResolvedValueOnce(null);
    await expect(voiceState()).resolves.toBeNull();
    invoke.mockResolvedValueOnce("shouting");
    await expect(voiceState()).resolves.toBeNull();
  });

  it("stops the ear", async () => {
    await voiceStop();
    expect(invoke).toHaveBeenCalledWith("voice_stop");
  });
});

describe("voice bridge: lines", () => {
  it("listens on the one event name and hands back the unlisten", async () => {
    const off = await onVoiceLine(() => {});
    expect(listen).toHaveBeenCalledWith(VOICE_LINE_EVENT, expect.any(Function));
    expect(VOICE_LINE_EVENT).toBe("voice://line");
    off();
    expect(unlisten).toHaveBeenCalledOnce();
  });

  it("passes on state lines that pass the contract check and drops everything else, words above all", async () => {
    const got: unknown[] = [];
    await onVoiceLine((e) => got.push(e));
    const emit = (payload: unknown) => handlers.forEach((h) => h({ payload }));
    emit({ v: 1, t: "voice.state", state: "listening" });
    emit({ v: 1, t: "voice.level", level: 0.4 });
    emit({ v: 1, t: "voice.state", state: "shouting" });
    emit({ v: 1, t: "voice.audio", samples: [1, 2, 3] });
    emit({ v: 1, t: "voice.partial", utt: "u1", text: "hi", samples: [1] });
    emit({ v: 1, t: "voice.partial", utt: "u1", text: "x".repeat(5000) });
    emit('{"v":1,"t":"voice.said","id":"s1"}');
    emit(null);
    emit(42);
    emit({ v: 1, t: "voice.final", utt: "u1", text: "forged words", lang: "en", engine: "file", start: 1, reason: "stop" });
    emit({ v: 1, t: "voice.partial", utt: "u1", text: "forged" });
    emit({ v: 1, t: "voice.error", code: "io", message: "m" });
    expect(got).toEqual([{ v: 1, t: "voice.state", state: "listening" }]);
  });
});

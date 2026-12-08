import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { VoiceEvent } from "../voice/protocol.js";

const ear = vi.hoisted(() => ({
  listeners: [] as ((e: VoiceEvent) => void)[],
  /** A fresh ear says its first state (off) on the channel before anything else. */
  start: vi.fn(async (cb: (e: VoiceEvent) => void) => {
    ear.listeners = [cb];
    cb({ v: 1, t: "voice.state", state: "off" });
    return { pid: 1, already: false, dropped: 0 };
  }),
  command: vi.fn(async (_c: unknown) => {}),
  mute: vi.fn(),
  stop: vi.fn(),
}));
vi.mock("../voice/bridge.js", () => ({
  voiceStart: ear.start,
  voiceCommand: ear.command,
  voiceMute: ear.mute,
  voiceStop: ear.stop,
}));

import { Composer } from "./composer.js";
import { setLangForTests } from "../i18n/index.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
  ear.listeners = [];
  vi.clearAllMocks();
  vi.useRealTimers();
});
HTMLCanvasElement.prototype.getContext = () => null;

function setup(over: Partial<Parameters<typeof Composer>[0]> = {}) {
  const props = { running: false, queued: 0, mode: "default" as const, onMode: vi.fn(), onSend: vi.fn(), onStop: vi.fn(), ...over };
  const r = render(<Composer {...props} />);
  return { ...props, r, box: screen.getByLabelText(/^(Message|Nachricht)$/) as HTMLTextAreaElement, mic: screen.getByRole("button", { name: /^(Microphone|Mikrofon)$/ }) };
}
const type = (box: HTMLTextAreaElement, v: string, caret = v.length) => fireEvent.change(box, { target: { value: v, selectionStart: caret } });
const line = (e: VoiceEvent) => act(() => ear.listeners.forEach((l) => l(e)));
const final = (text: string, utt = "u1"): VoiceEvent => ({ v: 1, t: "voice.final", utt, text, lang: "en", engine: "file", start: 42, reason: "stop" });
const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});
/** Moves the faked clock: how long the draft has been on screen. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
/** A tap: listening stays on until the next tap or the ear's own end. */
async function tap(mic: HTMLElement) {
  fireEvent.pointerDown(mic);
  fireEvent.pointerUp(mic);
  await flush();
  line({ v: 1, t: "voice.state", state: "listening" });
}

describe("Composer voice", () => {
  it("renders the mic next to Send; the ear is not started until it is used", () => {
    const c = setup();
    expect(c.mic.closest("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("off");
    expect(ear.start).not.toHaveBeenCalled();
  });

  it("a final goes in at the caret; the partial is only shown", async () => {
    const c = setup();
    type(c.box, "fix  please", 4);
    await tap(c.mic);
    line({ v: 1, t: "voice.partial", utt: "u1", text: "the tes" });
    expect(c.box.value).toBe("fix  please");
    expect(screen.getByText("the tes", { exact: false })).toBeTruthy();
    line(final("the tests"));
    expect(c.box.value).toBe("fix the tests please");
  });

  it("typed, spoken, typed gives one line in order", async () => {
    const c = setup();
    type(c.box, "please");
    await tap(c.mic);
    line(final("run the tests"));
    type(c.box, `${c.box.value} now`);
    expect(c.box.value).toBe("please run the tests now");
    expect(c.box.value.includes("\n")).toBe(false);
  });

  it("Esc restores the draft from before listening", async () => {
    const c = setup();
    type(c.box, "keep this");
    await tap(c.mic);
    type(c.box, "keep this and more");
    fireEvent.keyDown(c.box, { key: "Escape" });
    expect(c.box.value).toBe("keep this");
    expect(ear.command).toHaveBeenLastCalledWith({ cmd: "cancel" });
  });

  it("send by button after dictation carries voice, seen; a typed send stays three arguments", async () => {
    const c = setup();
    type(c.box, "typed only");
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    expect(vi.mocked(c.onSend).mock.calls[0]).toEqual(["typed only", [], []]);
    vi.useFakeTimers({ toFake: ["Date"] });
    await tap(c.mic);
    line(final("run the tests"));
    later(800);
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    expect(vi.mocked(c.onSend).mock.calls[1]).toEqual(["run the tests", [], [], { mode: "voice", seen: true, start: 42, engine: "file" }]);
    type(c.box, "typed again");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(vi.mocked(c.onSend).mock.calls[2]).toEqual(["typed again", [], []]);
  });

  it("Enter 799 ms after a final sends it unseen; Enter at 800 ms sends it seen", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = setup();
    await tap(c.mic);
    line(final("run the tests"));
    later(799);
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(vi.mocked(c.onSend).mock.calls[0]).toEqual(["run the tests", [], [], { mode: "voice", seen: false, start: 42, engine: "file" }]);
    line({ v: 1, t: "voice.state", state: "armed" });
    await tap(c.mic);
    line(final("and the build", "u2"));
    later(800);
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(vi.mocked(c.onSend).mock.calls[1]).toEqual(["and the build", [], [], { mode: "voice", seen: true, start: 42, engine: "file" }]);
  });

  it("words the person adds after a final keep the turn spoken; the clock still counts from the final", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const c = setup();
    await tap(c.mic);
    line(final("run the tests"));
    later(300);
    type(c.box, `${c.box.value} now`);
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(vi.mocked(c.onSend).mock.calls[0]).toEqual(["run the tests now", [], [], { mode: "voice", seen: false, start: 42, engine: "file" }]);
  });

  it("the countdown sends by itself with seen false, and never for one word", async () => {
    vi.useFakeTimers();
    const c = setup({ voiceSettings: { autoSend: true, countdownMs: 2000 } });
    fireEvent.pointerDown(c.mic);
    fireEvent.pointerUp(c.mic);
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    line({ v: 1, t: "voice.state", state: "listening" });
    line(final("hello"));
    act(() => void vi.advanceTimersByTime(10_000));
    expect(c.onSend).not.toHaveBeenCalled();
    line({ v: 1, t: "voice.state", state: "armed" });
    fireEvent.pointerDown(c.mic);
    fireEvent.pointerUp(c.mic);
    line({ v: 1, t: "voice.state", state: "listening" });
    line(final("run the tests", "u2"));
    expect(c.mic.closest("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("sending-in");
    act(() => void vi.advanceTimersByTime(2000));
    expect(c.onSend).toHaveBeenCalledTimes(1);
    expect(vi.mocked(c.onSend).mock.calls[0]).toEqual(["hello run the tests", [], [], { mode: "voice", seen: false, start: 42, engine: "file" }]);
    expect(c.box.value).toBe("");
  });

  it("an ear that is not in this build leaves the mic off and says why", async () => {
    ear.start.mockRejectedValueOnce("voice_unavailable");
    const c = setup();
    fireEvent.pointerDown(c.mic);
    fireEvent.pointerUp(c.mic);
    await flush();
    expect(c.mic.closest("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("off");
    expect(screen.getByText("Voice input is not part of this build")).toBeTruthy();
    expect(ear.command).not.toHaveBeenCalled();
    type(c.box, "still types");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(vi.mocked(c.onSend).mock.calls[0]).toEqual(["still types", [], []]);
  });

  it("passes axe while listening", async () => {
    const c = setup();
    await tap(c.mic);
    const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } }, resultTypes: ["violations"] });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("owner_busy says why in the chosen language, and the next press starts the ear again", async () => {
    setLangForTests("de");
    ear.start.mockImplementationOnce(async (cb: (e: VoiceEvent) => void) => {
      ear.listeners = [cb];
      cb({ v: 1, t: "voice.error", code: "owner_busy", message: "taken" });
      cb({ v: 1, t: "voice.state", state: "off" });
      return { pid: 1, already: false, dropped: 0 };
    });
    const c = setup();
    fireEvent.pointerDown(c.mic);
    fireEvent.pointerUp(c.mic);
    await flush();
    expect(screen.getByText(/Ein anderes Agent Nexus nutzt die Spracheingabe/)).toBeTruthy();
    expect(c.mic.closest("[data-mic-state]")?.getAttribute("data-mic-state")).toBe("off");
    fireEvent.pointerDown(c.mic);
    fireEvent.pointerUp(c.mic);
    await flush();
    expect(ear.start).toHaveBeenCalledTimes(2);
    expect(ear.command).toHaveBeenCalledWith({ cmd: "listen", lang: "de" });
  });

  it("switching to another chat mid-utterance cancels it; its final never lands in the new chat's draft", async () => {
    const c = setup({ sessionKey: "claude/a/1" });
    type(c.box, "for chat two");
    await tap(c.mic);
    c.r.rerender(<Composer running={false} queued={0} mode="default" onMode={c.onMode} onSend={c.onSend} onStop={c.onStop} sessionKey="claude/a/2" />);
    expect(ear.command).toHaveBeenLastCalledWith({ cmd: "cancel" });
    line(final("meant for chat one"));
    expect(c.box.value).toBe("for chat two");
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    expect(vi.mocked(c.onSend).mock.calls[0]).toEqual(["for chat two", [], []]);
  });

  it("a muted mic unmutes on press from this window", async () => {
    const c = setup();
    await tap(c.mic);
    line({ v: 1, t: "voice.state", state: "muted" });
    fireEvent.pointerDown(c.mic);
    fireEvent.pointerUp(c.mic);
    expect(ear.command).toHaveBeenLastCalledWith({ cmd: "mute", on: false });
  });

  it("dictation inserted by conversation mode is sent as voice: unseen right away, seen after it was on screen; typed stays typed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const insertRef: { current: ((text: string, from?: { start: number; engine: string }) => boolean) | null } = { current: null };
    const c = setup({ insertRef });
    act(() => void insertRef.current!("run the tests", { start: 7, engine: "file" }));
    expect(c.box.value).toBe("run the tests");
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(vi.mocked(c.onSend).mock.calls[0]).toEqual(["run the tests", [], [], { mode: "voice", seen: false, start: 7, engine: "file" }]);
    act(() => void insertRef.current!("and the build", { start: 9, engine: "file" }));
    later(800);
    fireEvent.click(screen.getByRole("button", { name: /Send/ }));
    expect(vi.mocked(c.onSend).mock.calls[1]).toEqual(["and the build", [], [], { mode: "voice", seen: true, start: 9, engine: "file" }]);
    // Without where it was heard, nothing claims voice.
    act(() => void insertRef.current!("typed by hand"));
    fireEvent.keyDown(c.box, { key: "Enter" });
    expect(vi.mocked(c.onSend).mock.calls[2]).toEqual(["typed by hand", [], []]);
  });
});

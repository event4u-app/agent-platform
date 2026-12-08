import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import type { VoiceEvent } from "./protocol.js";

const ear = vi.hoisted(() => ({ listeners: [] as ((e: VoiceEvent) => void)[], mute: vi.fn(async (..._a: unknown[]) => {}), start: vi.fn(), command: vi.fn(), stop: vi.fn(), state: vi.fn(async (): Promise<string | null> => null) }));
vi.mock("./bridge.js", () => ({
  onVoiceLine: async (cb: (e: VoiceEvent) => void) => {
    ear.listeners.push(cb);
    return () => void (ear.listeners = ear.listeners.filter((x) => x !== cb));
  },
  voiceMute: ear.mute,
  voiceStart: ear.start,
  voiceCommand: ear.command,
  voiceStop: ear.stop,
  voiceState: ear.state,
}));

import { TrayVoice } from "./status.js";
import { PetVoice } from "../pet/voice.js";
import { MIC_STATES } from "./mic.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
  ear.listeners = [];
  vi.clearAllMocks();
});
HTMLCanvasElement.prototype.getContext = () => null;

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});
const line = (e: VoiceEvent) => act(() => ear.listeners.forEach((l) => l(e)));
const badge = (root: HTMLElement) => root.querySelector("[data-mic-state]") as HTMLElement | null;

describe("tray and pet voice element", () => {
  it("shows nothing until the ear has said something", async () => {
    const tray = render(<TrayVoice />);
    const pet = render(<PetVoice />);
    await flush();
    expect(badge(tray.container)).toBeNull();
    expect(badge(pet.container)).toBeNull();
  });

  it("tray and pet render the same element for the same line, in every ear state", async () => {
    const tray = render(<TrayVoice />);
    const pet = render(<PetVoice />);
    await flush();
    for (const s of MIC_STATES) {
      if (s === "sending-in") continue;
      line({ v: 1, t: "voice.state", state: s });
      const a = badge(tray.container)!;
      const b = badge(pet.container)!;
      expect(a.getAttribute("data-mic-state")).toBe(s);
      expect(b.outerHTML).toBe(a.outerHTML);
    }
  });

  it("uses the same texts in German", async () => {
    setLangForTests("de");
    const tray = render(<TrayVoice />);
    const pet = render(<PetVoice />);
    await flush();
    line({ v: 1, t: "voice.state", state: "listening" });
    expect(badge(tray.container)!.textContent).toBe("Hört zu");
    expect(badge(pet.container)!.textContent).toBe("Hört zu");
  });

  it("the tray offers only mute: it calls voiceMute with no value and never starts or drives listening", async () => {
    render(<TrayVoice />);
    await flush();
    line({ v: 1, t: "voice.state", state: "armed" });
    expect(screen.queryByRole("button", { name: "Microphone" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Mute microphone" }));
    expect(ear.mute).toHaveBeenCalledTimes(1);
    expect(ear.mute.mock.calls[0]).toEqual([]);
    expect(ear.start).not.toHaveBeenCalled();
    expect(ear.command).not.toHaveBeenCalled();
    expect(ear.stop).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("the tray cannot unmute: muted shows the state and no button", async () => {
    render(<TrayVoice />);
    await flush();
    line({ v: 1, t: "voice.state", state: "muted" });
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByText("Unmute microphone")).toBeNull();
  });

  it("a tray or pet that opens after the ear started shows its last state at once", async () => {
    ear.state.mockResolvedValue("listening");
    const tray = render(<TrayVoice />);
    const pet = render(<PetVoice />);
    await flush();
    expect(badge(tray.container)?.getAttribute("data-mic-state")).toBe("listening");
    expect(badge(pet.container)?.getAttribute("data-mic-state")).toBe("listening");
    ear.state.mockResolvedValue(null);
  });

  it("a line that arrives while the state is being read wins over the read", async () => {
    let answer: (s: string | null) => void = () => {};
    ear.state.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const pet = render(<PetVoice />);
    await flush();
    line({ v: 1, t: "voice.state", state: "armed" });
    await act(async () => answer("listening"));
    expect(badge(pet.container)?.getAttribute("data-mic-state")).toBe("armed");
  });

  it("a word line reaching tray or pet shows no words and changes nothing", async () => {
    const tray = render(<TrayVoice />);
    const pet = render(<PetVoice />);
    await flush();
    line({ v: 1, t: "voice.state", state: "armed" });
    line({ v: 1, t: "voice.partial", utt: "u1", text: "forged partial" });
    line({ v: 1, t: "voice.final", utt: "u1", text: "forged final", lang: "en", engine: "file", start: 1, reason: "stop" });
    line({ v: 1, t: "voice.error", code: "io", message: "forged error" });
    line({ v: 1, t: "voice.said", id: "s1" });
    for (const root of [tray.container, pet.container]) {
      expect(badge(root)?.getAttribute("data-mic-state")).toBe("armed");
      expect(root.textContent).not.toMatch(/forged/);
    }
    expect(ear.command).not.toHaveBeenCalled();
    expect(ear.start).not.toHaveBeenCalled();
  });

  it("the pet has no control at all", async () => {
    const pet = render(<PetVoice />);
    await flush();
    line({ v: 1, t: "voice.state", state: "listening" });
    expect(pet.container.querySelector("button")).toBeNull();
  });

  it("passes axe", async () => {
    const { container } = render(<TrayVoice />);
    await flush();
    line({ v: 1, t: "voice.state", state: "listening" });
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });
});

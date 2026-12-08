import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Mic, MIC_STATES, MIC_TONES, voiceReason } from "./mic.js";
import { setLangForTests, tables } from "../i18n/index.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});
HTMLCanvasElement.prototype.getContext = () => null;

const base = { level: 0, onPress: () => {}, onRelease: () => {}, onKey: () => {} };

describe("mic element", () => {
  it("has one tone and icon per state, every state present", () => {
    expect([...MIC_STATES].sort()).toEqual(["armed", "listening", "muted", "off", "pause", "sending-in", "speaking", "writing"]);
    for (const s of MIC_STATES) {
      expect(MIC_TONES[s].tone).toBeTruthy();
      expect(MIC_TONES[s].cls).toMatch(/ac-/);
    }
    expect(new Set(MIC_STATES.map((s) => MIC_TONES[s].cls)).size).toBeGreaterThan(3);
  });

  it("says that a press unmutes while muted", () => {
    render(<Mic {...base} state="muted" />);
    expect(screen.getByRole("button", { name: "Microphone" }).getAttribute("title")).toBe("Unmute microphone");
    cleanup();
    render(<Mic {...base} state="armed" />);
    expect(screen.getByRole("button", { name: "Microphone" }).getAttribute("title")).toBe("Hold to talk, tap to switch on or off");
  });

  it("is a real button with aria-pressed and a live region", () => {
    const { container } = render(<Mic {...base} state="listening" />);
    const b = screen.getByRole("button", { name: "Microphone" });
    expect(b.tagName).toBe("BUTTON");
    expect(b.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector("[aria-live]")?.textContent).toBe("Listening");
    cleanup();
    render(<Mic {...base} state="armed" />);
    expect(screen.getByRole("button", { name: "Microphone" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("announces the countdown as a plural", () => {
    const { container, rerender } = render(<Mic {...base} state="sending-in" seconds={1} />);
    expect(container.querySelector("[aria-live]")?.textContent).toBe("Sending in 1 second");
    rerender(<Mic {...base} state="sending-in" seconds={3} />);
    expect(container.querySelector("[aria-live]")?.textContent).toBe("Sending in 3 seconds");
  });

  it("press, release and keys", () => {
    const onPress = vi.fn();
    const onRelease = vi.fn();
    const onKey = vi.fn();
    render(<Mic {...base} state="armed" onPress={onPress} onRelease={onRelease} onKey={onKey} />);
    const b = screen.getByRole("button", { name: "Microphone" });
    fireEvent.pointerDown(b);
    fireEvent.pointerUp(b);
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onRelease).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(b, { key: " " });
    fireEvent.keyDown(b, { key: " ", repeat: true });
    fireEvent.keyUp(b, { key: " " });
    expect(onPress).toHaveBeenCalledTimes(2);
    expect(onRelease).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(b, { key: "Escape" });
    expect(onKey).toHaveBeenCalledWith("Escape");
  });

  it("shows the device picker only with more than one device", () => {
    const one = [{ id: "a", name: "Built-in" }];
    const two = [...one, { id: "b", name: "USB" }];
    const onDevice = vi.fn();
    const { rerender } = render(<Mic {...base} state="armed" devices={one} device="a" onDevice={onDevice} />);
    expect(screen.queryByRole("combobox")).toBeNull();
    rerender(<Mic {...base} state="armed" devices={two} device="a" onDevice={onDevice} />);
    fireEvent.change(screen.getByRole("combobox", { name: "Microphone device" }), { target: { value: "b" } });
    expect(onDevice).toHaveBeenCalledWith("b");
  });

  it("shows a level meter while listening and the Done button when it can end", () => {
    const onDone = vi.fn();
    render(<Mic {...base} state="listening" level={0.5} onDone={onDone} />);
    expect(screen.getByRole("meter", { name: "Input level" }).getAttribute("aria-valuenow")).toBe("0.5");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("speaks German too", () => {
    setLangForTests("de");
    const { container } = render(<Mic {...base} state="listening" />);
    expect(screen.getByRole("button", { name: "Mikrofon" })).toBeTruthy();
    expect(container.querySelector("[aria-live]")?.textContent).toBe("Hört zu");
  });

  it("has every voice key in en and de with the same placeholders", () => {
    const { en, de } = tables();
    const keys = Object.keys(en).filter((k) => k.startsWith("voice."));
    expect(keys.length).toBeGreaterThan(8);
    for (const k of keys) {
      expect(de[k], k).toBeTruthy();
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(ph(de[k]!), k).toBe(ph(en[k]!));
    }
    expect(Object.keys(de).filter((k) => k.startsWith("voice.")).sort()).toEqual(keys.sort());
  });

  it("has no axe violations in any state", async () => {
    for (const s of MIC_STATES) {
      const { container, unmount } = render(
        <Mic {...base} state={s} seconds={2} level={0.3} onDone={() => {}} devices={[{ id: "a", name: "A" }, { id: "b", name: "B" }]} device="a" onDevice={() => {}} />,
      );
      const r = await axe.run(container, { rules: { "color-contrast": { enabled: false } }, resultTypes: ["violations"] });
      expect(r.violations.map((v) => `${s} ${v.id}`)).toEqual([]);
      unmount();
    }
  });
});

describe("voiceReason", () => {
  it("names a dictation press refused because a conversation answer holds the mic, in en and de", () => {
    setLangForTests("en");
    expect(voiceReason("voice_in_use")).toBe("The mic is taking an answer in conversation mode; press the mic again when it is done");
    setLangForTests("de");
    expect(voiceReason("voice_in_use")).toBe("Das Mikrofon nimmt gerade eine Antwort im Gesprächsmodus auf; drück noch mal aufs Mikrofon, wenn sie fertig ist");
    setLangForTests("en");
  });
});

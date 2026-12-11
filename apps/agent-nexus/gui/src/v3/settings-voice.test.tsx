import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { setLangForTests } from "../i18n/index.js";
import type { VoiceSettings, VoiceSettingsResult } from "../ipc.js";
import { VoiceSettingsPage } from "./settings-voice.js";

const OFF: VoiceSettings = { approvals: "off", hint: false, selfOpen: false, sendOthers: false };
const ok = (s: VoiceSettings): VoiceSettingsResult => ({ ok: true, settings: s });

beforeEach(() => setLangForTests("en"));
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

function page(o: { read?: () => Promise<VoiceSettings>; write?: (k: string, v: string) => Promise<VoiceSettingsResult>; reset?: () => Promise<VoiceSettingsResult>; onChange?: (s: VoiceSettings) => void } = {}) {
  const write = vi.fn(o.write ?? (async () => ok(OFF)));
  const reset = vi.fn(o.reset ?? (async () => ok(OFF)));
  const onChange = vi.fn(o.onChange ?? (() => {}));
  render(<VoiceSettingsPage read={o.read ?? (async () => OFF)} write={write as never} reset={reset} onChange={onChange} />);
  return { write, reset, onChange };
}

describe("Settings › Voice", () => {
  it("a fresh install shows every setting off, and says why off is the default", async () => {
    page();
    const off = await screen.findByRole("radio", { name: /^Off/ });
    expect((off as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: /^While Talk is held/ }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole("radio", { name: /^Allowed/ }) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByRole("switch", { name: "Voice hint for sessions started by voice" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByRole("switch", { name: "Open the mic after a question" }).getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/someone else near the microphone/)).toBeTruthy();
    expect(screen.getAllByText(/once/).length).toBeGreaterThan(0);
  });

  it("each approval state has its own explanation", async () => {
    page();
    await screen.findByRole("radiogroup", { name: "Approvals by voice" });
    expect(screen.getByText(/only given on the screen/)).toBeTruthy();
    expect(screen.getByText(/hold Talk and say allow/)).toBeTruthy();
    expect(screen.getByText(/press Talk and say allow/)).toBeTruthy();
  });

  it("choosing a state writes it, shows it and hands it to the conversation at once", async () => {
    const next = { ...OFF, approvals: "key-held" as const };
    const { write, onChange } = page({ write: async () => ok(next) });
    fireEvent.click(await screen.findByRole("radio", { name: /^While Talk is held/ }));
    expect(write).toHaveBeenCalledWith("approvals", "key-held");
    await waitFor(() => expect((screen.getByRole("radio", { name: /^While Talk is held/ }) as HTMLInputElement).checked).toBe(true));
    expect(onChange).toHaveBeenLastCalledWith(next);
  });

  it("the two switches write on and off", async () => {
    const { write } = page({ write: async (k, v) => ok({ ...OFF, [k]: v === "on" }) });
    fireEvent.click(await screen.findByRole("switch", { name: "Voice hint for sessions started by voice" }));
    expect(write).toHaveBeenLastCalledWith("hint", "on");
    await waitFor(() => expect(screen.getByRole("switch", { name: "Voice hint for sessions started by voice" }).getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(screen.getByRole("switch", { name: "Open the mic after a question" }));
    expect(write).toHaveBeenLastCalledWith("selfOpen", "on");
  });

  it("the send-to-other-sessions switch is off by default and writes sendOthers on", async () => {
    const { write } = page({ write: async (k, v) => ok({ ...OFF, [k]: v === "on" }) });
    const sw = await screen.findByRole("switch", { name: "Send to other sessions by voice" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    expect(write).toHaveBeenLastCalledWith("sendOthers", "on");
    await waitFor(() => expect(screen.getByRole("switch", { name: "Send to other sessions by voice" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("a refused raise of sendOthers is shown and the switch stays off", async () => {
    page({ write: async () => ({ ok: false, error: "raising sendOthers allows more by voice: agent output is never a voice caller" }) });
    fireEvent.click(await screen.findByRole("switch", { name: "Send to other sessions by voice" }));
    expect((await screen.findByRole("alert")).textContent).toContain("raising sendOthers");
    expect(screen.getByRole("switch", { name: "Send to other sessions by voice" }).getAttribute("aria-checked")).toBe("false");
  });

  it("a refusal is shown and the screen keeps what was set before", async () => {
    page({ write: async () => ({ ok: false, error: "raising approvals allows more by voice: agent output is never a voice caller" }) });
    fireEvent.click(await screen.findByRole("radio", { name: /^Allowed/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("agent output is never a voice caller");
    expect((screen.getByRole("radio", { name: /^Off/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("the way out: turning everything off resets the file", async () => {
    const { reset, onChange } = page({ read: async () => ({ approvals: "allowed", hint: true, selfOpen: true, sendOthers: true }) });
    fireEvent.click(await screen.findByRole("button", { name: "Turn everything off" }));
    expect(reset).toHaveBeenCalled();
    await waitFor(() => expect((screen.getByRole("radio", { name: /^Off/ }) as HTMLInputElement).checked).toBe(true));
    expect(onChange).toHaveBeenLastCalledWith(OFF);
  });

  it("an unreadable setting shows no controls: nothing can be raised from an unknown state", async () => {
    page({ read: async () => Promise.reject(new Error("boom")) });
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
    expect(screen.queryByRole("radio")).toBeNull();
  });

  it("is in German with du", async () => {
    setLangForTests("de");
    page();
    expect(await screen.findByRole("radiogroup", { name: "Freigaben per Stimme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Alles ausschalten" })).toBeTruthy();
    expect(screen.getByText(/halte Sprechen gedrückt/)).toBeTruthy();
  });

  it("passes axe", async () => {
    page();
    await screen.findByRole("radiogroup");
    const r = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } }, resultTypes: ["violations"] });
    expect(r.violations.map((v) => v.id)).toEqual([]);
  });

  it("saves go one at a time: the next write starts only once the one before was answered", async () => {
    const pending: ((r: VoiceSettingsResult) => void)[] = [];
    const { write } = page({ write: () => new Promise<VoiceSettingsResult>((r) => pending.push(r)) });
    fireEvent.click(await screen.findByRole("radio", { name: /^Allowed/ }));
    fireEvent.click(screen.getByRole("switch", { name: "Open the mic after a question" }));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenLastCalledWith("approvals", "allowed");
    pending.shift()!(ok({ ...OFF, approvals: "allowed" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write).toHaveBeenLastCalledWith("selfOpen", "on");
    pending.shift()!(ok({ ...OFF, approvals: "allowed", selfOpen: true }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Open the mic after a question" }).getAttribute("aria-checked")).toBe("true"));
  });
});

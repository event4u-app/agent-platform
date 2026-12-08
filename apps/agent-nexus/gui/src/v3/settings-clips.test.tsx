import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { en } from "../i18n/en/index.js";
import { de } from "../i18n/de/index.js";
import { CliLacksCommand, type ClipSettings, type ClipSettingsResult } from "../ipc.js";
import { ClipsSettings } from "./settings-clips.js";

const MB = 1024 * 1024;
const BASE: ClipSettings = { on: false, retentionDays: 30, ignoreApps: ["com.agilebits.onepassword"], limits: { textBytes: MB, fileBytes: 20 * MB } };
const ok = (s: ClipSettings): ClipSettingsResult => ({ ok: true, settings: s });

beforeEach(() => setLangForTests("en"));
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("Settings › Clips", () => {
  it("renders from the CLI's answer: switch off, retention, ignore list, limits in MB, the honest limit", async () => {
    render(<ClipsSettings devices={false} read={async () => BASE} write={vi.fn()} />);
    const sw = await screen.findByRole("switch", { name: "Keep a clip history" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    expect((screen.getByLabelText("Keep clips for (days)") as HTMLInputElement).value).toBe("30");
    expect(screen.getByText("com.agilebits.onepassword")).toBeTruthy();
    expect((screen.getByLabelText("Largest text clip (MB)") as HTMLInputElement).value).toBe("1");
    expect((screen.getByLabelText("Largest file clip (MB)") as HTMLInputElement).value).toBe("20");
    expect(screen.getByText("A password copied from an app that marks nothing and is not on this list is not recognised.")).toBeTruthy();
  });

  it("toggling the switch sets on=true and shows the new state", async () => {
    const write = vi.fn(async () => ok({ ...BASE, on: true }));
    render(<ClipsSettings devices={false} read={async () => BASE} write={write} />);
    fireEvent.click(await screen.findByRole("switch", { name: "Keep a clip history" }));
    expect(write).toHaveBeenCalledWith("on", "true");
    await waitFor(() => expect(screen.getByRole("switch", { name: "Keep a clip history" }).getAttribute("aria-checked")).toBe("true"));
  });

  it("commits retention on blur and shows the CLI's error for a bad value", async () => {
    const write = vi.fn(async (): Promise<ClipSettingsResult> => ({ ok: false, error: "retentionDays must be a positive whole number" }));
    render(<ClipsSettings devices={false} read={async () => BASE} write={write} />);
    const input = await screen.findByLabelText("Keep clips for (days)");
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.blur(input);
    expect(write).toHaveBeenCalledWith("retentionDays", "0");
    const text = (await screen.findByRole("alert")).textContent!;
    expect(text).toContain("retentionDays must be a positive whole number");
  });

  it("adds and removes an ignored app through ignoreApps", async () => {
    const write = vi.fn(async (_k: string, v: string) => ok({ ...BASE, ignoreApps: v ? v.split(",") : [] }));
    render(<ClipsSettings devices={false} read={async () => BASE} write={write} />);
    fireEvent.change(await screen.findByLabelText("Bundle id of an app to ignore"), { target: { value: "com.example.vault" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(write).toHaveBeenLastCalledWith("ignoreApps", "com.agilebits.onepassword,com.example.vault");
    fireEvent.click(await screen.findByRole("button", { name: "Remove com.example.vault" }));
    expect(write).toHaveBeenLastCalledWith("ignoreApps", "com.agilebits.onepassword");
  });

  it("limits are sent in bytes", async () => {
    const write = vi.fn(async () => ok({ ...BASE, limits: { textBytes: MB / 2, fileBytes: 20 * MB } }));
    render(<ClipsSettings devices={false} read={async () => BASE} write={write} />);
    const input = await screen.findByLabelText("Largest text clip (MB)");
    fireEvent.change(input, { target: { value: "0.5" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(write).toHaveBeenCalledWith("limits.textBytes", String(MB / 2));
  });

  it("two quick removals are written one after the other, the second built from the confirmed first", async () => {
    const two: ClipSettings = { ...BASE, ignoreApps: ["a.one", "b.two"] };
    const pending: Array<(r: ClipSettingsResult) => void> = [];
    const write = vi.fn((_k: string, _v: string) => new Promise<ClipSettingsResult>((res) => pending.push(res)));
    render(<ClipsSettings devices={false} read={async () => two} write={write} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove a.one" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove b.two" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write).toHaveBeenLastCalledWith("ignoreApps", "b.two");
    pending[0]!(ok({ ...two, ignoreApps: ["b.two"] }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write).toHaveBeenLastCalledWith("ignoreApps", "");
    pending[1]!(ok({ ...two, ignoreApps: [] }));
    await waitFor(() => expect(screen.getByText("No apps on the list.")).toBeTruthy());
  });

  it("an older answer never overwrites the newer state", async () => {
    const two: ClipSettings = { ...BASE, ignoreApps: ["a.one", "b.two"] };
    const pending: Array<(r: ClipSettingsResult) => void> = [];
    const write = vi.fn((_k: string, _v: string) => new Promise<ClipSettingsResult>((res) => pending.push(res)));
    render(<ClipsSettings devices={false} read={async () => two} write={write} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove a.one" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove b.two" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    pending[0]!(ok({ ...two, ignoreApps: ["b.two"] }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(screen.queryByText("a.one")).toBeTruthy();
    pending[1]!(ok({ ...two, ignoreApps: [] }));
    await waitFor(() => expect(screen.queryByText("a.one")).toBeNull());
    expect(screen.queryByText("b.two")).toBeNull();
  });

  it("a known CLI validation is shown in the chosen language, the raw text only as detail", async () => {
    setLangForTests("de");
    const raw = "retentionDays must be a whole number of days from 1 to 3650";
    const write = vi.fn(async (): Promise<ClipSettingsResult> => ({ ok: false, error: raw }));
    render(<ClipsSettings devices={false} read={async () => BASE} write={write} />);
    const input = await screen.findByLabelText(de["clips.retention"]);
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.blur(input);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(de["clips.err.retention"]);
    expect(alert.textContent).toContain(raw);
    expect(alert.textContent!.indexOf(de["clips.err.retention"])).toBeLessThan(alert.textContent!.indexOf(raw));
  });

  it("maps limits, bundle id and unknown key; an unknown message is shown raw", async () => {
    const cases: Array<[string, string | null]> = [
      ["limits.textBytes must be a whole number from 1 to 1048576", en["clips.err.limit"]],
      ["ignoreApps must be a list of app ids", en["clips.err.bundle"]],
      ['unknown setting "x"; keys: on, retentionDays', en["clips.err.unknownKey"]],
      ["something new", null],
    ];
    for (const [raw, mapped] of cases) {
      cleanup();
      const write = vi.fn(async (): Promise<ClipSettingsResult> => ({ ok: false, error: raw }));
      render(<ClipsSettings devices={false} read={async () => BASE} write={write} />);
      fireEvent.click(await screen.findByRole("switch", { name: "Keep a clip history" }));
      const text = (await screen.findByRole("alert")).textContent!;
      expect(text).toContain(raw);
      if (mapped) expect(text).toContain(mapped);
      else expect(text).toBe(en["clips.saveFailed"].replace("{error}", raw));
    }
  });

  it("a failed read says so", async () => {
    render(<ClipsSettings devices={false} read={async () => { throw new Error("boom"); }} write={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
  });

  it("a new reader starts over: settings read before are not left editable under a CLI that lacks them", async () => {
    const { rerender } = render(<ClipsSettings devices={false} read={async () => BASE} write={vi.fn()} />);
    await screen.findByRole("switch", { name: "Keep a clip history" });
    rerender(<ClipsSettings devices={false} read={async () => { throw new CliLacksCommand("clip settings"); }} write={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(en["clips.lacking"])).toBeTruthy());
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("a new reader starts over: an earlier CLI's missing command does not hide this reader's error", async () => {
    const { rerender } = render(<ClipsSettings devices={false} read={async () => { throw new CliLacksCommand("clip settings"); }} write={vi.fn()} />);
    await waitFor(() => expect(screen.getByText(en["clips.lacking"])).toBeTruthy());
    rerender(<ClipsSettings devices={false} read={async () => { throw new Error("boom"); }} write={vi.fn()} />);
    expect((await screen.findByRole("alert")).textContent).toContain("boom");
    expect(screen.queryByText(en["clips.lacking"])).toBeNull();
  });

  it("German exists for every clips key, with the same placeholders", () => {
    const keys = Object.keys(en).filter((k) => k.startsWith("clips."));
    expect(keys.length).toBeGreaterThan(10);
    for (const k of keys) {
      const d = (de as Record<string, string>)[k];
      expect(d, k).toBeTruthy();
      const ph = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort().join();
      expect(ph(d), k).toBe(ph((en as Record<string, string>)[k]));
    }
  });
});

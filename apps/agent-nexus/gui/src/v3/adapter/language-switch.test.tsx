/** Road to a v3 window in two languages, step 3.2: the language follows the app setting of the 2.11 GUI.
 *  The v3 window and the tray sit under `LangKeyed`, so a change of the preference — here, or made in
 *  another window through the shared localStorage — re-renders what they show. No agent runs; the CLI
 *  answers nothing. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("../../cli-command.js", () => ({
  Command: { create: vi.fn(() => ({ execute: async () => ({ code: 1, stdout: "", stderr: "not in fixture" }), spawn: async () => ({}) })) },
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main", onFocusChanged: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));
vi.mock("../../redesign/engines/limit-open.js", () => ({ useLimitAutoOpen: () => {} }));
vi.mock("@tauri-apps/plugin-notification", () => ({ isPermissionGranted: vi.fn(async () => false), requestPermission: vi.fn(), sendNotification: vi.fn(), onAction: vi.fn(async () => ({ unregister() {} })) }));

import { getLang, setLanguagePref } from "../../i18n/index.js";
import V3App from "./V3App.js";
import V3TrayApp from "./V3TrayApp.js";

const KEY = "agent-switch-language";

// jsdom's localStorage is an unreliable stub in this env: install a minimal in-memory Storage (as settings-store.test.ts does).
beforeEach(() => {
  const map = new Map<string, string>();
  const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
  act(() => setLanguagePref("en"));
});
afterEach(() => {
  cleanup();
  act(() => setLanguagePref("en"));
  localStorage.removeItem(KEY);
});

describe("the v3 window follows the language setting", () => {
  it("a change of the preference re-renders the open window in the new language", async () => {
    render(<V3App />);
    expect((await screen.findAllByText("Start session")).length).toBeGreaterThan(0);
    expect(await screen.findByRole("button", { name: "Restart engine" })).toBeTruthy();
    act(() => setLanguagePref("de"));
    expect((await screen.findAllByText("Sitzung starten")).length).toBeGreaterThan(0);
    expect(await screen.findByRole("button", { name: "Engine neu starten" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Restart engine" })).toBeNull();
    expect(screen.queryByText("Start session")).toBeNull();
  });

  it("a change made in another window (the stored value plus a storage event) re-renders it too", async () => {
    render(<V3App />);
    expect((await screen.findAllByText("Start session")).length).toBeGreaterThan(0);
    act(() => {
      localStorage.setItem(KEY, "de");
      window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: "de" }));
    });
    expect(getLang()).toBe("de");
    expect(await screen.findByRole("button", { name: "Engine neu starten" })).toBeTruthy();
    expect((await screen.findAllByText("Sitzung starten")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Start session")).toBeNull();
  });
});

describe("the tray follows it as well", () => {
  it("its Start session button changes language with the preference", async () => {
    render(<V3TrayApp />);
    expect(await screen.findByRole("button", { name: "Start session" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Open Agent Nexus" })).toBeTruthy();
    act(() => setLanguagePref("de"));
    expect(await screen.findByRole("button", { name: "Sitzung starten" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Agent Nexus öffnen" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open Agent Nexus" })).toBeNull();
    act(() => {
      localStorage.setItem(KEY, "en");
      window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: "en" }));
    });
    expect(await screen.findByRole("button", { name: "Start session" })).toBeTruthy();
  });
});

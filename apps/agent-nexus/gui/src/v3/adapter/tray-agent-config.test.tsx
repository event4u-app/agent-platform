import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

// The tray on fake CLI output: agent-config is installed; every other read fails.
const { create } = vi.hoisted(() => {
  const create = vi.fn((_name: string, args: string[]) => {
    const tooling = [{ id: "agent-config", present: true, version: "20.9.0", path: "/x/agent-config", healthy: true, hint: "" }];
    const out = args[0] === "tooling" ? { code: 0, stdout: JSON.stringify(tooling), stderr: "" } : { code: 1, stdout: "", stderr: "fake" };
    return { execute: async () => out, spawn: async () => ({}) };
  });
  return { create };
});
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("../../cli-command.js", () => ({ Command: { create } }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "tray", onFocusChanged: async () => () => {}, setSize: async () => {}, listen: async () => () => {} }) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setSize: async () => {}, onFocusChanged: async () => () => {}, listen: async () => () => {}, hide: async () => {} }), LogicalSize: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {}, emit: async () => {}, emitTo: async () => {} }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));

import V3TrayApp from "./V3TrayApp.js";

afterEach(() => (cleanup(), vi.unstubAllGlobals()));

describe("the tray finds agent-config's latest release itself", () => {
  // Only the Tools page used to look it up, so the tray never counted an agent-config update.
  it("looks up agent-config's releases without the Tools page", async () => {
    const fetch = vi.fn(async (_url: string | URL | Request) => new Response("[]", { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    render(<V3TrayApp />);
    await waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).includes("repos/event4u-app/agent-config/releases"))).toBe(true));
  });
});

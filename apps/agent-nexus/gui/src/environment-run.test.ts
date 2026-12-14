// A named action that fails is still a result: its exit code and output reach the window
// (road-to-environments-that-leave-the-project-untouched 3.1).
import { describe, expect, it, vi } from "vitest";

const { current } = vi.hoisted(() => ({ current: { code: 0, stdout: "{}" } }));

vi.mock("./cli-command.js", () => ({
  Command: {
    create: () => ({ execute: async () => ({ code: current.code, signal: null, stdout: current.stdout, stderr: "" }) }),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn(async () => {}), emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(async () => {}), disable: vi.fn(async () => {}), isEnabled: vi.fn(async () => false) }));

const ipc = await import("./ipc.js");

describe("environmentRun", () => {
  it("keeps a failing action's exit and output", async () => {
    current.code = 1;
    current.stdout = JSON.stringify({ contract: 1, env: "shop.main", action: "test", exit: 1, output: { foreign: true, text: "1 failed" } });
    const r = await ipc.environmentRun("shop.main", "test");
    expect(r.ok).toBe(true);
    if (r.ok) expect((r.value as { exit: number }).exit).toBe(1);
  });

  it("still reports a refusal as a failure", async () => {
    current.code = 2;
    current.stdout = JSON.stringify({ contract: 1, error: { reason: "refused", message: "shop.main does not run" } });
    const r = await ipc.environmentRun("shop.main", "test");
    expect(r.ok).toBe(false);
  });
});

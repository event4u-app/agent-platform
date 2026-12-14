// Repair one part of an environment whose link is broken (road-to-two-environments-side-by-side 1.3): the window's
// call is `environment repair <env> <service> --machine m --json` (`local` for this machine), and a remote card's key reaches it split.
import { describe, expect, it, vi } from "vitest";

const { seen, current } = vi.hoisted(() => ({ seen: [] as string[][], current: { code: 0, stdout: "{}" } }));

vi.mock("./cli-command.js", () => ({
  Command: {
    create: (_bin: string, args: string[]) => (seen.push(args), { execute: async () => ({ code: current.code, signal: null, stdout: current.stdout, stderr: "" }) }),
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn(async () => {}), emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(async () => {}), disable: vi.fn(async () => {}), isEnabled: vi.fn(async () => false) }));

const ipc = await import("./ipc.js");
const { ENVIRONMENTS_IO } = await import("./v3/adapter/environments.js");

describe("environmentRepair", () => {
  it("names the environment, the part and the machine", async () => {
    seen.length = 0;
    current.code = 0;
    current.stdout = JSON.stringify({ contract: 2, id: "shop.main", service: "web", recreated: ["web"], state: "degraded", reason: "a link did not answer", links: [] });
    const r = await ipc.environmentRepair("shop.main", "web");
    await ipc.environmentRepair("shop.main", "api", "box");
    expect(seen).toEqual([
      ["environment", "repair", "shop.main", "web", "--machine", "local", "--json"],
      ["environment", "repair", "shop.main", "api", "--machine", "box", "--json"],
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.state).toBe("degraded");
  });

  it("reports a refusal (not running, unknown part) as a failure with its message", async () => {
    current.code = 2;
    current.stdout = JSON.stringify({ contract: 2, error: { reason: "refused", message: "shop.main has no part nope" } });
    const r = await ipc.environmentRepair("shop.main", "nope");
    expect(r).toMatchObject({ ok: false, reason: "refused", message: "shop.main has no part nope" });
  });

  it("the card's key reaches the call as id and machine", async () => {
    seen.length = 0;
    current.code = 0;
    current.stdout = JSON.stringify({ contract: 2, id: "shop.main", service: "web", recreated: ["web"], state: "ready", reason: null, links: [] });
    await ENVIRONMENTS_IO.repair!("box/shop.main", "web");
    await ENVIRONMENTS_IO.repair!("shop.main", "web");
    expect(seen).toEqual([
      ["environment", "repair", "shop.main", "web", "--machine", "box", "--json"],
      ["environment", "repair", "shop.main", "web", "--machine", "local", "--json"],
    ]);
  });
});

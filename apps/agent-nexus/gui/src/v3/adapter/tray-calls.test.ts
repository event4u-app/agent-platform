import { describe, expect, it, vi } from "vitest";

// Every shell call the tray window makes while it loads, with the window label "tray".
const { create, calls } = vi.hoisted(() => {
  const calls: { name: string; args: string[] }[] = [];
  const create = vi.fn((name: string, args: string[]) => {
    calls.push({ name, args });
    // Every call fails: the loader tolerates that, and only which calls are made matters here.
    return { execute: async () => ({ code: 1, stdout: "", stderr: "fake" }), spawn: async () => ({}) };
  });
  return { create, calls };
});
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("../../cli-command.js", () => ({ Command: { create } }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "tray", onFocusChanged: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));

import { shapeFor } from "../../cli-allowlist-match.js";
import { reportVisibility } from "../../ipc.js";
import { loadViewModel } from "../../vm/load.js";
import { TRAY_DEPS, readPicks } from "./V3TrayApp.js";
import { TRAY_ENVIRONMENTS_IO } from "../tray-environments.js";

const trayShape = (c: { name: string; args: string[] }) => shapeFor({ window: "tray", program: c.name, args: c.args })?.id;

describe("readPicks", () => {
  it("names each tool's plain-start account and keeps its why; a failed read leaves that tool out", async () => {
    const picks = await readPicks(async (t) => {
      if (t === "codex") throw new Error("down");
      return { profile: "claude/side", configDir: "/c", why: ["Picked claude/side"] };
    });
    expect(picks).toEqual({ claude: { name: "side", why: ["Picked claude/side"] } });
    expect(await readPicks(async () => ({ profile: null, configDir: null, why: ["No active profile"] }))).toEqual({
      claude: { name: null, why: ["No active profile"] },
      codex: { name: null, why: ["No active profile"] },
    });
  });
});

describe("the tray window stays inside its allowlist", () => {
  it("loading the view model, the v3 feeds and a visibility change make only calls the tray may make", async () => {
    await loadViewModel();
    await Promise.allSettled([TRAY_DEPS.needs(), TRAY_DEPS.host(), TRAY_DEPS.engine(), TRAY_DEPS.library(), TRAY_DEPS.openTargets(), TRAY_DEPS.codexRows(), readPicks()]);
    expect(calls.filter((c) => trayShape(c) === "tray-plain-start").map((c) => c.args[2]).sort()).toEqual(["claude", "codex"]);
    // Codex sessions come from their own read, as in the window (not "not read in the tray").
    expect(calls.some((c) => trayShape(c) === "tray-sessions" && c.args.includes("codex"))).toBe(true);
    await reportVisibility(true);
    expect(calls.length).toBeGreaterThan(5);
    const outside = calls.filter((c) => !trayShape(c)).map((c) => `${c.name}: ${c.args.join(" ")}`);
    expect(outside).toEqual([]);
  });
});

describe("the tray's environment calls stay inside its allowlist (roadmap 3.1)", () => {
  it("status without naming a surface, stop and extend by the one step", async () => {
    calls.length = 0;
    await TRAY_ENVIRONMENTS_IO.status();
    await TRAY_ENVIRONMENTS_IO.stop("shop.main");
    await TRAY_ENVIRONMENTS_IO.extend("shop.main", "1h");
    expect(calls.map(trayShape)).toEqual(["env-status", "env-stop", "env-extend"]);
    // The popover is open for seconds; naming it a surface would hold back the product's desktop notice for 3 min.
    expect(calls[0]!.args).not.toContain("--surface");
  });
});

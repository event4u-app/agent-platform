// The tray learns of an older engine through its own read (road-to-parts-that-say-what-they-can-do 1.6):
// TRAY_DEPS.engine runs `engine status --json` in the tray window, the allowlist lets it, and the head
// says "Check health" for an engine that predates the capability map. The answers are the CLI's own
// shapes, probed from a real install; no engine runs.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const { calls, out } = vi.hoisted(() => ({ calls: [] as { name: string; args: string[] }[], out: { stdout: "" } }));
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("../../cli-command.js", () => ({
  Command: {
    create: vi.fn((name: string, args: string[]) => {
      calls.push({ name, args });
      return { execute: async () => ({ code: 0, stdout: out.stdout, stderr: "" }), spawn: async () => ({}) };
    }),
  },
}));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "tray", onFocusChanged: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));

import { shapeFor } from "../../cli-allowlist-match.js";
import { setLangForTests } from "../../i18n/index.js";
import { emptyViewModel } from "../../vm/load.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";
import { V3Tray } from "../tray.js";
import { toV3Data, type AdapterEnv } from "./data.js";
import { emptyFeeds } from "./useFeeds.js";
import { TRAY_DEPS, trayReady } from "./V3TrayApp.js";

const env: AdapterEnv = {
  now: Date.parse("2026-12-08T10:00:00"),
  appearance: DEFAULT_APPEARANCE,
  prefersDark: true,
  focusTerminal: true,
  engineDownSince: null,
  plan: { folder: "~", gitState: null, worktree: false, tool: "claude", model: "", thinking: "", where: "terminal" },
  terminalApp: "",
  changes: new Map(),
  wantChanges: () => {},
};

const OLDER = '{"running":true,"reason":null,"protocol":1,"pid":56066,"driver":"node:sqlite","capabilities":null,"hostedRunning":0,"service":"not-installed"}';
const TODAY = '{"running":true,"reason":null,"protocol":1,"pid":56066,"driver":"node:sqlite","capabilities":{"ingest":1,"hook":1,"sessions":1,"children":1,"watch":1,"timeline":1},"hostedRunning":0,"service":"not-installed"}';
const DOWN = '{"running":false,"reason":"no engine","hostedRunning":0,"service":"not-installed"}';

const on = () => ({ verb: vi.fn(), moreNeeds: vi.fn(), away: vi.fn(), session: vi.fn(), moreSessions: vi.fn(), account: vi.fn(), signIn: vi.fn(), start: vi.fn(), open: vi.fn() });

/** The tray head for one `engine status --json` answer, read through the tray's own deps. */
async function head(stdout: string): Promise<string> {
  out.stdout = stdout;
  const engine = await TRAY_DEPS.engine();
  const d = toV3Data(emptyViewModel(), { ...emptyFeeds(), engine }, env);
  const { container } = render(<V3Tray nowMs={0} ready={trayReady(true, "ready", d.health)} needs={[]} away={null} sessions={[]} accounts={[]} on={on()} />);
  const text = (container.firstElementChild!.firstElementChild as HTMLElement).textContent ?? "";
  cleanup();
  return text;
}

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("the tray head reads the engine itself", () => {
  it("runs `engine status --json` in the tray window, inside the tray's allowlist", async () => {
    out.stdout = TODAY;
    await TRAY_DEPS.engine();
    expect(calls.map((c) => c.args.join(" "))).toEqual(["engine status --json"]);
    expect(shapeFor({ window: "tray", program: calls[0].name, args: calls[0].args })?.id).toBe("tray-engine-status");
  });

  it("an engine that predates the capability map: Check health; today's engine: Ready; a down engine: as the health check says", async () => {
    expect(await head(OLDER)).toBe("Agent NexusCheck health");
    expect(await head(TODAY)).toBe("Agent NexusReady");
    // A stopped engine leaves the head to the health check's readiness, as before the tray read it.
    expect(await head(DOWN)).toBe("Agent NexusReady");
  });

  it("speaks the chosen language", async () => {
    setLangForTests("de");
    expect(await head(OLDER)).toBe("Agent NexusZustand prüfen");
    expect(await head(TODAY)).toBe("Agent NexusBereit");
  });
});

/**
 * Runtime dump (owner, 2026-11-26: "debug it with the data the app reads at run time").
 * Mounts the real app (`V3App`) and answers its CLI calls with the real `agent-switch`
 * (this checkout's dist/index.js, the user's own home), then writes what the Sessions
 * window shows — every tab, every card — next to the raw rows, so a session in the wrong
 * place can be traced to the field that put it there.
 *
 *   npm run v3-dump            (from gui/; AS_DUMP_OUT overrides the output file)
 *
 * Read-only by construction: a call the debug log does not count as a read is refused and
 * listed, never run. Lives outside src/ (it uses node: builtins, which the GUI bundle and its
 * CI typecheck may not) and runs only through its own config.
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const { create, log } = vi.hoisted(() => {
  const log: { args: string; ran: boolean; code: number; ms: number }[] = [];
  const create = vi.fn((_name: string, args: string[]) => {
    const exec = async () => {
      const { describeCall } = await import("../../src/debug-log.js");
      const t0 = Date.now();
      // Reads the debug log does not file as reads (it skips them for other reasons): still reads.
      const READS = new Set(["--version", "list", "mappings", "guard", "desktop", "apps", "dir"]);
      if (!describeCall(args).read && !(READS.has(args[0]) && args.includes("--json") || args[0] === "--version")) {
        log.push({ args: args.join(" "), ran: false, code: 1, ms: 0 });
        return { code: 1, stdout: "", stderr: "refused by the runtime dump: not a read" };
      }
      const cli = (globalThis as { __dumpCli?: string }).__dumpCli!;
      const r = (await import("node:child_process")).spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
      log.push({ args: args.join(" "), ran: true, code: r.status ?? -1, ms: Date.now() - t0 });
      return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    };
    return { execute: exec, spawn: async () => ({}) };
  });
  return { create, log };
});
vi.mock("@tauri-apps/plugin-shell", () => ({ Command: { create }, open: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main", onFocusChanged: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));
vi.mock("@tauri-apps/plugin-notification", () => ({ isPermissionGranted: vi.fn(async () => false), requestPermission: vi.fn(), sendNotification: vi.fn(), onAction: vi.fn(async () => ({ unregister() {} })) }));

import V3App from "../../src/v3/adapter/V3App.js";

// jsdom has no matchMedia; the real data reaches code the fixtures never do.
if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", { value: (q: string) => ({ matches: false, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false }), configurable: true });
}

const CLI = path.resolve(__dirname, "../../../dist/index.js");
const OUT = process.env.AS_DUMP_OUT ?? path.join(os.tmpdir(), "as-v3-dump.json");
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();

describe("runtime dump", () => {
  it("writes what the Sessions window shows, per tab, with the raw rows", { timeout: 180_000 }, async () => {
    expect(fs.existsSync(CLI), `build the CLI first (${CLI})`).toBe(true);
    (globalThis as { __dumpCli?: string }).__dumpCli = CLI;
    render(<V3App />);
    const pane = await screen.findByLabelText("Sessions window", {}, { timeout: 60_000 });
    // Not loaded within the time is a finding too: the dump is written either way, with the calls made.
    const loaded = await waitFor(() => expect(pane.getAttribute("data-loaded")).toBe("true"), { timeout: 60_000 }).then(
      () => true,
      () => false,
    );
    // Feeds arrive one after another: give the slow ones a moment.
    await new Promise((r) => setTimeout(r, 4000));
    const win = within(pane);
    const tabs: Record<string, unknown> = {};
    for (const name of ["Needs you", "Running", "Other"]) {
      const tab = win.getByRole("radio", { name: new RegExp(`^${name}`) });
      fireEvent.click(tab);
      await new Promise((r) => setTimeout(r, 300));
      const cards = [...pane.querySelectorAll("[data-session-card]")].map((c) => ({ text: text(c), state: c.querySelector("[data-shape]")?.getAttribute("title") ?? null }));
      const kinds = [...pane.querySelectorAll("[data-needs-kind] [role=radio]")].map(text);
      const needRows = [...pane.querySelectorAll("[data-need]")].map(text);
      const active = [...pane.querySelectorAll("[data-pane-tabs] [role=radio]")].filter((r) => r.getAttribute("aria-checked") === "true").map(text);
      tabs[name] = { label: text(tab), active, cards, ...(kinds.length ? { kinds, needRows } : {}) };
      if (name === "Needs you" && kinds.length) {
        for (const k of ["Sessions", "System"]) {
          fireEvent.click(win.getByRole("radio", { name: new RegExp(`^${k}`) }));
          await new Promise((r) => setTimeout(r, 300));
          tabs[`Needs you › ${k}`] = { cards: [...pane.querySelectorAll("[data-session-card]")].map((c) => text(c)), needRows: [...pane.querySelectorAll("[data-need]")].map(text) };
        }
      }
    }
    // The raw rows the app read, as the CLI printed them (the same call the app made).
    const raw = (args: string[]) => {
      const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      try {
        return JSON.parse(r.stdout);
      } catch {
        return { error: r.stderr || r.stdout };
      }
    };
    const rows = (raw(["sessions", "--recent", "50", "--json"]) as Record<string, unknown>[]).map((x) => ({
      key: `${x.provider}/${x.profile}/${x.sessionId}`,
      summary: x.summary,
      live: x.live,
      liveSource: x.liveSource,
      pid: x.pid,
      hostStatus: x.hostStatus,
      mtime: new Date(x.mtimeMs as number).toISOString(),
      runtime: x.runtime,
    }));
    const dump = { at: new Date().toISOString(), loaded, tabs, needs: raw(["needs", "--json"]), host: raw(["host", "list", "--json"]), rows, calls: log };
    fs.writeFileSync(OUT, JSON.stringify(dump, null, 1));
    console.log(`[v3-dump] written to ${OUT}`);
  });
});

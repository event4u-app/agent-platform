/**
 * Spec §11 against the mounted app: `V3App` with the 2.11 store, the v3 feeds
 * and the adapter, fed by fixture CLI output instead of raw `V3Data` props.
 * `reach.test.tsx` proves the window's click paths; this proves the adapter
 * fills them from what the CLI actually prints.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const NOW = Date.now();

const { create, calls } = vi.hoisted(() => {
  const calls: { name: string; args: string[] }[] = [];
  const create = vi.fn((name: string, args: string[]) => {
    calls.push({ name, args });
    const out = (globalThis as { __cli?: (line: string) => unknown }).__cli?.(args.join(" "));
    return {
      execute: async () => (out === undefined ? { code: 1, stdout: "", stderr: "not in fixture" } : { code: 0, stdout: JSON.stringify(out), stderr: "" }),
      spawn: async () => ({}),
    };
  });
  return { create, calls };
});
vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn() }));
vi.mock("../../cli-command.js", () => ({ Command: { create } }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main", onFocusChanged: async () => () => {} }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}), emit: vi.fn() }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(), disable: vi.fn(), isEnabled: vi.fn(async () => false) }));
// The 2.11 limit auto-open would open its own sheet next to v3's DecisionSheet: V3App must switch it off.
const limitAutoOpen = vi.hoisted(() => ({ args: [] as unknown[] }));
vi.mock("../../redesign/engines/limit-open.js", () => ({ useLimitAutoOpen: (on?: boolean) => void limitAutoOpen.args.push(on) }));
vi.mock("@tauri-apps/plugin-notification", () => ({ isPermissionGranted: vi.fn(async () => false), requestPermission: vi.fn(), sendNotification: vi.fn(), onAction: vi.fn(async () => ({ unregister() {} })) }));

import V3App from "./V3App.js";

const session = {
  provider: "claude",
  sessionId: "0f1e2d3c-aaaa-bbbb-cccc-000000000001",
  projectDir: "-code-store",
  cwd: "/code/store",
  summary: "Event store",
  mtimeMs: NOW - 60_000,
  birthtimeMs: NOW - 3_600_000,
  live: true,
  file: "/x/0f1e.jsonl",
  liveSource: "process",
  pid: 4242,
  hostStatus: "idle",
  profile: "work",
  armed: null,
  context: { pct: 40, contextTokens: 80_000, windowTokens: 200_000, model: "claude-opus", effort: "high", confidence: "exact", source: "transcript" },
  cache: null,
  git: { toplevel: "/code/store", branch: "feat/store", headSha: "abc1234", dirty: true, changed: 2, ahead: null, behind: null, upstream: null, remote: null, worktree: false, cwd: "/code/store", cwdSource: "process" },
  prs: [],
  library: null,
  kept: null,
  vault: null,
  canResume: true,
};

function fixture(engineRunning: boolean) {
  const lines: Record<string, unknown> = {
    "list --json": [
      { provider: "claude", name: "work", identity: "me@example.com", label: "work", color: null, disabled: false, active: true, liveSessions: 1 },
      { provider: "codex", name: "cx", identity: "cx@example.com", label: "work", color: null, disabled: false, active: true, liveSessions: 0 },
    ],
    "dir --provider claude --json": { profile: "claude/work", why: ["work is the account for plain starts"] },
    "dir --provider codex --json": { profile: "codex/cx", why: ["cx has the most room"] },
    "run --provider codex --cwd /code/store --effort high --new-window": {},
    "sessions --recent 50 --json": [session],
    "sessions --recent 20 --json": [session],
    "sessions --recent 20 --provider codex --json": [],
    "needs --json": {
      items: [{ id: "l", kind: "limit", subject: "claude/work", who: "work", what: "94% of 5h", verb: "Decide", since: new Date(NOW).toISOString(), version: "1" }],
      away: null,
      // Never before local midnight: in the first ten minutes of a day, NOW - 10 min is yesterday and not "earlier today".
      history: [{ id: "h", kind: "ask", who: "Checkout flow", what: "asked you", doneAt: new Date(Math.max(NOW - 600_000, new Date(NOW).setHours(0, 0, 0, 0))).toISOString() }],
    },
    "engine status --json": engineRunning
      ? { running: true, address: "/tmp/engine.sock", protocol: 1, pid: 1, driver: "node:sqlite", hostedRunning: 0 }
      : { running: false, reason: "not running", hostedRunning: 0 },
    "host list --json": { mode: "persistent", hosted: [], legacy: [] },
    // A limit need is only raised with usage known, so the fixture carries it.
    "status --provider claude work --json": {
      provider: "claude",
      name: "work",
      identity: "me@example.com",
      usage: { windows: [{ key: "five_hour", label: "5h", utilization: 94, resetsAt: new Date(NOW + 3_600_000).toISOString() }], routines: null, capturedAt: new Date(NOW).toISOString() },
      context: null,
    },
    "sessions library --json": { autoKeep: true, vaultBytes: 0, entries: [] },
    "open-targets --json": { default: "vscode", perRepo: {}, lastUsed: null, targets: [{ target: "vscode", label: "VS Code", kind: "editor", installed: true }] },
  };
  return (line: string) => lines[line];
}

async function mount({ engineRunning = true } = {}) {
  (globalThis as { __cli?: unknown }).__cli = fixture(engineRunning);
  calls.length = 0;
  render(<V3App />);
  await screen.findAllByText("Event store", {}, { timeout: 3000 });
}

/** Idle starts folded (owner, 2026-11-24): open it to reach an idle session's row. Not counted as a user click. */
function openIdle() {
  // Every session of the day is listed on the 24h tab (owner, 2026-11-29); opening it was never a counted click.
  fireEvent.click(screen.getByRole("radio", { name: /^24h/ }));
}

let clicks = 0;
const click = (el: Element) => (clicks++, fireEvent.click(el));

afterEach(() => {
  cleanup();
  clicks = 0;
});

describe("V3App on fixture CLI output (spec §11)", () => {
  it("Overview: the needs item and the running session come from the CLI", async () => {
    await mount();
    fireEvent.click(await screen.findByRole("radio", { name: /^Needs you/ }));
    expect(await screen.findByText("94% of 5h")).toBeTruthy();
    openIdle();
    expect(within(screen.getByLabelText("Sessions window")).getByText("Event store")).toBeTruthy();
    expect(screen.getByText("Limits")).toBeTruthy();
  });

  it("Limit auto-open: only v3's decision sheet opens itself, the 2.11 one stays off", async () => {
    limitAutoOpen.args.length = 0;
    await mount();
    expect(limitAutoOpen.args.length).toBeGreaterThan(0);
    expect(limitAutoOpen.args.every((on) => on === false)).toBe(true);
  });

  it("Library: one click on the stripe", async () => {
    await mount();
    click(screen.getByLabelText("Library"));
    // The page opens in the click itself; nothing to wait for.
    expect(screen.getByText(/Pinned sessions are kept in the vault/)).toBeTruthy();
    expect(clicks).toBe(1);
  });

  it("Session sheet actions: session row, then ⋯", async () => {
    await mount();
    openIdle();
    click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
    click(await screen.findByLabelText("Session actions"));
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(clicks).toBe(2);
  });

  it("Near-limit decision: Decide opens the sheet and changes nothing", async () => {
    await mount();
    const before = calls.length;
    click(await screen.findByRole("radio", { name: /^Needs you/ }));
    click(await screen.findByText("Decide"));
    expect(await screen.findByText(/Nothing changes until you choose/)).toBeTruthy();
    // Nothing moves or switches until a choice is made. Background engines (the
    // updater, the usage refresh) may run meanwhile; they are not the sheet's doing.
    const MOVES = new Set(["rebind", "takeover", "use", "handoff", "host", "compact"]);
    expect(calls.slice(before).filter((c) => MOVES.has(c.args[0]))).toEqual([]);
    expect(clicks).toBe(2);
  });

  it("Settings › Open in lists the targets the CLI reported", async () => {
    await mount();
    click(screen.getByLabelText("Settings ⌘,"));
    click(screen.getByRole("button", { name: "Open in" }));
    expect((await screen.findAllByText("VS Code")).length).toBeGreaterThan(0);
    expect(clicks).toBe(2);
  });

  it("Activity: today's history from needs --json behind the pill", async () => {
    await mount();
    click(screen.getByLabelText("Sessions ⌘B"));
    click(await screen.findByTitle("Needs you · ⌘J jumps to the next one"));
    expect(await screen.findByText("Earlier today")).toBeTruthy();
    expect(clicks).toBe(2);
  });

  it("Health: a stopped engine shows in the title bar", async () => {
    await mount({ engineRunning: false });
    expect(await screen.findByText("Engine stopped")).toBeTruthy();
  });

  it("Health: a running engine does not", async () => {
    await mount();
    fireEvent.click(await screen.findByRole("radio", { name: /^Needs you/ }));
    await screen.findByText("94% of 5h");
    expect(screen.queryByText("Engine stopped")).toBeNull();
  });

  it("New session follows every change and starts in the user's terminal from the dialog itself", async () => {
    await mount();
    click(screen.getByText("Start session"));
    const dialog = await screen.findByRole("dialog", { name: /in \/code\/store/ });
    click(within(dialog).getByRole("radio", { name: "Codex" }));
    // A first start is hosted by default (owner, 2026-11-26); this one asks for the user's terminal.
    click(within(dialog).getByRole("radio", { name: /^Your terminal/ }));
    // The account box and the preview are the Codex ones, read from `dir --provider codex`.
    expect(await within(dialog).findByText("cx has the most room")).toBeTruthy();
    click(within(dialog).getByRole("button", { name: "Command preview" }));
    expect(within(dialog).getByText("agent-switch run --provider codex --cwd /code/store --effort high --new-window")).toBeTruthy();
    const before = calls.length;
    click(within(dialog).getByRole("button", { name: /^Start in / }));
    await vi.waitFor(() => expect(calls.slice(before).map((c) => c.args.join(" "))).toContain("run --provider codex --cwd /code/store --effort high --new-window"));
    // No second start dialog: the start went straight to the terminal. (The limit's decision sheet may open on its own.)
    expect(screen.queryAllByRole("dialog").map((d) => d.getAttribute("aria-label")).filter((l) => /start|session|store/i.test(l ?? ""))).toEqual([]);
  });

  it("Accounts › New session on an account opens the start dialog on that account and its tool; Automatic stays a choice", async () => {
    await mount();
    click(screen.getByLabelText("Accounts"));
    click(await screen.findByRole("button", { name: "New session on cx" }));
    const dialog = await screen.findByRole("dialog", { name: /in \/code\/store/ });
    expect(within(dialog).getByRole("radio", { name: "Codex" }).getAttribute("aria-checked")).toBe("true");
    expect(within(dialog).getByText("cx")).toBeTruthy();
    // Automatic (the start strategy) is still one pick away.
    click(within(dialog).getByRole("button", { name: "Choose another…" }));
    expect(within(dialog).getByRole("radio", { name: "Automatic" }).getAttribute("aria-checked")).toBe("false");
    expect(within(dialog).getByRole("radio", { name: "cx" }).getAttribute("aria-checked")).toBe("true");
  });

  it("Start session: Start, then Why?", async () => {
    await mount();
    click(screen.getByText("Start session"));
    click(await screen.findByRole("button", { name: "Why?" }));
    expect(clicks).toBe(2);
  });
});

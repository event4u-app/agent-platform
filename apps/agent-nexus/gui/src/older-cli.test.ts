// The GUI against an older CLI (road-to-parts-that-say-what-they-can-do 1.4): the loaders are fed
// what the CLI prints today and what the oldest supported CLI printed, through the real ipc
// parsers and view model, down to the v3 screen data. OLD is written from the 2.12.0 CLI at
// 1582c34b9 (`list --json` run for real; the rest from its source), not derived from the list.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A spawned call's streams, for a test that plays a child byte by byte (`spawn`). */
type SpawnIo = { out(d: string): void; err(d: string): void; close(code: number): void };
const shell = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  raws: new Map<string, { code: number; stdout: string; stderr: string }>(),
  calls: [] as string[][],
  /** When set, a spawned child's `write` runs this instead of answering through `execute`. */
  spawn: null as null | ((args: string[], io: SpawnIo) => Promise<void>),
}));
vi.mock("./cli-command.js", () => ({
  Command: {
    create: (_prog: string, args: string[]) => withSpawn(args, {
      execute: async () => {
        shell.calls.push(args);
        const key = readoutOf(args);
        // A call a test answers byte for byte (a refusal on stderr, say): matched on the readout.
        const raw = shell.raws.get(key);
        if (raw) return { ...raw, signal: null };
        if (shell.answers.has(key)) return { code: 0, signal: null, stdout: JSON.stringify(shell.answers.get(key)), stderr: "" };
        // As the 2.12.0 CLI answers: a command it has refuses an unknown subcommand with that
        // command's usage line on stderr; a command it lacks prints the whole usage text, exit 1.
        const top = key.split(" ")[0];
        return [...shell.answers.keys()].some((k) => k.split(" ")[0] === top)
          ? { code: 1, signal: null, stdout: "", stderr: `usage: agent-switch ${top} …` }
          : { code: 1, signal: null, stdout: "agent-switch — switch accounts for Claude Code, Codex, and Antigravity (macOS · Linux · Windows)\n\nProvider defaults to claude…\n", stderr: "" };
      },
    }),
  },
}));
/** `execute` as a spawned child too (ipc.ts writes a line to it on stdin): its stdout and close arrive after the write. */
function withSpawn(args: string[], c: { execute: () => Promise<{ code: number | null; stdout: string; stderr: string }> }) {
  const onOut: Array<(d: string) => void> = [];
  const onErr: Array<(d: string) => void> = [];
  const onClose: Array<(e: { code: number | null; signal: null }) => void> = [];
  const io: SpawnIo = {
    out: (d) => onOut.forEach((f) => f(d)),
    err: (d) => onErr.forEach((f) => f(d)),
    close: (code) => onClose.forEach((f) => f({ code, signal: null })),
  };
  return Object.assign(c, {
    stdout: { on: (_e: string, f: (d: string) => void) => void onOut.push(f) },
    stderr: { on: (_e: string, f: (d: string) => void) => void onErr.push(f) },
    on: (_e: string, f: (e: { code: number | null; signal: null }) => void) => void onClose.push(f),
    spawn: async () => ({
      write: async () => {
        if (shell.spawn) {
          shell.calls.push(args);
          return shell.spawn(args, io);
        }
        const r = await c.execute();
        if (r.stdout) io.out(r.stdout);
        if (r.stderr) io.err(r.stderr);
        io.close(r.code ?? 0);
      },
    }),
  });
}
vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => { throw new Error("no tauri in tests"); }, Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: async () => {}, listen: async () => () => {} }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: "main" }) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: async () => {}, disable: async () => {}, isEnabled: async () => false }));
vi.mock("./vm/usage-loader.js", () => ({ loadUsage: async () => [] }));

/** The call without its values: the leading words before the first flag. */
function readoutOf(args: string[]): string {
  const words: string[] = [];
  for (const a of args) {
    if (a.startsWith("-")) break;
    words.push(a);
  }
  return words.join(" ");
}

import { OLDER_CLI, olderCliFields } from "./older-cli.js";
import { loadViewModel } from "./vm/load.js";
import { resetSlowCache } from "./vm/slow-cache.js";
import { toV3Data } from "./v3/adapter/data.js";
import { emptyFeeds } from "./v3/adapter/useFeeds.js";
import { DEFAULT_APPEARANCE } from "./v3/themes/resolve.js";
import { installMemoryStorage } from "./redesign/engines/test-storage.js";
import { authStatus, reportVisibility, usageHistory } from "./ipc.js";
import { reconcileShare } from "./redesign/engines/startup.js";
import { ciSession } from "./v3/adapter/data.js";
import { hasLayer } from "./v3/review.js";
import type { SessionRow } from "./transforms.js";
import { createElement as h, Fragment, type ReactElement } from "react";
import { cleanup, fireEvent, render, screen as view, waitFor } from "@testing-library/react";
import { setLangForTests, t } from "./i18n/index.js";
import { ClipsSettings } from "./v3/settings-clips.js";
import { CapacitySetting } from "./v3/capacity.js";
import { keepClipMarks, loadClipMarks } from "./v3/clip-marks.js";
import { confirmLogout } from "./redesign/screens/account-actions.js";
import { AccountSheet } from "./redesign/screens/account-sheet.js";
import { AcRoot } from "./ui/AcRoot.js";
import { ClearDialogHost } from "./v3/clear-dialog.js";
import { closeClearDialog, forgetChats, publishChat, requestClearDialog, usePins } from "./v3/clear-context.js";
import { CLI_2_12_0_COMMANDS, CLI_ABSENCE_PENDING } from "./older-cli.js";
import { act, renderHook } from "@testing-library/react";
import * as ipc from "./ipc.js";
import { ASProvider, useAS } from "./vm/store.js";
import { emptyViewModel } from "./vm/load.js";
import { pollFeeds, realDeps as feedDeps } from "./v3/adapter/useFeeds.js";
import { FollowCard, SuggestionsCard } from "./redesign/screens/settings/claude.js";
import { ActiveCliRepairRow, BranchOfferRow, DebugLogRow } from "./redesign/screens/settings/general.js";
import { QuietHoursRow } from "./redesign/screens/settings/notifications.js";
import { PaceSuggestGroup, ProtectNewRow } from "./redesign/screens/settings/protection.js";
import { StoredDataGroup } from "./redesign/screens/settings/privacy.js";
import { LoginMailSettings } from "./v3/login-mail.js";
import { useWebSeats } from "./v3/adapter/web-seats.js";
import { WebButton, WebSeatsContext } from "./v3/web-seat.js";
import { useResumeRequests } from "./v3/adapter/resume-requests.js";
import { useSignInRequests } from "./redesign/engines/sign-in-requests.js";
import { SwarmsSlot, useNewSwarm } from "./v3/adapter/swarms.js";
import { SwarmFields } from "./v3/swarm.js";
import { CrowdsSlot, crowdAskOffered, useCrowdKnown, useCrowdProbe, type CrowdProbe } from "./v3/adapter/crowds.js";
import { SpaceSlot } from "./v3/adapter/space.js";
import { EnvironmentsProvider, useEnvironments } from "./v3/adapter/environments.js";
import { EnvironmentAutosweepRow, EnvironmentNoticesRow, EnvironmentSessionRow, TaskFoldersRow } from "./v3/environment-settings.js";
import { withEnvironmentsPage } from "./v3/adapter/environments-page.js";
import { BoardPage } from "./v3/board/BoardPage.js";
import { DeliberationChipSlot, DeliberationGlobalSlot } from "./v3/adapter/deliberation.js";
import { ProjectsSlot, useStoredProjects } from "./v3/adapter/projects.js";
import { PROVIDER_CAPABILITIES } from "./provider-capabilities.js";
import { parseAgents } from "./v3/adapter/feeds.js";
import { trayWeb } from "./v3/adapter/web-seats.js";
import { V3Window } from "./v3/window.js";
import { dispatchV3 } from "./v3/adapter/actions.js";
import { OpenInSettings } from "./v3/settings.js";
import { AgentSeatSection } from "./v3/agent-seat.js";
import { WEB_ACTIONS, type WebSeats } from "./v3/web-seat.js";
import type { DispatchDeps } from "./v3/adapter/actions.js";
import { NewSessionDialog } from "./v3/dialogs.js";
import { data as windowData, slots as windowSlots } from "./v3/window-fixture.js";

// Read through Vite, like the i18n lint: gui/src imports no node: builtin.
const SOURCES = import.meta.glob(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./**/*.test.tsx"], { query: "?raw", import: "default", eager: true }) as Record<string, string>;

const NOW = Date.parse("2026-12-07T10:00:00Z");

const git = { toplevel: "/r/app", branch: "feature", headSha: "abc", dirty: false, changed: 0, ahead: 1, behind: 0, upstream: "origin/feature", remote: "git@github.com:o/app.git", worktree: false, cwd: "/r/app", cwdSource: "hook" };
const session = { provider: "claude", profile: "work", sessionId: "s1", projectDir: "-r-app", cwd: "/r/app", mtimeMs: NOW - 60_000, live: true, summary: "task", status: "live" };

/** What the CLI prints today, per readout (only what the screens read, and the listed fields). */
const CURRENT: Record<string, unknown> = {
  list: [
    { provider: "claude", name: "work", identity: null, label: null, color: "green", disabled: true, active: true, liveSessions: 1, agentConfigRoot: null },
    { provider: "codex", name: "team", identity: null, label: null, color: null, disabled: false, active: false, liveSessions: 0 },
  ],
  sessions: [{ ...session, origin: "as-hosted", git: { ...git, repoRoot: "/r/app", defaultBranch: "main" } }],
  apps: [{ id: "claude-desktop", displayName: "Claude", provider: "claude", strategy: "env", installed: true, copiesSettings: true }],
  protection: [{ profile: "claude/work", enabled: true, thresholdPct: 90, hostWaits: "on" }],
  mappings: [{ path: "/r/app", provider: "claude", target: "work", paused: true }],
  "share status": { active: true, source: "work", profiles: [{ name: "work", shared: true, prompts: false }] },
  diff: { files: [{ path: "a.ts", status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ["+x"], layer: "staged", hash: "h", header: "@@" }], layers: ["staged"] }] },
  needs: { items: [{ kind: "ci", subject: "o/app#1", who: "claude/work", since: "2026-12-07T09:00:00Z", session: "claude/work/s1" }] },
  "usage history": [{ profile: "work", samples: [] }],
  "pool list": [],
  "auth-status": { schema: 1, profiles: [{ ...{ provider: "claude", name: "work", keptFreshBy: "claude (refreshes the login when it runs)", state: "sign-in-needed", expiresAt: null, lastRefreshAt: null, detail: "No stored login for this profile." }, ending: "never-signed-in" }] },
  doctor: { schema: 1, readiness: "ready", platform: "darwin", checks: [] },
  activity: { schema: 1, entries: [], capacity: 2000 },
  guard: { policy: "warn", loaded: [] },
  desktop: [],
  "launcher list": [],
  "switch list": [],
  "providers status": {
    claude: { cli: true, ui: true, installed: true, binaryPath: null, capabilities: PROVIDER_CAPABILITIES.claude },
    codex: { cli: true, ui: false, installed: true, binaryPath: null, capabilities: PROVIDER_CAPABILITIES.codex },
    antigravity: { cli: false, ui: false, installed: false, binaryPath: null, capabilities: PROVIDER_CAPABILITIES.antigravity },
  },
  agents: { agents: [{ id: "claude", name: "Claude Code", binary: "claude", cls: "deep", enabled: true, builtin: true, version: "2.1.0", capabilities: PROVIDER_CAPABILITIES.claude }], suggestions: [] },
  // Commands the 2.12.0 CLI did not have at all (D3): each answers here as the CLI does today.
  "terminal-sync status": { enabled: true },
  "sync status": { ran: true, confirmNew: false, targets: [] },
  "sync run": { ran: true, confirmNew: false, targets: [] },
  "sync approve": {},
  "debug-log status": { enabled: true },
  "debug-log reveal": {},
  "beside-switch": { installed: false, bridged: false, remove: null },
  "browser list": { seats: [{ provider: "claude", name: "work", seat: null, problems: [] }], browsers: [] },
  "notify-mute status": { muted: [], set: false },
  "quiet-hours status": { window: null },
  "mail status": { mailboxes: [], builtIn: { microsoft: false, google: false }, mailApp: null },
  "resume-request take": [],
  "sign-in-request take": [],
  "pace status": { enabled: true },
  "capacity status": { verdict: "go", reason: "ok", sampledAt: 1765360000000, ageMs: 900, stale: false, writer: null, hold: false, sample: null, candidates: { r10: "go", r15: "go", r20: "go" }, active: "r15", waiting: 0 },
  "privacy status": { stores: [], totals: { by_privacy: {} }, hits: [], quarantine: { total: 0, stores: {} } },
  "prompt-suggestions status": { enabled: true },
  "worktree-branch-offer status": { enabled: false },
  "environment-notices status": { enabled: true },
  "environment session status": { contract: 1, session: { enabled: false, variables: ["AGENT_NEXUS_ENVIRONMENT", "AGENT_NEXUS_ENVIRONMENT_URL", "AGENT_NEXUS_ENVIRONMENT_STATUS"] } },
  "environment autosweep status": { contract: 1, autosweep: { enabled: false, everyMs: 300000 } },
  "active-cli-repair status": { enabled: false },
  "protection default": { enabled: true, thresholdPct: 90 },
  "swarm list": { hostable: true, swarms: [] },
  "swarm lineup list": { lineups: [] },
  "crowd list": { off: false, runs: [], cards: [] },
  "crowd ramp list": { on: false, ramps: [], cards: [] },
  "project list": { schema: 1, state: "ok", projects: [] },
  "project git": { ok: true, schema: 1, project: { id: "p-1a2b3c4d", name: "Shop", revision: 1 }, readAt: "2026-12-07T10:00:00.000Z", members: [] },
};

/** What the 2.12.0 CLI (1582c34b9) printed for the same state. */
const OLD: Record<string, unknown> = {
  list: [
    { provider: "claude", name: "work", identity: null, label: null, color: "green", disabled: true, active: true, liveSessions: 1 },
    { provider: "codex", name: "team", identity: null, label: null, color: null, disabled: false, active: false, liveSessions: 0 },
  ],
  sessions: [{ ...session, git }],
  apps: CURRENT.apps,
  protection: CURRENT.protection,
  mappings: CURRENT.mappings,
  "share status": CURRENT["share status"],
  diff: { files: [{ path: "a.ts", status: "M", added: 1, removed: 0, hunks: [{ oldStart: 1, newStart: 1, lines: ["+x"], layer: "staged", hash: "h", header: "@@" }] }] },
  needs: { items: [{ kind: "ci", subject: "claude/work/s1", who: "claude/work", since: "2026-12-07T09:00:00Z" }] },
  "usage history": CURRENT["usage history"],
  "pool list": [],
  "auth-status": [{ provider: "claude", name: "work", keptFreshBy: "claude (refreshes the login when it runs)", state: "sign-in-needed", expiresAt: null, lastRefreshAt: null, detail: "No stored login for this profile." }],
  doctor: { readiness: "ready", platform: "darwin", checks: [] },
  activity: { entries: [], capacity: 2000 },
  guard: CURRENT.guard,
  desktop: [],
  "launcher list": [],
  "switch list": [],
  "providers status": dropKey(CURRENT["providers status"], "capabilities"),
  agents: dropKey(CURRENT.agents, "capabilities"),
};

/** Every leaf path of a readout's answer, rows of a list as `[]`: `git.repoRoot`, `files[].layers`. */
function paths(v: unknown, prefix = ""): Set<string> {
  const out = new Set<string>();
  const walk = (x: unknown, p: string) => {
    if (Array.isArray(x)) return x.forEach((e) => walk(e, p === "" ? "" : `${p}[]`));
    if (x && typeof x === "object") {
      for (const [k, e] of Object.entries(x)) {
        const q = p === "" ? k : `${p}.${k}`;
        out.add(q);
        walk(e, q);
      }
    }
  };
  walk(v, prefix);
  return out;
}

/** A copy of `answer` with `field` set to `to` in every row (`undefined`: removed). */
function withField(answer: unknown, field: string, to: unknown): unknown {
  const copy = structuredClone(answer);
  const set = (x: any, parts: string[]) => {
    if (Array.isArray(x)) return x.forEach((e) => set(e, parts));
    if (!x || typeof x !== "object") return;
    const [head, ...rest] = parts;
    const key = head.replace(/\[\]$/, "");
    if (rest.length === 0) {
      if (to === undefined) delete x[key];
      else x[key] = to;
    } else set(x[key], rest);
  };
  set(copy, field.split("."));
  return copy;
}

/** A copy without `key` anywhere. */
function dropKey(v: unknown, key: string): unknown {
  return JSON.parse(JSON.stringify(v, (k, x) => (k === key ? undefined : x)));
}

/** What the v3 screens get from these answers: CLI output → ipc → view model → screen data. */
async function screen(answers: Record<string, unknown>): Promise<unknown> {
  shell.answers = new Map(Object.entries(answers));
  resetSlowCache();
  const vm = await loadViewModel();
  const env = { now: NOW, appearance: DEFAULT_APPEARANCE, prefersDark: true, focusTerminal: true, engineDownSince: null, plan: { folder: "/r/app", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" }, terminalApp: "Terminal.app", changes: new Map(), wantChanges: () => {} } as Parameters<typeof toV3Data>[2];
  const { sessionRows: _raw, ...shown } = vm;
  // Functions and Maps carry no text; what is left is what a screen can show.
  return JSON.parse(JSON.stringify({ vm: shown, v3: toV3Data(vm, emptyFeeds(), env) }));
}

beforeEach(() => {
  installMemoryStorage();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  shell.calls = [];
  shell.raws = new Map();
  shell.spawn = null;
});
afterEach(() => {
  cleanup();
  setLangForTests("en");
  forgetChats();
  closeClearDialog();
  vi.useRealTimers();
});

describe("the list of what an older CLI may lack", () => {
  it("every field the current CLI prints that the old one did not is on the list", () => {
    for (const [readout, answer] of Object.entries(CURRENT)) {
      if (!(readout in OLD)) continue;
      const missing = [...paths(answer)].filter((p) => !paths(OLD[readout]).has(p));
      const listed = olderCliFields(readout).map((r) => r.field!);
      // A listed field covers what lies inside it (`profiles` covers `profiles[].name`).
      const unlisted = missing.filter((p) => !listed.some((f) => p === f || p.startsWith(`${f}.`) || p.startsWith(`${f}[]`)));
      expect(unlisted, `\`${readout} --json\` from an older CLI lacks ${unlisted.join(", ")}: add a row to gui/src/older-cli.ts with the first CLI version and what the GUI does without it`).toEqual([]);
    }
  });

  it("every command the GUI reads that the old CLI did not have is on the list", () => {
    const missing = Object.keys(CURRENT).filter((r) => !(r in OLD));
    const listed = OLDER_CLI.filter((r) => !r.field).map((r) => r.readout);
    expect(missing.filter((r) => !listed.includes(r))).toEqual([]);
  });

  it("a field marked `next` is one the 2.12.0 CLI did not print", () => {
    for (const r of OLDER_CLI.filter((x) => x.field && x.since === "next")) {
      expect(paths(OLD[r.readout]).has(r.field!), `${r.readout} ${r.field}`).toBe(false);
    }
  });

  it("no reader keeps its own note about older CLIs: they point here", () => {
    const hits = Object.entries(SOURCES).filter(([file, text]) => !file.endsWith("/older-cli.ts") && /older cli/i.test(text)).map(([file]) => file);
    expect(hits, "a note about an older CLI belongs in gui/src/older-cli.ts as a row").toEqual([]);
  });
});

describe("the loaders fed an old CLI", () => {
  it("the window loads from the old CLI's answers: accounts, sessions and rules are there", async () => {
    const s = (await screen(OLD)) as any;
    expect(s.vm.error).toBeNull();
    expect(s.vm.accounts.map((a: any) => a.id)).toEqual(["claude:work", "codex:team"]);
    expect(s.vm.sessions).toHaveLength(1);
    expect(s.vm.rules).toHaveLength(1);
    expect(s.vm.checks).toEqual([]);
    // auth-status was a bare list then: the loader still reads its rows.
    expect((await authStatus()).map((r) => r.name)).toEqual(["work"]);
  });

  it.each(OLDER_CLI.filter((r) => r.field && !r.reshaped && ["list", "sessions", "apps", "protection", "mappings", "auth-status", "doctor", "activity", "providers status"].includes(r.readout)).map((r) => [`${r.readout} ${r.field}`, r] as const))(
    "removing %s changes nothing on screen",
    async (_name, row) => {
      const without = await screen({ ...CURRENT, [row.readout]: withField(CURRENT[row.readout], row.field!, undefined) });
      const like = await screen("as" in row ? { ...CURRENT, [row.readout]: withField(CURRENT[row.readout], row.field!, row.as) } : CURRENT);
      // `hidden`: the field is gone from what the screens get, and nothing else moved.
      const key = row.field!.split(".").pop()!.replace(/\[\]$/, "");
      expect(row.hidden ? dropKey(without, key) : without).toEqual(row.hidden ? dropKey(like, key) : like);
      if (row.hidden) expect(JSON.stringify(without)).not.toContain(`"${key}"`);
    },
  );

  it("without the foundation readouts each area reads as unknown, and the window still loads", async () => {
    const foundations = OLDER_CLI.filter((r) => !r.field && r.readout !== "app-visibility" && r.readout !== "usage history").map((r) => r.readout);
    const answers = Object.fromEntries(Object.entries(OLD).filter(([k]) => !foundations.includes(k)));
    const s = (await screen(answers)) as any;
    expect(s.vm.error).toBeNull();
    expect(s.vm.accounts.map((a: any) => a.protection)).toEqual([null, null]);
    expect(s.vm.rules).toEqual([]);
    expect(s.vm.checks).toEqual([]);
  });

  it("without `usage history` the chart gets no rows; without `app-visibility` nothing throws", async () => {
    shell.answers = new Map();
    expect(await usageHistory("claude")).toEqual([]);
    await expect(reportVisibility(false)).resolves.toBeUndefined();
  });

  it("share status without `prompts` reads like prompts shared: nothing is linked again", async () => {
    const run = async (profiles: { name: string; shared: boolean; prompts?: boolean }[]) => {
      const on = vi.fn(async () => {});
      return [await reconcileShare({ status: async () => ({ active: true, source: "work", profiles }), on, off: async () => {}, pref: () => true, source: () => "work" }), on.mock.calls.length];
    };
    const row = olderCliFields("share status")[0];
    expect(await run([{ name: "work", shared: true }])).toEqual(await run([{ name: "work", shared: true, prompts: row.as as boolean }]));
  });

  it("a review file without `layers` has the layers of its hunks", () => {
    const cur = (CURRENT.diff as any).files[0];
    const old = (OLD.diff as any).files[0];
    for (const layer of ["committed", "staged", "unstaged", "turn"] as const) expect(hasLayer(old, layer)).toBe(hasLayer(cur, layer));
  });

  it("an agent row without `capabilities` reads the same: nothing reads it there", () => {
    expect(parseAgents(OLD.agents)).toEqual(parseAgents(CURRENT.agents));
  });

  it("a CI item without `session` finds the same session through its subject", () => {
    const byKey = new Map<string, SessionRow>([["claude/work/s1", session as SessionRow]]);
    expect(ciSession((OLD.needs as any).items[0], byKey)).toBe(ciSession((CURRENT.needs as any).items[0], byKey));
  });
});

// ---- Commands an older CLI lacks (D3) ----

/** Every alert the window would show, as text: a readout the CLI lacks must add none. */
let alerts: string[] = [];
function Alerts(): null {
  alerts = useAS().toasts.filter((x) => x.tone === "alert" || x.tone === "warn").map((x) => x.text);
  return null;
}
/** `el` inside the window's store, against the given CLI answers. */
function inWindow(el: ReactElement, answers: Record<string, unknown> = OLD) {
  shell.answers = new Map(Object.entries(answers));
  alerts = [];
  return render(h(ASProvider, { initial: emptyViewModel(), actions: () => ({}), children: [h(Fragment, { key: "el" }, el), h(Alerts, { key: "alerts" })] }));
}
/** Until the GUI has asked the CLI for `readout`, and the answer has been drawn. */
async function asked(readout: string) {
  await waitFor(() => expect(shell.calls.some((c) => readoutOf(c) === readout), `${readout} was never called`).toBe(true));
  await new Promise((r) => setTimeout(r, 0));
}
const switchNamed = (name: string) => view.getByRole("switch", { name }) as HTMLButtonElement;

const SHOP: ipc.ProjectJson = { id: "p-1a2b3c4d", name: "Shop", revision: 1, pinned: false, archived: false, order: 0, members: [{ kind: "repo", path: "/code/api", remote: null, main: true, present: true }] };
const PROJECTS_NAV = { sessions: [], waiting: new Set<string>(), nowMs: 0, accounts: { claude: [], codex: [], antigravity: [] }, open: () => {}, start: () => {}, files: () => {}, selected: null };

const CLEAR_KEY = "claude/work/s1";
const LINEUPS = { read: ipc.listLineups, save: ipc.saveLineup, remove: ipc.removeLineup };

/** The words after `top` of every call made to the CLI's `top` command. */
const callsTo = (top: string) => shell.calls.filter((c) => c[0] === top).map((c) => c[1]);

async function swarmOnlyList() {
  await LACKS["swarm list"]();
  // No card, no dialog: nothing but the list was asked.
  expect(view.queryByRole("button", { name: t("swarm.take.button") })).toBeNull();
  expect(new Set(callsTo("swarm"))).toEqual(new Set(["list"]));
}
async function crowdOnlyList() {
  await LACKS["crowd list"]();
  // No Turn off, no Stop, no answer: nothing but the list was asked.
  expect(view.queryByText(t("crowd.on.turnOff"))).toBeNull();
  expect(new Set(callsTo("crowd"))).toEqual(new Set(["list"]));
}
async function projectOnlyList() {
  await LACKS["project list"]();
  expect(new Set(callsTo("project"))).toEqual(new Set(["list"]));
}

/** The window's web seats against the 2.12.0 CLI, once `browser list` has said the CLI has no `browser`. */
async function seatsOfOldCli() {
  const open = vi.fn();
  let seats!: WebSeats;
  function Seats() {
    seats = useWebSeats({ open, toast: vi.fn() }).seats;
    return null;
  }
  inWindow(h(Seats));
  await asked("browser list");
  await waitFor(() => expect(seats.absent).toBe(true));
  return { seats, open };
}
/** Settings › Login mail against the 2.12.0 CLI: the page says the CLI cannot, and offers nothing to press or type. */
async function mailOfOldCli() {
  inWindow(h(LoginMailSettings));
  await asked("mail status");
  await waitFor(() => expect(view.getByText(t("settings.loginMail.lacking"))).toBeTruthy());
  expect(view.queryAllByRole("button")).toEqual([]);
  expect(view.queryByRole("textbox")).toBeNull();
  expect(shell.calls.filter((c) => c[0] === "mail").map((c) => c[1])).toEqual(["status"]);
}

/** What the GUI shows for each command the 2.12.0 CLI lacks: its row's `absent`, and no error. */
const LACKS: Record<string, () => Promise<void>> = {
  // A parent's usage line is the refusal (the CLI has `needs`, not `needs questions`): no questions, no error.
  "needs questions": async () => {
    shell.answers = new Map(Object.entries(OLD));
    // As the 2.12.0 CLI answers (src/commands/needs.ts at 1582c34b9: `die` on an unknown subcommand).
    shell.raws.set("needs questions", { code: 1, stdout: "", stderr: "error: usage: agent-switch needs [--json] | needs later <id> | needs fix <id> | needs allow|deny <session> <approval>\n" });
    // The feed reads it on its own, outside the polled round (useV3Feeds): the read itself is what must stay quiet.
    const read = await feedDeps.ownerQuestions!();
    shell.raws.delete("needs questions");
    expect(read).toEqual({ count: 0, repos: [] });
  },
  "terminal-sync status": async () => {
    shell.answers = new Map(Object.entries(OLD));
    const feeds = await pollFeeds(emptyFeeds(), feedDeps, true, NOW);
    // null: Settings › Open in leaves the switch out.
    expect(feeds.terminalSync).toBeNull();
  },
  "sync status": async () => {
    const { container } = inWindow(h(FollowCard));
    await asked("sync status");
    expect(container.textContent).toBe("");
  },
  // Offered only on the card `sync status` draws.
  "sync run": async () => {
    inWindow(h(FollowCard));
    await asked("sync status");
    expect(view.queryByText(t("settings.claude.follow.syncNow"))).toBeNull();
  },
  "sync approve": async () => {
    inWindow(h(FollowCard));
    await asked("sync status");
    expect(view.queryByText(t("settings.claude.follow.approve"))).toBeNull();
  },
  // Offered only on the card `sync status` draws: without it there is no card and no switch.
  "sync confirm": async () => {
    inWindow(h(FollowCard));
    await asked("sync status");
    expect(view.queryByRole("switch", { name: t("settings.claude.follow.confirm") })).toBeNull();
    expect(shell.calls.filter((c) => c[0] === "sync").map((c) => c[1])).toEqual(["status"]);
  },
  // `voice send` (sendOthers on) and `voice start` (a spoken start) are called by the window; the door says "lacking" instead of a raw error.
  voice: async () => {
    shell.answers = new Map(Object.entries(OLD));
    shell.calls = [];
    const send = ipc.voiceSend("claude/work/s1", "run the tests");
    await expect(send).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    await expect(send).rejects.not.toThrow(/failed|Usage|agent-nexus —/);
    await expect(ipc.voiceStart({ project: "api", prompt: "fix it" })).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    expect(shell.calls.filter((c) => c[0] === "voice").map((c) => c[1])).toEqual(["send", "start"]);
  },
  "debug-log status": async () => LACKS["debug-log reveal"](),
  "debug-log reveal": async () => {
    inWindow(h(DebugLogRow));
    await asked("debug-log status");
    expect(view.queryByText(t("settings.general.debugLogShow"))).toBeNull();
    expect(view.queryByRole("switch", { name: t("settings.general.debugLog") })).toBeNull();
  },
  "beside-switch": async () => {
    shell.answers = new Map(Object.entries(OLD));
    expect(await ipc.besideSwitch()).toEqual({ installed: false, bridged: false, remove: null });
  },
  "browser list": async () => {
    function Seats() {
      const s = useAS();
      const { seats } = useWebSeats({ open: s.open, toast: s.toast });
      return h(WebSeatsContext.Provider, { value: seats }, h(WebButton, { a: { key: "claude:work", tool: "claude", name: "work" } }));
    }
    const { container } = inWindow(h(Seats));
    await asked("browser list");
    // `browser open` came with it: no globe that would fail on a click.
    expect(container.querySelector("button")).toBeNull();
  },
  // `browser open` runs from the web button's menu (hidden), the tray's web button (the window drops it), and
  // a session's link with Settings › Open in › "links in the account's browser" (switch not offered; with the
  // setting left on the link opens as always).
  "browser open": async () => {
    const { seats, open } = await seatsOfOldCli();
    for (const action of WEB_ACTIONS.filter((a) => a !== "sign-in")) seats.act("claude:work", action);
    trayWeb(seats, [{ id: "claude:work" }], { accountId: "claude:work", action: "usage" }, () => {});
    expect(open).not.toHaveBeenCalled();
    expect(shell.calls.filter((c) => c[0] === "browser").map(readoutOf)).toEqual(["browser list"]);
    cleanup();
    const on = { setDefault() {}, focusTerminal() {}, linksAsAccount() {} };
    const label = "Open a session's links in its account's browser";
    render(h(WebSeatsContext.Provider, { value: seats }, h(OpenInSettings, { targets: [], defaultTarget: null, perRepo: {}, focusTerminal: true, on })));
    expect(view.queryByRole("switch", { name: label })).toBeNull();
    cleanup();
    shell.answers = new Map(Object.entries(OLD));
    const openUrl = vi.fn();
    const toast = vi.fn();
    const rows = () => new Map([["claude/work/s1", { prs: [{ number: 9, url: "https://github.com/o/r/pull/9", lifecycle: "OPEN" }] }]]);
    await dispatchV3({ type: "open-pr", key: "claude/work/s1" }, { ipc: { browserOpen: ipc.browserOpen }, linksAsAccount: () => true, openUrl, toast, refresh: () => {}, rows } as never);
    expect(openUrl).toHaveBeenCalledWith("https://github.com/o/r/pull/9");
    expect(toast).not.toHaveBeenCalled();
  },
  // The seat sheet (link, new folder) opens only from the web button's "seat" action, which is inert here.
  "browser link": async () => {
    const { seats, open } = await seatsOfOldCli();
    seats.act("claude:work", "seat");
    expect(open).not.toHaveBeenCalled();
    expect(shell.calls.filter((c) => c[0] === "browser").map(readoutOf)).toEqual(["browser list"]);
  },
  "browser new-folder": async () => LACKS["browser link"](),
  // The agent's browser section sits in that sheet; asked on its own it draws nothing.
  "browser agent-seat": async () => {
    const { container } = inWindow(h(AgentSeatSection, { provider: "claude", name: "work", toast: vi.fn() }));
    await waitFor(() => expect(shell.calls.some((c) => c[1] === "agent-seat")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe("");
    expect(view.queryAllByRole("button")).toEqual([]);
    expect(shell.calls.filter((c) => c[0] === "browser").map((c) => c[1])).toEqual(["agent-seat"]);
  },
  "notify-mute status": async () => {
    shell.answers = new Map(Object.entries(OLD));
    await expect(ipc.getNoticeMutes()).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    // The app keeps its own mutes; an older CLI has no copy to write, and that is no failure.
    await expect(ipc.setNoticeMutes(["switch"])).resolves.toBeUndefined();
  },
  "quiet-hours status": async () => {
    inWindow(h(QuietHoursRow));
    await asked("quiet-hours status");
    expect(switchNamed(t("settings.notifications.quiet")).disabled).toBe(true);
  },
  "mail status": async () => {
    inWindow(h(LoginMailSettings));
    await asked("mail status");
    await waitFor(() => expect(view.getByText(t("settings.loginMail.lacking"))).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/could not read|failed/i);
    expect(view.queryByRole("textbox")).toBeNull();
  },
  // The mailbox page draws none of them without `mail status`: no list, no Add, no Test, no Remove.
  "mail add": async () => mailOfOldCli(),
  "mail test": async () => mailOfOldCli(),
  "mail remove": async () => mailOfOldCli(),
  "resume-request take": async () => {
    function Resume() {
      useResumeRequests(() => null, 1e9);
      return null;
    }
    inWindow(h(Resume));
    await asked("resume-request take");
  },
  "sign-in-request take": async () => {
    function SignIn() {
      useSignInRequests(1e9);
      return null;
    }
    inWindow(h(SignIn));
    await asked("sign-in-request take");
  },
  // Finished only for a request `sign-in-request take` handed over; none arrives here.
  "sign-in-request finish": async () => {
    await LACKS["sign-in-request take"]();
    expect(shell.calls.filter((c) => c[0] === "sign-in-request").map((c) => c[1])).toEqual(["take"]);
  },
  // Nothing of the machine's load is drawn: no Settings switch (and no chip or tray line, which read the same status).
  "capacity status": async () => {
    inWindow(h(CapacitySetting));
    await asked("capacity status");
    expect(view.queryByText(t("capacity.setting.title"))).toBeNull();
  },
  // The switch that calls it is the one `capacity status` leaves out.
  "capacity hold": async () => {
    await LACKS["capacity status"]();
    expect(shell.calls.filter((c) => c[0] === "capacity").map((c) => c[1])).toEqual(["status"]);
  },
  "pace status": async () => {
    inWindow(h(PaceSuggestGroup));
    await asked("pace status");
    expect(switchNamed(t("settings.protection.paceSuggest")).disabled).toBe(true);
  },
  "privacy status": async () => {
    inWindow(h(StoredDataGroup));
    await asked("privacy status");
    await waitFor(() => expect(view.getByText(t("settings.privacy.notRead"))).toBeTruthy());
  },
  // The button sits on the quarantine row of the list `privacy status` draws.
  "privacy rearm": async () => {
    await LACKS["privacy status"]();
    expect(view.queryByText(t("settings.privacy.rearm"))).toBeNull();
    expect(shell.calls.filter((c) => c[0] === "privacy").map((c) => c[1])).toEqual(["status"]);
  },
  "prompt-suggestions status": async () => {
    inWindow(h(SuggestionsCard));
    await asked("prompt-suggestions status");
    expect(switchNamed(t("settings.claude.suggestions.title")).disabled).toBe(true);
  },
  "worktree-branch-offer status": async () => {
    inWindow(h(BranchOfferRow));
    await asked("worktree-branch-offer status");
    expect(switchNamed(t("worktrees.branchOffer.title")).disabled).toBe(true);
  },
  "environment-notices status": async () => {
    inWindow(h(EnvironmentNoticesRow));
    await asked("environment-notices status");
    expect(switchNamed(t("environments.settings.notices")).disabled).toBe(true);
  },
  "environment session status": async () => {
    inWindow(h(EnvironmentSessionRow));
    await asked("environment session status");
    expect(switchNamed(t("environments.settings.session")).disabled).toBe(true);
  },
  "environment autosweep status": async () => {
    inWindow(h(EnvironmentAutosweepRow));
    await asked("environment autosweep status");
    expect(switchNamed(t("environments.settings.autosweep")).disabled).toBe(true);
  },
  "worktree-default task-folders": async () => {
    inWindow(h(TaskFoldersRow));
    await asked("worktree-default task-folders");
    expect(switchNamed(t("environments.settings.taskFolders")).disabled).toBe(true);
  },
  "active-cli-repair status": async () => {
    inWindow(h(ActiveCliRepairRow));
    await asked("active-cli-repair status");
    expect(switchNamed(t("settings.general.activeCliRepair")).disabled).toBe(true);
  },
  "protection default": async () => {
    inWindow(h(ProtectNewRow));
    await asked("protection default");
    expect(view.getByText(t("settings.protection.newNotRead"))).toBeTruthy();
    expect(switchNamed(t("settings.protection.protectNew")).disabled).toBe(true);
  },
  // The Space page reads `space status` first: a CLI without `space` is one neutral row, never an error toast.
  "space status": async () => {
    inWindow(h(SpaceSlot, { sessions: [], give: () => {}, repos: [] }));
    await asked("space status");
    await waitFor(() => expect(view.getByRole("status").textContent).toContain(t("space.reason.lacking")));
    expect(shell.calls.some((c) => readoutOf(c) === "space list")).toBe(false);
  },
  // The window reads `environment status` once for every environment view: a CLI without it reads as lacking, and the
  // window then offers no Environments page (nothing else changes, no error toast).
  "environment status": async () => {
    const toast = vi.fn();
    function Probe() {
      const { view } = useEnvironments();
      return h("p", { "data-testid": "env-probe" }, `${view.kind}:${withEnvironmentsPage(view, {} as never).environments ? "page" : "no-page"}`);
    }
    inWindow(h(EnvironmentsProvider, { toast, openUrl: () => {} }, h(Probe)));
    await asked("environment status");
    await waitFor(() => expect(view.getByTestId("env-probe").textContent).toBe("lacking:no-page"));
    expect(toast).not.toHaveBeenCalled();
  },
  "crowd list": async () => {
    const toast = vi.fn();
    inWindow(h(CrowdsSlot, { toast }));
    await asked("crowd list");
    await waitFor(() => expect(view.getByText(t("crowd.page.lacking"))).toBeTruthy());
    expect(view.queryByRole("alert")).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  },
  "project list": async () => {
    function Projects() {
      const stored = useStoredProjects();
      return h(ProjectsSlot, { nav: { ...PROJECTS_NAV, ...stored }, toast: () => {} });
    }
    inWindow(h(Projects));
    await asked("project list");
    await waitFor(() => expect(view.getByText(t("projects.page.empty"))).toBeTruthy());
    expect(document.body.textContent).not.toMatch(/could not be read/);
  },
  "project git": async () => {
    inWindow(h(ProjectsSlot, { nav: { ...PROJECTS_NAV, projects: [SHOP], error: null, reload: () => {} }, toast: () => {} }));
    fireEvent.click(view.getByRole("button", { name: t("projects.action.git") }));
    // The project's id is a word of the call, so the readout carries it.
    await asked("project git p-1a2b3c4d");
    await waitFor(() => expect(view.getByText(t("projects.git.lacks"))).toBeTruthy());
  },
  "swarm list": async () => {
    const toast = vi.fn();
    inWindow(h(SwarmsSlot, { onNew: () => {}, open: () => {}, exists: () => true, toast }));
    await asked("swarm list");
    await waitFor(() => expect(view.getByText(t("swarm.page.lacking"))).toBeTruthy());
    expect(view.queryByRole("alert")).toBeNull();
    // `swarm start` came with it: New swarm is not offered.
    expect(view.queryByText(t("swarm.page.new"))).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  },
  // Every `swarm` action is drawn on a swarm's card or in the New swarm dialog; with no `swarm` there is neither (see
  // "the screens that call ipc.ts's swarm, crowd and project functions" below), so `list` is the only call made.
  "swarm start": async () => swarmOnlyList(),
  "swarm evaluate": async () => swarmOnlyList(),
  "swarm status": async () => swarmOnlyList(),
  "swarm results": async () => swarmOnlyList(),
  "swarm bundle": async () => swarmOnlyList(),
  "swarm end": async () => swarmOnlyList(),
  "swarm remove": async () => swarmOnlyList(),
  // Offered only on the page `crowd list` draws, and its on/off only while that page is not "lacking".
  // New crowd run is offered only once `crowd list` answered (crowdAskOffered): never on a CLI without `crowd`.
  "crowd ask": async () => {
    let probe: CrowdProbe | null = null;
    function Probe() {
      probe = useCrowdProbe();
      return null;
    }
    inWindow(h(Probe));
    await asked("crowd list");
    await waitFor(() => expect(probe).toBe("lacking"));
    expect(crowdAskOffered(probe!, "mac")).toBe(false);
    expect(new Set(callsTo("crowd"))).toEqual(new Set(["list"]));
  },
  "crowd show": async () => crowdOnlyList(),
  "crowd answer": async () => crowdOnlyList(),
  "crowd stop": async () => crowdOnlyList(),
  "crowd on": async () => crowdOnlyList(),
  "crowd off": async () => crowdOnlyList(),
  // The ramps are read only after `crowd list` answered: a CLI without `crowd` is never asked for them.
  "crowd ramp list": async () => crowdOnlyList(),
  "crowd ramp ask": async () => crowdOnlyList(),
  "crowd ramp decline": async () => crowdOnlyList(),
  "crowd ramp off": async () => crowdOnlyList(),
  // A project is only ever one `project list` returned, and the old CLI returns none.
  "project show": async () => projectOnlyList(),
  "project resolve": async () => projectOnlyList(),
  "project set-default": async () => projectOnlyList(),
  "project relink": async () => projectOnlyList(),
  "project import-ide": async () => projectOnlyList(),
  "project import-environment": async () => projectOnlyList(),
  "swarm take": async () => {
    const m = { tool: "claude" as const, model: "opus", effort: "high", account: "work", state: "started" as const, key: "claude/work/1" };
    const swarm = { id: "sw-20261207-abc123", createdAt: "2026-12-07T10:00:00.000Z", folder: "/repo", worktree: true, members: [m], evaluations: [] } as ipc.SwarmJson;
    const status = { ...swarm, taskSha: "f".repeat(64), textOnly: false, endedAt: null, members: [{ n: 1, ...m, cwd: null, state: "done", why: "", change: "patch", label: null }], gate: { ready: true, waiting: [] }, modes: { council: "advisory", arena: "advisory", panel: "advisory" }, taken: null, bundle: null } as unknown as ipc.SwarmStatusJson;
    const toast = vi.fn();
    inWindow(h(SwarmsSlot, { onNew: () => {}, open: () => {}, exists: () => true, toast, read: async () => ({ hostable: true, swarms: [swarm] }), status: async () => status, timeline: async () => ({ events: [] }) }));
    fireEvent.click(await view.findByRole("button", { name: t("swarm.take.button") }));
    await waitFor(() => expect(shell.calls.some((c) => c[0] === "swarm" && c[1] === "take")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    // Nothing is marked, nothing is said.
    expect(document.querySelector("[data-taken]")).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  },
  // An older CLI never reports a member as waiting, so no Start anyway button is drawn and nothing is asked.
  "swarm start-member": async () => {
    const m = { tool: "claude" as const, model: "opus", effort: "high", account: "work", state: "started" as const, key: "claude/work/1" };
    const swarm = { id: "sw-20261207-abc123", createdAt: "2026-12-07T10:00:00.000Z", folder: "/repo", worktree: true, members: [m], evaluations: [] } as ipc.SwarmJson;
    const status = { ...swarm, taskSha: "f".repeat(64), textOnly: false, endedAt: null, members: [{ n: 1, ...m, cwd: null, state: "working", why: "", change: "patch", label: null }], gate: { ready: false, waiting: [] }, modes: { council: "advisory", arena: "advisory", panel: "advisory" }, taken: null, bundle: null } as unknown as ipc.SwarmStatusJson;
    inWindow(h(SwarmsSlot, { onNew: () => {}, open: () => {}, exists: () => true, toast: vi.fn(), read: async () => ({ hostable: true, swarms: [swarm] }), status: async () => status, timeline: async () => ({ events: [] }) }));
    await view.findByRole("button", { name: t("swarm.take.button") });
    expect(view.queryByRole("button", { name: t("capacity.wait.startAnyway") })).toBeNull();
    expect(shell.calls.some((c) => c[0] === "swarm" && c[1] === "start-member")).toBe(false);
  },
  "clip settings": async () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      inWindow(h(ClipsSettings));
      await asked("clip settings");
      await waitFor(() => expect(view.getByText(t("clips.lacking"))).toBeTruthy());
      // The line says the CLI cannot do it and to update; no read error, no CLI sentence in either language.
      expect(document.body.textContent).not.toMatch(/not in this CLI|konnten nicht gelesen|Couldn't read/);
      expect(t("clips.lacking")).toMatch(lang === "en" ? /Update/ : /Aktualisiere/);
      cleanup();
    }
  },
  carry: async () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      // The chat's bridge as the 2.12.0 CLI (and 87c966c1a) runs it: its command switch has no `clear` case, so a
      // clear sent to it does nothing and no line comes back. Clear and carry reached main together (PR #56).
      const sent: object[] = [];
      publishChat(CLEAR_KEY, { ready: true, work: { turn: false, approval: false, question: false, queued: 0, subagents: 0 }, command: (c) => void sent.push(c) });
      inWindow(h(ClearDialogHost, { s: { key: CLEAR_KEY, contextPct: 40 } }));
      act(() => requestClearDialog(CLEAR_KEY));
      await asked(`carry ${CLEAR_KEY}`);
      await waitFor(() => expect(view.getByText(t("clearctx.dialog.carryLacking"))).toBeTruthy());
      expect(t("clearctx.dialog.carryLacking")).toMatch(lang === "en" ? /cannot clear.*Update/ : /nicht leeren.*Aktualisiere/);
      expect(document.body.textContent).not.toMatch(/not in this CLI|could not be read|nicht lesen/);
      // Nothing claims a clear that cannot happen: no confirm, no "without carry-over", nothing sent, the dialog stays.
      expect(view.queryByRole("button", { name: t("clearctx.dialog.confirm") })).toBeNull();
      expect(view.queryByText(t("clearctx.dialog.carryNone"))).toBeNull();
      expect(sent).toEqual([]);
      expect(view.getByText(t("clearctx.dialog.carryLacking"))).toBeTruthy();
      cleanup();
      forgetChats();
      closeClearDialog();
    }
  },
  workflows: async () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      // The board's actions (say at a council table, name an arena run, a bracket line) sit inside a board that read its
      // data; with no `workflows` there is none, so none is offered, and nothing is sent.
      const { container } = inWindow(h(BoardPage, { sessionKey: CLEAR_KEY, title: "Task", live: true, read: ipc.sessionBoard, readLine: ipc.bracketLineOutput, speak: ipc.councilSay, rename: ipc.arenaRename }));
      await asked(`workflows ${CLEAR_KEY}`);
      await waitFor(() => expect(view.getByText(t("sessions.board.lacking"))).toBeTruthy());
      expect(t("sessions.board.lacking")).toMatch(lang === "en" ? /cannot read.*Update/ : /nicht lesen.*Aktualisiere/);
      expect(document.body.textContent).not.toMatch(/not in this CLI|could not be read|nicht gelesen|Reading what/);
      expect(container.querySelector("[role=tab]")).toBeNull();
      expect(shell.calls.every((c) => !c.includes("--council") && !c.includes("--arena") && !c.includes("--line"))).toBe(true);
      cleanup();
    }
  },
  deliberation: async () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      // A chat's chip is drawn only from an answer: with none, nothing is in the status bar to set.
      const chip = inWindow(h(DeliberationChipSlot, { sessionKey: CLEAR_KEY }));
      await asked("deliberation get");
      await new Promise((r) => setTimeout(r, 0));
      expect(chip.container.textContent).toBe("");
      cleanup();
      inWindow(h(DeliberationGlobalSlot));
      await asked("deliberation get");
      await waitFor(() => expect(view.getByText(t("settings.agents.deliberationLacking"))).toBeTruthy());
      expect(t("settings.agents.deliberationLacking")).toMatch(lang === "en" ? /cannot.*Update/ : /kann.*Aktualisiere/);
      expect(document.body.textContent).not.toMatch(/not in this CLI|Not available:/);
      // Nothing can be set: every choice is disabled, and nothing was written.
      for (const r of view.getAllByRole("radio")) expect((r as HTMLButtonElement).disabled || r.getAttribute("aria-disabled") === "true").toBe(true);
      expect(shell.calls.some((c) => c[1] === "set")).toBe(false);
      cleanup();
    }
  },
  pin: async () => {
    // A CLI that reads pins but has no `pin`: the pin drawn on the click is taken back, and none is offered again.
    shell.answers = new Map([...Object.entries(OLD), [`pins ${CLEAR_KEY}`, { pins: [] }]]);
    const { result } = renderHook(() => usePins(CLEAR_KEY));
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.toggle("a1"));
    await waitFor(() => expect(result.current.available).toBe(false));
    expect(shell.calls.some((c) => c[0] === "pin")).toBe(true);
    expect([...result.current.pinned]).toEqual([]);
  },
  pins: async () => {
    shell.answers = new Map(Object.entries(OLD));
    const { result } = renderHook(() => usePins(CLEAR_KEY));
    await asked(`pins ${CLEAR_KEY}`);
    await new Promise((r) => setTimeout(r, 0));
    expect(result.current.available).toBe(false);
    act(() => result.current.toggle("a1"));
    await new Promise((r) => setTimeout(r, 0));
    expect([...result.current.pinned]).toEqual([]);
    expect(shell.calls.some((c) => c[0] === "pin")).toBe(false);
  },
  // The image editor keeps its marks with `clip marks`: reading none is the same as having none, and a save says once
  // that this CLI cannot keep them, then stops trying.
  "clip marks": async () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      shell.answers = new Map(Object.entries(OLD));
      shell.calls = [];
      await expect(ipc.clipMarks(7)).rejects.toBeInstanceOf(ipc.CliLacksCommand);
      expect(await loadClipMarks(7)).toBeNull();
      expect(await ipc.saveClipMarks(7, { marks: [], crop: null })).toEqual({ ok: false, reason: "lacking", message: "" });
      const said: string[] = [];
      const keep = keepClipMarks(7, (x) => said.push(x), 0);
      keep.save({ marks: [], crop: null });
      await keep.flush();
      keep.save({ marks: [], crop: null });
      await keep.flush();
      expect(said).toEqual([t("clips.marks.refused", { why: t("clips.marks.lacking") })]);
      expect(t("clips.marks.lacking")).toMatch(lang === "en" ? /cannot keep.*Update/ : /nicht.*Aktualisiere/);
      expect(shell.calls.filter((c) => c[1] === "marks" && c[2] === "set")).toHaveLength(2);
    }
  },
  // The sheet draws the switch only for an account whose `list` row names agentConfigRoot, and the CLI that has
  // `agent-config-root` is the one that prints it (c43fd7411): an older list has none, so the switch is not offered.
  "agent-config-root": async () => {
    shell.answers = new Map(Object.entries(OLD));
    resetSlowCache();
    const vm = await loadViewModel();
    expect(vm.accounts.map((a) => a.id)).toContain("claude:work");
    expect(vm.accounts.every((a) => !("agentConfigRoot" in a))).toBe(true);
    render(h(AcRoot, null, h(ASProvider, { initial: vm, actions: () => ({}), children: h(AccountSheet, { id: "claude:work" }) })));
    await waitFor(() => expect(view.getByText(t("accounts.sheet.logoutNote"))).toBeTruthy());
    expect(view.queryByRole("switch", { name: t("accounts.agentConfig.switch") })).toBeNull();
    expect(shell.calls.some((c) => c[0] === "agent-config-root")).toBe(false);
  },
  // Not knowable before the call (the CLI that has `list` agentConfigRoot may still lack it): the click says so, plainly.
  logout: async () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      shell.answers = new Map(Object.entries(OLD));
      const toasts: { tone?: string; text: string }[] = [];
      let confirm: (() => void) | undefined;
      const store = {
        toast: (x: { tone?: string; text: string }) => void toasts.push(x),
        open: (o: { onConfirm?: () => void }) => void (confirm = o.onConfirm),
        act: { logoutAccount: () => ipc.logoutProfile("claude", "work") },
      };
      confirmLogout({ id: "claude:work", tool: "claude", name: "work" } as never, store as never);
      confirm!();
      await waitFor(() => expect(toasts).toHaveLength(1));
      expect(toasts[0]).toEqual({ text: t("accounts.actions.logoutLacking", { name: "work" }) });
      expect(toasts[0]!.text).toMatch(lang === "en" ? /cannot sign.*Update/ : /nicht abmelden.*Aktualisiere/);
    }
  },
  "swarm lineup list": async () => {
    inWindow(h(SwarmFields, { draft: { picks: {}, thinking: { claude: "", codex: "" }, prompt: "" }, set: () => {}, options: [], thinkingLevels: { claude: [], codex: [] }, hostable: true, lineups: LINEUPS }));
    await asked("swarm lineup list");
    expect(view.queryByRole("textbox", { name: t("swarm.lineup.name") })).toBeNull();
  },
  // Gated by the rows themselves: the 2.12.0 CLI prints no launch record, so no session reads as paused and the
  // Dismiss that sits on a Paused row is never drawn.
  launches: async () => {
    const stopped = { ...session, live: false, status: undefined };
    const s = (await screen({ ...OLD, sessions: [stopped] })) as any;
    expect(s.v3.paused ?? []).toEqual([]);
    await expect(ipc.dismissLaunch("l1")).rejects.toBeInstanceOf(ipc.CliLacksCommand);
  },
  // The default line of New session simply is not drawn; the one-time offer is a `needs` item only a newer CLI
  // writes; the project settings sit on the Projects page, which `project list` already hides.
  "worktree-default": async () => {
    shell.answers = new Map(Object.entries(OLD));
    await expect(ipc.treeDefault("/r/app")).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    await expect(ipc.setTreeDefaultAll(true)).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    const needs = await ipc.listNeeds();
    expect(needs.items.some((i) => i.subject === "worktree-default")).toBe(false);
    // The dialog as it stands when the read failed (`tree: null`): no default line, no alert, a start that says its own choice.
    const facts = { terminalApp: "Terminal.app", hosting: "persistent", thinkingLevels: { claude: ["High"], codex: [], antigravity: [] }, account: { name: "work", color: "teal", reason: "", limits: { key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 98, next: true, signIn: false, checkedMs: 0, windows: [] }, why: [], paceText: null }, command: "claude", nowMs: 0, models: { claude: [], codex: [], antigravity: [] }, folders: ["/r/app"], home: "/Users/me", accounts: { claude: [{ name: "work", color: "teal" }], codex: [], antigravity: [] }, tree: null };
    const onStart = vi.fn();
    inWindow(h(NewSessionDialog, { initial: { folder: "/r/app", gitState: null, worktree: false, tool: "claude", model: "", thinking: "", where: "terminal" }, facts, onStart, onClose: () => {} } as never));
    expect(document.body.textContent).not.toMatch(/default for|Standard für/i);
    expect(view.getByRole("checkbox", { name: /worktree/i })).toBeTruthy();
  },
  // The Ship button is drawn for any session with a repository; its first read is `ship`, and the sheet never opens.
  ship: async () => {
    const rows = (repositories?: object[]) => () => new Map([[CLEAR_KEY, repositories ? { repositories } : {}]]);
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      for (const repos of [undefined, [{ toplevel: "/r/a", name: "a", start: true, git: null }, { toplevel: "/r/b", name: "b", start: false, git: null }]]) {
        shell.answers = new Map(Object.entries(OLD));
        shell.calls = [];
        const toast = vi.fn();
        const open = vi.fn();
        const d = { ipc: { shipPlan: ipc.shipPlan, ship: ipc.ship, shipSetPlan: ipc.shipSetPlan, shipSet: ipc.shipSet }, open, toast, openUrl: vi.fn(), refresh: vi.fn(), rows: rows(repos), hosted: () => false, titleOf: () => "task" } as unknown as DispatchDeps;
        await dispatchV3({ type: "ship", key: CLEAR_KEY }, d);
        // One line, in the language chosen, saying the CLI cannot ship yet and to update it: no sheet, no raw CLI error.
        expect(toast).toHaveBeenCalledTimes(1);
        expect(toast.mock.calls[0]![0]).toEqual({ tone: "info", text: t("ship.lacking") });
        expect(t("ship.lacking")).toMatch(lang === "en" ? /cannot ship.*Update/ : /nicht.*Aktualisiere/);
        expect(open).not.toHaveBeenCalled();
        expect(shell.calls.filter((c) => c[0] === "ship")).toHaveLength(1);
        expect(shell.calls.some((c) => c.includes("--yes"))).toBe(false);
      }
    }
  },
};

/** The web seats the main window holds, read from the CLI fed in `answers`; `seats` is the latest. */
async function mainSeats(answers: Record<string, unknown>) {
  const out: { seats: import("./v3/web-seat.js").WebSeats | null; toast: ReturnType<typeof vi.fn>; open: ReturnType<typeof vi.fn> } = { seats: null, toast: vi.fn(), open: vi.fn() };
  function Seats() {
    out.seats = useWebSeats({ open: out.open, toast: out.toast }).seats;
    return null;
  }
  inWindow(h(Seats), answers);
  await asked("browser list");
  return out;
}

describe("the places beside a command an older CLI lacks", () => {
  it("the tray's web button on a CLI without `browser`: inert in the main window, no toast, no window", async () => {
    const m = await mainSeats(OLD);
    const shown = vi.fn();
    for (const action of ["open", "usage", "new-window", "seat"] as const) {
      trayWeb(m.seats!, [{ id: "claude:work" }], { accountId: "claude:work", action }, shown);
      m.seats!.act("claude:work", action);
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(shell.calls.filter((c) => c[0] === "browser" && c[1] !== "list")).toEqual([]);
    expect(m.toast).not.toHaveBeenCalled();
    expect(m.open).not.toHaveBeenCalled();
    expect(shown).not.toHaveBeenCalled();
    expect(alerts).toEqual([]);
  });

  it("the tray's web button with today's CLI still acts: no seat yet opens the seat sheet", async () => {
    const m = await mainSeats(CURRENT);
    const shown = vi.fn();
    trayWeb(m.seats!, [{ id: "claude:work" }], { accountId: "claude:work", action: "usage" }, shown);
    expect(shown).toHaveBeenCalledTimes(1);
    expect(m.open).toHaveBeenCalledWith({ kind: "browser-seat", accountId: "claude:work" });
  });

  it("New session offers no New swarm on a CLI without `swarm`", async () => {
    let offered: boolean | null = null;
    function Probe() {
      offered = useNewSwarm();
      return null;
    }
    inWindow(h(Probe), OLD);
    await asked("swarm list");
    await waitFor(() => expect(offered).toBe(false));
    cleanup();
    inWindow(h(Probe), CURRENT);
    await asked("swarm list");
    expect(offered).toBe(true);
  });

  it("the Crowd runs page is not offered on a CLI without `crowd`, and is on today's", async () => {
    let known: boolean | null = null;
    function Probe() {
      known = useCrowdKnown();
      return null;
    }
    inWindow(h(Probe), OLD);
    await asked("crowd list");
    await waitFor(() => expect(known).toBe(false));
    cleanup();
    inWindow(h(Probe), CURRENT);
    await asked("crowd list");
    expect(known).toBe(true);
  });

  it("a CLI that has `crowd` but not `crowd ramp`: one note under Ramps, the runs still show, no error", async () => {
    // As the CLI before ramps answered: crowd's own usage line, which names no `ramp`.
    shell.raws.set("crowd ramp list", { code: 1, stdout: "", stderr: "usage: agent-nexus crowd list | ask --url U --visitors N --seconds S --visit F | show <id> | answer <id> | stop <id> | on | off" });
    const toast = vi.fn();
    inWindow(h(CrowdsSlot, { toast }), CURRENT);
    await asked("crowd ramp list");
    await waitFor(() => expect(view.getByText(t("crowd.ramp.lacking"))).toBeTruthy());
    expect(view.getByText(t("crowd.page.empty"))).toBeTruthy();
    expect(view.queryByRole("alert")).toBeNull();
    expect(toast).not.toHaveBeenCalled();
    expect(new Set(callsTo("crowd"))).toEqual(new Set(["list", "ramp"]));
  });

  it("the window leaves the New swarm switch out when told the CLI has no `swarm`", () => {
    const swarms = () => null;
    const props = { data: windowData(), act: vi.fn(), newSession: { n: 1 } };
    render(h(V3Window, { ...props, slots: { ...windowSlots, swarms, newSwarm: false } } as never));
    expect(view.queryByRole("radio", { name: "New swarm" })).toBeNull();
    cleanup();
    render(h(V3Window, { ...props, slots: { ...windowSlots, swarms } } as never));
    expect(view.getByRole("radio", { name: "New swarm" })).toBeTruthy();
  });
});

describe("commands an older CLI lacks", () => {
  it("the old CLI's refusal reads as a command it lacks, not as a failure", async () => {
    shell.answers = new Map(Object.entries(OLD));
    await expect(ipc.listMailboxes()).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    // A subcommand of a command it has is refused with that command's usage: an ordinary failure.
    const e = await ipc.getProtectionDefault().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(ipc.CliLacksCommand);
  });

  it("each command row added after 2.12.0 has its absent state checked here", () => {
    const rows = OLDER_CLI.filter((r) => !r.field && r.since === "next").map((r) => r.readout);
    expect(rows.sort()).toEqual(Object.keys(LACKS).sort());
    for (const r of rows) expect(r in OLD, `${r} is in the 2.12.0 answers`).toBe(false);
  });

  it.each(Object.keys(LACKS))("%s from the 2.12.0 CLI: its absent state, no error", async (readout) => {
    await LACKS[readout]();
    expect(alerts).toEqual([]);
  });

  it("with today's CLI the same places are offered", async () => {
    inWindow(h(DebugLogRow), CURRENT);
    await asked("debug-log status");
    expect(view.getByText(t("settings.general.debugLogShow"))).toBeTruthy();
    cleanup();
    inWindow(h(SwarmsSlot, { onNew: () => {}, open: () => {}, exists: () => true, toast: () => {} }), CURRENT);
    await asked("swarm list");
    await waitFor(() => expect(view.getByText(t("swarm.page.new"))).toBeTruthy());
    cleanup();
    inWindow(h(LoginMailSettings), CURRENT);
    await asked("mail status");
    expect(view.queryByText(t("settings.loginMail.lacking"))).toBeNull();
    cleanup();
    inWindow(h(QuietHoursRow), CURRENT);
    await asked("quiet-hours status");
    expect(switchNamed(t("settings.notifications.quiet")).disabled).toBe(false);
  });
});

// ---- Every command ipc.ts runs is one the 2.12.0 CLI had, or is listed (road-to-... 1.7) ----

/** The array literal that starts at `open` (a `[`), up to its matching `]`; strings may hold brackets. */
function arrayAt(src: string, open: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if (c === "[") depth++;
    else if (c === "]" && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

/**
 * The CLI calls in `src`: the leading words of every argument list a call is made with (`clip settings`, `carry`), with
 * the lines they start on. Calls span lines and quote either way. Static: words built at run time are not seen.
 */
function commandsInIpc(src: string): Map<string, number[]> {
  const out = new Map<string, number[]>();
  const word = /^[a-z][a-z0-9-]*$/;
  const opener = /\b(?:cli|runCli|cliCall|runProjectCli)\(\s*\[|Command\.create\([^,()]*,\s*\[|\b(?:const|let) args\b[^=\n]*=\s*\[|(?:\breturn|=>|=)\s*\[/g;
  for (const m of src.matchAll(opener)) {
    const at = m.index! + m[0].length - 1;
    const strings = [...arrayAt(src, at).matchAll(/(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map((x) => x[2]!);
    // A bare `= [` or `return [` is an argument list only when it carries a flag, and is not a constant table.
    const builder = !/\(\s*\[$|args\b[^=\n]*=\s*\[$/.test(m[0]);
    const line = src.slice(src.lastIndexOf("\n", m.index!) + 1, m.index!);
    if (builder && (!strings.some((x) => x.startsWith("--")) || /readonly/.test(line))) continue;
    const head = arrayAt(src, at).slice(1).trimStart();
    if (!/^["']/.test(head) || !word.test(strings[0] ?? "")) continue;
    const words = [strings[0]!, ...(word.test(strings[1] ?? "") && /^["'][^"']*["']\s*,\s*["']/.test(head) ? [strings[1]!] : [])];
    const n = src.slice(0, m.index).split("\n").length;
    for (const k of [words[0]!, words.join(" ")]) out.set(k, [...new Set([...(out.get(k) ?? []), n])]);
  }
  return out;
}

/**
 * The calls in `used` an older CLI answers with its usage text and nothing in older-cli.ts names. A command the 2.12.0
 * CLI lacked is named by a row or pending entry of its own; when its rows name subcommands (`clip settings`), each
 * subcommand run is named, two words compared. Pure.
 */
function unlistedCalls(used: Map<string, number[]>, rows: readonly string[], pending: readonly string[]): string[] {
  const names = [...rows, ...pending];
  const whole = new Set(names.filter((n) => !n.includes(" ")));
  const subs = new Set(names.filter((n) => n.includes(" ")).map((n) => n.split(" ").slice(0, 2).join(" ")));
  const subbed = new Set([...subs].map((n) => n.split(" ")[0]!));
  return [...used]
    .filter(([c]) => !CLI_2_12_0_COMMANDS.includes(c.split(" ")[0]!) && !whole.has(c.split(" ")[0]!))
    .filter(([c]) => (c.includes(" ") ? subbed.has(c.split(" ")[0]!) && !subs.has(c) : !subbed.has(c)))
    .map(([c, at]) => `\`${c}\` (ipc.ts:${at.join(", ")})`);
}

describe("the scan of ipc.ts", () => {
  it("sees a call over several lines, in either quotes, and its subcommand", () => {
    const used = commandsInIpc(`await runCli(\n    ["frobnicate", "--json"],\n  );\nawait runCli(['clip', 'frob', '--json']);\nconst x = runCli(["carry", key, "--json"]);`);
    expect([...used.keys()].sort()).toEqual(["carry", "clip", "clip frob", "frobnicate"]);
    expect(used.get("frobnicate")).toEqual([1]);
  });

  it("a subcommand of a command whose rows name subcommands is unlisted until its own row names it", () => {
    const used = new Map([["clip", [1]], ["clip settings", [1]], ["clip frob", [2]], ["carry", [3]]]);
    expect(unlistedCalls(used, ["clip settings", "carry"], [])).toEqual(["`clip frob` (ipc.ts:2)"]);
    expect(unlistedCalls(new Map([["frobnicate", [4]]]), [], [])).toEqual(["`frobnicate` (ipc.ts:4)"]);
  });
});

describe("the commands ipc.ts runs", () => {
  const used = commandsInIpc(SOURCES["./ipc.ts"]);
  const rows = OLDER_CLI.filter((r) => !r.field).map((r) => r.readout);
  const pending = CLI_ABSENCE_PENDING.map((r) => r.command);

  it("the scan sees the calls it is meant to see", () => {
    for (const c of ["list", "sessions", "swarm", "clip", "clip settings", "clip marks", "carry", "pin", "pins", "project", "mail"]) expect(used.has(c), c).toBe(true);
  });

  it("each is in the 2.12.0 CLI or listed in older-cli.ts", () => {
    expect(
      unlistedCalls(used, rows, pending),
      "the 2.12.0 CLI has no such command: add a row to gui/src/older-cli.ts with its `since` and what the place that calls it shows, and a case in LACKS",
    ).toEqual([]);
  });

  it("a command listed as pending is one ipc.ts still runs and the 2.12.0 CLI lacked", () => {
    for (const r of CLI_ABSENCE_PENDING) {
      expect(used.has(r.command), `${r.command} is no longer run: drop it from CLI_ABSENCE_PENDING`).toBe(true);
      expect(CLI_2_12_0_COMMANDS.includes(r.command.split(" ")[0]!), r.command).toBe(false);
    }
  });

  it("no row's command is one the 2.12.0 CLI has, unless the row is a subcommand it lacked", () => {
    for (const r of OLDER_CLI.filter((x) => !x.field && x.since === "next" && !r_sub(x.readout))) expect(CLI_2_12_0_COMMANDS.includes(r.readout.split(" ")[0]), r.readout).toBe(false);
  });
});
describe("the screens that call ipc.ts's swarm, crowd and project functions", () => {
  // Each function and the only files outside ipc.ts that name it. A file added here needs the same proof as the
  // others: that an older CLI never reaches it (the LACKS case of the same command).
  const CALLERS: Record<string, string[]> = {
    startSwarm: ["./v3/adapter/actions.ts"], // `swarm-start`, sent only from the New swarm dialog (useNewSwarm)
    placeSwarm: ["./v3/adapter/V3App.tsx"], // that dialog's preview
    evaluateSwarm: ["./v3/adapter/swarms.tsx"],
    swarmStatus: ["./v3/adapter/swarms.tsx"],
    endSwarm: ["./v3/adapter/swarms.tsx"],
    removeSwarm: ["./v3/adapter/swarms.tsx"],
    swarmResults: [],
    bundleSwarm: [],
    answerCrowd: ["./v3/adapter/crowds.tsx"],
    stopCrowd: ["./v3/adapter/crowds.tsx"],
    crowdOn: ["./v3/adapter/crowds.tsx"],
    crowdOff: ["./v3/adapter/crowds.tsx"],
    showCrowd: [],
    listCrowdRamps: ["./v3/adapter/crowds.tsx"],
    declineCrowdRamp: ["./v3/adapter/crowds.tsx"],
    crowdRampOff: ["./v3/adapter/crowds.tsx"],
    showProject: [],
    resolveProjectStart: ["./v3/adapter/actions.ts", "./v3/adapter/files.tsx"],
    setProjectDefault: ["./v3/adapter/actions.ts"],
    relinkProject: ["./v3/adapter/actions.ts"],
    importProjectIde: ["./v3/adapter/actions.ts"],
  };
  it.each(Object.keys(CALLERS))("%s is named only where the older CLI cannot reach it", (fn) => {
    const named = Object.entries(SOURCES)
      .filter(([file, text]) => file !== "./ipc.ts" && new RegExp(`\\b${fn}\\b`).test(text))
      .map(([file]) => file)
      .sort();
    expect(named).toEqual([...CALLERS[fn]!].sort());
  });

  it("no other file runs a swarm, crowd or project command, or names the window's own surfaces", () => {
    // Tray and pet are separate webviews: they read sessions and usage, and none of these.
    for (const [file, text] of Object.entries(SOURCES)) {
      if (!/\/(tray-main|pet-main)\.tsx?$|\/pet\//.test(file)) continue;
      expect(text, file).not.toMatch(/\b(swarm|crowd|resolveProjectStart|listProjects|showProject)\w*\(/i);
    }
  });

  it("a project's relink and IDE-import offers are made by the CLI's `needs`, never by the window", () => {
    // The window only acts on the item; the old CLI's `needs` never lists one.
    const makers = Object.entries(SOURCES).filter(([file, text]) => !file.endsWith("/needs.tsx") && /["'`]project-(relink|drift):/.test(text));
    expect(makers.map(([file]) => file)).toEqual([]);
    expect(JSON.stringify(OLD.needs)).not.toMatch(/project-(relink|drift)/);
  });

  it("the stored project of a start, a default or a files scope comes only from `project list`", async () => {
    // useStoredProjects is the one source of the window's projects; against the old CLI it reads as none.
    let seen: ipc.ProjectJson[] | null = null;
    function Probe() {
      seen = useStoredProjects().projects;
      return null;
    }
    inWindow(h(Probe), OLD);
    await asked("project list");
    await waitFor(() => expect(seen).toEqual([]));
    expect(callsTo("project")).toEqual(["list"]);
  });
});
function r_sub(readout: string): boolean {
  return readout.split(" ").length > 1 && CLI_2_12_0_COMMANDS.includes(readout.split(" ")[0]);
}

describe("clips, carry-over and pins against today's CLI and the older one", () => {
  it("today's CLI: Clips reads its settings and shows no absent line", async () => {
    inWindow(h(ClipsSettings), { "clip settings": { on: true, retentionDays: 30, ignoreApps: [], limits: { textBytes: 1048576, fileBytes: 20971520 } } });
    await asked("clip settings");
    await waitFor(() => expect(view.getByRole("switch", { name: t("clips.keep") })).toBeTruthy());
    expect(view.queryByText(t("clips.lacking"))).toBeNull();
  });

  it("today's CLI: the clear dialog offers what the CLI offers and no absent line", async () => {
    publishChat(CLEAR_KEY, { ready: true, work: { turn: false, approval: false, question: false, queued: 0, subagents: 0 }, command: () => {} });
    inWindow(h(ClearDialogHost, { s: { key: CLEAR_KEY, contextPct: 40 } }), { [`carry ${CLEAR_KEY}`]: { ladder: [{ kind: "note", available: true, reason: "ok", code: "note.available" }], chosen: "note", pins: [], budget: { tokens: 100, used: 0 } } });
    act(() => requestClearDialog(CLEAR_KEY));
    await asked(`carry ${CLEAR_KEY}`);
    await waitFor(() => expect(document.querySelector("[data-clear-carried] [role=radiogroup]")).toBeTruthy());
    expect(view.queryByText(t("clearctx.dialog.carryLacking"))).toBeNull();
  });

  it("the older CLI: no pin is drawn after a toggle, and none is offered", async () => LACKS.pins());

  it("today's CLI: a stored pin stays drawn, a refused one goes", async () => {
    shell.answers = new Map([[`pins ${CLEAR_KEY}`, { pins: [] }], [`pin ${CLEAR_KEY} a1`, {}]]);
    const stored = renderHook(() => usePins(CLEAR_KEY));
    await waitFor(() => expect(stored.result.current.available).toBe(true));
    // The CLI keeps the pin: the read-back after the toggle lists it.
    shell.answers.set(`pins ${CLEAR_KEY}`, { pins: [{ id: "a1", key: CLEAR_KEY, tokens: 3 }] });
    act(() => stored.result.current.toggle("a1"));
    await waitFor(() => expect(shell.calls.some((c) => c[0] === "pin")).toBe(true));
    // The write is followed by a read-back: what is drawn is what the CLI stored, not what was clicked.
    await waitFor(() => expect(shell.calls.filter((c) => c[0] === "pins")).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 0));
    expect([...stored.result.current.pinned]).toEqual(["a1"]);
    expect(stored.result.current.available).toBe(true);
    cleanup();

    // Refused: the CLI exits 1 with its reason on stderr and the read-back has nothing.
    shell.answers = new Map([[`pins ${CLEAR_KEY}`, { pins: [] }]]);
    shell.raws = new Map([[`pin ${CLEAR_KEY} a1`, { code: 1, stdout: "", stderr: `error: no message a1 in ${CLEAR_KEY}` }]]);
    const refused = renderHook(() => usePins(CLEAR_KEY));
    await waitFor(() => expect(refused.result.current.available).toBe(true));
    act(() => refused.result.current.toggle("a1"));
    await waitFor(() => expect(shell.calls.some((c) => c[0] === "pin")).toBe(true));
    await new Promise((r) => setTimeout(r, 0));
    expect([...refused.result.current.pinned]).toEqual([]);
    expect(refused.result.current.available).toBe(true);
  });
});

// ---- A CLI between 2.12.0 and today: it has the parent command but not the subcommand ----

/** What `clip marks …` printed on stderr (exit 2) from the CLI that had `clip` before `clip marks` (fa0a2f4c3~1). */
const CLIP_BEFORE_MARKS =
  "usage: agent-nexus clip add [TEXT] [--stdin] [--file PATH] [--name N] [--from-app ID] [--marker M]... | list [--limit N] [--starred] [--collection NAME] | get <ID|ALIAS> [--out FILE [--force]] | search <QUERY> | star <ID> [--off] | rm <ID> | prune | purge --yes | on | off | settings [set <KEY> <VALUE>] | collection list|create|rename|delete|add|remove | alias list|set|rm | stack list|push|next|clear | transforms | transform <ID|ALIAS> <TRANSFORM> [--sep S] | paste <ID|ALIAS> --into <SESSION> [--json]";
/** What `browser agent-seat …` printed on stderr (die: exit 1) from the CLI that had `browser` before it (d7de40675~1). */
const BROWSER_BEFORE_AGENT_SEAT =
  "error: usage: agent-nexus browser open <account> [url] [--usage] [--new-window] [--browser B] [--provider P] | list [--json] | link <account> <browser> <profile-directory> | unlink <account> | new-folder <account> [--browser B] [--yes]";
/** What `protection default` printed on stderr (die: exit 1) from the 2.12.0 CLI (1582c34b9, src/commands/usage.ts). */
const PROTECTION_2_12_0 =
  "error: usage: agent-switch protection [--json] | protection set <provider/name> [--on|--off] [--threshold <1-100>] | protection wait <on|off|default> <claude/name>";
/** The first lines of the whole usage text a CLI without the top-level command prints on stdout. */
const WHOLE_USAGE = "agent-switch — switch accounts for Claude Code, Codex, and Antigravity (macOS · Linux · Windows)\n\nProvider defaults to claude…\n";

/** `die(USAGE)` from `files` in the CLI just before `files usages` (84a6c62d1~1, src/commands/files.ts): the verbs on lines of their own. */
const FILES_BEFORE_USAGES = `error: ${"usage:\n  agent-nexus files list --root DIR [--path P] [--limit N] [--git] [--json]\n  agent-nexus files stat --root DIR --path P [--json]\n  agent-nexus files read --root DIR --path P [--max-bytes N] [--json]\n  agent-nexus files search --root DIR [--root DIR…] --query Q [--mode name|text|regex] [--path P] [--include-ignored] [--case] [--limit N] [--deadline-ms N] [--json]\n  agent-nexus files new-file|new-folder --root DIR --path P [--anyway] [--json]\n  agent-nexus files duplicate --root DIR --path P [--to P2] [--anyway] [--json]\n  agent-nexus files rename --root DIR --path P --name NAME [--anyway] [--json]\n  agent-nexus files move --root DIR --path P [--path P…] [--to-root DIR] --to FOLDER [--anyway] [--json]\n  agent-nexus files delete --root DIR --path P [--path P…] [--anyway] [--json]\n  agent-nexus files undo [--entry ID] [--anyway] [--json]\n  agent-nexus files recover [--anyway] [--json]\n  agent-nexus files journal [drop ID | clear] [--json]\n  agent-nexus files open --root DIR [--path P] --with vscode|cursor|phpstorm|idea|finder|terminal [--dry-run] [--json]"}`;
/** The same text from today's CLI (src/commands/files.ts), which has `files usages`. */
const FILES_TODAY = `error: ${"usage:\n  agent-nexus files list --root DIR [--path P] [--limit N] [--git] [--json]\n  agent-nexus files stat --root DIR --path P [--json]\n  agent-nexus files read --root DIR --path P [--max-bytes N] [--json]\n  agent-nexus files search --root DIR [--root DIR…] --query Q [--mode name|text|regex] [--path P] [--include-ignored] [--case] [--limit N] [--deadline-ms N] [--json]\n  agent-nexus files usages --root DIR --path P [--root DIR…] [--members] [--limit N] [--deadline-ms N] [--json]\n  agent-nexus files new-file|new-folder --root DIR --path P [--anyway] [--json]\n  agent-nexus files duplicate --root DIR --path P [--to P2] [--anyway] [--json]\n  agent-nexus files rename --root DIR --path P --name NAME [--anyway] [--json]\n  agent-nexus files move --root DIR --path P [--path P…] [--to-root DIR] --to FOLDER [--anyway] [--json]\n  agent-nexus files delete --root DIR --path P [--path P…] [--anyway] [--json]\n  agent-nexus files undo [--entry ID] [--anyway] [--json]\n  agent-nexus files recover [--anyway] [--json]\n  agent-nexus files journal [drop ID | clear] [--json]\n  agent-nexus files open --root DIR [--path P] --with vscode|cursor|phpstorm|idea|finder|terminal [--dry-run] [--json]"}`;
/** `die(USAGE)` from today's `project` (src/commands/project.ts): `project rename` named only on a later line. */
const PROJECT_TODAY = `error: ${"usage: agent-nexus project list [--all] [--json]\n       agent-nexus project show <project> [--json]\n       agent-nexus project add <dir> [--name N] [--main DIR] [--one|--separate] [--json]\n       agent-nexus project rename <project> <name> [--revision N] [--json]\n       agent-nexus project set-main <project> <dir> [--start-folder D] [--revision N] [--json]\n       agent-nexus project add-repo|add-folder|remove-member <project> <dir> [--revision N] [--json]\n       agent-nexus project pin|archive <project> [--off] [--revision N] [--json]\n       agent-nexus project relink <project> (<member> <dir> | --auto --expect V) [--json]\n       agent-nexus project import-ide <project> --expect V [--json]\n       agent-nexus project resolve [<dir>] [--project P] [--repo R] [--start] [--json]\n       agent-nexus project git <project> [--fetch <member>] [--json]\n       agent-nexus project set-default <project> [--repo R] [--tool T [--model M] [--effort E] [--advisor A] [--account A] [--tree on|off]] [--where terminal|hosted] [--clear] [--revision N] [--json]\n       agent-nexus project remove <project> [--revision N] [--json]"}`;

describe("parentUsageLacks", () => {
  it("names the subcommand a CLI answered with its parent's usage line for", () => {
    expect(ipc.parentUsageLacks(`${CLIP_BEFORE_MARKS}\n`, ["clip", "marks", "get", "7"])).toBe("clip marks");
    expect(ipc.parentUsageLacks(`${CLIP_BEFORE_MARKS}\r\n`, ["clip", "marks", "set", "7"])).toBe("clip marks");
    expect(ipc.parentUsageLacks(BROWSER_BEFORE_AGENT_SEAT, ["browser", "agent-seat", "show", "work", "claude"])).toBe("browser agent-seat");
    expect(ipc.parentUsageLacks(PROTECTION_2_12_0, ["protection", "default"])).toBe("protection default");
  });

  it("a usage line that has the subcommand is an ordinary refusal of bad arguments", () => {
    // Today's CLI given bad arguments for a subcommand it has.
    expect(ipc.parentUsageLacks("usage: agent-nexus clip marks get|set|clear <ID|ALIAS> (set reads the marks as one JSON line from --stdin)", ["clip", "marks", "get", "7"])).toBeNull();
    expect(ipc.parentUsageLacks("usage: agent-nexus clip marks set <ID|ALIAS> --stdin", ["clip", "marks", "set", "7"])).toBeNull();
    expect(ipc.parentUsageLacks(CLIP_BEFORE_MARKS, ["clip", "settings", "set", "x", "1"])).toBeNull();
    expect(ipc.parentUsageLacks(BROWSER_BEFORE_AGENT_SEAT, ["browser", "new-folder", "work"])).toBeNull();
    expect(ipc.parentUsageLacks(PROTECTION_2_12_0, ["protection", "set", "claude/work"])).toBeNull();
    expect(ipc.parentUsageLacks("usage: agent-switch app-visibility visible|hidden", ["app-visibility", "visible"])).toBeNull();
  });

  it("reads a usage text of several lines whole: an alternative on any line counts", () => {
    // Today's CLI given `project rename <project>` without the new name: its first line names only `project list`.
    expect(ipc.parentUsageLacks(`${PROJECT_TODAY}\n`, ["project", "rename", "app"])).toBeNull();
    expect(ipc.parentUsageLacks(`${PROJECT_TODAY.replace(/\n/g, "\r\n")}\r\n`, ["project", "rename", "app"])).toBeNull();
    expect(ipc.parentUsageLacks(PROJECT_TODAY, ["project", "archive", "app"])).toBeNull();
    expect(ipc.parentUsageLacks(PROJECT_TODAY, ["project", "frobnicate", "app"])).toBe("project frobnicate");
    // Today's `files` has `usages`; the one before 84a6c62d1 did not, and said so with its verbs one per line.
    expect(ipc.parentUsageLacks(`${FILES_TODAY}\n`, ["files", "usages", "/r", "a.ts"])).toBeNull();
    expect(ipc.parentUsageLacks(`${FILES_BEFORE_USAGES}\n`, ["files", "usages", "/r", "a.ts"])).toBe("files usages");
    expect(ipc.parentUsageLacks(`${FILES_BEFORE_USAGES.replace(/\n/g, "\r\n")}\r\n`, ["files", "usages", "/r", "a.ts"])).toBe("files usages");
    // A flag it did not know comes first (`die(message + USAGE)`), the usage block after it.
    expect(ipc.parentUsageLacks(`error: unknown option --members\n${FILES_BEFORE_USAGES.slice("error: ".length)}\n`, ["files", "usages", "/r", "a.ts"])).toBe("files usages");
    expect(ipc.parentUsageLacks(FILES_BEFORE_USAGES, ["files", "journal"])).toBeNull();
    expect(ipc.parentUsageLacks(FILES_BEFORE_USAGES, ["files", "new-folder", "/r"])).toBeNull();
  });

  it("a several-line usage text with a line it cannot read says nothing", () => {
    expect(ipc.parentUsageLacks("error: usage:\n  agent-nexus files list --root DIR\n  agent-nexus files …", ["files", "usages"])).toBeNull();
    expect(ipc.parentUsageLacks("error: usage:\n  agent-nexus files list --root DIR\n  (and more, see the docs)", ["files", "usages"])).toBeNull();
    expect(ipc.parentUsageLacks("error: usage:\n  agent-nexus files <action> --root DIR", ["files", "usages"])).toBeNull();
  });

  it("cannot tell, and says nothing, when the line is not a parent's list of subcommands", () => {
    // A placeholder where the subcommand would be: the next word is a value, not a subcommand.
    expect(ipc.parentUsageLacks("usage: agent-nexus browser link <account> <browser> <profile-directory>", ["browser", "link", "work"])).toBeNull();
    expect(ipc.parentUsageLacks("usage: agent-switch protection …", ["protection", "default"])).toBeNull();
    expect(ipc.parentUsageLacks("error: something else broke", ["clip", "marks", "get"])).toBeNull();
    expect(ipc.parentUsageLacks("", ["clip", "marks", "get"])).toBeNull();
    // Another command's usage line.
    expect(ipc.parentUsageLacks(CLIP_BEFORE_MARKS, ["browser", "agent-seat", "show"])).toBeNull();
    expect(ipc.parentUsageLacks(CLIP_BEFORE_MARKS, ["clip"])).toBeNull();
  });
});

describe("a CLI that has the parent command but not the subcommand", () => {
  it("clip marks: reading finds none, a save says once that this CLI cannot keep marks, then stops", async () => {
    shell.answers = new Map(Object.entries(OLD));
    shell.raws = new Map([
      ["clip marks get 7", { code: 2, stdout: "", stderr: `${CLIP_BEFORE_MARKS}\n` }],
      ["clip marks set 7", { code: 2, stdout: "", stderr: `${CLIP_BEFORE_MARKS}\n` }],
    ]);
    await expect(ipc.clipMarks(7)).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    expect(await loadClipMarks(7)).toBeNull();
    expect(await ipc.saveClipMarks(7, { marks: [], crop: null })).toEqual({ ok: false, reason: "lacking", message: "" });
    shell.calls = [];
    const said: string[] = [];
    const keep = keepClipMarks(7, (x) => said.push(x), 0);
    keep.save({ marks: [], crop: null });
    await keep.flush();
    keep.save({ marks: [], crop: null });
    await keep.flush();
    expect(said).toEqual([t("clips.marks.refused", { why: t("clips.marks.lacking") })]);
    expect(shell.calls.filter((c) => c[1] === "marks" && c[2] === "set")).toHaveLength(1);
  });

  it("clip marks with today's CLI refusing bad arguments: an ordinary failure", async () => {
    shell.raws = new Map([["clip marks get 7", { code: 2, stdout: "", stderr: "usage: agent-nexus clip marks get|set|clear <ID|ALIAS> (set reads the marks as one JSON line from --stdin)\n" }]]);
    const e = await ipc.clipMarks(7).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(ipc.CliLacksCommand);
  });

  it("browser agent-seat: the agent's browser section draws nothing", async () => {
    shell.raws = new Map([["browser agent-seat show work", { code: 1, stdout: "", stderr: `${BROWSER_BEFORE_AGENT_SEAT}\n` }]]);
    await expect(ipc.agentSeatShow("claude", "work")).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    const { container } = inWindow(h(AgentSeatSection, { provider: "claude", name: "work", toast: vi.fn() }));
    await waitFor(() => expect(shell.calls.filter((c) => c[1] === "agent-seat")).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 0));
    expect(container.textContent).toBe("");
    expect(view.queryAllByRole("button")).toEqual([]);
    expect(alerts).toEqual([]);
  });

  it("protection default from the 2.12.0 CLI as it really answers: lacking, and the row says the default was not read", async () => {
    shell.raws = new Map([["protection default", { code: 1, stdout: "", stderr: `${PROTECTION_2_12_0}\n` }]]);
    await expect(ipc.getProtectionDefault()).rejects.toBeInstanceOf(ipc.CliLacksCommand);
    inWindow(h(ProtectNewRow));
    await asked("protection default");
    await waitFor(() => expect(view.getByText(t("settings.protection.newNotRead"))).toBeTruthy());
    expect(alerts).toEqual([]);
  });
});

describe("saveClipMarks against a CLI that answers without reading stdin", () => {
  const DOC = { marks: [], crop: null };
  const lacking = { ok: false, reason: "lacking", message: "" };

  it("the write fails after the CLI printed its whole usage text: lacking, not a failure", async () => {
    shell.spawn = async (_args, io) => {
      io.out(WHOLE_USAGE);
      io.close(1);
      throw new Error("Broken pipe (os error 32)");
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual(lacking);
  });

  it("the write fails after the parent's usage line on stderr: lacking", async () => {
    shell.spawn = async (_args, io) => {
      io.err(`${CLIP_BEFORE_MARKS}\n`);
      io.close(2);
      throw new Error("Broken pipe (os error 32)");
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual(lacking);
  });

  it("the write fails before the child closed, and its answer comes after: lacking", async () => {
    shell.spawn = async (_args, io) => {
      setTimeout(() => {
        io.out(WHOLE_USAGE);
        io.close(1);
      }, 5);
      throw new Error("Broken pipe (os error 32)");
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual(lacking);
  });

  it("close arrives before the last chunk: the answer is still read", async () => {
    shell.spawn = async (_args, io) => {
      io.close(0);
      setTimeout(() => io.out('{"ok":true,"bytes":12}\n'), 5);
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual({ ok: true, bytes: 12 });
  });

  it("a warning on stderr before close does not end the wait for the answer on stdout", async () => {
    shell.spawn = async (_args, io) => {
      io.err("warning: clip store is large\n");
      io.close(0);
      setTimeout(() => io.out('{"ok":true,"bytes":12}\n'), 5);
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual({ ok: true, bytes: 12 });
  });

  it("an answer arriving after close in two chunks is read whole", async () => {
    shell.spawn = async (_args, io) => {
      io.close(0);
      setTimeout(() => io.out('{"ok":true,'), 5);
      setTimeout(() => io.out('"bytes":12}\n'), 15);
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual({ ok: true, bytes: 12 });
  });

  it("files usages on the CLI before it: lacking", async () => {
    shell.raws = new Map([["files usages", { code: 1, stdout: "", stderr: `${FILES_BEFORE_USAGES}\n` }]]);
    await expect(ipc.filesUsages("/r", "a.ts")).rejects.toBeInstanceOf(ipc.CliLacksCommand);
  });

  it("the whole usage text on stderr: lacking", async () => {
    shell.spawn = async (_args, io) => {
      io.err(WHOLE_USAGE);
      io.close(1);
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual(lacking);
  });

  it("a write that fails with no answer at all is a failure, said as such", async () => {
    shell.spawn = async (_args, io) => {
      io.close(1);
      throw new Error("Broken pipe (os error 32)");
    };
    expect(await ipc.saveClipMarks(7, DOC)).toEqual({ ok: false, reason: "failed", message: "" });
  });

  it("keepClipMarks stops sending after a lacking answer whose write failed", async () => {
    shell.spawn = async (_args, io) => {
      io.out(WHOLE_USAGE);
      io.close(1);
      throw new Error("Broken pipe (os error 32)");
    };
    const said: string[] = [];
    const keep = keepClipMarks(7, (x) => said.push(x), 0);
    keep.save(DOC);
    await keep.flush();
    keep.save(DOC);
    await keep.flush();
    expect(said).toEqual([t("clips.marks.refused", { why: t("clips.marks.lacking") })]);
    expect(shell.calls.filter((c) => c[1] === "marks" && c[2] === "set")).toHaveLength(1);
  });
});

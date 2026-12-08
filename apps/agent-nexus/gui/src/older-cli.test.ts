// The GUI against an older CLI (road-to-parts-that-say-what-they-can-do 1.4): the loaders are fed
// what the CLI prints today and what the oldest supported CLI printed, through the real ipc
// parsers and view model, down to the v3 screen data. OLD is written from the 2.12.0 CLI at
// 1582c34b9 (`list --json` run for real; the rest from its source), not derived from the list.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shell = vi.hoisted(() => ({ answers: new Map<string, unknown>(), raws: new Map<string, { code: number; stdout: string; stderr: string }>(), calls: [] as string[][] }));
vi.mock("./cli-command.js", () => ({
  Command: {
    create: (_prog: string, args: string[]) => ({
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
import { ClearDialogHost } from "./v3/clear-dialog.js";
import { closeClearDialog, forgetChats, publishChat, requestClearDialog, usePins } from "./v3/clear-context.js";
import { CLI_2_12_0_COMMANDS, CLI_ABSENCE_PENDING } from "./older-cli.js";
import { act, renderHook } from "@testing-library/react";
import * as ipc from "./ipc.js";
import { ASProvider, useAS } from "./vm/store.js";
import { emptyViewModel } from "./vm/load.js";
import { pollFeeds, realDeps as feedDeps } from "./v3/adapter/useFeeds.js";
import { FollowCard, SuggestionsCard } from "./redesign/screens/settings/claude.js";
import { DebugLogRow } from "./redesign/screens/settings/general.js";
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
import { CrowdsSlot, useCrowdKnown } from "./v3/adapter/crowds.js";
import { ProjectsSlot, useStoredProjects } from "./v3/adapter/projects.js";
import { PROVIDER_CAPABILITIES } from "./provider-capabilities.js";
import { parseAgents } from "./v3/adapter/feeds.js";
import { trayWeb } from "./v3/adapter/web-seats.js";
import { V3Window } from "./v3/window.js";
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
  "privacy status": { stores: [], totals: { by_privacy: {} }, hits: [], quarantine: { total: 0, stores: {} } },
  "prompt-suggestions status": { enabled: true },
  "protection default": { enabled: true, thresholdPct: 90 },
  "swarm list": { hostable: true, swarms: [] },
  "swarm lineup list": { lineups: [] },
  "crowd list": { off: false, runs: [], cards: [] },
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

/** What the GUI shows for each command the 2.12.0 CLI lacks: its row's `absent`, and no error. */
const LACKS: Record<string, () => Promise<void>> = {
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
  "prompt-suggestions status": async () => {
    inWindow(h(SuggestionsCard));
    await asked("prompt-suggestions status");
    expect(switchNamed(t("settings.claude.suggestions.title")).disabled).toBe(true);
  },
  "protection default": async () => {
    inWindow(h(ProtectNewRow));
    await asked("protection default");
    expect(view.getByText(t("settings.protection.newNotRead"))).toBeTruthy();
    expect(switchNamed(t("settings.protection.protectNew")).disabled).toBe(true);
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
  "swarm lineup list": async () => {
    inWindow(h(SwarmFields, { draft: { picks: {}, thinking: { claude: "", codex: "" }, prompt: "" }, set: () => {}, options: [], thinkingLevels: { claude: [], codex: [] }, hostable: true, lineups: LINEUPS }));
    await asked("swarm lineup list");
    expect(view.queryByRole("textbox", { name: t("swarm.lineup.name") })).toBeNull();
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

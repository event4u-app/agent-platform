import { describe, expect, it, vi } from "vitest";

import type { SessionRow } from "../../transforms.js";
import { setLangForTests } from "../../i18n/index.js";
import { emptyViewModel } from "../../vm/load.js";
import type { Account, ViewModel } from "../../vm/types.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";
import { statusGroup } from "../sessions.js";
import { chatStart, chatStartFrom, childrenOf, commitsWithoutPr, decisionFor, doneToday, hasOpenPr, initialPlan, lastStartFolder, startChoice, nextStep, sessionKey, startCommand, startKey, toV3Data, windowLabel, worktreeOf, type AdapterEnv } from "./data.js";
import { emptyFeeds, type V3Feeds } from "./useFeeds.js";
import { inStatus } from "../pages.js";

const NOW = Date.parse("2026-11-03T15:00:00");

function account(name: string, over: Partial<Account> = {}): Account {
  return {
    id: `claude:${name}`,
    tool: "claude",
    name,
    identity: `${name}@example.com`,
    plan: "max",
    label: null,
    color: "blue",
    isDefault: false,
    state: "ready",
    windows: [{ key: "five_hour", label: "5h", utilization: 40, resetsAt: new Date(NOW + 90 * 60_000).toISOString() }],
    checkedAt: NOW - 1000,
    resetCredits: null,
    threshold: 90,
    protection: null,
    auth: null,
    surfaces: [],
    liveSessions: 0,
    pools: [],
    ...over,
  };
}

function row(id: string, over: Partial<SessionRow> = {}): SessionRow {
  return { provider: "claude", profile: "work", sessionId: id, projectDir: "-r", cwd: "/r/app", mtimeMs: NOW - 60_000, live: true, summary: `task ${id}`, ...over };
}

function env(over: Partial<AdapterEnv> = {}): AdapterEnv {
  return {
    now: NOW,
    appearance: DEFAULT_APPEARANCE,
    prefersDark: true,
    focusTerminal: true,
    engineDownSince: null,
    plan: { folder: "/r/app", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" },
    terminalApp: "Terminal.app",
    changes: new Map(),
    wantChanges: () => {},
    ...over,
  };
}

function vmWith(accounts: Account[], rows: SessionRow[]): ViewModel {
  return { ...emptyViewModel(NOW), accounts, sessionRows: rows };
}

describe("toV3Data", () => {
  it("with no reads at all: the documented empty state, nothing throws", () => {
    const d = toV3Data(emptyViewModel(NOW), emptyFeeds(), env());
    expect(d.health).toEqual({ state: "ready" });
    expect([d.needs, d.history, d.sessions, d.limits, d.accounts, d.table, d.library, d.openIn.targets]).toEqual([[], [], [], [], [], [], [], []]);
    // Only the command that starts a chat.
    expect(d.palette.map((p) => p.id)).toEqual(["chat:new"]);
    expect(d.away).toBeNull();
    expect(d.autoKeep).toBe(true);
    expect(d.bar("claude/x/y")).toBeNull();
    expect(d.summary("claude/x/y")).toBeNull();
    expect(d.next("claude/x/y")).toBeNull();
    expect(d.decision("claude/x")).toBeNull();
  });

  it("property: every listed session resolves in bar and summary; no account twice in the strip; table covers every row", () => {
    // Deterministic pseudo-random rows (LCG), so a failure reproduces.
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const names = ["work", "home", "lab"];
    const rows: SessionRow[] = Array.from({ length: 60 }, (_, i) =>
      row(`s${i}`, {
        profile: names[Math.floor(rnd() * 3)],
        live: rnd() > 0.4,
        mtimeMs: NOW - Math.floor(rnd() * 3 * 86_400_000),
        summary: rnd() > 0.2 ? `t${i}` : null,
        cwd: rnd() > 0.1 ? `/r/p${i}` : null,
        ...(rnd() > 0.8 && i > 0 ? { parent: `claude/work/s${i - 1}` } : {}),
      }),
    );
    const accounts = names.map((n, i) => account(n, { isDefault: i === 0 }));
    const d = toV3Data(vmWith([...accounts, accounts[0]], rows), emptyFeeds(), env());
    for (const s of d.sessions) {
      expect(d.bar(s.key)?.key).toBe(s.key);
      expect(d.summary(s.key)).not.toBeNull();
      expect(s.title.length).toBeGreaterThan(0);
    }
    expect(d.limits.map((l) => l.key).sort()).toEqual(names.map((n) => `claude:${n}`).sort());
    expect(d.accounts).toHaveLength(names.length);
    expect(d.table.map((t) => t.key).sort()).toEqual(rows.map(sessionKey).sort());
    // The sessions zone: roots, live or active in the last 24 hours. A child is a root of its own only while its
    // parent is not listed or does not run and it does: a running session never hides under it.
    const dayAgo = NOW - 24 * 3_600_000;
    const nested = (r: SessionRow) => {
      const p = r.parent ? rows.find((x) => sessionKey(x) === r.parent) : undefined;
      return !!p && (p.live || !r.live);
    };
    expect(d.sessions.every((s) => {
      const r = rows.find((x) => sessionKey(x) === s.key)!;
      return !nested(r) && (r.live || r.mtimeMs >= dayAgo) && (r.live || s.lastWeek === true);
    })).toBe(true);
  });

  it("a session only written lately (recently active, no live process) is not filed under Last 7 days", () => {
    const rows = [
      row("recent", { live: false, recentlyActive: true, surface: "desktop-app", mtimeMs: NOW - 60_000 }),
      row("done", { live: false, mtimeMs: NOW - 60_000 }),
      row("live", { live: true, mtimeMs: NOW - 60_000 }),
    ];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    const done = (id: string) => d.sessions.find((s) => s.key === `claude/work/${id}`)?.lastWeek ?? false;
    expect([done("recent"), done("done"), done("live")]).toEqual([false, true, false]);
  });

  it("a live session whose own turn is idle stays Running while its workflow or arena runs under it", () => {
    const idle = { runtime: { state: "idle" as const, source: "host" as const, observedAt: NOW - 70 * 60_000 }, mtimeMs: NOW - 70 * 60_000 };
    const wf = (status: string) => ({ runId: "wf_1", name: "arena-lines", status, done: 3, total: 10, phase: "Generate" });
    const rows = [
      row("wf", { ...idle, workflows: [wf("running")] }),
      row("arena", { ...idle, brackets: [{ run: "arena", round: 1, phase: "judging", alive: 5, total: 10, champion: null }], workflows: [wf("running")] }),
      row("ended", { ...idle, workflows: [wf("completed")] }),
      // A bracket attached because the transcript names it carries no run of this session: no work runs here.
      row("named", { ...idle, brackets: [{ run: "other", round: 1, phase: "judging", alive: 5, total: 10, champion: null }] }),
      row("dead", { ...idle, live: false, workflows: [wf("running")] }),
    ];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    const of = (id: string) => d.sessions.find((s) => s.key === `claude/work/${id}`)!;
    // Quiet 70 minutes, well inside the list's 24 hours: idle ones stay listed too.
    expect(["wf", "arena", "ended", "named"].map((id) => [of(id).state, statusGroup(of(id)), !!of(id).lastWeek])).toEqual([
      ["working", "Running", false],
      ["working", "Running", false],
      ["idle", "Idle", false],
      ["idle", "Idle", false],
    ]);
    expect(of("wf").stateSource).toBe("children");
    expect(of("dead").state).not.toBe("working");
  });

  it("the list holds the last 24 hours; quiet longer moves to Last 7 days, quiet over a week to Older; one that needs you stays", () => {
    const H = 3600_000;
    const rows = [
      row("busy", { mtimeMs: NOW - 2 * 60_000 }),
      row("quiet", { mtimeMs: NOW - 23 * H }),
      row("day", { mtimeMs: NOW - 25 * H }),
      row("week", { mtimeMs: NOW - 6 * 24 * H }),
      row("stale", { mtimeMs: NOW - 8 * 24 * H }),
      row("asks", { mtimeMs: NOW - 8 * 24 * H, waiting: true }),
      row("ended", { live: false, mtimeMs: NOW - 60_000 }),
    ];
    const at = (d: ReturnType<typeof toV3Data>, id: string) => {
      const x = d.sessions.find((s) => s.key === `claude/work/${id}`)!;
      return x.older ? "older" : x.lastWeek ? "week" : "active";
    };
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    expect(["busy", "quiet", "day", "week", "stale", "asks", "ended"].map((id) => at(d, id))).toEqual(["active", "active", "week", "week", "older", "active", "week"]);
  });

  it("a running session is never hidden under a parent that does not run or is not listed; under a running parent it stays a child", () => {
    const key = (id: string) => `claude/work/${id}`;
    const rows = [
      // /clear: the old id no longer runs, the new one works.
      row("old", { live: false, mtimeMs: NOW - 7 * 3_600_000, children: [{ kind: "cleared", sessionKey: key("new") }] }),
      row("new", { parent: key("old"), runtime: { state: "working", source: "host", observedAt: NOW } }),
      // Its parent is not among the rows (older than the list, or the same session on the account it came from).
      row("orphan", { parent: "claude/other/orphan" }),
      // A seat under a running parent stays its child.
      row("lead", { children: [{ kind: "council", sessionKey: key("seat") }] }),
      row("seat", { parent: key("lead") }),
    ];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    const top = d.sessions.map((s) => s.key);
    expect(top).toContain(key("new"));
    expect(top).toContain(key("orphan"));
    expect(top).not.toContain(key("seat"));
    expect(d.sessions.find((s) => s.key === key("lead"))!.children.map((c) => c.id)).toContain(key("seat"));
    // Promoted, so not listed a second time under the parent it left.
    const old = d.sessions.find((s) => s.key === key("old"));
    expect(old?.children.map((c) => c.id) ?? []).not.toContain(key("new"));
  });

  it("the run pages see every listed session's runs: ended before today, and nested under a running parent (audit 75, 87, 88)", () => {
    const key = (id: string) => `claude/work/${id}`;
    const rows = [
      row("yesterday", { live: false, mtimeMs: NOW - 30 * 3_600_000, brackets: [{ run: "old-arena", round: 5, phase: "done", alive: 1, total: 8, champion: "L007" }], boards: ["bracket", "council"] }),
      row("lead", { children: [{ kind: "helper", sessionKey: key("seat") }] }),
      row("seat", { parent: key("lead"), workflows: [{ runId: "wf_1", name: "pr-gate-arena", status: "running", done: 2, total: 9 }] }),
    ];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    expect(d.sessions.map((s) => s.key)).not.toContain(key("yesterday"));
    expect(d.runs.map((r) => [r.kind, r.sessionKey, r.running])).toEqual([
      ["arena", key("yesterday"), false],
      ["council", key("yesterday"), false],
      ["arena", key("seat"), true],
    ]);
  });

  it("All sessions lists under Last 7 days and Older exactly the sessions the sidebar counts there", () => {
    const H = 3600_000;
    const rows = [
      row("busy", { mtimeMs: NOW - 2 * 60_000 }),
      row("quiet", { mtimeMs: NOW - 70 * 60_000 }),
      row("stale", { mtimeMs: NOW - 30 * H }),
      row("gone", { mtimeMs: NOW - 9 * 24 * H }),
      row("ended", { live: false, mtimeMs: NOW - 60_000 }),
    ];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    const sidebar = (tab: "week" | "older") => d.sessions.filter((s) => (tab === "week" ? s.lastWeek : s.older)).map((s) => s.key).sort();
    const listed = (tab: "week" | "older") => d.table.filter((s) => inStatus(s, tab, NOW)).map((s) => s.key).sort();
    expect(listed("week")).toEqual(sidebar("week"));
    expect(listed("older")).toEqual(sidebar("older"));
    expect(listed("week")).toEqual(["claude/work/ended", "claude/work/stale"]);
    expect(listed("older")).toEqual(["claude/work/gone"]);
    expect(d.table.filter((s) => inStatus(s, "idle", NOW)).map((s) => s.key).sort()).toEqual(["claude/work/busy", "claude/work/quiet"]);
  });

  it("an account's routines reach its Accounts-page row; absent stays absent", () => {
    const d = toV3Data(vmWith([account("a", { routines: { used: 3, limit: 15 } }), account("b")], []), emptyFeeds(), env());
    expect(d.accounts.find((a) => a.name === "a")?.routines).toEqual({ used: 3, limit: 15 });
    expect(d.accounts.find((a) => a.name === "b")?.routines ?? null).toBeNull();
  });

  it("next is where a plain start lands (dir --plain), not the active profile; Default stays the active one", () => {
    const vm = vmWith([account("work", { isDefault: true }), account("home")], []);
    const d = toV3Data(vm, { ...emptyFeeds(), plainStart: { claude: "home" } }, env());
    expect(d.limits.map((l) => [l.name, l.next])).toEqual([["work", false], ["home", true]]);
    expect(d.accounts.map((a) => [a.name, a.next, a.isDefault])).toEqual([["work", false, true], ["home", true, false]]);
    // Before the pick is read, the active profile is the best guess.
    expect(toV3Data(vm, emptyFeeds(), env()).limits.map((l) => l.next)).toEqual([true, false]);
  });

  it("the Accounts page lists every account: Antigravity without usage, disabled ones marked, protection off passed on", () => {
    const agy: Account = { ...account("mx"), id: "antigravity:mx", tool: "antigravity", windows: [], disabled: true };
    const vm = vmWith([account("work", { protection: { enabled: false, thresholdPct: 98 } }), account("off", { disabled: true }), agy], []);
    const d = toV3Data(vm, emptyFeeds(), env());
    expect(d.accounts.map((a) => [a.key, a.tool, a.disabled ?? false])).toEqual([["claude:work", "claude", false], ["claude:off", "claude", true], ["antigravity:mx", "antigravity", true]]);
    expect(d.accounts.find((a) => a.name === "mx")!.windows).toEqual([]);
    expect(d.accounts.find((a) => a.name === "work")!.protectOn).toBe(false);
    expect(d.accounts.find((a) => a.name === "off")!.protectOn).toBe(true);
    // The limits strip still shows only usable tools and enabled accounts.
    expect(d.limits.map((l) => l.name)).toEqual(["work"]);
  });

  it("the menu bar lists disabled accounts only when Show disabled accounts is on; the limits strip never does", () => {
    const vm = vmWith([account("work"), account("off", { disabled: true })], []);
    const hidden = toV3Data(vm, emptyFeeds(), env());
    expect(hidden.trayAccounts.map((a) => a.name)).toEqual(["work"]);
    const shown = toV3Data({ ...vm, trayShowDisabled: true }, emptyFeeds(), env());
    expect(shown.trayAccounts.map((a) => [a.name, a.disabled ?? false, a.next])).toEqual([["work", false, false], ["off", true, false]]);
    expect(shown.limits.map((l) => l.name)).toEqual(["work"]);
  });

  it("Hide session summaries: no session title anywhere in v3 is the summary; a name the user gave stays", () => {
    const rows = [row("a1b2c3d4e5"), row("f6", { cwd: null }), row("k", { library: { name: "Kept name" } as SessionRow["library"] })];
    const vm = { ...vmWith([account("work"), account("home")], rows), hideSummaries: true };
    const d = toV3Data(vm, emptyFeeds(), env());
    const titles = [...d.sessions.map((s) => s.title), ...d.table.map((s) => s.title), ...d.palette.filter((p) => p.group === "sessions").map((p) => p.title)];
    expect(titles.some((t) => t.startsWith("task "))).toBe(false);
    expect(d.sessions.map((s) => s.title)).toEqual(["app", "f6", "Kept name"]);
    const sheet = decisionFor("claude/work", vm, rows, NOW)!;
    expect([...sheet.sessions, ...sheet.alsoOn].some((s) => s.title.startsWith("task "))).toBe(false);
    // Off (the default): the summary titles the session, as before.
    expect(toV3Data({ ...vm, hideSummaries: false }, emptyFeeds(), env()).sessions[0]!.title).toBe("task a1b2c3d4e5");
  });

  it("a session in the user's own terminal opens as chat and keeps the view picked for it; a hosted one starts in the terminal", () => {
    const vm = vmWith([account("work")], [row("own"), row("h1")]);
    const feeds: V3Feeds = { ...emptyFeeds(), host: { mode: "persistent", hosted: [{ key: "claude/work/h1", provider: "claude", account: "work", sessionId: "h1", cwd: "/r", startedAt: "", alive: true, parked: false }] } };
    expect(toV3Data(vm, feeds, env()).bar("claude/work/own")?.view).toBe("chat");
    expect(toV3Data(vm, feeds, env({ ownViews: new Map([["claude/work/own", "terminal"]]) })).bar("claude/work/own")?.view).toBe("terminal");
    expect(toV3Data(vm, feeds, env({ ownViews: new Map([["claude/work/h1", "chat"]]) })).bar("claude/work/h1")?.view).toBe("terminal");
  });

  it("a model or thinking change shows at once and holds until the transcript reports it", () => {
    const ctx = (model: string, effort: string) => ({ pct: 10, contextTokens: 1, windowTokens: 2, model, effort, confidence: "exact", source: "transcript" }) as unknown as SessionRow["context"];
    const feeds: V3Feeds = { ...emptyFeeds(), host: { mode: "persistent", hosted: [{ key: "claude/work/h1", provider: "claude", account: "work", sessionId: "h1", cwd: "/r", startedAt: "", alive: true, parked: false }] } };
    const nextTurn = new Map([["claude/work/h1", { model: "sonnet", effort: "low" }]]);
    const before = toV3Data(vmWith([account("work")], [row("h1", { context: ctx("claude-opus-5-5", "high") })]), feeds, env({ nextTurn }));
    expect(before.bar("claude/work/h1")).toMatchObject({ model: "Sonnet", thinking: "low" });
    expect(before.models?.("claude/work/h1")).toMatchObject({ current: "sonnet", currentThinking: "low" });
    expect(before.table.find((t) => t.key === "claude/work/h1")).toMatchObject({ model: "Sonnet", thinking: "low" });
    // Only the thinking changed: the model stays what the transcript says.
    const effortOnly = toV3Data(vmWith([account("work")], [row("h1", { context: ctx("claude-opus-5-5", "high") })]), feeds, env({ nextTurn: new Map([["claude/work/h1", { effort: "max" }]]) }));
    expect(effortOnly.bar("claude/work/h1")).toMatchObject({ model: "Opus 5.5", thinking: "max" });
    // The next turn ran on it: the transcript speaks again.
    const after = toV3Data(vmWith([account("work")], [row("h1", { context: ctx("claude-sonnet-5-5", "low") })]), feeds, env());
    expect(after.bar("claude/work/h1")).toMatchObject({ model: "Sonnet 5.5", thinking: "low" });
  });

  it("Stop turn is offered only for a hosted Claude or Codex session whose turn is running, and only where the window can stop one", () => {
    const rt = (state: "working" | "idle" | "needs-you") => ({ runtime: { state, source: "host" as const, observedAt: NOW } });
    const vm = vmWith([account("work")], [
      row("w", rt("working")),
      row("cx", { provider: "codex", profile: "cx", ...rt("working") }),
      row("ag", { provider: "antigravity", profile: "ag", ...rt("working") }),
      row("idle", rt("idle")),
      row("ask", rt("needs-you")),
      row("chat1", rt("working")),
      row("own", rt("working")),
    ]);
    const h = (provider: string, account: string, id: string) => ({ key: `${provider}/${account}/${id}`, provider, account, sessionId: id, cwd: "/r", startedAt: "", alive: true, parked: false });
    const feeds: V3Feeds = { ...emptyFeeds(), host: { mode: "persistent", hosted: [h("claude", "work", "w"), h("codex", "cx", "cx"), h("antigravity", "ag", "ag"), h("claude", "work", "idle"), h("claude", "work", "ask"), h("claude", "work", "chat1")] } };
    const d = toV3Data(vm, feeds, env({ chats: new Set(["claude/work/chat1"]), canInterrupt: true }));
    expect(d.menu!("claude/work/w")).toContain("Stop turn");
    expect(d.menu!("codex/cx/cx")).toContain("Stop turn");
    for (const key of ["antigravity/ag/ag", "claude/work/idle", "claude/work/ask", "claude/work/chat1", "claude/work/own"]) expect(d.menu!(key), key).not.toContain("Stop turn");
    // A window that cannot stop a turn (no hostInterrupt) does not offer it.
    expect(toV3Data(vm, feeds, env()).menu!("claude/work/w")).not.toContain("Stop turn");
  });

  it("the bar knows where a session runs: a hosted window can be attached; elsewhere it names the app watched", () => {
    const vm = vmWith([account("work")], [row("own"), row("h1"), row("desk", { surface: "desktop-app" }), row("chat1")]);
    const feeds: V3Feeds = { ...emptyFeeds(), host: { mode: "persistent", hosted: [{ key: "claude/work/h1", provider: "claude", account: "work", sessionId: "h1", cwd: "/r", startedAt: "", alive: true, parked: false }] } };
    const d = toV3Data(vm, feeds, env({ chats: new Set(["claude/work/chat1"]) }));
    expect(d.bar("claude/work/h1")).toMatchObject({ hosted: true, attachable: true });
    expect(d.bar("claude/work/chat1")).toMatchObject({ hosted: true, attachable: false, terminalWhy: "This session started in the chat view; it has no terminal here" });
    expect(d.bar("claude/work/h1")?.terminalWhy).toBeUndefined();
    expect(d.bar("claude/work/own")).toMatchObject({ hosted: false, attachable: false, where: "your terminal" });
    expect(d.bar("claude/work/desk")?.where).toBe("Claude Desktop");
  });

  it("the bar names the terminal the session really runs in, and offers focus only where it works", () => {
    const vm = vmWith([account("work")], [row("own"), row("ghost"), row("unread"), row("c", { provider: "codex", profile: "work" })]);
    const wanted: string[] = [];
    const terminals = new Map([
      ["claude/work/own", { running: true, terminal: "iTerm2", focusable: true }],
      ["claude/work/ghost", { running: true, terminal: "Ghostty", focusable: false, why: "Ghostty cannot be focused" }],
    ]);
    const d = toV3Data(vm, emptyFeeds(), env({ terminals, wantTerminal: (k) => void wanted.push(k) }));
    expect(d.bar("claude/work/own")).toMatchObject({ where: "iTerm2", focusable: true });
    expect(d.bar("claude/work/ghost")).toMatchObject({ where: "Ghostty", focusable: false });
    expect(d.bar("claude/work/unread")).toMatchObject({ where: "your terminal", focusable: false });
    expect(wanted).toContain("claude/work/unread");
    // Codex names no program per session: never a guessed app, never Focus.
    expect(d.bar("codex/work/c")).toMatchObject({ where: "your terminal", focusable: false });
  });

  it("joins needs, hosting, PR and account into a row", () => {
    const r = row("a1", { prs: [{ number: 12, url: "https://github.com/o/r/pull/12", lifecycle: "OPEN", mergeable: "MERGEABLE", review: "NONE", ci: "FAILURE", failingChecks: ["lint"] }], context: { pct: 41, model: "opus", contextTokens: 1, windowTokens: 2, confidence: "high", source: "transcript", effort: "high" } as never });
    const feeds: V3Feeds = {
      ...emptyFeeds(),
      needs: { items: [{ id: "n1", kind: "approval", subject: "claude/work/a1", who: "w", what: "x", verb: "Focus terminal", since: "", version: "" }], away: null, history: [] },
      host: { mode: "persistent", hosted: [{ key: "claude/work/a1", provider: "claude", account: "work", sessionId: "a1", cwd: "/r", startedAt: "", alive: true, parked: false }] },
    };
    const d = toV3Data(vmWith([account("work", { state: "near-limit" })], [r]), feeds, env());
    expect(d.sessions[0]).toMatchObject({ key: "claude/work/a1", needsYou: true, pr: { number: 12, ci: "FAILURE" }, account: { name: "work", nearLimit: true } });
    expect(d.bar("claude/work/a1")).toMatchObject({ hosted: true, model: "Opus", modelId: "opus", thinking: "high", contextPct: 41, account: { fiveH: 40, protect: 90 } });
    const s = d.summary("claude/work/a1")!;
    // Hosted: it waits in its tab here, so no outside terminal to focus (7.6); the PR's step shows.
    expect(s.next).toEqual({ text: "CI failing: lint", action: "Send to agent" });
    expect(s.pr?.failingChecks).toEqual(["lint"]);
    expect(s.limit).toContain("40%");
    expect(s.more.host).toBe("Hosted by Agent Nexus");
  });

  it("a hosted session without a transcript yet still gets a row, once", () => {
    const h = (id: string) => ({ key: `claude/work/${id}`, provider: "claude", account: "work", sessionId: id, cwd: "/r/new", startedAt: new Date(NOW - 5000).toISOString(), alive: true, parked: false });
    const feeds = { ...emptyFeeds(), host: { mode: "persistent" as const, hosted: [h("fresh"), h("a1"), { ...h("gone"), alive: false }] } };
    const d = toV3Data(vmWith([], [row("a1")]), feeds, env());
    expect(d.sessions.map((s) => [s.key, s.title])).toEqual([["claude/work/a1", "task a1"], ["claude/work/fresh", "new"]]);
    expect(d.bar("claude/work/fresh")?.hosted).toBe(true);
  });

  it("a hosted Codex window whose rollout the engine matched is one row, not two", () => {
    const feeds = {
      ...emptyFeeds(),
      codexRows: [row("rollout-1", { provider: "codex", profile: "cx", live: true, hostKey: "codex/cx/h-uuid" })],
      host: { mode: "persistent" as const, hosted: [{ key: "codex/cx/h-uuid", provider: "codex", account: "cx", sessionId: "h-uuid", cwd: "/r", startedAt: new Date(NOW - 5000).toISOString(), alive: true, parked: false }] },
    };
    const d = toV3Data(vmWith([], []), feeds, env());
    // Listed once, under the window's key, so the window's own actions reach it.
    expect(d.sessions.map((s) => [s.key, s.title])).toEqual([["codex/cx/h-uuid", "task rollout-1"]]);
    expect(d.menu?.("codex/cx/h-uuid")).toContain("End…");
  });

  it("codex rows from the feed join the table and the palette", () => {
    const feeds = { ...emptyFeeds(), codexRows: [row("c1", { provider: "codex", profile: "cx" })] };
    const d = toV3Data(vmWith([], [row("a1")]), feeds, env());
    expect(d.table.map((t) => [t.key, t.tool])).toEqual([["claude/work/a1", "claude"], ["codex/cx/c1", "codex"]]);
    expect(d.palette.filter((p) => p.group === "sessions")).toHaveLength(2);
  });

  it("engine down: since when it was first seen down, with the hosted count", () => {
    const feeds = { ...emptyFeeds(), engine: { running: false, reason: "x", hostedRunning: 3 } };
    expect(toV3Data(emptyViewModel(NOW), feeds, env({ engineDownSince: NOW - 5000 })).health).toEqual({ state: "down", sinceMs: NOW - 5000, hostedRunning: 3 });
    const elsewhere = { ...emptyFeeds(), engine: { running: false, reason: "x", hostedRunning: 0, elsewhere: true as const } };
    expect(toV3Data(emptyViewModel(NOW), elsewhere, env({ engineDownSince: NOW - 5000 })).health).toEqual({ state: "down", sinceMs: NOW - 5000, hostedRunning: 0, elsewhere: true });
  });

  it("library rows: kept states map onto the vault cell", () => {
    const feeds: V3Feeds = {
      ...emptyFeeds(),
      library: {
        autoKeep: false,
        vaultBytes: 9,
        entries: [
          { key: "claude/work/k", name: null, tags: [], pinned: true, archived: false, autoKept: false, summary: "sum", cwd: "/r/proj", branch: "b", pr: null, lastMs: 1, kept: { state: "kept", bytes: 9 }, canResume: true },
          { key: "claude/work/r", name: "named", tags: ["t"], pinned: false, archived: false, autoKept: true, summary: null, cwd: null, branch: null, pr: null, lastMs: 2, kept: { state: "at-risk", daysLeft: 3 }, canResume: true },
          { key: "claude/work/l", name: null, tags: [], pinned: true, archived: true, autoKept: false, summary: null, cwd: null, branch: null, pr: null, lastMs: 3, kept: { state: "lost" }, canResume: false },
        ],
      },
    };
    const d = toV3Data(emptyViewModel(NOW), feeds, env());
    expect(d.library.map((l) => [l.name, l.project, l.vault, l.transcript])).toEqual([
      ["sum", "proj", { state: "saved", bytes: 9 }, true],
      ["named", null, { state: "none", cleanupInDays: 3 }, true],
      ["l", null, { state: "unavailable" }, false],
    ]);
    expect([d.vaultBytes, d.autoKeep]).toEqual([9, false]);
  });

  it("changes: asks for the read and returns what is cached", () => {
    const want = vi.fn();
    const d = toV3Data(emptyViewModel(NOW), emptyFeeds(), env({ wantChanges: want, changes: new Map([["k", [{ status: "M", path: "a", added: 1, removed: 0 }]]]) }));
    expect(d.changes("k")).toHaveLength(1);
    expect(d.changes("other")).toEqual([]);
    expect(want.mock.calls).toEqual([["k"], ["other"]]);
  });

  it("summary: the changed count is the length of the Changes list once it is read", () => {
    const want = vi.fn();
    const r = row("a1", { git: { toplevel: "/r", branch: "feat", headSha: "a", dirty: true, changed: 7, ahead: 0, behind: 0, upstream: null, remote: null, worktree: false, cwd: "/r", cwdSource: "hook" as const } } as never);
    const files = [{ status: "M" as const, path: "a", added: 1, removed: 0 }, { status: "A" as const, path: "b", added: 2, removed: 0 }];
    const read = toV3Data(vmWith([account("work")], [r]), emptyFeeds(), env({ wantChanges: want, changes: new Map([["claude/work/a1", files]]) }));
    expect(read.summary("claude/work/a1")!.git!.changed).toBe(read.changes("claude/work/a1").length);
    expect(want).toHaveBeenCalledWith("claude/work/a1");
    const unread = toV3Data(vmWith([account("work")], [r]), emptyFeeds(), env());
    expect(unread.summary("claude/work/a1")!.git!.changed).toBe(7);
  });

  it("summary and Changes count the files past the list's cap too", () => {
    const r = row("a1", { git: { toplevel: "/r", branch: "feat", headSha: "a", dirty: true, changed: 7, ahead: 0, behind: 0, upstream: null, remote: null, worktree: false, cwd: "/r", cwdSource: "hook" as const } } as never);
    const files = [{ status: "M" as const, path: "a", added: 1, removed: 0 }];
    const d = toV3Data(vmWith([account("work")], [r]), emptyFeeds(), env({ changes: new Map([["claude/work/a1", files]]), changesMore: new Map([["claude/work/a1", 12]]) }));
    expect(d.summary("claude/work/a1")!.git!.changed).toBe(13);
    expect(d.changesMore!("claude/work/a1")).toBe(12);
    expect(d.changesMore!("other")).toBe(0);
  });

  it("Open-in: agent apps never reach the settings list", () => {
    const feeds = { ...emptyFeeds(), openTargets: { default: "vscode", perRepo: { "/r": "finder" }, lastUsed: "finder", targets: [{ target: "vscode", label: "VS Code", kind: "editor" as const, installed: true }], terminal: "iterm", terminals: [{ id: "iterm", name: "iTerm2", installed: true }] } };
    const d = toV3Data(emptyViewModel(NOW), feeds, env({ focusTerminal: false }));
    expect(d.openIn).toEqual({ targets: [{ target: "vscode", label: "VS Code", kind: "editor", installed: true }], defaultTarget: "vscode", lastUsed: "finder", perRepo: { "/r": "finder" }, focusTerminal: false, linksAsAccount: false, terminalSync: null, agentApps: [], terminal: "iterm", terminals: [{ id: "iterm", name: "iTerm2", installed: true }] });
    expect(d.openIn.targets.some((t) => t.kind === "agent-app")).toBe(false);
  });
});

describe("pieces", () => {
  it("doneToday: only since local midnight, newest first; empty stays empty", () => {
    const at = (h: number) => new Date(new Date(NOW).setHours(h, 0, 0, 0)).toISOString();
    const yesterday = new Date(NOW - 86_400_000).toISOString();
    const h = [
      { id: "1", kind: "ci", who: "a", what: "x", doneAt: at(9) },
      { id: "2", kind: "ci", who: "b", what: "y", doneAt: yesterday },
      { id: "3", kind: "ci", who: "c", what: "z", doneAt: at(14) },
      { id: "4", kind: "ci", who: "d", what: "w", doneAt: "not a date" },
    ];
    expect(doneToday(h, NOW).map((x) => x.id)).toEqual(["3", "1"]);
    expect(doneToday([], NOW)).toEqual([]);
  });

  it("doneToday keeps a screenshot ask's kind, so the window can word it in its own language (review L10)", () => {
    const at = new Date(new Date(NOW).setHours(9, 0, 0, 0)).toISOString();
    expect(doneToday([{ id: "s", kind: "shot", who: "a", what: "asks you for a screenshot", doneAt: at }], NOW)[0].kind).toBe("shot");
  });

  it("windowLabel", () => {
    expect([windowLabel("five_hour", "5h"), windowLabel("seven_day", "All"), windowLabel("weekly_opus", "Opus"), windowLabel("monthly", "30d"), windowLabel("x", "y")]).toEqual(["5h", "week", "week · Opus", "30d", "y"]);
  });

  it("childrenOf: hook subagents, named helpers, and the rest by count", () => {
    const kids = childrenOf(row("p", { children: [{ kind: "subagent", agentId: "a1", type: "Explore", state: "running", source: "hook" }, { kind: "council", sessionKey: "claude/work/h", label: "council", state: "done", source: "lineage" }], childCount: 5 }));
    expect(kids.map((k) => [k.id, k.label, k.state, k.source, k.count])).toEqual([
      ["a1", "Explore", "working", "hook", undefined],
      ["claude/work/h", "council", "done", "lineage", undefined],
      ["claude/work/p#counted", "subagents", "done", "counted", 3],
    ]);
  });

  it("childrenOf: a child session reads its own runtime, not the lineage's running (D4)", () => {
    const seat = (key: string, runtime?: object) => ({ kind: "council", sessionKey: key, label: "seat", state: "running", source: "lineage", ...(runtime ? { runtime } : {}) });
    const kids = childrenOf(
      row("p", {
        children: [
          seat("claude/work/idle", { state: "idle", source: "host", observedAt: 1 }),
          seat("claude/work/asks", { state: "needs-you", source: "host", observedAt: 1 }),
          seat("claude/work/ended"),
          seat("claude/work/unlisted"),
        ],
      }),
      (k) => (k === "claude/work/ended" ? row("ended", { live: false }) : undefined),
    );
    expect(kids.map((k) => [k.id, k.state, k.stateSource ?? null])).toEqual([
      ["claude/work/idle", "idle", "host"],
      ["claude/work/asks", "needs-you", "host"],
      ["claude/work/ended", "done", null],
      ["claude/work/unlisted", "working", null],
    ]);
  });

  it("childrenOf: a hosted Codex child keeps the program as its source", () => {
    const kids = childrenOf(row("p", { children: [{ kind: "council", sessionKey: "codex/work/c1", label: "seat", state: "running", source: "lineage", runtime: { state: "working", source: "program", observedAt: 1 } }] }));
    expect(kids.map((k) => [k.state, k.stateSource ?? null])).toEqual([["working", "program"]]);
  });

  it("a root row carries the state's source, and 'no update in …' only when the host's busy went quiet", () => {
    const now = Date.now();
    const live = row("q", { live: true, mtimeMs: now - 40 * 60_000, runtime: { state: "working", source: "host", observedAt: now - 34 * 60_000, unconfirmed: true } });
    const calm = row("c", { live: true, mtimeMs: now - 5_000, runtime: { state: "working", source: "host", observedAt: now - 5_000 } });
    const d = toV3Data({ ...emptyViewModel(), sessionRows: [live, calm] } as ViewModel, emptyFeeds(), env({ now }));
    const byKey = new Map(d.sessions.map((s) => [s.key, s]));
    expect(byKey.get(sessionKey(live))?.quiet).toBe("no update in 34m");
    expect(byKey.get(sessionKey(live))?.stateSource).toBe("host");
    expect(byKey.get(sessionKey(calm))?.quiet).toBeNull();
  });

  it("nextStep: failing CI, conflict, changes requested, unpushed work, nothing", () => {
    const pr = (o: object) => row("x", { prs: [{ number: 4, url: "u", lifecycle: "OPEN", mergeable: "MERGEABLE", review: "NONE", ci: "SUCCESS", failingChecks: [], ...o }] });
    expect(nextStep(pr({ ci: "FAILURE", failingChecks: ["test"] }), false)?.does).toBe("open-checks");
    expect(nextStep(pr({ mergeable: "CONFLICTING" }), false)?.does).toBe("open-pr");
    expect(nextStep(pr({ review: "CHANGES_REQUESTED" }), false)?.does).toBe("open-pr");
    expect(nextStep(pr({}), false)).toBeNull();
    const git = { toplevel: "/r", branch: "feat", headSha: "a", dirty: false, changed: 0, ahead: 2, behind: 0, upstream: "origin/feat", remote: "git@github.com:o/r.git", worktree: false, cwd: "/r", cwdSource: "hook" as const };
    // Commits without a PR are no next step (owner, 2026-11-27): the Changes window says so instead.
    expect(nextStep(row("y", { git }), false)).toBeNull();
    expect(commitsWithoutPr(row("y", { git }))).toEqual({ ahead: 2, branch: "feat" });
    expect(commitsWithoutPr(row("y", { git: { ...git, ahead: 0 } }))).toBeNull();
    expect(commitsWithoutPr(row("y", { git: { ...git, remote: "git@gitlab.com:o/r.git" } }))).toBeNull();
    expect(commitsWithoutPr(row("y", { git: { ...git, upstream: null } }))).toBeNull();
    expect(nextStep(row("y"), true)?.does).toBe("focus");
  });

  it("hasOpenPr: only an open PR keeps Create PR away", () => {
    const pr = (lifecycle: string) => row("x", { prs: [{ number: 4, url: "u", lifecycle, mergeable: "MERGEABLE", review: "NONE", ci: "SUCCESS", failingChecks: [] }] });
    expect(hasOpenPr(pr("OPEN"))).toBe(true);
    expect(hasOpenPr(pr("MERGED"))).toBe(false);
    expect(hasOpenPr(row("y"))).toBe(false);
  });

  it("decisionFor: the account's live sessions, moved to the least-used other account", () => {
    const vm = vmWith([account("work", { windows: [{ key: "five_hour", label: "5h", utilization: 93, resetsAt: new Date(NOW + 125 * 60_000).toISOString() }] }), account("home", { windows: [{ key: "five_hour", label: "5h", utilization: 10, resetsAt: null }] }), account("lab")], []);
    const d = decisionFor("claude/work", vm, [row("a"), row("b", { live: false }), row("c", { profile: "home" })], NOW)!;
    expect(d).toMatchObject({ account: "work", pctUsed: 93, window: "5h", resetsIn: "2 h 5 min", suggestion: "home" });
    expect(d.sessions.map((s) => [s.key, s.target])).toEqual([["claude/work/a", "home"]]);
    expect(decisionFor("claude/none", vm, [], NOW)).toBeNull();
  });

  it("decisionFor moves only the active sessions — a turn running or work under one — never one waiting for the person, idle or long silent (owner, 2026-12-01)", () => {
    const vm = vmWith([account("MathiasB", { state: "limited", windows: [{ key: "five_hour", label: "5h", utilization: 100, resetsAt: null }] }), account("home", { windows: [{ key: "five_hour", label: "5h", utilization: 10, resetsAt: null }] })], []);
    const rt = (state: "working" | "needs-you" | "idle") => ({ runtime: { state, source: "host" as const, observedAt: NOW } });
    const rows = [
      row("busy", rt("working")),
      row("asks", rt("needs-you")),
      row("idle", rt("idle")),
      row("days", { mtimeMs: NOW - 6 * 86_400_000 }), // no host word, silent for six days
      row("flow", { ...rt("idle"), workflows: [{ runId: "wf_1", name: "arena-round", status: "running", done: 1, total: 4 }] }), // its turn ended, its workflow works
      row("askflow", { ...rt("needs-you"), workflows: [{ runId: "wf_2", name: "review", status: "running", done: 0, total: 2 }] }), // waits on you, its workflow works
      row("ended", { live: false }),
    ].map((r) => ({ ...r, profile: "MathiasB" }));
    const d = decisionFor("claude/MathiasB", vm, rows, NOW)!;
    expect(d.sessions.map((s) => s.key)).toEqual(["claude/MathiasB/busy", "claude/MathiasB/flow", "claude/MathiasB/askflow"]);
    // Every live session still switches along with a live login switch: it is on that login.
    expect(d.alsoOn.map((x) => x.key)).toEqual(["claude/MathiasB/busy", "claude/MathiasB/asks", "claude/MathiasB/idle", "claude/MathiasB/days", "claude/MathiasB/flow", "claude/MathiasB/askflow"]);
    // Nothing active — waiting, idle, silent: nothing to move, so the sheet does not open by itself.
    const idleOnly = decisionFor("claude/MathiasB", vm, rows.filter((r) => ["asks", "idle", "days"].includes(r.sessionId)), NOW)!;
    expect(idleOnly.sessions).toEqual([]);
    // One session picked by name moves whatever its state.
    expect(decisionFor("claude/MathiasB/idle", vm, rows, NOW)!.sessions.map((s) => s.key)).toEqual(["claude/MathiasB/idle"]);
  });

  it("decisionFor says whether the account is near its limit, so the sheet does not call 60 % near", () => {
    const vm = vmWith([account("work", { state: "ready", windows: [{ key: "five_hour", label: "5h", utilization: 60, resetsAt: null }] }), account("near", { state: "near-limit", windows: [{ key: "five_hour", label: "5h", utilization: 97, resetsAt: null }] }), account("home")], []);
    expect(decisionFor("claude/work", vm, [], NOW)?.nearLimit).toBe(false);
    expect(decisionFor("claude/near", vm, [], NOW)?.nearLimit).toBe(true);
  });

  it("decisionFor: one session's sheet still knows every live session on the account a live switch would move", () => {
    const vm = vmWith([account("work", { windows: [{ key: "five_hour", label: "5h", utilization: 93, resetsAt: null }] }), account("home")], []);
    const rows = [row("a", { summary: "Fix wedge" }), row("b", { summary: "Docs" }), row("old", { live: false }), row("desk", { surface: "desktop-app" }), row("c", { profile: "home" })];
    const d = decisionFor("claude/work/a", vm, rows, NOW)!;
    expect(d.sessions.map((s) => s.key)).toEqual(["claude/work/a"]);
    expect(d.alsoOn).toEqual([{ key: "claude/work/a", title: "Fix wedge" }, { key: "claude/work/b", title: "Docs" }]);
  });

  it("decisionFor spreads the sessions: the heaviest one gets the account with the most room", () => {
    const w = (five: number, week: number) => [
      { key: "five_hour", label: "5h", utilization: five, resetsAt: null },
      { key: "seven_day", label: "Week", utilization: week, resetsAt: null },
    ];
    const vm = vmWith([account("work", { windows: w(90, 40) }), account("roomy", { windows: w(0, 10) }), account("mid", { windows: w(30, 20) }), account("tight", { windows: w(5, 85) })], []);
    const ctx = (model: string, pct: number) => ({ model, pct }) as SessionRow["context"];
    const rows = [row("small", { context: ctx("claude-haiku-4", 5) }), row("big", { context: ctx("claude-opus-5-5", 80), childCount: 2 }), row("medium", { context: ctx("claude-sonnet-5-5", 40) })];
    const d = decisionFor("claude/work", vm, rows, NOW)!;
    const to = Object.fromEntries(d.sessions.map((s) => [s.key.split("/")[2], s.target]));
    // "tight" has the freest 5h window but its week is nearly spent: the week counts too.
    // Once "roomy" carries the big session, "mid" has more left for the next ones.
    expect(to).toEqual({ big: "roomy", medium: "mid", small: "mid" });
    expect(d.suggestion).toBe("roomy");
  });

  it("decisionFor puts a second heavy session elsewhere once the emptiest account has taken one", () => {
    const vm = vmWith([account("work", { windows: [{ key: "five_hour", label: "5h", utilization: 90, resetsAt: null }] }), account("a", { windows: [{ key: "five_hour", label: "5h", utilization: 0, resetsAt: null }] }), account("b", { windows: [{ key: "five_hour", label: "5h", utilization: 10, resetsAt: null }] })], []);
    const heavy = { context: { model: "claude-opus-5-5", pct: 70 } as SessionRow["context"] };
    const d = decisionFor("claude/work", vm, [row("x", heavy), row("y", heavy)], NOW)!;
    expect(d.sessions.map((s) => s.target).sort()).toEqual(["a", "b"]);
  });

  it("decisionFor never offers an account the CLI would not use: at or near its limit, signed out, or with a stale reading", () => {
    const w = (five: number, week: number) => [
      { key: "five_hour", label: "5h", utilization: five, resetsAt: null },
      { key: "seven_day", label: "All", utilization: week, resetsAt: null },
    ];
    const vm = vmWith(
      [
        account("work", { state: "near-limit", windows: w(95, 40), liveSessions: 3 }),
        // Idle but used up: its room is 0, yet with no sessions it used to outrank the busy accounts.
        account("full", { state: "limited", windows: w(2, 100) }),
        account("near", { state: "near-limit", windows: w(5, 96) }),
        // Last read hours ago: its 0 % says nothing about now.
        account("old", { windows: w(0, 0), checkedAt: NOW - 8 * 3_600_000 }),
        account("busy", { windows: w(30, 50), liveSessions: 19 }),
      ],
      [],
    );
    const d = decisionFor("claude/work", vm, [row("a"), row("b"), row("c")], NOW)!;
    expect(d.targets.map((t) => t.name)).toEqual(["busy"]);
    expect(d.suggestion).toBe("busy");
    expect(new Set(d.sessions.map((s) => s.target))).toEqual(new Set(["busy"]));
  });

  it("decisionFor heads the sheet with the window that binds: a full week beats an empty 5h", () => {
    const vm = vmWith(
      [
        account("full", {
          state: "limited",
          windows: [
            { key: "five_hour", label: "5h", utilization: 2, resetsAt: new Date(NOW + 3 * 3_600_000).toISOString() },
            { key: "seven_day", label: "All", utilization: 100, resetsAt: new Date(NOW + 8 * 3_600_000).toISOString() },
          ],
        }),
        account("home"),
      ],
      [],
    );
    expect(decisionFor("claude/full", vm, [], NOW)).toMatchObject({ pctUsed: 100, window: "week", resetsIn: "8 h 0 min" });
    // A tie keeps the 5h window.
    const tie = vmWith([account("t", { windows: [{ key: "seven_day", label: "All", utilization: 50, resetsAt: null }, { key: "five_hour", label: "5h", utilization: 50, resetsAt: null }] }), account("home")], []);
    expect(decisionFor("claude/t", tie, [], NOW)?.window).toBe("5h");
  });

  it("startCommand shows the model, thinking and worktree the start will use; your terminal is a new window of it", () => {
    const p = { folder: "/r", gitState: null, worktree: true, tool: "claude" as const, model: "opus", thinking: "high", where: "hosted" as const };
    expect(startCommand(p, "work")).toBe("agent-nexus host start work --provider claude --cwd /r --model opus --effort high --worktree");
    expect(startCommand({ ...p, where: "terminal", worktree: false }, "work")).toBe("agent-nexus run work --provider claude --cwd /r --model opus --effort high --new-window");
  });

  it("startCommand and startChoice: an advisor goes out for a tool whose capability map has it, never for another (4.3)", () => {
    const p = { folder: "/r", gitState: null, worktree: false, tool: "claude" as const, model: "opus", thinking: "high", where: "hosted" as const, advisor: "sonnet" };
    expect(startCommand(p, "work")).toBe("agent-nexus host start work --provider claude --cwd /r --model opus --effort high --advisor sonnet");
    expect(startChoice(p).advisor).toBe("sonnet");
    expect(startChoice({ ...p, advisor: undefined })).not.toHaveProperty("advisor");
    expect(startChoice({ ...p, tool: "codex" })).not.toHaveProperty("advisor");
    expect(startChoice({ ...p, tool: "antigravity" })).not.toHaveProperty("advisor");
  });

  it("initialPlan: a remembered advisor comes back (4.3)", () => {
    expect(initialPlan("/r", { tool: "claude", model: "opus", thinking: "high", where: "terminal", advisor: "sonnet" }).advisor).toBe("sonnet");
    expect(initialPlan("/r", { tool: "claude", model: "opus", thinking: "high", where: "terminal" })).not.toHaveProperty("advisor");
  });

  it("startCommand: with the repository default on, an unticked box starts in the folder (--no-worktree); with it off nothing changes (2.1)", () => {
    const p = { folder: "/r", gitState: null, worktree: false, tool: "claude" as const, model: "", thinking: "", where: "hosted" as const };
    expect(startCommand({ ...p, treeDefault: true }, null)).toBe("agent-nexus host start --provider claude --cwd /r --no-worktree");
    expect(startCommand({ ...p, treeDefault: false }, null)).toBe("agent-nexus host start --provider claude --cwd /r");
    expect(startCommand({ ...p, worktree: true, treeDefault: false }, null)).toBe("agent-nexus host start --provider claude --cwd /r --worktree");
  });

  it("startCommand: a box left at the repository default sends no flag, so the CLI's own placement applies (an existing tree stays the one)", () => {
    const p = { folder: "/r/.worktrees/t", gitState: null, worktree: true, tool: "claude" as const, model: "", thinking: "", where: "hosted" as const };
    expect(startCommand({ ...p, treeDefault: true }, null)).toBe("agent-nexus host start --provider claude --cwd /r/.worktrees/t");
    expect(startCommand({ ...p, worktree: false, treeDefault: false }, null)).toBe("agent-nexus host start --provider claude --cwd /r/.worktrees/t");
  });

  it("startCommand quotes what needs it; without an account the CLI routes; under ask the account is still to be chosen", () => {
    const p = { folder: "/r/my app", gitState: null, worktree: false, tool: "claude" as const, model: "", thinking: "", where: "hosted" as const };
    expect(startCommand(p, "work")).toBe("agent-nexus host start work --provider claude --cwd '/r/my app'");
    expect(startCommand({ ...p, where: "terminal", tool: "codex", folder: "/r" }, null)).toBe("agent-nexus run --provider codex --cwd /r --new-window");
    expect(startCommand({ ...p, where: "terminal", folder: "/r" }, "ask")).toBe("agent-nexus run <account> --provider claude --cwd /r --new-window");
  });

  it("startKey: a folder in a worktree or a subfolder is remembered under its main repository", () => {
    const git = (toplevel: string, repoRoot: string) => ({ toplevel, branch: "b", headSha: null, dirty: false, changed: 0, ahead: null, behind: null, upstream: null, remote: null, worktree: toplevel !== repoRoot, repoRoot, cwd: toplevel, cwdSource: "hook" as const });
    const rows = [row("w", { cwd: "/r/app.worktrees/claude-1", git: git("/r/app.worktrees/claude-1", "/r/app") }), row("m", { cwd: "/r/app/sub", git: git("/r/app", "/r/app") })];
    expect(startKey("/r/app.worktrees/claude-1", rows)).toBe("/r/app");
    expect(startKey("/r/app.worktrees/claude-1/pkg", rows)).toBe("/r/app");
    expect(startKey("/r/app", rows)).toBe("/r/app");
    expect(startKey("/r/app2", rows)).toBe("/r/app2");
    expect(startKey("/elsewhere", rows)).toBe("/elsewhere");
  });
});

describe("start dialog defaults (audit)", () => {
  it("the folder a new session opens on is the newest session's, whatever order the rows come in; home without one", () => {
    const rows = [row("old", { cwd: "/r/old", mtimeMs: NOW - 5_000 }), row("none", { cwd: undefined, mtimeMs: NOW }), row("new", { cwd: "/r/new", mtimeMs: NOW - 1_000 })];
    expect(lastStartFolder(rows, "/Users/me")).toBe("/r/new");
    expect(lastStartFolder([], "/Users/me")).toBe("/Users/me");
    expect(lastStartFolder([], null)).toBe("~");
  });

  it("before `host list` has answered, hosting is not reported as missing", () => {
    expect(toV3Data(vmWith([account("work")], []), emptyFeeds(), env()).newSession.facts.hosting).toBe("persistent");
  });

  it("a disabled account is never the one a start is shown to run on; with none left the box says so", () => {
    const agy = account("MatneX", { tool: "antigravity", disabled: true });
    const vm = vmWith([account("off", { isDefault: true, disabled: true }), account("work"), agy], []);
    expect(toV3Data(vm, emptyFeeds(), env()).newSession.facts.account.name).toBe("work");
    const draft = { ...env().plan, tool: "antigravity" as const, model: "", thinking: "" };
    const facts = toV3Data(vm, emptyFeeds(), env({ draft })).newSession.facts;
    expect(facts.account.name).toBe("—");
    expect(facts.account.reason).toBe("no Antigravity account to start on");
    expect(facts.noAccount).toBe(true);
    expect(toV3Data(vm, emptyFeeds(), env()).newSession.facts.noAccount).toBeUndefined();
  });

  it("a session on Fable shows Fable checked in the model popover", () => {
    const vm = vmWith([account("work")], [row("f", { context: { model: "claude-fable-5-2" } as SessionRow["context"] })]);
    const m = toV3Data(vm, emptyFeeds(), env()).models!("claude/work/f");
    expect(m?.models.map((x) => x.id)).toContain("fable");
    expect(m?.current).toBe("fable");
  });
});

describe("start dialog routing", () => {
  it("takes the account and reasons from `dir --json`, the default account until it is read", () => {
    const vm = vmWith([account("work", { isDefault: true }), account("side")], []);
    const before = toV3Data(vm, emptyFeeds(), env()).newSession.facts.account;
    expect([before.name, before.why]).toEqual(["work", []]);
    const after = toV3Data(vm, emptyFeeds(), env({ route: { profile: "claude/side", why: ["folder rule ~/r → side", "side has the most room"] } })).newSession.facts.account;
    expect([after.name, after.reason, after.why]).toEqual(["side", "folder rule ~/r → side", ["folder rule ~/r → side", "side has the most room"]]);
    expect(toV3Data(vm, emptyFeeds(), env({ route: { profile: "claude/work", why: [], blocked: "no account may start here" } })).newSession.facts.account.reason).toBe("no account may start here");
    const unknown = toV3Data(vm, emptyFeeds(), env({ route: { profile: "claude/gone", why: ["gone has room"] } })).newSession.facts.account;
    expect([unknown.name, unknown.why]).toEqual(["work", []]);
  });

  it("under strategy ask the candidates come through in the CLI's order, accounts of other tools and unknown names left out", () => {
    const vm = vmWith([account("work", { isDefault: true }), account("side"), account("cx", { tool: "codex" })], []);
    const facts = toV3Data(vm, emptyFeeds(), env({ route: { profile: "claude/work", why: ["Strategy ask"], ask: ["side", "gone", "work", "cx"] } })).newSession.facts;
    expect(facts.ask?.map((a) => a.name)).toEqual(["side", "work"]);
    expect(facts.command).not.toMatch(/\bwork\b/);
    expect(toV3Data(vm, emptyFeeds(), env({ route: { profile: "claude/work", why: [] } })).newSession.facts.ask).toBeUndefined();
    expect(toV3Data(vm, emptyFeeds(), env({ route: { profile: "claude/work", why: [], ask: ["work"] } })).newSession.facts.ask).toBeUndefined();
  });

  it("the dialog follows the live plan: another tool shows that tool's routed account, its limits and its command", () => {
    const vm = vmWith([account("work", { isDefault: true }), account("cx", { tool: "codex", isDefault: true }), account("cy", { tool: "codex" })], []);
    const plan = env().plan;
    const draft = { ...plan, tool: "codex" as const, model: "", thinking: "medium", where: "terminal" as const };
    const facts = toV3Data(vm, emptyFeeds(), env({ plan, draft, route: { profile: "codex/cy", why: ["folder rule ~/r → cy"], for: { tool: "codex", folder: "/r/app" } } })).newSession.facts;
    expect(facts.account.name).toBe("cy");
    expect(facts.account.limits.tool).toBe("codex");
    expect(facts.command).toBe("agent-nexus run --provider codex --cwd /r/app --effort medium --new-window");
    // A route read for another tool or folder is not this plan's: the tool's default stands in.
    const stale = toV3Data(vm, emptyFeeds(), env({ plan, draft, route: { profile: "claude/work", why: ["x"], for: { tool: "claude", folder: "/r/app" } } })).newSession.facts;
    expect([stale.account.name, stale.account.why]).toEqual(["cx", []]);
  });

  it("an account chosen in the dialog is the one shown and the one in the command", () => {
    const vm = vmWith([account("work", { isDefault: true }), account("side", { color: "pink" })], []);
    const draft = { ...env().plan, account: "side" };
    const facts = toV3Data(vm, emptyFeeds(), env({ draft, route: { profile: "claude/work", why: ["work has room"], for: { tool: "claude", folder: "/r/app" } } })).newSession.facts;
    expect([facts.account.name, facts.account.color, facts.account.chosen, facts.account.why]).toEqual(["side", "pink", true, []]);
    expect(facts.command).toMatch(/^agent-nexus host start side /);
    expect(facts.accounts.claude.map((a) => a.name)).toEqual(["work", "side"]);
  });

  it("the dialog offers recent folders, newest first, and the models of each tool", () => {
    const vm = vmWith([account("work")], [row("a", { cwd: "/r/one", mtimeMs: NOW - 10 }), row("b", { cwd: "/r/two", mtimeMs: NOW - 5 }), row("c", { cwd: "/r/one", mtimeMs: NOW - 1 })]);
    const facts = toV3Data(vm, emptyFeeds(), env()).newSession.facts;
    expect(facts.folders).toEqual(["/r/one", "/r/two"]);
    expect(facts.models.claude.map((m) => m.id)).toEqual(["fable", "opus", "sonnet", "haiku"]);
    expect(facts.models.antigravity).toEqual([]);
  });

  it("Start in … names the terminal the start opens: the one set in Settings, Terminal for Warp (it cannot run a command)", () => {
    const vm = vmWith([account("work")], []);
    const targets = (terminal: string | null) => ({ ...emptyFeeds(), openTargets: { default: null, perRepo: {}, lastUsed: null, targets: [], terminal, terminals: [{ id: "terminal", name: "Terminal", installed: true }, { id: "iterm", name: "iTerm2", installed: true }, { id: "warp", name: "Warp", installed: true }] } });
    expect(toV3Data(vm, targets("iterm"), env()).newSession.facts.terminalApp).toBe("iTerm2");
    expect(toV3Data(vm, targets("warp"), env()).newSession.facts.terminalApp).toBe("Terminal");
    expect(toV3Data(vm, targets(null), env()).newSession.facts.terminalApp).toBe("Terminal.app");
    expect(toV3Data(vm, emptyFeeds(), env()).newSession.facts.terminalApp).toBe("Terminal.app");
  });

  it("a chat started from a session's link keeps that session's Claude account; otherwise it starts as a new chat does", () => {
    const accounts = [account("work", { isDefault: true }), account("side"), account("off", { disabled: true }), account("cx", { tool: "codex" })];
    const route = { profile: "claude/work", why: [] };
    expect(chatStartFrom({ provider: "claude", profile: "side" }, route, accounts)).toEqual({ profile: "side" });
    expect(chatStartFrom({ provider: "claude", profile: "off" }, route, accounts)).toEqual({ profile: "work" });
    expect(chatStartFrom({ provider: "claude", profile: "gone" }, route, accounts)).toEqual({ profile: "work" });
    expect(chatStartFrom({ provider: "codex", profile: "cx" }, route, accounts)).toEqual({ profile: "work" });
  });

  it("a new chat never takes a route read for another tool", () => {
    const accounts = [account("work", { isDefault: true }), account("cx", { tool: "codex" })];
    expect(chatStart({ profile: "codex/cx", why: [] }, accounts)).toEqual({ profile: "work" });
    expect(chatStart({ profile: "codex/cx", why: [], ask: ["cx", "cy"] }, accounts)).toEqual({ profile: "work" });
  });

  it("a new chat under strategy ask asks instead of taking the fallback; otherwise the routed, then the default account", () => {
    const accounts = [account("work", { isDefault: true }), account("side"), account("cx", { tool: "codex" })];
    expect(chatStart({ profile: "claude/work", why: [], ask: ["side", "work"] }, accounts)).toEqual({ ask: [{ name: "side", color: accounts[1].color }, { name: "work", color: accounts[0].color }] });
    expect(chatStart({ profile: "claude/side", why: [] }, accounts)).toEqual({ profile: "side" });
    expect(chatStart({ profile: "claude/side", why: [], ask: ["side", "cx"] }, accounts)).toEqual({ profile: "side" });
    expect(chatStart(null, accounts)).toEqual({ profile: "work" });
    expect(chatStart(null, [])).toBeNull();
  });
});

describe("worktreeOf", () => {
  it("names a subagent's worktree from its hook record, and only that", () => {
    const r = row("p", { children: [{ kind: "subagent", agentId: "a1", cwd: "/r/.claude/worktrees/agent-a1" }, { kind: "subagent", agentId: "a2", cwd: "/r" }, { kind: "helper", sessionKey: "k" }] });
    const of = worktreeOf(r);
    expect([of("a1"), of("a2"), of("nope")]).toEqual(["agent-a1", null, null]);
    expect(worktreeOf(undefined)("a1")).toBeNull();
  });

  it("model choices: Claude's aliases with the running one checked; Codex only its reasoning levels", () => {
    const rows = [row("a", { context: { pct: 1, model: "claude-opus-4-7", effort: "high" } as never }), row("c", { provider: "codex" as never })];
    const d = toV3Data(vmWith([], rows), emptyFeeds(), env({ chats: new Set(["claude/work/a"]) }));
    const a = d.models!("claude/work/a")!;
    expect(a.models.map((m) => m.id)).toEqual(["fable", "opus", "sonnet", "haiku"]);
    expect([a.current, a.currentThinking]).toEqual(["opus", "high"]);
    expect(a.thinkingWhy).toMatch(/chat starts/);
    const c = d.models!("codex/work/c")!;
    expect(c.models).toEqual([]);
    expect(c.thinking).toEqual(["minimal", "low", "medium", "high"]);
    expect(d.models!("nope")).toBeNull();
  });

  it("Open-in: the agent apps are the installed desktop apps of a tool", () => {
    const vm = { ...emptyViewModel(NOW), surfaces: [
      { id: "claude-desktop", tool: "claude", name: "Claude Desktop", kind: "desktop", detected: true },
      { id: "codex-desktop", tool: "codex", name: "Codex", kind: "desktop", detected: false },
      { id: "codex-ide", tool: "codex", name: "Codex IDE", kind: "desktop", detected: true },
    ] as never };
    expect(toV3Data(vm, emptyFeeds(), env()).openIn.agentApps).toEqual([{ id: "claude-desktop", label: "Claude Desktop", tool: "claude" }]);
  });
});

describe("project (D7)", () => {
  const git = (toplevel: string, worktree: boolean, branch: string) => ({ toplevel, repoRoot: "/code/shop", branch, headSha: "a", dirty: false, changed: 0, ahead: 0, behind: 0, upstream: null, remote: null, worktree, cwd: toplevel, cwdSource: "hook" as const });

  it("three worktree layouts with one repoRoot are one project; a session without git is its folder", () => {
    const rows = [
      row("main", { git: git("/code/shop", false, "main") }),
      row("sib", { git: git("/code/shop-wt/feature", true, "feature") }),
      row("cl", { git: git("/code/shop/.claude/worktrees/x", true, "x") }),
      row("plain", { cwd: "/tmp/scratch", git: null }),
    ];
    const t = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env()).table;
    expect(t.map((s) => [s.key, s.project])).toEqual([
      ["claude/work/main", "shop"],
      ["claude/work/sib", "shop"],
      ["claude/work/cl", "shop"],
      ["claude/work/plain", "scratch"],
    ]);
    expect(t.map((s) => s.worktree)).toEqual([
      { id: "/code/shop", branch: "main", linked: false },
      { id: "/code/shop-wt/feature", branch: "feature", linked: true },
      { id: "/code/shop/.claude/worktrees/x", branch: "x", linked: true },
      null,
    ]);
  });

  it("two repositories with the same folder name are two projects with distinct labels (D7)", () => {
    const g = (root: string) => ({ ...git(root, false, "main"), repoRoot: root });
    const rows = [row("w", { git: g("/work/api") }), row("p", { git: g("/personal/api") }), row("w2", { git: { ...g("/work/api-wt/x"), repoRoot: "/work/api", worktree: true } }), row("o", { git: g("/code/shop") })];
    const t = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env()).table;
    expect(t.map((s) => [s.key, s.project, s.projectRoot])).toEqual([
      ["claude/work/w", "work/api", "/work/api"],
      ["claude/work/p", "personal/api", "/personal/api"],
      ["claude/work/w2", "work/api", "/work/api"],
      ["claude/work/o", "shop", "/code/shop"],
    ]);
  });

  it("a stored project (sessions --json `project`) names the row as the person named it; several stay unassigned; none is derived as before (projects 1.3)", () => {
    const g = (root: string) => ({ ...git(root, false, "main"), repoRoot: root });
    const rows = [
      row("s", { git: g("/work/api"), project: { id: "p-1a2b3c4d", name: "Shop", member: "/work/api" } }),
      row("a", { git: g("/work/javascript"), project: { ambiguous: [{ id: "p-1", name: "Apps" }, { id: "p-2", name: "Packages" }] } }),
      row("d", { git: g("/personal/api") }),
    ];
    const t = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env()).table;
    expect(t.map((x) => [x.key, x.project, x.projectRoot])).toEqual([
      ["claude/work/s", "Shop", "/work/api"],
      ["claude/work/a", null, "/work/javascript"],
      ["claude/work/d", "api", "/personal/api"],
    ]);
  });

  it("an older CLI without repoRoot: the toplevel, no path guessing", () => {
    const { repoRoot: _, ...old } = git("/code/shop-wt/feature", true, "feature");
    const t = toV3Data(vmWith([account("work")], [row("a", { git: old })]), emptyFeeds(), env()).table;
    expect(t[0].project).toBe("feature");
  });
});

describe("the child tree (Phases 2 and 3)", () => {
  // A council of three seats on two accounts, a hook subagent in a worktree, and one seat with its own subagent.
  const seat = (account: string, id: string, runtime?: object) => ({ kind: "council", sessionKey: `claude/${account}/${id}`, label: `seat ${id}`, state: "running", source: "lineage", ...(runtime ? { runtime } : {}) });
  const council = () => {
    const root = row("root", {
      children: [
        seat("work", "s1", { state: "working", source: "host", observedAt: NOW }),
        seat("side", "s2", { state: "needs-you", source: "host", observedAt: NOW }),
        seat("work", "s3", { state: "idle", source: "host", observedAt: NOW }),
        { kind: "subagent", agentId: "a1", type: "Explore", state: "running", source: "hook", cwd: "/r/.claude/worktrees/agent-a1" },
      ],
    });
    const s1 = row("s1", { parent: "claude/work/root", children: [{ kind: "subagent", agentId: "deep", type: "general-purpose", state: "running", source: "hook" }] });
    const s2 = row("s2", { profile: "side", parent: "claude/work/root" });
    const s3 = row("s3", { parent: "claude/work/root" });
    return [root, s1, s2, s3];
  };
  const accounts = [account("work", { color: "teal" }), account("side", { color: "pink", state: "near-limit" })];

  it("a session child names its tool and account; a subagent its type and worktree (2.1)", () => {
    const d = toV3Data(vmWith(accounts, council()), emptyFeeds(), env());
    expect(d.sessions.map((s) => s.key)).toEqual(["claude/work/root"]);
    const kids = d.sessions[0].children;
    expect(kids.map((k) => [k.id, k.tool, k.account?.name, k.account?.color])).toEqual([
      ["claude/work/s1", "claude", "work", "teal"],
      ["claude/side/s2", "claude", "side", "pink"],
      ["claude/work/s3", "claude", "work", "teal"],
      ["a1", "claude", "work", "teal"],
    ]);
    expect(kids[1].account?.nearLimit).toBe(true);
    expect(kids[3].label).toBe("Explore");
    expect(kids[3].worktree).toBe("agent-a1");
    expect(kids[0].worktree ?? null).toBeNull();
  });

  it("nests to any depth from each child session's own row, root → seat → subagent (3.1)", () => {
    const d = toV3Data(vmWith(accounts, council()), emptyFeeds(), env());
    const s1 = d.sessions[0].children[0];
    expect(s1.children?.map((c) => [c.id, c.kind, c.label, c.state])).toEqual([["deep", "subagent", "general-purpose", "working"]]);
    expect(d.sessions[0].children[2].children ?? []).toEqual([]);
  });

  it("a cycle in the input yields a finite tree, never a loop (3.1)", () => {
    const a = row("a", { children: [{ kind: "helper", sessionKey: "claude/work/b", source: "lineage" }] });
    const b = row("b", { parent: "claude/work/a", children: [{ kind: "helper", sessionKey: "claude/work/a", source: "lineage" }] });
    const byKey = new Map([a, b].map((r) => [sessionKey(r), r]));
    const kids = childrenOf(a, (k) => byKey.get(k));
    expect(kids.map((k) => k.id)).toEqual(["claude/work/b"]);
    // The edge back to an ancestor is not drawn: the ancestor is already above.
    expect(kids[0].children ?? []).toEqual([]);
  });

  it("a Needs-you item on a seat rolls up to the root and the seat (3.3)", () => {
    const feeds: V3Feeds = { ...emptyFeeds(), needs: { items: [{ id: "n", kind: "approval", subject: "claude/work/s3", who: "seat s3", what: "approve", verb: "Approve", since: new Date(NOW).toISOString(), version: "1" }], away: null, history: [] } as V3Feeds["needs"] };
    const d = toV3Data(vmWith(accounts, council()), feeds, env());
    expect(d.sessions[0].needsYou).toBe(true);
    expect(d.sessions[0].children.map((c) => !!c.needsYou)).toEqual([false, false, true, false]);
  });

  it("an unconfirmed busy child says how long it has been quiet (D3 on a child)", () => {
    const root = row("q", { children: [seat("work", "slow", { state: "working", source: "host", observedAt: NOW - 34 * 60_000, unconfirmed: true })] });
    const d = toV3Data(vmWith(accounts, [root]), emptyFeeds(), env());
    expect(d.sessions[0].children[0].quiet).toBe("no update in 34m");
  });
});

describe("what the app can type into decides the CI and blocker labels", () => {
  const PR = { number: 9, url: "https://github.com/o/r/pull/9", lifecycle: "OPEN", mergeable: "MERGEABLE", review: "NONE", ci: "FAILURE", failingChecks: ["lint"] };
  const git = { toplevel: "/r", branch: "feat", headSha: "a", dirty: false, changed: 0, ahead: 1, behind: 0, upstream: "origin/feat", remote: "git@github.com:o/r.git", worktree: false, cwd: "/r", cwdSource: "hook" as const };
  const withPr = row("a1", { prs: [PR], git });
  const ciItem = { id: "ci", kind: "ci" as const, subject: "o/r#9", who: "w", what: "CI failing on #9", detail: "lint", verb: "Focus terminal", since: "", version: "a:ci" };
  const hosted = { mode: "persistent" as const, hosted: [{ key: "claude/work/a1", provider: "claude", account: "work", sessionId: "a1", cwd: "/r", startedAt: "", alive: true, parked: false }] };

  it("a CI item reads Fix for a hosted or chat session, Open checks elsewhere", () => {
    const needs = { items: [{ ...ciItem, session: "claude/work/a1" }], away: null, history: [] };
    expect(toV3Data(vmWith([], [withPr]), { ...emptyFeeds(), needs, host: hosted }, env()).needs[0].verb).toBe("Fix");
    expect(toV3Data(vmWith([], [withPr]), { ...emptyFeeds(), needs }, env({ chats: new Set(["claude/work/a1"]) })).needs[0].verb).toBe("Fix");
    expect(toV3Data(vmWith([], [withPr]), { ...emptyFeeds(), needs }, env()).needs[0].verb).toBe("Open checks");
  });

  it("the CI label reads the session the item names, never another session on the PR; a conflict opens the PR", () => {
    const other = { ...ciItem, session: "claude/work/b2" };
    // a1 is hosted and on the PR, but the item names b2, which the app cannot type into.
    expect(toV3Data(vmWith([], [withPr]), { ...emptyFeeds(), needs: { items: [other], away: null, history: [] }, host: hosted }, env()).needs[0].verb).toBe("Open checks");
    expect(toV3Data(vmWith([], [withPr]), { ...emptyFeeds(), needs: { items: [ciItem], away: null, history: [] }, host: hosted }, env()).needs[0].verb).toBe("Open checks");
    const conflict = { ...ciItem, what: "#9 has a merge conflict", session: "claude/work/b2", ci: { state: "conflict" as const, checks: [] } };
    expect(toV3Data(vmWith([], [withPr]), { ...emptyFeeds(), needs: { items: [conflict], away: null, history: [] } }, env()).needs[0].verb).toBe("Open PR");
  });

  it("the blocker reads Send to agent where the app can type, Copy prompt elsewhere; its prompt names no check", () => {
    expect(toV3Data(vmWith([], [withPr]), { ...emptyFeeds(), host: hosted }, env()).next("claude/work/a1")?.action).toBe("Send to agent");
    expect(toV3Data(vmWith([], [withPr]), emptyFeeds(), env()).next("claude/work/a1")?.action).toBe("Copy prompt");
    expect(nextStep(withPr, false)?.prompt).toBe("CI is failing on PR #9 (https://github.com/o/r/pull/9/checks). Find the cause and fix it.");
  });
});

describe("Focus terminal, model and thinking are offered only where they work (7.6)", () => {
  const ask = (subject: string) => ({ items: [{ id: "q", kind: "question" as const, subject, who: "w", what: "asks you", verb: "Focus terminal", since: "", version: "1" }], away: null, history: [] });
  const host = (key: string, provider = "claude") => ({ mode: "persistent" as const, hosted: [{ key, provider, account: "work", sessionId: key.split("/")[2], cwd: "/r", startedAt: "", alive: true, parked: false }] });

  it("the needs-you step focuses a Claude terminal; never a hosted session, a Codex one, or with the switch off", () => {
    const claude = row("a1");
    expect(toV3Data(vmWith([], [claude]), { ...emptyFeeds(), needs: ask("claude/work/a1") }, env()).next("claude/work/a1")?.action).toBe("Focus terminal");
    expect(toV3Data(vmWith([], [claude]), { ...emptyFeeds(), needs: ask("claude/work/a1"), host: host("claude/work/a1") }, env()).next("claude/work/a1")).toBeNull();
    expect(toV3Data(vmWith([], [claude]), { ...emptyFeeds(), needs: ask("claude/work/a1") }, env({ focusTerminal: false })).next("claude/work/a1")).toBeNull();
    const codex = row("c1", { provider: "codex" });
    expect(toV3Data(vmWith([], [codex]), { ...emptyFeeds(), needs: ask("codex/work/c1") }, env()).next("codex/work/c1")).toBeNull();
  });

  it("the Needs verb Focus terminal reads Open session where focusing does not work: switch off, or a Codex session", () => {
    const verb = (rows: SessionRow[], subject: string, e = env()) => toV3Data(vmWith([], rows), { ...emptyFeeds(), needs: ask(subject) }, e).needs[0].verb;
    expect(verb([row("a1")], "claude/work/a1")).toBe("Focus terminal");
    expect(verb([row("a1")], "claude/work/a1", env({ focusTerminal: false }))).toBe("Open session");
    expect(verb([row("c1", { provider: "codex" })], "codex/work/c1")).toBe("Open session");
  });

  it("a hosted Codex session locks model and thinking with the reason; a hosted Claude session does not", () => {
    const codex = row("c1", { provider: "codex" });
    const bar = toV3Data(vmWith([], [codex]), { ...emptyFeeds(), host: host("codex/work/c1", "codex") }, env()).bar("codex/work/c1");
    expect(bar?.hosted).toBe(true);
    expect(bar?.respawnWhy).toMatch(/Codex/);
    const claude = row("a1");
    expect(toV3Data(vmWith([], [claude]), { ...emptyFeeds(), host: host("claude/work/a1") }, env()).bar("claude/work/a1")?.respawnWhy).toBeUndefined();
  });

  it("the Codex lock reason is shown in the chosen language", () => {
    setLangForTests("de");
    try {
      const bar = toV3Data(vmWith([], [row("c1", { provider: "codex" })]), { ...emptyFeeds(), host: host("codex/work/c1", "codex") }, env()).bar("codex/work/c1");
      expect(bar?.respawnWhy).toMatch(/Codex/);
      expect(bar?.respawnWhy).not.toMatch(/keeps the model|start a new session/);
    } finally {
      setLangForTests("en");
    }
  });

  it("the session's browser (3.4): the public leg with its account and origin count reaches the bar; without one, no field", () => {
    const bar = (r: SessionRow) => toV3Data(vmWith([], [r]), emptyFeeds(), env()).bar("claude/work/a1");
    expect(bar(row("a1", { browserLeg: "public", browserOrigins: 3 }))?.browser).toEqual({ leg: "public", account: "work", origins: 3 });
    expect(bar(row("a1", { browserLeg: "public", browserOrigins: null }))?.browser).toEqual({ leg: "public", account: "work", origins: null });
    expect(bar(row("a1", { browserLeg: "public", browserOrigins: 3, browserGate: "advisory" }))?.browser).toEqual({ leg: "public", account: "work", origins: 3, gate: "advisory" });
    expect(bar(row("a1", { browserLeg: "public", browserOrigins: 3, browserGate: "recorded" }))?.browser?.gate).toBe("recorded");
    expect(bar(row("a1", { browserLeg: "public", browserOrigins: 3, browserGate: "bogus" as never }))?.browser).toEqual({ leg: "public", account: "work", origins: 3 });
    expect(bar(row("a1"))?.browser).toBeUndefined();
    expect(bar(row("a1", { browserLeg: "signed-in" as never }))?.browser).toBeUndefined();
  });

  it("a Codex session in the chat locks model and thinking too: nothing in its popover could change", () => {
    const codex = row("c1", { provider: "codex" });
    const chats = new Set(["codex/work/c1"]);
    const inChat = toV3Data(vmWith([], [codex]), emptyFeeds(), env({ chats })).bar("codex/work/c1");
    expect(inChat?.hosted).toBe(true);
    expect(inChat?.respawnWhy).toMatch(/Codex/);
    // Hosted and in the chat at once: still locked.
    expect(toV3Data(vmWith([], [codex]), { ...emptyFeeds(), host: host("codex/work/c1", "codex") }, env({ chats })).bar("codex/work/c1")?.respawnWhy).toMatch(/Codex/);
    // A Claude chat keeps its model choices.
    expect(toV3Data(vmWith([], [row("a1")]), emptyFeeds(), env({ chats: new Set(["claude/work/a1"]) })).bar("claude/work/a1")?.respawnWhy).toBeUndefined();
  });

  it("the bar names the session's repository, keyed like the CLI's per-repo Open default", () => {
    const git = { toplevel: "/r/app.worktrees/x", branch: "b", headSha: null, dirty: false, changed: 0, ahead: null, behind: null, upstream: null, remote: null, worktree: true, repoRoot: "/r/app", cwd: "/r/app.worktrees/x", cwdSource: "hook" as const };
    const d = toV3Data(vmWith([], [row("g1", { git }), row("n1")]), emptyFeeds(), env());
    expect(d.bar("claude/work/g1")?.repo).toBe("/r/app");
    expect(d.bar("claude/work/n1")?.repo ?? null).toBeNull();
  });
});

describe("the New-session dialog shows the folder's git state (spec §8.1)", () => {
  const git = (over: Partial<NonNullable<SessionRow["git"]>> = {}) => ({ toplevel: "/r/app", branch: "main", headSha: "a", dirty: false, changed: 0, ahead: 0, behind: 0, upstream: null, remote: null, worktree: false, cwd: "/r/app", cwdSource: "hook" as const, ...over });
  const gitState = (rows: SessionRow[], folder = "/r/app") => toV3Data(vmWith([], rows), emptyFeeds(), env({ draft: { ...env().plan, folder } })).newSession.facts.gitState;

  it("branch · clean, or branch · N changed, from the newest session read in that folder", () => {
    expect(gitState([row("a", { git: git() })])).toBe("main · clean");
    expect(gitState([row("old", { mtimeMs: NOW - 9e6, git: git({ branch: "old" }) }), row("new", { git: git({ branch: "feat/x", dirty: true, changed: 3 }) })])).toBe("feat/x · 3 changed");
    expect(gitState([row("d", { git: git({ branch: null }) })])).toBe("detached · clean");
  });

  it("a folder no session was read in, or one outside git, shows nothing rather than a guess", () => {
    expect(gitState([row("a", { git: git() })], "/elsewhere")).toBeNull();
    expect(gitState([row("a", { git: null })])).toBeNull();
  });
});

describe("the New session prefill", () => {
  it("first start in a project: hosted by Agent Nexus (owner, 2026-11-26), nothing claimed as remembered", () => {
    const p = initialPlan("/r", null);
    expect(p.where).toBe("hosted");
    expect(p.remembered).toBeFalsy();
    expect(p.folder).toBe("/r");
  });

  it("first start without tmux: your terminal (host start refuses there)", () => {
    expect(initialPlan("/r", null, "ephemeral").where).toBe("terminal");
  });

  it("a remembered hosted start without tmux falls back to your terminal (host start refuses there)", () => {
    const p = initialPlan("/r", { tool: "claude", model: "opus", thinking: "high", where: "hosted" }, "ephemeral");
    expect(p.where).toBe("terminal");
    expect(p.model).toBe("opus");
  });

  it("a project started in before: its last tool, model, thinking and place", () => {
    const p = initialPlan("/r", { tool: "codex", model: "gpt-5", thinking: "low", where: "hosted" });
    expect([p.tool, p.model, p.thinking, p.where, p.remembered]).toEqual(["codex", "gpt-5", "low", "hosted", true]);
    expect(p.worktree).toBe(false);
  });
});

describe("only a PR that is still open is the session's PR (audit 1)", () => {
  const pr = (number: number, lifecycle: string, ci = "FAILURE") => ({ number, url: `https://github.com/o/r/pull/${number}`, lifecycle, mergeable: "MERGEABLE", review: "NONE", ci, failingChecks: ["lint"] });
  const git = { toplevel: "/r", branch: "feat", headSha: "a", dirty: false, changed: 0, ahead: 2, behind: 0, upstream: "origin/feat", remote: "git@github.com:o/r.git", worktree: false, cwd: "/r", cwdSource: "hook" as const };

  it("a merged or closed PR with a failed CI is not the row's PR, does not put it under Needs you, and offers no Create PR", () => {
    for (const lifecycle of ["MERGED", "CLOSED"]) {
      const r = row("a1", { prs: [pr(7, lifecycle)], git });
      const d = toV3Data(vmWith([], [r]), emptyFeeds(), env());
      expect(d.sessions[0].pr).toBeNull();
      expect(statusGroup(d.sessions[0])).not.toBe("Needs you");
      expect(d.table[0].pr).toBeNull();
      expect(inStatus(d.table[0], "needs", NOW)).toBe(false);
      expect(d.palette.some((p) => p.id.startsWith("pr:"))).toBe(false);
      // A PR already made from this head: no new one is offered.
      expect(nextStep(r, false)).toBeNull();
      expect(commitsWithoutPr(r)).toBeNull();
      expect(d.withoutPr?.("claude/work/a1")).toBeNull();
      // Summary still names it, with its lifecycle.
      expect(d.summary("claude/work/a1")?.pr?.lifecycle).toBe(lifecycle);
    }
  });

  it("an open or draft PR behind a merged one is the row's PR and carries its lifecycle", () => {
    const r = row("a1", { prs: [pr(7, "MERGED", "SUCCESS"), pr(8, "OPEN")], git });
    const d = toV3Data(vmWith([], [r]), emptyFeeds(), env());
    expect(d.sessions[0].pr).toMatchObject({ number: 8, ci: "FAILURE", lifecycle: "OPEN" });
    expect(d.table[0].pr).toMatchObject({ number: 8, lifecycle: "OPEN" });
    expect(nextStep(r, false)?.does).toBe("open-checks");
    expect(d.summary("claude/work/a1")?.pr?.number).toBe(8);
    const draft = toV3Data(vmWith([], [row("a1", { prs: [pr(9, "DRAFT", "SUCCESS")], git })]), emptyFeeds(), env());
    expect(draft.sessions[0].pr).toMatchObject({ number: 9, lifecycle: "DRAFT" });
  });
});

describe("why a row has no branch (audit 2)", () => {
  const git = { toplevel: "/r", branch: null, headSha: "a", dirty: false, changed: 0, ahead: null, behind: null, upstream: null, remote: null, worktree: true, cwd: "/r", cwdSource: "hook" as const };
  it("a detached checkout, no repository, or not read yet (a hosted session without a transcript)", () => {
    const hosted = { mode: "persistent" as const, hosted: [{ key: "claude/work/h1", provider: "claude", account: "work", sessionId: "h1", cwd: "/r", startedAt: "", alive: true, parked: false }] };
    const d = toV3Data(vmWith([], [row("d1", { git }), row("n1", { git: null }), row("b1", { git: { ...git, branch: "feat" } })]), { ...emptyFeeds(), host: hosted }, env());
    const by = new Map(d.sessions.map((s) => [s.key, s]));
    expect(by.get("claude/work/d1")?.noBranch).toBe("detached");
    expect(by.get("claude/work/n1")?.noBranch).toBe("none");
    expect(by.get("claude/work/b1")?.noBranch).toBeUndefined();
    expect(by.get("claude/work/h1")?.noBranch).toBeUndefined();
  });
});

describe("Create PR is not offered on the branch a PR would go into (audit 5)", () => {
  const git = (branch: string, upstream: string, defaultBranch?: string | null) => ({ toplevel: "/r", branch, headSha: "a", dirty: false, changed: 0, ahead: 2, behind: 0, upstream, remote: "git@github.com:o/r.git", worktree: false, cwd: "/r", cwdSource: "hook" as const, ...(defaultBranch === undefined ? {} : { defaultBranch }) });
  it("on the default branch tracking itself nothing is offered; a feature branch or another tracked base still is", () => {
    expect(commitsWithoutPr(row("a", { git: git("main", "origin/main") }))).toBeNull();
    expect(commitsWithoutPr(row("a", { git: git("master", "origin/master", null) }))).toBeNull();
    expect(commitsWithoutPr(row("a", { git: git("develop", "origin/develop", "develop") }))).toBeNull();
    // The CLI names another default: main is then an ordinary branch whose PR goes into trunk.
    expect(commitsWithoutPr(row("a", { git: git("main", "origin/main", "trunk") }))).toEqual({ ahead: 2, branch: "main" });
    expect(commitsWithoutPr(row("a", { git: git("feat", "origin/feat") }))).toEqual({ ahead: 2, branch: "feat" });
    // A local branch tracking main under another name: its PR goes into main.
    expect(commitsWithoutPr(row("a", { git: git("fix", "origin/main") }))).toEqual({ ahead: 2, branch: "fix" });
    // The window reads it per session.
    const d = toV3Data(vmWith([], [row("a", { git: git("feat", "origin/feat") })]), emptyFeeds(), env());
    expect(d.withoutPr?.("claude/work/a")).toEqual({ ahead: 2, branch: "feat" });
    expect(d.next("claude/work/a")).toBeNull();
    expect(d.summary("claude/work/a")?.next).toBeNull();
  });
});

describe("a session stopped at its limit does not wait in its terminal (audit 10)", () => {
  const item = (kind: string) => ({ items: [{ id: kind, kind, subject: "claude/work/a1", who: "w", what: "x", verb: kind === "limit" ? "Decide" : "Focus terminal", since: "", version: "1" }], away: null, history: [] });
  it("only a question or an approval makes the next step Focus terminal", () => {
    const d = (kind: string) => toV3Data(vmWith([], [row("a1")]), { ...emptyFeeds(), needs: item(kind) as never }, env());
    expect(d("question").next("claude/work/a1")?.action).toBe("Focus terminal");
    expect(d("approval").next("claude/work/a1")?.action).toBe("Focus terminal");
    expect(d("limit").next("claude/work/a1")).toBeNull();
    expect(d("limit").summary("claude/work/a1")?.next).toBeNull();
  });
});

describe("Earlier today lists each item once (audit 78)", () => {
  it("an item resolved several times shows once, at its latest time", () => {
    const at = (h: number, m = 0) => new Date(new Date(NOW).setHours(h, m, 0, 0)).toISOString();
    const h = [
      { id: "a", kind: "question", who: "w", what: "x", doneAt: at(9) },
      { id: "b", kind: "question", who: "w", what: "y", doneAt: at(10) },
      { id: "a", kind: "question", who: "w", what: "x again", doneAt: at(11) },
      { id: "a", kind: "question", who: "w", what: "x", doneAt: at(10, 30) },
    ];
    expect(doneToday(h, NOW).map((x) => [x.id, x.what])).toEqual([["a", "x again"], ["b", "y"]]);
  });
});

describe("sessions Agent Nexus started come back after a restart (road-to-sessions-that-come-back, step 1)", () => {
  const launch = (id: string, over: Record<string, unknown> = {}) => ({ id, lastAliveAt: new Date(NOW - 5 * 60_000).toISOString(), ...over });
  it("a paused launch is in `paused` with what it says, not in the active list", () => {
    const rows = [row("live"), row("p", { live: false, mtimeMs: NOW - 20 * 3600_000, status: "paused", origin: "as-chat", launch: launch("p") })];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    expect(d.paused?.map((s) => s.key)).toEqual(["claude/work/p"]);
    expect(d.paused?.[0]?.paused).toMatchObject({ status: "paused", launchId: "p", note: "Paused · not running" });
    expect(d.sessions.map((s) => s.key)).toEqual(["claude/work/live"]);
  });
  it("each status says what happened; an uncertain pause and a failed resume say so", () => {
    const rows = [
      row("i", { live: false, status: "interrupted", launch: launch("i") }),
      row("f", { live: false, status: "failed", launch: launch("f", { failReason: "spawn-failed" }) }),
      row("u", { live: false, status: "unknown", launch: launch("u") }),
      row("m", { live: false, status: "paused", launch: launch("m", { uncertain: true }) }),
      row("r", { live: false, status: "paused", launch: launch("r", { resumeError: "folder is gone" }) }),
    ];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    const note = (id: string) => d.paused?.find((s) => s.key === `claude/work/${id}`)?.paused?.note;
    expect(note("i")).toBe("Interrupted before it saved");
    expect(note("f")).toBe("Didn't start");
    expect(note("u")).toBe("Can't tell if it is running");
    expect(note("m")).toBe("Paused · may still be running");
    expect(note("r")).toBe("Resume failed");
    expect(d.paused?.find((s) => s.key === "claude/work/r")?.paused?.error).toBe("folder is gone");
  });
  it("a dismissed launch, a user-closed one and a running one are not paused; they list like any session", () => {
    const rows = [
      row("d", { live: false, status: "paused", launch: launch("d", { dismissedAt: new Date(NOW).toISOString() }) }),
      row("e", { live: false, mtimeMs: NOW - 3600_000, status: "ended", launch: launch("e", { closedReason: "user" }) }),
      row("l", { live: true, status: "live", launch: launch("l") }),
    ];
    const d = toV3Data(vmWith([account("work")], rows), emptyFeeds(), env());
    expect(d.paused ?? []).toEqual([]);
    expect(d.sessions.map((s) => s.key).sort()).toEqual(["claude/work/d", "claude/work/e", "claude/work/l"]);
  });
});

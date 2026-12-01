import { describe, it, expect } from "vitest";
import {
  activeByAccount,
  accountFromProfile,
  withStoredUsage,
  accountIdFromMember,
  activityFromEntries,
  agentConfigFromStatus,
  authFromStatus,
  bindingsFromMappings,
  checksFromDoctor,
  colorFor,
  deriveAttention,
  desktopForeign,
  deriveReadiness,
  guardFromStatus,
  launchersFromRows,
  loginInUse,
  noticeFromNotification,
  poolMembership,
  poolsFromRows,
  protectionFromRow,
  readinessFromDoctor,
  sessionFromRow,
  surfacesFromApps,
  toolFromEntry,
} from "./build.js";
import { nextInPools, SESSION_STATE_LABEL } from "./rules.js";
import type { AuthStatusRow } from "../ipc.js";
import type { ProfileRow, SessionRow, UsageSnapshot } from "../transforms.js";

const NOW = Date.parse("2026-10-28T10:00:00Z");
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

const row = (over: Partial<ProfileRow> = {}): ProfileRow => ({
  provider: "claude",
  name: "work",
  identity: "a@b.example",
  label: "Work",
  active: true,
  liveSessions: 2,
  ...over,
});

const usage = (utils: (number | null)[], capturedAt = NOW - 2 * MIN): UsageSnapshot => ({
  windows: utils.map((u, i) => ({ key: `w${i}`, label: i ? "Week" : "5h", utilization: u, resetsAt: iso(NOW + 78 * MIN) })),
  routines: null,
  capturedAt: iso(capturedAt),
});

describe("agent-config root", () => {
  it("carries the root the CLI names, null for the shared one, and nothing from an older CLI", () => {
    expect(accountFromProfile(row({ agentConfigRoot: "/h/claude/work/agent-config" }), null).agentConfigRoot).toBe("/h/claude/work/agent-config");
    expect(accountFromProfile(row({ agentConfigRoot: null }), null).agentConfigRoot).toBeNull();
    expect("agentConfigRoot" in accountFromProfile(row(), null)).toBe(false);
    // A stored login of another account (no rebind): the account keeps its own identity and says so.
    const borrowed = accountFromProfile(row({ identity: "own@x.test", runsAs: "other@x.test" }), null);
    expect(borrowed.identity).toBe("own@x.test");
    expect(borrowed.runsAs).toBe("other@x.test");
    expect("runsAs" in accountFromProfile(row(), null)).toBe(false);
  });
});

describe("routines", () => {
  it("an account carries the readout's routines, and none when the readout has none", () => {
    expect(accountFromProfile(row(), { ...usage([20]), routines: { used: 2, limit: 15 } }).routines).toEqual({ used: 2, limit: 15 });
    expect(accountFromProfile(row(), usage([20])).routines).toBeNull();
    expect(accountFromProfile(row(), null).routines).toBeNull();
  });

  it("a newer stored readout moves the routines with the bars", () => {
    const a = accountFromProfile(row(), { ...usage([20], NOW - 30 * MIN), routines: { used: 1, limit: 15 } });
    const [b] = withStoredUsage([a], new Map([["claude/work", { ...usage([30], NOW - MIN), routines: { used: 4, limit: 15 } }]]));
    expect(b.routines).toEqual({ used: 4, limit: 15 });
    const [c] = withStoredUsage([a], new Map([["claude/work", usage([30], NOW - MIN)]]));
    expect(c.routines).toBeNull();
  });
});

describe("withStoredUsage", () => {
  it("a newer stored readout moves windows, state and age; everything else stays", () => {
    const a = accountFromProfile(row(), usage([20], NOW - 30 * MIN), { auth: null });
    const [b] = withStoredUsage([a], new Map([["claude/work", usage([100], NOW - MIN)]]));
    expect(b.windows[0].utilization).toBe(100);
    expect(b.state).toBe("limited");
    expect(b.checkedAt).toBe(NOW - MIN);
    expect({ ...b, windows: a.windows, state: a.state, checkedAt: a.checkedAt }).toEqual(a);
  });

  it("an older or equal readout never rolls the bars back, and an unchanged list is the same list", () => {
    const a = accountFromProfile(row(), usage([60], NOW - 5 * MIN));
    const list = [a];
    expect(withStoredUsage(list, new Map([["claude/work", usage([10], NOW - 9 * MIN)]]))).toBe(list);
    expect(withStoredUsage(list, new Map([["claude/work", usage([10], NOW - 5 * MIN)]]))).toBe(list);
    expect(withStoredUsage(list, new Map())).toBe(list);
  });

  it("an account without a readout yet takes the first one", () => {
    const a = accountFromProfile(row({ provider: "codex", name: "c" }), null);
    const [b] = withStoredUsage([a], new Map([["codex/c", usage([30])]]));
    expect(b.windows[0].utilization).toBe(30);
    expect(b.checkedAt).toBe(NOW - 2 * MIN);
  });
});

describe("accountFromProfile", () => {
  it("maps the CLI row and keeps unreported fields null, never 0", () => {
    const a = accountFromProfile(row(), null);
    expect(a.id).toBe("claude:work");
    expect(a.isDefault).toBe(true);
    expect(a.windows).toEqual([]);
    expect(a.checkedAt).toBeNull();
    expect(a.resetCredits).toBeNull();
    expect(a.plan).toBeNull();
    expect(a.protection).toBeNull();
    expect(a.auth).toBeNull();
    expect(a.state).toBe("ready");
  });

  it("derives near-limit and limited from the binding window against the threshold", () => {
    expect(accountFromProfile(row(), usage([42, 61])).state).toBe("ready");
    expect(accountFromProfile(row(), usage([94, 70])).state).toBe("near-limit");
    expect(accountFromProfile(row(), usage([100, 77])).state).toBe("limited");
    expect(accountFromProfile(row(), usage([70, 20]), { protection: { enabled: true, thresholdPct: 80 } }).state).toBe("near-limit");
  });

  it("carries capture time and unknown windows through", () => {
    const a = accountFromProfile(row(), usage([null, 30]));
    expect(a.checkedAt).toBe(NOW - 2 * MIN);
    expect(a.windows[0].utilization).toBeNull();
  });

  it("gives an account a stable colour", () => {
    expect(colorFor("claude:work")).toBe(colorFor("claude:work"));
    expect(accountFromProfile(row(), null).color).toBe(colorFor("claude:work"));
  });
});

describe("sessionFromRow", () => {
  const s = (over: Partial<SessionRow> = {}): SessionRow => ({
    provider: "claude",
    profile: "work",
    sessionId: "7f3c2a91-4b1e",
    projectDir: "/Users/x/.claude/projects/-Users-x-dev-agent-config",
    cwd: "/Users/x/dev/agent-config",
    mtimeMs: NOW - 10_000,
    live: true,
    ...over,
  });

  it("carries the prompt-cache state through unchanged, null when the CLI sent none", () => {
    const cache = { state: "cold" as const, ttl: "1h" as const, lastResponseAt: iso(NOW - 2 * 60 * MIN), expiresAt: iso(NOW - 60 * MIN), resendTokens: 182_000, source: "transcript" as const };
    expect(sessionFromRow(s({ cache }), NOW).cache).toEqual(cache);
    expect(sessionFromRow(s(), NOW).cache).toBeNull();
  });

  it("takes the branch from the CLI's git facts; no repo or an older CLI gives null", () => {
    const git = { toplevel: "/r", branch: "feat/x", headSha: "abc1234", dirty: true, changed: 3, ahead: 1, behind: 0, upstream: "origin/feat/x", remote: null, worktree: true, cwd: "/r", cwdSource: "hook" as const };
    expect(sessionFromRow(s({ git }), NOW).branch).toBe("feat/x");
    expect(sessionFromRow(s({ git: null }), NOW).branch).toBeNull();
    expect(sessionFromRow(s(), NOW).branch).toBeNull();
  });

  it("carries the live source and an armed switch (target as an account id)", () => {
    const armed = sessionFromRow(s({ liveSource: "registry", armed: { target: "side", createdAt: iso(NOW), expiresAt: iso(NOW + 30 * MIN) } }), NOW);
    expect(armed.liveSource).toBe("registry");
    expect(armed.armedSwitch).toEqual({ target: "claude:side", expiresAt: NOW + 30 * MIN });
    const plain = sessionFromRow(s({ liveSource: "cwd" }), NOW);
    expect(plain.liveSource).toBe("cwd");
    expect(plain.armedSwitch).toBeNull();
  });

  it("maps a fresh live session to working, a quiet one to idle, a dead one to done", () => {
    expect(sessionFromRow(s(), NOW).state).toBe("working");
    expect(sessionFromRow(s({ mtimeMs: NOW - 5 * MIN }), NOW).state).toBe("idle");
    expect(sessionFromRow(s({ live: false }), NOW).state).toBe("done");
  });

  it("takes the engine's runtime over its own file-time rule, and names the source", () => {
    // Fresh transcript but the host says the turn ended: idle, not working.
    const ended = sessionFromRow(s({ runtime: { state: "idle", source: "host", observedAt: NOW - 2_000 } }), NOW);
    expect(ended.state).toBe("idle");
    expect(ended.stateSource).toBe("host");
    // Quiet transcript inside a long tool call: working.
    const long = sessionFromRow(s({ mtimeMs: NOW - 5 * MIN, runtime: { state: "working", source: "host", observedAt: NOW - 6 * MIN } }), NOW);
    expect(long.state).toBe("working");
    expect(long.quietSince).toBeNull();
    const quiet = sessionFromRow(s({ mtimeMs: NOW - 40 * MIN, runtime: { state: "working", source: "host", observedAt: NOW - 34 * MIN, unconfirmed: true } }), NOW);
    expect(quiet.quietSince).toBe(NOW - 34 * MIN);
    // An older engine without the field keeps the window's own rule.
    expect(sessionFromRow(s(), NOW).stateSource).toBe("transcript");
    // A runtime on a row that is not live never revives it.
    expect(sessionFromRow(s({ live: false, runtime: { state: "working", source: "host", observedAt: NOW } }), NOW).state).toBe("done");
  });

  it("a live session waiting on a prompt needs you; a dead one is done", () => {
    expect(sessionFromRow(s({ waiting: true }), NOW).state).toBe("needs-you");
    expect(sessionFromRow(s({ waiting: true, live: false }), NOW).state).toBe("done");
  });

  it("a Desktop session written lately that no process proves is 'recently active', never working or live", () => {
    const recent = sessionFromRow(s({ surface: "desktop-app", live: false, recentlyActive: true }), NOW);
    expect(recent.state).toBe("recent");
    expect(recent.stateSource).toBeNull();
    expect(SESSION_STATE_LABEL.recent).toBe("Recently active");
    // A process that proves it keeps the live states.
    expect(sessionFromRow(s({ surface: "desktop-app" }), NOW).state).toBe("working");
    expect(sessionFromRow(s({ surface: "desktop-app", live: false }), NOW).state).toBe("done");
  });

  it("marks a session started in Claude Desktop as such", () => {
    expect(sessionFromRow(s({ surface: "desktop-app" }), NOW).surface).toBe("desktop-app");
    expect(sessionFromRow(s(), NOW).surface).toBeNull();
  });

  it("keeps ids, project and unknown context", () => {
    const v = sessionFromRow(s({ summary: "Edge filter" }), NOW);
    expect(v.id).toBe("claude:7f3c2a91-4b1e");
    expect(v.accountId).toBe("claude:work");
    expect(v.project).toBe("agent-config");
    expect(v.title).toBe("Edge filter");
    expect(v.contextPct).toBeNull();
    expect(v.why).toEqual([]);
  });

  it("never turns the encoded project dir into a folder when the cwd is unknown", () => {
    // What the CLI really sends: the encoded transcript dir name. `-` stands for
    // every non-alphanumeric, so it cannot be decoded back into a path — a start
    // in it ran `run … --cwd -Users-x-dev-agent-config`.
    const v = sessionFromRow(s({ cwd: null, summary: null, projectDir: "-Users-x-dev-agent-config" }), NOW);
    expect(v.cwd).toBeNull();
    expect(v.project).toBe("Unknown folder");
    expect(v.title).toBe("Session 7f3c2a91");
  });
});

describe("deriveAttention", () => {
  const tools = [
    toolFromEntry({ id: "agent-config", present: true, version: "18.1.0", path: null, healthy: true, hint: "" }, "18.2.0"),
    toolFromEntry({ id: "codex", present: true, version: "0.98.0", path: null, healthy: true, hint: "" }, "0.99.1"),
    toolFromEntry({ id: "rtk", present: true, version: "0.9.4", path: null, healthy: true, hint: "" }, "0.9.4"),
  ];

  it("raises near-limit for fresh readouts and one update item", () => {
    const near = accountFromProfile(row({ name: "side", liveSessions: 1 }), usage([94]));
    const fine = accountFromProfile(row(), usage([20]));
    const items = deriveAttention([near, fine], tools, NOW - 6 * MIN, NOW);
    expect(items.map((i) => i.kind)).toEqual(["near-limit", "update"]);
    expect(items[0].title).toBe("side is at 94 % of its 5h window");
    expect(items[0].detail).toBe("Resets in 1h 18m.");
    expect(items[1].title).toBe("agent-config 18.2.0 is out");
    expect(items[1].detail).toBe("You have 18.1.0. Codex CLI has an update too. Running sessions are not touched.");
  });

  it("asks for a decision only when there is one: a running session and another account to go to", () => {
    const fine = accountFromProfile(row(), usage([20]));
    const idle = accountFromProfile(row({ name: "side", liveSessions: 0 }), usage([94]));
    expect(deriveAttention([idle, fine], [], null, NOW)).toEqual([]);
    const alone = accountFromProfile(row({ name: "side", liveSessions: 1 }), usage([94]));
    const off = accountFromProfile(row({ disabled: true }), usage([20]));
    expect(deriveAttention([alone, off], [], null, NOW)).toEqual([]);
  });

  it("Decide appears only for an account with an active session; live but idle ones do not count (owner, 2026-12-01)", () => {
    const near = accountFromProfile(row({ name: "MathiasB", liveSessions: 7 }), usage([100]));
    const fine = accountFromProfile(row(), usage([20]));
    expect(deriveAttention([near, fine], [], null, NOW, new Map())).toEqual([]);
    expect(deriveAttention([near, fine], [], null, NOW, new Map([[near.id, 1]])).map((x) => x.accountId)).toEqual([near.id]);
    // Without the session list, the live count stands in (older callers).
    expect(deriveAttention([near, fine], [], null, NOW).map((x) => x.accountId)).toEqual([near.id]);
  });

  it("activeByAccount counts a running turn and work running under an ended or waiting one — never a waiting, idle or ended session", () => {
    const r = (id: string, profile: string, over: Partial<SessionRow> = {}): SessionRow => ({ provider: "claude", profile, sessionId: id, projectDir: "-r", cwd: "/r", mtimeMs: NOW - 3_600_000, live: true, summary: null, ...over });
    const rt = (state: "working" | "needs-you" | "idle") => ({ runtime: { state, source: "host" as const, observedAt: NOW } });
    const rows = [
      r("a1", "a", rt("working")),
      r("a2", "a", rt("needs-you")),
      r("a3", "a", rt("idle")),
      r("b1", "b", { ...rt("idle"), workflows: [{ runId: "wf_1", status: "running" }] }),
      r("b2", "b", { ...rt("idle"), workflows: [{ runId: "wf_2", status: "completed" }] }),
      r("c1", "c", { ...rt("idle"), children: [{ kind: "agent", agentId: "x", state: "running" }] }),
      r("d1", "d", { live: false }),
      r("e1", "e", { ...rt("needs-you"), workflows: [{ runId: "wf_3", status: "running" }] }),
    ];
    expect([...activeByAccount(rows, NOW)]).toEqual([["claude:a", 1], ["claude:b", 1], ["claude:c", 1], ["claude:e", 1]]);
  });

  it("raises nothing for an account whose protection is off (no warning for it)", () => {
    const fine = accountFromProfile(row(), usage([20]));
    const near = accountFromProfile(row({ name: "side", liveSessions: 1 }), usage([99]), { protection: { enabled: false, thresholdPct: 90 } });
    expect(deriveAttention([near, fine], [], null, NOW)).toEqual([]);
  });

  it("stays quiet on stale usage and on unchecked tools", () => {
    const stale = accountFromProfile(row(), usage([99], NOW - 30 * MIN));
    expect(deriveAttention([stale], tools, null, NOW)).toEqual([]);
  });
});

describe("agentConfigFromStatus", () => {
  it("maps each discovery state and unknown", () => {
    expect(agentConfigFromStatus(null, null, null).status).toBe("unknown");
    expect(agentConfigFromStatus({ status: "notInstalled" }, null, NOW).status).toBe("not-installed");
    expect(agentConfigFromStatus({ status: "notRunning" }, null, NOW).status).toBe("not-running");
    expect(agentConfigFromStatus({ status: "wedged", pid: 7, port: 1 }, null, NOW)).toMatchObject({ status: "wedged", pid: 7 });
    expect(agentConfigFromStatus({ status: "live", port: 47821, pid: 9, version: "18.1.0" }, "18.2.0", NOW)).toMatchObject({
      status: "live",
      port: 47821,
      version: "18.1.0",
      latest: "18.2.0",
    });
  });
});

describe("noticeFromNotification / deriveReadiness", () => {
  it("marks notices newer than the read marker as unread", () => {
    const n = { id: "1", ts: NOW, kind: "warning" as const, title: "t", message: "m" };
    expect(noticeFromNotification(n, NOW - 1)).toMatchObject({ unread: true, tone: "warn", detail: "m" });
    expect(noticeFromNotification(n, NOW).unread).toBe(false);
  });
  it("walks the readiness states", () => {
    expect(deriveReadiness(false, false, false)).toBe("starting");
    expect(deriveReadiness(true, false, true)).toBe("needs-action");
    expect(deriveReadiness(true, true, true)).toBe("degraded");
    expect(deriveReadiness(true, true, false)).toBe("ready");
  });
});

describe("protection and auth on an account", () => {
  const authRow = (over: Partial<AuthStatusRow> = {}): AuthStatusRow => ({
    provider: "claude",
    name: "work",
    state: "connected",
    expiresAt: iso(NOW + 5 * 24 * 60 * MIN),
    lastRefreshAt: iso(NOW - 60 * MIN),
    keptFreshBy: "claude (refreshes the login when it runs)",
    detail: "",
    ...over,
  });

  it("takes the meter threshold from protection, else the CLI default 98", () => {
    expect(accountFromProfile(row(), null).threshold).toBe(98);
    const a = accountFromProfile(row(), usage([85]), { protection: { enabled: false, thresholdPct: 90 } });
    expect(a.threshold).toBe(90);
    expect(a.protection).toEqual({ enabled: false, thresholdPct: 90 });
    expect(a.state).toBe("near-limit");
  });

  it("maps auth-status times and keeps what the store does not say unknown", () => {
    const h = authFromStatus(authRow({ lastRefreshAt: null, detail: "" }), NOW);
    expect(h).toMatchObject({ state: "connected", expiresAt: NOW + 5 * 24 * 60 * MIN, lastRefreshAt: null, checkedAt: NOW });
    expect(h.method).toBeNull();
    expect(h.autoRefresh).toBeNull();
    expect(h.keptFreshBy).toBe("claude (refreshes the login when it runs)");
    expect(h.reason).toBeUndefined();
  });

  it("derives signed-out only from sign-in-needed — expiring and unknown never demote", () => {
    const at = (state: AuthStatusRow["state"]) => accountFromProfile(row(), usage([20]), { auth: authFromStatus(authRow({ state }), NOW) }).state;
    expect(at("sign-in-needed")).toBe("signed-out");
    expect(at("expiring")).toBe("ready");
    expect(at("unknown")).toBe("ready");
    expect(accountFromProfile(row(), usage([100]), { auth: authFromStatus(authRow({ state: "sign-in-needed" }), NOW) }).state).toBe("signed-out");
  });

  it("a lent account (its login serves another profile through a lease) never demotes to signed-out, and keeps the restore line", () => {
    const h = authFromStatus(authRow({ state: "lent", ending: "lent", lentTo: "p", detail: "Lent to p — `agent-nexus rebind --restore --profile p` ends it" }), NOW);
    expect(h.state).toBe("unknown");
    expect(h.reason).toMatch(/rebind --restore --profile p/);
    expect(accountFromProfile(row(), usage([20]), { auth: h }).state).toBe("ready");
  });

  it("raises a sign-in attention item for a signed-out account", () => {
    const a = accountFromProfile(row(), null, { auth: authFromStatus(authRow({ state: "sign-in-needed", detail: "Login ended." }), NOW) });
    const [item] = deriveAttention([a], [], null, NOW);
    expect(item).toMatchObject({ kind: "signed-out", title: "Claude · work needs a new sign-in", accountId: "claude:work", detail: "Login ended.", at: NOW });
  });

  it("never asks a disabled account to sign in", () => {
    const signedOut = { auth: authFromStatus(authRow({ state: "sign-in-needed" }), NOW) };
    const off = accountFromProfile(row({ disabled: true }), null, signedOut);
    expect(deriveAttention([off], [], null, NOW)).toEqual([]);
    const on = accountFromProfile(row({ name: "side" }), null, signedOut);
    expect(deriveAttention([off, on], [], null, NOW).map((i) => i.accountId)).toEqual(["claude:side"]);
  });

  it("counts the stored login only where its CLI is switched on", () => {
    const status = (cli: boolean) => ({ cli, ui: true, installed: true, binaryPath: null });
    const ps = { claude: status(true), codex: status(true), antigravity: status(false) };
    expect(loginInUse({ provider: "antigravity" }, ps)).toBe(false);
    expect(loginInUse({ provider: "claude" }, ps)).toBe(true);
    // An unreadable provider status hides nothing.
    expect(loginInUse({ provider: "antigravity" }, null)).toBe(true);
  });

  it("drops the login of a disabled account even with its CLI on, so no row says sign-in needed", () => {
    const status = (cli: boolean) => ({ cli, ui: true, installed: true, binaryPath: null });
    const ps = { claude: status(true), codex: status(true), antigravity: status(true) };
    expect(loginInUse({ provider: "antigravity", disabled: true }, ps)).toBe(false);
    expect(loginInUse({ provider: "antigravity", disabled: false }, ps)).toBe(true);
  });
});

describe("pools and folder rules", () => {
  const pools = poolsFromRows([
    { id: "work", name: "Work", members: ["claude/work", "claude/side", "nonsense"], createdAt: "x", rules: ["/a (claude)"] },
    { id: "solo", name: "Solo", members: ["codex/w"], createdAt: "x", rules: [] },
  ]);

  it("turns CLI member keys into account ids and drops unparseable ones", () => {
    expect(accountIdFromMember("claude/work")).toBe("claude:work");
    expect(accountIdFromMember("pool-id")).toBeNull();
    expect(accountIdFromMember(null)).toBeNull();
    expect(pools[0]).toEqual({ id: "work", label: "Work", accountIds: ["claude:work", "claude:side"], rules: ["/a (claude)"] });
    expect(poolMembership(pools).get("claude:side")).toEqual(["work"]);
  });

  it("feeds Next in <pool> from the CLI-shaped pools", () => {
    const accounts = [
      accountFromProfile(row({ name: "work" }), usage([60])),
      accountFromProfile(row({ name: "side", active: false }), usage([10])),
    ];
    expect([...nextInPools(accounts, "claude", pools, NOW).entries()]).toEqual([["claude:side", "Work"]]);
  });

  it("maps directory mappings to folder bindings with an account or a pool target", () => {
    const b = bindingsFromMappings([
      { path: "/x/repo", provider: "claude", target: "work" },
      { path: "/x/repo", provider: "codex", target: "pool:solo" },
    ]);
    expect(b[0]).toEqual({
      id: "claude:/x/repo",
      match: { kind: "folder", value: "/x/repo" },
      tool: "claude",
      target: { kind: "account", accountId: "claude:work" },
      enabled: true,
      hits: null,
    });
    expect(b[1].target).toEqual({ kind: "pool", pool: "solo" });
    expect(b[1].id).not.toBe(b[0].id);
  });
});

describe("activity, health and guard", () => {
  it("orders activity newest first, maps kinds, and drops undated entries", () => {
    const ev = activityFromEntries([
      { at: iso(NOW - 2 * MIN), kind: "redeem", target: "codex/w", action: "redeemed", reason: "user ran reset", ok: true },
      { at: "garbage", kind: "switch", target: null, action: "x", reason: "", ok: true },
      { at: iso(NOW - MIN), kind: "pool", target: "work", action: "created", reason: "", ok: false },
    ]);
    expect(ev.map((e) => e.kind)).toEqual(["pool", "reset"]);
    expect(ev[0]).toMatchObject({ text: "work: created", ok: false });
    expect(ev[0].accountId).toBeUndefined();
    expect(ev[0].detail).toBeUndefined();
    expect(ev[1]).toMatchObject({ accountId: "codex:w", detail: "user ran reset", at: NOW - 2 * MIN });
  });

  it("maps doctor checks and readiness onto the design's vocabulary", () => {
    const checks = checksFromDoctor({
      readiness: "attention",
      platform: "darwin",
      checks: [
        { id: "a", status: "error", title: "A", detail: "d", fix: "do x" },
        { id: "b", status: "info", title: "B", detail: "" },
      ],
    });
    expect(checks.map((c) => c.state)).toEqual(["fail", "info"]);
    expect(checks[0].fix).toBe("do x");
    expect(readinessFromDoctor("ready")).toBe("ready");
    expect(readinessFromDoctor("attention")).toBe("degraded");
    expect(readinessFromDoctor("blocked")).toBe("needs-action");
  });

  it("lets doctor worsen readiness but never improve it", () => {
    expect(deriveReadiness(true, true, false, "blocked")).toBe("needs-action");
    expect(deriveReadiness(true, true, false, "attention")).toBe("degraded");
    expect(deriveReadiness(true, true, true, "ready")).toBe("degraded");
    expect(deriveReadiness(true, false, false, "ready")).toBe("needs-action");
    expect(deriveReadiness(false, true, false, "blocked")).toBe("starting");
  });

  it("keeps the guard policy unknown when not read", () => {
    expect(guardFromStatus(null)).toEqual({ policy: null, loaded: [] });
    expect(guardFromStatus({ policy: "warn", loaded: [{ provider: "claude", name: "work", sessions: 2 }] })).toEqual({
      policy: "warn",
      loaded: [{ accountId: "claude:work", sessions: 2 }],
    });
  });
});

describe("desktopForeign", () => {
  it("names the other accounts a profile's own Desktop window is signed in with", () => {
    const m = desktopForeign([
      { profile: null, dir: "/app", accounts: [{ accountUuid: "a", profile: "side" }], mismatch: false },
      { profile: "work", dir: "/w", accounts: [{ accountUuid: "b", profile: "work" }, { accountUuid: "c", profile: "side" }, { accountUuid: "d", profile: null }], mismatch: true },
      { profile: "side", dir: "/s", accounts: [{ accountUuid: "c", profile: "side" }], mismatch: false },
    ]);
    expect([...m.entries()]).toEqual([["claude:work", ["side", "an account without a profile"]]]);
  });
});


describe("bindingsFromMappings — paused", () => {
  it("a paused rule is a switched-off binding; an older CLI without the field stays on", async () => {
    const { bindingsFromMappings } = await import("./build.js");
    const [paused, plain] = bindingsFromMappings([
      { path: "/a", provider: "claude", target: "work", paused: true },
      { path: "/b", provider: "claude", target: "work" },
    ]);
    expect(paused.enabled).toBe(false);
    expect(plain.enabled).toBe(true);
  });
});

describe("desktop apps", () => {
  it("maps launchers to account ids and keeps a deleted bundle visible as such", () => {
    expect(
      launchersFromRows([
        { app: "claude-desktop", provider: "claude", profile: "work", path: "/a.app", exists: true },
        { app: "codex-desktop", provider: "codex", profile: "w", path: "/b.app", exists: false },
      ]),
    ).toEqual([
      { appId: "claude-desktop", accountId: "claude:work", exists: true },
      { appId: "codex-desktop", accountId: "codex:w", exists: false },
    ]);
  });

  it("offers settings copy only where the CLI says it knows the layout", () => {
    const [claude, codex] = surfacesFromApps([
      { id: "claude-desktop", displayName: "Claude Desktop", provider: "claude", strategy: "user-data-dir", installed: true, copiesSettings: true },
      { id: "codex-desktop", displayName: "Codex", provider: "codex", strategy: "env+user-data-dir", installed: true },
    ]);
    expect(claude.copiesSettings).toBe(true);
    expect(codex.copiesSettings).toBe(false);
  });
});

describe("protectionFromRow", () => {
  it("keeps what Claude Code does at the limit (hostWaits); an older CLI without it reads null", () => {
    expect(protectionFromRow({ profile: "claude/a", enabled: true, thresholdPct: 98, hostWaits: "default" })).toEqual({ enabled: true, thresholdPct: 98, hostWaits: "default" });
    expect(protectionFromRow({ profile: "codex/b", enabled: false, thresholdPct: 90 })).toEqual({ enabled: false, thresholdPct: 90, hostWaits: null });
  });
});

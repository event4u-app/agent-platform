import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { Store, storeFile, STORE_SCHEMA_VERSION } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import {
  bindSession,
  chatLiveness,
  classifyStart,
  deriveStatus,
  dismissLaunch,
  findLaunch,
  gatherLiveness,
  launchJson,
  readLaunches,
  readLaunchesFrom,
  reconcileLaunches,
  recordResumeError,
  refreshLaunch,
  terminalLiveness,
  undismissLaunch,
  writeLaunch,
  UNKNOWN_GIVE_UP_MS,
  type LaunchBase,
  type LaunchRecord,
  type LivenessDeps,
} from "../src/launches.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const HERE = path.dirname(fileURLToPath(import.meta.url));
/** The bridge and run tests start a fake `claude`: a script with a shebang, which Windows cannot spawn. */
const skipFake = skip || (process.platform === "win32" ? "the fake agent is a script with a shebang" : false);
const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-launch-")));
const T0 = Date.UTC(2026, 10, 20, 10, 0, 0);
const iso = (ms: number) => new Date(ms).toISOString();
const UUID = "4b0e6a52-1f7d-4d3c-9a10-6c2e8b5f7a01";

function rec(over: Partial<LaunchRecord> = {}): LaunchRecord {
  return {
    id: UUID,
    provider: "claude",
    account: "work",
    sessionId: UUID,
    origin: "as-chat",
    cwd: "/w",
    mode: null,
    model: null,
    startedAt: iso(T0),
    pid: 111,
    childPid: 222,
    firstPromptAt: null,
    lastAliveAt: iso(T0),
    endedAt: null,
    closedReason: null,
    failReason: null,
    resumeError: null,
    resumeErrorAt: null,
    dismissedAt: null,
    projectId: null,
    projectRevision: null,
    reach: ["/w"],
    ...over,
  };
}

// --- derived status -------------------------------------------------------------------------

test("deriveStatus: live, paused, interrupted, failed, hidden, and a user close reads as ended", () => {
  const now = T0 + 60_000;
  const boot = T0 - 3_600_000;
  const d = (r: LaunchRecord, liveness: "live" | "dead" | "unknown", transcript: boolean) => deriveStatus(r, { liveness, transcript }, now, boot);
  assert.deepEqual(d(rec(), "live", true), { status: "live" });
  assert.deepEqual(d(rec(), "dead", true), { status: "paused" });
  assert.deepEqual(d(rec({ firstPromptAt: iso(T0) }), "dead", false), { status: "interrupted" });
  assert.deepEqual(d(rec({ failReason: "spawn-failed" }), "dead", false), { status: "failed" });
  assert.deepEqual(d(rec(), "dead", false), { status: null }, "an idle chat never typed into is not shown, and never failed");
  assert.deepEqual(d(rec(), "unknown", true), { status: "unknown" });
  assert.deepEqual(d(rec({ closedReason: "user", endedAt: iso(T0) }), "dead", true), { status: "ended" }, "closed on purpose: done, not paused");
  assert.deepEqual(d(rec({ closedReason: "user" }), "live", true), { status: "live" }, "still running wins over the close");
  assert.deepEqual(d(rec({ closedReason: "user" }), "dead", false), { status: null }, "closed before anything was typed: nothing to show");
});

test("deriveStatus: a record older than boot is dead whatever the probes say", () => {
  assert.deepEqual(deriveStatus(rec(), { liveness: "unknown", transcript: true }, T0 + 60_000, T0 + 1_000), { status: "paused" });
  assert.deepEqual(deriveStatus(rec(), { liveness: "live", transcript: true }, T0 + 60_000, T0 + 1_000), { status: "paused" });
});

test("deriveStatus: unknown for more than 30 minutes with no positive evidence becomes paused, marked uncertain", () => {
  const boot = T0 - 3_600_000;
  assert.deepEqual(deriveStatus(rec(), { liveness: "unknown", transcript: true }, T0 + UNKNOWN_GIVE_UP_MS - 1, boot), { status: "unknown" });
  assert.deepEqual(deriveStatus(rec(), { liveness: "unknown", transcript: true }, T0 + UNKNOWN_GIVE_UP_MS + 1, boot), { status: "paused", uncertain: true });
  assert.deepEqual(deriveStatus(rec({ firstPromptAt: iso(T0) }), { liveness: "unknown", transcript: false }, T0 + UNKNOWN_GIVE_UP_MS + 1, boot), { status: "interrupted", uncertain: true });
  // The clock is measured from the last alive sign, not from the start.
  assert.deepEqual(deriveStatus(rec({ lastAliveAt: iso(T0 + 3_600_000) }), { liveness: "unknown", transcript: true }, T0 + 3_600_000 + 60_000, boot), { status: "unknown" });
  // A clock that went backwards is no evidence either way.
  assert.deepEqual(deriveStatus(rec(), { liveness: "unknown", transcript: true }, T0 - 10_000, boot), { status: "unknown" });
});

test("launchJson: the optional fields the GUI reads", () => {
  assert.deepEqual(launchJson(rec(), { status: "paused" }), { id: UUID, lastAliveAt: iso(T0) });
  assert.deepEqual(
    launchJson(rec({ closedReason: "user", failReason: "exit-2", resumeError: "boom", resumeErrorAt: iso(T0) }), { status: "paused", uncertain: true }),
    { id: UUID, lastAliveAt: iso(T0), failReason: "exit-2", resumeError: "boom", resumeErrorAt: iso(T0), closedReason: "user", uncertain: true },
  );
});

// --- liveness -------------------------------------------------------------------------------

test("chatLiveness: any positive is live; dead only when every probe is definitively negative", () => {
  const dead = { lease: "dead", pidFile: "dead", child: "dead", owner: "dead", quiet: "dead" } as const;
  assert.equal(chatLiveness(dead), "dead");
  assert.equal(chatLiveness({ ...dead, pidFile: "alive" }), "live", "the claude process outlived its bridge");
  assert.equal(chatLiveness({ ...dead, child: "alive" }), "live");
  assert.equal(chatLiveness({ ...dead, lease: "alive" }), "live");
  assert.equal(chatLiveness({ ...dead, owner: "alive" }), "unknown", "a live bridge pid with an expired lease");
  assert.equal(chatLiveness({ ...dead, owner: "unknown" }), "unknown", "EPERM");
  assert.equal(chatLiveness({ ...dead, child: "unknown", quiet: "dead" }), "dead", "no ps: the quiet transcript decides");
  assert.equal(chatLiveness({ ...dead, child: "unknown", quiet: "unknown" }), "unknown", "no ps and written a moment ago");
  assert.equal(chatLiveness({ ...dead, child: "dead", quiet: "unknown" }), "dead", "a definitive child probe ignores the transcript's age");
});

test("terminalLiveness: the pid file decides; a live `run` owner keeps it open", () => {
  assert.equal(terminalLiveness({ pidFile: "alive", owner: "dead" }), "live");
  assert.equal(terminalLiveness({ pidFile: "dead", owner: "dead" }), "dead");
  assert.equal(terminalLiveness({ pidFile: "dead", owner: "alive" }), "unknown");
  assert.equal(terminalLiveness({ pidFile: "unknown", owner: "dead" }), "unknown");
});

function deps(over: Partial<LivenessDeps> = {}): LivenessDeps {
  return {
    nowMs: T0 + 120_000,
    bootMs: T0 - 3_600_000,
    signal: () => "dead",
    command: () => null,
    liveIds: () => new Set(),
    lease: () => null,
    ...over,
  };
}

test("gatherLiveness (chat): the reported restart case is paused at once, not after a minute", () => {
  // Kill and reopen within seconds: everything gone, transcript written 10 s ago, ps works.
  const d = deps({ nowMs: T0 + 10_000 });
  assert.equal(gatherLiveness(rec(), T0, d), "dead");
  assert.deepEqual(deriveStatus(rec(), { liveness: gatherLiveness(rec(), T0, d), transcript: true }, d.nowMs, d.bootMs), { status: "paused" });
});

test("gatherLiveness (chat): an orphaned claude child is found by the uuid on its command line", () => {
  const child = (cmd: string | null | undefined) => deps({ signal: (pid) => (pid === 222 ? "alive" : "dead"), command: (pid) => (pid === 222 ? cmd : null) });
  assert.equal(gatherLiveness(rec(), T0, child(`claude -p --session-id ${UUID}`)), "live");
  assert.equal(gatherLiveness(rec(), T0, child("vim notes.txt")), "dead", "a reused pid without the uuid is no evidence");
  assert.equal(gatherLiveness(rec(), T0 + 110_000, child(undefined)), "unknown", "no ps, transcript written 10 s ago");
  assert.equal(gatherLiveness(rec(), T0, child(undefined)), "dead", "no ps, transcript quiet for 2 minutes");
  assert.equal(gatherLiveness(rec(), T0, deps({ signal: (pid) => (pid === 222 ? "unknown" : "dead") })), "dead", "EPERM child with a quiet transcript");
});

test("gatherLiveness (chat): the claude pid file counts only when it names this session", () => {
  assert.equal(gatherLiveness(rec(), T0, deps({ liveIds: () => new Set([UUID]) })), "live");
  assert.equal(gatherLiveness(rec(), T0, deps({ liveIds: () => new Set(["other"]) })), "dead");
});

test("gatherLiveness (chat): the lease — fresh and held is live; a dead holder is definitive even inside the TTL", () => {
  const now = T0 + 120_000;
  assert.equal(gatherLiveness(rec(), T0, deps({ lease: () => ({ pid: 111, renewedAt: iso(now - 2_000) }), signal: (p) => (p === 111 ? "alive" : "dead") })), "live");
  assert.equal(gatherLiveness(rec(), T0, deps({ lease: () => ({ pid: 999, renewedAt: iso(now - 2_000) }) })), "dead");
  // A live bridge pid whose lease expired: a wedged bridge or a reused pid.
  assert.equal(gatherLiveness(rec(), T0, deps({ lease: () => ({ pid: 111, renewedAt: iso(now - 60_000) }), signal: (p) => (p === 111 ? "alive" : "dead"), command: () => "node agent-nexus bridge claude/work/x" })), "unknown");
  assert.equal(gatherLiveness(rec(), T0, deps({ signal: (p) => (p === 111 ? "alive" : "dead"), command: () => "zsh" })), "dead", "the bridge pid now runs something else");
});

test("gatherLiveness (terminal): pid file by session id; the run pid only while it is still `run`", () => {
  const t = rec({ origin: "as-pty", childPid: null });
  assert.equal(gatherLiveness(t, T0, deps({ liveIds: () => new Set([UUID]) })), "live");
  assert.equal(gatherLiveness(t, T0, deps()), "dead");
  assert.equal(gatherLiveness(t, T0, deps({ signal: () => "alive", command: () => "node /x/agent-switch run work" })), "unknown");
  assert.equal(gatherLiveness(t, T0, deps({ signal: () => "alive", command: () => "bash" })), "dead");
});

test("gatherLiveness: a probe that throws is unknown, never dead", () => {
  assert.equal(gatherLiveness(rec(), T0, deps({ liveIds: () => { throw new Error("EACCES"); } })), "unknown");
});

// --- the run allowlist ----------------------------------------------------------------------

test("classifyStart: only a known interactive start is minted for; anything else is left alone", () => {
  assert.deepEqual(classifyStart([]), { interactive: true, resumes: false, existing: null });
  assert.deepEqual(classifyStart(["--model", "opus", "--effort", "high", "fix the build"]), { interactive: true, resumes: false, existing: null });
  assert.deepEqual(classifyStart(["--permission-mode", "plan", "--dangerously-skip-permissions", "--add-dir", "/x", "--name", "n"]), { interactive: true, resumes: false, existing: null });
  assert.deepEqual(classifyStart(["--model=opus"]), { interactive: true, resumes: false, existing: null });
  // A start with an advisor model (start-choice adds `--advisor` after `--effort`) is still a start.
  assert.deepEqual(classifyStart(["--model", "opus", "--effort", "high", "--advisor", "sonnet"]), { interactive: true, resumes: false, existing: null });
  assert.deepEqual(classifyStart(["--advisor=sonnet", "fix the build"]), { interactive: true, resumes: false, existing: null });
  assert.deepEqual(classifyStart(["--resume", UUID]), { interactive: true, resumes: true, existing: UUID });
  assert.deepEqual(classifyStart(["-r", UUID, "go on"]), { interactive: true, resumes: true, existing: UUID });
  assert.deepEqual(classifyStart(["--resume"]), { interactive: true, resumes: true, existing: null });
  assert.deepEqual(classifyStart(["--continue"]), { interactive: true, resumes: true, existing: null });
  assert.deepEqual(classifyStart(["--session-id", UUID]), { interactive: true, resumes: true, existing: UUID });
  for (const args of [["--version"], ["-v"], ["--help"], ["-h"], ["-p", "x"], ["--print", "x"], ["--output-format", "json"], ["mcp", "list"], ["update"], ["doctor"], ["config"], ["--some-new-flag"], ["a", "b"], ["--model"]]) {
    assert.deepEqual(classifyStart(args), { interactive: false }, JSON.stringify(args));
  }
});

// --- the store ------------------------------------------------------------------------------

const base = (over: Partial<LaunchBase> = {}): LaunchBase => ({ id: UUID, provider: "claude", account: "work", sessionId: UUID, origin: "as-chat", cwd: "/w", startedAt: iso(T0), ...over });

test("store: launches is created by Store.open, idempotently, without a schema bump", { skip }, async () => {
  const file = storeFile(tmp());
  const s1 = await Store.open(file);
  s1.close();
  const s2 = await Store.open(file);
  try {
    assert.ok(s2.db.get("SELECT name FROM sqlite_master WHERE name = 'launches'"));
    assert.equal(s2.db.get<{ user_version: number }>("PRAGMA user_version")!.user_version, STORE_SCHEMA_VERSION);
    assert.deepEqual(readLaunches(s2.db), []);
  } finally {
    s2.close();
  }
});

test("store: writes fill gaps and move time forward only; a resume clears the end", { skip }, () => {
  const file = storeFile(tmp());
  assert.equal(writeLaunch(file, base(), {}), true);
  writeLaunch(file, base(), { pid: 1, childPid: 2, lastAliveAt: iso(T0 + 60_000) });
  writeLaunch(file, base(), { pid: 9, lastAliveAt: iso(T0 + 1_000), firstPromptAt: iso(T0 + 5_000) });
  writeLaunch(file, base(), { firstPromptAt: iso(T0 + 9_000), endedAt: iso(T0 + 70_000), closedReason: "user" });
  writeLaunch(file, base(), { endedAt: iso(T0 + 65_000) });
  let r = findLaunch(file, "claude", "work", UUID)!;
  assert.deepEqual([r.pid, r.childPid, r.lastAliveAt, r.firstPromptAt, r.endedAt, r.closedReason], [1, 2, iso(T0 + 60_000), iso(T0 + 5_000), iso(T0 + 70_000), "user"]);
  dismissLaunch(file, UUID, new Date(T0 + 80_000));
  recordResumeError(file, UUID, "x".repeat(2000), new Date(T0 + 81_000));
  r = findLaunch(file, "claude", "work", UUID)!;
  assert.equal(r.resumeError!.length, 1000);
  refreshLaunch(file, UUID, { pid: 5, mode: "plan", model: null }, new Date(T0 + 90_000));
  r = findLaunch(file, "claude", "work", UUID)!;
  assert.deepEqual([r.pid, r.childPid, r.endedAt, r.closedReason, r.resumeError, r.dismissedAt, r.mode, r.lastAliveAt], [5, null, null, null, null, null, "plan", iso(T0 + 90_000)]);
});

test("store: a codex launch is bound to its thread by id, once", { skip }, () => {
  const file = storeFile(tmp());
  writeLaunch(file, base({ id: "l_a", provider: "codex", sessionId: null }), {});
  writeLaunch(file, base({ id: "l_b", provider: "codex", sessionId: null }), {});
  bindSession(file, "l_a", "thread-a");
  bindSession(file, "l_a", "thread-z");
  assert.equal(findLaunch(file, "codex", "work", "thread-a")!.id, "l_a");
  assert.equal(findLaunch(file, "codex", "work", "thread-z"), null);
  assert.equal(findLaunch(file, "codex", "work", "thread-b"), null, "the other launch is never cross-bound");
});

test("store: dismiss and undismiss; an unknown id says so", { skip }, () => {
  const file = storeFile(tmp());
  writeLaunch(file, base(), {});
  assert.equal(dismissLaunch(file, UUID), true);
  assert.ok(findLaunch(file, "claude", "work", UUID)!.dismissedAt);
  assert.equal(undismissLaunch(file, UUID), true);
  assert.equal(findLaunch(file, "claude", "work", UUID)!.dismissedAt, null);
  assert.equal(dismissLaunch(file, "nope-nope"), false);
});

/** Hold the write lock in another process; resolves once it is held. */
function holdLock(file: string, ms: number): Promise<{ done: Promise<void> }> {
  const code = `const { DatabaseSync } = await import("node:sqlite"); const db = new DatabaseSync(${JSON.stringify(file)}); db.exec("BEGIN IMMEDIATE"); console.log("held"); setTimeout(() => { db.exec("ROLLBACK"); db.close(); }, ${ms});`;
  const child = spawn(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  const done = new Promise<void>((res) => child.on("exit", () => res()));
  return new Promise((res) => child.stdout!.once("data", () => res({ done })));
}

test("store: a locked store never blocks the launch path — the whole call gives up in ~150 ms and a later write creates the record", { skip }, async () => {
  for (const withTable of [true, false]) {
    const file = storeFile(tmp());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (withTable) (await Store.open(file)).close();
    else {
      const d = await openDriver(file);
      d.exec("CREATE TABLE other (x)");
      d.close();
    }
    const lock = await holdLock(file, 1_500);
    const t = Date.now();
    assert.equal(writeLaunch(file, base(), {}), false);
    const took = Date.now() - t;
    // A few 150 ms busy waits at most; the ceiling catches a fall back to a long timeout, with room for slow CI runners.
    assert.ok(took < 1_200, `took ${took} ms`);
    await lock.done;
    assert.equal(writeLaunch(file, base(), { pid: 7 }), true);
    assert.equal(findLaunch(file, "claude", "work", UUID)!.pid, 7);
  }
});

test("store: an unopenable store is a skip, not a throw", () => {
  // A folder under a regular file can be made on no platform (/dev/null/… can on Windows: it is just D:\dev\null).
  const file = path.join(tmp(), "a-file");
  fs.writeFileSync(file, "");
  const db = path.join(file, "nope", "agent-switch.db");
  assert.equal(writeLaunch(db, base(), {}), false);
  assert.equal(findLaunch(db, "claude", "work", UUID), null);
});

// --- reconcile and retention ----------------------------------------------------------------

const DAY = 86_400_000;

test("reconcile: never-started, idle pruning, interrupted kept until dismissed, failed on its clock", { skip }, () => {
  const file = storeFile(tmp());
  const now = T0 + 400 * DAY;
  const old = iso(T0);
  writeLaunch(file, base({ id: "never", sessionId: "never", startedAt: iso(now - 120_000) }), {});
  writeLaunch(file, base({ id: "idle", sessionId: "idle", startedAt: old }), { pid: 1, lastAliveAt: old });
  writeLaunch(file, base({ id: "intr", sessionId: "intr", startedAt: old }), { pid: 1, firstPromptAt: old, lastAliveAt: old });
  writeLaunch(file, base({ id: "intr-dis", sessionId: "intr-dis", startedAt: old }), { pid: 1, firstPromptAt: old });
  dismissLaunch(file, "intr-dis", new Date(now - 31 * DAY));
  writeLaunch(file, base({ id: "fail", sessionId: "fail", startedAt: iso(now - 31 * DAY) }), { failReason: "spawn-failed" });
  writeLaunch(file, base({ id: "fail-new", sessionId: "fail-new", startedAt: iso(now - 2 * DAY) }), { failReason: "spawn-failed" });
  writeLaunch(file, base({ id: "gone", sessionId: "gone", account: "removed", startedAt: iso(now - DAY) }), { pid: 1 });
  writeLaunch(file, base({ id: "maybe", sessionId: "maybe", startedAt: iso(now - DAY) }), { pid: 1 });
  writeLaunch(file, base({ id: "old-t", sessionId: "old-t", startedAt: old }), { pid: 1, lastAliveAt: old });
  writeLaunch(file, base({ id: "old-t-unscanned", sessionId: "old-t-unscanned", startedAt: old }), { pid: 1, lastAliveAt: old });
  const withTranscript = new Set(["old-t", "old-t-unscanned"]);
  const r = reconcileLaunches(file, {
    now,
    accounts: (p) => (p === "claude" ? ["work"] : []),
    transcript: (x) => withTranscript.has(x.id),
    liveness: (x) => (x.id === "maybe" ? "unknown" : x.id === "boom" ? (() => { throw new Error("x"); })() : "dead"),
    scanned: new Set(["claude/work/old-t"]),
  });
  const left = new Map(readAll(file).map((x) => [x.id, x]));
  assert.equal(left.get("never")!.failReason, "never-started");
  assert.ok(!left.has("idle"), "an idle chat goes after 24 h");
  assert.ok(left.has("intr"), "an interrupted chat stays until dismissed, however old");
  assert.ok(!left.has("intr-dis"), "a dismissed one goes 30 days after dismissal");
  assert.ok(!left.has("fail"), "failed: 30 days after start when never dismissed");
  assert.ok(left.has("fail-new"));
  assert.ok(left.get("gone")!.dismissedAt && left.get("gone")!.endedAt, "its account was removed: hidden");
  assert.equal(left.get("maybe")!.failReason, null, "inconclusive evidence changes nothing");
  assert.ok(!left.has("old-t"), "dead 90 days, still found by the scan: redundant");
  assert.ok(left.has("old-t-unscanned"), "the scan no longer reaches it: kept, it is the only way to it");
  assert.ok(r.deleted >= 4);
});

test("reconcile: the 500 cap evicts dismissed, failed, dead-with-transcript, and interrupted last", { skip }, async () => {
  const file = storeFile(tmp());
  const now = T0 + 10 * DAY;
  const s = await Store.open(file);
  const ins = (id: string, o: { prompt?: boolean; fail?: boolean; dismissed?: boolean; at: number }) =>
    s.db.run(
      "INSERT INTO launches (id, provider, account, session_id, origin, cwd, started_at, pid, first_prompt_at, last_alive_at, fail_reason, dismissed_at) VALUES (?, 'claude', 'work', ?, 'as-chat', '/w', ?, 1, ?, ?, ?, ?)",
      id, id, iso(o.at), o.prompt ? iso(o.at) : null, iso(o.at), o.fail ? "exit-1" : null, o.dismissed ? iso(now - DAY) : null,
    );
  for (let i = 0; i < 150; i++) ins(`i${i}`, { prompt: true, at: T0 + i * 1000 });
  for (let i = 0; i < 200; i++) ins(`t${i}`, { at: T0 + i * 1000 });
  for (let i = 0; i < 210; i++) ins(`f${i}`, { fail: true, at: T0 + i * 1000 });
  for (let i = 0; i < 100; i++) ins(`d${i}`, { dismissed: true, at: T0 + i * 1000 });
  s.close();
  reconcileLaunches(file, { now, accounts: () => ["work"], transcript: (x) => x.id.startsWith("t") || x.id.startsWith("d"), liveness: () => "dead", scanned: new Set() });
  const left = readAll(file);
  assert.equal(left.length, 500);
  assert.equal(left.filter((x) => x.id.startsWith("d")).length, 0);
  assert.equal(left.filter((x) => x.id.startsWith("i")).length, 150, "interrupted rows survive");
  assert.equal(left.filter((x) => x.id.startsWith("t")).length, 200);
  assert.equal(left.filter((x) => x.id.startsWith("f")).length, 150, "then the oldest failed ones");
  assert.ok(!left.some((x) => x.id === "f0") && left.some((x) => x.id === "f209"));
});

function readAll(file: string): LaunchRecord[] {
  return readLaunchesFrom(file);
}
function readLaunchesFile(file: string): LaunchRecord[] {
  return readLaunchesFrom(file);
}

// --- end to end: bridge, run, sessions, launches -------------------------------------------

const bridgeMod = new URL("../src/commands/bridge.js", import.meta.url).href;
const launchesMod = new URL("../src/launches.js", import.meta.url).href;
const leaseMod = new URL("../src/host/lease.js", import.meta.url).href;

/** A home with one Claude account and a fake `claude` that logs its argv and plays a short session. */
function home(fake: string) {
  const h = tmp();
  const cfg = path.join(h, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  const bin = path.join(h, "fake-claude.mjs");
  fs.writeFileSync(bin, `#!${process.execPath}\nimport * as fs from "node:fs";\nif (process.argv[2] === "plugin") process.exit(0);\nfs.appendFileSync(${JSON.stringify(path.join(h, "argv.jsonl"))}, JSON.stringify(process.argv.slice(2)) + "\\n");\n${fake}\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(h, "state.json"), JSON.stringify({ active: {}, binaryPaths: { claude: bin } }));
  return h;
}
const argvOf = (h: string) => fs.readFileSync(path.join(h, "argv.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as string[]);
const runIn = (h: string, code: string, input = "", env: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], { env: { ...process.env, AGENT_SWITCH_HOME: h, ...env }, encoding: "utf8", input, timeout: 20_000 });
const records = (h: string) => readLaunchesFile(storeFile(h));

// Answers each user line with an init naming the session it was given (or a fresh one), then a result.
const CHATTY = `const id = (() => { const a = process.argv; const i = a.indexOf("--session-id"); return i >= 0 ? a[i + 1] : "5e1d7c3a-0000-4000-8000-00000000000b"; })();
let buf = ""; process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue;
  process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: id, model: "m" }) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", subtype: "success", is_error: false, duration_ms: 1 }) + "\\n"); } });
process.stdin.on("end", () => process.exit(0));`;

test("bridge --new (claude): mints the session id, holds its lease from the start, records the launch; a user close reads as ended", { skip: skipFake }, () => {
  const h = home(CHATTY);
  const code = `const { cmdBridge } = await import(${JSON.stringify(bridgeMod)});
const { InputLeases } = await import(${JSON.stringify(leaseMod)});
const leases = new InputLeases(process.env.AGENT_SWITCH_HOME);
const w = process.stdout.write.bind(process.stdout);
process.stdout.write = (s, ...r) => { try { const o = JSON.parse(String(s)); if (o.bridge === "ready") { globalThis.__key = o.key; globalThis.__lease = !!leases.read(o.key); } } catch {} return w(s, ...r); };
await cmdBridge("claude", "work", { new: true, cwd: process.env.AGENT_SWITCH_HOME, mode: "default" });
console.log(JSON.stringify({ leaseAtStart: globalThis.__lease }));
console.log(JSON.stringify({ after: leases.read(globalThis.__key) }));`;
  const input = JSON.stringify({ cmd: "send", text: "hi" }) + "\n";
  // The user closes the tab after the turn.
  const child = spawnSync(process.execPath, ["--no-warnings", "--input-type=module", "-e", code], {
    env: { ...process.env, AGENT_SWITCH_HOME: h },
    encoding: "utf8",
    timeout: 20_000,
    input: input + JSON.stringify({ cmd: "close", reason: "user" }) + "\n",
  });
  assert.equal(child.status, 0, child.stderr);
  const lines = child.stdout.trim().split("\n").map((l) => JSON.parse(l));
  const ready = lines.find((l) => l.bridge === "ready");
  const id = ready.key.split("/")[2];
  assert.match(id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(argvOf(h)[0].slice(argvOf(h)[0].indexOf("--session-id"), argvOf(h)[0].indexOf("--session-id") + 2), ["--session-id", id]);
  assert.deepEqual(lines.find((l) => "leaseAtStart" in l), { leaseAtStart: true });
  assert.deepEqual(lines.at(-1), { after: null }, "released when the bridge ends");
  const [r] = records(h);
  assert.deepEqual([r.id, r.sessionId, r.origin, r.account, r.cwd, r.mode, r.closedReason], [id, id, "as-chat", "work", h, "default", "user"]);
  assert.ok(r.pid && r.childPid && r.firstPromptAt && r.endedAt && r.lastAliveAt);
  assert.equal(r.failReason, null);
});

test("bridge --new (claude): a chat closed without a reason (the app went away) is not marked closed", { skip: skipFake }, () => {
  const h = home(CHATTY);
  const r = runIn(h, `const { cmdBridge } = await import(${JSON.stringify(bridgeMod)}); await cmdBridge("claude", "work", { new: true, cwd: process.env.AGENT_SWITCH_HOME });`, JSON.stringify({ cmd: "send", text: "hi" }) + "\n");
  assert.equal(r.status, 0, r.stderr);
  const [x] = records(h);
  assert.equal(x.closedReason, null);
  assert.ok(x.firstPromptAt && x.endedAt);
});

test("bridge --new (claude): a rejected --session-id falls back once, unnamed, and binds when init names it", { skip: skipFake }, () => {
  const h = home(`if (process.argv.includes("--session-id")) process.exit(2);\n${CHATTY}`);
  const r = runIn(h, `const { cmdBridge } = await import(${JSON.stringify(bridgeMod)}); await cmdBridge("claude", "work", { new: true, cwd: process.env.AGENT_SWITCH_HOME });`, JSON.stringify({ cmd: "send", text: "hi" }) + "\n");
  assert.equal(r.status, 0, r.stderr);
  const argv = argvOf(h);
  assert.equal(argv.length, 2, "one retry, no loop");
  assert.ok(!argv[1].includes("--session-id"));
  const rs = records(h);
  assert.equal(rs.length, 1, "the minted record is dropped with the minted id");
  assert.match(rs[0].id, /^l_/);
  assert.equal(rs[0].sessionId, "5e1d7c3a-0000-4000-8000-00000000000b");
});

test("bridge --new (claude): a second failure is recorded, not retried again", { skip: skipFake }, () => {
  const h = home(`process.exit(2);`);
  const r = runIn(h, `const { cmdBridge } = await import(${JSON.stringify(bridgeMod)}); await cmdBridge("claude", "work", { new: true, cwd: process.env.AGENT_SWITCH_HOME });`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(argvOf(h).length, 2);
  const rs = records(h);
  assert.equal(rs.length, 1);
  assert.equal(rs[0].failReason, "exit-2");
});

test("bridge resume: refreshes an AS launch, records a resume that fails within the grace period, creates none for an external session", { skip: skipFake }, () => {
  const h = home(`process.stderr.write("No conversation found\\n"); process.exit(1);`);
  const cfg = path.join(h, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-w"), { recursive: true });
  const line = JSON.stringify({ type: "user", cwd: h, sessionId: UUID, message: { role: "user", content: "x" } });
  fs.writeFileSync(path.join(cfg, "projects", "-w", `${UUID}.jsonl`), line + "\n");
  const ext = "6a1d7c3a-0000-4000-8000-0000000000ee";
  fs.writeFileSync(path.join(cfg, "projects", "-w", `${ext}.jsonl`), line.replace(UUID, ext) + "\n");
  writeLaunch(storeFile(h), base({ cwd: h }), { pid: 1, endedAt: iso(T0), closedReason: "user" });
  dismissLaunch(storeFile(h), UUID);
  const r = runIn(h, `const { cmdBridge } = await import(${JSON.stringify(bridgeMod)}); await cmdBridge("claude", ${JSON.stringify(UUID)}, { mode: "default" });`);
  assert.equal(r.status, 0, r.stderr);
  const [x] = records(h);
  assert.equal(x.closedReason, null, "a resume clears the close");
  assert.equal(x.dismissedAt, null, "and the dismissal");
  assert.match(x.resumeError ?? "", /No conversation found/);
  assert.ok(x.resumeErrorAt);
  const e = runIn(h, `const { cmdBridge } = await import(${JSON.stringify(bridgeMod)}); await cmdBridge("claude", ${JSON.stringify(ext)}, { mode: "default" });`);
  assert.equal(e.status, 0, e.stderr);
  assert.equal(records(h).length, 1, "an external session gets no launch record");
});

test("bridge resume: the pre-flight refuses while the launch's own evidence says it still runs", { skip: skipFake }, () => {
  const h = home(CHATTY);
  const cfg = path.join(h, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-w"), { recursive: true });
  fs.writeFileSync(path.join(cfg, "projects", "-w", `${UUID}.jsonl`), JSON.stringify({ type: "user", cwd: h, sessionId: UUID, message: { role: "user", content: "x" } }) + "\n");
  // The agent child of a killed bridge is still running: this test process, with the uuid in its argv.
  const orphan = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)", UUID], { stdio: "ignore" });
  try {
    writeLaunch(storeFile(h), base({ cwd: h }), { pid: 999_999, childPid: orphan.pid!, lastAliveAt: new Date().toISOString() });
    const r = runIn(h, `const { cmdBridge } = await import(${JSON.stringify(bridgeMod)}); await cmdBridge("claude", ${JSON.stringify(UUID)}, { mode: "default" }); process.exit(process.exitCode ?? 0);`);
    if (process.platform === "win32") return;
    assert.equal(r.status, 1);
    assert.match(JSON.parse(r.stdout.trim()).message, /still running/);
    assert.ok(!fs.existsSync(path.join(h, "argv.jsonl")), "nothing was spawned");
  } finally {
    orphan.kill();
  }
});

const profilesMod = new URL("../src/commands/profiles.js", import.meta.url).href;

test("run: a fresh interactive start gets a minted id and a record; resume, non-session and unknown invocations pass through untouched", { skip: skipFake }, () => {
  const h = home(`process.exit(0);`);
  const go = (args: string[], env: NodeJS.ProcessEnv = {}) =>
    runIn(h, `const { cmdRun } = await import(${JSON.stringify(profilesMod)}); cmdRun("claude", "work", ${JSON.stringify(args)}, process.env.AGENT_SWITCH_HOME);`, "", env);
  assert.equal(go(["--model", "opus"], { AGENT_SWITCH_ORIGIN: "pty" }).status, 0);
  const first = argvOf(h)[0];
  const id = first[first.indexOf("--session-id") + 1];
  assert.match(id, /^[0-9a-f-]{36}$/);
  let rs = records(h);
  assert.deepEqual([rs.length, rs[0].id, rs[0].origin, rs[0].closedReason, rs[0].cwd], [1, id, "as-pty", "user", h]);
  assert.ok(rs[0].lastAliveAt && rs[0].endedAt && rs[0].pid);
  assert.equal(go([]).status, 0);
  assert.equal(records(h).find((r) => r.id !== id)!.origin, "as-terminal");
  for (const args of [["--version"], ["--help"], ["-p", "x"], ["mcp", "list"], ["update"], ["doctor"], ["config"], ["--brand-new-flag"], ["--resume", "7a1d7c3a-0000-4000-8000-0000000000aa"], ["--continue"]]) {
    const before = argvOf(h).length;
    assert.equal(go(args).status, 0, JSON.stringify(args));
    assert.deepEqual(argvOf(h)[before], args, `${JSON.stringify(args)} reaches claude byte-identical`);
  }
  rs = records(h);
  assert.equal(rs.length, 2, "no record for any of them");
  // Resuming a session AS started refreshes its record.
  writeLaunch(storeFile(h), base({ id: UUID, sessionId: UUID, origin: "as-terminal" }), { endedAt: iso(T0), closedReason: "user" });
  assert.equal(go(["--resume", UUID]).status, 0);
  const again = records(h).find((r) => r.id === UUID)!;
  assert.ok(again.lastAliveAt && Date.parse(again.lastAliveAt) > T0);
  assert.equal(again.closedReason, "user", "ended again by the user");
});

test("sessions --json: rows carry origin, launch and status; a launch the scan does not reach is appended once", { skip }, () => {
  const h = home(`process.exit(0);`);
  const cfg = path.join(h, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-w"), { recursive: true });
  const mk = (id: string) => fs.writeFileSync(path.join(cfg, "projects", "-w", `${id}.jsonl`), JSON.stringify({ type: "user", cwd: h, sessionId: id, message: { role: "user", content: "x" } }) + "\n");
  const ext = "6a1d7c3a-0000-4000-8000-0000000000ee";
  mk(UUID);
  mk(ext);
  const file = storeFile(h);
  writeLaunch(file, base({ cwd: h, startedAt: new Date(Date.now() - 60_000).toISOString() }), { pid: 999_999, childPid: 999_998, firstPromptAt: new Date().toISOString(), lastAliveAt: new Date(Date.now() - 60_000).toISOString() });
  const lost = "8b1d7c3a-0000-4000-8000-0000000000ff";
  writeLaunch(file, base({ id: lost, sessionId: lost, cwd: h, startedAt: new Date(Date.now() - 120_000).toISOString() }), { pid: 999_999, firstPromptAt: new Date().toISOString() });
  writeLaunch(file, base({ id: "idle-0000", sessionId: "idle-0000", cwd: h }), { pid: 999_999 });
  const before = readLaunchesFile(file);
  const r = runIn(h, `const { cmdSessions } = await import(${JSON.stringify(new URL("../src/commands/sessions.js", import.meta.url).href)}); await cmdSessions("claude", false, undefined, { json: true, recent: "2" });`);
  assert.equal(r.status, 0, r.stderr);
  const rows = JSON.parse(r.stdout) as { sessionId: string; origin?: string; status?: string; launch?: { id: string } }[];
  const ours = rows.find((x) => x.sessionId === UUID)!;
  assert.deepEqual([ours.origin, ours.status, ours.launch!.id], ["as-chat", "paused", UUID]);
  const foreign = rows.find((x) => x.sessionId === ext);
  assert.deepEqual([foreign?.origin, foreign?.status, foreign?.launch], ["external", undefined, undefined]);
  const appended = rows.filter((x) => x.sessionId === lost);
  assert.equal(appended.length, 1);
  assert.equal(appended[0].status, "interrupted");
  assert.ok(!rows.some((x) => x.sessionId === "idle-0000"), "a hidden launch is not listed");
  assert.deepEqual(readLaunchesFile(file), before, "a read writes nothing");
});

test("launches dismiss|undismiss|list --json: round trip; an unknown id is a clean error", { skip }, () => {
  const h = tmp();
  writeLaunch(storeFile(h), base(), {});
  const cmd = (args: string[]) => runIn(h, `const { cmdLaunches } = await import(${JSON.stringify(new URL("../src/commands/launches.js", import.meta.url).href)}); await cmdLaunches(${JSON.stringify(args[0])}, ${JSON.stringify(args[1])}, ${JSON.stringify(args[2] === "--json" ? { json: true } : {})});`);
  assert.equal(cmd(["dismiss", UUID]).status, 0);
  assert.ok(readLaunchesFile(storeFile(h))[0].dismissedAt);
  const list = cmd(["list", undefined as unknown as string, "--json"]);
  assert.equal(JSON.parse(list.stdout)[0].id, UUID);
  assert.equal(cmd(["undismiss", UUID]).status, 0);
  assert.equal(readLaunchesFile(storeFile(h))[0].dismissedAt, null);
  const bad = cmd(["dismiss", "nope-nope"]);
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /no launch nope-nope/);
  assert.notEqual(cmd(["dismiss", "../x"]).status, 0);
});

test("the GUI may run `launches dismiss <id>` and no other launches call", () => {
  const list = JSON.parse(fs.readFileSync(path.resolve(HERE, "../../gui/src-tauri/cli-allowlist.json"), "utf8"));
  type Arg = string | { v: string };
  const launches = list.commands.filter((c: { args: Arg[] }) => c.args[0] === "launches") as { id: string; cmd?: string; windows: string[]; args: Arg[] }[];
  assert.deepEqual(
    launches.map((c) => c.id),
    ["launches-dismiss"],
  );
  const e = launches[0]!;
  const ok = (args: string[]) => e.args.length === args.length && e.args.every((a, i) => (typeof a === "string" ? a === args[i] : new RegExp(`^(?:${list.classes[a.v]})$`).test(args[i]!)));
  assert.equal(e.cmd ?? "agent-nexus", "agent-nexus");
  assert.deepEqual(e.windows, ["main"]);
  assert.ok(ok(["launches", "dismiss", UUID]) && ok(["launches", "dismiss", "l_0b1c2d3e"]));
  for (const bad of [["launches", "undismiss", UUID], ["launches", "list", UUID], ["launches", "dismiss", "../x"], ["launches", "dismiss", "a b"], ["bridge", "dismiss", UUID], ["launches", "dismiss"], ["launches", "dismiss", "x".repeat(65)]]) assert.ok(!ok(bad), JSON.stringify(bad));
});

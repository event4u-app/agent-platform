// road-to-projects-that-know-their-repositories 2.3 (J5/J6): a session with no
// launch record of its own (a /clear successor, a takeover) reads the record of
// the session it continues, from recorded edges only; no new writes.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-"));
process.env.AGENT_SWITCH_HOME = HOME;

const { openDriver, StoreUnavailable } = await import("../src/store/driver.js");
const { writeLaunch } = await import("../src/launches.js");
const { appendEvent, eventFile } = await import("../src/hooks.js");
const { carriedLaunch, carriedReach, defaultCarryDeps } = await import("../src/launch-carry.js");
const { sessionReach } = await import("../src/repo-scope.js");
const { launchFields } = await import("../src/commands/launches.js");
const { launchReachOf } = await import("../src/commands/worktrees.js");
const { shipContext } = await import("../src/commands/ship.js");
const { storeFile } = await import("../src/store/store.js");

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const at = "2026-12-07T10:00:00.000Z";
const REACH = { projectId: "p-1a2b3c4d", projectRevision: 4, reach: ["/work/api", "/work/web"] };

function fresh() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-r-"));
  const file = storeFile(root);
  const launch = (account: string, sessionId: string, reach: typeof REACH | undefined = REACH, id = `l-${account}-${sessionId}`) =>
    writeLaunch(file, { id, provider: "claude", account, sessionId, origin: "as-chat", cwd: "/work/api", startedAt: at, ...(reach ? { reach } : {}) }, {});
  const cleared = (account: string, child: string, parent: string) =>
    appendEvent(eventFile(root, "claude", account), { event: "SessionStart", sessionId: child, lineage: { parent, kind: "cleared", source: "hook" }, at });
  const continued = (account: string, child: string, parent: string) =>
    appendEvent(eventFile(root, "claude", account), { event: "SessionStart", sessionId: child, lineage: { parent, kind: "continued_from", source: "host" }, at });
  return { root, file, launch, cleared, continued, deps: () => defaultCarryDeps(root, file) };
}
const K = (a: string, s: string) => `claude/${a}/${s}`;

test("2.3 AC3: a /clear successor (hook edge only) reads its root's project, revision and reach; a chain of 3 too", { skip }, () => {
  const t = fresh();
  t.launch("work", "s-1");
  t.cleared("work", "s-2", K("work", "s-1"));
  t.cleared("work", "s-3", K("work", "s-2"));
  const c2 = carriedLaunch(K("work", "s-2"), t.deps())!;
  assert.deepEqual([c2.via, c2.from, c2.record.projectId, c2.record.projectRevision, c2.record.reach], ["cleared", K("work", "s-1"), REACH.projectId, 4, REACH.reach]);
  const c3 = carriedLaunch(K("work", "s-3"), t.deps())!;
  assert.deepEqual([c3.via, c3.from, c3.record.reach], ["cleared", K("work", "s-1"), REACH.reach]);
  assert.deepEqual(carriedReach(K("work", "s-3"), t.deps()), REACH);
});

test("2.3 AC3: a cross-account takeover (same id, and a fork) reads the source's record", { skip }, () => {
  const t = fresh();
  t.launch("work", "s-1");
  t.continued("home", "s-1", K("work", "s-1"));
  t.continued("home", "s-9", K("work", "s-1"));
  for (const id of ["s-1", "s-9"]) {
    const c = carriedLaunch(K("home", id), t.deps())!;
    assert.deepEqual([c.via, c.from, c.record.reach], ["continued", K("work", "s-1"), REACH.reach], id);
  }
});

test("2.3 AC3: a takeover then /clear on the target, and a takeover of a /clear successor, still read the root's record", { skip }, () => {
  const t = fresh();
  t.launch("work", "s-1");
  t.cleared("work", "s-2", K("work", "s-1"));
  t.continued("home", "s-2", K("work", "s-2"));
  t.cleared("home", "s-3", K("home", "s-2"));
  const c = carriedLaunch(K("home", "s-3"), t.deps())!;
  assert.deepEqual([c.via, c.from, c.record.projectId], ["continued", K("work", "s-1"), REACH.projectId]);
});

test("2.3 AC3: an own record always wins over a carried one", { skip }, () => {
  const t = fresh();
  t.launch("work", "s-1");
  t.launch("work", "s-2", { projectId: "p-own", projectRevision: 7, reach: ["/own"] });
  t.cleared("work", "s-2", K("work", "s-1"));
  const c = carriedLaunch(K("work", "s-2"), t.deps())!;
  assert.deepEqual([c.via, c.from, c.record.projectId, c.record.reach], ["own", K("work", "s-2"), "p-own", ["/own"]]);
});

test("2.3: no edge, an edge to a parent without any record, and a cycle of edges all read null", { skip }, () => {
  const t = fresh();
  assert.equal(carriedLaunch(K("work", "s-1"), t.deps()), null);
  t.cleared("work", "s-2", K("work", "s-1"));
  assert.equal(carriedLaunch(K("work", "s-2"), t.deps()), null);
  t.continued("home", "a", K("work", "b"));
  t.continued("work", "b", K("home", "a"));
  assert.equal(carriedLaunch(K("home", "a"), t.deps()), null);
  assert.equal(carriedReach(K("home", "a"), t.deps()), null);
});

test("2.3: a walk of 8 hops is followed", () => {
  const deps = {
    find: (_p: string, _a: string, s: string) => (s === "s-0" ? ({ reach: ["/x"], cwd: "/x", projectId: null, projectRevision: null } as never) : null),
    clearedEdges: () => [],
    continuedFrom: (_p: string, a: string, s: string) => (s === "s-0" ? [] : [`claude/${a}/s-${Number(s.slice(2)) - 1}`]),
  };
  assert.notEqual(carriedLaunch("claude/w/s-8", deps), null);
});

test("2.3 AC3: a project edit after the start changes nothing a successor carries (the record's values)", { skip }, () => {
  const t = fresh();
  t.launch("work", "s-1");
  t.cleared("work", "s-2", K("work", "s-1"));
  // The same launch written again with a newer project never changes the stored reach (written once).
  t.launch("work", "s-1", { projectId: REACH.projectId, projectRevision: 9, reach: ["/moved"] });
  assert.deepEqual(carriedReach(K("work", "s-2"), t.deps()), REACH);
});

test("2.3: sessionReach for a /clear successor returns the carried reach; for an own record and for none it is unchanged", { skip }, () => {
  // sessionReach reads the store under AGENT_SWITCH_HOME (HOME), not a per-test root.
  const file = storeFile(HOME);
  writeLaunch(file, { id: "l-r", provider: "claude", account: "work", sessionId: "r-1", origin: "as-chat", cwd: "/work/api", startedAt: at, reach: REACH }, {});
  appendEvent(eventFile(HOME, "claude", "work"), { event: "SessionStart", sessionId: "r-2", lineage: { parent: K("work", "r-1"), kind: "cleared", source: "hook" }, at });
  assert.deepEqual(sessionReach({ provider: "claude", account: "work", sessionId: "r-2", cwd: "/work/api" }), REACH.reach);
  assert.deepEqual(sessionReach({ provider: "claude", account: "work", sessionId: "r-1", cwd: "/elsewhere" }), REACH.reach);
  assert.deepEqual(sessionReach({ provider: "claude", account: "work", sessionId: "nope", cwd: "/elsewhere" }), ["/elsewhere"]);
});

test("2.3 review: a clear fork (A to B and A to C) still carries A's record to B and to a takeover of B", { skip }, () => {
  const t = fresh();
  t.launch("work", "s-a");
  t.cleared("work", "s-b", K("work", "s-a"));
  t.cleared("work", "s-c", K("work", "s-a"));
  for (const id of ["s-b", "s-c"]) {
    const c = carriedLaunch(K("work", id), t.deps())!;
    assert.deepEqual([c.via, c.from, c.record.reach], ["cleared", K("work", "s-a"), REACH.reach], id);
  }
  t.continued("home", "s-b", K("work", "s-b"));
  const c = carriedLaunch(K("home", "s-b"), t.deps())!;
  assert.deepEqual([c.via, c.from], ["continued", K("work", "s-a")]);
});

test("2.3 review: a revisited account (A to B to C to B) finds the launch on A; a true cycle is still null", { skip }, () => {
  const t = fresh();
  t.launch("a", "s-1");
  t.continued("b", "s-1", K("a", "s-1"));
  t.continued("c", "s-1", K("b", "s-1"));
  t.continued("b", "s-1", K("c", "s-1"));
  const c = carriedLaunch(K("b", "s-1"), t.deps())!;
  assert.deepEqual([c.via, c.from, c.record.reach], ["continued", K("a", "s-1"), REACH.reach]);
  const u = fresh();
  u.continued("b", "s-1", K("c", "s-1"));
  u.continued("c", "s-1", K("b", "s-1"));
  assert.equal(carriedLaunch(K("b", "s-1"), u.deps()), null);
});

test("2.3 review: a walk of up to 32 hops is followed, 33 reads null", () => {
  const deps = {
    find: (_p: string, _a: string, s: string) => (s === "s-0" ? ({ reach: ["/x"], cwd: "/x", projectId: null, projectRevision: null } as never) : null),
    clearedEdges: () => [],
    continuedFrom: (_p: string, a: string, s: string) => (s === "s-0" ? [] : [`claude/${a}/s-${Number(s.slice(2)) - 1}`]),
  };
  assert.notEqual(carriedLaunch("claude/w/s-32", deps), null);
  assert.equal(carriedLaunch("claude/w/s-33", deps), null);
});

test("2.3 review: the default lookup never writes: a fresh root has no store file after a carry", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asw-carry-ro-"));
  const file = storeFile(root);
  assert.equal(carriedLaunch(K("work", "s-1"), defaultCarryDeps(root, file)), null);
  assert.equal(fs.existsSync(file), false);
});

test("2.3 review: the default deps read each ring and the launch store once for repeated lookups", { skip }, () => {
  const t = fresh();
  t.launch("work", "s-1");
  t.cleared("work", "s-2", K("work", "s-1"));
  const d = t.deps();
  const a = carriedLaunch(K("work", "s-2"), d)!;
  fs.rmSync(t.file, { force: true });
  const b = carriedLaunch(K("work", "s-2"), d)!;
  assert.deepEqual(b.record, a.record);
});

// The callers below read the store under AGENT_SWITCH_HOME (HOME). Session ids are unique per test.
// 1: /clear successor of c-1; 2: takeover into "home" (same id, and a fork) of t-1 (work); 3: own record; 4: none.
const OWN = { projectId: "p-own", projectRevision: 2, reach: ["/own/a"] };
function seedCallers() {
  const file = storeFile(HOME);
  const rec = (account: string, sessionId: string, reach: typeof REACH, cwd: string) =>
    writeLaunch(file, { id: `l-${account}-${sessionId}`, provider: "claude", account, sessionId, origin: "as-chat", cwd, startedAt: at, reach }, {});
  rec("work", "c-1", REACH, "/work/api");
  appendEvent(eventFile(HOME, "claude", "work"), { event: "SessionStart", sessionId: "c-2", lineage: { parent: K("work", "c-1"), kind: "cleared", source: "hook" }, at });
  rec("other", "t-1", REACH, "/work/api");
  appendEvent(eventFile(HOME, "claude", "work"), { event: "SessionStart", sessionId: "t-2", lineage: { parent: K("other", "t-1"), kind: "continued_from", source: "host" }, at });
  rec("work", "o-1", OWN, "/own/a");
  rec("work", "o-0", REACH, "/work/api"); // the parent of o-1 has a record too: the own one still wins
  appendEvent(eventFile(HOME, "claude", "work"), { event: "SessionStart", sessionId: "o-1", lineage: { parent: K("work", "o-0"), kind: "cleared", source: "hook" }, at });
}
const row = (sessionId: string) => ({ profile: "work", sessionId, live: false, mtimeMs: Date.parse(at) });

test("2.3 caller launches.launchFields.reachOf: carried for a /clear successor and a takeover (unlisted source account), unchanged for own and none", { skip }, () => {
  seedCallers();
  const { reachOf } = launchFields("claude", [row("c-1"), row("c-2"), row("t-2"), row("o-1"), row("none-1")], ["work"], HOME);
  assert.deepEqual(reachOf(row("c-2")), REACH.reach);
  assert.deepEqual(reachOf(row("t-2")), REACH.reach);
  assert.deepEqual(reachOf(row("c-1")), REACH.reach);
  assert.deepEqual(reachOf(row("o-1")), OWN.reach);
  assert.equal(reachOf(row("none-1")), null);
});

test("2.3 caller worktrees.launchReachOf: carried for a /clear successor and a takeover, unchanged for own and none", { skip }, () => {
  seedCallers();
  assert.deepEqual(launchReachOf(K("work", "c-2")), REACH.reach);
  assert.deepEqual(launchReachOf(K("work", "t-2")), REACH.reach);
  assert.deepEqual(launchReachOf(K("work", "o-1")), OWN.reach);
  assert.deepEqual(launchReachOf(K("work", "none-1")), []);
});

test("2.3 caller ship.shipContext: startCwd from the carried record for a /clear successor and a takeover, unchanged for own and none", { skip }, () => {
  seedCallers();
  const ctx = (sessionId: string) => shipContext({ key: K("work", sessionId), provider: "claude", account: "work", sessionId, cwd: "/now", transcript: null }, []).startCwd;
  assert.equal(ctx("c-2"), "/work/api");
  assert.equal(ctx("t-2"), "/work/api");
  assert.equal(ctx("o-1"), "/own/a");
  assert.equal(ctx("none-1"), null);
});

// The bridge approval-card `roots` (commands/bridge.ts) sit inside cmdBridge, after the agent is spawned; no unit test reaches it without starting a real agent.

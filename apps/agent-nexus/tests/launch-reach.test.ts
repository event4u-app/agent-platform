// road-to-projects-that-know-their-repositories 2.3 (J5 as amended by 0.3): a
// launch carries its project id, the project's revision and its reach in the
// `launch_reach` side table, written once with the launch row; a resume or
// continue of the same launch keeps them, a re-minted launch copies them, and
// a launch without a reach row reads as "start checkout only".
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { openDriver, openDriverSync, StoreUnavailable } from "../src/store/driver.js";
import { deleteLaunch, findLaunch, LaunchWriter, readLaunchesFrom, reachEnv, reachFromEnv, refreshLaunch, writeLaunch, type LaunchBase } from "../src/launches.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-lreach-")), "store.db");
const base = (over: Partial<LaunchBase> = {}): LaunchBase => ({ id: "l-1", provider: "claude", account: "work", sessionId: "s-1", origin: "as-terminal", cwd: "/work/api", startedAt: "2026-12-07T10:00:00.000Z", ...over });
const REACH = { projectId: "p-1a2b3c4d", projectRevision: 4, reach: ["/work/api", "/work/web"] };

test("2.3: a launch with a reach stores project, revision and reach; a later write never changes them", { skip }, () => {
  const file = tmp();
  assert.equal(writeLaunch(file, base({ reach: REACH }), { pid: 1 }), true);
  assert.equal(writeLaunch(file, base({ reach: { projectId: "p-other", projectRevision: 9, reach: ["/elsewhere"] } }), { lastAliveAt: "2026-12-07T10:01:00.000Z" }), true);
  const [r] = readLaunchesFrom(file);
  assert.deepEqual([r!.projectId, r!.projectRevision, r!.reach], [REACH.projectId, 4, REACH.reach]);
});

test("2.3: a launch without a reach row reads as its start checkout only", { skip }, () => {
  const file = tmp();
  writeLaunch(file, base(), {});
  const [r] = readLaunchesFrom(file);
  assert.deepEqual([r!.projectId, r!.projectRevision, r!.reach], [null, null, ["/work/api"]]);
});

test("2.3: a store from before the side table still lists its launches", { skip }, () => {
  const file = tmp();
  const db = openDriverSync(file);
  db.exec("CREATE TABLE launches (id TEXT PRIMARY KEY, provider TEXT NOT NULL, account TEXT NOT NULL, session_id TEXT, origin TEXT NOT NULL, cwd TEXT NOT NULL, mode TEXT, model TEXT, started_at TEXT NOT NULL, pid INTEGER, child_pid INTEGER, first_prompt_at TEXT, last_alive_at TEXT, ended_at TEXT, closed_reason TEXT, fail_reason TEXT, resume_error TEXT, resume_error_at TEXT, dismissed_at TEXT)");
  db.run("INSERT INTO launches (id, provider, account, session_id, origin, cwd, started_at) VALUES ('l-9', 'claude', 'work', 's-9', 'as-terminal', '/a', '2026-12-07T10:00:00Z')");
  db.close();
  const rows = readLaunchesFrom(file);
  assert.deepEqual(rows.map((r) => [r.id, r.reach]), [["l-9", ["/a"]]]);
});

test("2.3 AC3: a resume or continue of the launch keeps its reach; a re-minted launch carries it on", { skip }, () => {
  const file = tmp();
  writeLaunch(file, base({ reach: REACH }), { pid: 1, endedAt: "2026-12-07T11:00:00.000Z" });
  // Resume (run --resume, bridge reopen): the same record is refreshed, never rewritten.
  const rec = findLaunch(file, "claude", "work", "s-1")!;
  assert.deepEqual(rec.reach, REACH.reach);
  assert.equal(refreshLaunch(file, rec.id, { pid: 2 }), true);
  const again = new LaunchWriter(file, LaunchWriter.continuing(rec));
  again.write({ lastAliveAt: "2026-12-07T12:00:00.000Z" });
  assert.deepEqual(findLaunch(file, "claude", "work", "s-1")!.reach, REACH.reach);
  // A launch re-minted from the same base (a refused id) keeps the project and reach.
  const minted = new LaunchWriter(file, { ...again.base, id: "l-2", sessionId: null });
  minted.write({});
  const two = readLaunchesFrom(file).find((r) => r.id === "l-2")!;
  assert.deepEqual([two.projectId, two.projectRevision, two.reach], [REACH.projectId, 4, REACH.reach]);
  // The project was edited since: the running session keeps what it started with.
  assert.equal(findLaunch(file, "claude", "work", "s-1")!.projectRevision, 4);
});

test("2.3: deleting a launch removes its reach row", { skip }, () => {
  const file = tmp();
  writeLaunch(file, base({ reach: REACH }), {});
  assert.equal(deleteLaunch(file, "l-1"), true);
  writeLaunch(file, base(), {});
  assert.deepEqual(readLaunchesFrom(file)[0]!.reach, ["/work/api"], "a new launch with the same id does not inherit an old reach row");
});

test("2.3: the reach travels to the launch writer through one environment variable, validated", () => {
  const env = reachEnv(REACH);
  assert.deepEqual(reachFromEnv(env), REACH);
  assert.equal(reachFromEnv({}), undefined);
  assert.equal(reachFromEnv({ AGENT_NEXUS_REACH: "not json" }), undefined);
  assert.equal(reachFromEnv({ AGENT_NEXUS_REACH: JSON.stringify({ projectId: "p-1", projectRevision: 1, reach: ["relative/path"] }) }), undefined, "only absolute folders");
  assert.equal(reachFromEnv({ AGENT_NEXUS_REACH: JSON.stringify({ projectId: "p-1", projectRevision: 1, reach: [] }) }), undefined);
});

test("4.5 (J8): a launch whose reach lists two trees keeps both on resume, continue and a re-minted launch", { skip }, () => {
  const file = tmp();
  const TREES = { projectId: "p-1a2b3c4d", projectRevision: 4, reach: ["/work/api/.worktrees/set-one", "/work/web/.worktrees/set-one"] };
  writeLaunch(file, base({ cwd: TREES.reach[0]!, reach: TREES }), { pid: 1, endedAt: "2026-12-07T11:00:00.000Z" });
  const rec = findLaunch(file, "claude", "work", "s-1")!;
  assert.deepEqual(rec.reach, TREES.reach);
  assert.equal(refreshLaunch(file, rec.id, { pid: 2 }), true);
  const again = new LaunchWriter(file, LaunchWriter.continuing(rec));
  again.write({ lastAliveAt: "2026-12-07T12:00:00.000Z" });
  assert.deepEqual(findLaunch(file, "claude", "work", "s-1")!.reach, TREES.reach);
  const minted = new LaunchWriter(file, { ...again.base, id: "l-2", sessionId: "s-2" });
  minted.write({});
  assert.deepEqual(findLaunch(file, "claude", "work", "s-2")!.reach, TREES.reach);
});

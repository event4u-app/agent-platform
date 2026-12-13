// What tree 4.7's removal claim could not cover (road-to-a-tree-of-its-own-and-one-step-to-ship 4.8): a slot row no
// record names, a detached start whose parent was cut off before it named its worker, a claim hidden by a git directory
// swapped for a link, and the capability that tells Agent Nexus this product reads claims at all.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { layout } from "../src/home.js";
import { createOp, readOp, settle } from "../src/ops.js";
import { claimWorker, LAUNCH_GRACE_MS, markLaunch } from "../src/ops.js";
import { listSlots, reserveSlot } from "../src/slots.js";
import { APP_DIR, cli, fixture, lf, START, type Fixture } from "./helpers.js";

const DEAD = 2147483646;

function linkedTree(f: Fixture, name: string): { dir: string; admin: string } {
  const dir = path.join(f.main, ".worktrees", name);
  const admin = path.join(f.main, ".git", "worktrees", name);
  fs.mkdirSync(path.join(dir, "api"), { recursive: true });
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${admin}\n`);
  fs.writeFileSync(path.join(admin, "gitdir"), `${path.join(dir, ".git")}\n`);
  return { dir, admin };
}

function claim(admin: string): string {
  const file = path.join(admin, "agent-nexus-removal.gap.json");
  fs.writeFileSync(file, `${JSON.stringify({ schema: 1, by: "agent-nexus", pid: process.pid, host: os.hostname(), at: new Date(START).toISOString(), token: "gap", tree: path.dirname(admin) })}\n`);
  return file;
}

const envOf = (f: Fixture) => ({ EVENT4U_ENVIRONMENT_HOME: f.home });

// ---------- (3) a slot row no record names ----------

test("4.8 (3): a slot row whose environment has no record (a start or rollback cut off) is released by the next sweep", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0, "a home with one environment");
  await reserveSlot(envOf(f), "shop.ghost", new Date(START));
  assert.deepEqual(listSlots(envOf(f)).map((s) => s.env).sort(), ["shop.ghost", "shop.main"]);
  const r = await cli(f, ["status", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(listSlots(envOf(f)).map((s) => s.env), ["shop.main"], "the row without a record is gone, the other stays");
  assert.match(r.stderr, /shop\.ghost: released/);
});

test("4.8 (3): a row without a record is kept while the engine still has resources labelled for it, or the engine does not answer", async (t) => {
  const f = fixture(t);
  await reserveSlot(envOf(f), "shop.lost", new Date(START));
  f.engine.containers.set("lost-web", { name: "lost-web", service: "web", state: "running", labels: { "dev.event4u.environment.id": "shop.lost" }, project: "x" });
  assert.equal((await cli(f, ["status", "--json"])).code, 0);
  assert.deepEqual(listSlots(envOf(f)).map((s) => s.env), ["shop.lost"], "its containers still hold the port the slot gives");
  f.engine.containers.delete("lost-web");
  f.engine.down = true;
  await cli(f, ["status", "--json"]);
  assert.deepEqual(listSlots(envOf(f)).map((s) => s.env), ["shop.lost"], "an engine that does not answer frees nothing");
});

test("4.8 (3): a row whose environment's lock a live process holds (a start between its reservation and its record) is kept", async (t) => {
  const f = fixture(t);
  await reserveSlot(envOf(f), "shop.busy", new Date(START));
  const lock = layout(f.home).envLock("shop.busy");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, `${process.pid} held-by-a-start`);
  t.after(() => fs.rmSync(lock, { force: true }));
  assert.equal((await cli(f, ["status", "--json"])).code, 0);
  assert.deepEqual(listSlots(envOf(f)).map((s) => s.env), ["shop.busy"]);
});

// ---------- (3) the --detach parent cut off before it records the worker's pid ----------

test("4.8 (3): a detached worker names itself, so an operation whose parent was cut off is not failed while the worker runs", async (t) => {
  const f = fixture(t);
  const env = envOf(f);
  const op = createOp(env, "up", "shop.main", new Date(START), undefined, DEAD);
  assert.equal(claimWorker(env, op.id, process.pid), true, "the worker names itself first");
  assert.equal(settle(env, readOp(env, op.id)!, new Date(START)).state, "running", "its parent is gone, its worker lives");
  assert.equal(readOp(env, op.id)!.state, "running");
});

test("4.8 (3): an operation already settled failed is never taken up by a worker that starts late", async (t) => {
  const f = fixture(t);
  const env = envOf(f);
  const op = createOp(env, "up", "shop.main", new Date(START), undefined, DEAD);
  assert.equal(settle(env, readOp(env, op.id)!, new Date(START)).state, "failed");
  assert.equal(claimWorker(env, op.id, process.pid), false);
  const r = await cli(f, ["__op", op.id]);
  assert.notEqual(r.code, 0, r.stdout + r.stderr);
  assert.equal(f.engine.count((a) => a[0] === "compose" && a.includes("up")), 0, "nothing was started");
});

test("4.8 (3): a worker that ended is a gone worker: its operation is failed by the next reader", async (t) => {
  const f = fixture(t);
  const env = envOf(f);
  const op = createOp(env, "up", "shop.main", new Date(START), undefined, DEAD);
  assert.equal(claimWorker(env, op.id, DEAD), true);
  assert.equal(settle(env, readOp(env, op.id)!, new Date(START)).state, "failed");
});

// ---------- (4) a claim hidden by a swapped git directory ----------

test("4.8 (4): a claim hidden behind `.git/worktrees` swapped for a link refuses the start (the admin folder is read held, through no link)", { skip: process.platform === "win32" ? "a directory symlink needs privileges on Windows" : false }, async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  claim(tree.admin);
  // A copy of the git directory's worktrees without the claim, and the real one swapped for a link to it.
  const decoy = path.join(f.root, "decoy-worktrees");
  fs.mkdirSync(path.join(decoy, "feat"), { recursive: true });
  fs.writeFileSync(path.join(decoy, "feat", "gitdir"), `${path.join(tree.dir, ".git")}\n`);
  const real = path.join(f.main, ".git", "worktrees");
  fs.renameSync(real, path.join(f.root, "hidden-worktrees"));
  fs.symlinkSync(decoy, real, "dir");
  const r = await cli(f, ["up", "--tree", "feat", "--json"]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /link/);
  assert.deepEqual((await cli(f, ["status", "--json"])).json().environments, []);
});

test("4.8 (4): an admin folder whose gitdir names another tree (a .git file pointed elsewhere) refuses the start", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  claim(tree.admin);
  const other = linkedTree(f, "other");
  // The tree's .git file now names the other tree's admin folder, which carries no claim.
  fs.writeFileSync(path.join(tree.dir, ".git"), `gitdir: ${other.admin}\n`);
  const r = await cli(f, ["up", "--tree", "feat", "--json"]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /names .*other|not this tree/);
});

test("4.8 (4): a plain linked tree without a claim still starts (the held read finds nothing)", async (t) => {
  const f = fixture(t);
  linkedTree(f, "feat");
  const r = await cli(f, ["up", "--tree", "feat", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
});

// ---------- (5) the capability ----------

test("4.8 (5): `status --json` names the removal claim among its capabilities (the shape is pinned)", async (t) => {
  const f = fixture(t);
  const r = await cli(f, ["status", "--json", "--read-only"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const snapshot = path.join(APP_DIR, "tests", "snapshots", "status-empty.json");
  if (process.env.UPDATE_CLI_SNAPSHOTS === "1") fs.writeFileSync(snapshot, r.stdout);
  assert.equal(lf(r.stdout), lf(fs.readFileSync(snapshot, "utf8")));
  assert.deepEqual(r.json().capabilities, ["removal-claim"]);
});

test("4.8 (3) review: a worker launched but not yet named is given a grace period after its parent marked the launch", async (t) => {
  const f = fixture(t);
  const env = envOf(f);
  const op = createOp(env, "up", "shop.main", new Date(START), undefined, DEAD);
  markLaunch(env, op.id, new Date(START));
  assert.equal(settle(env, readOp(env, op.id)!, new Date(START + 1_000)).state, "running", "the parent is gone, its worker is still starting");
  assert.equal(claimWorker(env, op.id, process.pid), true, "the worker then names itself and runs it");
  const late = createOp(env, "up", "shop.other", new Date(START), undefined, DEAD);
  markLaunch(env, late.id, new Date(START));
  assert.equal(settle(env, readOp(env, late.id)!, new Date(START + LAUNCH_GRACE_MS + 1)).state, "failed", "a worker that never named itself within the grace ends it failed");
  assert.equal(claimWorker(env, late.id, process.pid), false);
});

test("4.8 (3) review: a worker marker replaced by a link is never followed (a live pid behind it keeps nothing running)", { skip: process.platform === "win32" ? "a file symlink needs privileges on Windows" : false }, async (t) => {
  const f = fixture(t);
  const env = envOf(f);
  const op = createOp(env, "up", "shop.main", new Date(START), undefined, DEAD);
  const elsewhere = path.join(f.root, "elsewhere");
  fs.writeFileSync(elsewhere, String(process.pid));
  fs.symlinkSync(elsewhere, layout(f.home).op(op.id).replace(/\.json$/, ".worker"));
  assert.equal(settle(env, readOp(env, op.id)!, new Date(START)).state, "failed");
  assert.equal(claimWorker(env, op.id, process.pid), false);
});

test("4.8 (3) review: once the parent recorded the worker's pid the grace is over (a gone worker fails at once)", async (t) => {
  const f = fixture(t);
  const r = await cli(f, ["up", "--detach", "--json"]);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const opId = r.lines()[0].op;
  assert.equal(fs.existsSync(layout(f.home).op(opId).replace(/\.json$/, ".launch")), false, "the launch mark is gone with the pid recorded");
  assert.equal(settle(envOf(f), readOp(envOf(f), opId)!, new Date(START + 1)).state, "failed");
});

test("4.8 (3) second review: a worker marker is never seen half-written, and an empty one (junk) keeps nothing running", async (t) => {
  const f = fixture(t);
  const env = envOf(f);
  const op = createOp(env, "up", "shop.main", new Date(START), undefined, DEAD);
  const marker = layout(f.home).op(op.id).replace(/\.json$/, ".worker");
  fs.writeFileSync(marker, "");
  assert.equal(settle(env, readOp(env, op.id)!, new Date(START)).state, "running", "an empty marker a moment old is being written (a file system without hard links)");
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(marker, old, old);
  assert.equal(settle(env, readOp(env, op.id)!, new Date(START)).state, "failed", "an empty marker older than that is no worker");
  const src = fs.readFileSync(path.join(APP_DIR, "src", "ops.ts"), "utf8");
  assert.match(src, /linkSync\(/, "the marker is put in place whole (link), never created empty and written after");
});

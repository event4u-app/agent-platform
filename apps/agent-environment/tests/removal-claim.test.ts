// A tree removal Agent Nexus has begun (road-to-a-tree-of-its-own-and-one-step-to-ship 4.7): its claim in the tree's
// git admin folder refuses a start in that tree, after the start wrote its record, so either side sees the other.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { createOp, oldOps, readOp } from "../src/ops.js";
import { cli, fixture, START, type Fixture } from "./helpers.js";

/** `<main>/.worktrees/<name>` as git links it: a `.git` file naming `<main>/.git/worktrees/<name>`. */
function linkedTree(f: Fixture, name: string): { dir: string; admin: string } {
  const dir = path.join(f.main, ".worktrees", name);
  const admin = path.join(f.main, ".git", "worktrees", name);
  fs.mkdirSync(path.join(dir, "api"), { recursive: true });
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(dir, ".git"), `gitdir: ${admin}\n`);
  fs.writeFileSync(path.join(admin, "gitdir"), `${path.join(dir, ".git")}\n`);
  return { dir, admin };
}

let claims = 0;
/** One removal's claim as Agent Nexus writes it; `at` says whether it still holds. */
function claim(admin: string, o: { at?: number; pid?: number; host?: string } = {}): string {
  const file = path.join(admin, `agent-nexus-removal.t${++claims}.json`);
  const at = new Date(o.at ?? START).toISOString();
  fs.writeFileSync(file, `${JSON.stringify({ schema: 1, by: "agent-nexus", pid: o.pid ?? process.pid, host: o.host ?? os.hostname(), at, token: "t0", tree: path.dirname(admin) })}\n`);
  return file;
}

test("4.7: a start in a tree Agent Nexus is removing is refused with exit 3 and leaves no record", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  claim(tree.admin);
  const r = await cli(f, ["up", "--tree", "feat", "--json"]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /Agent Nexus is removing/);
  assert.match(r.stdout + r.stderr, new RegExp(path.basename(tree.dir)));
  const s = await cli(f, ["status", "--json"]);
  assert.deepEqual(s.json().environments, [], "the record written before the claim was read is gone again");
  const slots = path.join(f.home, "slots.json");
  if (fs.existsSync(slots)) assert.deepEqual(JSON.parse(fs.readFileSync(slots, "utf8")).slots ?? [], [], "the slot is released");
  assert.equal(f.engine.count((a) => a[0] === "compose" && a.includes("up")), 0, "nothing was started");
});

test("4.7: a start of a stopped environment in a claimed tree keeps the stopped record", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  assert.equal((await cli(f, ["up", "--tree", "feat"])).code, 0);
  assert.equal((await cli(f, ["stop", "shop.feat"])).code, 0);
  claim(tree.admin);
  const r = await cli(f, ["start", "shop.feat", "--json"]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  const s = (await cli(f, ["status", "shop.feat", "--json"])).json();
  assert.equal(s.environment.state, "stopped");
});

test("4.7: a claim in a folder above the tree's own checkout (a --tree inside the tree) is honoured too", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  claim(tree.admin);
  const r = await cli(f, ["up", "--tree", `main=${path.join(tree.dir, "api")}`, "--json"]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
});

test("4.7: a claim holds for ten minutes after it was written, also when its process is gone (a child may still remove)", async (t) => {
  const f = fixture(t);
  const old = linkedTree(f, "old");
  claim(old.admin, { at: START - 11 * 60_000 });
  assert.equal((await cli(f, ["up", "--tree", "old"])).code, 0, "older than ten minutes");
  const dead = linkedTree(f, "dead");
  claim(dead.admin, { pid: 2147483646 });
  assert.equal((await cli(f, ["up", "--tree", "dead"])).code, 3, "its process is gone, the claim still holds");
});

test("4.7: a tree removed between the start resolving it and reading the claim refuses the start (its admin folder is gone)", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  const r = await cli(f, ["up", "--tree", "feat", "--json"], {
    step: (at) => {
      if (at !== "recorded") return;
      fs.rmSync(tree.dir, { recursive: true, force: true });
      fs.rmSync(tree.admin, { recursive: true, force: true });
    },
  });
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /is gone or being removed/);
  assert.deepEqual((await cli(f, ["status", "--json"])).json().environments, []);
});

test("4.7: a start moving an environment to another folder keeps the old one visible (holding) until it ends", async (t) => {
  const f = fixture(t);
  const a = linkedTree(f, "a");
  const b = linkedTree(f, "b");
  assert.equal((await cli(f, ["up", "--tree", "feat", "--tree", `main=${a.dir}`])).code, 0);
  assert.equal((await cli(f, ["stop", "shop.feat"])).code, 0);
  let during: string[] | undefined;
  const r = await cli(f, ["up", "--tree", "feat", "--tree", `main=${b.dir}`], {
    step: (at) => {
      if (at === "recorded") during = JSON.parse(fs.readFileSync(path.join(f.home, "environments", "shop.feat", "state.json"), "utf8")).holding;
    },
  });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(during, [a.dir], "while the start runs, the old folder is still named");
  const after = (await cli(f, ["status", "shop.feat", "--json"])).json().environment;
  assert.equal(after.holding, undefined, "a start that ended holds nothing");
  assert.equal(after.trees.main.dir, b.dir);
  claim(a.admin);
  const refused = await cli(f, ["up", "--tree", "feat", "--tree", `main=${a.dir}`]);
  assert.equal(refused.code, 3);
  assert.equal((await cli(f, ["status", "shop.feat", "--json"])).json().environment.holding, undefined, "the record written back holds nothing");
});

test("4.7: an admin folder that cannot be read counts as a claim (a lookup error is no absence)", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX permissions, not as root" : false }, async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  fs.chmodSync(tree.admin, 0o000);
  let code: number;
  try {
    code = (await cli(f, ["up", "--tree", "feat"])).code;
  } finally {
    fs.chmodSync(tree.admin, 0o700);
  }
  assert.equal(code, 3);
});

test("4.7: a claim that cannot be read holds while the file is young (a removal is not undone on a guess)", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  const file = claim(tree.admin);
  fs.writeFileSync(file, "not json");
  const r = await cli(f, ["up", "--tree", "feat"]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
});

test("4.7: the main checkout carries no claim (it is never removed)", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.main, ".git", "agent-nexus-removal.x.json"), "{}");
  assert.equal((await cli(f, ["up"])).code, 0);
});

test("4.7: a refused restart of a stopped environment keeps its retention deadline (up --for changes the record in place)", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  assert.equal((await cli(f, ["up", "--tree", "feat"])).code, 0);
  assert.equal((await cli(f, ["stop", "shop.feat"])).code, 0);
  const deadline = (await cli(f, ["status", "shop.feat", "--json"])).json().environment.clocks.retention.deadline;
  assert.ok(deadline, "a stopped environment has a retention deadline");
  claim(tree.admin);
  assert.equal((await cli(f, ["up", "--tree", "feat", "--for", "1h"])).code, 3);
  assert.equal((await cli(f, ["status", "shop.feat", "--json"])).json().environment.clocks.retention.deadline, deadline);
});

test("4.7: a .worktrees tree whose .git file is gone is refused (it is being removed), not read as the main checkout", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  fs.rmSync(path.join(tree.dir, ".git"));
  const r = await cli(f, ["up", "--tree", "feat"]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /its \.git file is gone/);
});

test("4.7: an unreadable claim older than ten minutes by its file time no longer holds", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX permissions, not as root" : false }, async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  const file = claim(tree.admin);
  const old = new Date(START - 11 * 60_000);
  fs.utimesSync(file, old, old);
  fs.chmodSync(file, 0o000);
  assert.equal((await cli(f, ["up", "--tree", "feat"])).code, 0);
});

test("4.7: a linked tree the manifest uses as its main checkout is checked too (source main is no proof of a main checkout)", async (t) => {
  const f = fixture(t);
  const lt = path.join(f.root, "lt");
  const admin = path.join(f.main, ".git", "worktrees", "lt");
  fs.cpSync(f.main, lt, { recursive: true, filter: (src) => !src.split(path.sep).includes(".git") });
  fs.mkdirSync(admin, { recursive: true });
  fs.writeFileSync(path.join(lt, ".git"), `gitdir: ${admin}\n`);
  claim(admin);
  const r = await cli(f, ["up", "--json"], { cwd: lt });
  assert.equal(r.code, 3, r.stdout + r.stderr);
});

test("4.7: a running operation no record points at, whose process is gone, ends failed and is dropped later", (t) => {
  const f = fixture(t);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const op = createOp(env, "up", "shop.gone", new Date(START), undefined, 2147483646);
  assert.deepEqual(oldOps(env, new Date(START + 1000), 60_000), []);
  assert.equal(readOp(env, op.id)?.state, "failed");
  assert.deepEqual(oldOps(env, new Date(START + 1000 + 61_000), 60_000), [op.id]);
});

test("4.7: a claim gone while its admin folder still stands, with the tree's .git file gone, refuses (git deletes the tree first)", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  const r = await cli(f, ["up", "--tree", "feat"], {
    step: (at) => {
      if (at !== "recorded") return;
      fs.rmSync(path.join(tree.dir, ".git"));
    },
  });
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /is gone or being removed/);
});

test("4.7: a checkout of its own inside a linked tree is checked against the tree around it too", async (t) => {
  const f = fixture(t);
  const tree = linkedTree(f, "feat");
  const vendor = path.join(tree.dir, "vendor");
  fs.mkdirSync(path.join(vendor, ".git"), { recursive: true });
  claim(tree.admin);
  const r = await cli(f, ["up", "--tree", "feat", "--tree", `main=${vendor}`]);
  assert.equal(r.code, 3, r.stdout + r.stderr);
});

test("4.7: a retry after a failed move still holds what the failed start held", async (t) => {
  const f = fixture(t);
  const a = linkedTree(f, "a");
  const b = linkedTree(f, "b");
  assert.equal((await cli(f, ["up", "--tree", "feat", "--tree", `main=${a.dir}`])).code, 0);
  assert.equal((await cli(f, ["stop", "shop.feat"])).code, 0);
  // As a failed move to b leaves it: the trees name b, holding still names a.
  const file = path.join(f.home, "environments", "shop.feat", "state.json");
  const rec = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...rec, state: "failed", trees: { main: { dir: b.dir, source: "flag" } }, holding: [a.dir] }));
  let during: string[] | undefined;
  const r = await cli(f, ["up", "--tree", "feat", "--tree", `main=${b.dir}`], {
    step: (at) => {
      if (at === "recorded") during = JSON.parse(fs.readFileSync(file, "utf8")).holding;
    },
  });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.deepEqual(during, [a.dir]);
});

test("4.7: sweep ends a starting record whose operation another pass already ended failed", async (t) => {
  const f = fixture(t);
  assert.equal((await cli(f, ["up"])).code, 0);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const op = createOp(env, "up", "shop.main", new Date(START), undefined, 2147483646);
  oldOps(env, new Date(START + 1000), 60_000);
  assert.equal(readOp(env, op.id)?.state, "failed");
  const file = path.join(f.home, "environments", "shop.main", "state.json");
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), state: "starting", op: op.id }));
  assert.equal((await cli(f, ["sweep", "--json"])).code, 0);
  assert.equal((await cli(f, ["status", "shop.main", "--json"])).json().environment.state, "failed");
});

// The MCP proposal and screenshot-ask stores and the handoff briefs write what
// someone else wrote (a proposed prompt, a reason, a session brief) below a
// root. A folder on the way renamed away and replaced by a link (a junction on
// Windows) after the folders were checked must not redirect a write or a
// delete out of that root. Helpers are the ones in confined-write.test.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { ProposalStore, proposalsDir } from "../src/link/proposals.js";
import { ShotStore, shotsDir } from "../src/link/shots.js";
import { cleanupBrief, handoffDir, sweepBriefs, writeBrief } from "../src/handoff.js";
import { ROOT } from "../src/profiles.js";
const heldSkip = { skip: process.platform === "win32" ? "the write runs inside the folder held as the working directory, which Windows refuses to rename (tests/confined-held.test.ts measures that refusal), so this swap cannot happen there" : false };

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const WIN = process.platform === "win32";

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

function swapForLink(folder: string, elsewhere: string): void {
  nodeFs.renameSync(folder, `${folder}.moved`);
  nodeFs.symlinkSync(elsewhere, folder, "junction");
}

/** Puts `folder` back after a swap, so a shared root is left as it was. */
function unswap(folder: string): void {
  if (fs.lstatSync(folder).isSymbolicLink()) fs.rmSync(folder, { force: true });
  if (process.platform === "win32" && fs.existsSync(folder)) fs.rmdirSync(folder);
  if (fs.existsSync(`${folder}.moved`)) fs.renameSync(`${folder}.moved`, folder);
}

type Patched = "openSync" | "writeFileSync" | "readFileSync" | "readdirSync";

/**
 * Runs `fn` with `swap()` done by "another process" right before the first
 * call of any of `names` on a path below `under` that `match` accepts: after
 * every check the code made of its folders, before the file is touched.
 */
async function swappedOn<T>(names: readonly Patched[], under: string, match: RegExp, swap: () => void, fn: () => T | Promise<T>): Promise<T> {
  const fsAny = nodeFs as unknown as Record<string, (...a: unknown[]) => unknown>;
  const real = new Map(names.map((n) => [n, fsAny[n]!] as const));
  let done = false;
  for (const [name, orig] of real) {
    fsAny[name] = function (this: unknown, p: unknown, ...rest: unknown[]) {
      // A plain name is resolved against the working directory: the confined write opens it inside the held folder.
      const abs = typeof p === "string" ? path.resolve(p) : null;
      if (!done && abs !== null && abs.startsWith(under) && match.test(abs)) {
        done = true;
        swap();
      }
      return orig.call(this, p, ...rest);
    };
  }
  syncBuiltinESMExports();
  try {
    const out = await fn();
    assert.ok(done, `the swap ran: the code called ${names.join(" or ")} below the root`);
    return out;
  } finally {
    for (const [name, orig] of real) fsAny[name] = orig;
    syncBuiltinESMExports();
  }
}

/** Before a temp file is opened or written: the moment after the folder checks. */
const beforeTmp = <T>(under: string, swap: () => void, fn: () => T) => swappedOn(["openSync", "writeFileSync"], under, /\.tmp$/, swap, fn);

const CHANGED = /symlink|outside|changed/;
const START = { kind: "start" as const, cwd: os.tmpdir(), account: null, prompt: "please look at the build" };
const ASK = { account: "claude/work", session: "claude/work/0b6f1c2e-1111-4222-8333-944455556677", client: "tester", reason: "the settings window" };
const UID = "0b6f1c2e-1111-4222-8333-944455556677";
const DAY = 24 * 3_600_000;


for (const folder of ["mcp", path.join("mcp", "proposals")]) {
  test(`a proposal is not written behind ${folder} swapped for a link after the check`, heldSkip, async () => {
    const root = realTmp("asw-more-root-");
    const elsewhere = realTmp("asw-more-elsewhere-");
    fs.mkdirSync(path.join(elsewhere, "proposals"));
    fs.mkdirSync(proposalsDir(root), { recursive: true });
    const store = new ProposalStore(proposalsDir(root));
    await beforeTmp(root, () => swapForLink(path.join(root, folder), elsewhere), () => {
      assert.throws(() => store.propose({ client: "tester", what: START }), CHANGED);
    });
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  });
}

test("a proposal in the state root's own store is not written behind mcp/ swapped for a link", heldSkip, async () => {
  const elsewhere = realTmp("asw-more-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "proposals"));
  fs.mkdirSync(proposalsDir(), { recursive: true });
  const mcp = path.join(ROOT, "mcp");
  try {
    // The state root may be reached through a link of its own (macOS /var), so match on the folders below it.
    await swappedOn(["openSync", "writeFileSync"], "", /mcp[\\/]proposals[\\/][^\\/]*\.tmp$/, () => swapForLink(mcp, elsewhere), () => {
      assert.throws(() => new ProposalStore().propose({ client: "tester", what: START }), CHANGED);
    });
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  } finally {
    unswap(mcp);
  }
});

test("with no swap a proposal is written, read, decided and pruned as before", () => {
  const root = realTmp("asw-more-root-");
  let now = Date.parse("2026-12-01T10:00:00Z");
  const store = new ProposalStore(proposalsDir(root), () => now);
  const p = store.propose({ client: "tester", what: START });
  const file = path.join(proposalsDir(root), `${p.id}.json`);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).what.prompt, START.prompt);
  if (!WIN) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(proposalsDir(root)).filter((f) => !f.endsWith(".lock")), [`${p.id}.json`], "no temp file left");
  assert.equal(store.get(p.id)?.state, "pending");
  assert.equal(store.decide(p.id, "decline", "cli").applied, true);
  assert.equal(store.list()[0]?.state, "declined");
  now += 8 * DAY;
  assert.equal(store.prune(), 1);
  assert.equal(fs.existsSync(file), false);
});

test("pruning proposals does not delete behind proposals/ swapped for a link after the check", async () => {
  const root = realTmp("asw-more-root-");
  const elsewhere = realTmp("asw-more-elsewhere-");
  let now = Date.parse("2026-12-01T10:00:00Z");
  const store = new ProposalStore(proposalsDir(root), () => now);
  const p = store.propose({ client: "tester", what: START });
  store.decide(p.id, "decline", "cli");
  // Someone else's copy behind the link, a valid old proposal the prune would take.
  fs.copyFileSync(path.join(proposalsDir(root), `${p.id}.json`), path.join(elsewhere, `${p.id}.json`));
  now += 8 * DAY;
  // Right before the first record is opened for reading: after the lock and every folder check.
  await swappedOn(["openSync"], root, /\.json$/, () => swapForLink(proposalsDir(root), elsewhere), () => {
    try {
      store.prune();
    } catch (e) {
      assert.match((e as Error).message, CHANGED);
    }
  });
  assert.ok(fs.existsSync(path.join(elsewhere, `${p.id}.json`)), "the file behind the link is still there");
});


for (const folder of ["mcp", path.join("mcp", "shots")]) {
  test(`a screenshot ask is not written behind ${folder} swapped for a link after the check`, heldSkip, async () => {
    const root = realTmp("asw-more-root-");
    const elsewhere = realTmp("asw-more-elsewhere-");
    fs.mkdirSync(path.join(elsewhere, "shots"));
    fs.mkdirSync(shotsDir(root), { recursive: true });
    const store = new ShotStore(shotsDir(root));
    await beforeTmp(root, () => swapForLink(path.join(root, folder), elsewhere), () => {
      assert.throws(() => store.ask(ASK), CHANGED);
    });
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  });
}

test("a screenshot decision is not written behind shots/ swapped for a link after the check", heldSkip, async () => {
  const root = realTmp("asw-more-root-");
  const elsewhere = realTmp("asw-more-elsewhere-");
  const store = new ShotStore(shotsDir(root));
  const s = store.ask(ASK);
  fs.copyFileSync(path.join(shotsDir(root), `${s.id}.json`), path.join(elsewhere, `${s.id}.json`));
  const before = fs.readFileSync(path.join(elsewhere, `${s.id}.json`), "utf8");
  await beforeTmp(root, () => swapForLink(shotsDir(root), elsewhere), () => {
    assert.throws(() => store.decide(s.id, "dismissed"), CHANGED);
  });
  assert.deepEqual(filesBelow(elsewhere), [path.join(elsewhere, `${s.id}.json`)], "no new file behind the link");
  assert.equal(fs.readFileSync(path.join(elsewhere, `${s.id}.json`), "utf8"), before, "the file behind the link is unchanged");
});

test("with no swap a screenshot ask is written, decided and pruned as before", () => {
  const root = realTmp("asw-more-root-");
  let now = Date.parse("2026-12-01T10:00:00Z");
  const store = new ShotStore(shotsDir(root), () => now);
  const s = store.ask(ASK);
  const file = path.join(shotsDir(root), `${s.id}.json`);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).reason, ASK.reason);
  if (!WIN) {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(shotsDir(root)).mode & 0o777, 0o700);
  }
  assert.deepEqual(fs.readdirSync(shotsDir(root)).filter((f) => !f.endsWith(".lock")), [`${s.id}.json`], "no temp file left");
  assert.equal(store.decide(s.id, "answered").applied, true);
  assert.equal(store.get(s.id)?.state, "answered");
  now += 8 * DAY;
  assert.equal(store.prune(), 1);
  assert.equal(fs.existsSync(file), false);
});

test("pruning screenshot asks does not delete behind shots/ swapped for a link after the check", async () => {
  const root = realTmp("asw-more-root-");
  const elsewhere = realTmp("asw-more-elsewhere-");
  let now = Date.parse("2026-12-01T10:00:00Z");
  const store = new ShotStore(shotsDir(root), () => now);
  const s = store.ask(ASK);
  store.decide(s.id, "dismissed");
  fs.copyFileSync(path.join(shotsDir(root), `${s.id}.json`), path.join(elsewhere, `${s.id}.json`));
  now += 8 * DAY;
  await swappedOn(["readdirSync"], root, /shots$/, () => swapForLink(shotsDir(root), elsewhere), () => {
    try {
      store.prune();
    } catch (e) {
      assert.match((e as Error).message, CHANGED);
    }
  });
  assert.ok(fs.existsSync(path.join(elsewhere, `${s.id}.json`)), "the file behind the link is still there");
});


for (const folder of [".agent-switch", path.join(".agent-switch", "handoff")]) {
  test(`a handoff brief is not written behind ${folder} swapped for a link after the check`, heldSkip, async () => {
    const cfg = realTmp("asw-more-cfg-");
    const elsewhere = realTmp("asw-more-elsewhere-");
    fs.mkdirSync(path.join(elsewhere, "handoff"));
    handoffDir(cfg);
    await beforeTmp(cfg, () => swapForLink(path.join(cfg, folder), elsewhere), () => {
      assert.throws(() => writeBrief(cfg, UID, "# Handoff\n\nprivate brief\n"), CHANGED);
    });
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  });
}

test("with no swap a handoff brief is written, swept and cleaned up as before", () => {
  const cfg = realTmp("asw-more-cfg-");
  const p = writeBrief(cfg, UID, "# Handoff\n\nbrief\n");
  assert.equal(p, path.join(cfg, ".agent-switch", "handoff", `${UID}.md`));
  assert.equal(p, path.join(handoffDir(cfg), `${UID}.md`));
  assert.equal(fs.readFileSync(p, "utf8"), "# Handoff\n\nbrief\n");
  if (!WIN) assert.equal(fs.statSync(p).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(handoffDir(cfg)), [`${UID}.md`], "no temp file left");
  // A second write of the same session replaces the brief.
  writeBrief(cfg, UID, "second\n");
  assert.equal(fs.readFileSync(p, "utf8"), "second\n");
  assert.equal(sweepBriefs(cfg, Date.now() + 2 * DAY), 1);
  writeBrief(cfg, UID, "third\n");
  cleanupBrief(p);
  assert.equal(fs.existsSync(p), false);
  assert.throws(() => writeBrief(cfg, "../escape", "x"), /plain name/);
});

test("sweeping briefs does not delete behind handoff/ swapped for a link after the check", async () => {
  const cfg = realTmp("asw-more-cfg-");
  const elsewhere = realTmp("asw-more-elsewhere-");
  const dir = handoffDir(cfg);
  const theirs = path.join(elsewhere, "old.md");
  fs.writeFileSync(theirs, "someone else's");
  fs.utimesSync(theirs, new Date(1_000_000), new Date(1_000_000));
  await swappedOn(["readdirSync"], cfg, /handoff$/, () => swapForLink(dir, elsewhere), () => {
    try {
      sweepBriefs(cfg, Date.now());
    } catch (e) {
      assert.match((e as Error).message, CHANGED);
    }
  });
  assert.ok(fs.existsSync(theirs), "the file behind the link is still there");
});

test("cleaning up a brief does not delete behind handoff/ swapped for a link", () => {
  const cfg = realTmp("asw-more-cfg-");
  const elsewhere = realTmp("asw-more-elsewhere-");
  const p = writeBrief(cfg, UID, "brief\n");
  fs.writeFileSync(path.join(elsewhere, `${UID}.md`), "someone else's");
  swapForLink(handoffDir(cfg), elsewhere);
  cleanupBrief(p);
  assert.ok(fs.existsSync(path.join(elsewhere, `${UID}.md`)), "the file behind the link is still there");
});


// store-root 3.2 / 3.3: reads, deletes, the folder mode and the lock go through the folder as checked.

/** A store folder at `dir` that is a link to `target`, which holds one valid record written by a real store. */
function linkedStore(dir: string, target: string): void {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  nodeFs.symlinkSync(target, dir, "junction");
}

test("store-root 3.2: a proposals folder that is a link: list and get return nothing from behind it", () => {
  const root = realTmp("asw-more-root-");
  const elsewhere = realTmp("asw-more-elsewhere-");
  const theirs = new ProposalStore(path.join(elsewhere, "p")).propose({ client: "tester", what: START });
  linkedStore(proposalsDir(root), path.join(elsewhere, "p"));
  const store = new ProposalStore(proposalsDir(root));
  assert.deepEqual(store.list(), [], "nothing is listed through the link");
  assert.equal(store.get(theirs.id), null, "nothing is read through the link");
  assert.throws(() => store.decide(theirs.id, "decline", "cli"), /symlink|no proposal/);
  assert.equal(new ProposalStore(path.join(elsewhere, "p")).get(theirs.id)?.state, "pending", "the record behind the link is unchanged");
});

test("store-root 3.2: a parent of the state root's proposals folder that is a link: list and get return nothing", () => {
  const elsewhere = realTmp("asw-more-elsewhere-");
  const theirs = new ProposalStore(path.join(elsewhere, "mcp", "proposals")).propose({ client: "tester", what: START });
  const mcp = path.join(ROOT, "mcp");
  fs.mkdirSync(mcp, { recursive: true });
  swapForLink(mcp, path.join(elsewhere, "mcp"));
  try {
    const store = new ProposalStore();
    assert.deepEqual(store.list(), []);
    assert.equal(store.get(theirs.id), null);
  } finally {
    unswap(mcp);
  }
});

test("store-root 3.2: a shots folder that is a link: list and get return nothing from behind it", () => {
  const root = realTmp("asw-more-root-");
  const elsewhere = realTmp("asw-more-elsewhere-");
  const theirs = new ShotStore(path.join(elsewhere, "s")).ask(ASK);
  linkedStore(shotsDir(root), path.join(elsewhere, "s"));
  const store = new ShotStore(shotsDir(root));
  assert.deepEqual(store.list(), [], "nothing is listed through the link");
  assert.equal(store.get(theirs.id), null, "nothing is read through the link");
  assert.throws(() => store.decide(theirs.id, "dismissed"), /symlink|no screenshot ask/);
  assert.equal(new ShotStore(path.join(elsewhere, "s")).get(theirs.id)?.state, "pending", "the record behind the link is unchanged");
});

test("store-root 3.2: a parent of the state root's shots folder that is a link: list and get return nothing", () => {
  const elsewhere = realTmp("asw-more-elsewhere-");
  const theirs = new ShotStore(path.join(elsewhere, "mcp", "shots")).ask(ASK);
  const mcp = path.join(ROOT, "mcp");
  fs.mkdirSync(mcp, { recursive: true });
  swapForLink(mcp, path.join(elsewhere, "mcp"));
  try {
    const store = new ShotStore();
    assert.deepEqual(store.list(), []);
    assert.equal(store.get(theirs.id), null);
  } finally {
    unswap(mcp);
  }
});

test("store-root 3.2: listing screenshot asks never changes the mode of a folder behind a link", () => {
  const root = realTmp("asw-more-root-");
  const target = realTmp("asw-more-elsewhere-");
  if (!WIN) fs.chmodSync(target, 0o755);
  linkedStore(shotsDir(root), target);
  assert.deepEqual(new ShotStore(shotsDir(root)).list(), []);
  if (!WIN) assert.equal(fs.statSync(target).mode & 0o777, 0o755, "the folder behind the link keeps its mode");
});

test("store-root 3.2: listing screenshot asks still tightens the store's own folder", { skip: WIN ? "Windows has no folder modes" : false }, () => {
  const root = realTmp("asw-more-root-");
  fs.mkdirSync(shotsDir(root), { recursive: true, mode: 0o755 });
  fs.chmodSync(shotsDir(root), 0o755);
  new ShotStore(shotsDir(root)).list();
  assert.equal(fs.statSync(shotsDir(root)).mode & 0o777, 0o700);
});

for (const [kind, make, dirOf, lockName] of [
  ["proposals", (d: string) => new ProposalStore(d), proposalsDir, "proposals.lock"],
  ["screenshot asks", (d: string) => new ShotStore(d), shotsDir, "shots.lock"],
] as const) {
  test(`store-root 3.3: ${kind}: a store folder moved while locked keeps the lock another writer made in its place`, () => {
    const root = realTmp("asw-more-root-");
    const dir = dirOf(root);
    fs.mkdirSync(dir, { recursive: true });
    const store = make(dir) as unknown as { locked<T>(fn: () => T): T };
    store.locked(() => {
      assert.ok(fs.existsSync(path.join(dir, lockName)), "the lock is held under its usual name");
      fs.renameSync(dir, `${dir}.moved`);
      fs.mkdirSync(dir);
      fs.mkdirSync(path.join(dir, lockName));
    });
    assert.ok(fs.existsSync(path.join(dir, lockName)), "the other writer's lock is still there");
  });

  test(`store-root 3.3: ${kind}: with no move the lock is released`, () => {
    const root = realTmp("asw-more-root-");
    const dir = dirOf(root);
    fs.mkdirSync(dir, { recursive: true });
    (make(dir) as unknown as { locked<T>(fn: () => T): T }).locked(() => undefined);
    assert.equal(fs.existsSync(path.join(dir, lockName)), false);
  });
}

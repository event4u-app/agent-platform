// road-to-a-crowd-that-asks-before-it-arrives 2.4 (lane crowdconfirm, contract
// step 6): `crowd answer --start --from-window` starts a run only with the proof
// the app's Rust side writes after its native dialog. Every case runs in a
// temporary folder; no real agent session and no real state are touched.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { answerRun } from "../src/commands/crowd.js";
import { CONFIRM_ENV, consumeProof, removeProof, sweepProofs, takeConfirmToken } from "../src/crowd-confirm.js";
import { addRun, findRun, updateRun, type CrowdRun } from "../src/crowd-runs.js";
import { crowdHostFacts, windowRefusal } from "../src/crowd-answerer.js";
import { NO_FACTS, readProcessTable } from "../src/start-mode.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const WIN = process.platform === "win32";
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const posix = WIN ? "crowd runs never start on Windows" : false;

const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const token = () => randomBytes(32).toString("hex");
const sha = (t: string) => createHash("sha256").update(t, "ascii").digest("hex");

type Facts = Pick<CrowdRun, "id" | "origin" | "path" | "hosts" | "load" | "visit">;

function proof(run: Facts, t: string, over: Record<string, unknown> = {}, now = Date.now()) {
  return {
    schema: 1,
    run: run.id,
    sha256: sha(t),
    created: now,
    expires: now + 60_000,
    origin: run.origin,
    path: run.path,
    visitors: run.load.planned.visitors,
    seconds: run.load.planned.seconds,
    visitSha: run.visit.sha,
    hosts: run.hosts,
    ...over,
  };
}

function writeProof(dir: string, run: Facts, t: string, over: Record<string, unknown> = {}): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${run.id}.json`);
  fs.writeFileSync(file, JSON.stringify(proof(run, t, over)), { mode: 0o600 });
  return file;
}

let n = 0;
function facts(): Facts {
  const id = `cr-20261208-${(0xb00000 + n++).toString(16)}`;
  return {
    id,
    origin: "http://127.0.0.1:4173",
    path: "/shop",
    hosts: ["127.0.0.1:4173", "localhost:9000"],
    load: { planned: { visitors: 5, model: "closed", seconds: 30, estimatedRequests: 30, writes: false } },
    visit: { file: "visits/shop.spec.ts", sha: "a".repeat(64) },
  } as Facts;
}

const refused = (out: { ok: true } | { refused: string }): string => ("refused" in out ? out.refused : assert.fail("expected a refusal"));

// ---- the proof itself (consumeProof) -------------------------------------------------

test("a valid proof passes once and is consumed", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  const run = facts();
  const t = token();
  const file = writeProof(dir, run, t);
  assert.deepEqual(consumeProof(run, t, { dir }), { ok: true });
  assert.equal(fs.existsSync(file), false, "consumed");
  assert.deepEqual(fs.readdirSync(dir), [], "no claimed leftover");
  assert.match(refused(consumeProof(run, t, { dir })), /missing or already used/, "a used proof never works twice");
});

test("no token is refused, and a proof on disk is left alone", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  const run = facts();
  const file = writeProof(dir, run, token());
  assert.match(refused(consumeProof(run, undefined, { dir })), /missing/);
  assert.match(refused(consumeProof(run, "", { dir })), /missing/);
  assert.equal(fs.existsSync(file), true);
});

test("a token without a proof file is refused", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  assert.match(refused(consumeProof(facts(), token(), { dir })), /missing or already used/);
});

test("a forged token (another hash) is refused and does not burn the person's proof", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  const run = facts();
  const good = token();
  const file = writeProof(dir, run, good);
  for (const bad of [token(), "zz", good.toUpperCase(), `${good}0`]) assert.match(refused(consumeProof(run, bad, { dir })), /does not match/);
  assert.equal(fs.existsSync(file), true, "the valid proof survives a wrong token");
  assert.deepEqual(consumeProof(run, good, { dir }), { ok: true });
});

test("an expired proof, one that lives too long, and one created in the future are refused and consumed", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  const now = Date.now();
  for (const [over, why] of [
    [{ created: now - 70_000, expires: now - 10_000 }, /expired/],
    [{ created: now - 1000, expires: now }, /expired/],
    [{ created: now, expires: now + 120_001 }, /does not match/],
    [{ created: now + 60_000, expires: now + 70_000 }, /does not match/],
  ] as const) {
    const run = facts();
    const t = token();
    const file = writeProof(dir, run, t, over);
    assert.match(refused(consumeProof(run, t, { dir, now })), why, JSON.stringify(over));
    assert.equal(fs.existsSync(file), false, "a matching token consumes its proof, even a refused one");
  }
});

test("a proof whose facts differ from the run is refused (visitors, seconds, origin, path, visit sha, run id, schema)", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  for (const over of [{ visitors: 6 }, { seconds: 31 }, { origin: "http://127.0.0.1:4174" }, { path: "/admin" }, { visitSha: "b".repeat(64) }, { run: "cr-20261208-ffffff" }, { schema: 2 }, { visitors: "5" }]) {
    const run = facts();
    const t = token();
    writeProof(dir, run, t, over);
    assert.match(refused(consumeProof(run, t, { dir })), /does not match/, JSON.stringify(over));
  }
});

test("a proof's hosts must equal the run's hosts exactly (same items, same order); missing or different is refused", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  for (const over of [{ hosts: undefined }, { hosts: [] }, { hosts: ["127.0.0.1:4173"] }, { hosts: ["localhost:9000", "127.0.0.1:4173"] }, { hosts: ["127.0.0.1:4173", "localhost:9000", "evil.test:443"] }, { hosts: "127.0.0.1:4173,localhost:9000" }, { hosts: ["127.0.0.1:4173", "LOCALHOST:9000"] }]) {
    const run = facts();
    const t = token();
    writeProof(dir, run, t, over);
    assert.match(refused(consumeProof(run, t, { dir })), /does not match/, JSON.stringify(over));
  }
  const run = facts();
  const t = token();
  writeProof(dir, run, t);
  assert.deepEqual(consumeProof(run, t, { dir }), { ok: true });
});

test("a proof up to 16384 bytes is read (a long path and many hosts); a larger file is refused", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  const big = (): Facts => ({ ...facts(), path: `/${"p".repeat(2047)}`, hosts: Array.from({ length: 40 }, (_, i) => `h${i}.${"a".repeat(180)}.test:443`) });
  const run = big();
  const t = token();
  const file = writeProof(dir, run, t);
  const size = fs.statSync(file).size;
  assert.ok(size > 4096 && size <= 16384, String(size));
  assert.deepEqual(consumeProof(run, t, { dir }), { ok: true });
  const over = { ...big(), hosts: Array.from({ length: 80 }, (_, i) => `h${i}.${"a".repeat(200)}.test:443`) };
  const t2 = token();
  const file2 = writeProof(dir, over, t2);
  assert.ok(fs.statSync(file2).size > 16384);
  assert.match(refused(consumeProof(over, t2, { dir })), /does not match/);
});

test("a symlinked proof folder or proof file is refused", { skip: WIN ? "symlinks need privileges on Windows" : false }, () => {
  const base = tmp("crowd-confirm-");
  const real = path.join(base, "elsewhere");
  const run = facts();
  const t = token();
  writeProof(real, run, t);
  const dir = path.join(base, "crowd-confirm");
  fs.symlinkSync(real, dir);
  assert.match(refused(consumeProof(run, t, { dir })), /not a plain folder/);
  assert.equal(fs.existsSync(path.join(real, `${run.id}.json`)), true);

  const dir2 = path.join(base, "crowd-confirm-2");
  fs.mkdirSync(dir2);
  fs.symlinkSync(path.join(real, `${run.id}.json`), path.join(dir2, `${run.id}.json`));
  assert.match(refused(consumeProof(run, t, { dir: dir2 })), /does not match/);
});

test("the sweep removes expired proofs and old unreadable files, and keeps a live proof", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  const now = Date.now();
  const live = writeProof(dir, facts(), token());
  const expired = writeProof(dir, facts(), token(), { created: now - 70_000, expires: now - 10_000 });
  const freshJunk = path.join(dir, "half-written.tmp");
  fs.writeFileSync(freshJunk, "{");
  const oldJunk = path.join(dir, "old.tmp");
  fs.writeFileSync(oldJunk, "{");
  const old = new Date(now - 11 * 60_000);
  fs.utimesSync(oldJunk, old, old);
  sweepProofs(dir, now);
  assert.equal(fs.existsSync(live), true);
  assert.equal(fs.existsSync(expired), false);
  assert.equal(fs.existsSync(freshJunk), true, "a file being written right now is not swept");
  assert.equal(fs.existsSync(oldJunk), false);
  // Each check sweeps too.
  const expired2 = writeProof(dir, facts(), token(), { created: now - 70_000, expires: now - 10_000 });
  consumeProof(facts(), token(), { dir, now });
  assert.equal(fs.existsSync(expired2), false);
});

test("removeProof takes a run's proof away, and only a run id's file", () => {
  const dir = path.join(tmp("crowd-confirm-"), "crowd-confirm");
  const run = facts();
  const file = writeProof(dir, run, token());
  removeProof("../../etc", dir);
  removeProof(run.id, dir);
  assert.equal(fs.existsSync(file), false);
  removeProof(run.id, dir);
  removeProof(run.id, path.join(dir, "absent"));
});

test("the token is read once from the environment and deleted from it", () => {
  const env: NodeJS.ProcessEnv = { [CONFIRM_ENV]: "abc", OTHER: "x" };
  assert.equal(takeConfirmToken(env), "abc");
  assert.equal(CONFIRM_ENV in env, false);
  assert.equal(env.OTHER, "x");
  assert.equal(takeConfirmToken(env), undefined);
});

// ---- answerRun in process: a valid proof lets the start go ahead ----------------------

test("answerRun --start --from-window with a valid proof starts the run and consumes the proof", { skip: posix }, async () => {
  const d = tmp("crowd-confirm-run-");
  const file = path.join(d, "crowd-runs.json");
  const dir = path.join(d, "crowd-confirm");
  const visitText = "test('v', async () => {});\n";
  fs.writeFileSync(path.join(d, "v.spec.ts"), visitText);
  const run: CrowdRun = {
    id: `cr-20261208-${(0xc00000 + n++).toString(16)}`,
    host: "127.0.0.1:4999",
    origin: "http://127.0.0.1:4999",
    path: "/",
    targetClass: "local",
    shares: null,
    hosts: ["127.0.0.1:4999"],
    visit: { file: "v.spec.ts", sha: createHash("sha256").update(visitText).digest("hex") },
    project: d,
    commit: null,
    runner: { name: "fixture", version: null },
    load: { planned: { visitors: 1, model: "closed", seconds: 1, estimatedRequests: 1, writes: false } },
    state: "asked",
    verdict: { verdict: "run", reason: "fixture" },
    askedAt: new Date().toISOString(),
  };
  const added = addRun(run, file);
  assert.ok("run" in added, JSON.stringify(added));
  const t = token();
  const proofFile = writeProof(dir, added.run, t);
  let launched = 0;
  await answerRun(
    run.id,
    { start: true, "from-window": true },
    {
      file,
      confirmDir: dir,
      runnerCheck: () => null,
      // The app's own call: off a terminal, no agent above it (this test may itself run below one).
      answererFacts: () => ({ tty: false, env: {}, host: NO_FACTS }),
      launch: (r) => {
        launched++;
        updateRun(r.id, (x) => ({ ...x, state: "running", startedAt: new Date().toISOString(), pgid: 2_147_000_000 }), file);
      },
      waitMs: 2000,
    },
    t,
  );
  assert.equal(launched, 1);
  assert.equal(findRun(run.id, file)!.answeredVia, "window");
  assert.equal(fs.existsSync(proofFile), false);
});

// ---- through the built CLI --------------------------------------------------------------

function home(): { home: string; project: string } {
  const h = tmp("crowd-confirm-cli-");
  const project = path.join(h, "proj");
  fs.mkdirSync(path.join(project, "visits"), { recursive: true });
  fs.writeFileSync(path.join(project, "visits", "shop.spec.ts"), "test('shop', async () => {});\n");
  return { home: h, project };
}

/**
 * Why the built CLI, started from this test process, refuses the window's path
 * (roadmap 3.5), or null. The child's parents are this process's, so a run of
 * the suite below an agent sees the refusal instead of the start's later gates;
 * the in-process tests cover both branches with fixed facts.
 */
const windowRefusedHere = (env: NodeJS.ProcessEnv): string | null =>
  windowRefusal({ tty: false, env, host: crowdHostFacts(readProcessTable(), process.pid) });

function cli(h: string, args: string[], extra: NodeJS.ProcessEnv = {}, cwd?: string) {
  const env: NodeJS.ProcessEnv = { ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h, NO_COLOR: "1", ...extra };
  if (!(CONFIRM_ENV in extra)) delete env[CONFIRM_ENV];
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: "utf8", env, stdio: ["pipe", "pipe", "pipe"] });
  return { out: r.stdout, err: r.stderr, status: r.status };
}

function ask(h: { home: string; project: string }): CrowdRun {
  const r = cli(h.home, ["crowd", "ask", "--url", "http://127.0.0.1:4173/shop", "--visitors", "5", "--seconds", "30", "--visit", "visits/shop.spec.ts", "--project", h.project, "--json"], {}, h.project);
  assert.equal(r.status, 0, r.err);
  return JSON.parse(r.out).run;
}

const stateOf = (h: string, id: string) => JSON.parse(fs.readFileSync(path.join(h, "crowd-runs.json"), "utf8")).runs.find((r: CrowdRun) => r.id === id).state;

test("CLI: --start --from-window without the proof is refused; the run stays asked", { ...gate, skip: gate.skip || posix }, () => {
  const h = home();
  const run = ask(h);
  const below = windowRefusedHere(process.env);
  const none = cli(h.home, ["crowd", "answer", run.id, "--start", "--from-window"]);
  assert.equal(none.status, 1);
  assert.match(none.err, below ? /the window's start is refused here/ : /window's confirmation is missing/);
  const noFile = cli(h.home, ["crowd", "answer", run.id, "--start", "--from-window"], { [CONFIRM_ENV]: token() });
  assert.equal(noFile.status, 1);
  assert.match(noFile.err, below ? /the window's start is refused here/ : /window's confirmation is missing or already used/);
  assert.equal(stateOf(h.home, run.id), "asked");
});

test("CLI: a valid proof passes the gate once (the start then meets the runner seam); reused, it is refused", { ...gate, skip: gate.skip || posix }, () => {
  const h = home();
  const run = ask(h);
  const t = token();
  const file = writeProof(path.join(h.home, "crowd-confirm"), run, t);
  const first = cli(h.home, ["crowd", "answer", run.id, "--start", "--from-window"], { [CONFIRM_ENV]: t });
  assert.equal(first.status, 1);
  if (windowRefusedHere(process.env)) {
    // This suite runs below an agent: the call is refused first and the proof is left for the person.
    assert.match(first.err, /the window's start is refused here/);
    assert.equal(fs.existsSync(file), true);
    assert.equal(stateOf(h.home, run.id), "asked");
    return;
  }
  assert.match(first.err, /Playwright is not installed/, "past the proof, the next gate speaks");
  assert.equal(fs.existsSync(file), false);
  const again = cli(h.home, ["crowd", "answer", run.id, "--start", "--from-window"], { [CONFIRM_ENV]: t });
  assert.equal(again.status, 1);
  assert.match(again.err, /missing or already used/);
  assert.equal(stateOf(h.home, run.id), "asked");
});

test("CLI: Windows keeps refusing every start before the proof", { ...gate, skip: gate.skip || (WIN ? false : "Windows only") }, () => {
  const h = home();
  const run = ask(h);
  const r = cli(h.home, ["crowd", "answer", run.id, "--start", "--from-window"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /not supported on Windows/);
});

test("CLI: --decline --from-window needs no proof", gate, () => {
  const h = home();
  const run = ask(h);
  const r = cli(h.home, ["crowd", "answer", run.id, "--decline", "--from-window"]);
  assert.equal(r.status, 0, r.err);
  assert.equal(stateOf(h.home, run.id), "declined");
});

test("CLI: the terminal path is unchanged (off a terminal and without the window flag it is refused as before)", gate, () => {
  const h = home();
  const run = ask(h);
  const r = cli(h.home, ["crowd", "answer", run.id, "--start"]);
  assert.equal(r.status, 1);
  assert.match(r.err, /needs the person: run it on a terminal/);
  assert.doesNotMatch(r.err, /confirmation/);
});

test("CLI: crowd remove removes the run's proof file", gate, () => {
  const h = home();
  const run = ask(h);
  const file = writeProof(path.join(h.home, "crowd-confirm"), run, token());
  const r = cli(h.home, ["crowd", "remove", run.id]);
  assert.equal(r.status, 0, r.err);
  assert.equal(fs.existsSync(file), false);
});

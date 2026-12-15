// road-to-two-environments-side-by-side 1.5: the process running a start is killed while a docker
// command it began still runs. The command outlives it; the next start waits for it, or refuses with
// the reason once the time the command was given is over, and never runs a second command against the
// same Compose project or database beside it. Against the FakeEngine, where the cut is exact: the start
// is cut off at a named call that never answers, the home is left as a killed process leaves it, and a
// real process of this test stands in for the command, so whether it still runs is read as for a real
// one. It is ended from inside the reopen's own clock (the moment the reopen first waits), not by timing.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { leftRunning, names, runningOneOffs, sameProcess } from "../src/in-flight.js";
import type { Engine, ExecResult } from "../src/engine.js";
import { cli, type Clock, type Fixture, filesBelow, fixture, MANIFEST, mkTree, type Result, START, TEMPLATE } from "./helpers.js";

const DEAD = 2147483646;
const ID = "shop.main";
const DB = "ae_shop_0_main";
const PROJECT = "ae-shop-0";
const MARIADB = MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`).replace("engine: postgres", "engine: mariadb");

function project(t: { after: (fn: () => void) => void }): Fixture {
  const f = fixture(t, MARIADB);
  fs.mkdirSync(path.join(f.main, "database"));
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (1);\n");
  return f;
}

/** A process that runs until it is ended: the stand-in for a docker command left running. */
// Records are matched against every process of the machine: the stand-in's arguments are this run's own, so the same
// suite running elsewhere on the machine (another checkout, another lane) is never taken for it.
const STAND_IN = `setInterval(() => {}, 1 << 30); // ${randomUUID()}`;

function command(t: { after: (fn: () => void | Promise<void>) => void }): ChildProcess {
  const child = spawn(process.execPath, ["-e", STAND_IN], { stdio: "ignore" });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((r) => child.once("exit", r));
      child.kill("SIGKILL");
      await gone;
    }
  });
  return child;
}

async function end(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise((r) => child.once("exit", r));
  child.kill("SIGKILL");
  await gone;
}

/** Waits until the engine cut the start off, then leaves the home as a killed process leaves it (the command records too). */
async function cutOff(f: Fixture, pending: Promise<unknown>): Promise<void> {
  let settled = false;
  void pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 5000 && !f.engine.cut && !settled; i++) await new Promise((r) => setImmediate(r));
  assert.ok(f.engine.cut, "the start reached the point it is cut off at");
  for (const file of filesBelow(f.home)) {
    if (file.endsWith(".lock")) fs.writeFileSync(file, `${DEAD} cut`);
    const dir = path.basename(path.dirname(file));
    if (dir === "ops" && file.endsWith(".json")) {
      const op = JSON.parse(fs.readFileSync(file, "utf8")) as { state: string; pid: number };
      if (op.state === "running") fs.writeFileSync(file, `${JSON.stringify({ ...op, pid: DEAD }, null, 2)}\n`);
    }
    if (dir === "commands") fs.writeFileSync(file, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(file, "utf8")), owner: DEAD })}\n`);
  }
  f.engine.cutOff = null;
}

const isCopy = (args: readonly string[]): boolean => args.some((a) => a.startsWith("SET FOREIGN_KEY_CHECKS=0;"));
const stateOf = (f: Fixture): Record<string, any> => JSON.parse(fs.readFileSync(path.join(f.home, "environments", ID, "state.json"), "utf8"));
const stepOf = (r: Result, step: string, status?: string): Record<string, any>[] => r.lines().filter((l) => l.event === "progress" && l.step === step && (!status || l.status === status));
/** A call that acts on the environment's Compose project or its database. */
const touches = (args: readonly string[], db = DB, project = PROJECT): boolean => args.some((a) => a === project || new RegExp(`\\b${db}\\b`).test(a));

/**
 * A clock that calls `at` once, the first time the run sleeps (a start sleeps only while it waits here): the moment the
 * reopen is waiting. Everything the engine was asked before that moment is kept for the test.
 */
function waitingClock(f: Fixture, at: () => void | Promise<void>, start = START): { clock: Clock; before: () => string[][] } {
  let t = start;
  let seen: string[][] | null = null;
  const clock = {
    get t() {
      return t;
    },
    set t(v: number) {
      if (seen === null) {
        seen = f.engine.calls.map((c) => c.args);
        void at();
      }
      t = v;
    },
  };
  return { clock, before: () => seen ?? [] };
}

test("1.5 killed while its MariaDB copy runs: the reopen waits for the command, runs nothing beside it, then checks the copy", async (t) => {
  const f = project(t);
  const left = command(t);
  f.engine.pidOf = (a) => (isCopy(a) ? (left.pid as number) : DEAD);
  f.engine.cutOff = { at: isCopy };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const cut = stateOf(f);
  f.engine.calls = [];

  const w = waitingClock(f, () => end(left));
  const again = await cli(f, ["up", "--json"], { clock: w.clock });
  assert.equal(again.code, 0, again.stdout + again.stderr);
  const waits = stepOf(again, "wait", "info");
  assert.equal(waits.length, 1, again.stdout);
  assert.match(waits[0]?.detail, new RegExp(`^waiting for a docker command left running by process ${DEAD}, which is gone \\(process ${left.pid}: docker exec .*SET FOREIGN_KEY_CHECKS=0;`));
  assert.match(waits[0]?.detail, /it was given until \S+, and nothing runs beside it$/);
  assert.deepEqual(w.before().filter((a) => touches(a)), [], "nothing ran against the Compose project or the database while the command ran");
  assert.ok(w.before().length < f.engine.calls.length, "the start went on once the command ended");
  assert.match(stepOf(again, "resume", "info")[0]?.detail, new RegExp(`operation ${cut.op} was cut off after `));
  assert.match(stepOf(again, "data", "done")[0]?.detail, /made again: the copy from shop_template_[0-9a-f]{10} cut off by operation \S+ at \S+ is not whole/);
  assert.equal(stateOf(f).state, "ready");
  assert.deepEqual(fs.readdirSync(path.join(f.home, "commands")), [], "the record of the command that ended is gone");
});

test("1.5 a command still running past the time it was given: the start refuses with the reason, stop and remove refuse too, the cut stays resumable", async (t) => {
  const f = project(t);
  const left = command(t);
  f.engine.pidOf = (a) => (isCopy(a) ? (left.pid as number) : DEAD);
  f.engine.cutOff = { at: isCopy };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const cut = stateOf(f);
  f.engine.calls = [];

  // The copy was given ten minutes from the cut start's clock; this reopen comes an hour later.
  const late = { t: START + 3_600_000 };
  const again = await cli(f, ["up", "--json"], { clock: late });
  assert.equal(again.code, 1, again.stdout + again.stderr);
  const result = again.lines().at(-1);
  assert.equal(result.state, "failed");
  assert.match(result.reason, new RegExp(`^wait: ${ID.replace(".", "\\.")} is not started: a docker command left running by process ${DEAD}, which is gone \\(process ${left.pid}: docker exec `));
  assert.match(result.reason, new RegExp(`still runs past the time it was given \\(\\S+\\); no second command runs beside it\\. Let it finish, or end it \\(kill ${left.pid}\\), then start again$`));
  assert.deepEqual(f.engine.calls.filter((c) => touches(c.args)).map((c) => c.args), [], "nothing ran against the Compose project or the database");
  const kept = stateOf(f);
  assert.equal(kept.progress?.op, cut.op, "the cut-off start's progress is put back, so the next start continues from it");
  assert.equal(kept.copying?.[0]?.database, DB, "and its copy stays marked to be checked");

  for (const act of [["stop", ID], ["remove", ID], ["repair", ID, "api"]]) {
    const r = await cli(f, [...act, "--json"], { clock: late });
    assert.equal(r.code, 3, `${act[0]}: ${r.stdout}${r.stderr}`);
    assert.match(r.json().error.message, new RegExp(`^${ID.replace(".", "\\.")}: a docker command left running by process ${DEAD}, which is gone \\(process ${left.pid}: .*\\) still runs; no second command runs beside it\\. Let it finish, or end it \\(kill ${left.pid}\\); agent-environment up ${ID.replace(".", "\\.")} waits for it$`), act[0]);
  }
  assert.deepEqual(f.engine.calls.filter((c) => touches(c.args)).map((c) => c.args), [], "stop, remove and repair ran nothing either");

  await end(left);
  const third = await cli(f, ["up", "--json"], { clock: { t: START + 7_200_000 } });
  assert.equal(third.code, 0, third.stdout + third.stderr);
  assert.match(stepOf(third, "resume", "info")[0]?.detail, new RegExp(`operation ${cut.op} was cut off after `), "the start continues from the cut, not from the refusal");
  assert.equal(stepOf(third, "wait").length, 0);
  assert.equal(stateOf(f).state, "ready");
});

test("1.5 the copy's client still works in the server container after its docker exec died: the reopen waits for it before it checks the copy", async (t) => {
  const f = project(t);
  // The docker exec on this machine is gone (default pid: none); its client in the container is not.
  f.engine.cutOff = { at: isCopy };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const client = `57 mariadb -u root -e SET FOREIGN_KEY_CHECKS=0; CREATE TABLE \`${DB}\`.\`plans\` LIKE \`shop_template_x\`.\`plans\`;`;
  // Not the database: another one whose name begins with it, and the server itself.
  f.engine.serverProcs = ["1 mariadbd", client, `58 mariadb -u root -e SELECT 1 FROM ${DB}2`];
  f.engine.calls = [];

  const w = waitingClock(f, () => void (f.engine.serverProcs = (f.engine.serverProcs ?? []).filter((l) => l !== client)));
  const again = await cli(f, ["up", "--json"], { clock: w.clock });
  assert.equal(again.code, 0, again.stdout + again.stderr);
  const waits = stepOf(again, "data", "info").filter((l) => /^waiting for /.test(l.detail));
  assert.equal(waits.length, 1, again.stdout);
  assert.match(waits[0]?.detail, new RegExp(`^waiting for a database client in shared-pg that still works on ${DB} \\(process 57 in the container: mariadb -u root -e SET FOREIGN_KEY_CHECKS=0; CREATE TABLE`));
  const sql = (a: readonly string[]): boolean => a[0] === "exec" && a.at(-1)?.startsWith("for p in /proc/") !== true && touches(a);
  assert.deepEqual(w.before().filter(sql), [], "the copy was neither checked nor dropped while its client worked");
  assert.match(stepOf(again, "data", "done")[0]?.detail, /made again: the copy from shop_template_[0-9a-f]{10} cut off by operation \S+ at \S+ is not whole/);
});

test("1.5 a client still working past the time the copy was given: the start refuses with the reason and the copy stays marked", async (t) => {
  const f = project(t);
  f.engine.cutOff = { at: isCopy };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  f.engine.serverProcs = [`57 mariadb -u root -e SET FOREIGN_KEY_CHECKS=0; CREATE TABLE \`${DB}\`.\`plans\` LIKE x`];
  f.engine.calls = [];

  const again = await cli(f, ["up", "--json"], { clock: { t: START + 3_600_000 } });
  assert.equal(again.code, 1, again.stdout + again.stderr);
  const result = again.lines().at(-1);
  assert.match(result.reason, new RegExp(`^data: ${ID.replace(".", "\\.")} is not started: a database client in shared-pg that still works on ${DB} \\(process 57 in the container: .*\\) still runs past the time it was given \\(\\S+\\); no second command runs beside it\\. Let it finish, or end it \\(docker exec shared-pg kill 57\\), then start again$`));
  const sql = (a: readonly string[]): boolean => a[0] === "exec" && a.at(-1)?.startsWith("for p in /proc/") !== true && touches(a, DB, "no-such-project");
  assert.deepEqual(f.engine.calls.filter((c) => sql(c.args)).map((c) => c.args), [], "the copy was neither checked nor dropped");
  assert.equal(stateOf(f).copying?.[0]?.database, DB, "the copy stays marked for the next start to check");
  assert.ok(stateOf(f).progress, "and the start stays one the next start continues");
});

test("1.5 a template build left running by a killed start of one tree: another tree's start waits for it before it reads the template", async (t) => {
  const f = project(t);
  mkTree(f, "feat");
  // The same seed, so both trees use one template.
  fs.cpSync(path.join(f.main, "database"), path.join(f.main, ".worktrees", "feat", "database"), { recursive: true });
  const left = command(t);
  const isBuild = (a: readonly string[]): boolean => a[0] === "compose" && a.includes("run") && a.some((x) => x.startsWith("DB_DATABASE="));
  f.engine.pidOf = (a) => (isBuild(a) ? (left.pid as number) : DEAD);
  f.engine.cutOff = { at: isBuild };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  assert.equal(f.engine.builds.length, 0, "the build was cut off before it answered");
  f.engine.calls = [];

  // The client left running still runs its seed container (1.6): both end together here, as a seed that finishes ends its client.
  const w = waitingClock(f, () => (f.engine.endSeeds(), end(left)));
  const other = await cli(f, ["up", "--tree", "feat", "--json"], { clock: w.clock });
  assert.equal(other.code, 0, other.stdout + other.stderr);
  const waits = stepOf(other, "data", "info").filter((l) => /^waiting for /.test(l.detail));
  assert.equal(waits.length, 2, other.stdout);
  assert.match(waits[0]?.detail, new RegExp(`^waiting for a docker command left running by process ${DEAD}, which is gone \\(process ${left.pid}: docker compose -p ${PROJECT} run --rm --no-deps -T -e DB_DATABASE=shop_template_[0-9a-f]{10}`));
  assert.match(waits[1]?.detail, /^waiting for the seed container ae-shop-[0-9]+-api-run-[0-9a-f]{12} of a template build that still runs on shop_template_[0-9a-f]{10} /);
  const template = /DB_DATABASE=(shop_template_[0-9a-f]{10})/.exec(waits[0]?.detail)?.[1] as string;
  assert.deepEqual(w.before().filter((a) => touches(a, template, "no-such-project")), [], "the template was neither read nor dropped while the build ran");
  assert.match(stepOf(other, "data", "done")[0]?.detail, /did not finish \(no record of it\); dropped it and built the template/);
});

test("1.5 a command names a database as a whole word only; withheld arguments name every one", () => {
  const rec = (args: string[] | null) => ({ schema: 1 as const, owner: 1, pid: 1, at: 0, until: 0, args });
  assert.equal(names(rec(["exec", "srv", "mariadb", "-e", `CREATE TABLE \`${DB}\`.\`t\` LIKE x`]), DB), true);
  assert.equal(names(rec(["compose", "-p", PROJECT, "run", "-e", `DB_DATABASE=${DB}`]), DB), true);
  assert.equal(names(rec(["exec", "srv", "mariadb", "-e", `SELECT 1 FROM ${DB}2`]), DB), false);
  assert.equal(names(rec(["exec", "srv", "mariadb", "-e", `SELECT 1 FROM x${DB}`]), DB), false);
  assert.equal(names(rec(null), DB), true);
});

test("1.5 a pid the system gave to a later process is not the command left running", { skip: process.platform === "win32" && "the age of a process is not read on Windows; a live pid counts there" }, async (t) => {
  const later = command(t);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sameProcess(later.pid as number, Date.now()), true, "a process begun before the record is the one recorded");
  // Recorded a minute before this process began: the pid was another process's then.
  assert.equal(sameProcess(later.pid as number, Date.now() - 60_000), false);
  await end(later);
  assert.equal(sameProcess(later.pid as number, Date.now()), false, "an ended process is not running");
});

test("1.5 review: remove --data and reset refuse while a copy's client still works in the server container", async (t) => {
  const f = project(t);
  f.engine.cutOff = { at: isCopy };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  const client = `57 mariadb -u root -e SET FOREIGN_KEY_CHECKS=0; CREATE TABLE \`${DB}\`.\`plans\` LIKE x`;
  f.engine.serverProcs = [client];
  f.engine.calls = [];

  for (const act of [["remove", ID, "--data"], ["reset", ID], ["stop", ID]]) {
    const r = await cli(f, [...act, "--json"], { tty: true });
    assert.equal(r.code, 3, `${act[0]}: ${r.stdout}${r.stderr}`);
    assert.match(r.json().error.message, new RegExp(`^${ID.replace(".", "\\.")}: a database client in shared-pg that still works on ${DB} \\(process 57 in the container: .*\\) still runs; no second command runs beside it\\. Let it finish, or end it \\(docker exec shared-pg kill 57\\); agent-environment up ${ID.replace(".", "\\.")} waits for it$`), act[0]);
  }
  const sql = (a: readonly string[]): boolean => a[0] === "exec" && a.at(-1)?.startsWith("for p in /proc/") !== true && touches(a, DB, "no-such-project");
  assert.deepEqual(f.engine.calls.filter((c) => sql(c.args) || touches(c.args, "no_such_database", PROJECT)).map((c) => c.args), [], "nothing ran against the database or the Compose project");

  f.engine.serverProcs = [];
  const gone = await cli(f, ["remove", ID, "--data", "--json"], { tty: true });
  assert.equal(gone.code, 0, gone.stdout + gone.stderr);
  assert.equal(f.engine.databases.has(DB), false, "once the client ended, the removal drops the database");
});

test("1.5 review: a command on the terminal left running (an action a person followed) is recorded too; stop refuses beside it", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  const left = command(t);
  const isLogs = (a: readonly string[]): boolean => a[0] === "compose" && a.includes("logs");
  f.engine.pidOf = (a) => (isLogs(a) ? (left.pid as number) : DEAD);
  f.engine.cutOff = { at: isLogs };
  const followed = cli(f, ["run", ID, "logs"], { tty: true });
  await cutOff(f, followed);
  assert.equal(f.engine.attached.length, 1, "the action ran on the terminal");
  f.engine.calls = [];

  const r = await cli(f, ["stop", ID, "--json"], { tty: true });
  assert.equal(r.code, 3, r.stdout + r.stderr);
  assert.match(r.json().error.message, new RegExp(`a docker command left running by process ${DEAD}, which is gone \\(process ${left.pid}: docker compose -p ${PROJECT} logs`));
  assert.deepEqual(f.engine.calls.filter((c) => touches(c.args, "no_such_database", PROJECT)).map((c) => c.args), []);
  await end(left);
  assert.equal((await cli(f, ["stop", ID, "--json"], { tty: true })).code, 0, "once it ended, the stop runs");
});

test("1.5 review: a server whose processes cannot be read is said, not taken as proof of no client", async (t) => {
  const f = project(t);
  f.engine.cutOff = { at: isCopy };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  f.engine.serverProcs = null;

  const again = await cli(f, ["up", "--json"]);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  const said = stepOf(again, "data", "info").map((l) => l.detail as string);
  assert.ok(said.includes(`the processes in shared-pg could not be read (no shell or no /proc there); a client a cut-off copy left working on ${DB} there would not be seen`), said.join("\n"));
});

test("1.5 review: a command record that cannot be read is removed once it is a minute old, a fresh one is left", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  const dir = path.join(f.home, "commands");
  fs.mkdirSync(dir, { recursive: true });
  const old = path.join(dir, "1-old.json");
  const fresh = path.join(dir, "1-fresh.json");
  fs.writeFileSync(old, "{not json");
  fs.writeFileSync(fresh, JSON.stringify({ schema: 1, owner: "x" }));
  const past = new Date(Date.now() - 120_000);
  fs.utimesSync(old, past, past);

  assert.equal((await cli(f, ["stop", ID, "--json"], { tty: true })).code, 0);
  assert.equal(fs.existsSync(old), false, "an unreadable record older than a minute is gone");
  assert.equal(fs.existsSync(fresh), true, "a younger one is left: a minute's grace before a file no run wrote is removed");
});

test("1.5 review: a record whose pid was never written is the process running exactly its arguments, or nothing", { skip: process.platform === "win32" && "processes are not looked up by their arguments on Windows; such a record counts until its time ends there" }, async (t) => {
  const f = project(t);
  const env = { EVENT4U_ENVIRONMENT_HOME: f.home };
  const dir = path.join(f.home, "commands");
  fs.mkdirSync(dir, { recursive: true });
  const running = command(t);
  const at = Date.now();
  const until = START + 3_600_000;
  // The stand-in runs `node -e <STAND_IN>`: a killed process recorded it and died before its pid.
  fs.writeFileSync(path.join(dir, "1-runs.json"), JSON.stringify({ schema: 1, owner: DEAD, pid: null, at, until, args: ["-e", STAND_IN] }));
  fs.writeFileSync(path.join(dir, "1-never.json"), JSON.stringify({ schema: 1, owner: DEAD, pid: null, at, until, args: ["compose", "-p", "ae-never-spawned-0", "up"] }));

  const left = leftRunning(env, new Date(START), () => true).map((l) => path.basename(l.file));
  assert.deepEqual(left, ["1-runs.json"], "the one whose arguments a live process runs counts, well before its time ends");
  assert.equal(fs.existsSync(path.join(dir, "1-never.json")), false, "one no process runs is gone at once, not waited for until its time ends");
  await end(running);
  assert.deepEqual(leftRunning(env, new Date(START), () => true), [], "once that process ended, the record is gone too");
});

// Two-environments 1.6: a group kill or a broken pipe ends the build's `docker compose run` client too. Its record is
// gone then (the pid is no process), and the seed container it began runs on in the engine, connected over the
// network; neither 1.5 check sees it. The FakeEngine leaves that container running where the build is cut off.
const isBuild = (a: readonly string[]): boolean => a[0] === "compose" && a.includes("run") && a.some((x) => x.startsWith("DB_DATABASE="));
const SEED = /the seed container (ae-shop-[0-9]+-api-run-[0-9a-f]{12}) of a template build that still runs on (shop_template_[0-9a-f]{10}) \(service api, begun 2026-12-12T09:00:00\.000Z\)/;

test("1.6 a template build whose client died while its seed runs on: another tree's start waits for the seed container, then builds", async (t) => {
  const f = project(t);
  mkTree(f, "feat");
  fs.cpSync(path.join(f.main, "database"), path.join(f.main, ".worktrees", "feat", "database"), { recursive: true });
  f.engine.cutOff = { at: isBuild };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  assert.equal(f.engine.builds.length, 0, "the build was cut off before it answered");
  assert.equal([...f.engine.containers.values()].filter((c) => c.labels["com.docker.compose.oneoff"] === "True").length, 1, "its seed container runs on");
  f.engine.calls = [];

  const w = waitingClock(f, () => f.engine.endSeeds());
  const other = await cli(f, ["up", "--tree", "feat", "--json"], { clock: w.clock });
  assert.equal(other.code, 0, other.stdout + other.stderr);
  const waits = stepOf(other, "data", "info").filter((l) => /^waiting for /.test(l.detail));
  assert.equal(waits.length, 1, other.stdout);
  const m = new RegExp(`^waiting for ${SEED.source}; it was given until 2026-12-12T09:30:00\\.000Z, and nothing runs beside it$`).exec(waits[0]?.detail);
  assert.ok(m, waits[0]?.detail);
  const template = m[2] as string;
  assert.deepEqual(w.before().filter((a) => touches(a, template, "no-such-project")), [], "the template was neither read nor dropped while the seed ran");
  assert.equal(f.engine.builds.length, 1, "one build: the reopen's, after the seed ended");
  assert.match(stepOf(other, "data", "done")[0]?.detail, /did not finish \(no record of it\); dropped it and built the template/);
});

test("1.6 a seed container still running past the time the build was given: the start refuses with the reason and touches no template", async (t) => {
  const f = project(t);
  f.engine.cutOff = { at: isBuild };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  f.engine.calls = [];

  // The build was given thirty minutes from the moment its seed began; this reopen comes an hour later.
  const late = await cli(f, ["up", "--json"], { clock: { t: START + 3_600_000 } });
  assert.equal(late.code, 1, late.stdout + late.stderr);
  const result = late.lines().at(-1);
  assert.equal(result.state, "failed");
  // Its own Compose project: the start waits before it acts at all (its create would make the project's network again under the seed).
  const m = new RegExp(`^wait: ${ID.replace(".", "\\.")} is not started: ${SEED.source} still runs past the time it was given \\(2026-12-12T09:30:00\\.000Z\\); no second command runs beside it\\. Let it finish, or end it \\(docker rm -f (ae-shop-[0-9]+-api-run-[0-9a-f]{12})\\), then start again$`).exec(result.reason);
  assert.ok(m, result.reason);
  assert.equal(m[1], m[3], "the container it names is the one to end");
  assert.deepEqual(f.engine.calls.map((c) => c.args).filter((a) => touches(a, m[2] as string, "no-such-project")), [], "the template was neither read nor dropped");
  assert.equal(f.engine.builds.length, 0, "no second build");

  // The acts refuse at once while it runs.
  for (const act of [["stop", ID], ["remove", ID, "--data"]]) {
    const r = await cli(f, [...act, "--json"], { tty: true });
    assert.equal(r.code, 3, `${act[0]}: ${r.stdout}${r.stderr}`);
    assert.match(r.json().error.message, new RegExp(`^${ID.replace(".", "\\.")}: ${SEED.source} still runs; no second command runs beside it\\. Let it finish, or end it \\(docker rm -f ${m[1]}\\); agent-environment up ${ID.replace(".", "\\.")} waits for it$`), act[0]);
  }
  assert.deepEqual(f.engine.calls.map((c) => c.args).filter((a) => touches(a, m[2] as string, PROJECT) && !(a[0] === "ps" || a[0] === "inspect")), [], "nothing ran against the template or the Compose project");
});

test("1.6 reset refuses at once while a seed container still runs on the template it would build", async (t) => {
  const f = project(t);
  mkTree(f, "feat");
  fs.cpSync(path.join(f.main, "database"), path.join(f.main, ".worktrees", "feat", "database"), { recursive: true });
  assert.equal((await cli(f, ["up", "--tree", "feat", "--json"])).code, 0, "the other tree runs on the template of the old seed");
  // A new seed in the main tree; its start is cut off while the build's seed runs, with its client gone.
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (2);\n");
  f.engine.cutOff = { at: isBuild };
  const first = cli(f, ["up", "--json"]);
  await cutOff(f, first);
  // The other tree takes the same new seed: its reset builds the template the seed container still works on.
  fs.cpSync(path.join(f.main, "database"), path.join(f.main, ".worktrees", "feat", "database"), { recursive: true });
  f.engine.calls = [];
  const builds = f.engine.builds.length;

  const r = await cli(f, ["reset", "shop.feat", "--json"], { tty: true });
  assert.equal(r.code, 3, r.stdout + r.stderr);
  const m = new RegExp(`^shop\\.feat: ${SEED.source} still runs; no second command runs beside it\\. Let it finish, or end it \\(docker rm -f (ae-shop-[0-9]+-api-run-[0-9a-f]{12})\\); agent-environment up shop\\.feat waits for it$`).exec(r.json().error.message);
  assert.ok(m, r.json().error.message);
  assert.deepEqual(f.engine.calls.map((c) => c.args).filter((a) => touches(a, m[2] as string, "no-such-project")), [], "the template was neither read nor dropped");
  assert.equal(f.engine.builds.length, builds, "no second build");
});

test("1.6 review: a one-off listing whose inspect answer is malformed or leaves a container out unexplained refuses; one confirmed gone is not waited for", async () => {
  const row = (id: string): object => ({ Id: id, Name: `/${id}`, Config: { Env: ["DB_DATABASE=t"], Labels: { "com.docker.compose.project": "p", "com.docker.compose.service": "seed" } }, State: { Running: true, StartedAt: "2026-12-12T09:00:00Z" } });
  const engine = (inspect: ExecResult): Engine => ({ run: async (a) => (a[0] === "ps" ? { code: 0, stdout: "aaa\nbbb\n", stderr: "" } : inspect) });
  await assert.rejects(runningOneOffs(engine({ code: 0, stdout: "not json", stderr: "" }), []), /could not be read/, "malformed output is not none");
  await assert.rejects(runningOneOffs(engine({ code: 0, stdout: "", stderr: "" }), []), /could not be read/, "an empty answer for listed containers is not none");
  await assert.rejects(runningOneOffs(engine({ code: 1, stdout: JSON.stringify([row("aaa")]), stderr: "permission denied" }), []), /could not be read/, "a container left out for another reason is not taken as gone");
  const gone = await runningOneOffs(engine({ code: 1, stdout: JSON.stringify([row("aaa")]), stderr: "Error: No such object: bbb" }), []);
  assert.deepEqual(gone?.map((c) => c.name), ["aaa"], "one that ended between the two calls is not waited for");
  assert.deepEqual(await runningOneOffs(engine({ code: 1, stdout: "[]", stderr: "Error: No such object: aaa\nError: No such object: bbb" }), []), []);
  // Second review pass: a failed exit with every row there, and a running row without what identifies it, are not trusted.
  await assert.rejects(runningOneOffs(engine({ code: 1, stdout: JSON.stringify([row("aaa"), row("bbb")]), stderr: "permission denied" }), []), /could not be read/, "a failed inspect is not trusted although every row came");
  const bare = { Id: "bbb", State: { Running: true, StartedAt: "2026-12-12T09:00:00Z" } };
  await assert.rejects(runningOneOffs(engine({ code: 0, stdout: JSON.stringify([row("aaa"), bare]), stderr: "" }), []), /could not be read/, "a running row without its name, labels or env is not taken as some other one-off");
});

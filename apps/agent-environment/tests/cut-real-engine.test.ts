// A start cut off on the real engine, only with AE_DOCKER_TESTS=1 (road-to-two-environments-side-
// by-side 1.4; the same cases on the FakeEngine are tests/resume-repair.test.ts, 1.2). The start runs
// in a process of its own (tests/cut-runner.ts) that holds at a named engine call; the test kills it
// there with SIGKILL, so the operation, the locks and the record are left as a killed process leaves
// them. The reopen runs in this process against the same home and the same MariaDB 11 server: it
// continues on the same slot, and a copy that was cut off is checked before it is trusted.
// It touches only what it created: its server container by name, and resources carrying its
// environments' labels.
import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { callerFrom } from "../src/caller.js";
import { main, realDeps } from "../src/cli.js";
import { listResources } from "../src/compose.js";
import { databaseName } from "../src/data.js";
import { DockerEngine } from "../src/engine.js";
import { dockerRun } from "./helpers.js";

const ON = process.env.AE_DOCKER_TESTS === "1";
const SKIP = !ON && "set AE_DOCKER_TESTS=1 to run against the container engine";
const IMAGE = "mariadb:11";
const RUNNER = fileURLToPath(new URL("./cut-runner.js", import.meta.url));

const COMPOSE = `services:
  app:
    image: busybox
    command: ["httpd", "-f", "-p", "8080", "-h", "/www"]
    volumes: ["./www:/www:ro"]
  seed:
    image: ${IMAGE}
    entrypoint: ["sh", "-c"]
    command: ["exit 0"]
`;

/** `wait`: a user lock the seed takes first (1.5), so the test holds the build running until it releases the lock. */
const manifest = (project: string, server: string, template: string, wait?: string): string => `version: 1
project: ${project}
compose:
  files: [compose.yml]
gateway:
  routes:
    - { path: /, service: app, port: 8080 }
env:
  seed:
    values: { DB_HOST: "{{db.main.host}}" }
data:
  server: { engine: mariadb, container: ${server}, template: ${template} }
  databases: [ { name: main } ]
  template:
    inputs: [seed]
    build:
      service: seed
      command: ["mariadb --skip-ssl -h \\"$DB_HOST\\" -u root \\"$DB_DATABASE\\" -e \\"${wait ? `DO GET_LOCK('${wait}', 600); ` : ""}CREATE TABLE t (id INT PRIMARY KEY, v VARCHAR(10)); INSERT INTO t VALUES (1, 'a'), (2, 'b')\\""]
      database_key: DB_DATABASE
lifetime: { lifetime: 30m }
`;

const engine = new DockerEngine();
const server = `aetest-cut-${randomBytes(3).toString("hex")}`;
let serverUp: Promise<void> | null = null;
let serverStarted = false;

/** One MariaDB 11 server for the file, started on first use and removed after the last test. */
function ensureServer(): Promise<void> {
  serverUp ??= (async () => {
    const r = await engine.run(["run", "-d", "--name", server, "--label", "pairtest=cut", "-e", "MARIADB_ALLOW_EMPTY_ROOT_PASSWORD=1", IMAGE], { timeoutMs: 600_000 });
    assert.equal(r.code, 0, r.stderr);
    serverStarted = true;
    for (let i = 0; ; i++) {
      // Over TCP: the image's first-run init answers on its socket with networking off.
      if ((await engine.run(["exec", server, "mariadb", "--protocol=tcp", "-h", "127.0.0.1", "-u", "root", "-e", "SELECT 1"])).code === 0) return;
      assert.ok(i < 120, "the server answers within two minutes");
      await new Promise((res) => setTimeout(res, 1000));
    }
  })();
  return serverUp;
}

after(async () => {
  // Only a container this file started: a name that was taken already is never removed.
  if (serverStarted) {
    const r = await engine.run(["rm", "-f", "-v", server]);
    assert.equal(r.code, 0, `the server ${server} and its volume are removed: ${r.stderr}`);
  }
});

async function sql(q: string): Promise<string> {
  const r = await engine.run(["exec", server, "mariadb", "-u", "root", "-N", "-B", "-e", q]);
  assert.equal(r.code, 0, r.stderr);
  return r.stdout.trim();
}

interface Run {
  project: string;
  suffix: string;
  home: string;
  root: string;
  id: string;
  db: string;
  /** The CLI in this process against the run's home; the --json lines and the exit code. */
  ae(args: string[]): Promise<{ code: number; out: string; lines: Record<string, any>[] }>;
  /** The CLI in this process, read while it runs (1.5: a reopen that waits); `aheadMs` moves its clock forward. */
  live(args: string[], aheadMs?: number): Live;
  /** Runner processes of this run; killed first when the test ends. */
  children: ChildProcess[];
  state(): Record<string, any>;
  slots(): { slot: number; env: string }[];
}

interface Live {
  lines(): Record<string, any>[];
  out(): string;
  done: Promise<number>;
  ended(): boolean;
}

async function setUp(t: { after: (fn: () => void | Promise<void>) => void }, o: { wait?: (suffix: string) => string } = {}): Promise<Run> {
  await ensureServer();
  const { suffix, portBase } = await dockerRun(1);
  const name = `aecut-${suffix}`;
  const id = `${name}.main`;
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "aecut-")));
  const children: ChildProcess[] = [];
  const project = path.join(root, name);
  fs.mkdirSync(path.join(project, ".git"), { recursive: true });
  fs.mkdirSync(path.join(project, "www"));
  fs.mkdirSync(path.join(project, "seed"));
  fs.writeFileSync(path.join(project, "www", "index.html"), "app ok\n");
  fs.writeFileSync(path.join(project, "seed", "rows.sql"), "two rows\n");
  fs.writeFileSync(path.join(project, "compose.yml"), COMPOSE);
  // A template of its own per run: nothing is shared between the tests of this file.
  fs.writeFileSync(path.join(project, "agent-environment.yml"), manifest(name, server, `aecut_${suffix}`, o.wait?.(suffix)));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "ports.base": portBase }));
  // One hook, in this order: the runner first (it may still be making things), then what it made, then the folder.
  t.after(async () => {
    for (const child of children) {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) continue;
      const gone = new Promise((res) => child.once("exit", res));
      child.kill("SIGKILL");
      await gone;
    }
    try {
      const owned = await listResources(engine, { owned: true, id });
      // The shared server first leaves the environment's networks: a network it is on cannot be removed.
      for (const n of owned.filter((x) => x.kind === "network")) await engine.run(["network", "disconnect", "-f", n.name, server]);
      for (const r of owned.filter((x) => x.kind === "container")) await engine.run(["rm", "-f", "-v", r.id]);
      for (const r of owned.filter((x) => x.kind !== "container")) {
        const rm = await engine.run([r.kind, "rm", r.name]);
        if (rm.code !== 0) process.stderr.write(`cut-real-engine: ${r.kind} ${r.name} stays: ${rm.stderr.trim()}\n`);
      }
      await sql(`DROP DATABASE IF EXISTS \`${databaseName(name, 0, "main")}\``);
      const tpls = (await sql(`SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE 'aecut\\_${suffix}\\_%'`)).split(/\s+/).filter(Boolean);
      for (const db of tpls) await sql(`DROP DATABASE IF EXISTS \`${db}\``);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  const env = { EVENT4U_ENVIRONMENT_HOME: home, HOME: root };
  const ae = async (args: string[]): Promise<{ code: number; out: string; lines: Record<string, any>[] }> => {
    let out = "";
    const io = { env, tty: false, out: (s: string) => (out += s), err: (s: string) => (out += s) };
    const real = realDeps(io);
    const deps = { ...real, cwd: project, caller: callerFrom({}, { agent: null }), spawnDetached: (a: string[]) => (a[0] === "__supervise" ? null : real.spawnDetached(a)) };
    const code = await main(args, io, deps);
    const lines = out.split("\n").filter((l) => l.startsWith("{\"")).map((l) => JSON.parse(l) as Record<string, any>);
    return { code, out, lines };
  };
  const live = (args: string[], aheadMs = 0): Live => {
    let out = "";
    let over = false;
    const io = { env, tty: false, out: (s: string) => void (out += s), err: (s: string) => void (out += s) };
    const real = realDeps(io);
    const deps = { ...real, now: () => new Date(Date.now() + aheadMs), cwd: project, caller: callerFrom({}, { agent: null }), spawnDetached: (a: string[]) => (a[0] === "__supervise" ? null : real.spawnDetached(a)) };
    const done = main(args, io, deps).finally(() => (over = true));
    return { out: () => out, lines: () => out.split("\n").filter((l) => l.startsWith("{\"")).map((l) => JSON.parse(l) as Record<string, any>), done, ended: () => over };
  };
  return {
    project,
    suffix,
    live,
    home,
    root,
    id,
    db: databaseName(name, 0, "main"),
    ae,
    children,
    state: () => JSON.parse(fs.readFileSync(path.join(home, "environments", id, "state.json"), "utf8")),
    slots: () => JSON.parse(fs.readFileSync(path.join(home, "slots.json"), "utf8")).slots,
  };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** `up` in a process of its own, held at `hold` and killed there; the process's pid. */
async function upKilledAt(r: Run, hold: "create" | "copy" | "copied"): Promise<number> {
  const child = fork(RUNNER, [hold, r.project, r.home, r.root, "--", "up", "--json"], { cwd: r.project, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  // A test that fails before the kill still ends the process, first in the run's cleanup.
  r.children.push(child);
  let out = "";
  child.stdout?.on("data", (b: Buffer) => (out += b.toString()));
  child.stderr?.on("data", (b: Buffer) => (out += b.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => child.once("exit", (code, signal) => res({ code, signal })));
  const reached = await new Promise<Record<string, unknown>>((res, rej) => {
    child.once("message", (m) => res(m as Record<string, unknown>));
    child.once("error", (e) => rej(e));
    child.once("exit", (code) => rej(new Error(`the start ended (${code}) before it reached ${hold}:\n${out}`)));
  });
  assert.equal(reached.held, hold, `the start reached ${hold}: ${JSON.stringify(reached)}\n${out}`);
  child.kill("SIGKILL");
  const end = await exited;
  assert.equal(end.signal, "SIGKILL");
  return child.pid as number;
}

const stepOf = (lines: Record<string, any>[], step: string, status: string): Record<string, any>[] => lines.filter((l) => l.event === "progress" && l.step === step && l.status === status);

/** The record left by the kill: a start still `starting`, its operation running under a pid no process has. */
function assertCutOff(r: Run, pid: number): Record<string, any> {
  assert.equal(alive(pid), false, "the start's process is gone");
  const cut = r.state();
  assert.equal(cut.state, "starting");
  const op = JSON.parse(fs.readFileSync(path.join(r.home, "ops", `${cut.op}.json`), "utf8"));
  assert.equal(op.state, "running");
  assert.equal(op.pid, pid, "the operation names the killed process");
  assert.equal(r.slots().filter((s) => s.env === r.id).length, 1);
  return cut;
}

/** Until `cond` holds, read again every 250 ms; an observed state, never a time, decides what the test does next. */
async function until<T>(what: string, cond: () => Promise<T | null | false> | T | null | false, cap = 480): Promise<T> {
  for (let i = 0; ; i++) {
    const v = await cond();
    if (v) return v;
    assert.ok(i < cap, `${what} within ${cap / 4} s`);
    await new Promise((res) => setTimeout(res, 250));
  }
}

/** A session of the test's own on the server that holds a lock until `release` (1.5: the command it blocks runs until then). */
async function holdLock(take: string, free: string): Promise<{ release(): Promise<void> }> {
  const { spawn } = await import("node:child_process");
  const child = spawn("docker", ["exec", "-i", server, "mariadb", "-n", "-u", "root", "-N", "-B"], { stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (b: Buffer) => (out += b.toString()));
  child.stderr.on("data", (b: Buffer) => (out += b.toString()));
  const exited = new Promise((res) => child.once("exit", res));
  child.stdin.write(`${take}; SELECT 'held-now';\n`);
  await until(`the test's lock (${take})`, () => out.includes("held-now") || (/ERROR/.test(out) && assert.fail(out)));
  return {
    async release() {
      child.stdin.write(`${free}; SELECT 'freed-now';\n`);
      await until("the lock freed", () => out.includes("freed-now"));
      child.stdin.end();
      await exited;
    },
  };
}

/** The statements on the server whose text names `needle`, with their state (the test's own reads excluded). */
async function statementsOn(needle: string): Promise<string[]> {
  const rows = await sql(`SELECT CONCAT(IFNULL(state, ''), ' | ', info) FROM information_schema.processlist WHERE id <> CONNECTION_ID() AND info LIKE '%${needle.replace(/'/g, "''")}%' AND info NOT LIKE '%information_schema.processlist%'`);
  return rows.split("\n").filter(Boolean);
}

/**
 * `up` in a process of its own whose command at `hold` runs on the real engine, held running by the test (`lock` takes
 * the test's lock once the runner is at the command, for a hold that gates); killed with SIGKILL once `blocked` shows
 * the command waiting on that lock. The runner's pid and the command's.
 */
async function upKilledWhileRunning(r: Run, hold: "copy-running" | "build-running", blocked: (args: readonly string[]) => Promise<boolean>, lock?: (args: readonly string[]) => Promise<void>): Promise<{ runner: number; command: number; args: string[] }> {
  const child = fork(RUNNER, [hold, r.project, r.home, r.root, "--", "up", "--json"], { cwd: r.project, stdio: ["ignore", "pipe", "pipe", "ipc"] });
  r.children.push(child);
  let out = "";
  child.stdout?.on("data", (b: Buffer) => (out += b.toString()));
  child.stderr?.on("data", (b: Buffer) => (out += b.toString()));
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((res) => child.once("exit", (code, signal) => res({ code, signal })));
  const messages: Record<string, any>[] = [];
  child.on("message", (m) => messages.push(m as Record<string, any>));
  child.once("exit", (code) => messages.push({ ended: code }));
  const message = (key: string) => until(`the runner's ${key}`, () => messages.find((m) => key in m || "ended" in m) ?? null);
  if (lock) {
    const held = await message("held");
    assert.equal(held.held, hold, `the start reached ${hold}: ${JSON.stringify(held)}\n${out}`);
    await lock(held.args as string[]);
    child.send({ go: true });
  }
  const running = await message("running");
  assert.equal(running.running, hold, `the command at ${hold} runs: ${JSON.stringify(running)}\n${out}`);
  await until(`the command at ${hold} waiting on the test's lock`, () => blocked(running.args as string[]));
  child.kill("SIGKILL");
  assert.equal((await exited).signal, "SIGKILL");
  return { runner: child.pid as number, command: running.pid as number, args: running.args as string[] };
}

/** The reopen: `up` again, finished, on the same slot, one reservation, nothing left of the cut. */
async function reopen(r: Run, cut: Record<string, any>, check: () => Promise<void> = async () => undefined): Promise<Record<string, any>[]> {
  const again = await r.ae(["up", "--json"]);
  assert.equal(again.code, 0, again.out);
  assert.equal(again.lines.at(-1)?.state, "ready", again.out);
  const rec = r.state();
  assert.equal(rec.slot, cut.slot, "the same slot");
  assert.equal(rec.port, cut.port);
  assert.equal(r.slots().filter((s) => s.env === r.id).length, 1, "one reservation");
  const resume = stepOf(again.lines, "resume", "info");
  assert.equal(resume.length, 1, again.out);
  assert.match(resume[0]?.detail as string, new RegExp(`operation ${cut.op} was cut off after `));
  assert.equal(rec.progress, undefined, "a finished start leaves no progress behind");
  assert.equal(rec.copying, undefined, "and no copy marked as begun");
  assert.equal(await sql(`SELECT GROUP_CONCAT(id, v ORDER BY id) FROM \`${r.db}\`.t`), "1a,2b", "the environment's copy holds the template's rows");
  await check();
  assert.equal((await r.ae(["remove", r.id, "--data", "--json"])).code, 0);
  return again.lines;
}

test("1.4 killed during create on the real engine: the reopen continues on the same slot from the record", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  const pid = await upKilledAt(r, "create");
  const cut = assertCutOff(r, pid);
  assert.deepEqual(cut.progress?.done, ["reserve", "render", "model"], "render and model finished, create did not");
  assert.equal(await sql(`SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name = '${r.db}'`), "0", "no database yet");
  const made = (await listResources(engine, { owned: true, id: r.id })).filter((x) => x.kind === "container").map((x) => x.name).sort();
  assert.ok(made.length >= 2, `the killed start's create made the containers: ${made.join(", ")}`);

  const lines = await reopen(r, cut);
  assert.match(stepOf(lines, "resume", "info")[0]?.detail as string, new RegExp(`operation ${cut.op} was cut off after reserve, render, model \\(`));
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, new RegExp(`created ${r.db} from aecut_[0-9a-f]{6}_[0-9a-f]{10}`));
});

test("1.4 killed during a MariaDB copy on the real engine: the reopen checks the copy, finds it not whole and makes it again", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  const pid = await upKilledAt(r, "copy");
  const cut = assertCutOff(r, pid);
  assert.equal(await sql(`SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name = '${r.db}'`), "1", "the database was created before the copy was cut off");
  assert.equal(await sql(`SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '${r.db}'`), "0", "and holds nothing yet");
  assert.equal(cut.copying?.[0]?.database, r.db, "the record names the copy it began");

  const lines = await reopen(r, cut);
  const data = stepOf(lines, "data", "done")[0]?.detail as string;
  assert.match(data, /the template aecut_[0-9a-f]{6}_[0-9a-f]{10} is current/, "the template finished before the cut is not built again");
  assert.match(data, /made again: the copy from aecut_[0-9a-f]{6}_[0-9a-f]{10} cut off by operation \S+ at \S+ is not whole \(/);
});

test("1.4 killed during a MariaDB copy with part of the rows in: the reopen finds the copy not whole and makes it again", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  const pid = await upKilledAt(r, "copy");
  const cut = assertCutOff(r, pid);
  const from = cut.copying?.[0]?.from as string;
  assert.match(from, /^aecut_[0-9a-f]{6}_[0-9a-f]{10}$/);
  // Made by the test at the hold point, as a copy cut off between its statements would leave it: the table, one of two rows.
  await sql(`CREATE TABLE \`${r.db}\`.t LIKE \`${from}\`.t; INSERT INTO \`${r.db}\`.t SELECT * FROM \`${from}\`.t WHERE id = 1`);

  const lines = await reopen(r, cut);
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, new RegExp(`made again: the copy from ${from} cut off by operation \\S+ at \\S+ is not whole \\(rows differ from ${from} in t\\)`));
});

test("1.4 killed right after a MariaDB copy on the real engine: the reopen checks it, keeps it and copies nothing twice", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  const pid = await upKilledAt(r, "copied");
  const cut = assertCutOff(r, pid);
  assert.equal(await sql(`SELECT COUNT(*) FROM \`${r.db}\`.t`), "2", "the copy finished before the kill");
  assert.equal(cut.copying?.[0]?.database, r.db, "the mark is still on the record");
  const made = async (): Promise<string> => sql(`SELECT CREATE_TIME FROM information_schema.tables WHERE table_schema = '${r.db}' AND table_name = 't'`);
  const before = await made();

  const lines = await reopen(r, cut, async () => assert.equal(await made(), before, "the table the cut-off start copied is the one that stays"));
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, new RegExp(`checked: the copy into ${r.db} cut off by operation \\S+ is whole \\(1 table\\(s\\), 2 row\\(s\\)\\); kept`));
  assert.doesNotMatch(stepOf(lines, "data", "done")[0]?.detail as string, /made again|created /, "no second copy");
});

// Found by the cases above: the network's labels carry the lifetime's deadline, so every start gives Compose a new
// network configuration and Compose makes the network again; the data server a start joined to it was still on it,
// and the start failed with "network … has active endpoints". A stop leaves the server joined as well.
test("1.4 a stopped environment with a data server starts again on the real engine; its copy stays", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  const up = await r.ae(["up", "--json"]);
  assert.equal(up.code, 0, up.out);
  assert.equal(up.lines.at(-1)?.state, "ready", up.out);
  await sql(`INSERT INTO \`${r.db}\`.t VALUES (3, 'c')`);
  assert.equal((await r.ae(["stop", r.id, "--json"])).code, 0);
  const start = await r.ae(["start", r.id, "--json"]);
  assert.equal(start.code, 0, start.out);
  assert.equal(start.lines.at(-1)?.state, "ready", start.out);
  assert.equal(await sql(`SELECT COUNT(*) FROM \`${r.db}\`.t`), "3", "the data written before the stop is there");
  const on = await engine.run(["network", "inspect", `${r.state().composeProject}_default`, "--format", "{{range .Containers}}{{.Name}} {{end}}"]);
  assert.match(on.stdout, new RegExp(`\\b${server}\\b`), "the server joined the environment's network again");
  assert.equal((await r.ae(["remove", r.id, "--data", "--json"])).code, 0);
});

// 1.5: the start's process is killed while a docker command it began still runs; the command is held running by a
// lock the test holds, so it outlives the process for as long as the test says, and nothing here depends on timing.

/** The template's table the copy reads, from the copy's statement (`… LIKE `<template>`.`t``). */
const templateOf = (args: readonly string[]): string => /LIKE `([^`]+)`\.`t`/.exec(args.find((a) => a.startsWith("SET FOREIGN_KEY_CHECKS=0;")) ?? "")?.[1] as string;

/** Waits until the reopen says it waits (a progress line of `step` starting with "waiting for "); that line. */
const waitLine = (live: Live, step: string): Promise<string> =>
  until(`the reopen waiting (${step})`, () => {
    const l = live.lines().find((x) => x.event === "progress" && x.step === step && x.status === "info" && /^waiting for /.test(x.detail));
    if (!l && live.ended()) assert.fail(`the reopen ended without waiting:\n${live.out()}`);
    return (l?.detail as string | undefined) ?? null;
  });

async function finished(r: Run, live: Live, cut: Record<string, any>): Promise<Record<string, any>[]> {
  assert.equal(await live.done, 0, live.out());
  const lines = live.lines();
  assert.equal(lines.at(-1)?.state, "ready", live.out());
  const rec = r.state();
  assert.equal(rec.slot, cut.slot, "the same slot");
  assert.equal(r.slots().filter((s) => s.env === r.id).length, 1, "one reservation");
  assert.match(stepOf(lines, "resume", "info")[0]?.detail as string, new RegExp(`operation ${cut.op} was cut off after `));
  assert.equal(await sql(`SELECT GROUP_CONCAT(id, v ORDER BY id) FROM \`${r.db}\`.t`), "1a,2b", "the environment's copy holds the template's rows");
  assert.equal((await r.ae(["remove", r.id, "--data", "--json"])).code, 0);
  return lines;
}

test("1.5 killed while its MariaDB copy runs on the real engine: the reopen waits for the docker exec left running, runs nothing beside it, keeps the copy it finished", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  let lock: { release(): Promise<void> } | null = null;
  t.after(async () => lock?.release().catch(() => undefined));
  const k = await upKilledWhileRunning(
    r,
    "copy-running",
    async () => (await statementsOn(r.db)).some((x) => /^Waiting for table metadata lock \| .*CREATE TABLE/.test(x)),
    async (args) => void (lock = await holdLock(`LOCK TABLES \`${templateOf(args)}\`.t WRITE`, "UNLOCK TABLES")),
  );
  const cut = assertCutOff(r, k.runner);
  assert.equal(alive(k.command), true, "the docker exec outlived the start's process");

  const live = r.live(["up", "--json"]);
  const line = await waitLine(live, "wait");
  assert.match(line, new RegExp(`^waiting for a docker command left running by process ${k.runner}, which is gone \\(process ${k.command}: docker exec `));
  // While it waits: the copy left running is the only statement on the database, and it still waits on the lock.
  const on = await statementsOn(r.db);
  assert.equal(on.length, 1, on.join("\n"));
  assert.match(on[0] as string, /^Waiting for table metadata lock \| /);
  assert.equal(live.ended(), false);

  await (lock as unknown as { release(): Promise<void> }).release();
  lock = null;
  const lines = await finished(r, live, cut);
  assert.equal(alive(k.command), false);
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, new RegExp(`checked: the copy into ${r.db} cut off by operation \\S+ is whole \\(1 table\\(s\\), 2 row\\(s\\)\\); kept`), "the copy the command finished is checked and kept");
});

test("1.5 killed with its docker exec too on the real engine: the client in the server container runs on, and the reopen waits for it before it checks the copy", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  let lock: { release(): Promise<void> } | null = null;
  t.after(async () => lock?.release().catch(() => undefined));
  const k = await upKilledWhileRunning(
    r,
    "copy-running",
    async () => (await statementsOn(r.db)).some((x) => /^Waiting for table metadata lock \| .*CREATE TABLE/.test(x)),
    async (args) => void (lock = await holdLock(`LOCK TABLES \`${templateOf(args)}\`.t WRITE`, "UNLOCK TABLES")),
  );
  const cut = assertCutOff(r, k.runner);
  // A terminal's interrupt ends the whole group: the docker exec goes too, its client in the container does not.
  process.kill(k.command, "SIGKILL");
  await until("the docker exec gone", () => !alive(k.command));
  assert.equal((await statementsOn(r.db)).length, 1, "the copy's statement still waits on the server");

  const live = r.live(["up", "--json"]);
  const line = await waitLine(live, "data");
  assert.match(line, new RegExp(`^waiting for a database client in ${server} that still works on ${r.db} \\(process \\d+ in the container: mariadb -u root -e SET FOREIGN_KEY_CHECKS=0;`));
  const on = await statementsOn(r.db);
  assert.equal(on.length, 1, `nothing beside the client: ${on.join("\n")}`);
  assert.equal(live.ended(), false);

  await (lock as unknown as { release(): Promise<void> }).release();
  lock = null;
  const lines = await finished(r, live, cut);
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, new RegExp(`checked: the copy into ${r.db} cut off by operation \\S+ is whole \\(1 table\\(s\\), 2 row\\(s\\)\\); kept`));
});

test("1.5 killed while its template build runs on the real engine: the reopen waits for the docker compose left running, starts no second build beside it", { skip: SKIP, timeout: 900_000 }, async (t) => {
  let name = "";
  const r = await setUp(t, { wait: (suffix) => (name = `aecut_hold_${suffix}`) });
  const lock = await holdLock(`SELECT GET_LOCK('${name}', 0)`, `SELECT RELEASE_LOCK('${name}')`);
  let held = true;
  t.after(async () => void (held && (await lock.release().catch(() => undefined))));
  const k = await upKilledWhileRunning(r, "build-running", async () => (await statementsOn(`GET_LOCK('${name}', 600)`)).some((x) => /^User lock \| /.test(x)));
  const cut = assertCutOff(r, k.runner);
  assert.equal(alive(k.command), true, "the docker compose outlived the start's process");
  const seeds = async (): Promise<string[]> => (await engine.run(["ps", "-q", "--filter", `label=com.docker.compose.project=${cut.composeProject}`, "--filter", "label=com.docker.compose.oneoff=True"])).stdout.split(/\s+/).filter(Boolean);

  const live = r.live(["up", "--json"]);
  const line = await waitLine(live, "wait");
  assert.match(line, new RegExp(`^waiting for a docker command left running by process ${k.runner}, which is gone \\(process ${k.command}: docker compose -p ${cut.composeProject} run --rm --no-deps -T -e DB_DATABASE=`));
  assert.equal((await seeds()).length, 1, "one build runs: the one left running");
  assert.equal((await statementsOn(`GET_LOCK('${name}', 600)`)).length, 1, "one seed waits on the lock");
  assert.equal(live.ended(), false);

  await lock.release();
  held = false;
  const lines = await finished(r, live, cut);
  assert.equal(alive(k.command), false);
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, /did not finish \(no record of it\); dropped it and built the template/);
});

// Two-environments 1.6: a group kill (a terminal's interrupt) or a broken pipe ends the build's `docker compose run`
// client with the start's process. The seed container it began runs on in the engine, connected to the server over the
// network: the client's record is gone (its pid is no process) and no client works in the server container.
test("1.6 the template build's client killed with the start on the real engine: the seed container runs on, a late reopen refuses, a reopen waits for it and builds no second template beside it", { skip: SKIP, timeout: 900_000 }, async (t) => {
  let name = "";
  const r = await setUp(t, { wait: (suffix) => (name = `aecut_hold_${suffix}`) });
  const lock = await holdLock(`SELECT GET_LOCK('${name}', 0)`, `SELECT RELEASE_LOCK('${name}')`);
  let held = true;
  t.after(async () => void (held && (await lock.release().catch(() => undefined))));
  const waitsOnLock = async (): Promise<string[]> => statementsOn(`GET_LOCK('${name}', 600)`);
  const k = await upKilledWhileRunning(r, "build-running", async () => (await waitsOnLock()).some((x) => /^User lock \| /.test(x)));
  const cut = assertCutOff(r, k.runner);
  // What a group kill leaves: the client goes with the start's process.
  process.kill(k.command, "SIGKILL");
  await until("the build's client gone", () => !alive(k.command));
  const seeds = async (): Promise<string[]> => (await engine.run(["ps", "-q", "--filter", `label=com.docker.compose.project=${cut.composeProject}`, "--filter", "label=com.docker.compose.oneoff=True"])).stdout.split(/\s+/).filter(Boolean);
  // A seed container a failed assertion leaves is removed with the run (only this run's project).
  t.after(async () => {
    const all = (await engine.run(["ps", "-aq", "--filter", `label=com.docker.compose.project=${cut.composeProject}`, "--filter", "label=com.docker.compose.oneoff=True"])).stdout.split(/\s+/).filter(Boolean);
    for (const id of all) await engine.run(["rm", "-f", "-v", id]);
  });
  assert.equal((await seeds()).length, 1, "the seed container outlived its client");
  assert.equal((await waitsOnLock()).length, 1, "and still waits on the test's lock");
  const name1 = (await engine.run(["inspect", "--format", "{{.Name}}", ...(await seeds())])).stdout.trim().replace(/^\//, "");
  const seedLine = `the seed container ${name1} of a template build that still runs on aecut_${r.suffix}_[0-9a-f]{10} \\(service seed, begun \\S+\\)`;

  // Two hours on: the thirty minutes the build was given are over, and its seed still runs.
  const refused = r.live(["up", "--json"], 2 * 3_600_000);
  assert.equal(await refused.done, 1, refused.out());
  const result = refused.lines().at(-1);
  assert.equal(result?.state, "failed");
  assert.match(result?.reason as string, new RegExp(`^wait: ${r.id.replace(/\./g, "\\.")} is not started: ${seedLine} still runs past the time it was given \\(\\S+\\); no second command runs beside it\\. Let it finish, or end it \\(docker rm -f ${name1}\\), then start again$`));
  assert.equal((await seeds()).length, 1, "the refused start ran no build");
  assert.equal((await waitsOnLock()).length, 1, "and nothing beside the seed");

  const live = r.live(["up", "--json"]);
  // Before it acts at all: its create would make the Compose project's network again under the seed.
  const line = await waitLine(live, "wait");
  assert.match(line, new RegExp(`^waiting for ${seedLine}; it was given until \\S+, and nothing runs beside it$`));
  assert.equal((await seeds()).length, 1, "one build runs: the seed left running");
  assert.equal((await waitsOnLock()).length, 1, "one seed waits on the lock");
  assert.equal(live.ended(), false);

  await lock.release();
  held = false;
  const lines = await finished(r, live, cut);
  assert.equal((await seeds()).length, 0);
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, /did not finish \(no record of it\); dropped it and built the template/);
});

test("1.5 a copy still held past the time it was given on the real engine: the reopen refuses with the reason, runs nothing, and a later start keeps the copy", { skip: SKIP, timeout: 900_000 }, async (t) => {
  const r = await setUp(t);
  let lock: { release(): Promise<void> } | null = null;
  t.after(async () => lock?.release().catch(() => undefined));
  const k = await upKilledWhileRunning(
    r,
    "copy-running",
    async () => (await statementsOn(r.db)).some((x) => /^Waiting for table metadata lock \| .*CREATE TABLE/.test(x)),
    async (args) => void (lock = await holdLock(`LOCK TABLES \`${templateOf(args)}\`.t WRITE`, "UNLOCK TABLES")),
  );
  const cut = assertCutOff(r, k.runner);

  // Two hours on: the ten minutes the copy was given are over, and its docker exec still runs.
  const refused = r.live(["up", "--json"], 2 * 3_600_000);
  assert.equal(await refused.done, 1, refused.out());
  const result = refused.lines().at(-1);
  assert.equal(result?.state, "failed");
  assert.match(result?.reason as string, new RegExp(`^wait: ${r.id.replace(/\./g, "\\.")} is not started: a docker command left running by process ${k.runner}, which is gone \\(process ${k.command}: docker exec .*\\) still runs past the time it was given \\(\\S+\\); no second command runs beside it\\. Let it finish, or end it \\(kill ${k.command}\\), then start again$`));
  assert.equal(alive(k.command), true);
  const on = await statementsOn(r.db);
  assert.equal(on.length, 1, `nothing ran beside the copy: ${on.join("\n")}`);
  assert.equal(r.state().progress?.op, cut.op, "the cut-off start stays the one the next start continues");

  await (lock as unknown as { release(): Promise<void> }).release();
  lock = null;
  await until("the copy left running ends", () => !alive(k.command));
  const lines = await finished(r, r.live(["up", "--json"]), cut);
  assert.match(stepOf(lines, "data", "done")[0]?.detail as string, new RegExp(`checked: the copy into ${r.db} cut off by operation \\S+ is whole \\(1 table\\(s\\), 2 row\\(s\\)\\); kept`));
});

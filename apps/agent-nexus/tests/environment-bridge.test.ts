// road-to-environments-started-from-nexus 1.1: the bridge to Agent Environment, a separate
// product with its own CLI. Every call is one `agent-environment … --json`; a long start comes
// back with its operation id at once and its progress is read with `status --json`, never by
// holding one call open. These tests inject the spawn: no real agent-environment runs.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  callEnvironment,
  ENVIRONMENT_CONTRACT,
  ENVIRONMENT_INSTALL,
  environmentArgs,
  environmentStatus,
  findEnvironment,
  SWEEP_TIMEOUT_MS,
  timeoutFor,
  REPAIR_TIMEOUT_MS,
  watchOperation,
  type EnvironmentDeps,
  type EnvironmentSpawn,
} from "../src/environment.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");

interface Call {
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  terminal: boolean;
}

function deps(answer: (args: string[]) => { status: number | null; stdout: string; timedOut?: boolean; failed?: boolean }, extra: Partial<EnvironmentDeps> = {}): { deps: EnvironmentDeps; calls: Call[] } {
  const calls: Call[] = [];
  const spawn: EnvironmentSpawn = (_cmd, args, cwd, env, timeoutMs, terminal) => {
    calls.push({ args, cwd, env, timeoutMs, terminal });
    const a = answer(args);
    return { status: a.status, stdout: a.stdout, timedOut: a.timedOut ?? false, failed: a.failed ?? false };
  };
  return { deps: { find: () => ({ file: "/bin/agent-environment", prefix: [] }), spawn, env: { CLAUDECODE: "1", PATH: "/x" }, ...extra }, calls };
}

const json = (o: unknown) => `${JSON.stringify(o, null, 2)}\n`;

test("absent: no agent-environment found is 'absent', and nothing is run", () => {
  const { deps: d, calls } = deps(() => ({ status: 0, stdout: "" }), { find: () => null });
  assert.deepEqual(callEnvironment(["status", "--json"], d), { kind: "absent" });
  assert.deepEqual(environmentStatus(d), { installed: false });
  assert.equal(calls.length, 0);
  assert.equal(ENVIRONMENT_INSTALL, "npm install -g @event4u/agent-environment");
});

test("a wrong contract number is 'unavailable: contract', never passed on", () => {
  const { deps: d } = deps(() => ({ status: 0, stdout: json({ contract: 3, environments: [] }) }));
  assert.deepEqual(callEnvironment(["status", "--json"], d), { kind: "unavailable", reason: "contract" });
  for (const c of [1, 2]) assert.equal(callEnvironment(["status", "--json"], deps(() => ({ status: 0, stdout: json({ contract: c, environments: [] }) })).deps).kind, "json", `contract ${c} is read (2 only adds the three statements)`);
  const v = deps(() => ({ status: 0, stdout: json({ contract: 3, version: "9.0.0" }) }));
  assert.deepEqual(environmentStatus(v.deps), { installed: true, unavailable: "contract" });
});

test("a call that runs past its timeout is 'unavailable: timeout'", () => {
  const { deps: d, calls } = deps(() => ({ status: null, stdout: "", timedOut: true }));
  assert.deepEqual(callEnvironment(["status", "--json"], d), { kind: "unavailable", reason: "timeout" });
  assert.equal(calls[0]?.timeoutMs, 10_000);
});

test("not JSON, or a failed start, is 'unavailable'; the product's own error passes with its exit", () => {
  assert.deepEqual(callEnvironment(["status", "--json"], deps(() => ({ status: 0, stdout: "hello\n" })).deps), { kind: "unavailable", reason: "not-json" });
  assert.deepEqual(callEnvironment(["status", "--json"], deps(() => ({ status: null, stdout: "", failed: true })).deps), { kind: "unavailable", reason: "failed" });
  const err = { contract: 1, error: { exit: 3, message: "an operation runs" } };
  assert.deepEqual(callEnvironment(["stop", "--json"], deps(() => ({ status: 3, stdout: json(err) })).deps), { kind: "json", exit: 3, json: err });
});

test("the installed version comes from `--version --json`, checked against the contract", () => {
  const { deps: d, calls } = deps(() => ({ status: 0, stdout: json({ contract: ENVIRONMENT_CONTRACT, version: "0.1.0" }) }));
  assert.deepEqual(environmentStatus(d), { installed: true, version: "0.1.0" });
  assert.deepEqual(calls[0]?.args, ["--version", "--json"]);
});

test("the caller's environment reaches agent-environment, so it can tell a person from an agent", () => {
  const { deps: d, calls } = deps(() => ({ status: 0, stdout: json({ contract: 1, environments: [], warnings: [] }) }));
  callEnvironment(["status", "--json"], d);
  assert.equal(calls[0]?.env.CLAUDECODE, "1");
});

test("a call runs in the folder it names, else in a neutral folder, never Nexus's own", () => {
  const { deps: d, calls } = deps(() => ({ status: 0, stdout: json({ contract: 1, environments: [], warnings: [] }) }));
  callEnvironment(["status", "--json"], d);
  callEnvironment(["plan", "--json"], { ...d, cwd: "/work/shop/.worktrees/x" });
  assert.notEqual(calls[0]?.cwd, process.cwd());
  assert.equal(calls[1]?.cwd, "/work/shop/.worktrees/x");
});

test("up and start always detach: the operation id comes back at once from the first line", () => {
  const accepted = { contract: 1, event: "accepted", op: "op-20261212090000-a1b2c3", env: "shop.main", kind: "up", joined: false, url: "http://127.0.0.1:47100/", capacity: null };
  // A second line (a progress event, as without --detach) must not hide the first one.
  const progress = { contract: 1, event: "progress", op: accepted.op, step: "render", status: "start" };
  const { deps: d, calls } = deps(() => ({ status: 0, stdout: `${JSON.stringify(accepted)}\n${JSON.stringify(progress)}\n` }));
  const r = callEnvironment(environmentArgs("up", [], { for: "4h" }, []), d);
  assert.deepEqual(r, { kind: "json", exit: 0, json: accepted });
  assert.ok(calls[0]?.args.includes("--detach"), "up runs detached");
  assert.equal(calls[0]?.timeoutMs, 180_000);
  assert.deepEqual(environmentArgs("start", ["shop.main"], {}, []), ["start", "shop.main", "--json", "--detach"]);
});

test("environmentArgs: values travel as --name=value, repeated ones once each, so a value is never read as an option", () => {
  assert.deepEqual(environmentArgs("lifetime", ["shop.main"], { extend: "--data" }, []), ["lifetime", "shop.main", "--json", "--extend=--data"]);
  assert.deepEqual(environmentArgs("plan", [], { tree: ["api=/w/api", "web=/w/web"] }, ["read-only"]), ["plan", "--json", "--tree=api=/w/api", "--tree=web=/w/web", "--read-only"]);
});

test("timeouts: reads 10 s; acts that change an environment 60 s (the engine stops containers)", () => {
  for (const sub of ["status", "plan", "url", "whoami", "home"]) assert.equal(timeoutFor([sub, "--json"]), 10_000, sub);
  // The product gives its engine calls 120 s (a Compose teardown, logs, `ps`): an act outlasts that.
  for (const sub of ["up", "start", "stop", "remove", "switch", "reset", "share", "unshare", "doctor", "logs"]) assert.equal(timeoutFor([sub, "--json"]), 180_000, sub);
  assert.equal(SWEEP_TIMEOUT_MS, 30 * 60_000);
  assert.equal(timeoutFor(["sweep", "--json"]), SWEEP_TIMEOUT_MS, "a sweep may remove several environments, each up to the product's own 600 s teardown");
  assert.ok(SWEEP_TIMEOUT_MS >= 3 * 600_000);
  assert.equal(timeoutFor(["repair", "shop.main", "web", "--json"]), REPAIR_TIMEOUT_MS, "a recreate waits on the engine up to the product's own 30 minutes");
  assert.ok(REPAIR_TIMEOUT_MS > 30 * 60_000, "the bridge never cuts a repair off before the product does");
  assert.equal(timeoutFor(["status", "--json", "--services"]), 180_000, "status asks the engine for its services");
  assert.equal(timeoutFor(["lifetime", "shop.main", "--json"]), 10_000, "a lifetime read");
  assert.equal(timeoutFor(["lifetime", "shop.main", "--json", "--extend=1h"]), 180_000, "a lifetime change recreates the gateway");
  assert.equal(timeoutFor(["settings", "--json"]), 10_000);
  assert.equal(timeoutFor(["settings", "set", "clock.lifetime", "4h", "--json"]), 180_000);
});

test("watchOperation: a progress sequence read with status --json until the start has ended", () => {
  const states = ["starting", "starting", "ready"];
  let i = 0;
  const { deps: d, calls } = deps((args) => {
    assert.deepEqual(args, ["status", "shop.main", "--json"]);
    const state = states[Math.min(i++, states.length - 1)];
    return { status: 0, stdout: json({ contract: 1, environment: { id: "shop.main", state, op: "op-1", reason: null }, warnings: [] }) };
  });
  const slept: number[] = [];
  const seen: string[] = [];
  const end = watchOperation("shop.main", { ...d, sleep: (ms) => slept.push(ms), now: () => 0 }, (s) => seen.push(s.state));
  assert.equal(end.kind, "ended");
  assert.equal(end.kind === "ended" ? end.state : null, "ready");
  assert.deepEqual(seen, ["starting", "starting", "ready"]);
  assert.equal(calls.length, 3, "one call per reading, none held open");
  assert.equal(slept.length, 2);
});

test("watchOperation stops at its own deadline and when the product stops answering", () => {
  let t = 0;
  const { deps: d } = deps(() => ({ status: 0, stdout: json({ contract: 1, environment: { id: "shop.main", state: "starting" }, warnings: [] }) }));
  const r = watchOperation("shop.main", { ...d, sleep: (ms) => (t += ms), now: () => t, maxMs: 10_000, intervalMs: 2_000 });
  assert.equal(r.kind, "gave-up");
  const gone = watchOperation("shop.main", { ...deps(() => ({ status: null, stdout: "", timedOut: true })).deps, sleep: () => {}, now: () => 0 });
  assert.deepEqual(gone, { kind: "unavailable", reason: "timeout" });
  const missing = watchOperation("shop.gone", { ...deps(() => ({ status: 1, stdout: json({ contract: 1, error: { exit: 1, message: "no environment shop.gone" } }) })).deps, sleep: () => {}, now: () => 0 });
  assert.equal(missing.kind, "error");
});

test("watchOperation stops when another operation took the environment over: that start's end is not ours", () => {
  const states = [{ state: "starting", op: "op-a" }, { state: "starting", op: "op-b" }];
  let i = 0;
  const { deps: d } = deps(() => ({ status: 0, stdout: json({ contract: 1, environment: { id: "shop.main", ...states[Math.min(i++, 1)] }, warnings: [] }) }));
  const r = watchOperation("shop.main", { ...d, op: "op-a", sleep: () => {}, now: () => 0 });
  assert.equal(r.kind, "superseded");
});

test("a program found through a relative PATH entry is run by its absolute path (the call runs elsewhere)", () => {
  const found = findEnvironment(".", "linux", undefined, undefined, () => "./agent-environment");
  assert.ok(found && path.isAbsolute(found.file), String(found?.file));
});

test("share from a terminal keeps the terminal: the product asks for the typed id of a real environment there", () => {
  const { deps: d, calls } = deps(() => ({ status: 0, stdout: json({ contract: 1, id: "shop.main" }) }));
  callEnvironment(["share", "shop.main", "--json"], { ...d, terminal: true });
  callEnvironment(["share", "shop.main", "--json"], d);
  assert.equal(calls[0]?.terminal, true);
  assert.equal(calls[1]?.terminal, false);
});

test("a share preview is a read: the short timeout, for share and for a lengthening alike (road 2.3)", () => {
  assert.equal(timeoutFor(["share", "shop.main", "--json", "--for=15m", "--preview"]), 10_000);
  assert.equal(timeoutFor(["share", "shop.main", "--json", "--preview", "--interface=192.168.1.5"]), 10_000);
  assert.equal(timeoutFor(["lifetime", "shop.main", "--json", "--share-for=30m", "--preview"]), 10_000, "a lengthening preview changes nothing");
  assert.equal(timeoutFor(["share", "shop.main", "--json", "--for=2026-12-12T10:30:00.000Z", "--interface=192.168.1.5", "--from-window"]), 180_000, "the confirmed act binds the gateway");
  assert.equal(timeoutFor(["lifetime", "shop.main", "--json", "--share-for=2026-12-12T10:30:00.000Z", "--from-window"]), 180_000);
  assert.equal(timeoutFor(["share", "shop.main", "--json", "--for=preview"]), 180_000, "only the flag itself makes a preview");
});

test("the window's confirmation token reaches agent-environment's environment untouched and only there; no terminal on the window's paths", () => {
  const token = "c0ffee".repeat(10) + "abcd";
  const { deps: d, calls } = deps(() => ({ status: 0, stdout: json({ contract: 1, id: "shop.main" }) }), { env: { CLAUDECODE: "1", PATH: "/x", AGENT_ENVIRONMENT_SHARE_CONFIRM: token } });
  const act = ["share", "shop.main", "--json", "--for=2026-12-12T10:30:00.000Z", "--interface=192.168.1.5", "--from-window"];
  const r = callEnvironment(act, { ...d, terminal: true });
  assert.deepEqual(calls[0]?.args, act, "the arguments arrive unchanged");
  assert.equal(calls[0]?.env.AGENT_ENVIRONMENT_SHARE_CONFIRM, token);
  assert.equal(calls[0]?.terminal, false, "the window path never asks on a terminal");
  assert.ok(!JSON.stringify(r).includes(token), "the answer passed on does not carry it");
  callEnvironment(["share", "shop.main", "--json", "--preview"], { ...d, terminal: true });
  assert.equal(calls[1]?.terminal, false, "a preview asks nothing");
  callEnvironment(["lifetime", "shop.main", "--json", "--share-for=2026-12-12T10:30:00.000Z", "--from-window"], { ...d, terminal: true });
  assert.equal(calls[2]?.env.AGENT_ENVIRONMENT_SHARE_CONFIRM, token);
  assert.equal(calls[2]?.terminal, false);
  callEnvironment(["share", "shop.main", "--json"], { ...d, terminal: true });
  assert.equal(calls[3]?.terminal, true, "the terminal's own share still asks there");
  const text = fs.readFileSync(path.join(SRC, "environment.ts"), "utf8");
  assert.doesNotMatch(text, /SHARE_CONFIRM/, "the bridge never reads the token by name");
});

test("findEnvironment on Windows runs npm's shim target with node, never the .cmd through a shell", () => {
  const dir = "C:\\npm";
  const entry = path.win32.join(dir, "node_modules", "@event4u", "agent-environment", "dist", "index.js");
  const have = new Set([path.win32.join(dir, "agent-environment.cmd"), entry]);
  assert.deepEqual(findEnvironment(`C:\\x;${dir}`, "win32", (p) => have.has(p), "node.exe"), { file: "node.exe", prefix: [entry] });
  assert.equal(findEnvironment(dir, "win32", (p) => p.endsWith(".cmd"), "node.exe"), null);
});

test("Nexus stores nothing about environments: no store table, no file write in the bridge", () => {
  const store = fs.readFileSync(path.join(SRC, "store", "store.ts"), "utf8");
  assert.doesNotMatch(store, /environment_|environments\b/i, "the store schema names nothing of environments");
  const text = fs.readFileSync(path.join(SRC, "environment.ts"), "utf8");
  assert.doesNotMatch(text, /writeFile|appendFile|mkdir|createWriteStream|rmSync|renameSync|copyFile|from "\.\.?\/store\//);
});

test("treeEnvironments (tree roadmap 4.6): one read-only status call; each environment with its state and its folders; absent, a failed answer and a wrong shape are told apart", async () => {
  const { treeEnvironments } = await import("../src/environment.js");
  const body = { contract: ENVIRONMENT_CONTRACT, environments: [
    { id: "app.a", state: "ready", tree: "a", trees: { app: { dir: "/r/.worktrees/a", source: "tree" }, api: { dir: "/api/.worktrees/a", source: "tree" } } },
    { id: "app.b", state: "parked", tree: "b", trees: { app: { dir: "/r", source: "main" } } },
    { id: 7, state: "ready" },
  ], warnings: [], capabilities: ["removal-claim"] };
  const d = deps(() => ({ status: 0, stdout: JSON.stringify(body) }));
  assert.deepEqual(treeEnvironments(d.deps), { kind: "known", list: [
    { id: "app.a", state: "ready", dirs: ["/r/.worktrees/a", "/api/.worktrees/a"], tree: "a" },
    { id: "app.b", state: "parked", dirs: ["/r"], tree: "b" },
  ] });
  assert.deepEqual(d.calls.map((c) => c.args), [["status", "--json", "--read-only"]], "reading never sweeps or rewrites a record");
  assert.equal(d.calls[0]!.timeoutMs, 10_000);
  assert.deepEqual(treeEnvironments({ find: () => null }), { kind: "absent" });
  assert.deepEqual(treeEnvironments(deps(() => ({ status: 1, stdout: JSON.stringify({ contract: ENVIRONMENT_CONTRACT, error: "x" }) })).deps), { kind: "unavailable", reason: "failed" });
  assert.deepEqual(treeEnvironments(deps(() => ({ status: 0, stdout: JSON.stringify({ contract: ENVIRONMENT_CONTRACT }) })).deps), { kind: "unavailable", reason: "not-json" });
  assert.deepEqual(treeEnvironments(deps(() => ({ status: null, stdout: "", timedOut: true })).deps), { kind: "unavailable", reason: "timeout" });
});

test("treeEnvironments (tree roadmap 4.8 (5)): an Agent Environment whose status names no removal-claim capability is unavailable, never an empty list", async () => {
  const { treeEnvironments } = await import("../src/environment.js");
  const list = [{ id: "app.a", state: "ready", tree: "a", trees: { app: { dir: "/r/.worktrees/a", source: "tree" } } }];
  for (const capabilities of [undefined, [], ["something-else"], "removal-claim", [7]]) {
    const body = { contract: ENVIRONMENT_CONTRACT, environments: list, warnings: [], ...(capabilities === undefined ? {} : { capabilities }) };
    assert.deepEqual(treeEnvironments(deps(() => ({ status: 0, stdout: JSON.stringify(body) })).deps), { kind: "unavailable", reason: "no-removal-claim" }, JSON.stringify(capabilities));
  }
  const ok = { contract: ENVIRONMENT_CONTRACT, environments: list, warnings: [], capabilities: ["other", "removal-claim"] };
  assert.equal(treeEnvironments(deps(() => ({ status: 0, stdout: JSON.stringify(ok) })).deps).kind, "known");
});

test("treeEnvironments (tree roadmap 4.7): the folders a start moving an environment still holds count as its folders", async () => {
  const { treeEnvironments } = await import("../src/environment.js");
  const body = { contract: ENVIRONMENT_CONTRACT, environments: [
    { id: "app.a", state: "starting", tree: "a", trees: { app: { dir: "/r/b", source: "flag" } }, holding: ["/r/.worktrees/a", 3] },
  ], warnings: [], capabilities: ["removal-claim"] };
  assert.deepEqual(treeEnvironments(deps(() => ({ status: 0, stdout: JSON.stringify(body) })).deps), { kind: "known", list: [
    { id: "app.a", state: "starting", dirs: ["/r/b", "/r/.worktrees/a"], tree: "a" },
  ] });
});

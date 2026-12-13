// The expected memory of an environment (status --json weight, plan --json plan.weight) and the switch values
// status --services carries, tied to the measured page docs/evidence/environment-baseline-reading.md § 0.4.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { BASELINE_MIB, DEV_SERVER_MIB, estimateOfSwitches, WORKER_MIB, weightOfPlan, weightOfSwitches } from "../src/weight.js";
import { APP_DIR, cli, type Fixture, fixture, MANIFEST, START, SWITCHES, TEMPLATE } from "./helpers.js";

const COMPOSE = `services:
  web: { image: nginx:alpine, depends_on: [api] }
  api: { image: busybox, depends_on: [gps], volumes: ["./vendor:/app/vendor"] }
  gps: { image: busybox }
  worker: { image: busybox }
  vite: { image: node:22, volumes: ["./node_modules:/app/node_modules"] }
  redis: { image: redis:7 }
  mailpit: { image: axllent/mailpit }
  catcher: { image: busybox }
  db: { image: postgres:16 }
`;
const svc = (image: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ image, networks: { default: null }, ...extra });
function model(dir: string): Record<string, any> {
  return {
    name: "shop",
    networks: { default: { name: "shop_default" } },
    services: {
      web: svc("nginx:alpine", { depends_on: { api: { condition: "service_started", required: true } } }),
      api: svc("busybox", { depends_on: { gps: { condition: "service_started", required: true } }, volumes: [{ type: "bind", source: path.join(dir, "vendor"), target: "/app/vendor" }] }),
      gps: svc("busybox"),
      worker: svc("busybox"),
      vite: svc("node:22", { volumes: [{ type: "bind", source: path.join(dir, "node_modules"), target: "/app/node_modules" }] }),
      redis: svc("redis:7"),
      mailpit: svc("axllent/mailpit"),
      catcher: svc("busybox"),
      db: svc("postgres:16"),
    },
  };
}
function project(t: { after: (fn: () => void) => void }) {
  const f = fixture(t, `${MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`)}${SWITCHES}`);
  fs.writeFileSync(path.join(f.main, "compose.yml"), COMPOSE);
  fs.mkdirSync(path.join(f.main, "database"));
  fs.writeFileSync(path.join(f.main, "database", "seed.sql"), "INSERT INTO users VALUES (1);\n");
  f.engine.model = model(f.main);
  return f;
}

test("the constants are the measured ones: 0.31 GiB without the queue worker, 803 MiB a web dev server after a compile", () => {
  const page = fs.readFileSync(path.join(APP_DIR, "..", "..", "docs", "evidence", "environment-baseline-reading.md"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(page.includes("without the queue worker **≈ 0.31 GiB**"));
  assert.ok(page.includes("the web dev server **803 MiB** after a compile"));
  assert.equal(BASELINE_MIB, Math.round(0.31 * 1024));
  assert.equal(DEV_SERVER_MIB, 803);
});

test("the queue worker is the measured one: 1.70 GiB (the only switched part the page measured)", () => {
  const page = fs.readFileSync(path.join(APP_DIR, "..", "..", "docs", "evidence", "environment-baseline-reading.md"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(page.includes("| API queue worker (Horizon, local profile: 15 worker processes) | **1.70 GiB** |"));
  assert.ok(page.includes("**≈ 2.05 GiB**; without the queue worker **≈ 0.31 GiB**"));
  assert.equal(WORKER_MIB, Math.round(1.7 * 1024));
});

test("the estimate from the selection adds each selected part's measured weight; an unmeasured part takes the flat number", () => {
  assert.deepEqual(estimateOfSwitches({}), { memoryMiB: BASELINE_MIB, parts: [] }, "nothing selected: the flat number");
  assert.equal(estimateOfSwitches({ assets: "built", gps: "off", search: "shared" }).memoryMiB, BASELINE_MIB, "built, off and shared add nothing");
  const e = estimateOfSwitches({ worker: "on", assets: "watch", gps: "own" });
  assert.equal(e.memoryMiB, BASELINE_MIB + WORKER_MIB + DEV_SERVER_MIB + BASELINE_MIB);
  assert.deepEqual(
    e.parts.map((p) => [p.switch, p.memoryMiB, p.source]),
    [["worker", WORKER_MIB, "measured"], ["assets", DEV_SERVER_MIB, "measured"], ["gps", BASELINE_MIB, "fallback"]],
  );
  // One environment with its worker on: 0.31 + 1.70 GiB, within the page's ≈ 2.05 GiB (its rows are ranges).
  assert.ok(Math.abs(estimateOfSwitches({ worker: "on" }).memoryMiB / 1024 - 2.05) < 0.05);
});

test("weight counts one baseline and an own dev server for each switch that watches", () => {
  assert.equal(weightOfSwitches({}), BASELINE_MIB);
  assert.equal(weightOfSwitches({ assets: "built", gps: "off" }), BASELINE_MIB);
  assert.equal(weightOfSwitches({ web: "watch", frontend: "watch", search: "own" }), BASELINE_MIB + 2 * DEV_SERVER_MIB);
  assert.equal(weightOfPlan([{ kind: "dev", value: "watch" }, { kind: "dev", value: "built" }, { kind: "stack", value: "own" }]), BASELINE_MIB + DEV_SERVER_MIB);
  assert.equal(weightOfPlan([]), BASELINE_MIB);
});

test("status --json: weight while it runs, null once stopped; a watching dev server adds its own", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--switch", "gps=own"])).code, 0);
  let s = (await cli(f, ["status", "--json"])).json();
  assert.deepEqual(s.environments[0].weight, { memoryMiB: BASELINE_MIB });
  assert.deepEqual((await cli(f, ["status", "shop.main", "--json"])).json().environment.weight, { memoryMiB: BASELINE_MIB });
  assert.equal((await cli(f, ["switch", "assets", "watch"])).code, 0);
  assert.deepEqual((await cli(f, ["status", "shop.main", "--json"])).json().environment.weight, { memoryMiB: BASELINE_MIB + DEV_SERVER_MIB });
  assert.equal((await cli(f, ["stop"])).code, 0);
  s = (await cli(f, ["status", "--json"])).json();
  assert.equal(s.environments[0].weight, null);
  assert.equal((await cli(f, ["status", "shop.main", "--json"])).json().environment.weight, null);
});

test("plan --json carries the weight of its switch rows", async (t) => {
  const f = project(t);
  let r = await cli(f, ["plan", "--switch", "gps=own", "--json"]);
  assert.deepEqual(r.json().plan.weight, { memoryMiB: BASELINE_MIB });
  r = await cli(f, ["plan", "--switch", "gps=own", "--switch", "assets=watch", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json().plan.weight, { memoryMiB: BASELINE_MIB + DEV_SERVER_MIB });
});

test("status --services carries the values each switch takes, without it the field is absent", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--switch", "gps=own"])).code, 0);
  const live = (await cli(f, ["status", "shop.main", "--services", "--json"])).json().environment;
  assert.deepEqual(live.switchValues.gps, ["off", "shared", "own"]);
  assert.deepEqual(live.switchValues.assets, ["built", "watch"]);
  assert.deepEqual(live.switchValues.worker, ["on", "off"]);
  assert.ok(!("switchValues" in (await cli(f, ["status", "shop.main", "--json"])).json().environment));
  assert.ok(!("switchValues" in (await cli(f, ["status", "--json"])).json().environments[0]));
  assert.equal((await cli(f, ["stop"])).code, 0);
  assert.equal((await cli(f, ["status", "shop.main", "--services", "--json"])).json().environment.switchValues, null);
});

/** A whole machine verdict that holds new starts (machine-capacity.md), so today's verdict holds an agent. */
function machineHolds(f: Fixture): void {
  const file = path.join(f.root, ".agent-switch", "capacity", "verdict.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sample = { host: "x", memory: null, cgroup: null, psi: null, macPressure: null, load: null, cpu: null };
  fs.writeFileSync(file, JSON.stringify({ version: 1, verdict: "hold", reason: "memory-low", sampledAt: START, tier: "batch", writer: { pid: 1, product: "agent-nexus" }, hold: true, wouldHold: true, sample, candidates: { r10: "hold", r15: "hold", r20: "hold" }, active: "r15" }));
}
const AGENT = { CLAUDECODE: "1" };

test("3.3 switch to watch, own or on is checked like a start: an agent's holds, a person's goes on with a warning; a lighter one is not checked", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--switch", "gps=own", "--switch", "worker=off"])).code, 0);
  machineHolds(f);
  for (const [name, value] of [["assets", "watch"], ["worker", "on"]] as const) {
    const r = await cli(f, ["switch", name, value, "--json"], { env: AGENT });
    assert.equal(r.code, 3, `${name} ${value}: ${r.stdout}`);
    assert.equal(r.json().error.needs, "capacity");
    assert.match(r.json().error.message, /the machine holds new starts \(memory-low\)/);
  }
  assert.equal((await cli(f, ["status", "shop.main", "--json"])).json().environment.weight.memoryMiB, BASELINE_MIB, "nothing was switched");
  const lighter = await cli(f, ["switch", "gps", "off", "--json"], { env: AGENT });
  assert.equal(lighter.code, 0, lighter.stdout);
  assert.equal(lighter.json().capacity, null, "less load: no check");
  const own = await cli(f, ["switch", "gps", "own", "--json"], { env: AGENT });
  assert.equal(own.code, 3, "an own stack again: more load");
  const person = await cli(f, ["switch", "assets", "watch", "--json"], { tty: true });
  assert.equal(person.code, 0, person.stderr);
  assert.match(person.stderr, /warning: switched by a person although the machine holds new starts/);
  assert.equal(person.json().capacity.verdict, "hold");
  assert.ok(person.json().capacity.shadow, "the counted verdict beside it");
});

test("3.3 up of a running environment with a heavier selection is checked like a start; the same selection is not", async (t) => {
  const f = project(t);
  assert.equal((await cli(f, ["up", "--switch", "gps=own", "--switch", "worker=off"])).code, 0);
  machineHolds(f);
  const heavier = await cli(f, ["up", "--switch", "worker=on", "--json"], { env: AGENT });
  assert.equal(heavier.code, 3, heavier.stdout);
  assert.equal(heavier.json().error.needs, "capacity");
  const same = await cli(f, ["up", "--json"], { env: AGENT });
  assert.equal(same.code, 0, same.stdout);
  assert.equal(same.lines()[0].capacity, null, "nothing heavier: not checked again");
});

/** A project whose main checkout is a git repository with a worktree `two`; returns the tree's directory. */
function withGitTree(f: Fixture): string {
  const g = (cwd: string, ...a: string[]): string => execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  fs.rmSync(path.join(f.main, ".git"), { recursive: true, force: true });
  fs.mkdirSync(path.join(f.main, "resources", "js"), { recursive: true });
  fs.writeFileSync(path.join(f.main, "resources", "js", "app.js"), "1\n");
  fs.writeFileSync(path.join(f.main, ".gitignore"), ".worktrees/\n");
  g(f.main, "init", "-q", "-b", "main");
  g(f.main, "add", "-A");
  g(f.main, "commit", "-q", "-m", "first");
  const tree = path.join(f.main, ".worktrees", "two");
  g(f.main, "worktree", "add", "-q", "-b", "two", tree);
  fs.mkdirSync(path.join(tree, "api"), { recursive: true });
  return tree;
}

test("3.3 review B: up of a running environment whose tree gained front-end changes is checked (the dev server moves to watch with no flag)", async (t) => {
  const f = project(t);
  const tree = withGitTree(f);
  const first = await cli(f, ["up", "--tree", "two", "--switch", "gps=own", "--switch", "worker=off", "--json"]);
  assert.equal(first.code, 0, first.stdout);
  assert.equal((await cli(f, ["status", "shop.two", "--json"])).json().environment.weight.memoryMiB, BASELINE_MIB, "no front-end change yet: built assets");
  fs.writeFileSync(path.join(tree, "resources", "js", "new.js"), "x\n");
  machineHolds(f);
  const heavier = await cli(f, ["up", "--tree", "two", "--json"], { env: AGENT });
  assert.equal(heavier.code, 3, heavier.stdout);
  assert.equal(heavier.json().error.needs, "capacity");
  assert.equal((await cli(f, ["status", "shop.two", "--json"])).json().environment.weight.memoryMiB, BASELINE_MIB, "refused: nothing moved to watch");
});

test("3.3 review B: a lighter switch is still checked when the switch moves a dev server to watch from its tree's changes", async (t) => {
  const f = project(t);
  const tree = withGitTree(f);
  assert.equal((await cli(f, ["up", "--tree", "two", "--switch", "gps=own", "--switch", "worker=off"])).code, 0);
  fs.writeFileSync(path.join(tree, "resources", "js", "new.js"), "x\n");
  machineHolds(f);
  const r = await cli(f, ["switch", "shop.two", "gps", "off", "--json"], { env: AGENT });
  assert.equal(r.code, 3, r.stdout);
  assert.equal(r.json().error.needs, "capacity");
});

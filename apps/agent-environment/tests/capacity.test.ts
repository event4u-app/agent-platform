// Capacity before a start (roadmap "Capacity", spawn 1.5): the machine verdict
// at the place machine-capacity.md § Readers outside Nexus names, and the
// engine's own memory. Unknown never holds; an agent's start holds, a person's
// never waits and names what would have held it. Also `status --tree`.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { bytesOf, readMachine, verdictFile } from "../src/capacity.js";
import { cli, type Fixture, fixture, mkTree, START } from "./helpers.js";

const AGENT = { CLAUDECODE: "1" };
const GiB = 1024 ** 3;

function verdict(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    verdict: "hold",
    reason: "memory-low",
    sampledAt: START,
    tier: "batch",
    writer: { pid: 1, product: "agent-nexus" },
    hold: true,
    wouldHold: true,
    sample: { host: "x", memory: null, cgroup: null, psi: null, macPressure: null, load: null, cpu: null },
    candidates: { r10: "hold", r15: "hold", r20: "hold" },
    active: "r15",
    ...over,
  };
}

function writeVerdict(f: Fixture, v: unknown): string {
  const file = path.join(f.root, ".agent-switch", "capacity", "verdict.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof v === "string" ? v : JSON.stringify(v));
  return file;
}

test("the verdict file: where the contract says, whole and fresh, else unknown; AGENT_SWITCH_HOME first", (t) => {
  const f = fixture(t);
  const env = { HOME: f.root };
  const now = new Date(START);
  assert.equal(verdictFile(env), path.join(f.root, ".agent-switch", "capacity", "verdict.json"));
  assert.equal(verdictFile({ ...env, AGENT_SWITCH_HOME: "/x/state" }), path.join("/x/state", "capacity", "verdict.json"));
  assert.deepEqual(readMachine(env, now), { verdict: "unknown", reason: "no-reading", source: "absent", holds: false });
  writeVerdict(f, verdict());
  assert.deepEqual(readMachine(env, now), { verdict: "hold", reason: "memory-low", source: "file", holds: true });
  assert.equal(readMachine(env, new Date(START + 10_001)).source, "stale", "older than 10 s is no verdict");
  writeVerdict(f, verdict({ candidates: { r10: "hold", r15: "hold" } }));
  assert.equal(readMachine(env, now).source, "invalid", "a partial record is no verdict");
  writeVerdict(f, "{not json");
  assert.equal(readMachine(env, now).verdict, "unknown");
});

test("an agent's start is refused while the machine verdict holds; a person's start goes on and says so", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  writeVerdict(f, verdict());
  const agent = await cli(f, ["up", "--json"], { env: AGENT });
  assert.equal(agent.code, 3, agent.stdout);
  const e = agent.json().error;
  assert.equal(e.needs, "capacity");
  assert.match(e.message, /the machine holds new starts \(memory-low\)/);
  assert.equal(fs.existsSync(path.join(f.home, "environments", "shop.main")), false, "nothing reserved, nothing started");

  const person = await cli(f, ["up", "--json"], { tty: true });
  assert.equal(person.code, 0, person.stderr);
  assert.deepEqual(person.lines()[0].capacity.wouldHold, ["the machine holds new starts (memory-low)"]);
  assert.match(person.stderr, /warning: started by a person although the machine holds new starts/);
});

test("unknown never holds: no file, a stale one, a shadow writer, an engine that cannot be read", async (t) => {
  for (const v of [null, verdict({ sampledAt: START - 60_000 }), verdict({ hold: false })]) {
    const f = fixture(t);
    f.engine.databases.add("shop_template");
    if (v) writeVerdict(f, v);
    const r = await cli(f, ["up", "--json"], { env: AGENT });
    assert.equal(r.code, 0, `${JSON.stringify(v)}: ${r.stdout}`);
    assert.deepEqual(r.lines()[0].capacity.wouldHold, []);
  }
});

test("the engine's own reading: an agent's start that would not fit in the engine's memory is refused; it fits, it starts", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  f.engine.memTotal = 4 * GiB;
  mkTree(f, "two");
  assert.equal((await cli(f, ["up", "--json"], { env: AGENT })).code, 0, "nothing runs yet: fits");
  for (const c of f.engine.containers.values()) if (c.state === "running") f.engine.memUsage.set(c.name, "1GiB");
  const before = f.engine.containers.size;
  const r = await cli(f, ["up", "--tree", "two", "--json"], { env: AGENT });
  assert.equal(r.code, 3, r.stdout);
  assert.match(r.json().error.message, /the engine has 4096 MiB; 1 environment\(s\) use \d+ MiB and one more needs about \d+ MiB/);
  assert.equal(r.json().error.capacity.engine.verdict, "hold");
  assert.equal(f.engine.containers.size, before);
  for (const k of f.engine.memUsage.keys()) f.engine.memUsage.set(k, "100MiB");
  assert.equal((await cli(f, ["up", "--tree", "two", "--json"], { env: AGENT })).code, 0);
  assert.equal((await cli(f, ["up", "--json"], { env: AGENT })).code, 0, "an environment that runs already is not checked again");
});

test("bytesOf reads docker's units", () => {
  assert.equal(bytesOf("512MiB"), 512 * 1024 ** 2);
  assert.equal(bytesOf("1.5GiB"), 1.5 * GiB);
  assert.equal(bytesOf("10kB"), 10_000);
  assert.equal(bytesOf("0B"), 0);
  assert.equal(bytesOf("n/a"), null);
});

test("status --tree <name> [--project <id>] lists that tree's environments only", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  mkTree(f, "two");
  assert.equal((await cli(f, ["up"])).code, 0);
  assert.equal((await cli(f, ["up", "--tree", "two"])).code, 0);
  const ids = async (args: string[]) => ((await cli(f, ["status", ...args, "--json"])).json().environments as { id: string }[]).map((e) => e.id);
  assert.deepEqual(await ids(["--tree", "two"]), ["shop.two"]);
  assert.deepEqual(await ids(["--tree", "two", "--project", "shop"]), ["shop.two"]);
  assert.deepEqual(await ids(["--tree", "two", "--project", "other"]), []);
  assert.deepEqual(await ids(["--project", "shop"]), ["shop.main", "shop.two"]);
  assert.equal((await cli(f, ["status", "shop.main", "--tree", "two"])).code, 2);
  assert.equal((await cli(f, ["status", "--tree", "a=b"])).code, 2);
  assert.equal((await cli(f, ["status", "--tree", "../x"])).code, 2);
});

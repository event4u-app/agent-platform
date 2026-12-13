// Capacity before a start (roadmap "Capacity", spawn 1.5): the machine verdict
// at the place machine-capacity.md § Readers outside Nexus names, and the
// engine's own memory. Unknown never holds; an agent's start holds, a person's
// never waits and names what would have held it. Also `status --tree`.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { bytesOf, cgroupMemoryUsed, readEngine, readMachine, verdictFile } from "../src/capacity.js";
import { layout } from "../src/home.js";
import { cli, type Fixture, fixture, mkTree, SECRET, START } from "./helpers.js";

const AGENT = { CLAUDECODE: "1" };
const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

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

// 3.1 and 3.2: the reading that counts everything (the shadow verdict). A scripted engine: `ps` answers from `boxes()`
// each time it is asked, `stats` from `stats(ids)`; every call is recorded.
interface Box {
  id: string;
  name: string;
  /** The environment it belongs to (this product's label); absent: foreign. */
  env?: string;
  state?: string;
}
type Stats = (ids: string[]) => { code?: number; lines: string[] };
function scripted(o: { memTotal?: number; boxes: () => Box[]; stats: Stats }) {
  const calls: string[][] = [];
  const res = (code: number, stdout: string) => ({ code, stdout, stderr: code ? "failed" : "" });
  const engine = {
    calls,
    run: async (args: string[]) => {
      calls.push(args);
      if (args[0] === "info") return o.memTotal === undefined ? res(1, "") : res(0, `${o.memTotal}\n`);
      if (args[0] === "ps") {
        const owned = args.includes("--filter");
        const rows = o.boxes().filter((b) => !owned || b.env);
        return res(0, rows.map((b) => JSON.stringify({ ID: b.id, Names: b.name, State: b.state ?? "running", Labels: b.env ? `dev.event4u.environment.id=${b.env}` : "com.docker.compose.project=other" })).join("\n"));
      }
      if (args[0] === "stats") {
        const r = o.stats(args.slice(4));
        return res(r.code ?? 0, r.lines.join("\n"));
      }
      return res(1, "");
    },
  };
  return engine;
}
const row = (id: string, mem: string): string => JSON.stringify({ ID: id.slice(0, 12), Container: id, Name: `n-${id}`, MemUsage: `${mem} / 8GiB` });
const memOf = (m: Record<string, string>): Stats => (ids) => ({ lines: ids.flatMap((i) => (i in m ? [row(i, m[i] as string)] : [])) });
const TWO: Box[] = [
  { id: "aaaaaaaaaaaa1", name: "shop-main-api", env: "shop.main" },
  { id: "bbbbbbbbbbbb2", name: "shop-two-api", env: "shop.two" },
];
const free = { host: () => 64 * GiB, used: () => null };

test("3.1 both lines: the whole reading counts, and fits", async () => {
  const e = scripted({ memTotal: 8 * GiB, boxes: () => TWO, stats: memOf({ aaaaaaaaaaaa1: "500MiB", bbbbbbbbbbbb2: "500MiB" }) });
  const r = await readEngine(e as never, () => null, free);
  assert.equal(r.counted.verdict, "go", r.counted.reason);
  assert.equal(r.counted.usedBytes, 1000 * MiB);
  assert.equal(r.counted.ownBytes, 1000 * MiB);
  assert.equal(r.verdict, "go", "today's verdict says the same");
});

test("3.1 one line of two: unknown with the reason, never a lower estimate (today's verdict halves it, unchanged in shadow)", async () => {
  const e = scripted({ memTotal: 8 * GiB, boxes: () => TWO, stats: memOf({ aaaaaaaaaaaa1: "500MiB" }) });
  const r = await readEngine(e as never, () => null, free);
  assert.equal(r.counted.verdict, "unknown");
  assert.match(r.counted.reason, /no memory line for shop-two-api/);
  assert.equal(r.counted.usedBytes, null, "no number from an incomplete reading");
  assert.equal(r.estimateBytes, 250 * MiB, "today's algorithm (S3: agents obey it until the pilot decides)");
  assert.equal(e.calls.filter((c) => c[0] === "stats").length, 3, "today's own reading, then the counted one read once more before saying unknown");
});

test("3.1 two zeros with running services: a nested engine, read at the outer container's cgroup, never as zero", async () => {
  const zeros = memOf({ aaaaaaaaaaaa1: "0B", bbbbbbbbbbbb2: "0B" });
  const unread = await readEngine(scripted({ memTotal: 8 * GiB, boxes: () => TWO, stats: zeros }) as never, () => null, free);
  assert.equal(unread.counted.verdict, "unknown");
  assert.match(unread.counted.reason, /0 B for every running container/);
  const read = await readEngine(scripted({ memTotal: 8 * GiB, boxes: () => TWO, stats: zeros }) as never, () => null, { ...free, used: () => 3 * GiB });
  assert.equal(read.counted.nested, true);
  assert.equal(read.counted.usedBytes, 3 * GiB, "the outer container's memory.current, not the sum of zeros");
  assert.equal(read.counted.ownBytes, 3 * GiB, "every running container is this product's");
  assert.equal(cgroupMemoryUsed(() => "3221225472\n"), 3 * GiB);
  assert.equal(cgroupMemoryUsed(() => "x"), null);
  assert.equal(cgroupMemoryUsed(() => {
    throw new Error("ENOENT");
  }), null);
});

test("3.1 two plausible lines that do not fit: hold, with the numbers in the reason", async () => {
  const e = scripted({ memTotal: 4 * GiB, boxes: () => TWO, stats: memOf({ aaaaaaaaaaaa1: "1.5GiB", bbbbbbbbbbbb2: "1.5GiB" }) });
  const r = await readEngine(e as never, () => null, { ...free, estimateBytes: GiB });
  assert.equal(r.counted.verdict, "hold");
  assert.equal(r.counted.availableBytes, 4 * GiB * 0.9 - 3 * GiB);
  assert.match(r.counted.reason, /the engine has 4096 MiB; it uses 3072 MiB \(3072 MiB of it this product's\)/);
});

test("3.1 a container that changed between list and stats: read once more; still changing, unknown", async () => {
  let n = 0;
  const lists = [TWO, [TWO[0] as Box, { id: "cccccccccccc3", name: "shop-three-api", env: "shop.three" }]];
  const all = { aaaaaaaaaaaa1: "100MiB", bbbbbbbbbbbb2: "100MiB", cccccccccccc3: "200MiB" };
  const once = scripted({ memTotal: 8 * GiB, boxes: () => (lists[Math.min(n++, 1)] as Box[]), stats: memOf(all) });
  const r = await readEngine(once as never, () => null, free);
  assert.equal(r.counted.verdict, "go", r.counted.reason);
  assert.equal(r.counted.usedBytes, 300 * MiB, "the second reading: a and c");
  let k = 0;
  const flapping = scripted({ memTotal: 8 * GiB, boxes: () => (lists[k++ % 2] as Box[]), stats: memOf(all) });
  const u = await readEngine(flapping as never, () => null, free);
  assert.equal(u.counted.verdict, "unknown");
  assert.match(u.counted.reason, /the running containers changed while they were measured/);
});

test("3.1 a duplicate, an unreadable or a failed reading is unknown", async () => {
  const dup = scripted({ memTotal: 8 * GiB, boxes: () => TWO, stats: (ids) => ({ lines: [...ids.map((i) => row(i, "1MiB")), row("aaaaaaaaaaaa1", "1MiB")] }) });
  assert.match((await readEngine(dup as never, () => null, free)).counted.reason, /two memory lines for shop-main-api/);
  const bad = scripted({ memTotal: 8 * GiB, boxes: () => TWO, stats: (ids) => ({ lines: [row(ids[0] as string, "1MiB"), "{not json"] }) });
  assert.equal((await readEngine(bad as never, () => null, free)).counted.verdict, "unknown");
  const nope = scripted({ memTotal: 8 * GiB, boxes: () => TWO, stats: () => ({ code: 1, lines: [] }) });
  assert.match((await readEngine(nope as never, () => null, free)).counted.reason, /could not be measured/);
});

test("3.2 foreign load counts; this product's share apart; today's verdict sees only its own", async () => {
  const boxes = [TWO[0] as Box, { id: "ffffffffffff9", name: "main-stack-db" }];
  const e = scripted({ memTotal: 4 * GiB, boxes: () => boxes, stats: memOf({ aaaaaaaaaaaa1: "512MiB", ffffffffffff9: "2GiB" }) });
  const r = await readEngine(e as never, () => null, { ...free, estimateBytes: 1.5 * GiB });
  assert.equal(r.counted.usedBytes, 2.5 * GiB);
  assert.equal(r.counted.ownBytes, 0.5 * GiB);
  assert.equal(r.counted.verdict, "hold", "3.6 GiB plan value − 2.5 GiB leaves less than 1.5 GiB");
  assert.equal(r.verdict, "go", "today's verdict ignores the main stack");
  const only = scripted({ memTotal: 4 * GiB, boxes: () => [boxes[1] as Box], stats: memOf({ ffffffffffff9: "3.5GiB" }) });
  const o = await readEngine(only as never, () => null, free);
  assert.equal(o.verdict, "go", "today: no environment runs, so go");
  assert.equal(o.counted.verdict, "hold", "the engine is full of someone else's containers");
});

test("3.2 the limit is the smallest of engine, host and cgroup; starts not yet visible count at their estimate", async () => {
  const e = (): ReturnType<typeof scripted> => scripted({ memTotal: 32 * GiB, boxes: () => [TWO[0] as Box], stats: memOf({ aaaaaaaaaaaa1: "1GiB" }) });
  const r = await readEngine(e() as never, () => 8 * GiB, { ...free, host: () => 16 * GiB, starting: [{ id: "shop.two", bytes: 2 * GiB }, { id: "shop.main", bytes: 2 * GiB }] });
  assert.deepEqual(r.counted.limits, { engine: 32 * GiB, host: 16 * GiB, cgroup: 8 * GiB });
  assert.equal(r.counted.limitBytes, 8 * GiB);
  assert.equal(r.counted.pendingBytes, 2 * GiB, "shop.main's containers already run: counted in the total, not again");
  assert.equal(r.counted.availableBytes, 8 * GiB * 0.9 - GiB - 2 * GiB);
  const none = scripted({ memTotal: 8 * GiB, boxes: () => [], stats: memOf({}) });
  const n = await readEngine(none as never, () => null, { ...free, starting: [{ id: "shop.two", bytes: 7.5 * GiB }] });
  assert.equal(n.verdict, "go", "today: nothing runs");
  assert.equal(n.counted.verdict, "hold", "a start still on its way takes its share");
});

test("3.5 every start logs today's and the counted verdict side by side; agents obey today's; a person sees both", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  f.engine.memTotal = 4 * GiB;
  f.engine.foreign();
  f.engine.memUsage.set("someone-else", "3.8GiB");
  const agent = await cli(f, ["up", "--json"], { env: AGENT });
  assert.equal(agent.code, 0, "S3: the agent obeys today's verdict, which ignores the main stack");
  const shadow = agent.lines()[0].capacity.shadow;
  assert.equal(shadow.old, "go");
  assert.equal(shadow.new, "hold");
  assert.equal(shadow.binding, false);
  assert.match(shadow.reasons[0], /the engine has 4096 MiB; it uses \d+ MiB/);
  const log = layout(f.home).capacityShadow;
  assert.ok(log.startsWith(f.home), "in the home: removing the home (uninstall) removes it");
  const first = JSON.parse(fs.readFileSync(log, "utf8").trim().split("\n")[0] as string);
  assert.equal(first.env, "shop.main");
  assert.equal(first.kind, "up");
  assert.equal(first.caller, "agent");
  assert.equal(first.old, "go");
  assert.equal(first.new, "hold");
  assert.ok(!fs.readFileSync(log, "utf8").includes(SECRET), "no env-file value in the log");

  mkTree(f, "two");
  const person = await cli(f, ["up", "--tree", "two"], { tty: true });
  assert.equal(person.code, 0, person.stderr);
  assert.match(person.stdout, /capacity: go \(agents obey this\); counting everything: hold — the engine has 4096 MiB/);
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 2);
});

// Review of 3.1–3.5: the shadow reading never moves today's verdict. A foreign container that exits between the list
// and `docker stats` makes a stats call that names it fail; today's reading names only this product's containers.
function foreignExits(o: { foreignStaysListed: boolean }) {
  let gone = false;
  const foreign: Box = { id: "ffffffffffff9", name: "main-stack-db" };
  const e = scripted({
    memTotal: 4 * GiB,
    boxes: () => (gone && !o.foreignStaysListed ? TWO : [...TWO, foreign]),
    stats: (ids) => {
      if (ids.includes(foreign.id)) {
        gone = true;
        return { code: 1, lines: [] };
      }
      return memOf({ aaaaaaaaaaaa1: "1.5GiB", bbbbbbbbbbbb2: "1.5GiB" })(ids);
    },
  });
  return e;
}

test("review A: a failed shadow reading leaves today's verdict as it was (own containers hold), the counted one unknown", async () => {
  const r = await readEngine(foreignExits({ foreignStaysListed: true }) as never, () => null, free);
  assert.equal(r.verdict, "hold", `${r.verdict}: ${r.reason}`);
  assert.equal(r.usedBytes, 3 * GiB);
  assert.equal(r.counted.verdict, "unknown");
  assert.match(r.counted.reason, /could not be measured/);
});

test("review A: a shadow reading that succeeds on its retry never feeds its failed first sample into today's verdict", async () => {
  const r = await readEngine(foreignExits({ foreignStaysListed: false }) as never, () => null, free);
  assert.equal(r.verdict, "hold", `${r.verdict}: ${r.reason}`);
  assert.equal(r.estimateBytes, 1.5 * GiB);
  assert.notEqual(r.counted.verdict, "unknown", r.counted.reason);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { AnswererFacts } from "../src/crowd-answerer.js";
import type { Swarm } from "../src/swarms.js";
import {
  assignRoles,
  ceilingRefusal,
  EXPLORER_CEILING_DEFAULT,
  EXPLORER_CEILING_MAX,
  explorerPreamble,
  hostMembers,
  parseRoles,
  readExplorerSettings,
  resetExplorerSettings,
  resolveSwarmTarget,
  stripPreamble,
  writeExplorerSettings,
  DEFAULT_ROLES,
  type SwarmTarget,
} from "../src/swarm-target.js";

const tmp = (): string => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "swarm-target-")));

/** A project whose environment file declares the given hosts. */
function project(envs: { name: string; class: string; hosts: string[] }[] | null): string {
  const dir = tmp();
  if (envs) {
    fs.mkdirSync(path.join(dir, ".agent-harness"));
    const file = { version: 1, confirmed: { by: "owner", at: "2026-12-01T10:00:00Z" }, environments: envs };
    fs.writeFileSync(path.join(dir, ".agent-harness", "environments.json"), JSON.stringify(file));
  }
  return dir;
}

const person: AnswererFacts = { tty: true, env: {}, host: { hostedKey: null, underAgent: false, inPane: false } };
const agent: AnswererFacts = { tty: true, env: {}, host: { hostedKey: null, underAgent: true, inPane: false } };

test("4.2: a loopback target is local and starts without a question", () => {
  const r = resolveSwarmTarget("http://localhost:3000/shop?x=1", project(null), { members: 3, facts: () => person });
  assert.ok("target" in r, JSON.stringify(r));
  assert.deepEqual(r.target, { origin: "http://localhost:3000", path: "/shop", host: "localhost:3000", class: "local" });
});

test("4.2: an undeclared host is unknown and refused, naming the members and the host", () => {
  const r = resolveSwarmTarget("https://shop.example.com/", project(null), { members: 4, facts: () => person });
  assert.ok("refused" in r);
  assert.match(r.refused, /unknown/);
  assert.match(r.refused, /4 explorers/);
  assert.match(r.refused, /shop\.example\.com:443/);
  assert.match(r.refused, /--confirm-host/);
});

test("4.2: a production host is refused unless the person types the host back in their own terminal", () => {
  const p = project([{ name: "live", class: "production", hosts: ["shop.example.com"] }]);
  const refused = resolveSwarmTarget("https://shop.example.com/", p, { members: 2, facts: () => person });
  assert.ok("refused" in refused && /production/.test(refused.refused));
  const wrong = resolveSwarmTarget("https://shop.example.com/", p, { members: 2, confirmHost: "shop.example.com:80", facts: () => person });
  assert.ok("refused" in wrong && /does not match/.test(wrong.refused));
  const below = resolveSwarmTarget("https://shop.example.com/", p, { members: 2, confirmHost: "shop.example.com:443", facts: () => agent });
  assert.ok("refused" in below && /below an agent/.test(below.refused));
  const ok = resolveSwarmTarget("https://shop.example.com/", p, { members: 2, confirmHost: "shop.example.com:443", facts: () => person });
  assert.ok("target" in ok, JSON.stringify(ok));
  assert.equal(ok.target.class, "production");
  assert.equal(ok.target.confirmed, true);
});

test("4.2: declared development and staging hosts start; --confirm-host on them is not needed and not recorded", () => {
  const p = project([
    { name: "dev", class: "development", hosts: ["dev.example.com"] },
    { name: "stage", class: "staging", hosts: ["stage.example.com"] },
  ]);
  const dev = resolveSwarmTarget("https://dev.example.com/a", p, { members: 1, facts: () => person });
  const stage = resolveSwarmTarget("https://stage.example.com/b", p, { members: 1, facts: () => agent });
  assert.ok("target" in dev && dev.target.class === "development" && dev.target.confirmed === undefined);
  assert.ok("target" in stage && stage.target.class === "staging");
});

test("4.2: a URL the crowd would refuse is refused here too", () => {
  for (const bad of ["", "ftp://x/", "http://user:pw@localhost/", "http://a b/"]) {
    const r = resolveSwarmTarget(bad, project(null), { members: 1, facts: () => person });
    assert.ok("refused" in r, bad);
  }
});

const target = (host: string, cls: SwarmTarget["class"] = "local"): SwarmTarget => ({ origin: `http://${host}`, path: "/", host, class: cls });
const swarm = (t: SwarmTarget | undefined, states: string[], endedAt?: string): Swarm =>
  ({ id: `sw-${Math.random()}`, createdAt: "", folder: "/f", taskSha: "a".repeat(64), worktree: false, evaluations: [], members: states.map((state) => ({ tool: "claude", model: "", effort: "", account: "a", state })), ...(t ? { target: t } : {}), ...(endedAt ? { endedAt } : {}) }) as Swarm;

test("4.1: members per host count running swarms on the same destination, loopback spellings as one", () => {
  const all = [
    swarm(target("localhost:3000"), ["started", "waiting", "failed"]),
    swarm(target("127.0.0.1:3000"), ["planned"]),
    swarm(target("localhost:3000"), ["started"], "2026-12-10T00:00:00Z"),
    swarm(target("localhost:4000"), ["started"]),
    swarm(undefined, ["started", "started"]),
  ];
  assert.equal(hostMembers(all, "localhost:3000"), 3);
  assert.equal(hostMembers(all, "[::1]:3000"), 3);
  assert.equal(hostMembers(all, "localhost:4000"), 1);
});

test("4.1: above the ceiling the start is refused with the numbers, never cut down", () => {
  const all = [swarm(target("localhost:3000"), ["started", "started", "started"])];
  assert.equal(ceilingRefusal(all, "localhost:3000", 2, 5), null);
  const r = ceilingRefusal(all, "localhost:3000", 3, 5);
  assert.ok(r);
  assert.match(r, /6 members on localhost:3000/);
  assert.match(r, /ceiling per host is 5/);
  assert.match(r, /swarm explorers set --max-per-host/);
});

test("4.4: roles cycle over the members", () => {
  assert.deepEqual(assignRoles(5, ["a", "b"]), ["a", "b", "a", "b", "a"]);
  assert.deepEqual(assignRoles(2, ["a", "b", "c"]), ["a", "b"]);
});

test("4.4: roles are short labels; text that is not is refused", () => {
  assert.deepEqual(parseRoles(" first-time visitor , Käufer "), ["first-time visitor", "Käufer"]);
  assert.throws(() => parseRoles(""), /at least one role/);
  assert.throws(() => parseRoles("a".repeat(61)), /60 characters/);
  assert.throws(() => parseRoles("visit; rm -rf"), /letters, digits/);
  assert.throws(() => parseRoles(Array.from({ length: 13 }, (_, i) => `r${i}`).join(",")), /at most 12/);
});

test("4.4: the preamble names role and area; production and unknown add the read-only line; strip takes it off exactly", () => {
  const local = explorerPreamble(target("localhost:3000"), "returning visitor", 3);
  assert.match(local, /Role: returning visitor/);
  assert.match(local, /Area: http:\/\/localhost:3000\//);
  assert.match(local, /Visit only localhost:3000/);
  assert.doesNotMatch(local, /Read only/);
  const prod = explorerPreamble({ ...target("shop.example.com:443", "production"), origin: "https://shop.example.com" }, "x", 1);
  assert.match(prod, /Read only/);
  const text = `${local}\n\nFind what breaks`;
  assert.equal(stripPreamble(text, target("localhost:3000"), "returning visitor", 3), "Find what breaks");
  assert.equal(stripPreamble(text, target("localhost:3000"), "other", 3), text);
});

test("settings: defaults, bounds, a write and the way out", () => {
  const file = path.join(tmp(), "explorers.json");
  assert.deepEqual(readExplorerSettings(file), { maxPerHost: EXPLORER_CEILING_DEFAULT, roles: [...DEFAULT_ROLES] });
  assert.equal(EXPLORER_CEILING_DEFAULT, 5);
  writeExplorerSettings({ maxPerHost: 3, roles: ["a"] }, file);
  assert.deepEqual(readExplorerSettings(file), { maxPerHost: 3, roles: ["a"] });
  assert.throws(() => writeExplorerSettings({ maxPerHost: 0, roles: ["a"] }, file), /1 to 12/);
  assert.throws(() => writeExplorerSettings({ maxPerHost: EXPLORER_CEILING_MAX + 1, roles: ["a"] }, file), /1 to 12/);
  fs.writeFileSync(file, '{"schema":1,"maxPerHost":99,"roles":["ok","bad;"]}');
  assert.deepEqual(readExplorerSettings(file), { maxPerHost: EXPLORER_CEILING_DEFAULT, roles: ["ok"] });
  assert.equal(resetExplorerSettings(file), true);
  assert.equal(fs.existsSync(file), false);
  assert.equal(resetExplorerSettings(file), false);
});

// --- the start path (commands/swarm.ts) ---

import { cmdSwarm, ExplorerCeilingReached, memberTask, resumeWaiting, startSwarm, type Self } from "../src/commands/swarm.js";
import { findSwarm, readSwarms } from "../src/swarms.js";

const TASK = "Find what breaks in the checkout";
function fakeSelf(firstMessage: () => string) {
  const starts: string[][] = [];
  const self: Self = (args) => {
    if (args[0] === "host" && args[1] === "start") {
      starts.push(args);
      return { ok: true, out: JSON.stringify({ key: `claude/a/s${starts.length}` }), err: "" };
    }
    if (args[0] === "host" && args[1] === "list") return { ok: true, out: JSON.stringify({ hosted: starts.map((_, k) => ({ key: `claude/a/s${k + 1}`, alive: true })) }), err: "" };
    if (args[0] === "timeline") return { ok: true, out: JSON.stringify({ events: [{ t: "message", role: "user", text: firstMessage() }] }), err: "" };
    return { ok: false, out: "", err: "unexpected" };
  };
  return { self, starts };
}
const resolve = () => ({ name: "a", why: [] }) as never;
const promptOf = (args: string[]) => args[args.indexOf("--prompt") + 1]!;
const claude = { tool: "claude" as const, model: "", effort: "" };
const local = target("localhost:3000");

test("4.4: each member starts with its role and the area before the task; the record shows each role", async () => {
  const file = path.join(tmp(), "swarms.json");
  const { self, starts } = fakeSelf(() => TASK);
  const s = await startSwarm({ folder: tmp(), prompt: TASK, worktree: false, members: [claude, claude, claude], explorers: { target: local, roles: ["a", "b"], maxPerHost: 5 } }, { self, resolve, file, head: () => null });
  assert.deepEqual(s.members.map((m) => m.role), ["a", "b", "a"]);
  assert.deepEqual(s.target, local);
  assert.equal(starts.length, 3);
  starts.forEach((args, i) => assert.equal(promptOf(args), `${explorerPreamble(local, ["a", "b", "a"][i]!, 3)}\n\n${TASK}`));
  assert.equal(findSwarm(s.id, file)!.members[1]!.role, "b");
});

test("4.1: a start above the ceiling writes and starts nothing", async () => {
  const file = path.join(tmp(), "swarms.json");
  const { self, starts } = fakeSelf(() => TASK);
  await startSwarm({ folder: tmp(), prompt: TASK, worktree: false, members: [claude, claude, claude], explorers: { target: local, roles: ["a"], maxPerHost: 5 } }, { self, resolve, file, head: () => null });
  await assert.rejects(
    startSwarm({ folder: tmp(), prompt: TASK, worktree: false, members: [claude, claude, claude], explorers: { target: target("127.0.0.1:3000"), roles: ["a"], maxPerHost: 5 } }, { self, resolve, file, head: () => null }),
    (e: unknown) => e instanceof ExplorerCeilingReached && /6 members on 127\.0\.0\.1:3000/.test((e as Error).message),
  );
  assert.equal(readSwarms(file).length, 1);
  assert.equal(starts.length, 3);
});

test("4.4: a held member that starts later gets the same preamble; its task is read back through member 1's", async () => {
  const file = path.join(tmp(), "swarms.json");
  let first = "";
  const { self, starts } = fakeSelf(() => first);
  let t = 1_000_000;
  const hold = { admit: async (tier: string) => (tier === "interactive" ? { verdict: "go" as const, reason: "ok" } : { verdict: "hold" as const, reason: "memory-low" }) };
  const s = await startSwarm({ folder: tmp(), prompt: TASK, worktree: false, members: [claude, claude], explorers: { target: local, roles: ["a", "b"], maxPerHost: 5 } }, { self, resolve, file, head: () => null, capacity: hold, now: () => t, sleep: async (ms) => void (t += ms) });
  first = promptOf(starts[0]!);
  assert.equal(findSwarm(s.id, file)!.members[1]!.state, "waiting");
  await resumeWaiting({ self, file, capacity: { admit: async () => ({ verdict: "go", reason: "ok" }) } } as never);
  const after = findSwarm(s.id, file)!;
  assert.equal(after.members[1]!.state, "started", JSON.stringify(after.members[1]));
  assert.equal(promptOf(starts.at(-1)!), memberTask(after, 1, TASK));
});

test("a swarm without --target is unchanged: no role, no preamble", async () => {
  const file = path.join(tmp(), "swarms.json");
  const { self, starts } = fakeSelf(() => TASK);
  const s = await startSwarm({ folder: tmp(), prompt: TASK, worktree: false, members: [claude, claude] }, { self, resolve, file, head: () => null });
  assert.equal(s.target, undefined);
  assert.ok(s.members.every((m) => m.role === undefined));
  assert.ok(starts.every((a) => promptOf(a) === TASK));
});

test("CLI: --roles or --confirm-host without --target are refused; --dry-run --target reports class, count and ceiling", async () => {
  const exit = process.exit;
  const said: string[] = [];
  const { log, error } = console;
  console.log = (...a: unknown[]) => void said.push(a.join(" "));
  console.error = (...a: unknown[]) => void said.push(a.join(" "));
  process.exit = ((c?: number) => {
    throw new Error(`exit ${c}`);
  }) as typeof process.exit;
  try {
    const dir = tmp();
    await assert.rejects(async () => cmdSwarm("start", undefined, { cwd: dir, members: "claude", prompt: "go", roles: "a" }), /exit 1/);
    assert.match(said.join("\n"), /go with --target/);
    await assert.rejects(async () => cmdSwarm("start", undefined, { cwd: dir, members: "claude", prompt: "go", target: "https://nowhere.example.com/" }, undefined, () => true, undefined, [], undefined, () => person), /exit 1/);
    assert.match(said.join("\n"), /unknown/);
    said.length = 0;
    await cmdSwarm("start", undefined, { cwd: dir, members: "claude,claude", target: "http://localhost:5173/cart", roles: "x,y", "dry-run": true });
    const out = JSON.parse(said.join("\n"));
    assert.equal(out.target.class, "local");
    assert.equal(out.maxPerHost, readExplorerSettings().maxPerHost);
    assert.equal(typeof out.hostMembers, "number");
    assert.deepEqual(out.members.map((m: { role: string }) => m.role), ["x", "y"]);
  } finally {
    process.exit = exit;
    Object.assign(console, { log, error });
  }
});

test("review: a first message read back with CRLF line endings still strips its preamble", () => {
  const text = `${explorerPreamble({ ...target("shop.example.com:443", "production"), origin: "https://shop.example.com" }, "r", 2)}\n\nThe task`.replace(/\n/g, "\r\n");
  assert.equal(stripPreamble(text, { ...target("shop.example.com:443", "production"), origin: "https://shop.example.com" }, "r", 2), "The task");
});

test("review: the ceiling is read when the locked check runs, not before", async () => {
  const file = path.join(tmp(), "swarms.json");
  const { self, starts } = fakeSelf(() => TASK);
  let reads = 0;
  const max = () => (reads++, 2);
  await assert.rejects(
    startSwarm({ folder: tmp(), prompt: TASK, worktree: false, members: [claude, claude, claude], explorers: { target: local, roles: ["a"], maxPerHost: max } }, { self, resolve, file, head: () => null }),
    (e: unknown) => e instanceof ExplorerCeilingReached && /ceiling per host is 2/.test((e as Error).message),
  );
  assert.equal(reads, 1);
  assert.equal(starts.length, 0);
});

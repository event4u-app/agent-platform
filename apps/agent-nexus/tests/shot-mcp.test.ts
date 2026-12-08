// shot_request on the stdio MCP server (docs/contracts/mcp.md, Asking for a
// screenshot): an agent asks the person for a screenshot. The
// ask is bound to the caller's own resolved session, which must have a chat
// composer that can attach images; the answer is the person's own Send there.
// Nothing image-shaped, no id and no path ever comes back over MCP.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore } from "../src/link/requests.js";
import { ProposalStore } from "../src/link/proposals.js";
import { DEFAULT_DOOR, GROUPS, parseDoor, type Door } from "../src/link/door.js";
import type { McpAuditLine } from "../src/link/audit.js";
import { SHOT_COOLDOWN_MS, SHOTS_PENDING_MAX, SHOT_TTL_MS, ShotStore, shotsDir, validShot } from "../src/link/shots.js";
import { callerBridgePid, chatBridgePid, psParent } from "../src/link/shot-request.js";
import { InputLeases } from "../src/host/lease.js";

const T0 = Date.parse("2026-12-08T12:00:00Z");
const ME = "claude/work/aaaa1111-2222-3333-4444-555555555555";
const SHOT_DOOR: Door = { tier: 1, groups: ["shot"], readOnly: false, scope: null };
// The process tree of a chat: bridge (holds the composer lease) → claude → this MCP server.
const SELF = 7001;
const CLAUDE = 7002;
const BRIDGE = 7003;
const TREE: Record<number, number> = { [SELF]: CLAUDE, [CLAUDE]: BRIDGE };
const ANCESTRY = { pid: SELF, parentOf: (p: number) => TREE[p] ?? null };

const CORPUS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../tests/fixtures/secrets");
const LIMITS = new Set(
  fs
    .readFileSync(path.join(CORPUS, "limits.txt"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.replace(/#.*/, "").trim())
    .filter(Boolean),
);
// The one-line fixtures without a link: refused for being a credential and for nothing else.
const ONE_LINE_SECRETS = fs
  .readdirSync(path.join(CORPUS, "found"))
  .filter((f) => f.endsWith(".txt") && !LIMITS.has(f.slice(0, -4)))
  .sort()
  .map((f) => fs.readFileSync(path.join(CORPUS, "found", f), "utf8").replace(/\r\n/g, "\n").split("{{cut}}").join("").trim())
  .filter((s) => !s.includes("\n") && !s.includes("://") && !s.includes("](") && s.length <= 300);

interface Env {
  root: string;
  clock: { now: number };
  audit: McpAuditLine[];
  deps: (door: Door, over?: Partial<McpDeps>) => McpDeps;
}

function env(): Env {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-shot-"));
  const clock = { now: T0 };
  const audit: McpAuditLine[] = [];
  const never = () => {
    throw new Error("not called");
  };
  const deps = (door: Door, over: Partial<McpDeps> = {}): McpDeps => ({
    version: "0.0.0",
    now: () => clock.now,
    enabled: () => true,
    status: () => ({ enabled: true, contract: 1 }),
    limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }),
    whoami: () => ({ account: "claude/work", session: ME, source: "CLAUDE_CONFIG_DIR" }),
    store: () => new RequestStore(root, () => clock.now),
    request: never,
    decide: never,
    proposals: () => new ProposalStore(path.join(root, "p"), () => clock.now),
    shots: () => new ShotStore(shotsDir(root), () => clock.now),
    composer: (s) => (s === ME ? BRIDGE : null),
    ancestry: ANCESTRY,
    audit: (l) => audit.push(l),
    door,
    ...over,
  });
  return { root, clock, audit, deps };
}

type Answer = { result: { isError: boolean; structuredContent?: any; content: { text: string }[] } };
const hello = (h: (m: Rpc) => unknown, name = "claude-code") =>
  h({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", clientInfo: { name } } });
const ask = (h: (m: Rpc) => unknown, reason: unknown = "Show me the error dialog") =>
  h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shot_request", arguments: { reason } } }) as Answer;
const listed = (h: (m: Rpc) => unknown) => (h({ jsonrpc: "2.0", id: 2, method: "tools/list" }) as { result: { tools: { name: string; annotations: any }[] } }).result.tools;
const files = (root: string) => {
  try {
    return fs.readdirSync(shotsDir(root)).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
};

test("the default door does not offer shot_request; --groups shot does, with its annotations", () => {
  const e = env();
  assert.ok((GROUPS as readonly string[]).includes("shot"));
  assert.ok(!listed(createMcpHandler(e.deps(DEFAULT_DOOR))).some((t) => t.name === "shot_request"));
  assert.ok(!parseDoor({}).groups.includes("shot" as never));
  const tool = listed(createMcpHandler(e.deps(SHOT_DOOR))).find((t) => t.name === "shot_request");
  assert.ok(tool);
  assert.deepEqual(tool.annotations, { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false });
  const names = listed(createMcpHandler(e.deps({ tier: 3, groups: ["shot"], readOnly: false, scope: null }))).map((t) => t.name);
  assert.deepEqual(names, ["shot_request"], "no shot_get, nothing that reads a picture");
});

test("mcp serve accepts --groups shot beside at most two other groups, and beside act only alone", () => {
  assert.deepEqual(parseDoor({ groups: "shot" }).groups, ["shot"]);
  assert.deepEqual(parseDoor({ groups: "link,sessions,shot" }).groups, ["link", "sessions", "shot"]);
  assert.throws(() => parseDoor({ groups: "link,sessions,catalog,shot" }), /shot is served beside at most two other groups/);
  assert.deepEqual(parseDoor({ groups: "act,shot" }).groups, ["act", "shot"]);
  assert.throws(() => parseDoor({ groups: "link,act,shot" }), /act is served beside at most one other group/);
});

test("shot_request is tier 1: refused at tier 0 and on a --read-only server, nothing written", () => {
  const e = env();
  for (const door of [{ ...SHOT_DOOR, tier: 0 }, { ...SHOT_DOOR, readOnly: true }] as Door[]) {
    assert.equal(ask(createMcpHandler(e.deps(door))).result.isError, true);
  }
  assert.deepEqual(files(e.root), []);
});

test("no resolved session (a Codex caller, an unknown one): refused as no-session, counted in the audit line", () => {
  const e = env();
  for (const who of [
    { account: "codex/work", session: null, source: "CODEX_HOME" },
    { account: null, session: null, source: "none" },
    { account: "claude/work", session: "claude/other/aaaa", source: "CLAUDE_CONFIG_DIR" },
  ]) {
    const r = ask(createMcpHandler(e.deps(SHOT_DOOR, { whoami: () => who })));
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /no-session/);
  }
  assert.deepEqual(files(e.root), []);
  assert.deepEqual(
    e.audit.map((l) => [l.tool, l.outcome, l.refusedBy, l.refusal]),
    Array(3).fill(["shot_request", "refused", "rule", "no-session"]),
  );
});

test("a session without a chat composer that attaches images is refused as no-composer", () => {
  const e = env();
  const r = ask(createMcpHandler(e.deps(SHOT_DOOR, { composer: () => null })));
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /no-composer/);
  assert.deepEqual(files(e.root), []);
  // Absent composer check: fail closed.
  const r2 = ask(createMcpHandler(e.deps(SHOT_DOOR, { composer: undefined })));
  assert.match(r2.result.content[0].text, /no-composer/);
  assert.equal(e.audit.at(-1)!.refusal, "no-composer");
});

test("success writes one 0600 file in a 0700 folder; the answer names no id and no path", () => {
  const e = env();
  const h = createMcpHandler(e.deps(SHOT_DOOR));
  hello(h, "claude-code");
  const r = ask(h, "Show me the error dialog");
  assert.equal(r.result.isError, false, r.result.content[0].text);
  const [f] = files(e.root);
  assert.ok(f, "one file");
  assert.equal(files(e.root).length, 1);
  const id = f.slice(0, -5);
  const text = r.result.content[0].text;
  assert.ok(!text.includes(id), "the answer holds the id");
  assert.ok(!text.includes(e.root) && !text.includes("shots"), "the answer holds a path");
  assert.match(text, /next message in this session/);
  assert.match(text, /Do not poll/);
  assert.ok(!/image|base64|data:/i.test(JSON.stringify(r.result.structuredContent)), "nothing image-shaped");
  const rec = JSON.parse(fs.readFileSync(path.join(shotsDir(e.root), f), "utf8"));
  assert.deepEqual(
    { id: rec.id, account: rec.account, session: rec.session, client: rec.client, reason: rec.reason, state: rec.state },
    { id, account: "claude/work", session: ME, client: "claude-code", reason: "Show me the error dialog", state: "pending" },
  );
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.join(shotsDir(e.root), f)).mode & 0o777, 0o600);
    assert.equal(fs.statSync(shotsDir(e.root)).mode & 0o777, 0o700);
  }
  assert.deepEqual([e.audit.at(-1)!.outcome, e.audit.at(-1)!.refusal], ["allowed", undefined]);
});

test("a second ask while one waits in the same session is refused as pending; another session may ask", () => {
  const e = env();
  const h = createMcpHandler(e.deps(SHOT_DOOR));
  assert.equal(ask(h).result.isError, false);
  const r = ask(h);
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /pending/);
  const other = "claude/work/bbbb";
  assert.equal(ask(createMcpHandler(e.deps(SHOT_DOOR, { whoami: () => ({ account: "claude/work", session: other, source: "x" }), composer: () => BRIDGE }))).result.isError, false);
  assert.equal(files(e.root).length, 2);
});

test("after a dismiss the same session waits ten minutes (cooldown); an answer does not hold it back", () => {
  const e = env();
  const h = createMcpHandler(e.deps(SHOT_DOOR));
  ask(h);
  const store = new ShotStore(shotsDir(e.root), () => e.clock.now);
  const [first] = store.list();
  assert.equal(store.decide(first.id, "dismissed").applied, true);
  e.clock.now += SHOT_COOLDOWN_MS - 1000;
  const r = ask(h);
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /cooldown/);
  e.clock.now += 2000;
  assert.equal(ask(h).result.isError, false);
  const second = store.list().find((s) => s.state === "pending")!;
  store.decide(second.id, "answered");
  assert.equal(ask(h).result.isError, false, "an answered ask is no reason to wait");
});

test(`at most ${SHOTS_PENDING_MAX} asks wait at once: the next one is refused as too-many`, () => {
  const e = env();
  for (let i = 0; i < SHOTS_PENDING_MAX; i++) {
    const s = `claude/work/s${i}`;
    const r = ask(createMcpHandler(e.deps(SHOT_DOOR, { whoami: () => ({ account: "claude/work", session: s, source: "x" }), composer: () => BRIDGE })));
    assert.equal(r.result.isError, false, r.result.content[0].text);
  }
  const r = ask(createMcpHandler(e.deps(SHOT_DOOR)));
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /too-many/);
  assert.equal(files(e.root).length, SHOTS_PENDING_MAX);
});

test("an ask past 24 hours no longer waits: it neither blocks a new one nor counts as pending", () => {
  const e = env();
  const h = createMcpHandler(e.deps(SHOT_DOOR));
  ask(h);
  e.clock.now += SHOT_TTL_MS + 1;
  assert.equal(ask(h).result.isError, false);
});

test("the reason rules: one plain line of 1..300 characters, no link, no control character, no credential", () => {
  const e = env();
  const h = createMcpHandler(e.deps(SHOT_DOOR));
  const bad: [unknown, RegExp][] = [
    [null, /reason-empty/],
    [5, /reason-empty/],
    ["", /reason-empty/],
    ["   ", /reason-empty/],
    ["x".repeat(301), /reason-long/],
    ["first line\nsecond line", /reason-lines/],
    ["first line\r\nsecond", /reason-lines/],
    ["bell\u0007here", /reason-control/],
    ["see http://example.test/x", /reason-link/],
    ["see [this](here)", /reason-link/],
  ];
  for (const [reason, why] of bad) {
    const r = ask(h, reason);
    assert.equal(r.result.isError, true, String(JSON.stringify(reason)));
    assert.match(r.result.content[0].text, why, String(reason));
  }
  assert.ok(ONE_LINE_SECRETS.length >= 10, `${ONE_LINE_SECRETS.length} one-line fixtures`);
  for (const secret of ONE_LINE_SECRETS) {
    const r = ask(h, `please: ${secret}`);
    assert.equal(r.result.isError, true, `fixture starting ${JSON.stringify(secret.slice(0, 12))}`);
    assert.match(r.result.content[0].text, /reason-secret/);
    assert.ok(!r.result.content[0].text.includes(secret), "the answer echoes the value");
  }
  assert.deepEqual(files(e.root), []);
  assert.equal(ask(h, `  ${"x".repeat(300)}  `).result.isError, false, "trimmed, 300 is the limit");
});

test("prune deletes an ask seven days after its decision or its expiry, never a waiting one", () => {
  const e = env();
  const store = new ShotStore(shotsDir(e.root), () => e.clock.now);
  const a = store.ask({ account: "claude/work", session: "claude/work/a", client: "c", reason: "one" });
  const b = store.ask({ account: "claude/work", session: "claude/work/b", client: "c", reason: "two" });
  store.decide(a.id, "dismissed");
  e.clock.now += 6 * 24 * 3_600_000;
  const c = store.ask({ account: "claude/work", session: "claude/work/c", client: "c", reason: "three" });
  assert.equal(store.prune(), 0);
  e.clock.now += 2 * 24 * 3_600_000 + 1;
  // a: decided 8 days ago; b: expired 7 days ago; c: expired only 1 day ago.
  assert.equal(store.prune(), 2);
  assert.deepEqual(store.list().map((s) => s.id), [c.id]);
  assert.ok(!files(e.root).includes(`${a.id}.json`) && !files(e.root).includes(`${b.id}.json`));
});

test("the first decision counts; a second one changes nothing", () => {
  const e = env();
  const store = new ShotStore(shotsDir(e.root), () => e.clock.now);
  const s = store.ask({ account: "claude/work", session: ME, client: "c", reason: "one" });
  assert.equal(store.decide(s.id, "answered").applied, true);
  const again = store.decide(s.id, "dismissed");
  assert.equal(again.applied, false);
  assert.equal(again.shot.state, "answered");
});

// H3: the session named in the environment is any caller's to claim. The ask
// is taken only when the named chat's live bridge is this server's own
// grandparent (bridge → claude → mcp serve).
test("the named chat's bridge is the caller's own grandparent: the ask is taken", () => {
  const e = env();
  assert.equal(ask(createMcpHandler(e.deps(SHOT_DOOR))).result.isError, false);
  assert.equal(files(e.root).length, 1);
});

test("another chat's bridge holds the named session: refused as not-bound, nothing written", () => {
  const e = env();
  const r = ask(createMcpHandler(e.deps(SHOT_DOOR, { composer: () => 9999 })));
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /not-bound/);
  // The bridge is an ancestor, but not the grandparent (one level too high or too low).
  const r2 = ask(createMcpHandler(e.deps(SHOT_DOOR, { composer: () => CLAUDE })));
  assert.match(r2.result.content[0].text, /not-bound/);
  assert.deepEqual(files(e.root), []);
  assert.deepEqual([e.audit.at(-1)!.outcome, e.audit.at(-1)!.refusal], ["refused", "not-bound"]);
});

test("the ancestry lookup fails or is absent: refused as not-bound", () => {
  const e = env();
  const failing = [
    { pid: SELF, parentOf: () => null },
    { pid: SELF, parentOf: (p: number) => (p === SELF ? CLAUDE : null) },
    {
      pid: SELF,
      parentOf: () => {
        throw new Error("ps went away");
      },
    },
    undefined,
  ];
  for (const ancestry of failing) {
    const r = ask(createMcpHandler(e.deps(SHOT_DOOR, { ancestry })));
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /not-bound/);
  }
  assert.deepEqual(files(e.root), []);
});

test("callerBridgePid is the grandparent; psParent answers this process's parent and, off Windows, asks ps", () => {
  assert.equal(callerBridgePid(ANCESTRY), BRIDGE);
  assert.equal(callerBridgePid({ pid: SELF, parentOf: () => null }), null);
  assert.equal(psParent(process.pid), process.ppid);
  assert.equal(psParent(0), null);
  assert.equal(psParent(-1), null);
  if (process.platform === "win32") {
    assert.equal(psParent(process.ppid), null, "no lookup on Windows: never bound");
  } else {
    const gp = psParent(process.ppid);
    assert.ok(gp === null || (Number.isInteger(gp) && gp >= 0), String(gp));
  }
});

test("chatBridgePid: the pid of a fresh bridge lease on a Claude session, else null", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-shot-lease-"));
  const leases = new InputLeases(root);
  assert.equal(chatBridgePid(ME, root, leases), null);
  leases.acquire(ME, { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" });
  assert.equal(chatBridgePid(ME, root, leases), process.pid);
  const other = "claude/work/bbbb";
  leases.acquire(other, { id: "app:window", pid: process.pid, kind: "app" });
  assert.equal(chatBridgePid(other, root, leases), null, "not a bridge");
  const third = "claude/work/cccc";
  leases.acquire(third, { id: "bridge:1", pid: process.pid, kind: "app" });
  assert.equal(chatBridgePid(third, root, leases), null, "the id names another pid than the holder");
});

// M5: a forged file dated in the future would wait (and block) for longer than a day.
test("a record created more than five minutes in the future is not valid; within the skew it is", () => {
  const e = env();
  const store = new ShotStore(shotsDir(e.root), () => e.clock.now);
  const s = store.ask({ account: "claude/work", session: ME, client: "c", reason: "one" });
  const future = (ms: number) => ({ ...s, createdAt: new Date(T0 + ms).toISOString() });
  assert.equal(validShot(future(4 * 60_000), s.id, T0), true);
  assert.equal(validShot(future(6 * 60_000), s.id, T0), false);
  fs.writeFileSync(path.join(shotsDir(e.root), `${s.id}.json`), JSON.stringify(future(6 * 60_000)));
  assert.deepEqual(store.list(), []);
  assert.equal(store.get(s.id), null);
  // The forged file does not hold the session back either.
  assert.equal(ask(createMcpHandler(e.deps(SHOT_DOOR))).result.isError, false);
});

// M6: the directory lock can be taken over after it goes stale, so the lock alone does not make the first decision win.
test("a decision written by someone else between read and write wins: the later one is not applied", () => {
  const e = env();
  let race: (() => void) | null = null;
  const store = new ShotStore(shotsDir(e.root), () => e.clock.now, { beforeCommit: () => race?.() });
  const s = store.ask({ account: "claude/work", session: ME, client: "c", reason: "one" });
  const file = path.join(shotsDir(e.root), `${s.id}.json`);
  race = () => fs.writeFileSync(file, JSON.stringify({ ...s, state: "dismissed", decidedAt: new Date(e.clock.now).toISOString() }, null, 2) + "\n");
  const r = store.decide(s.id, "answered");
  assert.equal(r.applied, false);
  assert.equal(r.shot.state, "dismissed");
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).state, "dismissed");
  assert.deepEqual(fs.readdirSync(shotsDir(e.root)).filter((f) => f.endsWith(".tmp")), [], "the unused temp file is removed");
  race = null;
  const t = store.ask({ account: "claude/work", session: "claude/work/bbbb", client: "c", reason: "two" });
  assert.equal(store.decide(t.id, "answered").applied, true, "without a race the decision applies");
});

// L9
test("prune also removes temp files older than an hour; a fresh one stays", () => {
  const e = env();
  const store = new ShotStore(shotsDir(e.root), () => e.clock.now);
  store.ask({ account: "claude/work", session: ME, client: "c", reason: "one" });
  const dir = shotsDir(e.root);
  const old = path.join(dir, "0123456789abcdef.json.123.tmp");
  const fresh = path.join(dir, "fedcba9876543210.json.456.tmp");
  fs.writeFileSync(old, "x");
  fs.writeFileSync(fresh, "x");
  const t = new Date(T0 - 2 * 3_600_000);
  fs.utimesSync(old, t, t);
  const f = new Date(T0 - 10 * 60_000);
  fs.utimesSync(fresh, f, f);
  store.prune();
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
  assert.equal(store.list().length, 1, "the ask itself stays");
});

test("a shots folder with a looser mode is tightened to 0700 on read and on ask (not on Windows)", () => {
  const e = env();
  const dir = shotsDir(e.root);
  fs.mkdirSync(dir, { recursive: true });
  fs.chmodSync(dir, 0o755);
  const before = fs.statSync(dir).mode & 0o777;
  const store = new ShotStore(dir, () => e.clock.now);
  store.list();
  if (process.platform === "win32") {
    assert.equal(fs.statSync(dir).mode & 0o777, before, "no chmod on Windows");
  } else {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }
  if (process.platform !== "win32") fs.chmodSync(dir, 0o775);
  store.ask({ account: "claude/work", session: ME, client: "c", reason: "one" });
  if (process.platform === "win32") {
    assert.ok(fs.existsSync(dir));
  } else {
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  }
  // Reading where no folder exists creates none.
  const none = path.join(e.root, "absent", "shots");
  assert.deepEqual(new ShotStore(none, () => e.clock.now).list(), []);
  assert.equal(fs.existsSync(none), false);
});

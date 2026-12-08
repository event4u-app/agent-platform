// A screenshot ask under "Needs you": shown only in the session it is bound to,
// labelled by that session and never by the caller's self-chosen name. The
// store is a file any local process can write, so every rule is applied again
// when the queue is read.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { decideShot, gatherCandidates, shotCandidates } from "../src/commands/needs.js";
import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import type { ReadNeed } from "../src/link/read.js";
import { InputLeases } from "../src/host/lease.js";
import { ROOT } from "../src/profiles.js";
import { buildQueue, emptyState, KINDS } from "../src/attention.js";
import { SHOT_TTL_MS, ShotStore, shotsDir, type Shot } from "../src/link/shots.js";

const T0 = Date.parse("2026-12-08T12:00:00Z");
const ME = "claude/work/aaaa1111";
const live = (titles: Record<string, string>) => (s: string) => (s in titles ? { title: titles[s] } : null);

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-needs-shot-"));
  const clock = { now: T0 };
  const store = new ShotStore(shotsDir(root), () => clock.now);
  return { root, clock, store };
}

const plant = (root: string, name: string, body: unknown) => {
  fs.mkdirSync(shotsDir(root), { recursive: true });
  fs.writeFileSync(path.join(shotsDir(root), name), typeof body === "string" ? body : JSON.stringify(body));
};

test("the item is kind shot, bound to its session, labelled by the session, the caller only as secondary info", () => {
  const { store, clock } = setup();
  const s = store.ask({ account: "claude/work", session: ME, client: "totally-the-owner", reason: "Show the login page" });
  const [c] = shotCandidates(store.list(), clock.now, live({ [ME]: "Fix the login" }));
  assert.ok(c);
  assert.equal(c.kind, "shot");
  assert.equal(c.session, ME);
  assert.equal(c.who, "Fix the login");
  assert.ok(!c.who.includes("totally-the-owner") && !c.what.includes("totally-the-owner"));
  assert.equal(c.client, "totally-the-owner");
  assert.equal(c.origin, "mcp");
  assert.deepEqual(c.shot, { id: s.id, reason: "Show the login page" });
  const [item] = buildQueue([c], emptyState());
  assert.equal(item.verb, "Open chat");
});

test("kind shot sorts right after proposal", () => {
  assert.equal(KINDS.indexOf("shot"), KINDS.indexOf("proposal") + 1);
});

test("forged or stale files are not shown: wrong name, bad reason, decided, expired, unknown session", () => {
  const { root, store, clock } = setup();
  const good = store.ask({ account: "claude/work", session: ME, client: "c", reason: "fine" });
  const rec = JSON.parse(fs.readFileSync(path.join(shotsDir(root), `${good.id}.json`), "utf8")) as Shot;
  plant(root, "1111111111111111.json", { ...rec, id: "2222222222222222" });
  plant(root, "3333333333333333.json", { ...rec, id: "3333333333333333", session: "claude/work/bbbb", reason: "see http://evil.test" });
  plant(root, "4444444444444444.json", { ...rec, id: "4444444444444444", session: "claude/work/cccc", reason: "line\nline" });
  plant(root, "5555555555555555.json", { ...rec, id: "5555555555555555", session: "claude/work/dddd", state: "answered" });
  plant(root, "6666666666666666.json", { ...rec, id: "6666666666666666", session: "claude/work/eeee", createdAt: new Date(T0 - SHOT_TTL_MS - 1).toISOString() });
  plant(root, "7777777777777777.json", { ...rec, id: "7777777777777777", session: "claude/work/gone" });
  plant(root, "8888888888888888.json", { ...rec, id: "8888888888888888", session: "claude/other/ffff" });
  plant(root, "9999999999999999.json", { ...rec, id: "9999999999999999", session: "claude/work/hhhh", account: null });
  plant(root, "aaaaaaaaaaaaaaaa.json", "{not json");
  plant(root, "ABCDEF0123456789.json", { ...rec, id: "ABCDEF0123456789", session: "claude/work/iiii" });
  const titles: Record<string, string> = { [ME]: "mine" };
  for (const k of ["bbbb", "cccc", "dddd", "eeee", "hhhh", "iiii"]) titles[`claude/work/${k}`] = k;
  titles["claude/other/ffff"] = "ffff";
  const shown = shotCandidates(store.list(), clock.now, live(titles));
  assert.deepEqual(shown.map((c) => c.shot!.id), [good.id]);
});

test("an ask whose session has ended is not shown", () => {
  const { store, clock } = setup();
  store.ask({ account: "claude/work", session: ME, client: "c", reason: "fine" });
  assert.deepEqual(shotCandidates(store.list(), clock.now, () => null), []);
});

test("needs shot <id> answered|dismiss closes the ask; a second decision reports already-decided", () => {
  const { store, clock } = setup();
  const a = store.ask({ account: "claude/work", session: ME, client: "c", reason: "one" });
  const b = store.ask({ account: "claude/work", session: "claude/work/bbbb", client: "c", reason: "two" });
  assert.deepEqual(decideShot(store, a.id, "answered"), { id: a.id, state: "answered", applied: true });
  assert.deepEqual(decideShot(store, b.id, "dismiss"), { id: b.id, state: "dismissed", applied: true });
  assert.deepEqual(decideShot(store, a.id, "dismiss"), { id: a.id, state: "answered", applied: false, reason: "already-decided" });
  assert.deepEqual(shotCandidates(store.list(), clock.now, () => ({ title: "x" })), []);
  const c = store.ask({ account: "claude/work", session: "claude/work/cccc", client: "c", reason: "three" });
  clock.now += SHOT_TTL_MS + 1;
  assert.deepEqual(decideShot(store, c.id, "answered"), { id: c.id, state: "pending", applied: false, reason: "expired" });
  assert.throws(() => decideShot(store, "0000000000000000", "answered"), /no screenshot ask/);
  assert.throws(() => decideShot(store, "../../etc", "answered"), /no screenshot ask/);
});

// M5: a forger can plant many pending files for one session; the tile shows one ask, the oldest.
test("at most one ask per session is shown: the oldest valid one", () => {
  const { root, store, clock } = setup();
  const first = store.ask({ account: "claude/work", session: ME, client: "c", reason: "first" });
  const rec = JSON.parse(fs.readFileSync(path.join(shotsDir(root), `${first.id}.json`), "utf8")) as Shot;
  plant(root, "1111111111111111.json", { ...rec, id: "1111111111111111", reason: "second", createdAt: new Date(T0 + 1000).toISOString() });
  plant(root, "0000000000000000.json", { ...rec, id: "0000000000000000", reason: "older", createdAt: new Date(T0 - 1000).toISOString() });
  plant(root, "2222222222222222.json", { ...rec, id: "2222222222222222", session: "claude/work/bbbb", reason: "other" });
  const shown = shotCandidates(store.list(), clock.now, live({ [ME]: "mine", "claude/work/bbbb": "theirs" }));
  assert.deepEqual(shown.map((c) => [c.session, c.shot!.reason]), [
    [ME, "older"],
    ["claude/work/bbbb", "other"],
  ]);
});

test("a pending record dated more than five minutes ahead is not shown", () => {
  const { root, store, clock } = setup();
  const s = store.ask({ account: "claude/work", session: ME, client: "c", reason: "fine" });
  const rec = JSON.parse(fs.readFileSync(path.join(shotsDir(root), `${s.id}.json`), "utf8")) as Shot;
  plant(root, `${s.id}.json`, { ...rec, createdAt: new Date(T0 + 6 * 60_000).toISOString() });
  assert.deepEqual(shotCandidates(store.list(), clock.now, live({ [ME]: "mine" })), []);
  // Built by hand past the store's read: the waiting rule refuses it too.
  assert.deepEqual(shotCandidates([{ ...rec, createdAt: new Date(T0 + 6 * 60_000).toISOString() }], clock.now, live({ [ME]: "mine" })), []);
});

// M7: the ask is the person's; nothing about it is read back over MCP.
test("the CLI's needs holds the shot item; the MCP read path (readOnly gather) never does", () => {
  const leases = new InputLeases(ROOT);
  leases.acquire(ME, { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" });
  const store = new ShotStore(shotsDir(ROOT));
  const s = store.ask({ account: "claude/work", session: ME, client: "c", reason: "Show the login page" });
  try {
    assert.ok(gatherCandidates().some((c) => c.kind === "shot" && c.shot?.id === s.id), "the CLI shows it");
    assert.ok(!gatherCandidates({ readOnly: true }).some((c) => c.kind === "shot"), "the MCP read path does not");
  } finally {
    fs.rmSync(shotsDir(ROOT), { recursive: true, force: true });
    leases.release(ME, { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" });
  }
});

test("needs_list drops a shot item even when the source hands one over", () => {
  const needs: ReadNeed[] = [
    { id: "shot:abc", kind: "shot", verb: "Open chat", since: new Date(T0).toISOString(), subject: "abcdef0123456789", session: ME, who: "mine", what: "asks you for a screenshot", detail: "secret reason" },
    { id: "question:x", kind: "question", verb: "Focus terminal", since: new Date(T0).toISOString(), subject: ME, who: "mine", what: "asks you" },
  ];
  const deps = {
    version: "0.0.0",
    enabled: () => true,
    status: () => ({ enabled: true, contract: 1 }),
    limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }),
    whoami: () => ({ account: "claude/work", session: ME, source: "x" }),
    store: () => {
      throw new Error("not called");
    },
    request: () => {
      throw new Error("not called");
    },
    decide: () => {
      throw new Error("not called");
    },
    read: { sessions: () => [], session: () => null, needs: () => needs, history: () => ({ events: [] }) },
    door: { tier: 0, groups: ["sessions"], readOnly: true, scope: null },
  } as unknown as McpDeps;
  const h = createMcpHandler(deps) as (m: Rpc) => any;
  const r = h({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "needs_list", arguments: {} } });
  const items = r.result.structuredContent.items as { kind: string }[];
  assert.deepEqual(items.map((i) => i.kind), ["question"]);
  assert.ok(!JSON.stringify(r.result).includes("secret reason"));
});

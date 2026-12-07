import { test } from "node:test";
import assert from "node:assert/strict";

import { doorKeyOf, hostedAliveFor, linkHosted, pageRows, type Candidate } from "../src/commands/session-ref.js";

// Finding 6: a hosted Codex window's host id is not the rollout's thread id.
// `run -r <rollout key>` must see the window and attach, never start a second Codex.

const START = Date.parse("2026-12-01T10:00:00Z");
const host = { key: "codex/work/host-0001", provider: "codex", account: "work", sessionId: "host-0001", cwd: "/repo", startedAt: new Date(START).toISOString(), alive: true };
const rollout = { sessionId: "019a-rollout-thread", profile: "work", cwd: "/repo", birthtimeMs: START + 2_000 };
const cand = (): Candidate => ({ key: "codex/work/019a-rollout-thread", provider: "codex", account: "work", sessionId: "019a-rollout-thread", cwd: "/repo", title: "t", activeMs: START + 3_000 });

test("a hosted Codex window joins the rollout it writes: one candidate, hosted, carrying the host key", () => {
  const out = new Map<string, Candidate>([[cand().key, cand()]]);
  linkHosted(out, [host], [rollout], (d) => d);
  assert.deepEqual([...out.keys()], ["codex/work/019a-rollout-thread"], "no second candidate under the host's own id");
  const c = out.get("codex/work/019a-rollout-thread")!;
  assert.equal(c.hosted, true);
  assert.equal(c.hostKey, "codex/work/host-0001");
  assert.equal(hostedAliveFor(c, [host]), true, "run -r sees the running window, so it attaches");
});

test("a window not yet matched to a rollout stays its own candidate; a Claude window matches by key", () => {
  const out = new Map<string, Candidate>();
  linkHosted(out, [{ ...host, cwd: "/elsewhere" }, { key: "claude/work/c1", provider: "claude", account: "work", sessionId: "c1", cwd: "/repo", startedAt: host.startedAt, alive: true }], [rollout], (d) => d);
  assert.deepEqual([...out.keys()].sort(), ["claude/work/c1", "codex/work/host-0001"]);
  assert.equal(out.get("codex/work/host-0001")!.hostKey, undefined);
});

test("a dead window never claims a rollout by folder", () => {
  const out = new Map<string, Candidate>([[cand().key, cand()]]);
  linkHosted(out, [{ ...host, alive: false }], [rollout], (d) => d);
  assert.equal(out.get("codex/work/019a-rollout-thread")!.hostKey, undefined);
  assert.equal(hostedAliveFor(out.get("codex/work/019a-rollout-thread")!, [{ ...host, alive: false }]), false);
});

// Finding 7: a folder lookup pages per account, bounded; finding 8: a bare id finds its door's key.

test("pageRows widens the window until the folder is in hand, the account runs out, or the bound is hit", () => {
  const rows = Array.from({ length: 1_000 }, (_, i) => ({ i, here: i === 700 }));
  const asked: number[] = [];
  const list = (n: number) => (asked.push(n), rows.slice(0, n));
  assert.equal(pageRows(list, (r) => r.some((x) => x.here), 100, 6_400).length, 1_000);
  assert.deepEqual(asked, [100, 400, 1_600], "stops once the account has no more");
  asked.length = 0;
  pageRows(list, (r) => r.some((x) => x.i === 50), 100, 6_400);
  assert.deepEqual(asked, [100], "no paging when the first window holds it");
  asked.length = 0;
  pageRows(() => (asked.push(0), Array.from({ length: 10_000 }, () => ({}))), () => false, 100, 6_400);
  assert.equal(asked.length, 4, "bounded: 100, 400, 1600, 6400");
});

test("doorKeyOf asks each account's door for the id, opening no transcript", () => {
  const id = "aaaa2222-2222-4222-8222-222222222222";
  const doors = new Set([`claude/private/${id}`]);
  const profiles = (p: string) => (p === "claude" ? ["work", "private"] : ["w"]);
  assert.deepEqual(doorKeyOf(id, (k) => doors.has(k), profiles), [`claude/private/${id}`]);
  doors.add(`codex/w/${id}`);
  assert.deepEqual(doorKeyOf(id, (k) => doors.has(k), profiles), [`claude/private/${id}`, `codex/w/${id}`]);
  assert.deepEqual(doorKeyOf("aaaa2", () => true, profiles), [], "only a full id");
});

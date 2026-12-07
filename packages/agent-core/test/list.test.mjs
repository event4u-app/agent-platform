// 3.1: the one list across kinds — sessions read from disk joined to the
// windows Agent Nexus hosts (moved from Nexus' src/program-status.ts
// matchHostedRows and src/commands/session-ref.ts linkHosted / hostedAliveFor;
// Nexus' tests keep testing the copy through its re-exports).
import assert from "node:assert/strict";
import { test } from "node:test";

import { hostedAliveFor, linkHosted, listAcross, matchHostedRows } from "../src/index.ts";

const start = Date.parse("2026-11-23T10:00:00Z");
const iso = (ms) => new Date(ms).toISOString();

test("matchHostedRows: exact id first, else same account and folder, first rollout born after the start", () => {
  const rows = [
    { sessionId: "old", profile: "work", cwd: "/w", birthtimeMs: start - 60_000 },
    { sessionId: "r1", profile: "work", cwd: "/w", birthtimeMs: start + 2_000 },
    { sessionId: "r2", profile: "work", cwd: "/w", birthtimeMs: start + 9_000 },
    { sessionId: "other", profile: "side", cwd: "/w", birthtimeMs: start + 1_000 },
    { sessionId: "h3", profile: "side", cwd: "/x", birthtimeMs: start - 3_600_000 },
  ];
  const hosted = [
    { sessionId: "h1", account: "work", cwd: "/w", startedAt: iso(start) },
    { sessionId: "h2", account: "work", cwd: "/w", startedAt: iso(start + 5_000) },
    { sessionId: "h3", account: "side", cwd: "/x", startedAt: iso(start) },
  ];
  const by = Object.fromEntries([...matchHostedRows(rows, hosted)].map(([r, h]) => [h.sessionId, r.sessionId]));
  assert.deepEqual(by, { h1: "r1", h2: "r2", h3: "h3" });
});

test("matchHostedRows: a rollout begun just before the window loses to the window's own, and is never claimed twice", () => {
  const before = { sessionId: "standalone", profile: "work", cwd: "/w", birthtimeMs: start - 2_000 };
  const after = { sessionId: "hosted-own", profile: "work", cwd: "/w", birthtimeMs: start + 3_000 };
  const h = [{ sessionId: "h1", account: "work", cwd: "/w", startedAt: iso(start) }];
  for (const rows of [[before, after], [after, before]]) assert.deepEqual([...matchHostedRows(rows, h).keys()].map((r) => r.sessionId), ["hosted-own"]);
  assert.deepEqual([...matchHostedRows([before], h).keys()].map((r) => r.sessionId), ["standalone"]);
  assert.deepEqual([...matchHostedRows([{ ...before, birthtimeMs: start - 6_000 }], h).keys()], [], "more than 5 s before the start is another session");
  const two = [h[0], { sessionId: "h2", account: "work", cwd: "/w", startedAt: iso(start + 1_000) }];
  assert.equal(matchHostedRows([after], two).size, 1);
});

const cand = (key, over = {}) => {
  const [provider, account, sessionId] = key.split("/");
  return { key, provider, account, sessionId, cwd: "/w", title: null, activeMs: 1_000, ...over };
};
const win = (key, over = {}) => {
  const [provider, account, sessionId] = key.split("/");
  return { key, provider, account, sessionId, cwd: "/w", startedAt: iso(start), alive: true, ...over };
};

test("listAcross: a hosted Codex window joins the rollout it writes — one row, hosted, carrying the host key", () => {
  const rows = listAcross([cand("codex/work/thread-1")], [win("codex/work/host-1")], [{ sessionId: "thread-1", profile: "work", cwd: "/w", birthtimeMs: start + 1_000 }], (d) => d);
  assert.deepEqual(rows, [{ ...cand("codex/work/thread-1"), hosted: true, hostKey: "codex/work/host-1" }]);
});

test("listAcross: a Claude window matches by key; an unmatched window is a row of its own, its folder in the host's spelling", () => {
  const rows = listAcross([cand("claude/work/a")], [win("claude/work/a"), win("claude/home/b", { cwd: "/link", startedAt: iso(start + 7) })], [], (d) => (d === "/link" ? "/real" : d));
  assert.deepEqual(rows, [
    { ...cand("claude/work/a"), hosted: true },
    { key: "claude/home/b", provider: "claude", account: "home", sessionId: "b", cwd: "/real", title: null, activeMs: start + 7, hosted: true },
  ]);
});

test("listAcross: a dead window never claims a rollout by folder; the input rows are not changed; a duplicate key keeps the last", () => {
  const input = [cand("codex/work/t", { title: "first" }), cand("codex/work/t", { title: "second" })];
  const rows = listAcross(input, [win("codex/work/host-1", { alive: false })], [{ sessionId: "t", profile: "work", cwd: "/w", birthtimeMs: start + 1 }], (d) => d);
  assert.deepEqual(rows.map((r) => [r.key, r.title, r.hosted ?? false]), [["codex/work/t", "second", false], ["codex/work/host-1", null, true]]);
  assert.equal(input[0].hosted, undefined);
});

test("linkHosted fills a map in place; hostedAliveFor asks the window under the host key", () => {
  const out = new Map([["codex/work/t", cand("codex/work/t")]]);
  linkHosted(out, [win("codex/work/h")], [{ sessionId: "t", profile: "work", cwd: "/w", birthtimeMs: start + 1 }], (d) => d);
  const c = out.get("codex/work/t");
  assert.equal(c.hostKey, "codex/work/h");
  assert.equal(hostedAliveFor(c, [win("codex/work/h")]), true);
  assert.equal(hostedAliveFor(c, [win("codex/work/h", { alive: false })]), false);
  assert.equal(hostedAliveFor(cand("claude/work/x"), [win("codex/work/h")]), false);
});

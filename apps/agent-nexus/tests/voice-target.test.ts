import { test } from "node:test";
import assert from "node:assert/strict";
import { pickTarget, type TargetSession } from "../src/voice/target.js";

const s = (key: string, name: string, project: string, extra: Partial<TargetSession> = {}): TargetSession => ({ key, name, project, waiting: false, ...extra });

const sessions = [
  s("a", "Backend", "nexus"),
  s("b", "Frontend", "nexus", { waiting: true, lastAskedAt: 100 }),
  s("c", "Müller Portal", "kunden", { waiting: true, lastAskedAt: 200 }),
];

test("a named session wins over the last asker and the open one", () => {
  assert.deepEqual(pickTarget("backend", { sessions, openKey: "b" }), { target: "a", via: "named" });
});

test("umlauts, case and filler words are folded", () => {
  for (const said of ["müller portal", "MUELLER PORTAL", "Muller portal", "die Sitzung Mueller Portal"]) {
    assert.deepEqual(pickTarget(said, { sessions }), { target: "c", via: "named" }, said);
  }
});

test("a project name matches too, and a misheard name still finds the session", () => {
  assert.deepEqual(pickTarget("kunden", { sessions }), { target: "c", via: "named" });
  assert.deepEqual(pickTarget("fronted", { sessions }), { target: "b", via: "named" });
});

test("two similar names lead to a question, never a guess", () => {
  const two = [s("x", "api-gateway", "p1"), s("y", "api-docs", "p2"), s("z", "web", "p3")];
  assert.deepEqual(pickTarget("api", { sessions: two }), { ask: ["x", "y"] });
  const same = [s("x", "build", "p1"), s("y", "build", "p2")];
  assert.deepEqual(pickTarget("build", { sessions: same }), { ask: ["x", "y"] });
});

test("an exact name beats a merely similar one", () => {
  const two = [s("x", "api", "p1"), s("y", "api2", "p2")];
  assert.deepEqual(pickTarget("api", { sessions: two }), { target: "x", via: "named" });
});

test("a name that matches nothing is none, not a fallback and not all sessions", () => {
  assert.deepEqual(pickTarget("Kassensystem", { sessions, openKey: "a" }), { none: true });
});

test("no name: the last asker, then the open one, else none", () => {
  assert.deepEqual(pickTarget(null, { sessions, openKey: "a" }), { target: "c", via: "asker" });
  assert.deepEqual(pickTarget(null, { sessions: [sessions[0]!, sessions[1]!].map((x) => ({ ...x, waiting: false })), openKey: "a" }), { target: "a", via: "open" });
  assert.deepEqual(pickTarget("", { sessions: [sessions[0]!], openKey: "a" }), { target: "a", via: "open" });
  assert.deepEqual(pickTarget(null, { sessions: [sessions[0]!], openKey: "gone" }), { none: true });
  assert.deepEqual(pickTarget(null, { sessions: [] }), { none: true });
});

test("two sessions that asked at the same moment lead to a question", () => {
  const tie = [s("x", "one", "p", { waiting: true, lastAskedAt: 5 }), s("y", "two", "p", { waiting: true, lastAskedAt: 5 })];
  assert.deepEqual(pickTarget(null, { sessions: tie }), { ask: ["x", "y"] });
});

test("the result never names more than one target", () => {
  const r = pickTarget("nexus", { sessions });
  assert.ok("ask" in r);
});

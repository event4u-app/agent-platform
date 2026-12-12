// road-to-a-crowd-that-asks-before-it-arrives 2.3: the question card.
import { test } from "node:test";
import assert from "node:assert/strict";

import { cardOf, cardText } from "../src/crowd-card.js";
import type { CrowdRun } from "../src/crowd-runs.js";

const RUN: CrowdRun = {
  id: "cr-20261207-abcdef",
  host: "stage.example.test",
  origin: "https://stage.example.test",
  path: "/shop",
  targetClass: "staging",
  entry: "stage",
  shares: null,
  hosts: ["stage.example.test", "cdn.stage.example.test"],
  visit: { file: "visits/shop.spec.ts", sha: "b".repeat(64) },
  project: "/tmp/p",
  commit: "abc1234",
  runner: { name: "unset", version: null },
  load: { planned: { visitors: 10, model: "closed", seconds: 120, estimatedRequests: 1200, writes: false } },
  state: "asked",
  verdict: { verdict: "ask", reason: "stage does not record what it shares with production (CQ7)" },
  askedAt: "2026-12-07T10:00:00.000Z",
};

test("cardOf: the card names target, class, entry, shares, size, stops and the visit", () => {
  const c = cardOf(RUN, false);
  assert.equal(c.id, RUN.id);
  assert.equal(c.target, "https://stage.example.test/shop");
  assert.equal(c.host, "stage.example.test");
  assert.equal(c.targetClass, "staging");
  assert.equal(c.entry, "stage");
  assert.equal(c.shares, null);
  assert.equal(c.visitors, 10);
  assert.equal(c.seconds, 120);
  assert.equal(c.estimatedRequests, 1200);
  assert.equal(c.writes, false);
  assert.deepEqual(c.stops, ["error-share", "slow", "too-many", "planned-end", "stop-button", "crowd-off"]);
  assert.deepEqual(c.visit, RUN.visit);
  assert.deepEqual(c.hosts, RUN.hosts);
  assert.deepEqual(c.verdict, RUN.verdict);
  assert.equal(c.answerableBy, "person");
  assert.match(c.honesty, /code|sockets/);
});

test("cardOf: only an asked run while the crowd is on can be answered", () => {
  assert.equal(cardOf(RUN, false, "darwin").canAnswer, true);
  assert.equal(cardOf(RUN, true, "darwin").canAnswer, false);
  for (const state of ["declined", "starting", "running", "stopping", "ended"] as const) assert.equal(cardOf({ ...RUN, state }, false, "darwin").canAnswer, false, state);
});

test("cardOf: a production or unknown card is never answerable, and never by a seat", () => {
  for (const targetClass of ["production", "unknown"] as const) {
    const c = cardOf({ ...RUN, targetClass }, false);
    assert.equal(c.canAnswer, false);
    assert.equal(c.answerableBy, "person");
  }
});

test("cardOf: an entry without shares, one with none and one with some stay distinct", () => {
  assert.equal(cardOf({ ...RUN, shares: null }, false).shares, null);
  assert.deepEqual(cardOf({ ...RUN, shares: [] }, false).shares, []);
  assert.deepEqual(cardOf({ ...RUN, shares: ["database"] }, false).shares, ["database"]);
});

test("cardText: in words, with the host to type back and the honesty line", () => {
  const text = cardText(cardOf(RUN, false)).join("\n");
  assert.match(text, /10 visitors/);
  assert.match(text, /120 s/);
  assert.match(text, /staging/);
  assert.match(text, /not recorded/);
  assert.match(text, /reads only/);
  assert.match(text, /visits\/shop\.spec\.ts/);
  assert.match(text, /cdn\.stage\.example\.test/);
  assert.match(text, /code/);
  const shared = cardText(cardOf({ ...RUN, shares: ["database", "mail"] }, false)).join("\n");
  assert.match(shared, /database, mail/);
  assert.match(cardText(cardOf({ ...RUN, shares: [] }, false)).join("\n"), /shares nothing/);
});

test("F1-10: the card names the environment file that declared the host and when it was confirmed", () => {
  const environment = { file: "/tmp/p/.agent-harness/environments.json", confirmedAt: "2026-12-01T10:00:00Z" };
  const c = cardOf({ ...RUN, environment } as any, false);
  assert.deepEqual((c as any).environment, environment);
  assert.ok(cardText(c).some((l) => l.includes(environment.file) && l.includes(environment.confirmedAt)));
  assert.equal((cardOf(RUN, false) as any).environment, undefined);
});

test("cardText: the too-many stop names what trips it (HTTP 429 or 503), CD7", () => {
  assert.match(cardText(cardOf(RUN, false)).join("\n"), /429 or 503/);
});

test("F2-14: on Windows the card cannot be answered and says why, so no Start is offered", () => {
  const c = cardOf(RUN, false, "win32");
  assert.equal(c.canAnswer, false);
  assert.match(c.answerBlocked ?? "", /not supported on Windows/);
  assert.ok(cardText(c).some((l) => /Windows/.test(l)));
  assert.equal(cardOf(RUN, false, "linux").answerBlocked, undefined);
  assert.equal(cardOf({ ...RUN, state: "ended" }, false, "win32").answerBlocked, undefined);
});

test("F2: an https card says writes and per-request rate cannot be checked; an http card checks writes", () => {
  const https = cardOf(RUN, false, "darwin");
  assert.equal(https.writesChecked, false);
  assert.match(https.httpsHonesty ?? "", /writes and per-request rate cannot be checked inside https/i);
  assert.ok(cardText(https).some((l) => /cannot be checked inside https/i.test(l)));
  const http = cardOf({ ...RUN, origin: "http://127.0.0.1:4173", host: "127.0.0.1:4173" }, false, "darwin");
  assert.equal(http.writesChecked, true);
  assert.equal(http.httpsHonesty, undefined);
  assert.match(cardText(http).join("\n"), /refuses any other method/);
});

test("F3: extra hosts are said to be reached over plain http only; on an https target one on :443 is blocked", () => {
  const c = cardOf(RUN, false);
  assert.match(c.extraHostsHonesty ?? "", /plain http only/);
  const text = cardText(c).join("\n");
  assert.match(text, /plain http only/);
  assert.match(text, /443 is blocked/);
  // No extra host, no line.
  const alone = cardOf({ ...RUN, hosts: [RUN.host] }, false);
  assert.equal(alone.extraHostsHonesty, undefined);
  assert.doesNotMatch(cardText(alone).join("\n"), /plain http only/);
});

// road-to-a-capacity-measured-from-another-machine 1.3: the generator line.
const gen = (samples: Array<Partial<import("../src/crowd-generator-record.js").GeneratorSample>>) => ({
  os: "darwin",
  cores: 8,
  memoryMiB: 16384,
  addresses: ["127.0.0.1"],
  target: ["127.0.0.1"],
  samples: samples.map((s, i) => ({ sampledAt: i + 1, verdict: "go" as const, reason: "ok", source: "live" as const, cpu: "known" as const, ...s })),
});

test("capacity 1.3: the card names this machine as the generator, and whether its room was seen", () => {
  assert.deepEqual(cardOf(RUN, false).generator, { machine: "this", room: "pending", holds: 0, samples: 0 });
  assert.match(cardText(cardOf(RUN, false)).join("\n"), /Generator: this machine; its room is read before, during and after the run/);
  const ended = { ...RUN, state: "ended" as const };
  assert.deepEqual(cardOf(ended, false).generator, { machine: "this", room: "not-recorded", holds: 0, samples: 0 });
  assert.match(cardText(cardOf(ended, false)).join("\n"), /Generator: this machine; its room was not recorded/);
  const seen = cardOf({ ...ended, generator: gen([{}, {}, {}]) }, false);
  assert.deepEqual(seen.generator, { machine: "this", room: "seen", holds: 0, samples: 3 });
  assert.match(cardText(seen).join("\n"), /Generator: this machine; room seen \(3 readings\)/);
  // CPU unknown (Windows), an unknown verdict, or a single reading: not fully seen.
  for (const g of [gen([{}, { cpu: "unknown" }]), gen([{}, { verdict: "unknown", reason: "stale" }]), gen([{}])])
    assert.equal(cardOf({ ...ended, generator: g }, false).generator.room, "not-fully-seen");
  const held = cardOf({ ...ended, generator: gen([{}, { verdict: "hold", reason: "memory-low" }, {}]) }, false);
  assert.deepEqual(held.generator, { machine: "this", room: "seen", holds: 1, samples: 3 });
  assert.match(cardText(held).join("\n"), /room seen \(3 readings\); short of room in 1 of 3 \(hold\)/);
  assert.match(cardText(cardOf({ ...ended, generator: gen([{}, { cpu: "unknown" }]) }, false)).join("\n"), /room not fully seen \(2 readings\)/);
});

test("capacity 1.3 (review): readings missed during the run mean the room was not fully seen", () => {
  const ended = { ...RUN, state: "ended" as const };
  const c = cardOf({ ...ended, generator: { ...gen([{}, {}, {}]), missed: 2 } }, false);
  assert.deepEqual(c.generator, { machine: "this", room: "not-fully-seen", holds: 0, samples: 3, missed: 2 });
  assert.match(cardText(c).join("\n"), /room not fully seen \(3 readings\); 2 readings missed/);
});

const tsample = (over: Record<string, unknown> = {}, i = 0) => ({ sampledAt: 100 + i, readAt: 200 + i, verdict: "go" as const, reason: "ok", cpu: "known" as const, source: "file" as const, ...over });

test("capacity 2.1: the target machine's room over SSH is on the card only when the run read it", () => {
  const ended = { ...RUN, state: "ended" as const, startedAt: new Date(150).toISOString(), endedAt: new Date(250).toISOString() };
  // targetRoom off: the record has none, the card says nothing about it.
  assert.equal(cardOf(ended, false).targetMachine, undefined);
  assert.doesNotMatch(cardText(cardOf(ended, false)).join("\n"), /Target machine/);
  const seen = cardOf({ ...ended, targetMachine: { samples: [tsample({}, 0), tsample({ verdict: "hold", reason: "memory-low" }, 1)] } }, false);
  assert.deepEqual(seen.targetMachine, { room: "seen", holds: 1, samples: 2 });
  assert.match(cardText(seen).join("\n"), /Target machine: over your SSH login; room seen \(2 readings\); short of room in 1 of 2 \(hold\)/);
  const partly = cardOf({ ...ended, targetMachine: { samples: [tsample({}, 0), tsample({ cpu: "unknown" }, 1)], notSeen: "timeout", missed: 1 } }, false);
  assert.deepEqual(partly.targetMachine, { room: "not-fully-seen", holds: 0, samples: 2, missed: 1, notSeen: "timeout" });
  assert.match(cardText(partly).join("\n"), /room not fully seen \(2 readings\); 1 reading missed \(last: the SSH login did not answer in time\)/);
  const none = cardOf({ ...ended, targetMachine: { samples: [], notSeen: "off", missed: 2 } }, false);
  assert.deepEqual(none.targetMachine, { room: "not-seen", holds: 0, samples: 0, missed: 2, notSeen: "off" });
  assert.match(cardText(none).join("\n"), /Target machine: not seen — remote rpc is off there \(agent-nexus remote ssh on, on that machine\)/);
  const local = cardOf({ ...ended, targetMachine: { samples: [], notSeen: "local" } }, false);
  assert.deepEqual(local.targetMachine, { room: "local", holds: 0, samples: 0, notSeen: "local" });
  assert.match(cardText(local).join("\n"), /Target machine: this machine \(loopback\); nothing is read over SSH/);
});

test("capacity 2.1 (review): the target room is seen only with a reading taken while the run went", () => {
  const ended = { ...RUN, state: "ended" as const, startedAt: new Date(1000).toISOString(), endedAt: new Date(2000).toISOString() };
  // A one-second run: one reading before the start, one after the end, none during.
  const around = cardOf({ ...ended, targetMachine: { samples: [tsample({ readAt: 900 }, 0), tsample({ readAt: 2100 }, 1)] } }, false);
  assert.equal(around.targetMachine?.room, "not-fully-seen");
  const during = cardOf({ ...ended, targetMachine: { samples: [tsample({ readAt: 900 }, 0), tsample({ readAt: 1500 }, 1), tsample({ readAt: 2100 }, 2)] } }, false);
  assert.equal(during.targetMachine?.room, "seen");
});

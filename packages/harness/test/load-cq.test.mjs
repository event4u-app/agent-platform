// Crowd roadmap (road-to-a-crowd-that-asks-before-it-arrives), arena 2026-12-12:
// CQ2 — declared development/review/staging run a load unasked once the entry
// says `load: yes` (option 1, a setting the owner can switch to "asked every
// run"); CQ6 — a writing load there runs only with named test users and mail
// and payment stubbed (option 1, a setting the owner can switch to "never").
// A review system is declared as a development or staging entry.
import assert from "node:assert/strict";
import { test } from "node:test";

import { decide, decideLoad, DEFAULT_HARNESS_SETTINGS, resolveHarnessSettings } from "../src/index.ts";

const small = { visitors: 10, model: "closed", seconds: 30, estimatedRequests: 300, writes: false };
const writing = { ...small, writes: true, stubs: ["mail", "payment"] };
const staging = { name: "review", class: "staging", hosts: ["review.acme.test"], load: true, maxVisitors: 50, maxSeconds: 60, shares: [], testUsers: "fixtures/load-users.json" };
const dev = { ...staging, name: "dev", class: "development", hosts: ["dev.acme.test"] };

test("the load gate's defaults are the arena's verdicts (CQ2 option 1, CQ6 option 1)", () => {
  assert.deepEqual(DEFAULT_HARNESS_SETTINGS.loadGate, { loadYesUnasked: true, declaredWrites: true });
  assert.deepEqual(resolveHarnessSettings({ loadGate: { loadYesUnasked: false, declaredWrites: false } }).settings.loadGate, { loadYesUnasked: false, declaredWrites: false });
  assert.ok(resolveHarnessSettings({ loadGate: { declaredWrites: "never" } }).errors.length, "a bad value keeps the default and is named");
});

test("CQ2: load: yes on development or staging runs unasked by default; the setting turns it into ask every run", () => {
  for (const entry of [staging, dev]) {
    assert.equal(decideLoad({ load: small, target: entry.class, entry }).verdict, "run");
    const asked = decideLoad({ load: small, target: entry.class, entry, gate: { loadYesUnasked: false, declaredWrites: true } });
    assert.equal(asked.verdict, "ask");
    assert.match(asked.reason, /asked every run/);
  }
});

test("CQ2 never widens: without load: yes, over the ceiling, or with shares it still asks", () => {
  assert.equal(decideLoad({ load: small, target: "staging", entry: { ...staging, load: false } }).verdict, "ask");
  assert.equal(decideLoad({ load: { ...small, visitors: 51 }, target: "staging", entry: staging }).verdict, "ask");
  assert.equal(decideLoad({ load: small, target: "staging", entry: { ...staging, shares: ["database"] } }).verdict, "ask");
  assert.equal(decideLoad({ load: small, target: "production", entry: { ...staging, class: "production" } }).verdict, "ask");
});

test("CQ6: a writing load on development/staging runs with named test users and mail and payment stubbed", () => {
  for (const entry of [staging, dev]) assert.equal(decideLoad({ load: writing, target: entry.class, entry }).verdict, "run");
});

test("CQ6: a writing load without test users, or without mail or payment stubbed, is asked and says what is missing", () => {
  const noUsers = decideLoad({ load: writing, target: "staging", entry: { ...staging, testUsers: undefined } });
  assert.equal(noUsers.verdict, "ask");
  assert.match(noUsers.reason, /test users/);
  for (const stubs of [undefined, [], ["mail"], ["payment"], ["queue"]]) {
    const v = decideLoad({ load: { ...writing, stubs }, target: "staging", entry: staging });
    assert.equal(v.verdict, "ask", JSON.stringify(stubs));
    assert.match(v.reason, /stubbed/);
  }
});

test("CQ6 option 2 (the setting off): a writing load on development/staging is refused; a reading one is not", () => {
  const off = { loadYesUnasked: true, declaredWrites: false };
  const v = decideLoad({ load: writing, target: "staging", entry: staging, gate: off });
  assert.equal(v.verdict, "refuse");
  assert.match(v.reason, /writ/);
  assert.equal(decideLoad({ load: small, target: "staging", entry: staging, gate: off }).verdict, "run");
});

test("writes on production or unknown stay refused, whatever the setting", () => {
  for (const target of ["production", "unknown"]) assert.equal(decideLoad({ load: writing, target, gate: DEFAULT_HARNESS_SETTINGS.loadGate }).verdict, "refuse");
});

test("local keeps its ceiling only: CQ6 does not reach local", () => {
  assert.equal(decideLoad({ load: { ...writing, stubs: [] }, target: "local" }).verdict, "run");
});

test("the gate passes the load-gate setting through", () => {
  const environment = { version: 1, confirmed: { by: "owner", at: "2026-12-05T09:00:00Z" }, environments: [staging] };
  const classification = { class: "B", effects: [{ verb: "load", object: "https://review.acme.test/", scope: "review.acme.test", target: "staging", load: small }], reasons: [] };
  assert.equal(decide({ classification, environment, entry: "review" }).verdict, "run");
  assert.equal(decide({ classification, environment, entry: "review", loadGate: { loadYesUnasked: false, declaredWrites: true } }).verdict, "ask");
});

test("a writing load the setting refuses is refused even when the action also carries a reserved effect", () => {
  const environment = { version: 1, confirmed: { by: "owner", at: "2026-12-05T09:00:00Z" }, environments: [staging] };
  const classification = { class: "R", effects: [{ verb: "load", object: "https://review.acme.test/", scope: "review.acme.test", target: "staging", load: writing }], reasons: [] };
  assert.equal(decide({ classification, environment, entry: "review", loadGate: { loadYesUnasked: true, declaredWrites: false } }).verdict, "refuse");
});

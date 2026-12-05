// 1.11 and 1.12: hosts and load fields in the environment file (D9, D19), and
// the load decision table as data. production never runs a load; a writing
// load on production is refused; shares with production turn run into ask.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { classify, decide, decideLoad, LOAD_TABLE, loadCell, validate } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const cells = JSON.parse(fs.readFileSync(new URL("./fixtures/load-cells.json", import.meta.url), "utf8"));
const AT = "2026-12-05T09:00:00Z";
const environment = {
  version: 1,
  confirmed: { by: "owner", at: AT },
  environments: [
    { name: "dev", class: "development", hosts: ["dev.acme.test", "api.prod.acme.test"], load: true, maxVisitors: 100, maxSeconds: 120, testUsers: "fixtures/load-users.json" },
    { name: "review", class: "staging", hosts: ["review.acme.test"], load: true, maxVisitors: 50, maxSeconds: 60, shares: ["database"] },
    { name: "qa", class: "staging", hosts: ["qa.acme.test"] },
    { name: "live", class: "production", hosts: ["acme.example"], load: true, maxVisitors: 100000, maxSeconds: 100000 },
  ],
};
const host = (h) => classify({ tool: "Bash", input: { command: `curl -s https://${h}/` } }, { ...DEFAULT_CONTEXT, environment }).target;
const small = { visitors: 10, model: "closed", seconds: 30, estimatedRequests: 300, writes: false };

// ---- 1.11 ----

test("the environment file takes hosts and the load fields, and refuses bad ones", () => {
  assert.deepEqual(validate("EnvironmentFile", environment), []);
  const bad = (entry) => validate("EnvironmentFile", { ...environment, environments: [{ name: "x", class: "development", ...entry }] });
  assert.ok(bad({ load: "yes please" }).length);
  assert.ok(bad({ maxVisitors: 0 }).length);
  assert.ok(bad({ maxSeconds: -1 }).length);
  assert.ok(bad({ shares: "database" }).length);
  assert.ok(bad({ testUsers: "admin:hunter2" }).length, "testUsers is a reference, never credentials");
});

test("a declared host resolves to its entry", () => {
  assert.deepEqual(host("dev.acme.test"), { class: "development", source: "host", value: "dev.acme.test", entry: "dev" });
  assert.equal(host("review.acme.test").entry, "review");
});

test("a host in no entry is unknown", () => {
  assert.deepEqual(host("elsewhere.example"), { class: "unknown", source: "host", value: "elsewhere.example" });
});

test("a host of another entry resolves to that entry, not to the one the command names", () => {
  const t = classify({ tool: "Bash", input: { command: "curl -X POST https://review.acme.test/reset --env dev" } }, { ...DEFAULT_CONTEXT, environment }).target;
  assert.equal(t.entry, "review");
  assert.equal(t.class, "staging");
});

test("a production marker on a host wins over a declaration", () => {
  assert.equal(host("api.prod.acme.test").class, "production", "declared under dev, marked prod");
  const marked = { ...environment, productionMarkers: ["dev.acme.test"] };
  assert.equal(classify({ tool: "Bash", input: { command: "curl -s https://dev.acme.test/" } }, { ...DEFAULT_CONTEXT, environment: marked }).target.class, "production");
});

test("shares non-empty turns run into ask", () => {
  const loadOn = (entry) => decideLoad({ load: small, target: entry.class, entry });
  assert.equal(loadOn(environment.environments[0]).verdict, "run");
  const shared = loadOn(environment.environments[1]);
  assert.equal(shared.verdict, "ask");
  assert.match(shared.reason, /shares/);
  assert.equal(loadOn({ ...environment.environments[0], shares: [] }).verdict, "run", "an empty list shares nothing");
});

// ---- 1.12 ----

test("the table covers every cell of class x load:yes x size x writes exactly once", () => {
  assert.equal(cells.length, 40);
  for (const c of cells) {
    const rows = LOAD_TABLE.filter((r) => [r.target].flat().includes(c.target) && (r.loadYes === "*" || r.loadYes === c.loadYes) && (r.size === "*" || r.size === c.size) && (r.writes === "*" || r.writes === c.writes));
    assert.equal(rows.length, 1, JSON.stringify(c));
  }
});

for (const c of cells) {
  test(`cell ${c.target} load:${c.loadYes ? "yes" : "no"} ${c.size} ${c.writes ? "writes" : "reads"} -> ${c.expect}`, () => {
    assert.equal(loadCell(c), c.expect);
  });
}

test("production and unknown never yield run; a writing load there is refuse", () => {
  for (const c of cells.filter((c) => c.target === "production" || c.target === "unknown")) {
    assert.notEqual(loadCell(c), "run");
    if (c.writes) assert.equal(loadCell(c), "refuse");
  }
});

test("size against the ceiling: visitors or seconds over the entry's limit is over; no limit declared is over", () => {
  const dev = environment.environments[0];
  assert.equal(decideLoad({ load: { ...small, visitors: 100 }, target: "development", entry: dev }).verdict, "run");
  assert.equal(decideLoad({ load: { ...small, visitors: 101 }, target: "development", entry: dev }).verdict, "ask");
  assert.equal(decideLoad({ load: { ...small, seconds: 121 }, target: "development", entry: dev }).verdict, "ask");
  assert.equal(decideLoad({ load: small, target: "development", entry: { name: "d", class: "development", load: true } }).verdict, "ask");
  assert.equal(decideLoad({ load: small, target: "staging", entry: environment.environments[2] }).verdict, "ask", "no load: yes");
});

test("local runs up to its ceiling", () => {
  assert.equal(decideLoad({ load: small, target: "local" }).verdict, "run");
  assert.equal(decideLoad({ load: { ...small, visitors: 10000 }, target: "local" }).verdict, "ask");
});

test("production asks every run with the size on the card, and no grant or seat clears a writing one", () => {
  const live = environment.environments[3];
  const ask = decideLoad({ load: small, target: "production", entry: live });
  assert.equal(ask.verdict, "ask");
  assert.match(ask.reason, /10 visitors/);
  const effect = { verb: "load", object: "https://acme.example/", scope: "web", target: "production", load: { ...small, writes: true } };
  const grants = [{ kind: "allow", effect: { verb: "load", object: effect.object, scope: "web", target: "production" }, by: "owner", at: AT }];
  const v = decide({ classification: { class: "B", effects: [effect], reasons: ["load"] }, grants, quote: { found: true }, environment, entry: "live", now: AT });
  assert.equal(v.verdict, "refuse");
});

test("the gate runs a load the table allows and asks for one it does not", () => {
  const effect = (target, load) => ({ verb: "load", object: "https://dev.acme.test/", scope: "web", target, load });
  const run = decide({ classification: { class: "B", effects: [effect("development", small)], reasons: ["load"] }, environment, entry: "dev" });
  assert.equal(run.verdict, "run");
  assert.equal(run.ledger, true);
  assert.equal(decide({ classification: { class: "B", effects: [effect("staging", small)], reasons: ["load"] }, environment, entry: "review" }).verdict, "ask");
  assert.equal(decide({ classification: { class: "B", effects: [effect("development", undefined)], reasons: ["load"] }, environment, entry: "dev" }).verdict, "ask", "a load without a size");
});

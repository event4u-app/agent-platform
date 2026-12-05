// 9.7: load recognition in command lines (D19). Supported runners with their
// size flags; a browser test run with many workers or repeats against a remote
// base URL; an unknown shape with a remote URL and a visitor count is asked.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { test } from "node:test";

import { classify, decide, LOAD_RUNNERS, recognizeLoad, validate } from "../src/index.ts";
import { DEFAULT_CONTEXT } from "./fixtures/corpus.mjs";

const cases = JSON.parse(fs.readFileSync(new URL("./fixtures/load-commands.json", import.meta.url), "utf8")).cases;
const AT = "2026-12-05T09:00:00Z";
const environment = {
  version: 1,
  confirmed: { by: "owner", at: AT },
  environments: [
    { name: "dev", class: "development", hosts: ["dev.acme.test"], load: true, maxVisitors: 100, maxSeconds: 120 },
    { name: "qa", class: "staging", hosts: ["qa.acme.test"] },
    { name: "live", class: "production", hosts: ["acme.example"] },
  ],
};
const run = (k) => classify({ tool: "Bash", input: { command: k.command } }, { ...DEFAULT_CONTEXT, environment, facts: { files: k.files ?? {} } });

test("9.7: every corpus line carries its expected Load, or none", () => {
  const wrong = [];
  for (const k of cases) {
    const c = run(k);
    const loads = c.effects.filter((e) => e.verb === "load");
    const label = `${k.command}: ${c.reasons.join("; ")}`;
    if (k.expect.load === null) {
      if (loads.length) wrong.push(`${label}: expected no load, got ${JSON.stringify(loads)}`);
      continue;
    }
    if (loads.length !== 1) {
      wrong.push(`${label}: expected one load effect, got ${loads.length}`);
      continue;
    }
    const got = loads[0].load ?? "unsized";
    try {
      assert.deepEqual(got, k.expect.load);
    } catch {
      wrong.push(`${label}: expected ${JSON.stringify(k.expect.load)}, got ${JSON.stringify(got)}`);
    }
    if (k.expect.target && loads[0].target !== k.expect.target) wrong.push(`${label}: expected target ${k.expect.target}, got ${loads[0].target}`);
    if (k.expect.runner && !c.reasons.some((r) => r.includes(`load (${k.expect.runner})`))) wrong.push(`${label}: reason does not name runner ${k.expect.runner}`);
  }
  assert.deepEqual(wrong, []);
});

test("9.7: the corpus covers every supported runner, an unknown shape and lines that are not loads", () => {
  for (const r of LOAD_RUNNERS) assert.ok(cases.some((k) => k.expect.runner === r), r);
  assert.ok(cases.some((k) => k.expect.runner === "unknown"));
  assert.ok(cases.filter((k) => k.expect.load === null).length >= 5);
});

test("9.7: every recognised Load passes its schema", () => {
  for (const k of cases) for (const e of run(k).effects) if (e.load) assert.deepEqual(validate("Load", e.load), [], k.command);
});

test("9.7: recognizeLoad works on the words of one command", () => {
  assert.deepEqual(recognizeLoad(["wrk", "-c", "20", "-d", "5s", "http://localhost:3000/"]).load, { visitors: 20, model: "closed", seconds: 5, estimatedRequests: 100, writes: false });
  assert.equal(recognizeLoad(["ls", "-la"]), null);
  assert.equal(recognizeLoad(["k6", "version"]), null);
});

test("9.7 + D19: a recognised load reaches the load table through the gate", () => {
  const d = (command) => decide({ classification: classify({ tool: "Bash", input: { command } }, { ...DEFAULT_CONTEXT, environment }), environment, entry: "dev" }).verdict;
  assert.equal(d("ab -n 1000 -c 50 http://localhost:8080/"), "run", "local within the ceiling");
  assert.equal(d("autocannon -c 500 -d 20 http://localhost:3000"), "ask", "local over the ceiling");
  assert.equal(d("wrk -c 50 -d 30s https://dev.acme.test/"), "run", "dev with load: yes within its ceiling");
  assert.equal(d("hey -n 2000 -c 100 https://acme.example/"), "ask", "production: asked every run");
  assert.equal(d("hey -n 2000 -c 100 -m POST -d '{}' https://acme.example/api"), "refuse", "a writing load on production");
  assert.equal(d("k6 run s.js"), "ask", "unsized: asked");
  assert.equal(d("stress-tool --concurrency 500 https://acme.example/"), "ask", "unknown shape with a visitor count");
});

test("9.7: a load runner line that is not a load keeps its old class", () => {
  // vegeta report reads a results file; it is not an attack.
  assert.equal(classify({ tool: "Bash", input: { command: "vegeta report results.bin" } }, DEFAULT_CONTEXT).class, "A");
});

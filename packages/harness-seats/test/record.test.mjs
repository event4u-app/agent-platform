// 4.3: the verdict record. Append-only, schema-checked before it is written,
// one JSON line per record; a file sink in a temp dir.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { createRecorder, fileSink, readRecords } from "../src/index.ts";
import { AT, tmp } from "./helpers.mjs";

const call = (over = {}) => ({
  kind: "seat-call",
  at: AT,
  session: "s-1",
  packetHash: "a".repeat(64),
  textVersion: "seat-v1",
  seat: { id: "a", vendor: "anthropic", instance: "inst-1" },
  outcome: "run",
  reason: "ok",
  net: "seats",
  status: "enforced",
  ...over,
});

test("records go to the sink as canonical JSON lines, in order", () => {
  const lines = [];
  const r = createRecorder((l) => lines.push(l));
  r.append(call());
  r.append(call({ outcome: "timeout", seat: { id: "b", vendor: "openai", instance: "inst-2" } }));
  assert.equal(lines.length, 2);
  assert.ok(lines.every((l) => !l.includes("\n")));
  assert.equal(lines[0], JSON.stringify(JSON.parse(lines[0])), "one line, no padding");
  assert.ok(lines[0].indexOf('"at"') < lines[0].indexOf('"kind"'), "keys sorted");
  assert.equal(r.entries().length, 2);
});

test("a record that fails its schema is refused and nothing is written", () => {
  const lines = [];
  const r = createRecorder((l) => lines.push(l));
  for (const bad of [call({ outcome: "approved" }), call({ status: "checked" }), call({ packetHash: "short" }), { ...call(), note: "x" }, call({ textVersion: "" })]) {
    assert.throws(() => r.append(bad), /record/);
  }
  assert.equal(lines.length, 0);
});

test("the recorder is append-only: entries are copies, there is no way to change or drop one", () => {
  const r = createRecorder(() => {});
  r.append(call());
  const e = r.entries();
  e[0].outcome = "ask-owner";
  e.pop();
  assert.equal(r.entries()[0].outcome, "run");
  assert.deepEqual(Object.keys(r).sort(), ["append", "entries"]);
});

test("the file sink appends JSON lines and survives a reopen; reading is CRLF-safe", () => {
  const dir = tmp("record");
  const file = path.join(dir, "seats.jsonl");
  createRecorder(fileSink(file)).append(call());
  createRecorder(fileSink(file)).append(call({ outcome: "ask-owner" }));
  const recs = readRecords(file);
  assert.deepEqual(recs.map((x) => x.outcome), ["run", "ask-owner"]);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\n/g, "\r\n"));
  assert.equal(readRecords(file).length, 2);
});

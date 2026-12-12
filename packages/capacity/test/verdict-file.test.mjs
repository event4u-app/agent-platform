// The verdict file and its resolution order, as the machine-capacity contract
// states it for readers outside Nexus: AGENT_SWITCH_HOME, else ~/.agent-switch;
// then capacity/verdict.json. Temp folders only; never the person's real home.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { capacityRoot, clearVerdictFile, readVerdictFile, verdictFilePath, writeVerdictFile, VERDICT_VERSION } from "../src/verdict-file.ts";
import { STALE_MS } from "../src/verdict.ts";
import { record } from "./helpers.mjs";

const NOW = 1_800_000_000_000;

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-file-"));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test("the state root is AGENT_SWITCH_HOME when set, else ~/.agent-switch", () => {
  assert.equal(capacityRoot({ AGENT_SWITCH_HOME: "/x/y" }, "/home/p"), "/x/y");
  assert.equal(capacityRoot({}, path.join("h", "p")), path.join("h", "p", ".agent-switch"));
  assert.equal(capacityRoot({ AGENT_SWITCH_HOME: "/x" }, "/h"), "/x");
});

test("the file is capacity/verdict.json under the root", () => {
  assert.equal(verdictFilePath("/r"), path.join("/r", "capacity", "verdict.json"));
});

test("a written record reads back whole, with its age", () => {
  const s = scratch();
  try {
    const file = verdictFilePath(s.dir);
    writeVerdictFile(record({ sampledAt: NOW - 1000 }), file);
    const r = readVerdictFile(NOW, file);
    assert.equal(r.verdict, "hold");
    assert.equal(r.reason, "memory-low");
    assert.equal(r.ageMs, 1000);
    assert.equal(r.stale, false);
    assert.equal(r.record.version, VERDICT_VERSION);
  } finally {
    s.done();
  }
});

test("a stale record reads unknown with reason stale", () => {
  const s = scratch();
  try {
    const file = verdictFilePath(s.dir);
    writeVerdictFile(record({ sampledAt: NOW - STALE_MS - 1 }), file);
    const r = readVerdictFile(NOW, file);
    assert.equal(r.stale, true);
    assert.equal(r.verdict, "unknown");
    assert.equal(r.reason, "stale");
  } finally {
    s.done();
  }
});

test("an absent, malformed or partial file is no record at all", () => {
  const s = scratch();
  try {
    const file = verdictFilePath(s.dir);
    assert.equal(readVerdictFile(NOW, file), null);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"version":1,"verdict":"hold"');
    assert.equal(readVerdictFile(NOW, file), null);
    const { candidates, ...partial } = record();
    fs.writeFileSync(file, JSON.stringify(partial));
    assert.equal(readVerdictFile(NOW, file), null);
  } finally {
    s.done();
  }
});

test("clear removes the file and says whether there was one", () => {
  const s = scratch();
  try {
    const file = verdictFilePath(s.dir);
    writeVerdictFile(record(), file);
    assert.equal(clearVerdictFile(file), true);
    assert.equal(fs.existsSync(file), false);
    assert.equal(clearVerdictFile(file), false);
  } finally {
    s.done();
  }
});

test("a writer product outside the contract, or an inherited name as active, is no record", () => {
  const s = scratch();
  try {
    const file = verdictFilePath(s.dir);
    writeVerdictFile(record({ writer: { pid: 1, product: "unrecognized" } }), file);
    assert.equal(readVerdictFile(NOW, file), null);
    writeVerdictFile(record({ active: "toString" }), file);
    assert.equal(readVerdictFile(NOW, file), null);
    writeVerdictFile(record({ writer: { pid: 1, product: "agent-config" } }), file);
    assert.equal(readVerdictFile(NOW, file)?.verdict, "hold");
  } finally {
    s.done();
  }
});

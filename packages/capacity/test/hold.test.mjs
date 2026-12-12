// machineHold: what a start outside Nexus (a harness seat) reads from the
// verdict file. Only a fresh, whole record whose writer holds can hold, and
// never an interactive start; everything else is unknown or go, which never holds.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";

import { machineHold } from "../src/hold.ts";
import { STALE_MS } from "../src/verdict.ts";
import { verdictFilePath, writeVerdictFile } from "../src/verdict-file.ts";
import { record } from "./helpers.mjs";

const NOW = 1_800_000_000_000;

function withFile(rec, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "capacity-hold-"));
  try {
    const file = verdictFilePath(dir);
    if (rec) writeVerdictFile(rec, file);
    return fn(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a fresh hold whose writer holds holds a verify start, with the record's reason", () => {
  withFile(record(), (file) => {
    assert.deepEqual(machineHold("verify", { now: NOW, file }), { verdict: "hold", reason: "memory-low", held: true, wouldHold: true });
  });
});

test("batch and background hold the same way", () => {
  withFile(record(), (file) => {
    assert.equal(machineHold("batch", { now: NOW, file }).held, true);
    assert.equal(machineHold("background", { now: NOW, file }).held, true);
  });
});

test("an interactive start never holds, but says it would", () => {
  withFile(record(), (file) => {
    assert.deepEqual(machineHold("interactive", { now: NOW, file }), { verdict: "go", reason: "memory-low", held: false, wouldHold: true });
  });
});

test("a writer with the hold off is shadow: go, with wouldHold", () => {
  withFile(record({ hold: false }), (file) => {
    assert.deepEqual(machineHold("verify", { now: NOW, file }), { verdict: "go", reason: "memory-low", held: false, wouldHold: true });
  });
});

test("a go record goes", () => {
  withFile(record({ verdict: "go", reason: "ok", wouldHold: false }), (file) => {
    assert.deepEqual(machineHold("verify", { now: NOW, file }), { verdict: "go", reason: "ok", held: false, wouldHold: false });
  });
});

test("an absent file is unknown and never holds", () => {
  withFile(null, (file) => {
    assert.deepEqual(machineHold("verify", { now: NOW, file }), { verdict: "unknown", reason: "no-reading", held: false, wouldHold: false });
  });
});

test("a stale hold is unknown and never holds", () => {
  withFile(record({ sampledAt: NOW - STALE_MS - 1 }), (file) => {
    assert.deepEqual(machineHold("verify", { now: NOW, file }), { verdict: "unknown", reason: "stale", held: false, wouldHold: false });
  });
});

test("an unknown record never holds", () => {
  withFile(record({ verdict: "unknown", reason: "no-reading", wouldHold: false }), (file) => {
    assert.equal(machineHold("verify", { now: NOW, file }).held, false);
  });
});

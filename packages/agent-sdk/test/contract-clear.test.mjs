// road-to-a-window-that-keeps-its-conversation (C2, C3): the lines a window's clear adds to the
// session contract — `clear-refused`, `clear-failed`, `compact-refused`, `session.clearedFrom` / `session.carry`, and
// the `cleared` / `part-missing` notices of a conversation's timeline — are contract lines.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkLine, readLine } from "../src/index.ts";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const lines = fs.readFileSync(path.join(FIX, "cleared-chat.jsonl"), "utf8").split("\n").filter(Boolean);

test("every line a clear adds is a strict contract line and reads as itself", () => {
  for (const text of lines) {
    assert.deepEqual(checkLine(text), [], text);
    const r = readLine(text);
    assert.equal(r.ok, true, text);
    assert.deepEqual(r.line, JSON.parse(text));
  }
});

test("clear-waiting is a strict bare status line and carries no field", () => {
  assert.deepEqual(checkLine('{"bridge":"clear-waiting"}'), []);
  assert.equal(readLine('{"bridge":"clear-waiting"}').ok, true);
  assert.notDeepEqual(checkLine('{"bridge":"clear-waiting","message":"x"}'), []);
});

test("a refusal names one known reason; a carry is a kind and counts, never text; part-missing carries no carry", () => {
  assert.notDeepEqual(checkLine('{"bridge":"clear-refused","reason":"busy"}'), []);
  assert.notDeepEqual(checkLine('{"bridge":"clear-failed"}'), []);
  assert.notDeepEqual(checkLine('{"bridge":"compact-refused","reason":"busy"}'), []);
  assert.notDeepEqual(checkLine('{"bridge":"compact-refused"}'), []);
  assert.notDeepEqual(checkLine('{"bridge":"clear-refused","reason":"unsupported"}'), [], "unsupported is a compaction's reason only");
  assert.notDeepEqual(checkLine('{"bridge":"session","key":"k","model":null,"mode":null,"commands":[],"carry":{"kind":"note","text":"x"}}'), []);
  assert.notDeepEqual(checkLine('{"bridge":"session","key":"k","model":null,"mode":null,"commands":[],"carry":{"kind":"summary"}}'), []);
  assert.notDeepEqual(checkLine('{"event":{"t":"notice","id":"n","kind":"cleared","text":"t","carry":{"kind":"none","pins":-1}}}'), []);
  assert.notDeepEqual(checkLine('{"event":{"t":"notice","id":"n","kind":"part-missing","text":"t","carry":{"kind":"none"}}}'), []);
  assert.notDeepEqual(checkLine('{"event":{"t":"notice","id":"n","kind":"task","text":"t","carry":{"kind":"none"}}}'), []);
});

test("R3: an event of a conversation's timeline may name its source part (`part`, a string) — any kind, not only notices", () => {
  assert.deepEqual(checkLine('{"event":{"t":"message","id":"m","role":"user","text":"hi","images":0,"part":"claude/work/0b6f3c1e-2d4a-4e8f-9a51-7c2d1e0f4a11"}}'), []);
  assert.deepEqual(checkLine('{"event":{"t":"turn.end","ok":true,"durationMs":null,"costUsd":null,"part":"claude/work/k"}}'), []);
  const r = readLine('{"event":{"t":"turn","id":"t","at":null,"part":"claude/work/k"}}');
  assert.equal(r.ok, true);
  assert.equal(r.line.event.part, "claude/work/k", "a reader keeps it");
  assert.notDeepEqual(checkLine('{"event":{"t":"message","id":"m","role":"user","text":"hi","images":0,"part":7}}'), []);
  assert.notDeepEqual(checkLine('{"event":{"t":"message","id":"m","role":"user","text":"hi","images":0,"part":null}}'), []);
});

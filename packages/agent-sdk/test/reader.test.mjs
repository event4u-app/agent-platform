// The tolerant reader (session.md, "Versioning"): strict lines pass untouched,
// version-1 drift is tolerated with a note, everything else is rejected with
// its reason. No line is dropped without a result.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkLine, lineSplitter, readLine } from "../src/index.ts";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const lines = (f) => fs.readFileSync(path.join(FIX, f), "utf8").split("\n").filter(Boolean);

test("every recorded line is a strict contract line and reads as itself, with no notes", () => {
  for (const text of lines("claude-chat.jsonl")) {
    assert.deepEqual(checkLine(text), [], text);
    const r = readLine(text);
    assert.equal(r.ok, true, text);
    assert.deepEqual(r.line, JSON.parse(text));
    assert.deepEqual(r.notes, []);
  }
});

test("every off-contract line gets a result: tolerated with notes, or rejected with a reason", () => {
  for (const text of lines("off-contract.jsonl")) {
    const r = readLine(text);
    if (r.ok) assert.ok(r.notes.length > 0 || checkLine(text).length === 0, `tolerated without a note: ${text}`);
    else assert.ok(r.errors.length > 0 && r.reason, text);
  }
});

const reason = (text) => {
  const r = readLine(text);
  return r.ok ? "ok" : r.reason;
};

test("rejections name their reason", () => {
  assert.equal(reason('{"bridge":"ready"'), "not-json");
  assert.equal(reason('{"v":2,"bridge":"exit","code":0}'), "version");
  assert.equal(reason('{"v":"1","bridge":"exit","code":0}'), "version");
  assert.equal(reason('{"bridge":"heartbeat"}'), "unknown-bridge");
  assert.equal(reason('{"bridge":"error"}'), "malformed");
  assert.equal(reason('{"bridge":"queued","count":-1}'), "malformed");
  assert.equal(reason('{"bridge":"exit","code":0,"event":{"t":"thinking","id":"a"}}'), "malformed");
  assert.equal(reason('{"event":{"t":"approval.resolved","id":"r","decision":"maybe"}}'), "malformed");
  assert.equal(reason('{"event":{"t":"turn","id":"u","at":null,"input":{"mode":"typed","seen":true}}}'), "malformed");
  assert.equal(reason("[]"), "malformed");
  assert.equal(reason('{"v":1,"bridge":"exit","code":0}'), "ok");
});

test("within version 1 an unknown field is dropped and an unknown event kind reads as unknown, each with a note", () => {
  const extra = readLine('{"event":{"t":"message","id":"m","role":"user","text":"hi","images":0,"extra":1},"seq":3}');
  assert.equal(extra.ok, true);
  assert.deepEqual(extra.line, { event: { t: "message", id: "m", role: "user", text: "hi", images: 0 } });
  assert.deepEqual(extra.notes, ["seq: unknown field ignored", "message: extra: unknown field ignored"]);

  const ready = readLine('{"v":1,"bridge":"ready","key":"k","mode":"default","pid":1}');
  assert.deepEqual(ready.line, { v: 1, bridge: "ready", key: "k", mode: "default" });
  assert.deepEqual(ready.notes, ["ready: pid: unknown field ignored"]);

  const kind = readLine('{"event":{"t":"tool.progress","id":"t1"}}');
  assert.deepEqual(kind.line, { event: { t: "unknown", kind: "tool.progress" } });
  assert.match(kind.notes[0], /tool\.progress.*unknown/);
});

test("a known field with a wrong value is not tolerated, even beside an unknown one", () => {
  const r = readLine('{"event":{"t":"message","id":"m","role":"robot","text":"hi","images":0,"extra":1}}');
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, ["message: role must be one of user, assistant"]);
});

test("the splitter joins chunks, reads CRLF as LF, skips blank lines and keeps a last line without newline", () => {
  const s = lineSplitter();
  assert.deepEqual(s.push('{"a":'), []);
  assert.deepEqual(s.push('1}\r\n\n{"b":2}\n{"c"'), ['{"a":1}', '{"b":2}']);
  assert.deepEqual(s.push(":3}"), []);
  assert.deepEqual(s.end(), ['{"c":3}']);
  assert.deepEqual(s.end(), []);
});

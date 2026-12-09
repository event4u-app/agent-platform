// Roadmap 1.1: the entry format (docs/contracts/space-items.md) round-trips byte for byte.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { formatValue, newEntryText, parseEntry, parseValue, serializeEntry, setBody, setField, unsetField } from "../src/entry.js";
import { FIXTURES } from "./helpers.js";

const dir = path.join(FIXTURES, "entries");
const fixtures = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).sort();

test("the fixture set covers unknown fields, CRLF and a knowledge entry", () => {
  assert.ok(fixtures.length >= 5);
  assert.ok(fixtures.includes("todo-unknown-fields.md"));
  assert.ok(fs.readFileSync(path.join(dir, "note-crlf.md"), "latin1").includes("\r\n"));
  assert.ok(fixtures.includes("knowledge-widget.md"));
});

for (const f of fixtures) {
  test(`${f}: parse then write back is byte-identical`, () => {
    const bytes = fs.readFileSync(path.join(dir, f), "utf8");
    assert.equal(serializeEntry(parseEntry(bytes)), bytes);
  });
}

test("an edit of one key changes only that line; unknown keys, comments and spacing survive", () => {
  const before = fs.readFileSync(path.join(dir, "todo-unknown-fields.md"), "utf8");
  const after = serializeEntry(setField(parseEntry(before), "state", "done"));
  const a = before.split("\n");
  const b = after.split("\n");
  assert.equal(a.length, b.length);
  const changed = a.map((l, i) => (l === b[i] ? -1 : i)).filter((i) => i >= 0);
  assert.equal(changed.length, 1);
  assert.equal(b[changed[0]!], "state: done");
  assert.ok(after.includes("priority:   high   \n"));
  assert.ok(after.includes("# a comment line the writer keeps\n"));
  assert.deepEqual(parseEntry(after).fields["x-from-future"], ["a", "b"]);
});

test("a new key goes in before the closing line; an unset removes only its line", () => {
  const before = fs.readFileSync(path.join(dir, "note-basic.md"), "utf8");
  const added = serializeEntry(setField(parseEntry(before), "due", "2026-12-24"));
  assert.ok(added.includes("updated: 2026-12-01T09:00:00.000Z\ndue: 2026-12-24\n---\n"));
  assert.equal(serializeEntry(unsetField(parseEntry(added), "due")), before);
});

test("a CRLF file is read correctly and keeps CRLF on write-back", () => {
  const before = fs.readFileSync(path.join(dir, "note-crlf.md"), "utf8");
  const p = parseEntry(before);
  assert.equal(p.fields.title, "Written on Windows");
  assert.equal(p.body, "Line one.\r\nLine two.\r\n");
  const after = serializeEntry(setBody(setField(setField(p, "title", "Renamed"), "due", "2027-01-02"), "New body\nsecond line\n"));
  assert.ok(!/[^\r]\n/.test(after), "a bare LF slipped into a CRLF file");
  assert.equal(parseEntry(after).fields.title, "Renamed");
  assert.equal(parseEntry(after).fields.due, "2027-01-02");
});

test("values: JSON strings, arrays, booleans and plain scalars", () => {
  assert.equal(parseValue('"a: b"'), "a: b");
  assert.deepEqual(parseValue('["x", "y"]'), ["x", "y"]);
  assert.equal(parseValue("true"), true);
  assert.equal(parseValue("false"), false);
  assert.equal(parseValue("  plain words  "), "plain words");
  for (const v of ["plain words", "2026-12-01T09:00:00.000Z", "github.com/Acme/widget"]) assert.equal(formatValue(v), v);
  for (const v of [" lead", "trail ", "a: b", "x #y", "\"q", "[a", "{a", "-a", "@a", "true", "false", "null", "12", "1.5", "", "line\nbreak"]) {
    assert.equal(formatValue(v), JSON.stringify(v), `${JSON.stringify(v)} must be quoted`);
    assert.equal(parseValue(formatValue(v)), v);
  }
  assert.equal(formatValue(1), "1");
  assert.equal(formatValue(true), "true");
  assert.equal(formatValue(["a"]), '["a"]');
});

test("a new entry parses back to the fields it was built from", () => {
  const text = newEntryText([["schema", 1], ["id", "abc-123"], ["title", "Hello: world"], ["links", ["o#p"]]], "body\n");
  const p = parseEntry(text);
  assert.deepEqual(p.fields, { schema: "1", id: "abc-123", title: "Hello: world", links: ["o#p"] });
  assert.equal(p.body, "body\n");
});

test("broken headers are refused", () => {
  for (const bad of ["no header\n", "---\ntitle: x\n", "---\nnot a key line\n---\n", "---\ntitle: x\ntitle: y\n---\n", '---\nlinks: [broken\n---\n']) {
    assert.throws(() => parseEntry(bad), /header/);
  }
});

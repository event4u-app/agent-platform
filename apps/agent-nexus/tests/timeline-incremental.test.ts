// road-to-views-that-are-told 1.3: a transcript read in pieces maps to exactly the
// events a whole read maps to, wherever the pieces were cut.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { fromClaudeText } from "../src/timeline/claude.js";
import { advanceClaude, claudeReader, claudeReaderResult } from "../src/timeline/claude-incremental.js";

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/timeline");
const fixture = fs.readFileSync(path.join(FIX, "claude-2.1.316.jsonl"));

const full = (bytes: Buffer, sidechain = false) => JSON.stringify(fromClaudeText(bytes.toString("utf8"), { sidechain }));

/** The bytes fed in pieces cut at `cuts`; the result after every piece, as JSON. */
function inPieces(bytes: Buffer, cuts: number[], sidechain = false): string[] {
  const r = claudeReader({ sidechain });
  const after: string[] = [];
  let at = 0;
  for (const c of [...cuts, bytes.length]) {
    advanceClaude(r, bytes.subarray(at, c));
    at = c;
    after.push(JSON.stringify(claudeReaderResult(r)));
  }
  assert.equal(r.offset, bytes.length);
  return after;
}

/** Every split point in `points`: the read after the first piece equals a whole read of that prefix, and after the second a whole read of everything. */
function splitsAgree(bytes: Buffer, points: Iterable<number>, sidechain = false): number {
  const whole = full(bytes, sidechain);
  let n = 0;
  for (const s of points) {
    const [first, second] = inPieces(bytes, [s], sidechain);
    assert.equal(first, full(bytes.subarray(0, s), sidechain), `prefix of ${s} bytes`);
    assert.equal(second, whole, `split at byte ${s}`);
    n++;
  }
  return n;
}

const every = (bytes: Buffer) => Array.from({ length: bytes.length + 1 }, (_, i) => i);

/** A small deterministic generator, so a failure names a reproducible offset. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const line = (o: unknown) => JSON.stringify(o);
const asst = (id: string, content: unknown[], extra: Record<string, unknown> = {}) => line({ type: "assistant", uuid: `a-${id}`, message: { id, role: "assistant", content, usage: { input_tokens: 3, output_tokens: 5 } }, ...extra });
const user = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) => line({ type: "user", uuid, timestamp: "2026-12-07T10:00:00Z", message: { role: "user", content }, ...extra });

test("the recorded transcript: incremental equals the whole read at EVERY byte split point", () => {
  const n = splitsAgree(fixture, every(fixture));
  assert.equal(n, fixture.length + 1);
});

test("the recorded transcript: three pieces at random cuts equal the whole read after every piece", () => {
  const next = rng(316);
  for (let i = 0; i < 300; i++) {
    const cuts = [Math.floor(next() * fixture.length), Math.floor(next() * fixture.length)].sort((a, b) => a - b);
    const after = inPieces(fixture, cuts);
    assert.equal(after[0], full(fixture.subarray(0, cuts[0])), `cuts ${cuts}`);
    assert.equal(after[1], full(fixture.subarray(0, cuts[1])), `cuts ${cuts}`);
    assert.equal(after[2], full(fixture), `cuts ${cuts}`);
  }
});

test("the recorded transcript read one byte at a time equals the whole read", () => {
  const r = claudeReader();
  for (let i = 0; i < fixture.length; i++) advanceClaude(r, fixture.subarray(i, i + 1));
  assert.equal(JSON.stringify(claudeReaderResult(r)), full(fixture));
});

test("edge cases at every byte split: an unparsable line, a line cut inside a UTF-8 character, a tool result that arrives later, CRLF, no final newline", () => {
  const text = [
    user("u1", "Schreib „Grüße“ 🌍 in die Datei"),
    asst("m1", [{ type: "thinking", thinking: "…" }, { type: "tool_use", id: "t1", name: "Write", input: { file_path: "/w/ä.md", content: "ü\n" } }]),
    "{ not json at all",
    asst("m2", [{ type: "tool_use", id: "t2", name: "AskUserQuestion", input: { questions: [{ question: "Welche?", options: [{ label: "α" }, { label: "β" }] }] } }]),
    "",
    "   ",
    user("u2", [{ type: "tool_result", tool_use_id: "t1", content: "ok" }], { toolUseResult: { filePath: "/w/ä.md", content: "ü\n" } }) + "\r",
    user("u3", [{ type: "tool_result", tool_use_id: "t2", content: "answered" }], { toolUseResult: { answers: { "Welche?": "β" } } }),
    asst("m3", [{ type: "text", text: "Fertig — 完成" }]),
    line({ type: "system", subtype: "turn_duration", durationMs: 1200 }),
    asst("m3", [{ type: "text", text: "the same message repeated: usage once" }]),
    '{"type":"user","uuid":"u4","message":{"role":"user","content":"cut off mid-wri',
  ].join("\n");
  const bytes = Buffer.from(text, "utf8");
  // The 🌍 is four bytes: a cut inside it must not change the character.
  assert.ok(bytes.length > text.length);
  assert.equal(splitsAgree(bytes, every(bytes)), bytes.length + 1);
  // A subagent's own transcript keeps its sidechain lines.
  const side = Buffer.from([asst("s1", [{ type: "text", text: "inside" }], { isSidechain: true }), user("su", "ü", { isSidechain: true })].join("\n") + "\n");
  splitsAgree(side, every(side), true);
});

test("invalid UTF-8 and a byte-order mark read the same in pieces as whole", () => {
  const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(user("u1", "a") + "\n"), Buffer.from([0x7b, 0xe2, 0x82, 0x0a, 0xc3, 0x28, 0x0a]), Buffer.from(user("u2", "b"))]);
  splitsAgree(bytes, every(bytes));
});

test("an empty read and an empty piece change nothing", () => {
  const r = claudeReader();
  advanceClaude(r, Buffer.alloc(0));
  assert.equal(JSON.stringify(claudeReaderResult(r)), full(Buffer.alloc(0)));
  advanceClaude(r, fixture);
  advanceClaude(r, Buffer.alloc(0));
  assert.equal(JSON.stringify(claudeReaderResult(r)), full(fixture));
});

test("a reader asked for its result twice with an unfinished last line answers the same and keeps its state", () => {
  const cut = fixture.length - 40;
  const r = claudeReader();
  advanceClaude(r, fixture.subarray(0, cut));
  const once = JSON.stringify(claudeReaderResult(r));
  assert.equal(JSON.stringify(claudeReaderResult(r)), once, "reading the result does not consume the unfinished line");
  advanceClaude(r, fixture.subarray(cut));
  assert.equal(JSON.stringify(claudeReaderResult(r)), full(fixture));
});

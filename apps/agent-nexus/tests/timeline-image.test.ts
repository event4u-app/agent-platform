import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { MAX_ATTACHMENT_BYTES } from "../src/bridge/attachments.js";
import { readTranscriptImage } from "../src/commands/bridge.js";
import { findClaudeImage, fromClaudeText } from "../src/timeline/claude.js";
import type { AsEvent } from "../src/timeline/events.js";

// The first bytes of each format, padded: enough for the type to be told by its bytes.
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(24, 7)]).toString("base64");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(24, 3)]).toString("base64");
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>').toString("base64");

const image = (data: string, media_type = "image/png", type = "base64") => ({ type: "image", source: { type, media_type, data } });
const userLine = (uuid: string, content: unknown, extra: Record<string, unknown> = {}) => JSON.stringify({ type: "user", uuid, timestamp: "2026-11-30T10:00:00Z", message: { role: "user", content }, ...extra });

function transcript(lines: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "as-timeline-image-"));
  const file = path.join(dir, "s.jsonl");
  fs.writeFileSync(file, lines.join("\n") + "\n");
  return file;
}

const lines = [
  userLine("u-text", "just words"),
  userLine("u-two", [{ type: "text", text: "look at these" }, image(PNG), image(JPEG, "image/jpeg")]),
  userLine("u-only", [image(JPEG, "image/jpeg")]),
  // The same id in a subagent's line and in a meta line: never the user's message.
  userLine("u-side", [image(PNG)], { isSidechain: true }),
  userLine("u-meta", [image(PNG)], { isMeta: true }),
  userLine("u-svg", [{ type: "text", text: "an svg" }, image(SVG, "image/png")]),
  userLine("u-url", [{ type: "text", text: "by url" }, image("https://example.com/x.png", "image/png", "url")]),
  // A tool result that mentions the id in its text is not that message.
  userLine("u-tool", [{ type: "tool_result", tool_use_id: "t1", content: 'see "u-two"' }]),
];

test("the timeline counts a user message's images and never carries their bytes", () => {
  const { events } = fromClaudeText(lines.join("\n"));
  const msgs = events.filter((e): e is Extract<AsEvent, { t: "message" }> => e.t === "message");
  const count = Object.fromEntries(msgs.map((m) => [m.id, m.images]));
  assert.equal(count["u-text"], 0);
  assert.equal(count["u-two"], 2);
  assert.equal(count["u-only"], 1, "a message of images alone still is a message");
  assert.equal(JSON.stringify(events).includes(PNG), false, "no image data in the events");
});

test("findClaudeImage: the n-th image block of exactly that user message", () => {
  const text = lines.join("\n");
  assert.equal(findClaudeImage(text, "u-two", 0)?.data, PNG);
  assert.equal(findClaudeImage(text, "u-two", 1)?.data, JPEG);
  assert.equal(findClaudeImage(text, "u-two", 2), null, "past the last image");
  assert.equal(findClaudeImage(text, "u-two", -1), null);
  assert.equal(findClaudeImage(text, "u-text", 0), null, "a message without images");
  assert.equal(findClaudeImage(text, "u-side", 0), null, "a subagent's line");
  assert.equal(findClaudeImage(text, "u-meta", 0), null, "a meta line");
  assert.equal(findClaudeImage(text, "nope", 0), null);
});

test("readTranscriptImage: the type its bytes show, base64 only, everything else refused", () => {
  const file = transcript(lines);
  assert.deepEqual(readTranscriptImage(file, "u-two", 0), { mediaType: "image/png", data: PNG });
  assert.deepEqual(readTranscriptImage(file, "u-two", 1), { mediaType: "image/jpeg", data: JPEG });
  assert.throws(() => readTranscriptImage(file, "u-two", 5), /has no image 5/);
  assert.throws(() => readTranscriptImage(file, "u-svg", 0), /not a PNG, JPEG, GIF or WEBP/, "an SVG claiming to be a PNG");
  assert.throws(() => readTranscriptImage(file, "u-url", 0), /not stored in the transcript/);
  assert.throws(() => readTranscriptImage(file, "u-side", 0), /has no image 0/);
});

test("readTranscriptImage: refuses data that is not base64 and an image over the attachment cap", () => {
  const big = Buffer.alloc(MAX_ATTACHMENT_BYTES + 3, 0);
  Buffer.from([0x89, 0x50, 0x4e, 0x47]).copy(big);
  const file = transcript([userLine("u-bad", [image("iVBORw0KGgo<script>")]), userLine("u-big", [image(big.toString("base64"))])]);
  assert.throws(() => readTranscriptImage(file, "u-bad", 0), /not valid base64/);
  assert.throws(() => readTranscriptImage(file, "u-big", 0), /larger than 20 MB/);
});

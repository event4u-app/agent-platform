// 5.4's verify: a sample client imports only `@event4u/agent-sdk`, and runs on
// recorded bridge lines.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { replayRunner } from "@event4u/agent-sdk";
import { chatOnce } from "../examples/chat-once.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLE = path.join(HERE, "..", "examples", "chat-once.mjs");
const CHAT = fs.readFileSync(path.join(HERE, "fixtures", "claude-chat.jsonl"), "utf8").split("\n").filter(Boolean);
const KEY = "claude/work/0b6f3c1e-2d4a-4e8f-9a51-7c2d1e0f4a11";

test("the sample client imports only @event4u/agent-sdk", () => {
  const text = fs.readFileSync(EXAMPLE, "utf8");
  const specifiers = [...text.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(specifiers)], ["@event4u/agent-sdk"]);
});

test("the sample client runs a turn on recorded lines, denies the approval, and reports a planted bad line", async () => {
  const runner = replayRunner({
    runs: { "sessions --json": { stdout: JSON.stringify([{ provider: "claude", profile: "work", sessionId: "s1", live: true }]) } },
    streams: { [`bridge ${KEY}`]: [...CHAT.slice(0, 3), '{"event":{"t":"turn.end"}}', ...CHAT.slice(3)] },
  });
  const printed = [];
  const r = await chatOnce({ runner, key: KEY, text: "write hello.txt", print: (s) => printed.push(s) });
  assert.equal(r.ok, true);
  assert.equal(r.key, KEY);
  assert.equal(r.exit, 0);
  assert.deepEqual(r.problems, ["malformed: turn.end: ok is missing; turn.end: durationMs is missing; turn.end: costUsd is missing"]);
  assert.deepEqual(printed, ["claude/work/s1 (live)", "I'll create hello.txt."]);
  assert.deepEqual(runner.written[`bridge ${KEY}`].map((l) => JSON.parse(l)), [
    { cmd: "send", text: "write hello.txt", input: { mode: "remote", seen: false } },
    { cmd: "deny", id: "req_1", message: "the sample client never allows" },
    { cmd: "close", reason: "user" },
  ]);
});

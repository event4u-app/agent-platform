import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { lineupName, LINEUPS_FILE, readLineups, removeLineup, saveLineup, LineupsStoreUnreadable } from "../src/swarm-lineups.js";

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "lineups-")), "swarm-lineups.json");
const members = [{ tool: "claude" as const, model: "opus", effort: "high" }, { tool: "codex" as const, model: "", effort: "" }];

test("lineups (6.3): a saved line-up holds name, shape, members and mode, and nothing else", () => {
  const file = tmp();
  saveLineup({ name: "  pair  ", shape: "compete", members, mode: "arena" }, file);
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(doc.lineups, [{ name: "pair", shape: "compete", members, mode: "arena" }]);
  assert.deepEqual(readLineups(file), doc.lineups);
});

test("lineups (6.3): the file holds no prompt, role, account or folder: unknown keys are dropped on read and on write", () => {
  const file = tmp();
  saveLineup({ name: "a", shape: "compete", members: [{ ...members[0]!, prompt: "do the thing", role: "judge", account: "work" } as never], mode: "panel", folder: "/w", prompt: "secret task" } as never, file);
  const text = fs.readFileSync(file, "utf8");
  for (const word of ["prompt", "role", "account", "folder", "secret task", "do the thing"]) assert.ok(!text.includes(word), word);
  fs.writeFileSync(file, JSON.stringify({ schema: 1, lineups: [{ name: "b", shape: "compete", members, mode: "council", prompt: "x", note: "y" }] }));
  assert.deepEqual(Object.keys(readLineups(file)[0]!).sort(), ["members", "mode", "name", "shape"]);
});

test("lineups (6.3): the same name replaces; remove takes it away and says whether it was there", () => {
  const file = tmp();
  saveLineup({ name: "x", shape: "compete", members, mode: "council" }, file);
  saveLineup({ name: "y", shape: "compete", members, mode: "panel" }, file);
  saveLineup({ name: "x", shape: "compete", members: [members[1]!], mode: "arena" }, file);
  assert.deepEqual(readLineups(file).map((l) => [l.name, l.mode, l.members.length]), [["x", "arena", 1], ["y", "panel", 2]]);
  assert.equal(removeLineup("x", file), true);
  assert.equal(removeLineup("x", file), false);
  assert.deepEqual(readLineups(file).map((l) => l.name), ["y"]);
});

test("lineupName (6.3): one line, trimmed, at most 40 characters; anything else is refused", () => {
  assert.equal(lineupName("  fast two "), "fast two");
  assert.equal(lineupName("x".repeat(40)).length, 40);
  assert.throws(() => lineupName("x".repeat(41)), /at most 40/);
  assert.throws(() => lineupName("   "), /needs a name/);
  assert.throws(() => lineupName("two\nlines"), /one line/);
});

test("lineups (6.3): a member needs a known tool, and a line-up needs a mode and at least one member", () => {
  const file = tmp();
  assert.throws(() => saveLineup({ name: "n", shape: "compete", members: [], mode: "council" }, file), /at least one member/);
  assert.throws(() => saveLineup({ name: "n", shape: "compete", members, mode: "vote" as never }, file), /council, arena or panel/);
  fs.writeFileSync(file, JSON.stringify({ schema: 1, lineups: [{ name: "bad", shape: "compete", members: [{ tool: "gemini" }], mode: "council" }, { name: "ok", shape: "compete", members, mode: "council" }] }));
  assert.deepEqual(readLineups(file).map((l) => l.name), ["ok"], "a malformed record is dropped");
});

test("lineups (6.3, as swarms 1.4): a file that exists but cannot be read refuses the write and stays byte-identical", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "file modes do not lock out this user here" : false }, () => {
  const file = tmp();
  saveLineup({ name: "keep", shape: "compete", members, mode: "council" }, file);
  const before = fs.readFileSync(file);
  fs.chmodSync(file, 0o000);
  try {
    assert.throws(() => saveLineup({ name: "new", shape: "compete", members, mode: "panel" }, file), LineupsStoreUnreadable);
  } finally {
    fs.chmodSync(file, 0o600);
  }
  assert.deepEqual(fs.readFileSync(file), before);
});

test("lineups (6.3): the default file lives in the state folder", () => {
  assert.equal(path.basename(LINEUPS_FILE), "swarm-lineups.json");
});

test("lineupName (review 10): a name that starts with a dash is refused, since the CLI would read it as a flag", () => {
  assert.throws(() => lineupName("-x"), /dash/);
  assert.throws(() => lineupName("  --all"), /dash/);
  assert.equal(lineupName("x-"), "x-");
});

test("lineups (review 7): a model or thinking level that is no token is refused on write and dropped on read", () => {
  const file = tmp();
  assert.throws(() => saveLineup({ name: "leak", shape: "compete", members: [{ tool: "claude", model: "Summarize the confidential memo", effort: "high" }], mode: "arena" }, file), /model/);
  assert.throws(() => saveLineup({ name: "leak", shape: "compete", members: [{ tool: "claude", model: "opus", effort: "think very hard" }], mode: "arena" }, file), /thinking/);
  assert.equal(fs.existsSync(file), false, "nothing was written");
  fs.writeFileSync(file, JSON.stringify({ schema: 1, lineups: [{ name: "b", shape: "compete", members: [{ tool: "claude", model: "a task as text", effort: "" }], mode: "council" }] }));
  assert.deepEqual(readLineups(file), []);
  saveLineup({ name: "ok", shape: "compete", members: [{ tool: "claude", model: "claude-opus-4-1[1m]", effort: "xhigh" }, { tool: "codex", model: "gpt-5.1-codex", effort: "" }], mode: "arena" }, file);
  assert.equal(readLineups(file).length, 1);
});

test("lineupName (review 2.8): a tab or another control character is refused, since the app could not remove it", () => {
  assert.throws(() => lineupName("a\tb"), /control/);
  assert.throws(() => lineupName("a\u0007b"), /control/);
  assert.throws(() => lineupName("a\u007fb"), /control/);
  assert.equal(lineupName("a b"), "a b");
});

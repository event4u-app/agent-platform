// The default runner against a real child process (a fake agent-nexus): one-shot
// runs, a held channel both ways, and a program that does not exist.
import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createClient, spawnRunner } from "../src/index.ts";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-nexus.mjs");
const runner = spawnRunner({ bin: process.execPath, prefix: [FAKE] });

test("list runs the program and reads its JSON", async () => {
  const r = await createClient({ runner }).list();
  assert.equal(r.ok, true);
  assert.equal(r.value.sessions[0].key, "claude/work/s1");
});

test("a held bridge streams lines, takes commands on stdin, and reports its exit", async () => {
  const s = createClient({ runner }).resume("claude/work/s1").value;
  const seen = [];
  for await (const r of s.lines()) {
    assert.equal(r.ok, true, JSON.stringify(r));
    seen.push(r.line);
    if (r.line.bridge === "ready") s.send("hi");
    if (r.line.bridge === "error" && r.line.message === "got send") void s.close();
  }
  assert.deepEqual(seen.map((l) => l.bridge), ["ready", "error", "error", "exit"]);
  assert.equal(s.key, "claude/work/0b6f3c1e-2d4a-4e8f-9a51-7c2d1e0f4a11");
  assert.deepEqual(await s.close(), { code: 0, stderr: "" });
});

test("a refusal comes back as failed with the program's sentence", async () => {
  const r = await createClient({ runner }).history("x");
  assert.equal(r.ok, false);
  assert.equal(r.error.kind, "failed");
  assert.equal(r.error.message, "no such command timeline");
});

test("a program that does not exist is a failed run and an exited channel, not a throw", async () => {
  const missing = spawnRunner({ bin: path.join(path.dirname(FAKE), "no-such-agent-nexus") });
  const r = await missing.run(["sessions", "--json"]);
  assert.equal(r.code, null);
  assert.match(r.stderr, /ENOENT/);
  const ch = missing.open(["bridge", "k"]);
  const lines = [];
  for await (const l of ch.lines) lines.push(l);
  assert.deepEqual(lines, []);
  assert.equal((await ch.exited).code, null);
});

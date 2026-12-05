// The default runner against a real child process (a fake agent-nexus): one-shot
// runs, a held channel both ways, and a program that does not exist.
import assert from "node:assert/strict";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createClient, planSpawn, spawnRunner } from "../src/index.ts";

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

test("send hands the text to the program on stdin, not as an argument", async () => {
  const r = await createClient({ runner }).send("claude/work/s1", "two\nlines & a quote \"");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.value.reason, 'got: two\nlines & a quote "');
});

// Windows: `agent-nexus` on PATH is an npm shim (`agent-nexus.cmd`), which Node
// cannot spawn without a shell. The plan is a pure function over a fake PATH.
const WIN = { platform: "win32", node: "C:\\node\\node.exe" };
const winFs = (files) => (p) => files.includes(p);
const winEnv = (Path) => ({ Path, PATHEXT: ".COM;.EXE;.BAT;.CMD", ComSpec: "C:\\Windows\\system32\\cmd.exe" });

test("on Windows the npm shim's own Node entry point runs directly, without a shell", () => {
  const shim = "C:\\Users\\me\\AppData\\Roaming\\npm\\agent-nexus.cmd";
  const entry = "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@event4u\\agent-nexus\\dist\\index.js";
  const plan = planSpawn("agent-nexus", ["send", "k", "-", "--json"], { ...WIN, env: winEnv("C:\\Windows;C:\\Users\\me\\AppData\\Roaming\\npm"), isFile: winFs([shim, entry]) });
  assert.deepEqual(plan, { command: WIN.node, args: [entry, "send", "k", "-", "--json"], verbatim: false });
});

test("on Windows an .exe found first on PATH runs directly", () => {
  const exe = "C:\\tools\\agent-nexus.exe";
  const plan = planSpawn("agent-nexus", ["sessions"], { ...WIN, env: winEnv("C:\\tools;C:\\npm"), isFile: winFs([exe, "C:\\npm\\agent-nexus.cmd"]) });
  assert.deepEqual(plan, { command: exe, args: ["sessions"], verbatim: false });
});

test("on Windows a shim without a resolvable entry runs through cmd.exe with every argument quoted and escaped", () => {
  const shim = "C:\\Program Files\\nodejs\\agent-nexus.cmd";
  const plan = planSpawn("agent-nexus", ["bridge", "--cwd", "C:\\My Work\\a&b", 'say "hi" 100%', "trail\\"], { ...WIN, env: winEnv("C:\\Program Files\\nodejs"), isFile: winFs([shim]) });
  assert.equal(plan.command, "C:\\Windows\\system32\\cmd.exe");
  assert.equal(plan.verbatim, true);
  assert.deepEqual(plan.args.slice(0, 3), ["/d", "/s", "/c"]);
  const q = (s) => s.replace(/[()%!^"<>&|]/g, "^$&").replace(/[()%!^"<>&|]/g, "^$&");
  assert.equal(
    plan.args[3],
    `""${shim}" ${q('"bridge"')} ${q('"--cwd"')} ${q('"C:\\My Work\\a&b"')} ${q('"say \\"hi\\" 100%"')} ${q('"trail\\\\"')}"`,
  );
});

test("on Windows a shim reached through cmd.exe refuses an argument cmd.exe would cut or expand", () => {
  const shim = "C:\\npm\\agent-nexus.cmd";
  const ctx = { ...WIN, env: winEnv("C:\\npm"), isFile: winFs([shim]) };
  assert.match(planSpawn("agent-nexus", ["a\nb"], ctx).error, /line break/);
  assert.match(planSpawn("agent-nexus", ["x"], { ...ctx, env: winEnv("C:\\100%npm"), isFile: winFs(["C:\\100%npm\\agent-nexus.cmd"]) }).error, /%/);
});

test("on Windows a program not on PATH is spawned as named, so the failure is Node's ENOENT", () => {
  assert.deepEqual(planSpawn("agent-nexus", ["x"], { ...WIN, env: winEnv("C:\\none"), isFile: winFs([]) }), { command: "agent-nexus", args: ["x"], verbatim: false });
});

test("elsewhere the program is spawned as named", () => {
  assert.deepEqual(planSpawn("agent-nexus", ["x"], { platform: "darwin", node: "/n", env: { PATH: "/a" }, isFile: () => true }), { command: "agent-nexus", args: ["x"], verbatim: false });
});

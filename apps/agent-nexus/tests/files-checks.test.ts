// Approved checks after a move (road-to-a-project-tree-that-keeps-its-references R10, step 4.3).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { approveCheck, type CheckResult, compareChecks, listChecks, revokeCheck, type Runner, runChecks } from "../src/files/checks.js";
import { cmdFileChecks } from "../src/commands/files-checks.js";
import { expectRefused, tmp } from "./files-helpers.js";

interface Call { command: string; cwd: string }

/** A runner that records every call and runs nothing. */
function fake(status = 0, out = ""): { runner: Runner; calls: Call[] } {
  const calls: Call[] = [];
  const runner: Runner = (command, opts) => {
    calls.push({ command, cwd: String(opts.cwd) });
    return { status, signal: null, stdout: out, stderr: "" };
  };
  return { runner, calls };
}

function setup(): { file: string; a: string; b: string } {
  const base = tmp("asw-checks-");
  const a = path.join(base, "a");
  const b = path.join(base, "b");
  fs.mkdirSync(a);
  fs.mkdirSync(b);
  return { file: path.join(base, "state", "files-checks.json"), a, b };
}

test("4.3 verify: an unapproved command never runs", () => {
  const { file, a } = setup();
  const f = fake();
  const r = runChecks(file, [a], { phase: "after", runner: f.runner });
  assert.deepEqual(r, []);
  assert.equal(f.calls.length, 0);
});

test("4.3 verify: a command approved for root A does not run in root B", () => {
  const { file, a, b } = setup();
  approveCheck(file, a, "composer dump-autoload");
  const f = fake();
  runChecks(file, [b], { phase: "after", runner: f.runner });
  assert.equal(f.calls.length, 0);
  runChecks(file, [a], { phase: "after", runner: f.runner });
  assert.deepEqual(f.calls, [{ command: "composer dump-autoload", cwd: a }]);
});

test("4.3 verify: changed text needs a new approval; revoked text no longer runs", () => {
  const { file, a } = setup();
  approveCheck(file, a, "npm test");
  const f = fake();
  runChecks(file, [a], { phase: "after", runner: f.runner });
  assert.deepEqual(f.calls.map((c) => c.command), ["npm test"]);
  // One character changed: a new entry, approved on its own; the old one is revoked.
  approveCheck(file, a, "npm tests");
  assert.equal(revokeCheck(file, a, "npm test"), 1);
  f.calls.length = 0;
  runChecks(file, [a], { phase: "after", runner: f.runner });
  assert.deepEqual(f.calls.map((c) => c.command), ["npm tests"]);
});

test("approve refuses newline, carriage return, NUL, empty and too-long text", () => {
  const { file, a } = setup();
  for (const bad of ["", "   ", "npm test\nrm -rf x", "npm test\r", "npm\0test", "x".repeat(1001)]) {
    expectRefused(() => approveCheck(file, a, bad), "bad-command");
  }
  assert.deepEqual(listChecks(file), []);
  approveCheck(file, a, "x".repeat(1000));
  assert.equal(listChecks(file).length, 1);
});

test("approve refuses a command that carries a credential; nothing is stored", () => {
  const { file, a } = setup();
  const key = "AKIA" + "Q7" + "0" + "LMN" + "W" + "R2TZ" + "5" + "HKD3";
  expectRefused(() => approveCheck(file, a, `AWS_ACCESS_KEY_ID=${key} npm test`), "secret");
  assert.ok(!fs.existsSync(file));
});

test("approve stores the text verbatim and twice is one entry; revoke one or all of a root", () => {
  const { file, a, b } = setup();
  approveCheck(file, a, "  vendor/bin/phpstan  ");
  approveCheck(file, a, "  vendor/bin/phpstan  ");
  approveCheck(file, a, "npm test");
  approveCheck(file, b, "npm test");
  assert.deepEqual(listChecks(file, a).map((c) => c.command), ["  vendor/bin/phpstan  ", "npm test"]);
  assert.equal(listChecks(file).length, 3);
  assert.equal(revokeCheck(file, a, "nope"), 0);
  assert.equal(revokeCheck(file, a), 2);
  assert.deepEqual(listChecks(file).map((c) => [c.root, c.command]), [[b, "npm test"]]);
});

test("the root is stored as its real path; a relative or missing root is refused", () => {
  const { file, a } = setup();
  const link = `${a}-link`;
  try {
    fs.symlinkSync(a, link, "junction");
  } catch {
    /* no links here: the real path below is still checked */
  }
  const via = fs.existsSync(link) ? link : a;
  approveCheck(file, via, "npm test");
  assert.equal(listChecks(file)[0].root, fs.realpathSync.native(a));
  assert.equal(listChecks(file, via).length, 1);
  expectRefused(() => approveCheck(file, "relative/dir", "npm test"), "bad-root");
  expectRefused(() => approveCheck(file, path.join(a, "missing"), "npm test"), "bad-root");
});

test("a real harmless command runs and reports its exit code; a slow one is reported timed out", () => {
  const { file, a } = setup();
  const node = JSON.stringify(process.execPath);
  approveCheck(file, a, `${node} -e "process.stdout.write('hi'); process.exit(3)"`);
  const [r] = runChecks(file, [a], { phase: "before" });
  assert.equal(r.ok, false);
  assert.equal(r.exitCode, 3);
  assert.equal(r.timedOut, false);
  assert.equal(r.phase, "before");
  assert.match(r.output, /hi/);
  revokeCheck(file, a);
  approveCheck(file, a, `${node} -e "setTimeout(() => {}, 20000)"`);
  const [t] = runChecks(file, [a], { phase: "after", timeoutMs: 300 });
  assert.equal(t.timedOut, true);
  assert.equal(t.ok, false);
});

test("output masks a credential line and keeps only the last 4 KB", () => {
  const { file, a } = setup();
  const key = "AKIA" + "Q7" + "0" + "LMN" + "W" + "R2TZ" + "5" + "HKD3";
  approveCheck(file, a, "npm test");
  const masked = runChecks(file, [a], { phase: "after", runner: fake(1, `aws_access_key_id = ${key}\ndone\n`).runner })[0];
  assert.ok(!masked.output.includes(key), masked.output);
  assert.match(masked.output, /done/);
  const long = runChecks(file, [a], { phase: "after", runner: fake(0, "a".repeat(10000) + "TAIL").runner })[0];
  assert.ok(Buffer.byteLength(long.output) <= 4096);
  assert.ok(long.output.endsWith("TAIL"));
  assert.equal(long.ok, true);
});

test("compareChecks: ok, broke, still-failing, fixed and after-only", () => {
  const r = (command: string, ok: boolean, phase: "before" | "after"): CheckResult =>
    ({ root: "/r", command, phase, ok, exitCode: ok ? 0 : 1, timedOut: false, output: "" });
  const before = [r("a", true, "before"), r("b", true, "before"), r("c", false, "before"), r("d", false, "before")];
  const after = [r("a", true, "after"), r("b", false, "after"), r("c", false, "after"), r("d", true, "after"), r("e", false, "after")];
  assert.deepEqual(compareChecks(before, after).map((x) => [x.command, x.outcome]), [
    ["a", "ok"], ["b", "broke"], ["c", "still-failing"], ["d", "fixed"], ["e", "after-only"],
  ]);
});

test("the store is written with mode 0o600 and keeps keys it does not know", () => {
  const { file, a } = setup();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ schema: 1, other: { x: 1 }, approved: [{ root: fs.realpathSync.native(a), command: "old", approvedAt: "2026-01-01T00:00:00.000Z", note: "kept" }] }));
  approveCheck(file, a, "npm test");
  const raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"));
  assert.deepEqual(raw.other, { x: 1 });
  assert.equal(raw.approved[0].note, "kept");
  assert.equal(raw.approved.length, 2);
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

async function cli(file: string, argv: string[], json = true): Promise<{ out: string; code: number }> {
  const logs: string[] = [];
  const orig = { log: console.log, error: console.error };
  console.log = (...m: unknown[]) => void logs.push(m.join(" "));
  console.error = (...m: unknown[]) => void logs.push(m.join(" "));
  const prev = process.exitCode;
  process.exitCode = 0;
  try {
    await cmdFileChecks(argv, json, { file });
    return { out: logs.join("\n"), code: Number(process.exitCode ?? 0) };
  } finally {
    console.log = orig.log;
    console.error = orig.error;
    process.exitCode = prev;
  }
}

test("CLI: approve, list, run, revoke; a refusal is {ok:false} with exit 2", async () => {
  const { file, a } = setup();
  const node = JSON.stringify(process.execPath);
  const cmd = `${node} -e "process.exit(0)"`;
  let r = await cli(file, ["approve", "--root", a, "--command", cmd]);
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.out).ok, true);
  r = await cli(file, ["--root", a]);
  assert.deepEqual(JSON.parse(r.out).approved.map((c: { command: string }) => c.command), [cmd]);
  r = await cli(file, ["run", "--root", a]);
  const run = JSON.parse(r.out);
  assert.equal(run.results[0].ok, true);
  assert.equal(run.results[0].phase, "before");
  r = await cli(file, ["revoke", "--root", a]);
  assert.equal(JSON.parse(r.out).removed, 1);
  r = await cli(file, ["approve", "--root", a, "--command", "a\nb"]);
  assert.equal(r.code, 2);
  assert.deepEqual({ ok: JSON.parse(r.out).ok, error: JSON.parse(r.out).error }, { ok: false, error: "bad-command" });
  r = await cli(file, ["approve", "--root", a], false);
  assert.equal(r.code, 2);
  assert.match(r.out, /--command/);
});

test("review 5: a command revoked while an earlier check runs does not start", () => {
  const { file, a } = setup();
  approveCheck(file, a, "first");
  approveCheck(file, a, "second");
  const calls: string[] = [];
  const runner: Runner = (command) => {
    calls.push(command);
    if (command === "first") revokeCheck(file, a, "second");
    return { status: 0, signal: null, stdout: "", stderr: "" };
  };
  const r = runChecks(file, [a], { phase: "before", runner });
  assert.deepEqual(calls, ["first"]);
  assert.deepEqual(r.map((x) => x.command), ["first"]);
});

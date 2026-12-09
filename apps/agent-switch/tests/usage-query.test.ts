import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  USAGE_QUERY_FILE,
  USAGE_QUERY_REQUEST_ID,
  controlQueryUsage,
  parseUsageQueryOutput,
  runUsageQuery,
  usageQueryDeps,
  usageQueryRequest,
} from "../src/usage-query.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The recorded resets lie in the past by now; an answer with a passed reset is never served from the cache.
const FIXTURE = JSON.parse(
  fs.readFileSync(path.resolve(HERE, "../../tests/fixtures/claude-get-usage-2.1.316.json"), "utf8").replace(/"2026-11-2\d(T[^"]*)"/g, '"2099-01-01$1"'),
);
const answerLine = (payload: unknown, id = USAGE_QUERY_REQUEST_ID, subtype = "success") =>
  JSON.stringify({ type: "control_response", response: { subtype, request_id: id, response: payload } });

/** A stand-in for Claude Code: a node script that logs how it was started and
 *  answers (or not) the one control request, as the mode file says. Never a
 *  real Claude Code. */
function stub(mode: string): { dir: string; calls: () => Array<{ argv: string[]; configDir: string | null; stdin: string; env: Record<string, string | null>; cwd: string; pid: number }>; setMode: (m: string) => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-uq-"));
  const modeFile = path.join(dir, "mode");
  const logFile = path.join(dir, "calls.jsonl");
  const answerFile = path.join(dir, "answer.json");
  fs.writeFileSync(modeFile, mode);
  fs.writeFileSync(answerFile, answerLine(FIXTURE.response));
  const script = path.join(dir, "claude-stub.mjs");
  fs.writeFileSync(
    script,
    `import * as fs from "node:fs";
const [modeFile, logFile, answerFile, ...argv] = process.argv.slice(2);
const mode = fs.readFileSync(modeFile, "utf8").trim();
let buf = "";
let logged = false;
const env = Object.fromEntries(["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "DISABLE_AUTOUPDATER", "CLAUDECODE"].map((k) => [k, process.env[k] ?? null]));
const log = (stdin) => { if (logged) return; logged = true; fs.appendFileSync(logFile, JSON.stringify({ argv, configDir: process.env.CLAUDE_CONFIG_DIR ?? null, stdin, env, cwd: process.cwd(), pid: process.pid }) + "\\n"); };
if (mode === "exit") { log(""); process.exit(1); }
if (mode === "stubborn") { process.on("SIGTERM", () => {}); log(""); }
process.stdin.on("data", (d) => {
  buf += d;
  const nl = buf.indexOf("\\n");
  if (nl < 0) return;
  const line = buf.slice(0, nl);
  log(line);
  if (mode === "hang" || mode === "stubborn") return;
  if (mode === "late-error") {
    const cache = process.env.CLAUDE_CONFIG_DIR + "/../usage-query.json";
    fs.writeFileSync(cache, JSON.stringify({ v: 1, at: new Date(Date.now() + 1000).toISOString(), snapshot: { windows: [{ key: "five_hour", label: "5h", utilization: 55, resetsAt: null }], routines: null, capturedAt: new Date().toISOString() } }));
  }
  const out = (s) => process.stdout.write(s + "\\n");
  out(JSON.stringify({ type: "system", subtype: "init" }));
  if (mode === "garbage") out("not json at all {");
  else if (mode === "error" || mode === "late-error") out(JSON.stringify({ type: "control_response", response: { subtype: "error", request_id: JSON.parse(line).request_id, error: "unknown subtype" } }));
  else if (mode === "unavailable") out(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: JSON.parse(line).request_id, response: { rate_limits_available: false, rate_limits: null } } }));
  else out(fs.readFileSync(answerFile, "utf8"));
});
setInterval(() => {}, 1000);
`,
  );
  usageQueryDeps.command = () => ({ file: process.execPath, args: [script, modeFile, logFile, answerFile] });
  return {
    dir,
    calls: () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : []),
    setMode: (m) => fs.writeFileSync(modeFile, m),
  };
}

function profile(): { profileDir: string; configDir: string } {
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-uq-profile-"));
  const configDir = path.join(profileDir, "config");
  fs.mkdirSync(configDir);
  return { profileDir, configDir };
}

test("parseUsageQueryOutput: the 2.1.316 answer gives the session, weekly and Fable windows", () => {
  const out = `${JSON.stringify({ type: "system", subtype: "init" })}\n${answerLine(FIXTURE.response)}\n`;
  const snap = parseUsageQueryOutput(out, "2026-11-23T01:00:00.000Z");
  assert.ok(snap);
  assert.deepEqual(snap.windows.map((w) => [w.key, w.utilization]), [["five_hour", 12], ["seven_day", 4], ["weekly_fable", 0]]);
  assert.equal(snap.windows[0].resetsAt, "2099-01-01T06:09:59.524323+00:00");
  assert.equal(snap.capturedAt, "2026-11-23T01:00:00.000Z");
});

test("parseUsageQueryOutput: every answer it cannot read is absent, never an empty snapshot", () => {
  const cases: Array<[string, string]> = [
    ["no answer", JSON.stringify({ type: "system" })],
    ["garbage", "{ not json"],
    ["error answer", answerLine(FIXTURE.response, USAGE_QUERY_REQUEST_ID, "error")],
    ["someone else's answer", answerLine(FIXTURE.response, "other-id")],
    ["not available", answerLine({ rate_limits_available: false, rate_limits: FIXTURE.response.rate_limits })],
    ["no rate_limits", answerLine({ rate_limits_available: true })],
    ["a changed shape", answerLine({ rate_limits_available: true, rate_limits: { buckets: [{ pct: 3 }] } })],
    ["empty", ""],
  ];
  for (const [name, out] of cases) assert.equal(parseUsageQueryOutput(out), null, name);
});

test("usageQueryRequest: one get_usage control request line", () => {
  const line = usageQueryRequest();
  assert.ok(line.endsWith("\n"));
  assert.deepEqual(JSON.parse(line), { type: "control_request", request_id: USAGE_QUERY_REQUEST_ID, request: { subtype: "get_usage" } });
});

test("runUsageQuery: starts the profile's Claude Code in stream-json mode, sends no prompt, reads the answer", async () => {
  const s = stub("ok");
  const { configDir } = profile();
  const snap = await runUsageQuery(configDir);
  assert.equal(snap?.windows.find((w) => w.key === "five_hour")?.utilization, 12);
  const [call] = s.calls();
  assert.deepEqual(call.argv, ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose"]);
  assert.equal(call.configDir, configDir);
  assert.deepEqual(JSON.parse(call.stdin).request, { subtype: "get_usage" });
});

test("runUsageQuery: error, garbage, not available, an early exit and a missing binary are all absent", async () => {
  const { configDir } = profile();
  const before = usageQueryDeps.timeoutMs;
  usageQueryDeps.timeoutMs = 2_000; // garbage: Claude Code keeps running without an answer we can read
  try {
    for (const mode of ["error", "garbage", "unavailable", "exit"]) {
      stub(mode);
      assert.equal(await runUsageQuery(configDir), null, mode);
    }
    usageQueryDeps.command = () => ({ file: path.join(os.tmpdir(), "asw-no-such-claude-binary"), args: [] });
    assert.equal(await runUsageQuery(configDir), null, "missing binary");
  } finally {
    usageQueryDeps.timeoutMs = before;
  }
});

test("runUsageQuery: a Claude Code that never answers is stopped at the timeout", async () => {
  stub("hang");
  const { configDir } = profile();
  const before = usageQueryDeps.timeoutMs;
  usageQueryDeps.timeoutMs = 400;
  try {
    const t0 = Date.now();
    assert.equal(await runUsageQuery(configDir), null);
    assert.ok(Date.now() - t0 < 5_000, "returned near the timeout");
  } finally {
    usageQueryDeps.timeoutMs = before;
  }
});

test("controlQueryUsage: a success is served from the cache, then asked again once it ages", async () => {
  const s = stub("ok");
  const { profileDir, configDir } = profile();
  let now = Date.parse("2026-12-09T10:00:00Z");
  usageQueryDeps.now = () => now;
  try {
    const first = await controlQueryUsage(profileDir, configDir, true);
    assert.equal(first?.windows.length, 3);
    assert.equal(s.calls().length, 1);
    const file = path.join(profileDir, USAGE_QUERY_FILE);
    assert.ok(fs.existsSync(file));
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    now += 4 * 60_000;
    assert.equal((await controlQueryUsage(profileDir, configDir, true))?.capturedAt, first?.capturedAt);
    assert.equal(s.calls().length, 1, "served from the cache");
    now += 2 * 60_000;
    await controlQueryUsage(profileDir, configDir, true);
    assert.equal(s.calls().length, 2, "asked again after five minutes");
  } finally {
    usageQueryDeps.now = Date.now;
  }
});

test("controlQueryUsage: a failure holds off a new start for thirty minutes", async () => {
  const s = stub("error");
  const { profileDir, configDir } = profile();
  let now = Date.parse("2026-12-09T10:00:00Z");
  usageQueryDeps.now = () => now;
  try {
    assert.equal(await controlQueryUsage(profileDir, configDir, true), null);
    s.setMode("ok");
    now += 29 * 60_000;
    assert.equal(await controlQueryUsage(profileDir, configDir, true), null);
    assert.equal(s.calls().length, 1, "no second start inside the hold-off");
    now += 2 * 60_000;
    assert.equal((await controlQueryUsage(profileDir, configDir, true))?.windows.length, 3);
    assert.equal(s.calls().length, 2);
  } finally {
    usageQueryDeps.now = Date.now;
  }
});

test("controlQueryUsage: without leave to start, only a fresh cached answer is served", async () => {
  const s = stub("ok");
  const { profileDir, configDir } = profile();
  assert.equal(await controlQueryUsage(profileDir, configDir, false), null);
  assert.equal(s.calls().length, 0, "never starts Claude Code");
  await controlQueryUsage(profileDir, configDir, true);
  assert.equal((await controlQueryUsage(profileDir, configDir, false))?.windows.length, 3);
  assert.equal(s.calls().length, 1);
});

test("controlQueryUsage: a damaged cache file reads as no answer", async () => {
  stub("ok");
  const { profileDir, configDir } = profile();
  fs.writeFileSync(path.join(profileDir, USAGE_QUERY_FILE), "{ broken");
  assert.equal(await controlQueryUsage(profileDir, configDir, false), null);
});

test("controlQueryUsage: two reads at once start Claude Code once", async () => {
  const s = stub("ok");
  const { profileDir, configDir } = profile();
  const [a, b] = await Promise.all([controlQueryUsage(profileDir, configDir, true), controlQueryUsage(profileDir, configDir, true)]);
  assert.ok(a && b);
  assert.equal(s.calls().length, 1);
});

test("runUsageQuery: Claude Code runs on the profile's own login, in a neutral folder", async () => {
  const s = stub("ok");
  const { configDir } = profile();
  const saved = { ...process.env };
  Object.assign(process.env, { CLAUDE_CODE_OAUTH_TOKEN: "other-account", ANTHROPIC_API_KEY: "k", ANTHROPIC_AUTH_TOKEN: "t", ANTHROPIC_BASE_URL: "http://elsewhere.invalid", CLAUDECODE: "1" });
  try {
    await runUsageQuery(configDir);
  } finally {
    for (const k of ["CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "CLAUDECODE"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  const [call] = s.calls();
  assert.deepEqual(call.env, { CLAUDE_CODE_OAUTH_TOKEN: null, ANTHROPIC_API_KEY: null, ANTHROPIC_AUTH_TOKEN: null, ANTHROPIC_BASE_URL: null, DISABLE_AUTOUPDATER: "1", CLAUDECODE: null });
  assert.equal(fs.realpathSync.native(call.cwd), fs.realpathSync.native(os.tmpdir()), "never the folder the command was run in");
  assert.equal(call.configDir, configDir);
});

test("runUsageQuery: a Claude Code that ignores the stop request is ended anyway", async () => {
  const s = stub("stubborn");
  const { configDir } = profile();
  const before = usageQueryDeps.timeoutMs;
  // Long enough for the stub to start and record its pid first: a Windows process start alone can take that long.
  usageQueryDeps.timeoutMs = process.platform === "win32" ? 3_000 : 400;
  try {
    assert.equal(await runUsageQuery(configDir), null);
  } finally {
    usageQueryDeps.timeoutMs = before;
  }
  const { pid } = s.calls()[0];
  const alive = () => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const until = Date.now() + 8_000;
  while (alive() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  assert.equal(alive(), false);
});

test("controlQueryUsage: a cached answer whose window has reset is asked again", async () => {
  const s = stub("ok");
  const { profileDir, configDir } = profile();
  const now = Date.now();
  fs.writeFileSync(
    path.join(profileDir, USAGE_QUERY_FILE),
    JSON.stringify({ v: 1, at: new Date(now - 60_000).toISOString(), snapshot: { windows: [{ key: "five_hour", label: "5h", utilization: 100, resetsAt: new Date(now - 1_000).toISOString() }], routines: null, capturedAt: new Date(now - 60_000).toISOString() } }),
  );
  assert.equal(await controlQueryUsage(profileDir, configDir, false), null, "not served after its reset");
  assert.equal((await controlQueryUsage(profileDir, configDir, true))?.windows.find((w) => w.key === "five_hour")?.utilization, 12);
  assert.equal(s.calls().length, 1);
});

test("controlQueryUsage: a failure never replaces an answer another process wrote meanwhile", async () => {
  stub("late-error");
  const { profileDir, configDir } = profile();
  assert.equal(await controlQueryUsage(profileDir, configDir, true), null);
  const kept = JSON.parse(fs.readFileSync(path.join(profileDir, USAGE_QUERY_FILE), "utf8"));
  assert.equal(kept.snapshot?.windows[0].utilization, 55);
});

test("controlQueryUsage: a profile folder removed meanwhile is not created again", async () => {
  stub("ok");
  const { profileDir, configDir } = profile();
  fs.rmSync(profileDir, { recursive: true, force: true });
  await controlQueryUsage(profileDir, configDir, true);
  assert.equal(fs.existsSync(profileDir), false);
});

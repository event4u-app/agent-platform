// The credential is read ONLY when the statusline and the control query are
// both absent. A stand-in answers the control query; no test starts a real
// Claude Code.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-uso-"));
process.env.AGENT_SWITCH_HOME = HOME;
const { claudeSnapshot } = await import("../src/commands/shared.js");
const { cmdStatus } = await import("../src/commands/usage.js");
const { snapshotFor } = await import("../src/daemon.js");
const { markInstalled, writeStatuslineSnapshot } = await import("../src/statusline.js");
const { USAGE_QUERY_FILE, usageQueryDeps } = await import("../src/usage-query.js");

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = JSON.parse(fs.readFileSync(path.resolve(HERE, "../../tests/fixtures/claude-get-usage-2.1.316.json"), "utf8"));
const NOW = Date.now();
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const ahead = (ms: number) => new Date(NOW + ms).toISOString();
const win = (key: string, utilization: number) => ({ key, label: key, utilization, resetsAt: ahead(3_600_000) });

function seedProfile(name: string): string {
  const dir = path.join(HOME, "claude", name);
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "config", ".credentials.json"),
    JSON.stringify({ claudeAiOauth: { accessToken: "test-token-not-real", expiresAt: NOW + 24 * 3_600_000 } }),
  );
  markInstalled(dir, "/opt/bin/agent-switch __statusline");
  return dir;
}

/** The stand-in Claude Code: answers `get_usage` with the 2.1.316 fixture, or with an error. */
function stubClaude(answer: "ok" | "error"): () => number {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-uso-stub-"));
  const log = path.join(dir, "calls");
  const reply = answer === "ok"
    ? { type: "control_response", response: { subtype: "success", request_id: "@ID@", response: FIXTURE.response } }
    : { type: "control_response", response: { subtype: "error", request_id: "@ID@", error: "unsupported" } };
  const script = path.join(dir, "claude-stub.mjs");
  fs.writeFileSync(
    script,
    `import * as fs from "node:fs";
const reply = ${JSON.stringify(JSON.stringify(reply))};
fs.appendFileSync(${JSON.stringify(log)}, "x");
process.stdin.on("data", (d) => {
  const id = JSON.parse(String(d).split("\\n")[0]).request_id;
  process.stdout.write(reply.replace("@ID@", id) + "\\n");
});
setInterval(() => {}, 1000);
`,
  );
  usageQueryDeps.command = () => ({ file: process.execPath, args: [script] });
  return () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").length : 0);
}

const nodeFs = createRequire(import.meta.url)("node:fs");

/** Counts reads of a profile's stored login and usage requests while `run` runs. */
async function watched<T>(run: () => Promise<T>): Promise<{ result: T; credentialReads: number; usageRequests: number }> {
  const realRead = nodeFs.readFileSync;
  const realFetch = globalThis.fetch;
  let credentialReads = 0;
  let usageRequests = 0;
  nodeFs.readFileSync = function (p: unknown, ...rest: unknown[]) {
    if (String(p).endsWith(".credentials.json")) credentialReads++;
    return realRead.call(this, p, ...rest);
  };
  syncBuiltinESMExports();
  globalThis.fetch = (async (url: string | URL) => {
    if (String(url).endsWith("/api/oauth/usage")) usageRequests++;
    const body = String(url).endsWith("/api/oauth/usage") ? { five_hour: { utilization: 77, resets_at: ahead(3_600_000) } } : {};
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    return { result: await run(), credentialReads, usageRequests };
  } finally {
    nodeFs.readFileSync = realRead;
    syncBuiltinESMExports();
    globalThis.fetch = realFetch;
  }
}

async function statusJson(name: string): Promise<any> {
  const out: string[] = [];
  const log = console.log;
  console.log = (s: unknown) => out.push(String(s));
  try {
    await cmdStatus("claude", name, true);
  } finally {
    console.log = log;
  }
  return JSON.parse(out.join("\n"));
}

const staleStatusline = (dir: string) =>
  writeStatuslineSnapshot(dir, { windows: [win("five_hour", 33), win("seven_day", 8)], routines: null, capturedAt: ago(20 * 60_000), source: "statusline" }, "2.1.316");

test("status --json: a fresh control-query answer serves usage without reading the login", async () => {
  const dir = seedProfile("q-cached");
  staleStatusline(dir);
  const started = stubClaude("ok");
  fs.writeFileSync(
    path.join(dir, USAGE_QUERY_FILE),
    JSON.stringify({ v: 1, at: new Date().toISOString(), snapshot: { windows: [win("five_hour", 12), win("seven_day", 4), win("weekly_fable", 0)], routines: null, capturedAt: new Date().toISOString() } }),
  );
  const w = await watched(() => statusJson("q-cached"));
  assert.equal(w.credentialReads, 0);
  assert.equal(w.usageRequests, 0);
  assert.equal(started(), 0, "status --json never starts Claude Code");
  assert.equal(w.result.usage.windows.find((x: any) => x.key === "weekly_fable")?.utilization, 0);
});

test("status --json: a fresh statusline sample serves usage without reading the login", async () => {
  const dir = seedProfile("sl-fresh");
  writeStatuslineSnapshot(dir, { windows: [win("five_hour", 12), win("seven_day", 4)], routines: null, capturedAt: ago(30_000), source: "statusline" }, "2.1.316");
  const w = await watched(() => statusJson("sl-fresh"));
  assert.equal(w.credentialReads, 0);
  assert.equal(w.usageRequests, 0);
});

test("status --json: with the statusline stale and no control-query answer, the login is read and polled once", async () => {
  const dir = seedProfile("both-absent");
  staleStatusline(dir);
  const started = stubClaude("ok");
  const w = await watched(() => statusJson("both-absent"));
  assert.ok(w.credentialReads >= 1);
  assert.equal(w.usageRequests, 1);
  assert.equal(started(), 0, "status --json never starts Claude Code");
  assert.equal(w.result.usage.windows.find((x: any) => x.key === "five_hour")?.utilization, 77);
});

test("daemon tick: the control query answers, so the login is never read", async () => {
  const dir = seedProfile("d-query");
  staleStatusline(dir);
  const started = stubClaude("ok");
  const w = await watched(() => snapshotFor("claude", "d-query", () => {}));
  assert.equal(w.credentialReads, 0);
  assert.equal(w.usageRequests, 0);
  assert.equal(started(), 1);
  assert.equal(w.result.snapshot?.windows.find((x) => x.key === "weekly_fable")?.utilization, 0);
});

test("daemon tick: the control query fails, so the token poll is the last fallback", async () => {
  const dir = seedProfile("d-fallback");
  staleStatusline(dir);
  const started = stubClaude("error");
  const w = await watched(() => snapshotFor("claude", "d-fallback", () => {}));
  assert.equal(started(), 1);
  assert.ok(w.credentialReads >= 1);
  assert.equal(w.usageRequests, 1);
  assert.equal(w.result.snapshot?.windows.find((x) => x.key === "five_hour")?.utilization, 77);
});

test("claudeSnapshot: with leave to start (plain `status`), the query runs instead of the token poll", async () => {
  const dir = seedProfile("text");
  staleStatusline(dir);
  const started = stubClaude("ok");
  const w = await watched(() => claudeSnapshot("text", true));
  assert.equal(started(), 1);
  assert.equal(w.credentialReads, 0);
  assert.equal(w.usageRequests, 0);
  assert.equal(w.result?.windows.find((x) => x.key === "five_hour")?.utilization, 12);
});

test("plain status: without a readable login, a fresh control-query answer is still shown", async () => {
  const dir = path.join(HOME, "claude", "no-login");
  fs.mkdirSync(path.join(dir, "config"), { recursive: true });
  const started = stubClaude("ok");
  fs.writeFileSync(
    path.join(dir, USAGE_QUERY_FILE),
    JSON.stringify({ v: 1, at: new Date().toISOString(), snapshot: { windows: [win("five_hour", 37), win("seven_day", 4)], routines: null, capturedAt: new Date().toISOString() } }),
  );
  const out: string[] = [];
  const log = console.log;
  console.log = (s: unknown) => out.push(String(s));
  try {
    await cmdStatus("claude", "no-login", false);
  } finally {
    console.log = log;
  }
  const text = out.join("\n");
  assert.match(text, /37/);
  assert.match(text, /credential not readable|signed out/);
  assert.equal(started(), 0, "served from the cached answer");
});

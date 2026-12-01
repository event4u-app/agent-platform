// Only a session that is doing something counts: a turn running, or work still
// running under one that ended. A session waiting for the user spends nothing until
// they act, and a live but idle process (hours or days since its last turn) is not
// one the limit protection or the switch dialog acts on (owner, 2026-12-01).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-active-"));
process.env.AGENT_SWITCH_HOME = home;
const { activeSessionsHere } = await import("../src/sessions.js");
const { configDir } = await import("../src/profiles.js");

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
let pidSeq = 0;

/** A live session: the registry file is named after a running pid (this test's own and its parent's). */
function session(cfg: string, id: string, status: string | null, transcriptAgeMs: number, statusAgeMs = transcriptAgeMs): void {
  const pid = [process.pid, process.ppid][pidSeq++ % 2]!;
  fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
  fs.writeFileSync(path.join(cfg, "sessions", `${pid}.json`), JSON.stringify({ sessionId: id, ...(status ? { status, statusUpdatedAt: NOW - statusAgeMs } : {}) }));
  const dir = path.join(cfg, "projects", "-dev-x");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, "{}\n");
  const t = (NOW - transcriptAgeMs) / 1000;
  fs.utimesSync(file, t, t);
}

function profile(name: string): string {
  const cfg = configDir("claude", name);
  fs.mkdirSync(cfg, { recursive: true });
  return cfg;
}

test("a turn running (busy) counts as active; a prompt waiting on the user does not — it spends nothing until they act", () => {
  const busy = profile("busy");
  session(busy, "aaaaaaaa-0000-4000-8000-000000000001", "busy", 30_000);
  assert.equal(activeSessionsHere(busy, NOW).length, 1);
  const asks = profile("asks");
  session(asks, "aaaaaaaa-0000-4000-8000-000000000002", "waiting", 5 * 60_000);
  assert.equal(activeSessionsHere(asks, NOW).length, 0);
  // Waiting on the user while a workflow it started still runs: that work spends the account.
  const folder = path.join(asks, "projects", "-dev-x", "aaaaaaaa-0000-4000-8000-000000000002", "workflows");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, "wf_cccccccc-ccc.json"), JSON.stringify({ runId: "wf_cccccccc-ccc", script: "" }));
  assert.equal(activeSessionsHere(asks, NOW).length, 1);
});

test("idle (turn ended), shell (only a background shell) and a long-silent session do not count", () => {
  const idle = profile("idle");
  session(idle, "aaaaaaaa-0000-4000-8000-000000000003", "idle", 60_000);
  assert.equal(activeSessionsHere(idle, NOW).length, 0, "idle a minute ago");
  const shell = profile("shell");
  session(shell, "aaaaaaaa-0000-4000-8000-000000000004", "shell", 3 * 60_000);
  assert.equal(activeSessionsHere(shell, NOW).length, 0, "a background shell waits for nothing");
  const old = profile("old");
  session(old, "aaaaaaaa-0000-4000-8000-000000000005", null, 6 * 86_400_000);
  assert.equal(activeSessionsHere(old, NOW).length, 0, "no word from the host and silent for six days");
});

test("without a word from the host, a transcript written moments ago is a turn running", () => {
  const fresh = profile("fresh");
  session(fresh, "aaaaaaaa-0000-4000-8000-000000000006", null, 5_000);
  assert.equal(activeSessionsHere(fresh, NOW).length, 1);
});

test("no live process, nothing active", () => {
  assert.equal(activeSessionsHere(profile("empty"), NOW).length, 0);
});

test("an ended turn under which a workflow or a subagent still works counts as active (it spends the account)", () => {
  const wf = profile("workflow");
  const id = "aaaaaaaa-0000-4000-8000-000000000007";
  session(wf, id, "shell", 20 * 60_000);
  const folder = path.join(wf, "projects", "-dev-x", id);
  fs.mkdirSync(path.join(folder, "workflows"), { recursive: true });
  fs.writeFileSync(path.join(folder, "workflows", "wf_aaaaaaaa-aaa.json"), JSON.stringify({ runId: "wf_aaaaaaaa-aaa", status: "completed", script: "" }));
  assert.equal(activeSessionsHere(wf, NOW).length, 0, "a finished workflow is no work");
  fs.writeFileSync(path.join(folder, "workflows", "wf_bbbbbbbb-bbb.json"), JSON.stringify({ runId: "wf_bbbbbbbb-bbb", script: "" }));
  assert.equal(activeSessionsHere(wf, NOW).length, 1, "a workflow without an end runs while its session does");

  const sub = profile("subagent");
  const sid = "aaaaaaaa-0000-4000-8000-000000000008";
  session(sub, sid, "idle", 30 * 60_000);
  const agents = path.join(sub, "projects", "-dev-x", sid, "subagents");
  fs.mkdirSync(agents, { recursive: true });
  const log = path.join(agents, "agent-x.jsonl");
  fs.writeFileSync(log, "{}\n");
  const at = (ms: number) => fs.utimesSync(log, (NOW - ms) / 1000, (NOW - ms) / 1000);
  at(2 * 60_000);
  assert.equal(activeSessionsHere(sub, NOW).length, 1, "a subagent wrote two minutes ago");
  at(3 * 3_600_000);
  assert.equal(activeSessionsHere(sub, NOW).length, 0, "a subagent silent for hours is done");
});

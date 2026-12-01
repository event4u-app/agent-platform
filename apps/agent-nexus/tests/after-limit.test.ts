// Carrying on after a limit (owner, 2026-12-01): once an account is free again,
// the sessions its limit stopped go on — unless they are gone or already working.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-after-limit-"));
process.env.AGENT_SWITCH_HOME = home;
const A = await import("../src/after-limit.js");
const G = await import("../src/guard.js");
const { configDir } = await import("../src/profiles.js");
const { resumeAfterReset, freeAgainMessage } = await import("../src/daemon.js");

const NOW = Date.parse("2026-12-01T17:00:00.000Z");
const ev = (sessionId: string, error: string, at: number) => ({ event: "StopFailure", sessionId, error, at: new Date(at).toISOString() });

test("candidates: the sessions the brake told to pause, and those Claude ended on rate_limit in this window", () => {
  const guard = { account: "w", window: "5h", pct: 98, threshold: 98, since: "", told: { a: { at: "", tools: 0 } } };
  const events = [ev("b", "rate_limit", NOW - 3_600_000), ev("c", "authentication_failed", NOW - 60_000), ev("d", "rate_limit", NOW - 10 * 3_600_000), ev("a", "rate_limit", NOW - 60_000)];
  assert.deepEqual(A.resumeCandidates(guard, events, NOW - 6 * 3_600_000).sort(), ["a", "b"]);
  assert.deepEqual(A.resumeCandidates(null, [], NOW), []);
});

test("one session: gone or already working is left alone; hosted is typed into; otherwise the app gets a request", () => {
  const typed: string[] = [];
  const queued: string[] = [];
  const act = (hosted: boolean) => ({
    type: (k: string) => {
      if (!hosted) throw new Error("not hosted");
      typed.push(k);
    },
    queue: (k: string) => void queued.push(k),
  });
  assert.equal(A.resumeOne("claude/w/1", { live: false, working: false }, act(true)), "gone");
  assert.equal(A.resumeOne("claude/w/2", { live: true, working: true }, act(true)), "working", "Claude resumed it itself");
  assert.equal(A.resumeOne("claude/w/3", { live: true, working: false }, act(true)), "typed");
  assert.equal(A.resumeOne("claude/w/4", { live: true, working: false }, act(false)), "queued");
  assert.deepEqual([typed, queued], [["claude/w/3"], ["claude/w/4"]]);
});

test("requests: the app takes each once, within ten minutes; stale or foreign ones are dropped", () => {
  const root = fs.mkdtempSync(path.join(home, "req-"));
  A.queueResume("claude/w/s1", A.RESUME_TEXT, NOW, root);
  A.queueResume("claude/w/old", A.RESUME_TEXT, NOW - A.RESUME_PICKUP_MS - 1, root);
  assert.equal(A.queueResume("../../etc", "x", NOW, root), null);
  const taken = A.takeResumes(NOW, root);
  assert.deepEqual(taken.map((r) => [r.key, r.text]), [["claude/w/s1", A.RESUME_TEXT]]);
  assert.deepEqual(A.takeResumes(NOW, root), [], "each once; the stale one is gone too");
});

test("resumeAfterReset: a stopped, live, idle session the app may hold gets a request; a working one does not; the notice says so", () => {
  const name = "MathiasB";
  const cfg = configDir("claude", name);
  fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
  const live = (pid: number, id: string, status: string) => {
    fs.writeFileSync(path.join(cfg, "sessions", `${pid}.json`), JSON.stringify({ sessionId: id, status, statusUpdatedAt: NOW - 60_000 }));
    const dir = path.join(cfg, "projects", "-dev-x");
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, `${id}.jsonl`);
    fs.writeFileSync(f, "{}\n");
    fs.utimesSync(f, (NOW - 60_000) / 1000, (NOW - 60_000) / 1000);
  };
  live(process.pid, "aaaaaaaa-0000-4000-8000-00000000000a", "idle");
  live(process.ppid, "aaaaaaaa-0000-4000-8000-00000000000b", "busy");
  G.syncGuard(cfg, { account: name, window: "5h", pct: 98, threshold: 98, resetsAt: new Date(NOW + 3_600_000).toISOString() }, NOW - 3_600_000);
  for (const id of ["aaaaaaaa-0000-4000-8000-00000000000a", "aaaaaaaa-0000-4000-8000-00000000000b", "aaaaaaaa-0000-4000-8000-00000000000c"]) G.guardHook(cfg, { hook_event_name: "PostToolUse", session_id: id }, NOW - 3_600_000);
  const c = resumeAfterReset(name, NOW);
  assert.deepEqual(c, { gone: 1, working: 1, typed: 0, queued: 1 });
  assert.deepEqual(A.takeResumes(NOW).map((r) => r.key), [`claude/${name}/aaaaaaaa-0000-4000-8000-00000000000a`]);
  assert.match(freeAgainMessage(`claude/${name}`, c), /free again — its limit has reset\. 1 session carries on in the app's chat, or waits for one message in your own terminal\./);
  assert.equal(freeAgainMessage(`claude/${name}`, { gone: 0, working: 2, typed: 0, queued: 0 }), `claude/${name} is free again — its limit has reset.`);
});

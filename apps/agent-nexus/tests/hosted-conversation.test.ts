// A hosted window stays reachable through every part of its conversation (road-to-a-window-that-keeps-
// its-conversation fix round #8, #13b): a clear in the hosted terminal, or in a chat on a parked window,
// leaves the window registered under the earlier part. Fakes only: no tmux, no agent, no real state.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { HostedSession } from "../src/host/tmux-host.js";
import type { ViewDeps } from "../src/commands/view.js";
import type { ClearedEdge } from "../src/vendor/agent-core/index.js";

const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-hosted-conv-")));
process.env.AGENT_SWITCH_HOME = HOME;
const { restoreAfterChat, toChat, toTerminal, ViewRefused } = await import("../src/commands/view.js");
const { compactTarget } = await import("../src/commands/sessions.js");

const A = "claude/work/aaaa1111-0000-4000-8000-000000000001";
const B = "claude/work/bbbb2222-0000-4000-8000-000000000002";
const edges: ClearedEdge[] = [{ child: B, parent: A }];
const partsOf = (key: string) => (key === A || key === B ? [A, B] : [key]);

function fakeHost(rows: HostedSession[]) {
  const log: string[] = [];
  const host: ViewDeps["host"] = {
    list: () => rows.map((r) => ({ ...r, alive: true })),
    park: (key, argv) => {
      log.push(`park ${key} ${argv.join(" ")}`);
      const r = rows.find((x) => x.key === key)!;
      r.parked = true;
      return r;
    },
    respawn: (key, o) => {
      log.push(`respawn ${key} ${(o.args ?? []).join(" ")}`);
      return rows.find((x) => x.key === key)!;
    },
    unparked: (key) => {
      delete rows.find((x) => x.key === key)!.parked;
    },
  };
  return { host, log };
}
const hostedA = (over: Partial<HostedSession> = {}): HostedSession => ({ key: A, provider: "claude", account: "work", sessionId: A.split("/")[2], window: "@1", cwd: "/w", startedAt: "t", ...over });
const deps = (host: ViewDeps["host"], over: Partial<ViewDeps> = {}): ViewDeps => ({ host, turnRunning: () => false, writer: () => null, bin: (p) => p, configDir: (p, a) => `/cfg/${p}/${a}`, parked: (k) => ["notice", k], hasConversation: () => true, partsOf, ...over });

test("#8 the chat cleared A → B on a parked window: its end finds the window under A and resumes B there", () => {
  const rows = [hostedA({ parked: true })];
  const { host, log } = fakeHost(rows);
  assert.equal(restoreAfterChat(B, deps(host), "app bridge:1"), A);
  assert.deepEqual(log, [`respawn ${A} --resume ${B.split("/")[2]}`], "the terminal goes on in the session that runs now");
  assert.equal(rows[0].parked, undefined);
});

test("#8 the newest part with a conversation is resumed; none yet: the window's own id starts again", () => {
  const rows = [hostedA({ parked: true })];
  const { host, log } = fakeHost(rows);
  toTerminal(deps(host, { hasConversation: (k) => k === A }), B);
  assert.deepEqual(log, [`respawn ${A} --resume ${A.split("/")[2]}`], "B has no transcript yet: A is what can be resumed");
  rows[0].parked = true;
  toTerminal(deps(host, { hasConversation: () => false }), B);
  assert.equal(log[1], `respawn ${A} `);
});

test("#8 a chat holding B keeps the terminal out, asked by either part; the switch to chat finds the window too", () => {
  const rows = [hostedA({ parked: true })];
  const { host } = fakeHost(rows);
  const writer = (k: string) => (k === B ? "app bridge:7" : null);
  assert.throws(() => toTerminal(deps(host, { writer }), A), ViewRefused);
  assert.throws(() => toTerminal(deps(host, { writer }), B), ViewRefused);
  assert.equal(restoreAfterChat(A, deps(host, { writer }), "app bridge:9"), null, "another bridge holds the conversation");
  assert.equal(restoreAfterChat(A, deps(host, { writer }), "app bridge:7"), A, "the bridge holding it restores its own window");
  const s = toChat(deps(host), B);
  assert.equal(s.key, A);
  assert.equal(rows[0].parked, true);
});

test("#8/#13b compact: any part names the hosted window; the guard reads the tip; the key is checked before any file is named", () => {
  const read: string[] = [];
  const readEdges = (p: string, a: string) => (read.push(`${p}/${a}`), edges);
  assert.deepEqual(compactTarget(A, readEdges, (k) => (k === A ? "@1" : null)), { key: B, window: A });
  assert.deepEqual(compactTarget(B, readEdges, (k) => (k === A ? "@1" : null)), { key: B, window: A });
  assert.deepEqual(compactTarget(B, readEdges, () => null), { key: B, window: null }, "no hosted part: the caller refuses, as before");
  read.length = 0;
  for (const bad of ["claude/..\\..\\evil/aaaa1111-0000-4000-8000-000000000001", "claude/../aaaa1111-0000-4000-8000-000000000001", "claude/./aaaa1111", "claude/a/b/aaaa1111", "gemini/work/aaaa1111", "claude/work/../../x", "claude/work/new"]) {
    const r = compactTarget(bad, readEdges, () => "@1");
    assert.ok("error" in r, bad);
  }
  assert.deepEqual(read, [], "no event file was named for a bad key");
});

test("#8 a chat on B is kept out while A's hosted window runs the program (its terminal cleared into B)", async () => {
  const { terminalHolds } = await import("../src/commands/bridge.js");
  const rows = [{ key: A, alive: true }];
  assert.equal(terminalHolds(B, rows, [A, B]), true);
  assert.equal(terminalHolds(B, [{ key: A, alive: true, parked: true }], [A, B]), false, "parked for the chat: free");
  assert.equal(terminalHolds(B, rows), false, "without the conversation only its own key counts");
});

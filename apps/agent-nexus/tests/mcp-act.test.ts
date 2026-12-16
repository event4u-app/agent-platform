// Phase 8 of road-to-one-session-behind-every-door: acting over MCP. Tier 2 acts
// on the server's own children and the caller's own session (8.1), tier 3 only
// inside the registered scope (8.2), every MCP turn is labelled `mcp` (8.3),
// and `nexus_act` reaches a fixed table that holds no never-class verb (8.4).
// Every child is a fake: no test starts an agent.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { createMcpHandler, type McpDeps, type Rpc } from "../src/link/mcp.js";
import { RequestStore } from "../src/link/requests.js";
import type { Door, Tier } from "../src/link/door.js";
import { ACT_RUNNING_MAX, WAIT_MAX_MS, type ActChild, type ActRunner } from "../src/link/act.js";
import type { DoorResult } from "../src/commands/send.js";
import { deliver } from "../src/commands/send.js";
import { claudeTurn, codexTurn } from "../src/headless.js";
import type { ReadSession } from "../src/link/read.js";

const T0 = Date.parse("2026-12-07T12:00:00Z");
const real = (p: string) => fs.realpathSync.native(p);
const tmp = (pre: string) => real(fs.mkdtempSync(path.join(os.tmpdir(), pre)));

/** A folder the server runs in, a project inside it, a folder outside, and a link inside that points outside. */
function folders() {
  const home = tmp("nx-act-home-");
  const outside = tmp("nx-act-out-");
  const proj = path.join(home, "proj");
  fs.mkdirSync(proj);
  const link = path.join(home, "link");
  fs.symlinkSync(outside, link, process.platform === "win32" ? "junction" : "dir");
  return { home, outside, proj, link, starts: path.join(tmp("nx-act-state-"), "mcp", "starts.json") };
}

type Fake = {
  runner: ActRunner;
  headless: { argv: string[]; cwd: string; stdin: string; env: Record<string, string> }[];
  verbs: string[][];
  delivered: { key: string; text: string }[];
  children: { finish: (code: number | null, stdout: string) => void; killed: boolean; thens: number }[];
};

/** `killExits: false`: a kill signals the child but it has not exited yet (finish ends it). */
function fake(opt: { killExits?: boolean; verb?: (argv: string[]) => { status: number | null; stdout: string; stderr: string } } = {}): Fake {
  const f: Fake = { headless: [], verbs: [], delivered: [], children: [], runner: undefined as unknown as ActRunner };
  f.runner = {
    headless(argv, o): ActChild {
      f.headless.push({ argv, ...o });
      let finish!: (code: number | null, stdout: string) => void;
      const done = new Promise<{ code: number | null; stdout: string }>((r) => (finish = (code, stdout) => r({ code, stdout })));
      const c = { finish, killed: false, thens: 0 };
      // Counts every listener attached to the child's end, so a pile-up of waiters shows.
      const then = done.then.bind(done);
      (done as any).then = (...a: Parameters<typeof then>) => {
        c.thens++;
        return then(...a);
      };
      f.children.push(c);
      return {
        done,
        kill: () => {
          c.killed = true;
          if (opt.killExits !== false) finish(null, "");
        },
      };
    },
    verb: async (argv) => {
      f.verbs.push(argv);
      return opt.verb ? opt.verb(argv) : { status: 0, stdout: "", stderr: "" };
    },
    deliver: async (key, text): Promise<DoorResult> => {
      f.delivered.push({ key, text });
      return { v: 1, op: "send", key, via: "chat", status: "queued", reason: "waiting for the chat to decide", input: { mode: "mcp", seen: false } };
    },
  };
  return f;
}

const printResult = (key: string, answer: string, status = "done") =>
  JSON.stringify({ v: 1, op: "print", provider: "claude", account: "work", key, status, answer, denied: status === "denied" ? [{ tool: "Bash", summary: "rm -rf /tmp/x" }] : [], reason: status === "done" ? null : "denied without a window to ask in: Bash", code: null, durationMs: 1, costUsd: null });

interface Setup {
  door?: Partial<Door>;
  cap?: () => Tier | null;
  me?: { account: string | null; session: string | null };
  sessions?: ReadSession[];
  f?: Fake;
  dirs?: ReturnType<typeof folders>;
  now?: () => number;
  /** The host registry: a hosted session's folder. */
  hosted?: (key: string) => { cwd: string | null } | null;
}

function server(s: Setup = {}) {
  const dirs = s.dirs ?? folders();
  const f = s.f ?? fake();
  const door: Door = { tier: 2, groups: ["act"], readOnly: false, scope: null, ...s.door };
  const sessions = s.sessions ?? [];
  const deps: McpDeps = {
    version: "9.9.9",
    now: s.now ?? (() => T0),
    enabled: () => true,
    status: () => ({}),
    limits: () => ({ v: 1, at: new Date(T0).toISOString(), accounts: [] }),
    whoami: () => ({ ...(s.me ?? { account: "claude/work", session: "claude/work/mine0001" }), source: "test" }),
    store: () => new RequestStore(tmp("nx-act-req-"), () => T0),
    request: () => {
      throw new Error("unused");
    },
    decide: () => {
      throw new Error("unused");
    },
    door,
    cap: s.cap ?? (() => null),
    read: {
      sessions: () => sessions,
      session: (ref) => sessions.find((x) => x.key === ref) ?? null,
      needs: () => [],
      history: () => ({ events: [] }),
    },
    act: { runner: f.runner, home: dirs.home, startsFile: dirs.starts, ...(s.hosted ? { hosted: s.hosted } : {}) } as McpDeps["act"],
  };
  const h = createMcpHandler(deps);
  let id = 0;
  const call = async (name: string, args: Record<string, unknown> = {}) => (await h({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } } as Rpc)) as any;
  const list = async (): Promise<string[]> => ((await h({ jsonrpc: "2.0", id: ++id, method: "tools/list" } as Rpc)) as any).result.tools.map((t: { name: string }) => t.name).sort();
  return { h, call, list, f, dirs };
}

const ok = (a: any) => {
  assert.equal(a.result?.isError, false, a.result?.content?.[0]?.text ?? JSON.stringify(a));
  return a.result.structuredContent;
};
const refused = (a: any, re?: RegExp) => {
  assert.ok(a.error || a.result?.isError === true, `expected a refusal, got ${JSON.stringify(a)}`);
  if (re) assert.match(a.error?.message ?? a.result.content[0].text, re);
};

const ACTING = ["session_start", "session_send", "session_wait", "session_stop", "session_interrupt", "nexus_act"];
const tick = () => new Promise((r) => setImmediate(r));

test("8.1 a start answers with a handle within 2 s, runs one headless turn labelled mcp, in default mode", async () => {
  const s = server();
  const t = Date.now();
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "list the files", idempotency_key: "k-1" }));
  assert.ok(Date.now() - t < 2000);
  assert.match(a.handle, /^[0-9a-f]{16}$/);
  assert.equal(a.start, "accepted");
  assert.equal(a.session, null);
  assert.equal(s.f.headless.length, 1);
  const run = s.f.headless[0];
  assert.deepEqual(run.argv.slice(0, 3), ["run", "-p", "-"]);
  assert.ok(run.argv.includes("--output-format") && run.argv.includes("json"));
  assert.ok(!run.argv.some((x) => /permission|mode|dangerous|model|effort|force/.test(x)), `no mode or flag reaches the start: ${run.argv.join(" ")}`);
  assert.equal(run.stdin, "list the files", "the prompt goes on stdin, never into argv");
  assert.ok(!run.argv.includes("list the files"));
  assert.equal(run.cwd, s.dirs.proj);
  assert.equal(run.env.AGENT_NEXUS_TURN_INPUT, "mcp", "8.3: the turn is labelled mcp");
  assert.ok(run.argv.includes("work") && run.argv.includes("--provider"), "tier 2 runs on the caller's own account");
});

test("8.1 the same key starts once; a replay answers its first start; another server gets no handle", async () => {
  const dirs = folders();
  const s = server({ dirs });
  const first = ok(await s.call("session_start", { cwd: dirs.proj, prompt: "go", idempotency_key: "same" }));
  const again = ok(await s.call("session_start", { cwd: dirs.proj, prompt: "go again", idempotency_key: "same" }));
  assert.equal(s.f.headless.length, 1, "the same key starts once");
  assert.equal(again.handle, first.handle);
  s.f.children[0].finish(0, printResult("claude/work/child001", "three files") + "\n");
  await tick();
  const w = ok(await s.call("session_wait", { handle: first.handle, timeout_ms: 0 }));
  assert.equal(w.start, "started");
  assert.equal(w.session, "claude/work/child001");
  assert.equal(w.turn, "done");
  assert.deepEqual(w.result.answer, { foreign: true, source: "session:claude/work/child001", text: "three files", truncated: false });

  // A new server (a restart) with the same store: the key answers, no second start, no ownership.
  const t = server({ dirs });
  const replay = ok(await t.call("session_start", { cwd: dirs.proj, prompt: "go", idempotency_key: "same" }));
  assert.equal(t.f.headless.length, 0);
  assert.equal(replay.start, "started");
  assert.equal(replay.session, "claude/work/child001");
  assert.equal(replay.handle, null);
  refused(await t.call("session_wait", { handle: first.handle }), /not started by this server/);

  // An unsettled start seen from another server is unknown, never started again.
  ok(await s.call("session_start", { cwd: dirs.proj, prompt: "slow", idempotency_key: "pending" }));
  const lost = ok(await t.call("session_start", { cwd: dirs.proj, prompt: "slow", idempotency_key: "pending" }));
  assert.equal(lost.start, "unknown");
  assert.equal(t.f.headless.length, 0);

  // Another client with the same key does not collide.
  const store = JSON.parse(fs.readFileSync(dirs.starts, "utf8"));
  assert.ok(!JSON.stringify(store).includes("same") && !JSON.stringify(store).includes("go"), "never the key or the prompt");
});

test("8.1 tiers 0, 1, read-only and a lowered cap refuse every acting tool", async () => {
  for (const door of [{ tier: 0 as Tier }, { tier: 1 as Tier }, { readOnly: true }, { tier: 3 as Tier, readOnly: true }]) {
    const s = server({ door });
    assert.deepEqual((await s.list()).filter((n) => ACTING.includes(n)), [], JSON.stringify(door));
    for (const name of ACTING) refused(await s.call(name, { cwd: s.dirs.proj, prompt: "x", idempotency_key: "k", handle: "0000000000000000", session: "claude/work/mine0001", text: "x", name: "session_pin" }), /tier|read-only/);
  }
  let cap: Tier | null = null;
  const s = server({ cap: () => cap });
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "c1" }));
  cap = 1;
  for (const name of ACTING) refused(await s.call(name, { cwd: s.dirs.proj, prompt: "x", idempotency_key: "c2", handle: a.handle, text: "x", name: "session_compact", arguments: { session: "claude/work/mine0001" } }), /cap/);
  assert.equal(s.f.headless.length, 1);
  assert.equal(s.f.children[0].killed, false, "a refused stop kills nothing");
});

test("8.1 the cap is read again before a wait answers", async () => {
  let cap: Tier | null = null;
  const s = server({ cap: () => cap });
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "w" }));
  const pending = s.call("session_wait", { handle: a.handle, timeout_ms: 200 });
  cap = 0;
  refused(await pending, /cap/);
});

test("8.1 a session this server did not start is refused at tier 2", async () => {
  const other = server();
  const theirs = ok(await other.call("session_start", { cwd: other.dirs.proj, prompt: "x", idempotency_key: "o" }));
  const s = server({ sessions: [{ key: "claude/work/zzzz9999", provider: "claude", account: "work", cwd: null, title: null, lastActiveMs: T0, live: true }] });
  for (const [name, args] of [
    ["session_wait", { handle: theirs.handle }],
    ["session_stop", { handle: theirs.handle }],
    ["session_send", { handle: theirs.handle, text: "hi" }],
    ["session_wait", { handle: "ffffffffffffffff" }],
  ] as const)
    refused(await s.call(name, args), /not started by this server/);
  refused(await s.call("session_send", { session: "claude/work/zzzz9999", text: "hi" }), /tier 3/);
  refused(await s.call("session_stop", { session: "claude/work/zzzz9999" }), /tier 3/);
  refused(await s.call("nexus_act", { name: "session_compact", arguments: { session: "claude/work/zzzz9999" } }), /tier 3/);
  // Outside the server's own folder, or on another account, is tier 3 too.
  refused(await s.call("session_start", { cwd: s.dirs.outside, prompt: "x", idempotency_key: "a" }), /tier 3/);
  refused(await s.call("session_start", { cwd: s.dirs.proj, account: "claude/home", prompt: "x", idempotency_key: "b" }), /tier 3/);
  refused(await s.call("session_start", { cwd: s.dirs.link, prompt: "x", idempotency_key: "c" }), /tier 3/);
  assert.equal(s.f.headless.length, 0);
  assert.equal(s.f.delivered.length, 0);
  assert.equal(s.f.verbs.length, 0);
  assert.equal(other.f.children[0].killed, false);
});

test("8.1 own children: send gives a finished child its next turn, stop ends a running one, own session gets the chat inbox", async () => {
  const dirs = folders();
  const s = server({ dirs, sessions: [{ key: "claude/work/child002", provider: "claude", account: "work", cwd: dirs.proj, title: null, lastActiveMs: T0, live: false }] });
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "own" }));
  refused(await s.call("session_send", { handle: a.handle, text: "more" }), /still running/);
  s.f.children[0].finish(0, printResult("claude/work/child002", "ok"));
  await tick();
  const sent = ok(await s.call("session_send", { handle: a.handle, text: "more" }));
  assert.equal(sent.turn, "running");
  const resume = s.f.headless[1];
  assert.deepEqual(resume.argv.slice(0, 3), ["run", "-p", "-"]);
  assert.ok(resume.argv.includes("-r") && resume.argv.includes("claude/work/child002"));
  assert.equal(resume.stdin, "more");
  assert.equal(resume.env.AGENT_NEXUS_TURN_INPUT, "mcp");
  const stop = ok(await s.call("session_stop", { handle: a.handle }));
  assert.equal(stop.turn, "stopped");
  assert.equal(s.f.children[1].killed, true);
  // The caller's own session: through its chat, labelled mcp.
  const me = ok(await s.call("session_send", { session: "claude/work/mine0001", text: "note to self" }));
  assert.deepEqual(s.f.delivered, [{ key: "claude/work/mine0001", text: "note to self" }]);
  assert.deepEqual(me.input, { mode: "mcp", seen: false });
  // Own hosted session ends through host end.
  ok(await s.call("session_stop", { session: "claude/work/mine0001" }));
  assert.deepEqual(s.f.verbs, [["host", "end", "claude/work/mine0001", "--yes"]]);
});

test("8.1 wait is bounded and marks the answer foreign; starts are bounded", async () => {
  const s = server();
  refused(await s.call("session_wait", { handle: "0000000000000000", timeout_ms: WAIT_MAX_MS + 1 }), /timeout_ms/);
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "b0" }));
  const t = Date.now();
  const w = ok(await s.call("session_wait", { handle: a.handle, timeout_ms: 30 }));
  assert.ok(Date.now() - t < 1000);
  assert.equal(w.turn, "running");
  assert.equal(w.result, null);
  for (let i = 1; i < ACT_RUNNING_MAX; i++) ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: `b${i}` }));
  refused(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "one-too-many" }), /running/);
  s.f.children[0].finish(4, printResult("claude/work/child003", "the answer ".repeat(900), "denied"));
  await tick();
  const d = ok(await s.call("session_wait", { handle: a.handle }));
  assert.equal(d.turn, "denied");
  assert.equal(d.result.answer.foreign, true);
  assert.equal(d.result.answer.truncated, true);
  assert.equal(d.result.denied[0].tool, "Bash");
  assert.equal(d.result.denied[0].summary.foreign, true);
  refused(await s.call("session_start", { cwd: s.dirs.proj, prompt: "\u001b[2Jrm", idempotency_key: "ctl" }), /control/);
  refused(await s.call("session_start", { cwd: s.dirs.proj, prompt: "y".repeat(4001), idempotency_key: "long" }), /too long/);
  refused(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x" }), /idempotency_key/);
});

test("8.2 tier 3 acts only inside the registered scope; a link out of it is outside; no scope refuses", async () => {
  const dirs = folders();
  const sessions: ReadSession[] = [
    { key: "claude/home/in000001", provider: "claude", account: "home", cwd: dirs.proj, title: null, lastActiveMs: T0, live: true },
    { key: "claude/home/out00001", provider: "claude", account: "home", cwd: dirs.outside, title: null, lastActiveMs: T0, live: true },
    { key: "claude/home/lnk00001", provider: "claude", account: "home", cwd: path.join(dirs.link, "sub"), title: null, lastActiveMs: T0, live: true },
  ];
  const s = server({ dirs, sessions, door: { tier: 3, scope: dirs.home } });
  refused(await s.call("session_start", { cwd: dirs.link, prompt: "x", idempotency_key: "l" }), /scope/);
  refused(await s.call("session_start", { cwd: dirs.outside, prompt: "x", idempotency_key: "o" }), /scope/);
  refused(await s.call("session_send", { session: "claude/home/out00001", text: "x" }), /scope/);
  refused(await s.call("session_send", { session: "claude/home/lnk00001", text: "x" }), /scope/);
  refused(await s.call("session_stop", { session: "claude/home/lnk00001" }), /scope/);
  refused(await s.call("nexus_act", { name: "session_pin", arguments: { session: "claude/home/out00001" } }), /scope/);
  assert.equal(s.f.headless.length + s.f.delivered.length + s.f.verbs.length, 0);
  ok(await s.call("session_start", { cwd: dirs.proj, account: "claude/home", prompt: "x", idempotency_key: "in" }));
  ok(await s.call("session_send", { session: "claude/home/in000001", text: "x" }));
  ok(await s.call("nexus_act", { name: "session_pin", arguments: { session: "claude/home/in000001" } }));
  assert.deepEqual(s.f.verbs, [["sessions", "pin", "claude/home/in000001"]]);
  if (process.platform === "win32") {
    const upper = dirs.proj.toUpperCase();
    if (fs.existsSync(upper)) ok(await s.call("session_start", { cwd: upper, account: "claude/home", prompt: "x", idempotency_key: "case" }));
  }

  const loose = server({ dirs, sessions, door: { tier: 3, scope: null } });
  refused(await loose.call("session_start", { cwd: dirs.outside, prompt: "x", idempotency_key: "n" }), /--scope/);
  refused(await loose.call("session_send", { session: "claude/home/in000001", text: "x" }), /--scope/);
  refused(await loose.call("nexus_act", { name: "session_pin", arguments: { session: "claude/home/in000001" } }), /--scope/);
  assert.equal(loose.f.headless.length + loose.f.delivered.length + loose.f.verbs.length, 0);
});

const NEVER = [
  "approval_answer", "account_add", "account_remove", "product_uninstall", "mail_send", "remote_set", "tier_set", "ship_act", "proposal_decide",
  "answer", "needs_allow", "needs_deny", "needs_accept", "mcp_cap", "session_answer", "session_rm", "sessions_purge", "diff_discard", "pr_create", "session_takeover", "login", "uninstall",
];
const variants = (n: string) => [n, n.toUpperCase(), ` ${n}`, `${n} `, n.replace("_", "-"), `${n}\u0000`, n[0].toUpperCase() + n.slice(1)];

test("8.4 no never-class verb is reachable through nexus_act or by name at any tier", async () => {
  const dirs = folders();
  const sessions: ReadSession[] = [{ key: "claude/work/mine0001", provider: "claude", account: "work", cwd: dirs.proj, title: null, lastActiveMs: T0, live: true }];
  for (const tier of [0, 1, 2, 3] as Tier[]) {
    const s = server({ dirs, sessions, door: { tier, scope: dirs.home, groups: ["link", "sessions", "catalog", "act"] } });
    for (const n of NEVER)
      for (const v of variants(n)) {
        refused(await s.call(v, { session: "claude/work/mine0001", id: "x", decision: "allow" }));
        refused(await s.call("nexus_act", { name: v, arguments: { session: "claude/work/mine0001" } }));
        refused(await s.call("nexus_read", { name: v, arguments: {} }));
      }
    for (const v of variants("session_pin").slice(1)) refused(await s.call("nexus_act", { name: v, arguments: { session: "claude/work/mine0001" } }));
    assert.equal(s.f.verbs.length + s.f.headless.length + s.f.delivered.length, 0, `tier ${tier}`);
    assert.ok(!(await s.list()).some((n) => NEVER.includes(n)));
  }
});

test("8.4 nexus_act: tier 2 compacts the caller's own session; the table is fixed; no tool takes an approval", async () => {
  const s = server();
  ok(await s.call("nexus_act", { name: "session_compact", arguments: { session: "claude/work/mine0001" } }));
  assert.deepEqual(s.f.verbs, [["compact", "claude/work/mine0001"]]);
  refused(await s.call("nexus_act", { name: "session_compact", arguments: { session: "--clear" } }));
  assert.equal(s.f.verbs.length, 1, "a flag never reaches the verb's argv");
  refused(await s.call("nexus_act", { name: "session_pin", arguments: { session: "claude/work/mine0001" } }), /tier 3/);
  const all = server({ door: { tier: 3, groups: ["act"] } });
  const tools = ((await all.h({ jsonrpc: "2.0", id: 1, method: "tools/list" } as Rpc)) as any).result.tools as { name: string; inputSchema: any; annotations: any }[];
  assert.deepEqual(tools.map((t) => t.name).sort(), [...ACTING].sort());
  for (const t of tools) {
    const props = Object.keys(t.inputSchema.properties ?? {});
    assert.ok(!props.some((p) => /decision|approval|allow|deny|mode|permission|tier|cap/.test(p)), `${t.name} takes ${props.join(",")}`);
    assert.equal(t.annotations.openWorldHint, false);
  }
  assert.equal(tools.find((t) => t.name === "nexus_act")!.annotations.destructiveHint, true, "the strongest verb's annotations");
  assert.equal(tools.find((t) => t.name === "session_wait")!.annotations.readOnlyHint, true);
});

test("8.3 MCP text carries the mcp label end to end; a hosted terminal is refused on the label-only route", async () => {
  const MCP = { mode: "mcp" as const, seen: false };
  const turn = claudeTurn({ account: "work", sessionId: "s1", input: MCP }).start("hello");
  assert.deepEqual((turn[1] as any).event.input, MCP);
  assert.deepEqual((codexTurn({ account: "work", input: MCP }).start("hello")[1] as any).event.input, MCP);
  assert.deepEqual((claudeTurn({ account: "work", sessionId: "s1" }).start("hello")[1] as any).event.input, { mode: "remote", seen: false }, "run -p unchanged");

  const hosted = await deliver("claude/work/host0001", "type me", { source: "mcp", mode: "mcp", labelOnly: true, wait: false, facts: { chat: false, hosted: true } });
  assert.equal(hosted.status, "refused");
  assert.equal(hosted.code, "not_offered");
  assert.match(hosted.reason, /label/);
  const chat = await deliver("claude/work/chat0001", "inbox me", { source: "mcp", mode: "mcp", labelOnly: true, wait: false, facts: { chat: true, hosted: false } });
  assert.equal(chat.status, "queued");
  assert.deepEqual(chat.input, MCP);
});

test("budget: act is served beside at most one other group, so tools/list stays inside its byte budget", async () => {
  const { parseDoor } = await import("../src/link/door.js");
  assert.deepEqual(parseDoor({ groups: "link,act" }).groups, ["link", "act"]);
  assert.deepEqual(parseDoor({ groups: "act" }).groups, ["act"]);
  assert.throws(() => parseDoor({ groups: "link,sessions,act" }), /act is served beside at most one other group/);
  assert.throws(() => parseDoor({ groups: "link,sessions,catalog,act" }), /act is served beside at most one other group/);
  assert.deepEqual(parseDoor({ groups: "link,sessions,catalog" }).groups, ["link", "sessions", "catalog"]);
});

// Review findings on the acting tools: each test below was seen red before its fix.

test("finding 1: a start folder is judged where it really is: link/.. under the server's folder that leads outside is tier 3", async () => {
  const dirs = folders();
  const sub = path.join(dirs.outside, "sub");
  fs.mkdirSync(sub);
  const deep = path.join(dirs.home, "deep");
  fs.symlinkSync(sub, deep, process.platform === "win32" ? "junction" : "dir");
  // Not normalised: `deep/..` is `outside` on disk and `home` by name.
  const tricky = `${deep}${path.sep}..`;
  const s = server({ dirs });
  if (process.platform === "win32") {
    // Windows resolves `..` by name before it follows a junction, for the check and
    // the spawn alike: `deep\..` IS the server's folder there, so the start is tier 2
    // and runs in that folder, never outside.
    ok(await s.call("session_start", { cwd: tricky, prompt: "x", idempotency_key: "dotdot" }));
    assert.equal(s.f.headless.length, 1);
    assert.equal(s.f.headless[0].cwd.toLowerCase(), fs.realpathSync.native(dirs.home).toLowerCase());
    const { inScope } = await import("../src/link/door.js");
    assert.equal(inScope(dirs.home, tricky), true);
    assert.equal(inScope(dirs.outside, tricky), false);
    return;
  }
  refused(await s.call("session_start", { cwd: tricky, prompt: "x", idempotency_key: "dotdot" }), /tier 3/);
  const scoped = server({ dirs, door: { tier: 3, scope: dirs.home } });
  refused(await scoped.call("session_start", { cwd: tricky, account: "claude/home", prompt: "x", idempotency_key: "dotdot" }), /scope/);
  assert.equal(s.f.headless.length + scoped.f.headless.length, 0, "nothing started outside");
  // The scope check every door uses judges a recorded folder the same way.
  const { inScope } = await import("../src/link/door.js");
  assert.equal(inScope(dirs.home, tricky), false);
  assert.equal(inScope(dirs.home, `${tricky}${path.sep}gone`), false, "a missing folder under it too");
});

test("finding 2: a child's next turn is refused when its session now records a folder outside, or none", async () => {
  const dirs = folders();
  const sessions: ReadSession[] = [];
  const s = server({ dirs, sessions });
  const a = ok(await s.call("session_start", { cwd: dirs.proj, prompt: "x", idempotency_key: "moved" }));
  s.f.children[0].finish(0, printResult("claude/work/moved001", "ok"));
  await tick();
  refused(await s.call("session_send", { handle: a.handle, text: "more" }), /folder/);
  sessions.push({ key: "claude/work/moved001", provider: "claude", account: "work", cwd: dirs.outside, title: null, lastActiveMs: T0, live: false });
  refused(await s.call("session_send", { handle: a.handle, text: "more" }), /outside/);
  refused(await s.call("session_send", { session: "claude/work/moved001", text: "more" }), /outside/);
  assert.equal(s.f.headless.length, 1, "no resume ran outside");
  sessions[0]!.cwd = dirs.proj;
  ok(await s.call("session_send", { handle: a.handle, text: "more" }));
  assert.equal(s.f.headless.length, 2);
});

test("finding 3a: a stopped child keeps its running slot until it has exited", async () => {
  const s = server({ f: fake({ killExits: false }) });
  const handles: string[] = [];
  for (let i = 0; i < ACT_RUNNING_MAX; i++) handles.push(ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: `slot${i}` })).handle);
  ok(await s.call("session_stop", { handle: handles[0] }));
  assert.equal(s.f.children[0].killed, true);
  refused(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "slot-next" }), /running/);
  s.f.children[0].finish(null, "");
  await tick();
  const w = ok(await s.call("session_wait", { handle: handles[0], timeout_ms: 0 }));
  assert.equal(w.turn, "stopped");
  ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "slot-next" }));
});

test("finding 3b: stopping a child ends the provider process it started, not only the wrapper", async () => {
  const { spawnHeadless } = (await import("../src/link/act-runner.js")) as any as { spawnHeadless: (file: string, argv: string[], o: { cwd: string; stdin: string; env: Record<string, string> }) => ActChild };
  const work = tmp("nx-act-tree-");
  const wrapper = path.join(work, "wrapper.cjs");
  const pidFile = path.join(work, "grandchild.pid");
  fs.writeFileSync(
    wrapper,
    [
      "const { spawn } = require('node:child_process');",
      "const fs = require('node:fs');",
      "const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'ignore', 'inherit'] });",
      "fs.writeFileSync(process.env.NX_TEST_GRANDCHILD, String(g.pid));",
      "setInterval(() => {}, 1000);",
    ].join("\n"),
  );
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const child = spawnHeadless(wrapper, [], { cwd: work, stdin: "", env: { NX_TEST_GRANDCHILD: pidFile } });
  let grand = 0;
  try {
    for (let i = 0; i < 200 && !grand; i++) {
      await new Promise((r) => setTimeout(r, 25));
      if (fs.existsSync(pidFile)) grand = Number(fs.readFileSync(pidFile, "utf8").trim()) || 0;
    }
    assert.ok(grand > 0, "the fake provider started");
    assert.ok(alive(grand));
    child.kill();
    const ended = await Promise.race([child.done.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 8000))]);
    assert.equal(ended, true, "the child is reported ended once its tree is gone");
    let gone = false;
    for (let i = 0; i < 100 && !gone; i++) {
      gone = !alive(grand);
      if (!gone) await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(gone, true, "the provider process is not left running");
  } finally {
    if (grand && alive(grand)) process.kill(grand, "SIGKILL");
  }
});

test("finding 4: a key replayed under another registration answers unknown without the session", async () => {
  const dirs = folders();
  const a = server({ dirs });
  ok(await a.call("session_start", { cwd: dirs.proj, prompt: "go", idempotency_key: "reg" }));
  a.f.children[0].finish(0, printResult("claude/work/reg00001", "ok"));
  await tick();
  const b = server({ dirs, door: { tier: 3, scope: dirs.home } });
  const r = ok(await b.call("session_start", { cwd: dirs.proj, prompt: "go", idempotency_key: "reg" }));
  assert.equal(r.start, "unknown");
  assert.equal(r.session, null, "another registration learns no session key");
  assert.equal(r.handle, null);
  assert.equal(b.f.headless.length, 0, "and starts nothing");
  // The same registration again (a restart) still answers its first start.
  const again = server({ dirs });
  assert.equal(ok(await again.call("session_start", { cwd: dirs.proj, prompt: "go", idempotency_key: "reg" })).session, "claude/work/reg00001");
});

test("finding 5: an unreadable start record refuses the start; a remembered key expires with the window", async () => {
  const dirs = folders();
  fs.mkdirSync(path.dirname(dirs.starts), { recursive: true });
  fs.writeFileSync(dirs.starts, "{ not json");
  const s = server({ dirs });
  refused(await s.call("session_start", { cwd: dirs.proj, prompt: "x", idempotency_key: "bad" }), /start record/);
  assert.equal(s.f.headless.length, 0, "fails closed");
  fs.writeFileSync(dirs.starts, JSON.stringify({ v: 1, starts: "nope" }));
  refused(await s.call("session_start", { cwd: dirs.proj, prompt: "x", idempotency_key: "bad" }), /start record/);
  fs.rmSync(dirs.starts);

  let t = T0;
  const m = server({ now: () => t });
  const first = ok(await m.call("session_start", { cwd: m.dirs.proj, prompt: "x", idempotency_key: "day" }));
  m.f.children[0].finish(0, printResult("claude/work/day00001", "ok"));
  await tick();
  t = T0 + 24 * 3600_000 + 1;
  const next = ok(await m.call("session_start", { cwd: m.dirs.proj, prompt: "x", idempotency_key: "day" }));
  assert.notEqual(next.handle, first.handle, "a day later the key is new again");
  assert.equal(m.f.headless.length, 2);
});

test("finding 6: the run's JSON result carries the turn's label, and a wait passes it on", async () => {
  const MCP = { mode: "mcp" as const, seen: false };
  assert.deepEqual((claudeTurn({ account: "work", sessionId: "s1", input: MCP }).result(0) as any).input, MCP);
  assert.deepEqual((codexTurn({ account: "work", input: MCP }).result(0) as any).input, MCP);
  assert.deepEqual((claudeTurn({ account: "work", sessionId: "s1" }).result(0) as any).input, { mode: "remote", seen: false });
  const s = server();
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "lbl" }));
  s.f.children[0].finish(0, JSON.stringify({ ...JSON.parse(printResult("claude/work/lbl00001", "ok")), input: MCP }));
  await tick();
  assert.deepEqual(ok(await s.call("session_wait", { handle: a.handle, timeout_ms: 0 })).result.input, MCP);
});

test("finding 7: stop and compact judge a hosted session by the host registry's folder", async () => {
  const dirs = folders();
  const hosted: Record<string, { cwd: string | null }> = { "claude/home/host0001": { cwd: dirs.proj }, "claude/home/host0002": { cwd: dirs.outside } };
  const sessions: ReadSession[] = [{ key: "claude/home/host0002", provider: "claude", account: "home", cwd: dirs.proj, title: null, lastActiveMs: T0, live: true }];
  const s = server({ dirs, sessions, door: { tier: 3, scope: dirs.home }, hosted: (k) => hosted[k] ?? null });
  // In scope by the registry, though it has no transcript yet.
  ok(await s.call("session_stop", { session: "claude/home/host0001" }));
  ok(await s.call("nexus_act", { name: "session_pin", arguments: { session: "claude/home/host0001" } }));
  refused(await s.call("session_stop", { session: "claude/home/host0002" }), /scope/);
  assert.deepEqual(s.f.verbs, [["host", "end", "claude/home/host0001", "--yes"], ["sessions", "pin", "claude/home/host0001"]]);
});

test("finding 8: a held start-record lock answers busy at once, never blocks the server", async () => {
  const dirs = folders();
  fs.mkdirSync(`${dirs.starts}.lock`, { recursive: true });
  try {
    const s = server({ dirs });
    const t = Date.now();
    refused(await s.call("session_start", { cwd: dirs.proj, prompt: "x", idempotency_key: "busy" }), /busy/);
    assert.ok(Date.now() - t < 2000, `answered in ${Date.now() - t} ms`);
    assert.equal(s.f.headless.length, 0);
  } finally {
    fs.rmSync(`${dirs.starts}.lock`, { recursive: true, force: true });
  }
});

test("finding 9: repeated short waits on one hung child add no listener each", async () => {
  const s = server();
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "hung" }));
  const before = s.f.children[0].thens;
  for (let i = 0; i < 30; i++) ok(await s.call("session_wait", { handle: a.handle, timeout_ms: 1 }));
  assert.ok(s.f.children[0].thens - before <= 1, `${s.f.children[0].thens - before} listeners for 30 waits`);
});

/** `host interrupt --json`'s one line, as the CLI prints it. */
const interruptLine = (key: string, status: "interrupted" | "pressed" | "refused", reason: string, code?: string) =>
  `${JSON.stringify({ v: 1, op: "interrupt", key, via: status === "refused" && code === "not_offered" ? null : "host", status, reason, ...(code ? { code } : {}) })}\n`;

test("1.3 session_interrupt: tier 2 presses Esc in the caller's own session through host interrupt --json", async () => {
  const f = fake({ verb: (argv) => ({ status: 0, stdout: interruptLine(argv[2]!, "interrupted", "the turn was interrupted; the session keeps running"), stderr: "" }) });
  const s = server({ f });
  const r = ok(await s.call("session_interrupt", { session: "claude/work/mine0001" }));
  assert.deepEqual(s.f.verbs, [["host", "interrupt", "claude/work/mine0001", "--json"]]);
  assert.equal(r.op, "interrupt");
  assert.equal(r.key, "claude/work/mine0001");
  assert.equal(r.status, "interrupted");
  assert.equal(r.via, "host");
});

test("1.3 session_interrupt: another session is tier 3, refused at tier 2 and outside --scope, allowed inside it", async () => {
  const dirs = folders();
  const sessions: ReadSession[] = [
    { key: "claude/home/in000001", provider: "claude", account: "home", cwd: dirs.proj, title: null, lastActiveMs: T0, live: true },
    { key: "claude/home/out00001", provider: "claude", account: "home", cwd: dirs.outside, title: null, lastActiveMs: T0, live: true },
  ];
  const f = fake({ verb: (argv) => ({ status: 0, stdout: interruptLine(argv[2]!, "pressed", "Esc was pressed"), stderr: "" }) });
  const two = server({ dirs, sessions, f });
  refused(await two.call("session_interrupt", { session: "claude/home/in000001" }), /tier 3/);
  const noScope = server({ dirs, sessions, f, door: { tier: 3, scope: null } });
  refused(await noScope.call("session_interrupt", { session: "claude/home/in000001" }), /scope/);
  const three = server({ dirs, sessions, f, door: { tier: 3, scope: dirs.home } });
  refused(await three.call("session_interrupt", { session: "claude/home/out00001" }), /scope/);
  assert.equal(f.verbs.length, 0);
  const r = ok(await three.call("session_interrupt", { session: "claude/home/in000001" }));
  assert.equal(r.status, "pressed");
  assert.deepEqual(f.verbs, [["host", "interrupt", "claude/home/in000001", "--json"]]);
});

test("1.3 session_interrupt: a headless child's handle is refused (it has no window; session_stop ends it)", async () => {
  const s = server();
  const a = ok(await s.call("session_start", { cwd: s.dirs.proj, prompt: "x", idempotency_key: "int" }));
  refused(await s.call("session_interrupt", { handle: a.handle }), /session_stop/);
  refused(await s.call("session_interrupt", {}), /session/);
  assert.equal(s.f.verbs.length, 0);
  assert.equal(s.f.children[0].killed, false);
});

test("1.3 session_interrupt: a refused answer is a tool error naming the reason, never a JSON-RPC error", async () => {
  const f = fake({ verb: (argv) => ({ status: 1, stdout: interruptLine(argv[2]!, "refused", "claude/work/mine0001 waits for you at a permission prompt; nothing was pressed", "waiting"), stderr: "" }) });
  const s = server({ f });
  const a = await s.call("session_interrupt", { session: "claude/work/mine0001" });
  assert.equal(a.error, undefined);
  assert.equal(a.result.isError, true);
  assert.match(a.result.content[0].text, /waits for you at a permission prompt/);
  // A CLI that prints no answer line fails with its error output.
  const broken = server({ f: fake({ verb: () => ({ status: 2, stdout: "", stderr: "usage: agent-nexus host interrupt <session> [--json]" }) }) });
  const b = await broken.call("session_interrupt", { session: "claude/work/mine0001" });
  assert.equal(b.result.isError, true);
  assert.match(b.result.content[0].text, /usage/);
});

test("1.3 session_interrupt: its annotations say it keeps the session and may be repeated", async () => {
  const all = server({ door: { tier: 3, groups: ["act"] } });
  const tools = ((await all.h({ jsonrpc: "2.0", id: 1, method: "tools/list" } as Rpc)) as any).result.tools as { name: string; annotations: any }[];
  const t = tools.find((x) => x.name === "session_interrupt")!;
  assert.deepEqual(
    { r: t.annotations.readOnlyHint, d: t.annotations.destructiveHint, i: t.annotations.idempotentHint, o: t.annotations.openWorldHint },
    { r: false, d: false, i: true, o: false },
  );
});

// The SSH door (road-to-a-voice-that-stops-when-you-do Phase 6, owner answer
// OQ-V1 / OQ-V4 of 2026-12-09): one key per door, a forced command, scopes per
// method, read from remote.json on every request; remote starts only into
// registered projects, with production, unknown and elevated each behind its own
// switch, default off. One negative test per threat in the threat model of
// docs/contracts/remote.md. No real agent runs: the runner is a fake that plays `run -p`.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { countsAsOwner } from "../src/approvals.js";
import { bridgeApplier, drainInbox, type BridgeSend } from "../src/bridge/inbox.js";
import { turnInputFrom } from "../src/commands/headless.js";
import { keyHash, TURN_INPUT_ENV, type PrintResult, type StartRecord } from "../src/headless.js";
import { ROOT } from "../src/profiles.js";
import type { Project } from "../src/projects.js";
import type { EnvironmentReply, EnvironmentSpawn } from "../src/environment.js";
import { addDoor, DOOR_SCOPES, doorRef, environmentReading, forcedCommand, forcedRequest, markProduction, readRemote, removeDoor, rpc, RPC_METHODS, setClips, setDoor, setRemoteControl, setSsh, setStartProject, setStartSwitch, type RemoteSettings, type RpcDeps } from "../src/remote.js";
import { addNote, clearNotes, doorSend, doorSendOnce, readNotes, remoteNotesCandidate, remoteStart, startKey, type RemoteStartDeps } from "../src/remote-door.js";
import { cmdRemote, rpcDeps, type RemoteCliDeps } from "../src/commands/remote.js";
import type { Starter } from "../src/start-mode.js";
import type { TmuxHost } from "../src/host/tmux-host.js";

const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const file = () => path.join(tmp("asw-door-"), "remote.json");
const base = tmp("asw-door-projects-");
const folder = (name: string) => {
  const p = path.join(base, name);
  fs.mkdirSync(p, { recursive: true });
  return p;
};
let ids = 0;
const project = (name: string, dir: string): Project => ({
  id: `p-${String(++ids).padStart(8, "0")}`,
  name,
  revision: 1,
  members: [{ kind: "folder", path: dir, remote: null, main: true }],
  pinned: false,
  archived: false,
  order: ids,
  createdAt: "2026-12-01T00:00:00.000Z",
  startDefaults: { tool: "claude" },
});
const WEBSITE = project("Website", folder("website"));
const DOCS = project("Docs", folder("docs"));
const SHOP = project("Shop Prod", folder("shop"));
const BILLING = project("Billing", folder("billing-live"));
const PROJECTS = [WEBSITE, DOCS, SHOP, BILLING];

interface Call {
  argv: string[];
  cwd: string;
  stdin: string;
  env: Record<string, string>;
}

/** Plays `run -p`: records the key in the start store as the real one does and prints its result line. */
function fakeRunner(startsFile: string) {
  const calls: Call[] = [];
  return {
    calls,
    headless(argv: string[], o: { cwd: string; stdin: string; env: Record<string, string> }) {
      calls.push({ argv, ...o });
      const k = argv[argv.indexOf("--idempotency-key") + 1]!;
      const rec: StartRecord = fs.existsSync(startsFile) ? JSON.parse(fs.readFileSync(startsFile, "utf8")) : { v: 1, starts: [] };
      const key = `claude/work/s-${calls.length}`;
      rec.starts.push({ hash: keyHash(k), key, status: "started", at: new Date().toISOString() });
      fs.mkdirSync(path.dirname(startsFile), { recursive: true });
      fs.writeFileSync(startsFile, JSON.stringify(rec));
      const r: PrintResult = { v: 1, op: "print", provider: "claude", account: "work", key, status: "done", answer: "ok", denied: [], reason: null, code: null, durationMs: 1, costUsd: null, input: { mode: "remote", seen: false } };
      return { done: Promise.resolve({ code: 0, stdout: `${JSON.stringify(r)}\n`, stderr: "" }) };
    },
  };
}

function startDeps(): RemoteStartDeps & { runner: ReturnType<typeof fakeRunner> } {
  const startsFile = path.join(tmp("asw-door-starts-"), "starts.json");
  return { projects: () => PROJECTS, account: () => ({ name: "work" }), startsFile, runner: fakeRunner(startsFile) };
}

/** Deps whose every effect is recorded; `start` runs the real policy with a fake runner. */
function deps(settingsFile: string) {
  const calls: string[] = [];
  const notes: { door: string; code: string; project?: string }[] = [];
  const sd = startDeps();
  const d: RpcDeps = {
    starters: () => [],
    needs: () => ({
      items: [
        { id: "aaaaaaaaaaaa", kind: "approval", subject: "claude/work/s1", who: "Secret Project Falcon", what: "wants your approval", detail: "rm -rf build", since: "2026-12-09T10:00:00.000Z", version: "ap-1", verb: "Allow" },
        { id: "bbbbbbbbbbbb", kind: "question", subject: "claude/work/s2", who: "Payroll Rewrite", what: "asks you", since: "2026-12-09T10:00:00.000Z", version: "q-1", verb: "Reply" },
        { id: "cccccccccccc", kind: "limit", subject: "claude/work", who: "work", what: "94% of 5h", since: "2026-12-09T10:00:00.000Z", version: "1", verb: "Decide" },
      ],
    }),
    answer: async (key, id, dec) => (calls.push(`answer ${key} ${id} ${dec}`), { status: "applied", reason: "ok" }),
    later: async (id) => (calls.push(`later ${id}`), { status: "applied", reason: "hidden until it changes" }),
    answerQuestion: async (key, q, option) => (calls.push(`question ${key} ${q} ${option}`), { status: "applied", reason: "answered" }),
    send: async (key, text, ctx) => (calls.push(`send ${key} ${ctx.door} ${text}`), { status: "applied", reason: "delivered" }),
    interrupt: async (key, ctx) => (calls.push(`interrupt ${key} ${ctx.door}`), key.endsWith("idle") ? { status: "refused", reason: "no turn is running" } : { status: "applied", reason: "the turn was interrupted" }),
    start: (req, ctx) => remoteStart(req, ctx, readRemote(settingsFile).start!, sd),
    note: (n) => void notes.push(n),
  };
  return { d, calls, notes, runner: sd.runner };
}

const req = (id: string | number, method: string, params?: Record<string, unknown>) => JSON.stringify(params ? { id, method, params } : { id, method });
const call = (f: string, line: string, d: RpcDeps, door?: string) => rpc(line, d, readRemote(f), door);
const code = (r: Awaited<ReturnType<typeof rpc>>) => (r.ok ? "ok" : r.error.code);
/** What a door's forced command carries: its name and its id. */
const ref = (f: string, name = "siri") => doorRef(readRemote(f).doors!.find((d) => d.name === name)!);

function doorFile(scopes: (typeof DOOR_SCOPES)[number][], titles = false, name = "siri"): string {
  const f = file();
  setSsh(true, f);
  addDoor(name, { scopes, titles }, f);
  return f;
}

// ---------- doors in remote.json ----------

test("remote.json: doors and remote starts are off and empty until set", () => {
  const s = readRemote(file());
  assert.deepEqual(s.doors, []);
  assert.deepEqual(s.start, { projects: [], productionProjects: [], production: false, unknown: false, elevated: false });
});

test("door add: a new door can only view; every other scope is named explicitly", () => {
  const f = file();
  const d = addDoor("siri", {}, f);
  assert.deepEqual({ name: d.name, scopes: d.scopes, titles: d.titles }, { name: "siri", scopes: ["view"], titles: false });
  assert.match(d.createdAt, /^\d{4}-\d\d-\d\dT/);
  assert.deepEqual(addDoor("ha", { scopes: ["view", "later", "answer"], titles: true }, f).scopes, ["view", "later", "answer"]);
  assert.throws(() => addDoor("siri", {}, f), /already/);
  assert.deepEqual(readRemote(f).doors!.map((x) => x.name), ["siri", "ha"]);
});

test("door names: no quote, space, newline, shell character, leading dash or overlong name is taken", () => {
  const f = file();
  for (const bad of ['si"ri', "si ri", "si\nri", "si'ri", "$(id)", "a;b", "-x", "", "a".repeat(33), "Siri", "../x", "si\\ri", "si`ri`"]) assert.throws(() => addDoor(bad, {}, f), /door name/, JSON.stringify(bad));
  assert.throws(() => forcedCommand({ name: 'x" ,command="sh', id: "0123456789abcdef" }), /door name/);
  assert.deepEqual(readRemote(f).doors, []);
});

test("a door name written into remote.json by hand that breaks the grammar is not a door", () => {
  const f = file();
  fs.writeFileSync(f, JSON.stringify({ ssh: true, doors: [{ name: 'x"', scopes: ["start"], titles: true, createdAt: "t" }, { name: "ok", id: "0123456789abcdef", scopes: ["view", "fly", "start"], titles: "yes", createdAt: "t" }] }));
  assert.deepEqual(readRemote(f).doors, [{ name: "ok", id: "0123456789abcdef", scopes: ["view", "start"], titles: false, createdAt: "t" }]);
});

test("the forced command: only `remote rpc --door <name>.<id>`, no pty, no forwarding, no user rc", () => {
  const f = file();
  const d = addDoor("siri", {}, f);
  assert.match(d.id, /^[0-9a-f]{16}$/);
  const line = forcedCommand(d);
  assert.equal(line, `command="agent-nexus remote rpc --door siri.${d.id}",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding,no-user-rc`);
  assert.equal((line.match(/"/g) ?? []).length, 2, "the only quotes are the ones around the command");
  assert.throws(() => forcedCommand({ name: "siri", id: 'x" ,command="sh' }), /door id/);
});

test("(a) a door removed and added again under the same name has a new id: the old key and an open connection are refused", async () => {
  const f = doorFile(["view", "send"]);
  const old = ref(f);
  const { d, calls } = deps(f);
  assert.equal(code(await call(f, req(1, "needs.summary"), d, old)), "ok");
  removeDoor("siri", f);
  addDoor("siri", { scopes: ["view", "send", "start"] }, f);
  assert.notEqual(ref(f), old);
  for (const [i, m, p] of [[2, "needs.summary", undefined], [3, "send", { session: "claude/work/s1", text: "go" }]] as const) {
    const r = await call(f, req(i, m, p), d, old);
    assert.equal(code(r), "forbidden", m);
    assert.match(!r.ok ? r.error.message : "", /door siri is not open/);
  }
  assert.equal(code(await call(f, req(4, "needs.summary"), d, "siri")), "forbidden", "a name without the id is no door");
  assert.equal(code(await call(f, req(5, "needs.summary"), d, ref(f))), "ok");
  assert.deepEqual(calls, []);
});

test("a door without its id in remote.json (written by hand) is not a door", () => {
  const f = file();
  fs.writeFileSync(f, JSON.stringify({ ssh: true, doors: [{ name: "siri", scopes: ["view"], titles: false, createdAt: "t" }, { name: "ha", id: "zz", scopes: ["view"], titles: false, createdAt: "t" }] }));
  assert.deepEqual(readRemote(f).doors, []);
});

test("a door's one-shot request: the SSH command a device asked for, when it is a JSON object; otherwise stdin carries the lines", () => {
  assert.equal(forcedRequest({ SSH_ORIGINAL_COMMAND: ' {"id":1,"method":"needs.summary"} ' }), '{"id":1,"method":"needs.summary"}');
  for (const v of [undefined, "", "agent-nexus remote rpc", "rm -rf /", "[1]"]) assert.equal(forcedRequest({ SSH_ORIGINAL_COMMAND: v }), null, String(v));
  assert.equal(forcedRequest({}), null);
});

test("door set changes scopes and titles; door rm is the way out", () => {
  const f = file();
  addDoor("siri", {}, f);
  assert.deepEqual(setDoor("siri", { scopes: ["view", "start"], titles: true }, f).scopes, ["view", "start"]);
  assert.equal(readRemote(f).doors![0]!.titles, true);
  assert.equal(setDoor("siri", { titles: false }, f).titles, false);
  assert.throws(() => setDoor("nobody", { titles: true }, f), /no door/);
  assert.equal(removeDoor("siri", f), true);
  assert.equal(removeDoor("siri", f), false);
  assert.deepEqual(readRemote(f).doors, []);
});

test("writing a switch keeps the doors and the start settings", () => {
  const f = file();
  addDoor("siri", { scopes: ["start"] }, f);
  setStartProject(WEBSITE.id, true, {}, f);
  setStartSwitch("unknown", true, f);
  setSsh(true, f);
  const s = readRemote(f);
  assert.deepEqual(s.doors!.map((d) => d.name), ["siri"]);
  assert.deepEqual(s.start!.projects, [WEBSITE.id]);
  assert.equal(s.start!.unknown, true);
});

// ---------- the method table ----------

test("the door's method table: every method names its scope; allow-once needs `approve`, deny only `answer`", () => {
  assert.deepEqual(RPC_METHODS, {
    "needs.list": "view",
    "needs.summary": "view",
    "needs.later": "later",
    "question.answer": "answer",
    "approval.deny": "answer",
    "approval.allow_once": "approve",
    send: "send",
    "session.interrupt": "interrupt",
    "session.start": "start",
    "capacity.status": "view",
    "environment.status": "view",
  });
  assert.deepEqual([...DOOR_SCOPES], ["view", "later", "answer", "approve", "interrupt", "send", "start"]);
});

// ---------- (a) a stolen door key ----------

test("(a) a door answers only its scopes; nothing outside them reaches a dependency", async () => {
  const f = doorFile(["view"]);
  const { d, calls } = deps(f);
  assert.equal(code(await call(f, req(1, "needs.summary"), d, ref(f))), "ok");
  assert.equal(code(await call(f, req(2, "needs.list"), d, ref(f))), "ok");
  for (const [m, p] of [
    ["needs.later", { id: "aaaaaaaaaaaa" }],
    ["approval.deny", { session: "claude/work/s1", approval: "ap-1" }],
    ["approval.allow_once", { session: "claude/work/s1", approval: "ap-1" }],
    ["question.answer", { session: "claude/work/s2", question: "q-1", option: 1 }],
    ["send", { session: "claude/work/s1", text: "go on" }],
    ["session.interrupt", { session: "claude/work/s1" }],
    ["session.start", { project: "Website", prompt: "fix it" }],
  ] as const) {
    const r = await call(f, req(m, m, p), d, ref(f));
    assert.equal(code(r), "forbidden", m);
    assert.match(!r.ok ? r.error.message : "", new RegExp(`"${RPC_METHODS[m]}" scope`), m);
  }
  assert.deepEqual(calls, []);
});

test("(a) allow-once needs `approve`: an `answer` door can deny, never allow", async () => {
  const f = doorFile(["answer"]);
  const { d, calls } = deps(f);
  assert.equal(code(await call(f, req(1, "approval.allow_once", { session: "claude/work/s1", approval: "ap-1" }), d, ref(f))), "forbidden");
  assert.equal(code(await call(f, req(2, "approval.deny", { session: "claude/work/s1", approval: "ap-1" }), d, ref(f))), "ok");
  assert.deepEqual(calls, ["answer claude/work/s1 ap-1 deny"]);
});

test("(a) a removed door is refused on the very next request of the same connection", async () => {
  const f = doorFile(["view", "start"]);
  const { d } = deps(f);
  const door = ref(f);
  assert.equal(code(await call(f, req(1, "needs.summary"), d, door)), "ok");
  removeDoor("siri", f);
  const r = await call(f, req(2, "needs.summary"), d, door);
  assert.equal(code(r), "forbidden");
  assert.match(!r.ok ? r.error.message : "", /door siri is not open/);
});

test("(a) a scope taken away is refused on the next request", async () => {
  const f = doorFile(["view", "send"]);
  const { d, calls } = deps(f);
  assert.equal(code(await call(f, req(1, "send", { session: "claude/work/s1", text: "a" }), d, ref(f))), "ok");
  setDoor("siri", { scopes: ["view"] }, f);
  assert.equal(code(await call(f, req(2, "send", { session: "claude/work/s1", text: "b" }), d, ref(f))), "forbidden");
  assert.deepEqual(calls, ["send claude/work/s1 siri a"]);
});

test("(a) `remote ssh off` closes every door too", async () => {
  const f = doorFile(["view"]);
  const { d } = deps(f);
  setSsh(false, f);
  assert.equal(code(await call(f, req(1, "needs.summary"), d, ref(f))), "off");
});

test("plain `remote rpc` (the owner's own login, no door) keeps today's three methods; send and start need a door", async () => {
  const f = file();
  setSsh(true, f);
  const { d, calls } = deps(f);
  assert.equal(code(await call(f, req(1, "needs.list"), d)), "ok");
  assert.equal(code(await call(f, req(2, "approval.deny", { session: "claude/work/s1", approval: "ap-1" }), d)), "ok");
  assert.equal(code(await call(f, req(3, "approval.allow_once", { session: "claude/work/s1", approval: "ap-1" }), d)), "ok");
  for (const [m, p] of [
    ["send", { session: "claude/work/s1", text: "go" }],
    ["session.start", { project: "Website", prompt: "fix it" }],
    ["needs.summary", undefined],
    ["needs.later", { id: "aaaaaaaaaaaa" }],
    ["question.answer", { session: "claude/work/s2", question: "q-1", option: 1 }],
  ] as const) {
    const r = await call(f, req(m, m, p), d);
    assert.equal(code(r), "forbidden", m);
    assert.match(!r.ok ? r.error.message : "", /needs a door/, m);
  }
  assert.deepEqual(calls, ["answer claude/work/s1 ap-1 deny", "answer claude/work/s1 ap-1 allow"]);
});

test("an unknown method answers not_implemented, through a door too", async () => {
  const f = doorFile([...DOOR_SCOPES]);
  const { d, calls } = deps(f);
  for (const m of ["session.end", "settings.set", "session.set_mode", "approval.allow_always", "__proto__", "constructor", "door.add"]) assert.equal(code(await call(f, req(m, m), d, ref(f))), "not_implemented", m);
  assert.deepEqual(calls, []);
});

// ---------- (b) agent output as caller ----------

test("(b) inside an agent session `remote rpc` is refused for every method, with or without a door", async () => {
  const f = doorFile([...DOOR_SCOPES]);
  const { d, calls, runner } = deps(f);
  const agent: RpcDeps = { ...d, starters: () => [{ kind: "session", key: "claude/work/s9" }] };
  for (const door of [ref(f), undefined]) {
    for (const [m, p] of [
      ["needs.list", undefined],
      ["environment.status", undefined],
      ["approval.allow_once", { session: "claude/work/s1", approval: "ap-1" }],
      ["send", { session: "claude/work/s1", text: "go" }],
      ["session.start", { project: "Website", prompt: "fix it" }],
    ] as const) {
      const r = await call(f, req(m, m, p), agent, door);
      assert.equal(code(r), "forbidden", `${m} via ${door}`);
      assert.match(!r.ok ? r.error.message : "", /agent output is never a remote caller/);
    }
  }
  assert.deepEqual(calls, []);
  assert.equal(runner.calls.length, 0);
});

test("(b) where the process table cannot be read, every method that acts is refused, with or without a door; viewing still answers", async () => {
  const f = doorFile([...DOOR_SCOPES]);
  setStartProject(WEBSITE.id, true, {}, f);
  const { d, calls, runner } = deps(f);
  const blind: RpcDeps = { ...d, starters: () => null };
  for (const door of [ref(f), undefined]) {
    assert.equal(code(await call(f, req(1, "needs.list"), blind, door)), "ok", `needs.list via ${door}`);
    if (door) assert.equal(code(await call(f, req(1, "needs.summary"), blind, door)), "ok");
    assert.equal(code(await call(f, req(1, "environment.status"), { ...blind, environments: () => ENV_REPLY }, door)), "ok", `environment.status via ${door}`);
    for (const [m, p] of [
      ["approval.allow_once", { session: "claude/work/s1", approval: "ap-1" }],
      ["approval.deny", { session: "claude/work/s1", approval: "ap-1" }],
      ["question.answer", { session: "claude/work/s2", question: "q-1", option: 1 }],
      ["needs.later", { id: "aaaaaaaaaaaa" }],
      ["send", { session: "claude/work/s1", text: "go" }],
      ["session.start", { project: "Website", prompt: "fix it" }],
    ] as const) {
      if (!door && m !== "approval.allow_once" && m !== "approval.deny") continue;
      const r = await call(f, req(m, m, p), blind, door);
      assert.equal(code(r), "forbidden", `${m} via ${door}`);
      assert.match(!r.ok ? r.error.message : "", /process table/, m);
    }
  }
  assert.deepEqual(calls, []);
  assert.equal(runner.calls.length, 0);
});

// ---------- (d) injection and malformed requests ----------

test("(d) malformed requests are bad_request: unknown fields, wrong types, control characters, a 64 KiB line", async () => {
  const f = doorFile([...DOOR_SCOPES]);
  setStartProject(WEBSITE.id, true, {}, f);
  const { d, calls, runner } = deps(f);
  const lines = [
    "{not json",
    "[1,2]",
    "null",
    JSON.stringify({ id: 1, method: "needs.summary", extra: true }),
    JSON.stringify({ id: { x: 1 }, method: "needs.summary" }),
    JSON.stringify({ id: 'a"b', method: "needs.summary" }),
    JSON.stringify({ id: "a\nb", method: "needs.summary" }),
    req(1, "needs.summary", { titles: true }),
    req(1, "needs.later", { id: "../../x" }),
    req(1, "send", { session: "claude/work/s1", text: "go", mode: "typed" }),
    req(1, "send", { session: "claude/work/s1", text: "go", seen: true }),
    req(1, "send", { session: 'claude/work/s1"', text: "go" }),
    req(1, "send", { session: "claude/work/s1", text: "" }),
    req(1, "send", { session: "claude/work/s1", text: "a\u0000b" }),
    req(1, "question.answer", { session: "claude/work/s2", question: "q-1", option: 0 }),
    req(1, "question.answer", { session: "claude/work/s2", question: "q-1", option: 1.5 }),
    req(1, "question.answer", { session: "claude/work/s2", question: "q-1", option: "1" }),
    req(1, "session.start", { project: "Website", prompt: "x", cwd: "/" }),
    req(1, "session.start", { project: "Website", prompt: "x", account: "other" }),
    req(1, "session.start", { project: "Web\nsite", prompt: "x" }),
    req(1, "session.start", { project: "Website" }),
    req(1, "session.start", { project: "Website", prompt: "x", mode: "godmode" }),
    req(1, "approval.allow_once", { session: "claude/work/s1", approval: "ap-1", always: true }),
    JSON.stringify({ id: 1, method: "needs.summary", pad: "x".repeat(64 * 1024) }),
  ];
  for (const l of lines) assert.equal(code(await call(f, l, d, ref(f))), "bad_request", l.slice(0, 80));
  assert.deepEqual(calls, []);
  assert.equal(runner.calls.length, 0);
});

// ---------- (e) needs over a door ----------

test("(e) needs.summary is numbers only unless the door has titles", async () => {
  const f = doorFile(["view"]);
  const { d } = deps(f);
  const r = await call(f, req(1, "needs.summary"), d, ref(f));
  assert.ok(r.ok);
  assert.deepEqual(r.ok && r.result, { total: 3, kinds: { approval: 1, question: 1, limit: 1 } });
  const text = JSON.stringify(r);
  for (const leak of ["Secret Project Falcon", "Payroll Rewrite", "rm -rf", "94%"]) assert.ok(!text.includes(leak), leak);
  setDoor("siri", { titles: true }, f);
  const t = await call(f, req(2, "needs.summary"), d, ref(f));
  assert.deepEqual(t.ok && (t.result as { titles: unknown }).titles, [
    { kind: "approval", title: "Secret Project Falcon" },
    { kind: "question", title: "Payroll Rewrite" },
    { kind: "limit", title: "work" },
  ]);
});

test("(e) needs.list over a door without titles carries ids and kinds, no title, detail or text", async () => {
  const f = doorFile(["view"]);
  const { d } = deps(f);
  const r = await call(f, req(1, "needs.list"), d, ref(f));
  const text = JSON.stringify(r);
  for (const leak of ["Secret Project Falcon", "Payroll Rewrite", "rm -rf", "94%", "wants your approval"]) assert.ok(!text.includes(leak), leak);
  assert.deepEqual(r.ok && (r.result as { items: unknown[] }).items[0], { id: "aaaaaaaaaaaa", kind: "approval", session: "claude/work/s1", ref: "ap-1", since: "2026-12-09T10:00:00.000Z" });
});

test("needs.later hides one item by its id; question.answer is bound to a question id and an option number", async () => {
  const f = doorFile(["later", "answer"]);
  const { d, calls } = deps(f);
  assert.equal(code(await call(f, req(1, "needs.later", { id: "aaaaaaaaaaaa" }), d, ref(f))), "ok");
  assert.equal(code(await call(f, req(2, "question.answer", { session: "claude/work/s2", question: "q-1", option: 2 }), d, ref(f))), "ok");
  assert.deepEqual(calls, ["later aaaaaaaaaaaa", "question claude/work/s2 q-1 2"]);
});

test("question.answer through the shipped handler is refused with its sentence: a question's option is chosen in its chat", async () => {
  const f = doorFile(["answer"]);
  const r = await call(f, req(1, "question.answer", { session: "claude/work/s2", question: "q-1", option: 2 }), { ...rpcDeps, starters: () => [] }, ref(f));
  assert.equal(code(r), "rejected");
  assert.match(!r.ok ? r.error.message : "", /a question's options are chosen in its chat; from outside it can only be skipped \(approval\.deny with its id\)/);
});

// ---------- (f) a remote turn ----------

const SEND_KEY = "claude/work/0b6f1c2e-1111-4222-8333-944455556601";

test("(f) send through a door reaches a chat as a remote turn, never seen, never the owner's words", async () => {
  const sent: BridgeSend[] = [];
  const apply = bridgeApplier(() => [], (c) => sent.push(c), () => false);
  const tick = setInterval(() => drainInbox(ROOT, SEND_KEY, apply), 20);
  let r;
  try {
    r = await doorSend(SEND_KEY, "run the tests", "siri", { facts: { chat: true, hosted: false }, waitMs: 5_000 });
  } finally {
    clearInterval(tick);
  }
  assert.equal(r.status, "applied");
  assert.equal(sent.length, 1);
  const s = sent[0]!;
  assert.equal(s.cmd, "send");
  if (s.cmd !== "send") return;
  assert.deepEqual(s.input, { mode: "remote", seen: false });
  for (const cls of ["C", "R"] as const) {
    assert.equal(countsAsOwner(s.input, cls), false, cls);
    assert.equal(countsAsOwner(turnInputFrom("remote"), cls), false, `start ${cls}`);
  }
});

test("(f) send through a door to a hosted session presses no Enter", async () => {
  const calls: string[][] = [];
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      calls.push(args);
      if (args[0] === "capture-pane") return { ok: true, out: "> ", err: "" };
      if (args[0] === "display-message") return { ok: true, out: "%3 3.5", err: "" };
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  const r = await doorSend("claude/work/0b6f1c2e-1111-4222-8333-944455556602", "run the tests", "siri", { facts: { chat: false, hosted: true }, host });
  assert.equal(r.status, "applied");
  assert.match(r.reason, /without Enter/);
  assert.deepEqual(calls.filter((c) => c.some((a) => /^(Enter|C-m|C-j|KPEnter)$/.test(a)) || (c[0] === "send-keys" && c.some((a) => /[\r\n]/.test(a)))), []);
});

// ---------- remote starts ----------

test("session.start: a registered project starts once, through run -p, marked remote; the same id twice starts one session", async () => {
  const f = doorFile(["start"]);
  setStartProject(WEBSITE.id, true, {}, f);
  const { d, runner, notes } = deps(f);
  const a = await call(f, req("r-1", "session.start", { project: "website", prompt: "fix the failing test" }), d, ref(f));
  assert.equal(code(a), "ok", JSON.stringify(a));
  assert.equal(runner.calls.length, 1);
  const c = runner.calls[0]!;
  assert.deepEqual(c.argv, ["run", "-p", "-", "work", "--provider", "claude", "--cwd", path.join(base, "website"), "--idempotency-key", startKey(ref(f), "r-1"), "--output-format", "json"]);
  assert.equal(c.stdin, "fix the failing test");
  assert.deepEqual(c.env, { [TURN_INPUT_ENV]: "remote" });
  assert.deepEqual(turnInputFrom(c.env[TURN_INPUT_ENV]), { mode: "remote", seen: false });
  assert.deepEqual(a.ok && a.result, { status: "started", key: "claude/work/s-1", replay: false, project: { id: WEBSITE.id, name: "Website" }, agent: "claude", account: "work", start: "remote", seen: false });

  const b = await call(f, req("r-1", "session.start", { project: "website", prompt: "fix the failing test" }), d, ref(f));
  assert.equal(runner.calls.length, 1, "a replay starts nothing");
  assert.deepEqual(b.ok && { status: (b.result as { status: string }).status, key: (b.result as { key: string }).key, replay: (b.result as { replay: boolean }).replay }, { status: "started", key: "claude/work/s-1", replay: true });
  assert.notEqual(startKey(ref(f), "r-1"), startKey("ha.0123456789abcdef", "r-1"), "the key is the door's: another door's id never answers this one");
  removeDoor("siri", f);
  addDoor("siri", { scopes: ["start"] }, f);
  const again = await call(f, req("r-1", "session.start", { project: "website", prompt: "fix the failing test" }), d, ref(f));
  assert.equal(code(again), "ok");
  assert.equal((again.ok && (again.result as { replay: boolean }).replay) as boolean, false, "a door added again is a new door: its request id is its own");
  assert.equal(runner.calls.length, 2);
  assert.deepEqual(notes, []);
});

test("session.start: a door without `start` is refused and noted", async () => {
  const f = doorFile(["view"]);
  setStartProject(WEBSITE.id, true, {}, f);
  const { d, runner, notes } = deps(f);
  assert.equal(code(await call(f, req(1, "session.start", { project: "Website", prompt: "x" }), d, ref(f))), "forbidden");
  assert.equal(runner.calls.length, 0);
  assert.deepEqual(notes, [{ door: "siri", code: "no-scope" }]);
});

test("session.start: a name that matches no known project is always refused, whatever the switches say", async () => {
  const f = doorFile(["start"]);
  for (const s of ["unknown", "production", "elevated"] as const) setStartSwitch(s, true, f);
  const { d, runner, notes } = deps(f);
  const r = await call(f, req(1, "session.start", { project: "Kitchen Sink", prompt: "x" }), d, ref(f));
  assert.equal(code(r), "rejected");
  assert.equal(runner.calls.length, 0);
  assert.deepEqual(notes, [{ door: "siri", code: "no-project" }]);
});

test("switch `unknown`: off by default, a known but unregistered project is refused and noted; on, it starts", async () => {
  const f = doorFile(["start"]);
  assert.equal(readRemote(f).start!.unknown, false);
  const { d, runner, notes } = deps(f);
  const r = await call(f, req(1, "session.start", { project: "Docs", prompt: "x" }), d, ref(f));
  assert.equal(code(r), "rejected");
  assert.match(!r.ok ? r.error.message : "", /not registered for remote start/);
  assert.deepEqual(notes, [{ door: "siri", code: "not-registered", project: DOCS.id }]);
  setStartSwitch("unknown", true, f);
  assert.equal(code(await call(f, req(2, "session.start", { project: "Docs", prompt: "x" }), d, ref(f))), "ok");
  assert.equal(runner.calls.length, 1);
});

test("switch `production`: off by default, a target registered as production or named so is refused and noted; on, it starts", async () => {
  const f = doorFile(["start"]);
  assert.equal(readRemote(f).start!.production, false);
  setStartProject(WEBSITE.id, true, { production: true }, f);
  setStartProject(SHOP.id, true, {}, f);
  setStartProject(BILLING.id, true, {}, f);
  const { d, runner, notes } = deps(f);
  for (const [i, name, id] of [[1, "Website", WEBSITE.id], [2, "Shop Prod", SHOP.id], [3, "Billing", BILLING.id]] as const) {
    const r = await call(f, req(i, "session.start", { project: name, prompt: "x" }), d, ref(f));
    assert.equal(code(r), "rejected", name);
    assert.match(!r.ok ? r.error.message : "", /production/, name);
    assert.deepEqual(notes.at(-1), { door: "siri", code: "production", project: id });
  }
  assert.equal(runner.calls.length, 0);
  setStartSwitch("production", true, f);
  assert.equal(code(await call(f, req(4, "session.start", { project: "Shop Prod", prompt: "x" }), d, ref(f))), "ok");
  assert.equal(runner.calls.length, 1);
  setStartProject(WEBSITE.id, false, {}, f);
  assert.deepEqual(readRemote(f).start!.productionProjects, [WEBSITE.id], "deny keeps the production mark: only unmark takes it away");
});

test("(a) deny keeps the production mark: with unregistered projects on, a denied production project still needs `production`", async () => {
  const f = doorFile(["start"]);
  setStartProject(WEBSITE.id, true, { production: true }, f);
  setStartSwitch("unknown", true, f);
  setStartProject(WEBSITE.id, false, {}, f);
  const { d, runner, notes } = deps(f);
  const r = await call(f, req(1, "session.start", { project: "Website", prompt: "x" }), d, ref(f));
  assert.equal(code(r), "rejected");
  assert.match(!r.ok ? r.error.message : "", /production/);
  assert.deepEqual(notes, [{ door: "siri", code: "production", project: WEBSITE.id }]);
  assert.equal(runner.calls.length, 0);
  setStartProject(WEBSITE.id, true, {}, f);
  assert.deepEqual(readRemote(f).start!.productionProjects, [WEBSITE.id], "allow without --production keeps the mark too");
  markProduction(WEBSITE.id, false, f);
  assert.equal(code(await call(f, req(2, "session.start", { project: "Website", prompt: "x" }), d, ref(f))), "ok");
});

test("(a) production is read from every folder of the start path, its real path included; a start folder that cannot be resolved is refused", async () => {
  const f = doorFile(["start"]);
  setStartSwitch("unknown", true, f);
  const nested = project("Portal", folder(path.join("production", "portal")));
  const gone = project("Ghost", path.join(base, "ghost-not-there"));
  const all = [...PROJECTS, nested, gone];
  const linked: Project[] = [];
  if (process.platform !== "win32") {
    const target = folder(path.join("prd", "intranet"));
    const link = path.join(base, "intranet-link");
    fs.symlinkSync(target, link);
    linked.push(project("Intranet", link));
  }
  const sd = { ...startDeps(), projects: () => [...all, ...linked] };
  const { d, notes } = deps(f);
  const dd: RpcDeps = { ...d, start: (q, ctx) => remoteStart(q, ctx, readRemote(f).start!, sd) };
  for (const p of [nested, ...linked]) {
    const r = await call(f, req(p.name, "session.start", { project: p.name, prompt: "x" }), dd, ref(f));
    assert.equal(code(r), "rejected", p.name);
    assert.match(!r.ok ? r.error.message : "", /production target/, p.name);
  }
  const g = await call(f, req("g", "session.start", { project: "Ghost", prompt: "x" }), dd, ref(f));
  assert.equal(code(g), "rejected");
  assert.match(!g.ok ? g.error.message : "", /cannot be resolved/);
  assert.deepEqual(notes.map((n) => n.code), [...[nested, ...linked].map(() => "production"), "not-startable"]);
  assert.equal(sd.runner.calls.length, 0);
});

test("switch `elevated`: off by default, a mode wish above the default is refused and noted; on, it is still refused because run -p carries no mode", async () => {
  const f = doorFile(["start"]);
  assert.equal(readRemote(f).start!.elevated, false);
  setStartProject(WEBSITE.id, true, {}, f);
  const { d, runner, notes } = deps(f);
  for (const mode of ["acceptEdits", "auto", "dontAsk", "bypassPermissions"]) {
    const r = await call(f, req(mode, "session.start", { project: "Website", prompt: "x", mode }), d, ref(f));
    assert.equal(code(r), "rejected", mode);
    assert.match(!r.ok ? r.error.message : "", /elevated modes are off/, mode);
  }
  assert.deepEqual(notes.map((n) => n.code), ["elevated", "elevated", "elevated", "elevated"]);
  setStartSwitch("elevated", true, f);
  const on = await call(f, req(9, "session.start", { project: "Website", prompt: "x", mode: "acceptEdits" }), d, ref(f));
  assert.equal(code(on), "rejected");
  assert.match(!on.ok ? on.error.message : "", /tool's default mode/);
  assert.equal(notes.at(-1)!.code, "mode");
  const plan = await call(f, req(10, "session.start", { project: "Website", prompt: "x", mode: "plan" }), d, ref(f));
  assert.equal(code(plan), "rejected", "a mode below the default cannot be carried either; never run above the wish");
  assert.equal(runner.calls.length, 0);
  assert.equal(code(await call(f, req(11, "session.start", { project: "Website", prompt: "x", mode: "default" }), d, ref(f))), "ok");
  assert.equal(runner.calls.length, 1);
});

// ---------- (c) a send replayed ----------

test("(c) a send with the same door and request id is delivered once; the replay answers the first result", async () => {
  const sf = path.join(tmp("asw-door-sends-"), "remote-sends.json");
  const sent: string[] = [];
  const send = async (key: string, text: string) => (sent.push(`${key} ${text}`), { status: "applied" as const, reason: "delivered" });
  const t0 = new Date("2026-12-09T10:00:00Z");
  const ctx = { door: "siri", ref: "siri.0123456789abcdef", id: "s-1" };
  const a = await doorSendOnce("claude/work/s1", "go on", ctx, { file: sf, now: () => t0, send });
  const b = await doorSendOnce("claude/work/s1", "go on", ctx, { file: sf, now: () => t0, send });
  assert.deepEqual(a, { status: "applied", reason: "delivered" });
  assert.equal(b.status, "applied");
  assert.equal(b.replay, true);
  assert.match(b.reason, /answered before/);
  assert.deepEqual(sent, ["claude/work/s1 go on"]);
  await doorSendOnce("claude/work/s1", "go on", { ...ctx, ref: "ha.0123456789abcdef" }, { file: sf, now: () => t0, send });
  assert.equal(sent.length, 2, "another door's same id is its own request");
  const later = new Date(t0.getTime() + 25 * 3600_000);
  await doorSendOnce("claude/work/s1", "go on", ctx, { file: sf, now: () => later, send });
  assert.equal(sent.length, 3, "a receipt expires after a day");
  for (let i = 0; i < 300; i++) await doorSendOnce("claude/work/s1", "x", { ...ctx, id: `n-${i}` }, { file: sf, now: () => later, send: async () => ({ status: "applied", reason: "ok" }) });
  await doorSendOnce("claude/work/s7", "x", { ...ctx, id: "lease" }, { file: sf, now: () => later, send: async () => ({ status: "refused", reason: "claude/work/s7 is being typed into by cli" }) });
  const raw = fs.readFileSync(sf, "utf8");
  assert.ok((JSON.parse(raw) as { sends: unknown[] }).sends.length <= 200, "bounded");
  assert.ok(!/go on|claude\/work|siri|typed into/.test(raw), "only hashes, statuses and times are kept: a reason may name the session");
});

test("(c) a send still being delivered answers so to its replay and delivers nothing twice", async () => {
  const sf = path.join(tmp("asw-door-sends-"), "remote-sends.json");
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let n = 0;
  const send = async () => (n++, await gate, { status: "applied" as const, reason: "delivered" });
  const ctx = { door: "siri", ref: "siri.0123456789abcdef", id: 7 };
  const first = doorSendOnce("claude/work/s1", "go", ctx, { file: sf, send });
  const second = await doorSendOnce("claude/work/s1", "go", ctx, { file: sf, send });
  assert.equal(second.status, "refused");
  assert.match(second.reason, /still being delivered/);
  release();
  assert.equal((await first).status, "applied");
  assert.equal(n, 1);
});

// ---------- raising needs a caller that is not an agent ----------

const AGENT: Starter[] = [{ kind: "session", key: "claude/work/s9" }];
function cli(f: string, startedBy: () => Starter[] | null, projects: Project[] = PROJECTS): RemoteCliDeps & { out: string[] } {
  const out: string[] = [];
  return {
    out,
    file: f,
    notes: path.join(path.dirname(f), "remote-notes.json"),
    startedBy,
    projects: () => projects,
    print: (l) => void out.push(l),
    fail: (m) => {
      throw new Error(m);
    },
  };
}
type Cmd = [string, string | undefined, string | undefined, Record<string, string | boolean>];
const RAISING: Cmd[] = [
  ["ssh", "on", undefined, {}],
  ["clips", "on", undefined, {}],
  ["rc", "on", "work", {}],
  ["door", "add", "phone", {}],
  ["door", "set", "siri", { scope: "view,send" }],
  ["door", "set", "siri", { titles: true }],
  ["start", "allow", "Docs", {}],
  ["start", "production", "on", {}],
  ["start", "unknown", "on", {}],
  ["start", "elevated", "on", {}],
  ["start", "unmark", "Website", {}],
];

test("raising a remote setting from inside an agent session, or where the process table cannot be read, is refused and changes nothing", async () => {
  for (const startedBy of [() => AGENT, () => null] as const) {
    for (const [sub, a, b, flags] of RAISING) {
      const f = file();
      addDoor("siri", {}, f);
      setStartProject(WEBSITE.id, true, { production: true }, f);
      const before = fs.readFileSync(f, "utf8");
      await assert.rejects(cmdRemote(sub, a, b, flags, cli(f, startedBy)), startedBy() === null ? /process table/ : /agent session/, `${sub} ${a} ${b ?? ""} ${JSON.stringify(flags)}`);
      assert.equal(fs.readFileSync(f, "utf8"), before, `${sub} ${a}: nothing written`);
    }
  }
});

test("the same raising changes from a caller that is not an agent go through", async () => {
  for (const [sub, a, b, flags] of RAISING) {
    const f = file();
    addDoor("siri", {}, f);
    setStartProject(WEBSITE.id, true, { production: true }, f);
    const before = fs.readFileSync(f, "utf8");
    await cmdRemote(sub, a, b, flags, cli(f, () => []));
    assert.notEqual(fs.readFileSync(f, "utf8"), before, `${sub} ${a}`);
  }
});

test("lowering a remote setting always works, from inside an agent session too", async () => {
  const f = file();
  setSsh(true, f);
  setClips(true, f);
  setRemoteControl("work", true, f);
  addDoor("siri", { scopes: ["view", "send"], titles: true }, f);
  addDoor("ha", {}, f);
  setStartProject(WEBSITE.id, true, {}, f);
  setStartProject(DOCS.id, true, {}, f);
  for (const s of ["production", "unknown", "elevated"] as const) setStartSwitch(s, true, f);
  const c = cli(f, () => AGENT);
  for (const [sub, a, b, flags] of [
    ["ssh", "off", undefined, {}],
    ["clips", "off", undefined, {}],
    ["rc", "off", "work", {}],
    ["door", "set", "siri", { scope: "view" }],
    ["door", "set", "siri", { "no-titles": true }],
    ["door", "rm", "ha", {}],
    ["start", "deny", "Docs", {}],
    ["start", "allow", "Website", { production: true }],
    ["start", "production", "off", {}],
    ["start", "unknown", "off", {}],
    ["start", "elevated", "off", {}],
    ["notes", "clear", undefined, {}],
  ] as Cmd[])
    await cmdRemote(sub, a, b, flags, c);
  const s = readRemote(f);
  assert.deepEqual({ ssh: s.ssh, clips: s.clips, rc: s.remoteControlAccounts, doors: s.doors!.map((d) => [d.name, d.scopes, d.titles]) }, { ssh: false, clips: false, rc: [], doors: [["siri", ["view"], false]] });
  assert.deepEqual(s.start, { projects: [WEBSITE.id], productionProjects: [WEBSITE.id], production: false, unknown: false, elevated: false });
});

test("deny and unmark take a registered id whose project no longer exists", async () => {
  const f = file();
  setStartProject("p-0000dead", true, { production: true }, f);
  const c = cli(f, () => [], []);
  await cmdRemote("start", "deny", "p-0000dead", {}, c);
  assert.deepEqual(readRemote(f).start!.projects, []);
  await cmdRemote("start", "unmark", "p-0000dead", {}, c);
  assert.deepEqual(readRemote(f).start!.productionProjects, []);
  await assert.rejects(cmdRemote("start", "allow", "p-0000beef", {}, c), /no project/, "allow still needs a project that exists");
});

test("door add prints the key line with the door's id; the id is a new one for a door added again", async () => {
  const f = file();
  const c = cli(f, () => []);
  await cmdRemote("door", "add", "siri", { json: true }, c);
  const one = JSON.parse(c.out.at(-1)!) as { door: { id: string }; authorizedKeys: string };
  assert.match(one.authorizedKeys, new RegExp(`--door siri\\.${one.door.id}"`));
  await cmdRemote("door", "rm", "siri", {}, c);
  await cmdRemote("door", "add", "siri", { json: true }, c);
  assert.notEqual((JSON.parse(c.out.at(-1)!) as { door: { id: string } }).door.id, one.door.id);
});

// ---------- notes: where the owner sees a refusal ----------

test("refusals are noted where the owner sees them: Needs you counts them; clear is the way out; no text is stored", () => {
  const nf = path.join(tmp("asw-door-notes-"), "remote-notes.json");
  assert.equal(remoteNotesCandidate(readNotes(nf)), null);
  addNote({ door: "siri", code: "production", project: WEBSITE.id }, nf, new Date("2026-12-09T10:00:00Z"));
  addNote({ door: "ha", code: "no-project" }, nf, new Date("2026-12-09T10:01:00Z"));
  const notes = readNotes(nf);
  assert.equal(notes.length, 2);
  const c = remoteNotesCandidate(notes)!;
  assert.deepEqual({ kind: c.kind, subject: c.subject, verb: c.verb, version: c.version }, { kind: "update", subject: "remote-refused", verb: "Show", version: "2026-12-09T10:01:00.000Z" });
  assert.match(c.what, /2 remote requests refused/);
  assert.deepEqual(c.refused, { count: 2, code: "no-project", door: "ha" }, "the window says it in its own language from these");
  const raw = fs.readFileSync(nf, "utf8");
  assert.ok(!/prompt|Kitchen/.test(raw));
  for (let i = 0; i < 80; i++) addNote({ door: "siri", code: "no-scope" }, nf);
  assert.equal(readNotes(nf).length, 50, "bounded");
  clearNotes(nf);
  assert.deepEqual(readNotes(nf), []);
  assert.equal(fs.existsSync(nf), false);
});

test("a note with a door or project that breaks the grammar is never written", () => {
  const nf = path.join(tmp("asw-door-notes-"), "remote-notes.json");
  addNote({ door: 'x"', code: "no-scope" }, nf);
  addNote({ door: "siri", code: "no-scope", project: "../../etc" }, nf);
  assert.deepEqual(readNotes(nf).map((n) => ({ door: n.door, project: n.project })), [{ door: "siri", project: undefined }]);
});

// ---------- (g) environments to a vendor cloud ----------

/** A status answer carrying everything the record may hold: what must never leave is seeded with names a test can find. */
const ENV_STATUS = {
  contract: 1,
  environments: [
    {
      id: "shop.main",
      state: "ready",
      url: "http://127.0.0.1:8401/",
      trees: { shop: { dir: "/srv/secret-folder/shop", source: "main" } },
      secretKeys: ["STRIPE_SECRET_KEY"],
      share: { url: "http://192.168.7.20:8401/", by: "person", until: "2026-12-12T12:00:00.000Z" },
      bind: { address: "0.0.0.0", shared: true },
      clocks: { lifetime: { value: "8h", source: "built-in", deadline: "2026-12-12T18:00:00.000Z", started: "2026-12-12T10:00:00.000Z", extensions: 0 }, share: { value: "2h", source: "built-in", deadline: "2026-12-12T12:00:00.000Z" } },
      databases: [{ name: "db", database: "shop_secretdb", engine: "postgres", server: "pg" }],
      files: [{ path: "/srv/secret-folder/shop/.env.hidden", sha256: "ab" }],
      manifest: "/srv/secret-folder/shop/agent-environment.yml",
      composeProject: "ae-secretcompose",
    },
    { id: "docs.feature-x", state: "stopped", url: "http://192.168.7.20:8402/", clocks: { lifetime: { value: "8h", source: "built-in", deadline: null } } },
    { id: "docs.main", state: "ready", url: "http://localhost:8403/", clocks: { lifetime: { value: "8h", source: "built-in", deadline: "not a time" } } },
  ],
  warnings: [{ env: "shop.main", clock: "lifetime", deadline: "2026-12-12T18:00:00.000Z", minutes: 10, message: "Warning text never passed on" }],
};
const ENV_REPLY: EnvironmentReply = { kind: "json", exit: 0, json: ENV_STATUS };
const ENV_LEAKS = ["STRIPE_SECRET_KEY", "192.168.7.20", "secret-folder", "0.0.0.0", "shop_secretdb", ".env.hidden", "agent-environment.yml", "secretcompose", "Warning text", "person", "2026-12-12T12:00:00.000Z"];

test("(g) environment.status over a door without titles is numbers only; with titles: id, state, loopback address and lifetime deadline, never a share address, secret name or folder", async () => {
  const f = doorFile(["view"]);
  const { d } = deps(f);
  let reads = 0;
  const env: RpcDeps = { ...d, environments: () => (reads++, ENV_REPLY) };
  const r = await call(f, req(1, "environment.status"), env, ref(f));
  assert.deepEqual(r.ok && r.result, { installed: true, total: 3, states: { ready: 2, stopped: 1 } });
  const numbers = JSON.stringify(r);
  for (const leak of [...ENV_LEAKS, "shop.main", "docs.feature-x", "127.0.0.1", "localhost"]) assert.ok(!numbers.includes(leak), leak);
  setDoor("siri", { titles: true }, f);
  const t = await call(f, req(2, "environment.status"), env, ref(f));
  assert.deepEqual(t.ok && t.result, {
    installed: true,
    environments: [
      { id: "shop.main", state: "ready", url: "http://127.0.0.1:8401/", lifetimeDeadline: "2026-12-12T18:00:00.000Z" },
      { id: "docs.feature-x", state: "stopped", url: null, lifetimeDeadline: null },
      { id: "docs.main", state: "ready", url: "http://localhost:8403/", lifetimeDeadline: null },
    ],
  });
  const titled = JSON.stringify(t);
  for (const leak of ENV_LEAKS) assert.ok(!titled.includes(leak), leak);
  assert.equal(reads, 2, "one reading per request");
});

test("(g) environment.status: the owner's own login reads it with titles; no product answers installed:false; an unavailable product is rejected naming only the reason", async () => {
  const f = file();
  setSsh(true, f);
  const { d } = deps(f);
  const own = await call(f, req(1, "environment.status"), { ...d, environments: () => ENV_REPLY });
  assert.equal(own.ok && (own.result as { environments: unknown[] }).environments.length, 3);
  assert.deepEqual(await call(f, req(2, "environment.status"), { ...d, environments: () => ({ kind: "absent" }) }), { id: 2, ok: true, result: { installed: false } });
  for (const reason of ["timeout", "failed", "not-json", "contract"] as const) {
    const r = await call(f, req(3, "environment.status"), { ...d, environments: () => ({ kind: "unavailable", reason }) });
    assert.equal(code(r), "rejected", reason);
    assert.match(!r.ok ? r.error.message : "", /^Agent Environment /, reason);
  }
  // A failed status still carries JSON; none of it is passed on.
  const failed = await call(f, req(4, "environment.status"), { ...d, environments: () => ({ kind: "json", exit: 2, json: { contract: 1, error: { message: "STRIPE_SECRET_KEY at /srv/secret-folder" } } }) });
  assert.equal(code(failed), "rejected");
  for (const leak of ENV_LEAKS) assert.ok(!JSON.stringify(failed).includes(leak), leak);
  const none = await call(f, req(5, "environment.status"), d);
  assert.equal(code(none), "rejected", "no reader: not offered here");
});

test("(g) no remote method opens an environment: start, share, stop, extend and remove do not exist; status takes no params, needs `view`, and is off with ssh", async () => {
  const f = doorFile([...DOOR_SCOPES], true);
  const { d, calls } = deps(f);
  let reads = 0;
  const env: RpcDeps = { ...d, environments: () => (reads++, ENV_REPLY) };
  for (const m of ["environment.start", "environment.up", "environment.share", "environment.stop", "environment.extend", "environment.remove", "environment.lifetime"]) {
    for (const door of [ref(f), undefined]) assert.equal(code(await call(f, req(m, m, { id: "shop.main" }), env, door)), "not_implemented", `${m} via ${door}`);
  }
  for (const p of [{ id: "shop.main" }, { share: true }, { readOnly: false }, { titles: true }]) assert.equal(code(await call(f, req(1, "environment.status", p), env, ref(f))), "bad_request", JSON.stringify(p));
  const noView = doorFile(["later", "answer", "approve", "send", "start"], true, "ha");
  const r = await call(noView, req(1, "environment.status"), env, ref(noView, "ha"));
  assert.equal(code(r), "forbidden");
  assert.match(!r.ok ? r.error.message : "", /"view" scope/);
  setSsh(false, f);
  assert.equal(code(await call(f, req(2, "environment.status"), env, ref(f))), "off");
  assert.equal(reads, 0, "nothing reached the product");
  assert.deepEqual(calls, []);
});

test("(g) the reading behind environment.status is one `status --json --read-only`: no sweep, nothing written", () => {
  const seen: string[][] = [];
  const spawn: EnvironmentSpawn = (_cmd, args) => (seen.push(args), { status: 0, stdout: JSON.stringify(ENV_STATUS), timedOut: false, failed: false });
  const r = environmentReading({ find: () => ({ file: "agent-environment", prefix: [] }), spawn, env: {} });
  assert.equal(r.kind, "json");
  assert.deepEqual(seen, [["status", "--json", "--read-only"]]);
  assert.equal(typeof rpcDeps.environments, "function", "remote rpc is wired to read it");
});

// Typed so the settings shape used above stays honest.
const _shape: RemoteSettings = { remoteControlAccounts: [], ssh: false, clips: false };
void _shape;

test("session.interrupt needs its own scope (no door has it unless given), takes only a session, and says a refusal", async () => {
  const send = doorFile(["view", "send"]);
  const a = deps(send);
  assert.equal(code(await call(send, req(1, "session.interrupt", { session: "claude/work/s1" }), a.d, ref(send))), "forbidden", "send does not include interrupt");
  assert.deepEqual(a.calls, []);
  const f = doorFile(["view", "interrupt"]);
  const { d, calls } = deps(f);
  const ok = await call(f, req(2, "session.interrupt", { session: "claude/work/s1" }), d, ref(f));
  assert.equal(code(ok), "ok");
  const idle = await call(f, req(3, "session.interrupt", { session: "claude/work/idle" }), d, ref(f));
  assert.equal(code(idle), "rejected");
  assert.match(!idle.ok ? idle.error.message : "", /no turn is running/);
  for (const p of [{}, { session: "../etc" }, { session: "claude/work/s1", text: "x" }]) assert.equal(code(await call(f, req(4, "session.interrupt", p), d, ref(f))), "bad_request", JSON.stringify(p));
  assert.deepEqual(calls, ["interrupt claude/work/s1 siri", "interrupt claude/work/idle siri"]);
  // The owner's own login without a door: not among its methods.
  assert.equal(code(await call(f, req(5, "session.interrupt", { session: "claude/work/s1" }), d)), "forbidden");
});

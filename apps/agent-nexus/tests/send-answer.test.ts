// `agent-nexus send` and `agent-nexus answer` (road-to-one-session-behind-every-door
// 3.3): the route a session takes, the answer shape, the exit codes, and the
// built CLI against a chat that a lease file and an inbox stand in for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { checkLine } from "../src/contract/session-line.js";
import { bridgeApplier, drainInbox, type BridgeSend } from "../src/bridge/inbox.js";
import { writePending } from "../src/bridge/pending.js";
import { InputLeases } from "../src/host/lease.js";
import { doorExit, fromAck, holdsChat, routeOf, unreachable } from "../src/commands/send.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const KEY = "claude/work/0b6f1c2e-1111-4222-8333-944455556666";

const home = () => fs.mkdtempSync(path.join(os.tmpdir(), "as-door-"));
const env = (h: string) => ({ ...process.env, AGENT_SWITCH_HOME: h, HOME: h, USERPROFILE: h, NO_COLOR: "1" });

/** A chat window's bridge, as the lease shows it: `bridge:<pid>`, kind app, renewing. */
function chatHolds(h: string, key = KEY): void {
  new InputLeases(h).acquire(key, { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" });
}

/** Runs the CLI while the test plays the bridge: drains the inbox until the CLI exits. */
async function withBridge(h: string, args: string[], apply: Parameters<typeof drainInbox>[2]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, [CLI, ...args], { env: env(h) });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (d) => (stdout += d));
  child.stderr.on("data", (d) => (stderr += d));
  const tick = setInterval(() => drainInbox(h, KEY, apply), 50);
  const status: number | null = await new Promise((res) => child.on("close", res));
  clearInterval(tick);
  return { status, stdout, stderr };
}

test("the route: a chat that holds the session wins; else the host; else refused", () => {
  assert.equal(routeOf({ chat: true, hosted: true }), "chat");
  assert.equal(routeOf({ chat: true, hosted: false }), "chat");
  assert.equal(routeOf({ chat: false, hosted: true }), "host");
  assert.equal(routeOf({ chat: false, hosted: false }), "refuse");
});

test("only a live bridge's lease means a chat holds the session", () => {
  const lease = (id: string, kind: string) => ({ key: KEY, holder: { id, pid: 1, kind }, acquiredAt: "", renewedAt: "" });
  assert.equal(holdsChat(lease("bridge:42", "app"), false), true);
  assert.equal(holdsChat(lease("bridge:42", "app"), true), false, "a stale lease holds nothing");
  assert.equal(holdsChat(lease("cli-42", "cli"), false), false, "a CLI typing into a hosted window is no chat");
  assert.equal(holdsChat(null, false), false);
});

test("a session neither hosted nor held by a chat is refused with the command that hosts it", () => {
  const r = unreachable("send", KEY);
  assert.equal(r.status, "refused");
  assert.equal(r.code, "not_offered");
  assert.match(r.reason, new RegExp(`agent-nexus run -r ${KEY} --tmux`));
  assert.equal(doorExit(r.status), 1);
});

test("acknowledgements map to statuses and exit codes: 0 delivered or queued, 1 refused, 2 expired", () => {
  assert.deepEqual(
    [fromAck("send", KEY, { status: "applied", reason: "delivered" }), fromAck("answer", KEY, { status: "applied", reason: "denied" }), fromAck("answer", KEY, { status: "rejected", reason: "not open" }), fromAck("send", KEY, { status: "expired", reason: "older than 120 s; not delivered" }), fromAck("send", KEY, null)].map((r) => [r.status, doorExit(r.status), r.code ?? null]),
    [
      ["delivered", 0, null],
      ["applied", 0, null],
      ["refused", 1, "not_open"],
      ["expired", 2, null],
      ["expired", 2, null],
    ],
  );
  assert.equal(doorExit("queued"), 0);
});

test("send: a session nobody holds is refused, exit 1, one JSON line naming the hosting command", gate, () => {
  const h = home();
  const r = spawnSync(process.execPath, [CLI, "send", KEY, "hello", "--json"], { env: env(h), encoding: "utf8" });
  assert.equal(r.status, 1, r.stderr);
  const lines = r.stdout.trim().split("\n");
  assert.equal(lines.length, 1);
  const o = JSON.parse(lines[0]!);
  assert.equal(o.v, 1);
  assert.equal(o.op, "send");
  assert.equal(o.key, KEY);
  assert.equal(o.status, "refused");
  assert.match(o.reason, /agent-nexus run -r .* --tmux/);
});

test("send to a chat: delivered between turns as outside input, the text byte-identical", gate, async () => {
  const h = home();
  chatHolds(h);
  const sent: BridgeSend[] = [];
  const text = "Erst die Tests,\nthen  the build · “quoted” 🙂";
  const r = await withBridge(h, ["send", KEY, text, "--json"], bridgeApplier(() => [], (c) => sent.push(c), () => false));
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  assert.deepEqual({ op: o.op, via: o.via, status: o.status, input: o.input }, { op: "send", via: "chat", status: "delivered", input: { mode: "remote", seen: false } });
  assert.deepEqual(sent, [{ cmd: "send", text, input: { mode: "remote", seen: false } }]);
  // What the bridge then writes on the turn passes the contract's line check.
  assert.deepEqual(checkLine(JSON.stringify({ event: { t: "turn", id: "t1", at: null, input: o.input } })), []);
});

test("send - reads the message from stdin; --no-wait answers queued and leaves the decision to the bridge", gate, () => {
  const h = home();
  chatHolds(h);
  const r = spawnSync(process.execPath, [CLI, "send", KEY, "-", "--no-wait", "--json"], { env: env(h), encoding: "utf8", input: "from a pipe\n" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).status, "queued");
  const sent: BridgeSend[] = [];
  drainInbox(h, KEY, bridgeApplier(() => [], (c) => sent.push(c), () => false));
  assert.deepEqual(sent, [{ cmd: "send", text: "from a pipe\n", input: { mode: "remote", seen: false } }]);
});

test("answer: allow once through the chat's inbox; a second answer for the same id is refused, exit 1", gate, async () => {
  const h = home();
  chatHolds(h);
  writePending(h, { key: KEY, pid: process.pid, items: [{ id: "a1", tool: "Bash", summary: "ls", since: new Date().toISOString() }] });
  let open = ["a1"];
  const sent: BridgeSend[] = [];
  const apply = bridgeApplier(() => open, (c) => (sent.push(c), c.cmd !== "send" && (open = open.filter((x) => x !== c.id))));
  const first = await withBridge(h, ["answer", KEY, "a1", "allow", "--json"], apply);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(JSON.parse(first.stdout), { v: 1, op: "answer", key: KEY, via: "chat", id: "a1", status: "applied", reason: "allowed once" });
  const second = await withBridge(h, ["answer", KEY, "a1", "deny", "--reason", "too late", "--json"], apply);
  assert.equal(second.status, 1);
  const o = JSON.parse(second.stdout);
  assert.equal(o.status, "refused");
  assert.equal(o.code, "not_open");
  assert.deepEqual(sent, [{ cmd: "approve", id: "a1" }]);
});

test("answer: deny carries its reason to the agent; always-allow is not a word the command takes", gate, async () => {
  const h = home();
  chatHolds(h);
  writePending(h, { key: KEY, pid: process.pid, items: [{ id: "a2", tool: "Bash", summary: "rm", since: new Date().toISOString() }] });
  const sent: BridgeSend[] = [];
  const r = await withBridge(h, ["answer", KEY, "a2", "deny", "--reason", "use the staging copy", "--json"], bridgeApplier(() => ["a2"], (c) => sent.push(c)));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(sent, [{ cmd: "deny", id: "a2", message: "use the staging copy" }]);
  writePending(h, { key: KEY, pid: process.pid, items: [{ id: "q1", tool: "AskUserQuestion", summary: "Which database?", since: new Date().toISOString() }] });
  const question = spawnSync(process.execPath, [CLI, "answer", KEY, "q1", "allow", "--json"], { env: env(h), encoding: "utf8" });
  assert.equal(question.status, 1);
  assert.match(JSON.parse(question.stdout).reason, /answered in its chat window/);
  const always = spawnSync(process.execPath, [CLI, "answer", KEY, "a2", "always"], { env: env(h), encoding: "utf8" });
  assert.notEqual(always.status, 0);
  assert.match(always.stderr, /allow\|deny/);
});

// 3.4: the app gets no allow-list entry for the new verbs, because it has no call
// that needs one: a chat window writes its own bridge's stdin, and the Needs-you
// queue answers through `needs allow|deny`. The GUI's allow-list test fails on a
// shape without a call, so an entry here would be dead; this keeps the decision
// visible and turns red the day a window starts to call either verb.
test("no window may run send or answer, and no GUI code calls them", () => {
  const gui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../gui");
  const list = JSON.parse(fs.readFileSync(path.join(gui, "src-tauri", "cli-allowlist.json"), "utf8")) as { commands: { id: string; args: unknown[] }[] };
  assert.ok(list.commands.some((c) => c.args[0] === "needs"), "the allow-list was read");
  assert.deepEqual(list.commands.filter((c) => c.args[0] === "send" || c.args[0] === "answer").map((c) => c.id), []);
  const calls: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.tsx?$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) && /(?:runCli|cliCall|\bcli)\s*\(\s*\[\s*"(?:send|answer)"/.test(fs.readFileSync(p, "utf8"))) calls.push(path.relative(gui, p));
    }
  };
  walk(path.join(gui, "src"));
  assert.deepEqual(calls, []);
});

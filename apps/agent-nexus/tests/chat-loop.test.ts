// `agent-nexus chat`'s loop (road-to-one-session-behind-every-door 5.3): what the
// person types goes to the session as contract commands, an approval is put to
// them and answered allow-once or deny, never always, and the chat ends on
// /quit, on end of input once the turn is done, or when the bridge ends. A held
// fake channel stands in for the bridge; no agent starts.
import { test } from "node:test";
import assert from "node:assert/strict";

import { listEverySession, runChat } from "../src/commands/chat.js";
import { createClient, type Channel, type Runner, type RunResult } from "../src/vendor/agent-sdk/index.js";

const KEY = "claude/work/0b6f3c1e-2d4a-4e8f-9a51-7c2d1e0f4a11";

/** One held bridge: the test pushes its stdout lines and reads what was written to its stdin. */
function fakeBridge() {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let ended = false;
  const written: Record<string, unknown>[] = [];
  let done!: (v: { code: number | null; stderr: string }) => void;
  const exited = new Promise<{ code: number | null; stderr: string }>((r) => (done = r));
  const finish = () => {
    ended = true;
    wake?.();
    done({ code: 0, stderr: "" });
  };
  const channel: Channel = {
    lines: (async function* () {
      for (;;) {
        if (queue.length) yield queue.shift()!;
        else if (ended) return;
        else await new Promise<void>((r) => (wake = r));
      }
    })(),
    write: (l) => void written.push(JSON.parse(l)),
    end: finish,
    exited,
  };
  const runner: Runner = { run: async () => ({ code: 1, stdout: "", stderr: "" }), open: () => channel };
  return {
    runner,
    written,
    push(...ls: unknown[]) {
      for (const l of ls) queue.push(typeof l === "string" ? l : JSON.stringify(l));
      wake?.();
    },
    exit: finish,
  };
}

/** Input the test types, line by line; `eof()` ends it. */
function typing() {
  const q: string[] = [];
  let wake: (() => void) | null = null;
  let over = false;
  return {
    input: (async function* () {
      for (;;) {
        if (q.length) yield q.shift()!;
        else if (over) return;
        else await new Promise<void>((r) => (wake = r));
      }
    })() as AsyncIterable<string>,
    type(l: string) {
      q.push(l);
      wake?.();
    },
    eof() {
      over = true;
      wake?.();
    },
  };
}

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (cond()) return;
    await new Promise((r) => setImmediate(r));
  }
  assert.fail(`never happened: ${what}`);
}

function start() {
  const b = fakeBridge();
  const t = typing();
  const out: string[] = [];
  const err: string[] = [];
  let sigint: (() => void) | null = null;
  const session = createClient({ runner: b.runner }).resume(KEY);
  assert.equal(session.ok, true);
  const done = runChat(session.ok ? session.value : (null as never), { input: t.input, out: (s) => out.push(s), err: (s) => err.push(s), sigint: (h) => void (sigint = h) });
  return { b, t, out, err, done, interrupt: () => sigint!() };
}

const END = { event: { t: "turn.end", ok: true, durationMs: 1200, costUsd: null } };
const ASK = { event: { t: "approval.requested", id: "req_1", tool: "Write", summary: "hello.txt", input: {} } };

test("a typed line is sent labelled outside input, the reply is printed, /quit closes the chat", async () => {
  const c = start();
  c.b.push({ bridge: "ready", key: KEY, mode: "default" });
  c.t.type("write hello.txt");
  await until(() => c.b.written.length === 1, "send written");
  assert.deepEqual(c.b.written[0], { cmd: "send", text: "write hello.txt", input: { mode: "remote", seen: false } });
  c.b.push({ event: { t: "message", id: "a1", role: "assistant", text: "Done.", images: 0 } }, END);
  await until(() => c.out.some((l) => l.startsWith("-- turn ended")), "turn end shown");
  assert.deepEqual(c.out.slice(0, 2), [`session ${KEY} (default)`, "Done."]);
  c.t.type("/quit");
  assert.equal(await c.done, 0);
  assert.deepEqual(c.b.written.at(-1), { cmd: "close", reason: "user" });
});

test("an approval is put as a prompt; always is refused and asked again; y allows once, never always", async () => {
  const c = start();
  c.b.push(ASK);
  await until(() => c.out.some((l) => l.includes("[y] allow once")), "prompt shown");
  assert.ok(c.out.some((l) => l.includes("Allow Write hello.txt?")));
  c.t.type("always");
  await until(() => c.err.length === 1, "hint shown");
  assert.match(c.err[0]!, /app/);
  assert.equal(c.b.written.length, 0);
  c.t.type("y");
  await until(() => c.b.written.length === 1, "approve written");
  assert.deepEqual(c.b.written[0], { cmd: "approve", id: "req_1" });
  c.t.type("/quit");
  await c.done;
});

test("n denies; a second approval waits for the first answer; one answered elsewhere drops its prompt", async () => {
  const c = start();
  c.b.push(ASK, { event: { t: "approval.requested", id: "req_2", tool: "Bash", summary: "ls", input: {} } });
  await until(() => c.out.some((l) => l.includes("Allow Write")), "first prompt");
  assert.ok(!c.out.some((l) => l.includes("Allow Bash")));
  c.t.type("n");
  await until(() => c.out.some((l) => l.includes("Allow Bash")), "second prompt after the first answer");
  assert.deepEqual(c.b.written[0], { cmd: "deny", id: "req_1" });
  c.b.push({ event: { t: "approval.resolved", id: "req_2", decision: "allow" } }, { event: { t: "message", id: "a9", role: "assistant", text: "marker", images: 0 } });
  await until(() => c.out.includes("marker"), "the stream is past the resolved line");
  c.t.type("hello");
  await until(() => c.b.written.length === 2, "a line after the prompt went away is a message");
  assert.equal(c.b.written[1]!.cmd, "send");
  c.t.type("/quit");
  await c.done;
});

test("a question is answered by number and goes back as answers by question text", async () => {
  const c = start();
  c.b.push({ event: { t: "question.requested", id: "q1", questions: [{ question: "Commit it?", options: ["yes", "no"] }] } });
  await until(() => c.out.some((l) => l.includes("Commit it?")), "question shown");
  c.t.type("2");
  await until(() => c.b.written.length === 1, "answer written");
  assert.deepEqual(c.b.written[0], { cmd: "answer", id: "q1", answers: { "Commit it?": "no" } });
  c.t.type("/quit");
  await c.done;
});

test("end of input waits for the turn in flight, then closes; with nothing in flight it closes at once", async () => {
  const c = start();
  c.t.type("go");
  c.t.eof();
  await until(() => c.b.written.length === 1, "send written");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(c.b.written.length, 1, "not closed while the turn runs");
  c.b.push(END);
  assert.equal(await c.done, 0);
  assert.deepEqual(c.b.written.at(-1), { cmd: "close", reason: "user" });

  const idle = start();
  idle.t.eof();
  assert.equal(await idle.done, 0);
  assert.deepEqual(idle.b.written, [{ cmd: "close", reason: "user" }]);
});

test("end of input with an approval open denies it, then closes once the turn ends", async () => {
  const c = start();
  c.t.type("go");
  c.b.push(ASK);
  await until(() => c.out.some((l) => l.includes("Allow Write")), "prompt");
  c.t.eof();
  await until(() => c.b.written.some((w) => w.cmd === "deny"), "denied at end of input");
  assert.equal(c.b.written.find((w) => w.cmd === "deny")!.id, "req_1");
  c.b.push(END);
  await c.done;
  assert.deepEqual(c.b.written.at(-1), { cmd: "close", reason: "user" });
});

test("interrupt (^C) stops a turn in flight; with nothing in flight it closes", async () => {
  const c = start();
  c.t.type("go");
  await until(() => c.b.written.length === 1, "send written");
  c.interrupt();
  assert.deepEqual(c.b.written.at(-1), { cmd: "interrupt" });
  c.b.push(END);
  await until(() => c.out.some((l) => l.startsWith("-- turn ended")), "turn ended");
  c.interrupt();
  assert.equal(await c.done, 0);
  assert.deepEqual(c.b.written.at(-1), { cmd: "close", reason: "user" });
});

test("a bridge that ends on its own ends the chat with its error shown", async () => {
  const c = start();
  c.b.push({ bridge: "error", message: "held by a terminal" }, { bridge: "exit", code: 1 });
  c.b.exit();
  await c.done;
  assert.deepEqual(c.err, ["! held by a terminal"]);
});

test("a blank line is not sent, and a line starting with a slash goes to the agent as typed", async () => {
  const c = start();
  c.t.type("   ");
  c.t.type("/compact");
  await until(() => c.b.written.length === 1, "send written");
  assert.deepEqual(c.b.written[0], { cmd: "send", text: "/compact", input: { mode: "remote", seen: false } });
  c.t.type("/quit");
  await c.done;
});

test("an approval that arrives after end of input is denied, never allowed, and the chat closes", async () => {
  const c = start();
  c.t.type("go");
  await until(() => c.b.written.length === 1, "send written");
  c.t.eof();
  await new Promise((r) => setTimeout(r, 20));
  c.b.push(ASK);
  await until(() => c.b.written.some((w) => w.cmd === "deny"), "late approval denied");
  assert.equal(c.b.written.some((w) => w.cmd === "approve"), false);
  assert.equal(c.b.written.find((w) => w.cmd === "deny")!.id, "req_1");
  c.b.push(END);
  assert.equal(await c.done, 0);
  assert.deepEqual(c.b.written.at(-1), { cmd: "close", reason: "user" });
});

test("a question that arrives after end of input closes the chat", async () => {
  const c = start();
  c.t.type("go");
  await until(() => c.b.written.length === 1, "send written");
  c.t.eof();
  await new Promise((r) => setTimeout(r, 20));
  c.b.push({ event: { t: "question.requested", id: "q1", questions: [{ question: "Commit it?", options: ["yes", "no"] }] } });
  assert.equal(await c.done, 0);
  assert.deepEqual(c.b.written.at(-1), { cmd: "close", reason: "user" });
});

test("interrupt clears the open approvals: later input is a message, not an answer, and end of input still closes after the turn ends", async () => {
  const c = start();
  c.t.type("go");
  c.b.push(ASK);
  await until(() => c.out.some((l) => l.includes("Allow Write")), "prompt");
  c.interrupt();
  assert.deepEqual(c.b.written.at(-1), { cmd: "interrupt" });
  c.t.type("hello");
  await until(() => c.b.written.length === 3, "the line after the interrupt went out");
  assert.equal(c.b.written[2]!.cmd, "send", "not an answer to the cancelled approval");
  assert.equal(c.b.written.some((w) => w.cmd === "approve" || w.cmd === "deny"), false);
  c.t.eof();
  c.b.push(END, END);
  assert.equal(await c.done, 0);
  assert.deepEqual(c.b.written.at(-1), { cmd: "close", reason: "user" });
});

test("interrupt with a question open clears it too; the interrupted turn's end alone lets end of input close", async () => {
  const c = start();
  c.t.type("go");
  c.b.push({ event: { t: "question.requested", id: "q1", questions: [{ question: "Commit it?", options: ["yes", "no"] }] } });
  await until(() => c.out.some((l) => l.includes("Commit it?")), "question shown");
  c.interrupt();
  c.t.eof();
  await new Promise((r) => setTimeout(r, 20));
  c.b.push(END);
  assert.equal(await c.done, 0);
  assert.equal(c.b.written.some((w) => w.cmd === "answer"), false);
});

/** A runner that answers `sessions` by its provider flag and records every call. */
function listing(byProvider: Record<string, Partial<RunResult>>) {
  const calls: string[] = [];
  const runner: Runner = {
    run: async (args) => {
      calls.push(args.join(" "));
      const p = args[args.indexOf("--provider") + 1] ?? "claude";
      return { code: 0, stdout: "[]", stderr: "", ...byProvider[p] };
    },
    open: () => assert.fail("no bridge in a listing"),
  };
  return { client: createClient({ runner }), calls };
}
const row = (provider: string, id: string) => ({ provider, profile: "work", sessionId: id });

test("the ref list covers both providers and is not cut at Nexus's default of 10", async () => {
  const l = listing({ claude: { stdout: JSON.stringify([row("claude", "c1")]) }, codex: { stdout: JSON.stringify([row("codex", "x1")]) } });
  const r = await listEverySession(l.client);
  assert.equal(r.ok, true);
  assert.deepEqual(r.ok && r.value.map((s) => s.key).sort(), ["claude/work/c1", "codex/work/x1"]);
  assert.equal(l.calls.length, 2);
  for (const c of l.calls) assert.match(c, /--recent \d{3,}/);
  assert.ok(l.calls.some((c) => c.includes("--provider claude")) && l.calls.some((c) => c.includes("--provider codex")));
});

test("a provider with no profiles does not hide the other's sessions; both failing is an error", async () => {
  const one = listing({ codex: { code: 1, stderr: "agent-nexus: no codex profiles\n" }, claude: { stdout: JSON.stringify([row("claude", "c1")]) } });
  const a = await listEverySession(one.client);
  assert.equal(a.ok && a.value.length, 1);
  const none = listing({ codex: { code: 1, stderr: "no codex profiles" }, claude: { code: 1, stderr: "no claude profiles" } });
  const b = await listEverySession(none.client);
  assert.equal(b.ok, false);
});

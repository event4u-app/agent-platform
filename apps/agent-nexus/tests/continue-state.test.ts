// Defect G2 (roadmap P2.1/P2.2): typing text + Enter into a hosted window looks
// at the session's state first. At a permission prompt or a question Enter would
// pick the selected option, so everything that types on its own (the daemon's
// continue after a move or a reset, `continue`, the CI fix) refuses there and
// leaves the window untouched; only `send` from a person may answer it.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { InputLeases } from "../src/host/lease.js";
import type { TmuxHost } from "../src/host/tmux-host.js";
import { continueInto, SessionWaits, typeIntoHosted, type RuntimeOf } from "../src/commands/continue.js";
import { continueHosted } from "../src/daemon.js";
import { deliver } from "../src/commands/send.js";
import { runtimeOfKey } from "../src/hosted-state.js";
import { programStatusFile } from "../src/program-status.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-gate-"));
const me = { id: "cli-9", pid: process.pid, kind: "cli" };
const KEY = "claude/work/0b6f1c2e-1111-4222-8333-944455556601";

/** A hosted window stand-in showing an empty input line; records every tmux call. */
function fakeHost() {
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
  return { host, calls };
}

const at = (state: "needs-you" | "working" | "idle", waitsFor?: string): RuntimeOf => () => ({ state: { state, source: "host", observedAt: Date.now() }, ...(waitsFor ? { waitsFor } : {}) });
const typed = (calls: string[][]) => calls.filter((c) => c[0] === "send-keys" || c[0] === "load-buffer" || c[0] === "paste-buffer");

test("typeIntoHosted refuses a session that waits for the person and leaves its window and lease untouched", () => {
  const { host, calls } = fakeHost();
  const leases = new InputLeases(tmp());
  assert.throws(() => typeIntoHosted(host, leases, KEY, me, "Continue where you left off.", { runtimeOf: at("needs-you", "a permission prompt") }), (err: unknown) => {
    assert.ok(err instanceof SessionWaits);
    assert.match((err as Error).message, /waits for you at a permission prompt/);
    assert.match((err as Error).message, /nothing was typed/);
    return true;
  });
  assert.deepEqual(typed(calls), [], "no keystroke, no paste reached the window");
  assert.equal(leases.read(KEY), null, "the input lease was never taken");
});

test("typeIntoHosted types as before into a session that is idle, working, or whose state cannot be read", () => {
  const states: RuntimeOf[] = [at("idle"), at("working"), () => null, () => { throw new Error("unreadable"); }];
  for (const runtimeOf of states) {
    const { host, calls } = fakeHost();
    const leases = new InputLeases(tmp());
    typeIntoHosted(host, leases, KEY, me, "go on", { runtimeOf });
    assert.deepEqual(typed(calls), [["send-keys", "-t", "@1", "-l", "go on"], ["send-keys", "-t", "@1", "Enter"]]);
    assert.equal(leases.read(KEY), null, "the lease is released afterwards");
  }
});

test("only a person's own answer passes a waiting prompt: typeIntoHosted with answer, and send from the CLI", async () => {
  const one = fakeHost();
  typeIntoHosted(one.host, new InputLeases(tmp()), KEY, me, "1", { runtimeOf: at("needs-you"), answer: true });
  assert.equal(typed(one.calls).length, 2);
  // `continueInto` is what the daemon and `continue` call: it has no way to answer.
  const two = fakeHost();
  assert.throws(() => continueInto(two.host, new InputLeases(tmp()), KEY, me, "go on", { runtimeOf: at("needs-you") }), SessionWaits);
  assert.throws(() => continueInto(two.host, new InputLeases(tmp()), KEY, me, "go on", { runtimeOf: at("needs-you"), answer: true } as never), SessionWaits, "an answer smuggled past the type is ignored");
  assert.deepEqual(typed(two.calls), []);
});

test("send: a person answers through it; any other sender is refused with not_offered and nothing is typed", async () => {
  const person = fakeHost();
  const ok = await deliver(KEY, "yes", { source: "cli", wait: true, facts: { chat: false, hosted: true }, host: person.host, answer: true, runtimeOf: at("needs-you", "a question") });
  assert.equal(ok.status, "delivered");
  const auto = fakeHost();
  const r = await deliver(KEY, "fix the build", { source: "mcp", mode: "remote", wait: true, facts: { chat: false, hosted: true }, host: auto.host, runtimeOf: at("needs-you", "a question") });
  assert.deepEqual({ status: r.status, code: r.code, via: r.via }, { status: "refused", code: "not_offered", via: "host" });
  assert.match(r.reason, /waits for you at a question/);
  assert.deepEqual(typed(auto.calls), []);
});

test("the daemon's continue returns why it did not type at a waiting session, and cannot answer one", () => {
  const { host, calls } = fakeHost();
  const r = continueHosted(KEY, { host, leases: new InputLeases(tmp()), runtimeOf: at("needs-you", "a permission prompt") });
  assert.equal(typeof r, "string");
  assert.match(r as string, /waits for you at a permission prompt/);
  assert.deepEqual(typed(calls), []);
  const idle = fakeHost();
  assert.equal(continueHosted(KEY, { host: idle.host, leases: new InputLeases(tmp()), runtimeOf: at("idle") }), true);
  // Structural: the daemon reaches the hosted window only through continueInto, which takes no answer.
  const src = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/daemon.ts"), "utf8");
  assert.doesNotMatch(src, /typeIntoHosted/, "daemon.ts never calls the typing function that can answer");
  assert.doesNotMatch(src, /\banswer\s*:/, "daemon.ts never passes an answer");
  const cont = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/commands/continue.ts"), "utf8");
  const cli = cont.slice(cont.indexOf("export function cmdContinue"));
  assert.doesNotMatch(cli, /typeIntoHosted|\banswer\s*:/, "the continue CLI goes through continueInto too");
  const needs = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/commands/needs.ts"), "utf8");
  assert.doesNotMatch(needs, /typeIntoHosted|\banswer\s*:\s*true/, "the CI fix is an automated request: it never answers a prompt");
});

test("runtimeOfKey: a Claude prompt from the hooks or the host registry, a question in the transcript, a blocked Codex window", () => {
  const root = tmp();
  const cfg = path.join(root, "claude", "work", "config");
  const id = KEY.split("/")[2]!;
  fs.mkdirSync(path.join(cfg, "projects", "-w"), { recursive: true });
  const transcript = path.join(cfg, "projects", "-w", `${id}.jsonl`);
  fs.writeFileSync(transcript, `${JSON.stringify({ message: { content: [{ type: "text", text: "hi" }] } })}\n`);
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(transcript, old, old);
  const o = { root, configDirOf: () => cfg };
  // Nothing says it waits: idle (the transcript is an hour old).
  assert.equal(runtimeOfKey(KEY, o)?.state.state, "idle");
  // A permission prompt the hooks reported after the last transcript write.
  fs.mkdirSync(path.join(root, "events"), { recursive: true });
  const events = path.join(root, "events", "claude-work.jsonl");
  fs.writeFileSync(events, `${JSON.stringify({ event: "Notification", sessionId: id, notificationType: "permission_prompt", at: new Date().toISOString() })}\n`);
  const prompt = runtimeOfKey(KEY, o);
  assert.equal(prompt?.state.state, "needs-you");
  assert.equal(prompt?.waitsFor, "a permission prompt");
  // A limit that ended the turn is not a prompt: the resume after a reset must still type there.
  fs.writeFileSync(events, `${JSON.stringify({ event: "StopFailure", sessionId: id, error: "rate_limit", at: new Date().toISOString() })}\n`);
  assert.equal(runtimeOfKey(KEY, o)?.state.state, "idle");
  // An open AskUserQuestion in the transcript.
  fs.appendFileSync(transcript, `${JSON.stringify({ message: { content: [{ type: "tool_use", id: "tu1", name: "AskUserQuestion" }] } })}\n`);
  const q = runtimeOfKey(KEY, o);
  assert.equal(q?.state.state, "needs-you");
  assert.equal(q?.waitsFor, "a question");
  // The host registry's own `waiting`.
  fs.writeFileSync(transcript, "");
  fs.utimesSync(transcript, old, old);
  fs.writeFileSync(events, "");
  fs.mkdirSync(path.join(cfg, "sessions"));
  fs.writeFileSync(path.join(cfg, "sessions", `${process.pid}.json`), JSON.stringify({ sessionId: id, status: "waiting", statusUpdatedAt: Date.now() }));
  assert.deepEqual([runtimeOfKey(KEY, o)?.state.state, runtimeOfKey(KEY, o)?.waitsFor], ["needs-you", "a permission prompt"]);
  // A Codex window that reported `blocked` over OSC 7501 since its start.
  const cid = "0b6f1c2e-2222-4222-8333-944455556602";
  const ckey = `codex/work/${cid}`;
  const record = { record: () => ({ key: ckey, provider: "codex", account: "work", sessionId: cid, window: "@2", cwd: root, startedAt: new Date(Date.now() - 1000).toISOString() }) } as unknown as TmuxHost;
  fs.mkdirSync(path.dirname(programStatusFile(root, cid)), { recursive: true });
  fs.writeFileSync(programStatusFile(root, cid), JSON.stringify({ state: "blocked", at: Date.now() }));
  const cx = runtimeOfKey(ckey, { root, host: record });
  assert.equal(cx?.state.state, "needs-you");
  assert.match(cx?.waitsFor ?? "", /approval or a question/);
  // Unknown provider, unknown account: no word, so the caller keeps typing as before.
  assert.equal(runtimeOfKey("antigravity/work/x", { root }), null);
  assert.equal(runtimeOfKey("claude/nobody/x", { root, configDirOf: () => path.join(root, "nope") }), null);
});

/** A window someone typed into just now: the lease waits for quiet (G3), on the injected clock. */
function busyHost(activityMs: number) {
  const calls: string[][] = [];
  const host = {
    windowOf: () => "@1",
    run: (args: string[]) => {
      calls.push(args);
      if (args[0] === "list-clients") return { ok: true, out: `${Math.floor(activityMs / 1000)} @1\n`, err: "" };
      if (args[0] === "capture-pane") return { ok: true, out: "> ", err: "" };
      return { ok: true, out: "", err: "" };
    },
  } as unknown as TmuxHost;
  return { host, calls };
}
const enter = (calls: string[][]) => calls.some((c) => c[0] === "send-keys" && c.includes("Enter"));

test("a session that starts waiting during the draft wait gets no Enter: the state is read again after the wait", () => {
  let t = 1_800_000_000_000;
  let waited = false;
  const { host, calls } = busyHost(t);
  const leases = new InputLeases(tmp(), () => t, () => true, (ms) => {
    t += ms;
    waited = true;
  });
  const runtimeOf: RuntimeOf = () => (waited ? at("needs-you", "a permission prompt")(KEY) : at("idle")(KEY));
  assert.throws(() => continueInto(host, leases, KEY, me, "go on", { runtimeOf }), SessionWaits);
  assert.ok(waited, "the lease waited for quiet first");
  assert.equal(enter(calls), false, "no Enter reached the window");
  assert.deepEqual(typed(calls), [], "nothing was typed once the wait was over");
  assert.equal(leases.read(KEY), null, "the lease is released");
});

test("a prompt that opens while the text is typed: the text is taken back and Enter is never sent", () => {
  const { host, calls } = fakeHost();
  const leases = new InputLeases(tmp());
  // Waits from the moment the text reached the window on.
  const runtimeOf: RuntimeOf = () => (calls.some((c) => c[0] === "send-keys" && c[3] === "-l") ? at("needs-you", "a question")(KEY) : at("idle")(KEY));
  assert.throws(() => typeIntoHosted(host, leases, KEY, me, "go on", { runtimeOf }), (err: unknown) => err instanceof SessionWaits && /waits for you at a question/.test((err as Error).message));
  assert.equal(enter(calls), false);
  assert.deepEqual(typed(calls), [["send-keys", "-t", "@1", "-l", "go on"], ["send-keys", "-t", "@1", "-N", "5", "BSpace"]], "only what was typed here is cleared");
  assert.equal(leases.read(KEY), null);
});

test("a person's answer is not checked again: answer passes a prompt that is open the whole time", () => {
  const { host, calls } = fakeHost();
  typeIntoHosted(host, new InputLeases(tmp()), KEY, me, "1", { runtimeOf: at("needs-you"), answer: true });
  assert.equal(enter(calls), true);
});

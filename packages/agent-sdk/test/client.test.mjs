// The typed client over a fake runner that replays recorded bridge lines: every
// operation is one Nexus call, commands go to the held bridge's stdin, malformed
// lines are reported in the stream, and what Nexus does not offer yet answers
// `unsupported` with its step.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createClient, replayRunner, ROADMAP } from "../src/index.ts";

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const CHAT = fs.readFileSync(path.join(FIX, "claude-chat.jsonl"), "utf8").split("\n").filter(Boolean);
const KEY = "claude/work/0b6f3c1e-2d4a-4e8f-9a51-7c2d1e0f4a11";

async function drain(session) {
  const out = [];
  for await (const r of session.lines()) out.push(r);
  return out;
}

test("resume holds `bridge <key>`, streams every recorded line, and writes commands as contract lines", async () => {
  const runner = replayRunner({ streams: { [`bridge ${KEY} --mode plan`]: CHAT } });
  const client = createClient({ runner });
  const r = client.resume(KEY, { mode: "plan" });
  assert.equal(r.ok, true);
  const s = r.value;
  s.send("write hello.txt", { input: { mode: "voice", seen: true } });
  s.send("and then this");
  s.approve("req_1");
  s.answer("q1", { "Commit it?": "no" });
  s.deny("req_2", "not now");
  s.interrupt();
  s.steer("faster");
  s.setMode("acceptEdits");
  s.setModel("claude-sonnet-4-5");
  const got = await drain(s);
  assert.equal(got.length, CHAT.length);
  assert.ok(got.every((x) => x.ok && x.notes.length === 0));
  assert.deepEqual(got.map((x) => x.line), CHAT.map((l) => JSON.parse(l)));
  const exit = await s.close();
  assert.deepEqual(exit, { code: 0, stderr: "" });
  assert.deepEqual(runner.written[`bridge ${KEY} --mode plan`].map((l) => JSON.parse(l)), [
    { cmd: "send", text: "write hello.txt", input: { mode: "voice", seen: false } },
    { cmd: "send", text: "and then this", input: { mode: "remote", seen: false } },
    { cmd: "approve", id: "req_1" },
    { cmd: "answer", id: "q1", answers: { "Commit it?": "no" } },
    { cmd: "deny", id: "req_2", message: "not now" },
    { cmd: "interrupt" },
    { cmd: "steer", text: "faster", input: { mode: "remote", seen: false } },
    { cmd: "set-mode", mode: "acceptEdits" },
    { cmd: "set-model", model: "claude-sonnet-4-5" },
    { cmd: "close", reason: "user" },
  ]);
});

test("approve never sends always: the SDK is a door, and only the chat view adds an always-allow rule", () => {
  const runner = replayRunner({ streams: { [`bridge ${KEY}`]: [] } });
  const s = createClient({ runner }).resume(KEY).value;
  s.approve("req_1", { always: true });
  assert.deepEqual(JSON.parse(runner.written[`bridge ${KEY}`][0]), { cmd: "approve", id: "req_1" });
});

test("start runs `bridge --new` with the options asked, and learns its key from the lines", async () => {
  const args = `bridge --new work --cwd /work --provider claude --mode default --model m --no-worktree`;
  const runner = replayRunner({ streams: { [args]: CHAT } });
  const r = createClient({ runner }).start({ cwd: "/work", profile: "work", provider: "claude", mode: "default", model: "m", worktree: false });
  assert.equal(r.ok, true);
  assert.equal(r.value.key, null);
  await drain(r.value);
  assert.equal(r.value.key, KEY);
  assert.deepEqual(runner.calls, [args]);
});

test("a malformed line in the stream is reported in place, not thrown away, and the stream goes on", async () => {
  const planted = [CHAT[0], '{"event":{"t":"message","id":"x"}}', "garbage", '{"v":2,"bridge":"exit","code":0}', '{"bridge":"heartbeat"}', ...CHAT.slice(1)];
  const runner = replayRunner({ streams: { [`bridge ${KEY}`]: planted } });
  const got = await drain(createClient({ runner }).resume(KEY).value);
  assert.equal(got.length, planted.length);
  assert.deepEqual(
    got.slice(1, 5).map((x) => [x.ok, x.reason, x.text]),
    [
      [false, "malformed", planted[1]],
      [false, "not-json", "garbage"],
      [false, "version", planted[3]],
      [false, "unknown-bridge", planted[4]],
    ],
  );
  assert.match(got[1].errors.join("; "), /role is missing/);
  assert.ok(got.slice(5).every((x) => x.ok));
});

test("lines() has one reader", () => {
  const s = createClient({ runner: replayRunner({ streams: { [`bridge ${KEY}`]: [] } }) }).resume(KEY).value;
  s.lines();
  assert.throws(() => s.lines(), /one reader/);
});

test("list reads `sessions --json`, keys each row, and reports rows it cannot read", async () => {
  const rows = [{ provider: "claude", profile: "work", sessionId: "s1", cwd: "/w", live: true, extra: { a: 1 } }, { provider: "codex", profile: "home" }, 7];
  const runner = replayRunner({ runs: { "sessions --provider codex --json": { stdout: JSON.stringify(rows) } } });
  const r = await createClient({ runner }).list({ provider: "codex" });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.sessions, [{ ...rows[0], key: "claude/work/s1" }]);
  assert.deepEqual(r.value.skipped, [
    { index: 1, reason: "missing sessionId" },
    { index: 2, reason: "the row is not an object" },
  ]);
});

test("list takes a per-account row limit as --recent, after the provider, and nothing changes without it", async () => {
  const runner = replayRunner({ runs: { "sessions --provider codex --recent 500 --json": { stdout: "[]" }, "sessions --recent 500 --json": { stdout: "[]" } } });
  const client = createClient({ runner });
  assert.equal((await client.list({ provider: "codex", limit: 500 })).ok, true);
  assert.equal((await client.list({ limit: 500 })).ok, true);
});

test("a failed or non-JSON Nexus answer is an error with what Nexus said", async () => {
  const runner = replayRunner({ runs: { "sessions --json": { stdout: "not json" }, "timeline nope --json": { code: 1, stderr: "agent-nexus: no Claude or Codex session nope\n" } } });
  const client = createClient({ runner });
  const a = await client.list();
  assert.deepEqual(a, { ok: false, error: { kind: "malformed", operation: "list", message: "agent-nexus did not answer JSON", text: "not json" } });
  const b = await client.history("nope");
  assert.equal(b.ok, false);
  assert.equal(b.error.kind, "failed");
  assert.equal(b.error.code, 1);
  assert.equal(b.error.message, "agent-nexus: no Claude or Codex session nope");
});

test("history reads `timeline --json` pages, each event through the reader", async () => {
  const page = { key: KEY, provider: "claude", version: "2.1.316", newerThanFixtures: false, events: [JSON.parse(CHAT[2]).event, { t: "message", id: "m" }, { t: "tool.progress", id: "p" }], hasMore: false };
  const runner = replayRunner({ runs: { [`timeline ${KEY} --json --limit 3 --before 10`]: { stdout: JSON.stringify(page) } } });
  const r = await createClient({ runner }).history(KEY, { limit: 3, before: 10 });
  assert.equal(r.ok, true);
  assert.equal(r.value.version, "2.1.316");
  assert.equal(r.value.hasMore, false);
  assert.deepEqual(r.value.events.map((e) => (e.ok ? e.line.event.t : e.reason)), ["message", "malformed", "unknown"]);
});

test("operations Nexus does not offer yet answer unsupported with their step, and call nothing", async () => {
  const runner = replayRunner({});
  const client = createClient({ runner });
  const cases = [
    [client.start({ cwd: "/w", idempotencyKey: "k1" }), "start", "4.4"],
    [await client.send(KEY, "hi", { input: { mode: "voice", seen: true } }), "send", "7, 8"],
    [await client.answer(KEY, { question: "q1", answers: { a: "b" } }), "answer", "3.2"],
  ];
  for (const [r, operation, step] of cases) {
    assert.equal(r.ok, false);
    assert.equal(r.error.kind, "unsupported");
    assert.equal(r.error.operation, operation);
    assert.equal(r.error.step, step);
    assert.ok(r.error.message.includes(ROADMAP) && r.error.message.includes(`step ${step}`), r.error.message);
  }
  assert.deepEqual(runner.calls, []);
});

test("an approval answered from outside goes through `needs allow|deny --json`; exit 2 is a rejected ack, not a failure", async () => {
  const runner = replayRunner({
    runs: {
      [`needs allow ${KEY} req_1 --json`]: { stdout: '{"status":"applied","reason":"allowed once"}\n' },
      [`needs deny ${KEY} req_2 --json`]: { code: 2, stdout: '{"status":"rejected","reason":"too old"}\n' },
      [`needs deny ${KEY} req_3 --json`]: { code: 1, stderr: "agent-nexus: usage\n" },
    },
  });
  const client = createClient({ runner });
  assert.deepEqual(await client.answer(KEY, { approval: "req_1", decision: "allow" }), { ok: true, value: { status: "applied", reason: "allowed once" } });
  assert.deepEqual(await client.answer(KEY, { approval: "req_2", decision: "deny" }), { ok: true, value: { status: "rejected", reason: "too old" } });
  const failed = await client.answer(KEY, { approval: "req_3", decision: "deny" });
  assert.equal(failed.ok, false);
  assert.equal(failed.error.kind, "failed");
});

test("a held session labels every message as outside input; a typed label is never written", () => {
  const runner = replayRunner({ streams: { [`bridge ${KEY}`]: [] } });
  const s = createClient({ runner }).resume(KEY).value;
  s.send("plain");
  s.steer("plain steer");
  s.send("claims typed", { input: { mode: "typed", seen: true } });
  s.send("garbage label", { input: { mode: "keyboard", seen: "yes" } });
  s.send("from mcp", { input: { mode: "mcp", seen: false, extra: 1 } });
  s.steer("read aloud", { input: { mode: "voice", seen: true } });
  const OUT = { mode: "remote", seen: false };
  assert.deepEqual(runner.written[`bridge ${KEY}`].map((l) => JSON.parse(l)), [
    { cmd: "send", text: "plain", input: OUT },
    { cmd: "steer", text: "plain steer", input: OUT },
    { cmd: "send", text: "claims typed", input: OUT },
    { cmd: "send", text: "garbage label", input: OUT },
    { cmd: "send", text: "from mcp", input: { mode: "mcp", seen: false } },
    { cmd: "steer", text: "read aloud", input: { mode: "voice", seen: false } },
  ]);
});

test("send to a session not held runs `send <key> - --json` with the text on stdin; exit 0, 1 and 2 read as the door's answer", async () => {
  const door = (status, extra = {}) => JSON.stringify({ v: 1, op: "send", key: KEY, via: "chat", status, reason: `r-${status}`, input: { mode: "remote", seen: false }, ...extra }) + "\n";
  const runner = replayRunner({
    runs: {
      [`send ${KEY} - --json`]: { stdout: door("delivered") },
      [`send ${KEY} - --json --no-wait`]: { stdout: door("queued") },
      [`send refused/k/1 - --json`]: { code: 1, stdout: JSON.stringify({ v: 1, op: "send", key: "refused/k/1", via: null, status: "refused", code: "not_offered", reason: "host it first" }) + "\n" },
      [`send expired/k/1 - --json`]: { code: 2, stdout: JSON.stringify({ v: 1, op: "send", key: "expired/k/1", via: "chat", status: "expired", reason: "withdrawn" }) + "\n" },
      [`send usage/k/1 - --json`]: { code: 1, stderr: "agent-nexus: usage: agent-nexus send <session> <text|->\n" },
      [`send odd/k/1 - --json`]: { code: 1, stdout: JSON.stringify({ v: 1, op: "send", key: "odd/k/1", via: "chat", status: "delivered", reason: "x" }) + "\n" },
    },
  });
  const client = createClient({ runner });
  const a = await client.send(KEY, "-n looks like a flag\nand two lines");
  assert.equal(a.ok, true);
  assert.equal(a.value.status, "delivered");
  assert.deepEqual(a.value.input, { mode: "remote", seen: false });
  assert.deepEqual(runner.stdin[`send ${KEY} - --json`], ["-n looks like a flag\nand two lines"]);
  assert.equal((await client.send(KEY, "later", { wait: false })).value.status, "queued");
  const r = await client.send("refused/k/1", "x");
  assert.deepEqual([r.ok, r.value.status, r.value.code], [true, "refused", "not_offered"]);
  assert.equal((await client.send("expired/k/1", "x")).value.status, "expired");
  const u = await client.send("usage/k/1", "x");
  assert.deepEqual([u.ok, u.error.kind, u.error.code], [false, "failed", 1]);
  assert.match(u.error.message, /usage/);
  const o = await client.send("odd/k/1", "x");
  assert.deepEqual([o.ok, o.error.kind], [false, "malformed"]);
  // The CLI labels every message remote and unseen; the same label asked for is fine.
  assert.equal((await client.send(KEY, "y", { input: { mode: "remote", seen: false } })).ok, true);
});

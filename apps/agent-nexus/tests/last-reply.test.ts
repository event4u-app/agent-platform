import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { LAST_REPLY_CAP, LAST_REPLY_TAIL, lastReplyFromText, readLastReply } from "../src/timeline/last-reply.js";

// road-to-the-workbench-second-pass 6.3: the session list's last-reply line, a bounded tail use of the
// ADR-010 timeline reader. Only the newest assistant text, redacted and capped; never tool output, thinking
// or a prompt; anything it cannot read is no preview, never an error.

const FIX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../tests/fixtures/timeline");
const fixture = () => fs.readFileSync(path.join(FIX, "claude-2.1.316.jsonl"), "utf8");
const line = (o: object) => JSON.stringify(o) + "\n";
const said = (text: string, at = "2026-12-08T10:00:00.000Z", id = "m-new") =>
  line({ type: "assistant", uuid: `${id}-u`, timestamp: at, message: { id, role: "assistant", content: [{ type: "text", text }] } });
const toolOnly = line({ type: "assistant", uuid: "t-u", timestamp: "2026-12-08T11:00:00.000Z", message: { id: "t", role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "cat secrets.txt" } }] } })
  + line({ type: "user", uuid: "r-u", timestamp: "2026-12-08T11:00:01.000Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tu1", content: "TOOL OUTPUT NEVER SHOWN" }] } });
const thinking = line({ type: "assistant", uuid: "th-u", timestamp: "2026-12-08T11:00:02.000Z", message: { id: "th", role: "assistant", content: [{ type: "thinking", thinking: "PRIVATE THOUGHT" }] } });
const prompt = line({ type: "user", uuid: "p-u", timestamp: "2026-12-08T11:00:03.000Z", message: { role: "user", content: "USER PROMPT NEVER SHOWN" } });

test("the recorded transcript: the newest assistant text wins, with its own time", () => {
  const r = lastReplyFromText(fixture())!;
  assert.match(r.text, /^The folder contains one file, `notes\.md`\./);
  assert.equal(r.at, Date.parse("2026-11-03T02:46:38.362Z"));
});

test("a tool-only, thinking-only or prompt tail steps back to the last text", () => {
  const r = lastReplyFromText(fixture() + said("Earlier answer.") + toolOnly + thinking + prompt)!;
  assert.equal(r.text, "Earlier answer.");
  assert.equal(r.at, Date.parse("2026-12-08T10:00:00.000Z"));
  for (const never of ["TOOL OUTPUT", "PRIVATE THOUGHT", "USER PROMPT", "cat secrets"]) assert.ok(!r.text.includes(never), never);
});

test("whitespace collapses, secrets are masked before the cap, the cap adds an ellipsis", () => {
  const key = `sk-ant-${"a".repeat(30)}`;
  assert.equal(lastReplyFromText(said(`Use\n\n  ${key}   now`))!.text, "Use [redacted] now");
  const long = lastReplyFromText(said("word ".repeat(100)))!;
  assert.ok(long.text.length <= LAST_REPLY_CAP && long.text.length > LAST_REPLY_CAP - 6, String(long.text.length));
  assert.ok(long.text.endsWith("…"));
  // A token cut by the cap is never left half readable: it was masked first.
  const cut = lastReplyFromText(said(`${"x ".repeat(65)}${key}`))!;
  assert.ok(!cut.text.includes("sk-ant"), cut.text);
});

test("malformed lines are skipped; a line without a time has at: null", () => {
  const noTime = line({ type: "assistant", uuid: "n-u", message: { id: "n", role: "assistant", content: [{ type: "text", text: "No time here." }] } });
  const r = lastReplyFromText(`{not json\n${said("ok")}\u0000garbage\n${noTime}{"type":"assistant"`)!;
  // No time of its own: the preview shows, but the reply has no time to be newer than a mark (never unread).
  // The transcript's mtime is not its time: a prompt appended later would make an old reply look new.
  assert.deepEqual(r, { text: "No time here.", at: null });
  assert.equal(lastReplyFromText("{broken\n\n"), null);
  assert.equal(lastReplyFromText(toolOnly + prompt), null);
});

test("a credential named in prose is masked in both languages, before the cap; ordinary prose is untouched", () => {
  const cases: [string, string][] = [
    ["The database password is S3cret!42", "The database password is [redacted]"],
    ["Das Passwort ist S3cret!42 und gilt bis morgen.", "Das Passwort ist [redacted] und gilt bis morgen."],
    ["Set DB_PASSWORD=hunter2 in .env", "Set DB_PASSWORD=[redacted] in .env"],
    ["passwd: tr0ub4dor", "passwd: [redacted]"],
    ["pwd = abc123", "pwd = [redacted]"],
    ["The client secret: c0ffee-beans", "The client secret: [redacted]"],
    ["Your token is \"abc.def\" now", "Your token is [redacted] now"],
    ["API key: AKIA1234", "API key: [redacted]"],
    ["apikey=xyz789", "apikey=[redacted]"],
    ["Private key: -----BEGIN", "Private key: [redacted]"],
    ["Die Credentials sind admin/admin", "Die Credentials sind [redacted]"],
    ["Das Kennwort lautet Sommer2026", "Das Kennwort lautet [redacted]"],
    ["credential: admin/admin", "credential: [redacted]"],
    ["Mein Token ist 9f8e7d", "Mein Token ist [redacted]"],
  ];
  for (const [said_, want] of cases) assert.equal(lastReplyFromText(said(said_))!.text, want, said_);
  for (const prose of [
    "I updated the login form and the tests pass.",
    "The token budget is fine; read the secrets guide and the password reset docs.",
    "Ich habe das Passwort-Formular überarbeitet, die Tests laufen.",
  ]) assert.equal(lastReplyFromText(said(prose))!.text, prose, prose);
  // Masked before the cap: a value the cap would otherwise leave readable is gone.
  const cut = lastReplyFromText(said(`${"x ".repeat(62)}password: hunter2hunter2`))!;
  assert.ok(!cut.text.includes("hunter"), cut.text);
});

test("the cap counts code points and never splits a surrogate pair", () => {
  const r = lastReplyFromText(said("ab ".repeat((LAST_REPLY_CAP - 2) / 2).slice(0, LAST_REPLY_CAP - 2) + "😀".repeat(5)))!;
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(r.text), JSON.stringify(r.text));
  assert.ok(Array.from(r.text).length <= LAST_REPLY_CAP, String(Array.from(r.text).length));
  assert.ok(r.text.endsWith("…"));
});

test("a sidechain line (a subagent's turn inside the parent) is not the session's reply", () => {
  const side = line({ type: "assistant", isSidechain: true, uuid: "s-u", timestamp: "2026-12-08T12:00:00.000Z", message: { id: "s", role: "assistant", content: [{ type: "text", text: "subagent text" }] } });
  assert.equal(lastReplyFromText(said("Main answer.") + side)!.text, "Main answer.");
});

test("the file read is a bounded tail of whole lines; codex, missing and empty files give null", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-lastreply-")));
  try {
    const file = path.join(dir, "s.jsonl");
    // An old answer far outside the tail, the newest one inside it.
    fs.writeFileSync(file, said("Too old to read.", "2026-12-01T00:00:00.000Z", "old") + "x".repeat(LAST_REPLY_TAIL * 2) + "\n" + said("Newest.", "2026-12-08T09:00:00.000Z"));
    assert.deepEqual(readLastReply("claude", file), { text: "Newest.", at: Date.parse("2026-12-08T09:00:00.000Z") });
    const tooFar = path.join(dir, "far.jsonl");
    fs.writeFileSync(tooFar, said("Only far away.") + toolOnly.repeat(Math.ceil((LAST_REPLY_TAIL * 2) / toolOnly.length)));
    assert.equal(readLastReply("claude", tooFar), null, "nothing in the tail: no preview rather than a longer read");
    fs.writeFileSync(path.join(dir, "empty.jsonl"), "");
    assert.equal(readLastReply("claude", path.join(dir, "empty.jsonl")), null);
    assert.equal(readLastReply("claude", path.join(dir, "missing.jsonl")), null);
    assert.equal(readLastReply("codex", file), null);
    // A window that starts exactly on a line start keeps that first line whole.
    const exact = path.join(dir, "exact.jsonl");
    const bare = JSON.parse(said("Starts on the boundary.", "2026-12-08T07:00:00.000Z"));
    const padTo = (n: number) => {
      const o = { ...bare, pad: "" };
      o.pad = "p".repeat(n - (JSON.stringify(o) + "\n").length);
      return JSON.stringify(o) + "\n";
    };
    const tail = padTo(LAST_REPLY_TAIL);
    assert.equal(Buffer.byteLength(tail), LAST_REPLY_TAIL);
    fs.writeFileSync(exact, "x".repeat(500) + "\n" + tail);
    assert.deepEqual(readLastReply("claude", exact), { text: "Starts on the boundary.", at: Date.parse("2026-12-08T07:00:00.000Z") });
    // One byte more: the window starts mid-line, that piece is dropped (nothing else in it → null).
    const mid = path.join(dir, "mid.jsonl");
    fs.writeFileSync(mid, "x".repeat(500) + "\n" + padTo(LAST_REPLY_TAIL + 1));
    assert.equal(readLastReply("claude", mid), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the per-file cache notices a replaced file of the same size and restored mtime", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-lastreply-cache-")));
  try {
    const file = path.join(dir, "s.jsonl");
    fs.writeFileSync(file, said("First answer AAAA."));
    const T = new Date("2026-12-01T00:00:00.000Z");
    fs.utimesSync(file, T, T);
    const before = fs.statSync(file);
    assert.equal(readLastReply("claude", file)!.text, "First answer AAAA.");
    // Replaced: same byte count, the old mtime put back.
    const other = path.join(dir, "other.jsonl");
    fs.writeFileSync(other, said("Other answer BBBB."));
    fs.renameSync(other, file);
    fs.utimesSync(file, T, T);
    const after = fs.statSync(file);
    assert.equal(after.size, before.size);
    assert.equal(after.mtimeMs, before.mtimeMs);
    assert.equal(readLastReply("claude", file)!.text, "Other answer BBBB.");
    // Rewritten in place, same size, mtime restored: ctime still moves. The rewrite waits for the clock
    // to pass the last change: Windows stamps ctime from a clock that ticks about every 15.6 ms, so a
    // rewrite inside the same tick keeps the old ctime and the case would test nothing.
    const changedAt = fs.statSync(file).ctimeMs;
    while (Date.now() <= changedAt + 50) {}
    fs.writeFileSync(file, said("Third answer CCCC."));
    assert.notEqual(fs.statSync(file).ctimeMs, changedAt, "ctime moved, so the case is real");
    fs.utimesSync(file, T, T);
    assert.equal(readLastReply("claude", file)!.text, "Third answer CCCC.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sessions --json carries lastReply for a listed Claude row", () => {
  const h = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-lastreply-cli-")));
  try {
    const cfg = path.join(h, "claude", "work", "config");
    const dir = path.join(cfg, "projects", "-work-fx");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
    const head = line({ type: "user", uuid: "u1", timestamp: "2026-12-08T08:00:00.000Z", cwd: "/work/fx", sessionId: "aaaa-1", message: { role: "user", content: "hello" } });
    fs.writeFileSync(path.join(dir, "aaaa-1.jsonl"), head + said("All <b>done</b>.", "2026-12-08T08:00:05.000Z"));
    fs.writeFileSync(path.join(dir, "bbbb-2.jsonl"), head.replace(/aaaa-1/g, "bbbb-2"));
    const mod = new URL("../src/commands/sessions.js", import.meta.url).href;
    const code = `const { cmdSessions } = await import(${JSON.stringify(mod)}); await cmdSessions("claude", false, undefined, { json: true });`;
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, AGENT_SWITCH_HOME: h }, encoding: "utf8", timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    const rows = JSON.parse(r.stdout) as { sessionId: string; lastReply?: { text: string; at: number } | null }[];
    const a = rows.find((x) => x.sessionId === "aaaa-1")!;
    assert.deepEqual(a.lastReply, { text: "All <b>done</b>.", at: Date.parse("2026-12-08T08:00:05.000Z") });
    assert.equal(rows.find((x) => x.sessionId === "bbbb-2")!.lastReply, null, "no assistant text yet: null");
  } finally {
    fs.rmSync(h, { recursive: true, force: true });
  }
});

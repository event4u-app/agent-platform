import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-mailapp-"));
const { MailApp, MailAppSource, AUTOMATION_FIX } = await import("../src/mail/mailapp.js");
const { MailAuthError } = await import("../src/login-mail.js");

const ADDR = "me@example.com";
const LINK = "https://claude.ai/magic-link#SECRETLINKTOKEN123:b3duZXI=";
const SINCE = new Date("2026-11-29T10:00:00.000Z");
const RECEIVED = "2026-11-29T10:01:00.000Z";
const source = (link = LINK) => ["Authentication-Results: mx.example; dmarc=pass header.from=mail.anthropic.com", "From: Anthropic <no-reply@mail.anthropic.com>", `To: ${ADDR}`, "Content-Type: text/html; charset=utf-8", "", `<a href="${link}">Sign in</a>`].join("\r\n");

interface Call {
  args: string[];
}
/** A fake `osascript`: answers `running()` and the script's ops from `answer`. */
function fakeMail(answer: (op: string, args: string[]) => { code?: number; stdout?: string; stderr?: string }, o: { running?: boolean } = {}) {
  const calls: Call[] = [];
  let running = o.running ?? true;
  let launched = 0;
  const mail = new MailApp({
    run: async (args) => {
      calls.push({ args });
      const script = args[3]!;
      if (script.includes(".running()") && !script.includes("function run")) return { code: 0, stdout: running ? "true\n" : "false\n", stderr: "" };
      const r = answer(args[4]!, args.slice(5));
      return { code: r.code ?? 0, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    },
    launch: async () => {
      launched++;
      running = true;
    },
    sleep: async () => {},
  });
  return { mail, calls, launched: () => launched };
}

test("check passes only a validated address, the time and the allow-listed domains, each as one argv entry, and picks the link", async () => {
  const f = fakeMail((op) => (op === "check" ? { stdout: JSON.stringify([{ id: "abc@mail.anthropic.com", from: "no-reply@mail.anthropic.com", to: [ADDR], received: RECEIVED, source: source() }]) } : {}));
  const msgs = await f.mail.check(ADDR, SINCE, true);
  const call = f.calls.find((c) => c.args[4] === "check")!;
  assert.deepEqual(call.args.slice(0, 3), ["-l", "JavaScript", "-e"]);
  assert.deepEqual(call.args.slice(4), ["check", ADDR, String(SINCE.getTime()), "1", "anthropic.com,mail.anthropic.com"]);
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0]!.id, `mailapp:${Date.parse(RECEIVED)}:abc@mail.anthropic.com`);

  assert.equal(msgs[0]!.provenance, "untrusted", "every message Mail hands over is labelled untrusted");
  assert.equal(msgs[0]!.authserv, undefined, "Mail names no receiving server");

  // 8.3: without a known receiving server no Authentication-Results counts, so the sender stays unverified and no link is picked automatically.
  const link = await new MailAppSource(f.mail).waitForLink(ADDR, SINCE, { now: () => new Date("2026-11-29T10:02:00Z"), sleep: async () => {}, timeoutMs: 0 });
  assert.equal(link, null);

  const none = fakeMail(() => ({ stdout: "[]" }));
  assert.deepEqual(await none.mail.check('x"; do shell script "rm -rf ~"; "', SINCE, false), [], "an address that does not validate never reaches the script");
  assert.equal(none.calls.length, 0);
});

test("the script's answer is re-checked: a look-alike sender or a foreign link yields nothing", async () => {
  const f = fakeMail(() => ({ stdout: JSON.stringify([{ id: "x@y", from: "no-reply@anthropic.com.evil.example", to: [ADDR], received: RECEIVED, source: source() }, { id: "y@z", from: "no-reply@mail.anthropic.com", to: [ADDR], received: RECEIVED, source: source("https://evil.example/magic-link") }]) }));
  const link = await new MailAppSource(f.mail).waitForLink(ADDR, SINCE, { timeoutMs: 0, now: () => new Date("2026-11-29T10:02:00Z") });
  assert.equal(link, null);
});

test("Mail not running: started hidden first, never quit", async () => {
  const f = fakeMail(() => ({ stdout: "[]" }), { running: false });
  await f.mail.check(ADDR, SINCE, false);
  assert.equal(f.launched(), 1);
  assert.ok(!f.calls.some((c) => c.args.join(" ").includes("quit")));
});

test("a refused Apple Event is MailAuthError naming where to allow it; the wait ends at once", async () => {
  const f = fakeMail(() => ({ code: 1, stderr: "execution error: Error: Not authorized to send Apple events to Mail. (-1743)" }));
  await assert.rejects(f.mail.accounts(), (e: Error) => e instanceof MailAuthError && e.message === AUTOMATION_FIX);
  await assert.rejects(new MailAppSource(f.mail).waitForLink(ADDR, SINCE), MailAuthError);
});

test("a slow or busy Mail keeps the wait going until its deadline", async () => {
  let n = 0;
  const f = fakeMail(() => (++n < 3 ? { code: 1, stderr: "AppleEvent timed out (-1712)" } : { stdout: JSON.stringify([{ id: "abc@x", from: "no-reply@mail.anthropic.com", to: [ADDR], received: RECEIVED, source: source() }]) }));
  let t = new Date("2026-11-29T10:02:00Z").getTime();
  const link = await new MailAppSource(f.mail).waitForLink(ADDR, SINCE, { now: () => new Date(t), sleep: async (ms) => void (t += ms), timeoutMs: 60_000 });
  // The wait outlasts the timeouts; the mail it then reads has no verified sender (8.3), so the wait ends at its deadline.
  assert.equal(link, null);
  assert.ok(n > 3, `Mail was asked ${n} times`);
});

test("remove finds exactly that message by its arrival time and Message-ID; an account that erases deleted mail keeps it", async () => {
  const f = fakeMail((op, args) => (op === "remove" ? { stdout: JSON.stringify(args[0] === "keep@x" ? { removed: false, reason: "erases" } : { removed: true }) } : {}));
  await f.mail.remove(`mailapp:${Date.parse(RECEIVED)}:abc@mail.anthropic.com`);
  assert.deepEqual(f.calls.find((c) => c.args[4] === "remove")!.args.slice(4), ["remove", "abc@mail.anthropic.com", String(Date.parse(RECEIVED))]);
  await assert.rejects(f.mail.remove(`mailapp:${Date.parse(RECEIVED)}:keep@x`), /stays where it is/);
  const before = f.calls.length;
  await f.mail.remove("imap:1:2");
  await f.mail.remove("mailapp:notanumber:x@y");
  assert.equal(f.calls.length, before, "an id that is not ours makes no call");
});

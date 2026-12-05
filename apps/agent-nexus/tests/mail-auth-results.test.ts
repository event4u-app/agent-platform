import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-authres-"));
process.env.AGENT_SWITCH_HOME = home;
const { senderIntegrity, labelMail, EXCHANGE_ONLINE } = await import("../src/mail/auth-results.js");
const { pickLoginLink, GraphMailSource } = await import("../src/login-mail.js");
const { GmailMailSource, gmailToMailMessage } = await import("../src/mail/gmail.js");
const { parseMessage } = await import("../src/mail/mime.js");

const FROM = "no-reply@mail.anthropic.com";
const GMAIL_PASS = "mx.google.com; dkim=pass header.i=@mail.anthropic.com header.s=s1 header.b=abc; spf=pass (google.com: domain of bounce@mail.anthropic.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=bounce@mail.anthropic.com; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=mail.anthropic.com";
// Exchange Online stamps no authserv-id.
const MS_PASS = "spf=pass (sender IP is 1.2.3.4) smtp.mailfrom=mail.anthropic.com; dkim=pass (signature was verified) header.d=mail.anthropic.com;dmarc=pass action=none header.from=mail.anthropic.com;compauth=pass reason=100";

// ---------- the header, pure ----------

test("an aligned dmarc=pass from the receiving server verifies the sender (Gmail and Microsoft shapes)", () => {
  assert.deepEqual(senderIntegrity(FROM, [GMAIL_PASS], { authservId: "mx.google.com" }), { verified: true, method: "dmarc", reason: "dmarc=pass for mail.anthropic.com" });
  assert.equal(senderIntegrity(FROM, [MS_PASS], { authservId: EXCHANGE_ONLINE }).verified, true);
  assert.equal(senderIntegrity("No-Reply@Mail.Anthropic.COM", [GMAIL_PASS], { authservId: "mx.google.com" }).verified, true);
});

test("dkim=pass or spf=pass verifies only when its domain is aligned with the From domain", () => {
  const mx = { authservId: "mx.example" };
  assert.equal(senderIntegrity(FROM, ["mx.example; dkim=pass header.d=anthropic.com"], mx).method, "dkim");
  assert.equal(senderIntegrity(FROM, ["mx.example; spf=pass smtp.mailfrom=bounces@mail.anthropic.com"], mx).method, "spf");
  assert.equal(senderIntegrity(FROM, ["mx.example; dkim=pass header.d=evil.example"], mx).verified, false);
  assert.equal(senderIntegrity(FROM, ["mx.example; spf=pass smtp.mailfrom=evil.example"], mx).verified, false);
  assert.equal(senderIntegrity(FROM, ["mx.example; dkim=pass header.d=com"], mx).verified, false, "a bare public suffix aligns with nothing");
});

test("a spoofed From is not verified: dmarc=fail, a look-alike domain, a pass for another domain", () => {
  const fail = senderIntegrity(FROM, ["mx.google.com; dkim=pass header.d=evil.example; spf=pass smtp.mailfrom=evil.example; dmarc=fail (p=REJECT) header.from=mail.anthropic.com"], { authservId: "mx.google.com" });
  assert.equal(fail.verified, false);
  assert.match(fail.reason, /dmarc=fail/);
  assert.equal(senderIntegrity(FROM, ["mx.example; dmarc=pass header.from=mail.anthropic.com.evil.example"], { authservId: "mx.example" }).verified, false);
  assert.equal(senderIntegrity("no-reply@anthropic.com.evil.example", [GMAIL_PASS], { authservId: "mx.google.com" }).verified, false);
  // A failing DMARC is not rescued by a passing method further along.
  assert.equal(senderIntegrity(FROM, ["mx.example; dmarc=fail header.from=mail.anthropic.com; dkim=pass header.d=mail.anthropic.com"], { authservId: "mx.example" }).verified, false);
});

test("no Authentication-Results header, or none from the expected server, leaves the sender untrusted", () => {
  for (const h of [undefined, null, []]) {
    const r = senderIntegrity(FROM, h);
    assert.equal(r.verified, false);
    assert.match(r.reason, /no Authentication-Results/);
  }
  assert.equal(senderIntegrity(FROM, ["evil.example; dmarc=pass header.from=mail.anthropic.com"], { authservId: "mx.google.com" }).verified, false);
  assert.equal(senderIntegrity(null, [GMAIL_PASS]).verified, false);
  assert.equal(senderIntegrity(FROM, ["garbage without structure"]).verified, false);
});

test("only the receiving server's own header counts: a pass planted lower in the message is ignored", () => {
  const receiver = "mx.google.com; dkim=none; spf=softfail smtp.mailfrom=evil.example; dmarc=fail header.from=mail.anthropic.com";
  const planted = "mx.google.com; dmarc=pass header.from=mail.anthropic.com";
  assert.equal(senderIntegrity(FROM, [receiver, planted], { authservId: "mx.google.com" }).verified, false);
  assert.equal(senderIntegrity(FROM, [receiver, planted]).verified, false);
});

test("comments and quoted strings may hold ; and = without changing the verdict", () => {
  assert.equal(senderIntegrity(FROM, ['mx.example; spf=fail (a; dmarc=pass header.from=mail.anthropic.com) smtp.mailfrom="x;y@evil.example"'], { authservId: "mx.example" }).verified, false);
  assert.equal(senderIntegrity(FROM, ["mx.example 1; dmarc=pass (nested (comment; here)) header.from=mail.anthropic.com"], { authservId: "mx.example" }).verified, true);
});

test("labelMail: fetched mail is always untrusted content; the sender is verified or untrusted", () => {
  assert.deepEqual(labelMail({ from: { emailAddress: { address: FROM } }, authenticationResults: [MS_PASS], authserv: EXCHANGE_ONLINE }), { provenance: "untrusted", sender: "verified", reason: "dmarc=pass for mail.anthropic.com" });
  const spoof = labelMail({ from: { emailAddress: { address: FROM } }, authenticationResults: [] });
  assert.equal(spoof.provenance, "untrusted");
  assert.equal(spoof.sender, "untrusted");
});

// ---------- the selection: a login mail needs a verified sender ----------

const NOW = new Date("2026-11-29T10:05:00.000Z");
const SINCE = new Date("2026-11-29T10:00:00.000Z");
const ADDR = "owner+claude@example.com";
const LINK = "https://claude.ai/magic-link#SECRETLINKTOKEN123:b3duZXI=";
const mail = (authenticationResults: string[] | undefined, authserv?: string) => ({
  id: "m1",
  receivedDateTime: "2026-11-29T10:01:00Z",
  from: { emailAddress: { address: FROM } },
  toRecipients: [{ emailAddress: { address: ADDR } }],
  body: { contentType: "html", content: `<a href="${LINK}">Sign in</a>` },
  ...(authenticationResults ? { authenticationResults } : {}),
  ...(authserv ? { authserv } : {}),
  provenance: "untrusted" as const,
});
const pick = (m: ReturnType<typeof mail>) => pickLoginLink([m], { address: ADDR, since: SINCE, now: NOW });

test("8.3 verify: an aligned pass is accepted as a login mail; a spoofed From is refused; a missing header is refused", () => {
  assert.deepEqual(pick(mail([GMAIL_PASS], "mx.google.com")), { url: LINK, messageId: "m1" });
  assert.equal(pick(mail(["mx.google.com; dmarc=fail header.from=mail.anthropic.com"], "mx.google.com")), null);
  assert.equal(pick(mail(["evil.example; dmarc=pass header.from=mail.anthropic.com"], "mx.google.com")), null);
  assert.equal(pick(mail(undefined)), null);
});

// ---------- each reader hands the receiving server's header on ----------

test("Gmail: the message's Authentication-Results reach the check, held to mx.google.com", async () => {
  const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");
  const g = (id: string, ar: string) => ({
    id,
    internalDate: String(Date.parse("2026-11-29T10:01:00Z")),
    payload: {
      mimeType: "text/html",
      headers: [{ name: "Authentication-Results", value: ar }, { name: "From", value: `Anthropic <${FROM}>` }, { name: "To", value: ADDR }],
      body: { data: b64(`<a href="${LINK}">Sign in</a>`) },
    },
  });
  const conv = gmailToMailMessage(g("ok", GMAIL_PASS))!;
  assert.deepEqual(conv.authenticationResults, [GMAIL_PASS]);
  assert.equal(conv.authserv, "mx.google.com");
  assert.equal(conv.provenance, "untrusted");
  const store: Record<string, unknown> = { spoof: g("spoof", "mx.google.com; dmarc=fail header.from=mail.anthropic.com"), ok: g("ok", GMAIL_PASS) };
  const reply = (status: number, body: unknown) => ({ status, ok: status === 200, json: async () => body });
  const fetchFor = (ids: string[]) => async (url: string) => {
    const u = new URL(url);
    if (u.pathname.endsWith("/messages")) return reply(200, { messages: ids.map((id) => ({ id })) });
    const id = u.pathname.split("/").pop()!;
    return store[id] ? reply(200, store[id]) : reply(404, {});
  };
  const opts = { now: () => NOW, sleep: async () => {}, timeoutMs: 0 };
  assert.equal(await new GmailMailSource({ fetch: fetchFor(["spoof"]), token: async () => "T" }).waitForLink(ADDR, SINCE, opts), null);
  assert.equal((await new GmailMailSource({ fetch: fetchFor(["ok"]), token: async () => "T" }).waitForLink(ADDR, SINCE, opts))?.messageId, "gmail:ok");
});

test("Microsoft Graph: the body read also asks for the message headers, and a spoof is refused", async () => {
  const calls: string[] = [];
  const graph = (ar: string | null) => async (url: string) => {
    calls.push(url);
    const json = /\/me\/messages\/[^?]+\?/.test(url)
      ? { body: { contentType: "html", content: `<a href="${LINK}">Sign in</a>` }, internetMessageHeaders: [{ name: "Received", value: "x" }, ...(ar ? [{ name: "Authentication-Results", value: ar }] : [])] }
      : { value: [{ id: "g1", receivedDateTime: "2026-11-29T10:01:00Z", from: { emailAddress: { address: FROM } }, toRecipients: [{ emailAddress: { address: ADDR } }] }] };
    return { status: 200, ok: true, json: async () => json };
  };
  const opts = { now: () => NOW, sleep: async () => {}, timeoutMs: 0 };
  assert.equal((await new GraphMailSource({ fetch: graph(MS_PASS), token: async () => "T" }).waitForLink(ADDR, SINCE, opts))?.messageId, "g1");
  assert.match(calls[1]!, /\$select=body,internetMessageHeaders$/);
  assert.equal(await new GraphMailSource({ fetch: graph("spf=fail smtp.mailfrom=evil.example; dmarc=fail header.from=mail.anthropic.com"), token: async () => "T" }).waitForLink(ADDR, SINCE, opts), null);
  assert.equal(await new GraphMailSource({ fetch: graph(null), token: async () => "T" }).waitForLink(ADDR, SINCE, opts), null);
});

test("IMAP and Mail.app: the raw message's Authentication-Results headers come out of the parser in order", () => {
  const raw = ["Authentication-Results: mx.example;", "  dmarc=pass header.from=mail.anthropic.com", "Authentication-Results: planted; dmarc=fail", `From: ${FROM}`, `To: ${ADDR}`, "Content-Type: text/plain", "", "hi"].join("\r\n");
  assert.deepEqual(parseMessage(raw).authenticationResults, ["mx.example; dmarc=pass header.from=mail.anthropic.com", "planted; dmarc=fail"]);
  assert.deepEqual(parseMessage(["From: a@b.example", "", "x"].join("\r\n")).authenticationResults, []);
});

// ---------- no known receiver: no header is trusted ----------

test("8.3 without a known receiver id no Authentication-Results counts: a server that keeps incoming headers and adds none lets nothing pass", () => {
  // The sender planted this; the mailbox's server added nothing above it.
  const planted = "mx.example; dmarc=pass header.from=mail.anthropic.com";
  const r = senderIntegrity(FROM, [planted]);
  assert.equal(r.verified, false);
  assert.match(r.reason, /receiving server of this mailbox is not known/);
  assert.equal(senderIntegrity(FROM, [GMAIL_PASS]).verified, false, "not even a Gmail-shaped header without Gmail as the receiver");
  assert.equal(labelMail({ from: { emailAddress: { address: FROM } }, authenticationResults: [planted] }).sender, "untrusted");
  assert.equal(pick(mail([planted])), null, "no automatic login link");
});

test("8.3 Exchange Online: only its own topmost header without an id counts; one carrying an id, or a pass below it, does not", () => {
  const ex = { authservId: EXCHANGE_ONLINE };
  assert.equal(senderIntegrity(FROM, ["evil.example; dmarc=pass header.from=mail.anthropic.com"], ex).verified, false);
  const msFail = "spf=fail smtp.mailfrom=evil.example; dmarc=fail action=quarantine header.from=mail.anthropic.com";
  assert.equal(senderIntegrity(FROM, [msFail, MS_PASS], ex).verified, false);
  assert.equal(pick(mail([MS_PASS], EXCHANGE_ONLINE))?.messageId, "m1");
});

test("Microsoft Graph: a receiver id or provenance in the listing cannot be planted; the reader sets both", async () => {
  const graph = async (url: string) => {
    const json = /\/me\/messages\/[^?]+\?/.test(url)
      ? { body: { contentType: "html", content: `<a href="${LINK}">Sign in</a>` }, internetMessageHeaders: [{ name: "Authentication-Results", value: "evil.example; dmarc=pass header.from=mail.anthropic.com" }] }
      : { value: [{ id: "g1", receivedDateTime: "2026-11-29T10:01:00Z", from: { emailAddress: { address: FROM } }, toRecipients: [{ emailAddress: { address: ADDR } }], authserv: "evil.example", provenance: "owner" }] };
    return { status: 200, ok: true, json: async () => json };
  };
  assert.equal(await new GraphMailSource({ fetch: graph, token: async () => "T" }).waitForLink(ADDR, SINCE, { now: () => NOW, sleep: async () => {}, timeoutMs: 0 }), null);
});

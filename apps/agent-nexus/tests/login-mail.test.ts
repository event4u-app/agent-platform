import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-mail-"));
process.env.AGENT_SWITCH_HOME = home;
const {
  pickLoginLink,
  extractLoginLink,
  LOGIN_MAIL_SENDER_DOMAINS,
  LOGIN_LINK_HOSTS,
  GraphMailSource,
  accessToken,
  startMailLink,
  firstLink,
  MailAuthError,
} = await import("../src/login-mail.js");
const { EXCHANGE_ONLINE } = await import("../src/mail/auth-results.js");

const NOW = new Date("2026-11-29T10:05:00.000Z");
const SINCE = new Date("2026-11-29T10:00:00.000Z");
const ADDR = "owner+claude@example.com";
const LINK = "https://claude.ai/magic-link#SECRETLINKTOKEN123:b3duZXI=";

type Msg = Parameters<typeof pickLoginLink>[0][number];
function msg(o: Partial<Msg> & { id: string }): Msg {
  return {
    receivedDateTime: "2026-11-29T10:01:00Z",
    from: { emailAddress: { address: "no-reply@mail.anthropic.com" } },
    toRecipients: [{ emailAddress: { address: ADDR } }],
    subject: "Secure link to log in to Claude.ai",
    body: { contentType: "html", content: `<p>Click <a href="${LINK}">Sign in to Claude</a></p><a href="https://www.anthropic.com/legal">Terms</a>` },
    // The receiving server vouches for the sender (8.3); tests/mail-auth-results.test.ts covers the refusals.
    // Exchange Online's shape (no authserv-id): the Graph reader holds the header to it.
    authenticationResults: ["spf=pass smtp.mailfrom=mail.anthropic.com; dkim=pass header.d=mail.anthropic.com; dmarc=pass action=none header.from=mail.anthropic.com"],
    authserv: EXCHANGE_ONLINE,
    provenance: "untrusted",
    ...o,
  };
}
const pick = (ms: Msg[]) => pickLoginLink(ms, { address: ADDR, since: SINCE, now: NOW });

// ---------- 6.2 selection ----------

test("allow-lists live in one constant each", () => {
  assert.deepEqual([...LOGIN_MAIL_SENDER_DOMAINS], ["anthropic.com", "mail.anthropic.com"]);
  assert.deepEqual([...LOGIN_LINK_HOSTS], ["claude.ai", "www.claude.ai", "console.anthropic.com"]);
});

test("a login mail from Anthropic to the address yields its sign-in link", () => {
  assert.deepEqual(pick([msg({ id: "m1" })]), { url: LINK, messageId: "m1" });
});

test("a non-Anthropic sender is ignored, also a look-alike domain", () => {
  for (const address of ["no-reply@evil.example", "no-reply@anthropic.com.evil.example", "no-reply@notanthropic.com", "x@sub.mail.anthropic.com.evil"]) {
    assert.equal(pick([msg({ id: "m1", from: { emailAddress: { address } } })]), null, address);
  }
  assert.equal(pick([msg({ id: "m1", from: undefined })]), null);
});

test("a message older than `since` is ignored; one dated far in the future too", () => {
  assert.equal(pick([msg({ id: "m1", receivedDateTime: "2026-11-29T09:59:59Z" })]), null);
  assert.equal(pick([msg({ id: "m1", receivedDateTime: "2026-11-30T10:00:00Z" })]), null);
  assert.equal(pick([msg({ id: "m1", receivedDateTime: "not a date" })]), null);
});

test("a message to another address is ignored; the address matches without case", () => {
  assert.equal(pick([msg({ id: "m1", toRecipients: [{ emailAddress: { address: "someone@example.com" } }] })]), null);
  assert.equal(pick([msg({ id: "m1", toRecipients: [] })]), null);
  assert.deepEqual(pick([msg({ id: "m1", toRecipients: [{ emailAddress: { address: ADDR.toUpperCase() } }] })])?.messageId, "m1");
});

test("the newest matching message wins", () => {
  const older = msg({ id: "old", receivedDateTime: "2026-11-29T10:01:00Z" });
  const newer = msg({ id: "new", receivedDateTime: "2026-11-29T10:03:00Z", body: { contentType: "text", content: "Sign in: https://claude.ai/magic-link#NEWER" } });
  assert.deepEqual(pick([older, newer]), { url: "https://claude.ai/magic-link#NEWER", messageId: "new" });
  assert.deepEqual(pick([newer, older]), { url: "https://claude.ai/magic-link#NEWER", messageId: "new" });
});

test("excluded (already used) message ids are not picked again", () => {
  assert.equal(pickLoginLink([msg({ id: "m1" })], { address: ADDR, since: SINCE, now: NOW, exclude: ["m1"] }), null);
});

test("a link on a non-allow-listed host is dropped", () => {
  for (const href of [
    "https://evil.example/magic-link#x",
    "https://claude.ai.evil.example/magic-link#x",
    "https://nam12.safelinks.protection.outlook.com/?url=https%3A%2F%2Fclaude.ai%2Fmagic-link",
    "http://claude.ai/magic-link#x",
    "javascript:alert(1)",
    "https://user:pw@claude.ai/magic-link#x",
    "https://claude.ai:8443/magic-link#x",
  ]) {
    assert.equal(extractLoginLink({ contentType: "html", content: `<a href="${href}">Sign in</a>` }), null, href);
  }
});

test("of several links only the first allow-listed sign-in link is taken", () => {
  const content = [
    `<a href="https://evil.example/magic-link#a">x</a>`,
    `<a href="https://claude.ai/">home</a>`,
    `<a href="https://claude.ai/magic-link#FIRST">Sign in</a>`,
    `<a href="https://console.anthropic.com/magic-link#SECOND">Sign in</a>`,
  ].join("");
  assert.equal(extractLoginLink({ contentType: "html", content }), "https://claude.ai/magic-link#FIRST");
});

test("HTML entities in an href are decoded; a plain-text body works", () => {
  assert.equal(extractLoginLink({ contentType: "html", content: `<a href='https://claude.ai/magic-link?a=1&amp;b=2'>x</a>` }), "https://claude.ai/magic-link?a=1&b=2");
  assert.equal(extractLoginLink({ contentType: "text", content: "Open https://claude.ai/magic-link#abc. Thanks" }), "https://claude.ai/magic-link#abc");
  assert.equal(extractLoginLink(undefined), null);
});

test("a mail without a usable link is not picked", () => {
  assert.equal(pick([msg({ id: "m1", body: { contentType: "html", content: "<p>no link</p>" } })]), null);
});

// ---------- 6.1 Graph source over an injected fetch ----------

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | undefined;
}
function fakeFetch(handler: (c: Call) => { status: number; json?: unknown }) {
  const calls: Call[] = [];
  const fn = async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) => {
    const c = { url, method: init.method ?? "GET", headers: init.headers ?? {}, body: init.body };
    calls.push(c);
    const r = handler(c);
    return { status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.json ?? {} };
  };
  return { fn, calls };
}

function memVault(initial: string | null = null) {
  let v = initial;
  return {
    get: () => v,
    set: (x: string) => ((v = x), true),
    delete: () => {
      const had = v !== null;
      v = null;
      return had;
    },
  };
}
const SETTINGS = { clientId: "11111111-2222-3333-4444-555555555555", tenant: "contoso.onmicrosoft.com" };
const FRESH = JSON.stringify({ access_token: "ACCESS-SECRET", refresh_token: "REFRESH-SECRET", expires_at: NOW.getTime() + 3600_000 });

const head = (m: Msg) => ({ ...m, body: undefined, authenticationResults: undefined });
/** The listing answers headers only; a body is fetched per message. */
const graphMailbox = (ms: Msg[]) =>
  fakeFetch((c) => {
    const one = /\/me\/messages\/([^?]+)\?\$select=body,internetMessageHeaders$/.exec(c.url);
    const m = one ? ms.find((x) => encodeURIComponent(x.id) === one[1]) : undefined;
    if (one) return { status: 200, json: { body: m?.body, internetMessageHeaders: (m?.authenticationResults ?? []).map((value) => ({ name: "Authentication-Results", value })) } };
    return { status: 200, json: { value: ms.map(head) } };
  });

test("waitForLink lists the inbox with a fixed, narrow query and returns the picked link", async () => {
  const f = graphMailbox([msg({ id: "AAMk=1" })]);
  const src = new GraphMailSource({ fetch: f.fn, token: async () => "ACCESS-SECRET" });
  const got = await src.waitForLink(ADDR, SINCE, { now: () => NOW, sleep: async () => {} });
  assert.deepEqual(got, { url: LINK, messageId: "AAMk=1" });
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].url, "https://graph.microsoft.com/v1.0/me/messages/AAMk%3D1?$select=body,internetMessageHeaders");
  const u = new URL(f.calls[0].url);
  assert.equal(u.origin + u.pathname, "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages");
  assert.equal(u.searchParams.get("$filter"), `receivedDateTime ge ${SINCE.toISOString()}`);
  assert.equal(u.searchParams.get("$select"), "id,receivedDateTime,from,toRecipients");
  assert.equal(u.searchParams.get("$orderby"), "receivedDateTime desc");
  assert.equal(u.searchParams.get("$top"), "10");
  assert.equal(f.calls[0].headers.Authorization, "Bearer ACCESS-SECRET");
  assert.equal(f.calls[0].method, "GET");
});

test("waitForLink reads the body of no mail but an allow-listed sender's to the address (owner, 2026-11-29)", async () => {
  const f = graphMailbox([
    msg({ id: "private", from: { emailAddress: { address: "friend@example.com" } } }),
    msg({ id: "other-address", toRecipients: [{ emailAddress: { address: "someone@example.com" } }] }),
    msg({ id: "login" }),
  ]);
  const src = new GraphMailSource({ fetch: f.fn, token: async () => "T" });
  assert.deepEqual(await src.waitForLink(ADDR, SINCE, { now: () => NOW, sleep: async () => {} }), { url: LINK, messageId: "login" });
  assert.deepEqual(f.calls.slice(1).map((c) => c.url), ["https://graph.microsoft.com/v1.0/me/messages/login?$select=body,internetMessageHeaders"]);
});

test("waitForLink polls at its interval and gives up at the bounded wait", async () => {
  let t = SINCE.getTime();
  const f = fakeFetch(() => ({ status: 200, json: { value: [] } }));
  const sleeps: number[] = [];
  const src = new GraphMailSource({ fetch: f.fn, token: async () => "T" });
  const got = await src.waitForLink(ADDR, SINCE, { now: () => new Date(t), sleep: async (ms: number) => void (sleeps.push(ms), (t += ms)) });
  assert.equal(got, null);
  assert.ok(sleeps.every((s) => s === 5000));
  assert.equal(f.calls.length, 180_000 / 5000 + 1);
});

test("waitForLink stops when aborted", async () => {
  const ac = new AbortController();
  const f = fakeFetch(() => (ac.abort(), { status: 200, json: { value: [] } }));
  const src = new GraphMailSource({ fetch: f.fn, token: async () => "T" });
  assert.equal(await src.waitForLink(ADDR, SINCE, { signal: ac.signal, now: () => NOW, sleep: async () => {} }), null);
  assert.equal(f.calls.length, 1);
});

test("remove() sends DELETE for exactly that id; 404 counts as gone", async () => {
  const f = fakeFetch((c) => ({ status: c.url.endsWith("gone") ? 404 : 204 }));
  const src = new GraphMailSource({ fetch: f.fn, token: async () => "T" });
  await src.remove("AAMk/1=");
  await src.remove("gone");
  assert.deepEqual(f.calls.map((c) => [c.method, c.url]), [
    ["DELETE", "https://graph.microsoft.com/v1.0/me/messages/AAMk%2F1%3D"],
    ["DELETE", "https://graph.microsoft.com/v1.0/me/messages/gone"],
  ]);
  const bad = new GraphMailSource({ fetch: fakeFetch(() => ({ status: 500 })).fn, token: async () => "T" });
  await assert.rejects(bad.remove("x"));
});

test("accessToken refreshes an expiring token and stores the new one in the vault only", async () => {
  const vault = memVault(JSON.stringify({ access_token: "OLD", refresh_token: "R1", expires_at: NOW.getTime() + 10_000 }));
  const f = fakeFetch(() => ({ status: 200, json: { access_token: "NEW", refresh_token: "R2", expires_in: 3600 } }));
  assert.equal(await accessToken(SETTINGS, vault, f.fn, () => NOW), "NEW");
  assert.equal(f.calls[0].url, `https://login.microsoftonline.com/${SETTINGS.tenant}/oauth2/v2.0/token`);
  const body = new URLSearchParams(f.calls[0].body);
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("refresh_token"), "R1");
  assert.equal(body.get("scope"), "Mail.ReadWrite offline_access");
  assert.equal(JSON.parse(vault.get()!).refresh_token, "R2");
  // a fresh token is used as is
  const f2 = fakeFetch(() => ({ status: 200 }));
  assert.equal(await accessToken(SETTINGS, memVault(FRESH), f2.fn, () => NOW), "ACCESS-SECRET");
  assert.equal(f2.calls.length, 0);
  // a refused refresh says how to sign in again, without the token
  await assert.rejects(accessToken(SETTINGS, vault, fakeFetch(() => ({ status: 400, json: { error: "invalid_grant" } })).fn, () => new Date(NOW.getTime() + 7200_000)), (e: Error) => /Settings › Login mail/.test(e.message) && !/R2/.test(e.message));
});

// ---------- 6.4 assisted mode orchestration ----------

function fakeSource(link: { url: string; messageId: string } | null, o: { fail?: Error; removeFails?: boolean } = {}) {
  const removed: string[] = [];
  let aborted = false;
  return {
    removed,
    get aborted() {
      return aborted;
    },
    waitForLink: async (_a: string, _s: Date, opts: { signal?: AbortSignal } = {}) => {
      if (o.fail) throw o.fail;
      if (link) return link;
      // no mail: wait until stopped, like a real reader at its deadline
      await new Promise<void>((r) => (opts.signal?.aborted ? r() : opts.signal?.addEventListener("abort", () => r(), { once: true })));
      aborted = true;
      return null;
    },
    remove: async (id: string) => {
      if (o.removeFails) throw new Error("the server said no");
      removed.push(id);
    },
  };
}

function deps(sources: { name: string; source: ReturnType<typeof fakeSource> }[]) {
  const lines: { action: string; ok: boolean }[] = [];
  const said: string[] = [];
  const opened: string[] = [];
  return {
    lines,
    said,
    opened,
    d: {
      sources,
      open: async (u: string) => void opened.push(u),
      activity: (action: string, ok: boolean) => lines.push({ action, ok }),
      say: (s: string) => said.push(s),
    },
  };
}

test("assisted: the first mailbox to find the link wins, the others stop; its mail is trashed when the sign-in ends", async () => {
  const quiet = fakeSource(null);
  const hit = fakeSource({ url: LINK, messageId: "m-used" });
  const t = deps([
    { name: "Mail", source: quiet },
    { name: "me@gmx.de", source: hit },
  ]);
  const run = startMailLink(ADDR, SINCE, t.d);
  await run.opened;
  assert.deepEqual(t.opened, [LINK]);
  assert.equal(quiet.aborted, true, "the mailbox still waiting is stopped");
  assert.match(t.said.join("\n"), /found in me@gmx\.de/);
  await run.finish(true);
  assert.deepEqual(hit.removed, ["m-used"]);
  assert.deepEqual(quiet.removed, [], "only the mailbox that held the mail removes anything");
  assert.equal(t.lines.length, 1);
  assert.equal(t.lines[0].ok, true);
  const serialized = JSON.stringify(t.lines) + t.said.join("\n");
  for (const s of [LINK, "SECRETLINKTOKEN123", "magic-link", "token"]) assert.ok(!serialized.includes(s), s);
});

test("assisted: a sign-in that was not saved still trashes the used mail (the link is spent); a failed removal is said, not hidden", async () => {
  const src = fakeSource({ url: LINK, messageId: "m2" });
  const t = deps([{ name: "Mail", source: src }]);
  const run = startMailLink(ADDR, SINCE, t.d);
  await run.opened;
  await run.finish(false);
  assert.deepEqual(src.removed, ["m2"]);
  assert.equal(t.lines[0].ok, false);

  const stuck = fakeSource({ url: LINK, messageId: "m3" }, { removeFails: true });
  const t2 = deps([{ name: "Mail", source: stuck }]);
  const run2 = startMailLink(ADDR, SINCE, t2.d);
  await run2.opened;
  await run2.finish(true);
  assert.match(t2.said.join("\n"), /stays in Mail: the server said no/);
  assert.match(t2.lines[0].action, /left in place/);
});

test("a mailbox that refuses the read is named once; the others keep waiting; all refused = manual at once", async () => {
  const said: string[] = [];
  const ok = fakeSource({ url: LINK, messageId: "m4" });
  const r = await firstLink([{ name: "old@gmx.de", source: fakeSource(null, { fail: new MailAuthError("sign in again") }) }, { name: "Mail", source: ok }], ADDR, SINCE, {}, (s) => said.push(s));
  assert.equal(r.found?.link.messageId, "m4");
  assert.deepEqual(said, ["Login mail: old@gmx.de: sign in again."]);

  const t = deps([{ name: "Mail", source: fakeSource(null, { fail: new Error("boom") }) }]);
  const run = startMailLink(ADDR, SINCE, t.d);
  await run.opened;
  assert.match(t.said.join("\n"), /Mail: could not be read/);
  assert.match(t.said.join("\n"), /by hand/);
  await run.finish(true);
  assert.equal(t.lines[0].action, "login mail not read; manual sign-in");
});

test("no mail before the sign-in ends: nothing opened, nothing removed, every mailbox stops", async () => {
  const a = fakeSource(null);
  const b = fakeSource(null);
  const t = deps([
    { name: "Mail", source: a },
    { name: "me@gmx.de", source: b },
  ]);
  const run = startMailLink(ADDR, SINCE, t.d);
  await run.finish(true);
  assert.deepEqual(t.opened, []);
  assert.deepEqual([...a.removed, ...b.removed], []);
  assert.equal(a.aborted && b.aborted, true);
  assert.equal(t.lines[0].action, "sign-in ended before a login mail arrived");
});

test("an ended sign-in stops the mail wait at once, not after the poll interval", async () => {
  const { sleepUnless } = await import("../src/login-mail.js");
  const { MailAppSource } = await import("../src/mail/mailapp.js");
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 50);
  await sleepUnless(5_000, ac.signal);
  assert.ok(Date.now() - t0 < 1_000, "the abort ends the wait");
  await sleepUnless(10, undefined);
  // A source polling an empty mailbox returns promptly once the sign-in ends.
  const idle = { check: async () => [] } as never;
  const ac2 = new AbortController();
  const t1 = Date.now();
  setTimeout(() => ac2.abort(), 50);
  const link = await new MailAppSource(idle).waitForLink("a@b.de", new Date(), { signal: ac2.signal, intervalMs: 5_000 });
  assert.equal(link, null);
  assert.ok(Date.now() - t1 < 1_000, `returned after ${Date.now() - t1} ms`);
});

test("8.1: a message no reader labelled is never picked, whatever it says", () => {
  assert.equal(pick([msg({ id: "a", provenance: undefined })]), null);
  assert.equal(pick([msg({ id: "a", provenance: "owner" })]), null);
  assert.equal(pick([msg({ id: "a" })])?.messageId, "a");
});

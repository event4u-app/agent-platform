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
  loginMailSource,
  deviceCodeSignIn,
  accessToken,
  mailStatusLines,
  readMailSettings,
  writeMailSettings,
  usedStoreAt,
  sweepUsed,
  startMailLink,
  MAIL_TOKEN_SERVICE,
} = await import("../src/login-mail.js");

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
const SETTINGS = { clientId: "11111111-2222-3333-4444-555555555555", tenant: "contoso.onmicrosoft.com", mailbox: "login@contoso.example", dedicatedConfirmedAt: "2026-11-29T09:00:00Z" };
const FRESH = JSON.stringify({ access_token: "ACCESS-SECRET", refresh_token: "REFRESH-SECRET", expires_at: NOW.getTime() + 3600_000 });

test("no source configured → no network call at all", async () => {
  const f = fakeFetch(() => ({ status: 200 }));
  assert.equal(loginMailSource({ settings: null, vault: memVault(FRESH), fetch: f.fn }), null);
  assert.equal(loginMailSource({ settings: SETTINGS, vault: memVault(null), fetch: f.fn }), null);
  assert.equal(f.calls.length, 0);
});

test("waitForLink lists the inbox with a fixed, narrow query and returns the picked link", async () => {
  const f = fakeFetch(() => ({ status: 200, json: { value: [msg({ id: "AAMk=1" })] } }));
  const src = new GraphMailSource({ fetch: f.fn, token: async () => "ACCESS-SECRET" });
  const got = await src.waitForLink(ADDR, SINCE, { now: () => NOW, sleep: async () => {} });
  assert.deepEqual(got, { url: LINK, messageId: "AAMk=1" });
  assert.equal(f.calls.length, 1);
  const u = new URL(f.calls[0].url);
  assert.equal(u.origin + u.pathname, "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages");
  assert.equal(u.searchParams.get("$filter"), `receivedDateTime ge ${SINCE.toISOString()}`);
  assert.equal(u.searchParams.get("$select"), "id,receivedDateTime,from,toRecipients,body");
  assert.equal(u.searchParams.get("$orderby"), "receivedDateTime desc");
  assert.equal(u.searchParams.get("$top"), "10");
  assert.equal(f.calls[0].headers.Authorization, "Bearer ACCESS-SECRET");
  assert.equal(f.calls[0].method, "GET");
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
  await assert.rejects(accessToken(SETTINGS, vault, fakeFetch(() => ({ status: 400, json: { error: "invalid_grant" } })).fn, () => new Date(NOW.getTime() + 7200_000)), (e: Error) => /mail setup/.test(e.message) && !/R2/.test(e.message));
});

test("device-code sign-in: prints code + URL, polls through pending, stores the token in the vault", async () => {
  let polls = 0;
  const f = fakeFetch((c) => {
    if (c.url.endsWith("/devicecode")) return { status: 200, json: { device_code: "DEV", user_code: "ABCD-EFGH", verification_uri: "https://microsoft.com/devicelogin", interval: 5, expires_in: 900 } };
    if (c.url.endsWith("/token")) return ++polls < 3 ? { status: 400, json: { error: "authorization_pending" } } : { status: 200, json: { access_token: "AT-SECRET", refresh_token: "RT-SECRET", expires_in: 3600 } };
    return { status: 200, json: { mail: "login@contoso.example", userPrincipalName: "login@contoso.onmicrosoft.com" } };
  });
  const said: string[] = [];
  const vault = memVault();
  const r = await deviceCodeSignIn(SETTINGS, { fetch: f.fn, vault, say: (s: string) => said.push(s), sleep: async () => {}, now: () => NOW });
  assert.equal(r.mailbox, "login@contoso.example");
  assert.ok(said.join("\n").includes("ABCD-EFGH") && said.join("\n").includes("https://microsoft.com/devicelogin"));
  assert.ok(!said.join("\n").includes("SECRET"));
  assert.equal(JSON.parse(vault.get()!).access_token, "AT-SECRET");
  const dc = new URLSearchParams(f.calls[0].body);
  assert.equal(dc.get("scope"), "Mail.ReadWrite offline_access");
  assert.equal(dc.get("client_id"), SETTINGS.clientId);
});

test("settings: absent = off; malformed client id or tenant is refused", () => {
  const file = path.join(home, "login-mail.json");
  assert.equal(readMailSettings(file), null);
  writeMailSettings(SETTINGS, file);
  assert.deepEqual(readMailSettings(file), SETTINGS);
  fs.writeFileSync(file, JSON.stringify({ ...SETTINGS, tenant: "x/../../evil" }));
  assert.equal(readMailSettings(file), null);
  fs.writeFileSync(file, JSON.stringify({ ...SETTINGS, clientId: "not-a-guid" }));
  assert.equal(readMailSettings(file), null);
  assert.equal(MAIL_TOKEN_SERVICE, "agent-switch.login-mail.graph");
});

test("status output names state and mailbox, never a token", () => {
  const off = mailStatusLines(null, null).join("\n");
  assert.match(off, /not set up/i);
  assert.match(off, /mail setup/);
  const on = mailStatusLines(SETTINGS, FRESH).join("\n");
  assert.match(on, /login@contoso\.example/);
  assert.match(on, /signed in/i);
  for (const s of ["ACCESS-SECRET", "REFRESH-SECRET", "access_token", "refresh_token"]) assert.ok(!on.includes(s), s);
});

// ---------- 6.4 assisted mode orchestration ----------

function fakeSource(link: { url: string; messageId: string } | null) {
  const removed: string[] = [];
  return {
    removed,
    waitForLink: async () => link,
    remove: async (id: string) => void removed.push(id),
  };
}

function deps(source: ReturnType<typeof fakeSource>, usedFile: string) {
  const lines: { action: string; ok: boolean }[] = [];
  const said: string[] = [];
  const opened: string[] = [];
  const timers: (() => void)[] = [];
  return {
    lines,
    said,
    opened,
    timers,
    d: {
      source,
      used: usedStoreAt(usedFile),
      open: async (u: string) => void opened.push(u),
      activity: (action: string, ok: boolean) => lines.push({ action, ok }),
      say: (s: string) => said.push(s),
      setTimer: (fn: () => void, ms: number) => {
        assert.equal(ms, 10 * 60_000);
        timers.push(fn);
        return () => {};
      },
    },
  };
}

test("assisted: the link opens in the seat, a committed sign-in removes exactly that message, one activity line without the link", async () => {
  const file = path.join(home, "used-1.json");
  const src = fakeSource({ url: LINK, messageId: "m-used" });
  const t = deps(src, file);
  const run = startMailLink(ADDR, SINCE, t.d);
  await run.opened;
  assert.deepEqual(t.opened, [LINK]);
  assert.deepEqual(usedStoreAt(file).ids(), ["m-used"]);
  await run.finish(true);
  assert.deepEqual(src.removed, ["m-used"]);
  assert.deepEqual(usedStoreAt(file).ids(), []);
  assert.equal(t.lines.length, 1);
  assert.equal(t.lines[0].ok, true);
  const serialized = JSON.stringify(t.lines) + t.said.join("\n");
  for (const s of [LINK, "SECRETLINKTOKEN123", "magic-link", "token"]) assert.ok(!serialized.includes(s), s);
});

test("assisted: an uncommitted sign-in keeps the record; the 10-minute timer removes it", async () => {
  const file = path.join(home, "used-2.json");
  const src = fakeSource({ url: LINK, messageId: "m2" });
  const t = deps(src, file);
  const run = startMailLink(ADDR, SINCE, t.d);
  await run.opened;
  await run.finish(false);
  assert.deepEqual(src.removed, []);
  assert.deepEqual(usedStoreAt(file).ids(), ["m2"]);
  assert.equal(t.timers.length, 1);
  t.timers[0]();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(src.removed, ["m2"]);
  assert.deepEqual(usedStoreAt(file).ids(), []);
});

test("the next run removes what an earlier run recorded as used, and only that", async () => {
  const file = path.join(home, "used-3.json");
  usedStoreAt(file).add("left-over", NOW);
  const src = fakeSource(null);
  await sweepUsed(src, usedStoreAt(file));
  assert.deepEqual(src.removed, ["left-over"]);
  assert.deepEqual(usedStoreAt(file).ids(), []);
  // the record holds ids only
  usedStoreAt(file).add("x", NOW);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")).used[0]).sort(), ["at", "id"]);
});

test("no mail in time: nothing opened, nothing removed, the manual path is named", async () => {
  const file = path.join(home, "used-4.json");
  const src = fakeSource(null);
  const t = deps(src, file);
  const run = startMailLink(ADDR, SINCE, t.d);
  await run.opened;
  await run.finish(true);
  assert.deepEqual(t.opened, []);
  assert.deepEqual(src.removed, []);
  assert.match(t.said.join("\n"), /by hand|yourself/);
  assert.equal(t.lines.length, 1);
});

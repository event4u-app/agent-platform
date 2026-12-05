import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-gmail-"));
process.env.AGENT_SWITCH_HOME = home;
const { MailAuthError } = await import("../src/login-mail.js");
const { GmailMailSource, googleAccessToken, googleLoopbackSignIn, gmailQuery, gmailToMailMessage, GMAIL_SCOPE } = await import("../src/mail/gmail.js");

type FetchInit = { method?: string; headers?: Record<string, string>; body?: string };
type Call = { url: string; init?: FetchInit };

const NOW = new Date("2026-11-29T10:05:00.000Z");
const SINCE = new Date("2026-11-29T10:00:00.000Z");
const ADDR = "owner+claude@example.com";
const LINK = "https://claude.ai/magic-link#SECRETLINKTOKEN123:b3duZXI=";
const GMAIL = "https://gmail.googleapis.com/gmail/v1/users/me";
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

function reply(status: number, body: unknown) {
  return { status, ok: status >= 200 && status < 300, json: async () => body };
}

function gmailMsg(id: string, o: { from?: string; to?: string; internalDate?: string; html?: string } = {}) {
  return {
    id,
    internalDate: o.internalDate ?? String(Date.parse("2026-11-29T10:01:00Z")),
    payload: {
      mimeType: "multipart/alternative",
      headers: [
        // Gmail's own verdict on the sender (8.3).
        { name: "Authentication-Results", value: "mx.google.com; dkim=pass header.i=@mail.anthropic.com; dmarc=pass (p=REJECT) header.from=mail.anthropic.com" },
        { name: "From", value: o.from ?? '"Anthropic" <no-reply@mail.anthropic.com>' },
        { name: "To", value: o.to ?? `Owner <${ADDR}>` },
        { name: "Date", value: "Sun, 29 Nov 2026 10:01:00 +0000" },
      ],
      parts: [
        { mimeType: "text/plain", body: { data: b64("Sign in: https://claude.ai/login/plain-fallback") } },
        { mimeType: "text/html", body: { data: b64(o.html ?? `<p><a href="${LINK}">Sign in to Claude</a></p>`) } },
        { mimeType: "application/pdf", filename: "x.pdf", body: { attachmentId: "att1" } },
      ],
    },
  };
}

/** Lists `listed`; answers format=full for any id in `store`. */
function fakeGmail(listed: string[], store: Record<string, unknown>, status = 200) {
  const calls: Call[] = [];
  const fetch = async (url: string, init?: FetchInit) => {
    calls.push({ url, init });
    if (status !== 200) return reply(status, { error: { code: status, status: "UNAUTHENTICATED", message: "secret detail" } });
    const u = new URL(url);
    if (u.pathname === "/gmail/v1/users/me/messages") return reply(200, { messages: listed.map((id) => ({ id, threadId: id })) });
    const m = /^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/.exec(u.pathname);
    if (m && store[m[1]!]) return reply(200, store[m[1]!]);
    return reply(404, {});
  };
  return { fetch, calls };
}

const waitOpts = { now: () => NOW, sleep: async () => {}, timeoutMs: 0 };

test("the scope is gmail.modify", () => {
  assert.equal(GMAIL_SCOPE, "https://www.googleapis.com/auth/gmail.modify");
});

test("the query names the sender domains, the recipient and the start time", () => {
  assert.equal(gmailQuery(ADDR, SINCE), `from:(anthropic.com OR mail.anthropic.com) to:"${ADDR}" after:${SINCE.getTime() / 1000}`);
  for (const bad of ['a b@example.com', 'a"@example.com', "a'@example.com", "no-at-sign", "a@b) OR (x@y"]) assert.equal(gmailQuery(bad, SINCE), null, bad);
});

test("list + get + pick yields the html sign-in link under a gmail: id", async () => {
  const { fetch, calls } = fakeGmail(["m1"], { m1: gmailMsg("m1") });
  const src = new GmailMailSource({ fetch, token: async () => "AT" });
  assert.deepEqual(await src.waitForLink(ADDR, SINCE, waitOpts), { url: LINK, messageId: "gmail:m1" });
  const list = new URL(calls[0]!.url);
  assert.equal(list.searchParams.get("maxResults"), "10");
  const q = list.searchParams.get("q") ?? "";
  assert.match(q, /from:\(anthropic\.com OR mail\.anthropic\.com\)/);
  assert.match(q, new RegExp(`to:"${ADDR.replace(/[+.]/g, "\\$&")}"`));
  assert.match(q, new RegExp(`after:${SINCE.getTime() / 1000}`));
  assert.equal(calls[1]!.url, `${GMAIL}/messages/m1?format=full`);
  assert.equal(calls[1]!.init?.headers?.Authorization, "Bearer AT");
});

test("only listed ids are fetched in full; excluded ids are not fetched", async () => {
  const { fetch, calls } = fakeGmail(["m1", "m2"], { m1: gmailMsg("m1"), m2: gmailMsg("m2"), m3: gmailMsg("m3") });
  const src = new GmailMailSource({ fetch, token: async () => "AT" });
  const found = await src.waitForLink(ADDR, SINCE, { ...waitOpts, exclude: ["gmail:m1"] });
  assert.equal(found?.messageId, "gmail:m2");
  const full = calls.filter((c) => c.url.includes("format=full")).map((c) => c.url);
  assert.deepEqual(full, [`${GMAIL}/messages/m2?format=full`]);
});

test("the sender and recipient are re-checked after the query", async () => {
  const store = { m1: gmailMsg("m1", { from: "x@anthropic.com.evil.example" }), m2: gmailMsg("m2", { to: "someone@example.com" }) };
  const { fetch } = fakeGmail(["m1", "m2"], store);
  assert.equal(await new GmailMailSource({ fetch, token: async () => "AT" }).waitForLink(ADDR, SINCE, waitOpts), null);
});

test("an address that cannot be quoted makes no request", async () => {
  const { fetch, calls } = fakeGmail([], {});
  assert.equal(await new GmailMailSource({ fetch, token: async () => "AT" }).waitForLink('x"@example.com', SINCE, waitOpts), null);
  assert.equal(calls.length, 0);
});

test("401 and 403 are MailAuthError naming the fix, without the response body", async () => {
  for (const status of [401, 403]) {
    const { fetch } = fakeGmail([], {}, status);
    await assert.rejects(new GmailMailSource({ fetch, token: async () => "AT" }).waitForLink(ADDR, SINCE, waitOpts), (e: Error) => {
      assert.ok(e instanceof MailAuthError);
      assert.match(e.message, /UNAUTHENTICATED/);
      assert.match(e.message, /Settings › Login mail/);
      assert.doesNotMatch(e.message, /secret detail/);
      return true;
    });
  }
});

test("a transient failure keeps polling until the link arrives", async () => {
  let n = 0;
  const inner = fakeGmail(["m1"], { m1: gmailMsg("m1") });
  const fetch = async (url: string, init?: FetchInit) => {
    if (n++ === 0) throw new Error("offline");
    return inner.fetch(url, init);
  };
  let t = NOW.getTime();
  const found = await new GmailMailSource({ fetch, token: async () => "AT" }).waitForLink(ADDR, SINCE, { now: () => new Date(t), sleep: async (ms) => void (t += ms), timeoutMs: 60_000, intervalMs: 5_000 });
  assert.equal(found?.messageId, "gmail:m1");
});

test("conversion: To and Cc count, internalDate wins, html is preferred, attachments ignored", () => {
  const g = gmailMsg("m1");
  g.payload.headers.push({ name: "Cc", value: "a@example.com, \"Doe, J\" <j@example.com>" });
  const m = gmailToMailMessage(g)!;
  assert.equal(m.id, "gmail:m1");
  assert.equal(m.receivedDateTime, "2026-11-29T10:01:00.000Z");
  assert.equal(m.from?.emailAddress?.address, "no-reply@mail.anthropic.com");
  assert.deepEqual(m.toRecipients?.map((r) => r.emailAddress?.address), [ADDR, "a@example.com", "j@example.com"]);
  assert.equal(m.body?.contentType, "html");
  assert.match(m.body?.content ?? "", /magic-link/);
  assert.equal(gmailToMailMessage({ id: "../x" }), null);
});

test("remove trashes the message by its bare id; 404 is fine", async () => {
  const calls: Call[] = [];
  const src = new GmailMailSource({ fetch: async (url, init) => (calls.push({ url, init }), reply(calls.length === 1 ? 200 : 404, {})), token: async () => "AT" });
  await src.remove("gmail:m1");
  await src.remove("gmail:m2");
  assert.equal(calls[0]!.url, `${GMAIL}/messages/m1/trash`);
  assert.equal(calls[0]!.init?.method, "POST");
  assert.equal(calls[0]!.init?.headers?.Authorization, "Bearer AT");
  await assert.rejects(src.remove("gmail:../etc"));
});

function memVault(initial: string | null = null) {
  let v = initial;
  return { get: () => v, set: (x: string) => ((v = x), true), delete: () => ((v = null), true), raw: () => v };
}

test("a valid access grant is used as is; one ending within a minute is refreshed with the stored secret", async () => {
  const fresh = memVault(JSON.stringify({ access_token: "OLD", refresh_token: "RT", expires_at: NOW.getTime() + 10 * 60_000, client_secret: "CS" }));
  assert.equal(await googleAccessToken({ clientId: "CID" }, fresh, async () => assert.fail("no fetch"), () => NOW), "OLD");

  const vault = memVault(JSON.stringify({ access_token: "OLD", refresh_token: "RT", expires_at: NOW.getTime() + 30_000, client_secret: "CS" }));
  const calls: Call[] = [];
  const token = await googleAccessToken({ clientId: "CID" }, vault, async (url, init) => (calls.push({ url, init }), reply(200, { access_token: "NEW", expires_in: 3599 })), () => NOW);
  assert.equal(token, "NEW");
  assert.equal(calls[0]!.url, "https://oauth2.googleapis.com/token");
  const body = new URLSearchParams(calls[0]!.init?.body ?? "");
  assert.equal(body.get("grant_type"), "refresh_token");
  assert.equal(body.get("client_id"), "CID");
  assert.equal(body.get("client_secret"), "CS");
  assert.equal(body.get("refresh_token"), "RT");
  assert.deepEqual(JSON.parse(vault.raw()!), { access_token: "NEW", refresh_token: "RT", expires_at: NOW.getTime() + 3599_000, client_secret: "CS" });
});

test("invalid_grant on refresh is MailAuthError: sign in again", async () => {
  const vault = memVault(JSON.stringify({ access_token: "OLD", refresh_token: "RT", expires_at: 0, client_secret: "CS" }));
  await assert.rejects(googleAccessToken({ clientId: "CID" }, vault, async () => reply(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." }), () => NOW), (e: Error) => {
    assert.ok(e instanceof MailAuthError);
    assert.match(e.message, /invalid_grant/);
    assert.match(e.message, /Sign in again/);
    assert.doesNotMatch(e.message, /RT|CS|revoked/);
    return true;
  });
  await assert.rejects(googleAccessToken({ clientId: "CID" }, memVault(null), async () => reply(200, {})), MailAuthError);
});

// ---------- loopback sign-in, with a real 127.0.0.1 listener ----------

const CLIENT = { clientId: "CID.apps.googleusercontent.com", clientSecret: "CSECRET" };

function fakeGoogle(expectCode: string) {
  const calls: Call[] = [];
  let challenge = "";
  const fetch = async (url: string, init?: FetchInit) => {
    calls.push({ url, init });
    if (url === "https://oauth2.googleapis.com/token") {
      const b = new URLSearchParams(init?.body ?? "");
      const verifier = b.get("code_verifier") ?? "";
      const ok = b.get("code") === expectCode && crypto.createHash("sha256").update(verifier).digest("base64url") === challenge && b.get("client_secret") === CLIENT.clientSecret;
      return ok ? reply(200, { access_token: "AT", refresh_token: "RT", expires_in: 3599, id_token: "x" }) : reply(400, { error: "invalid_grant" });
    }
    if (url === `${GMAIL}/profile`) return reply(200, { emailAddress: "login.box@gmail.com" });
    return reply(404, {});
  };
  return { fetch, calls, setChallenge: (c: string) => void (challenge = c) };
}

test("loopback sign-in: PKCE + state, wrong state refused, code exchanged, address read", async () => {
  const g = fakeGoogle("THE_CODE");
  const vault = memVault();
  const statuses: number[] = [];
  let authUrl: URL | null = null;
  let client: Promise<void> = Promise.resolve();
  const result = await googleLoopbackSignIn(CLIENT, {
    fetch: g.fetch,
    vault,
    now: () => NOW,
    timeoutMs: 10_000,
    openUrl: (url) => {
      const u = new URL(url);
      authUrl = u;
      g.setChallenge(u.searchParams.get("code_challenge") ?? "");
      const redirect = u.searchParams.get("redirect_uri")!;
      const state = u.searchParams.get("state")!;
      client = (async () => {
        const wrong = await fetch(`${redirect}?state=WRONG&code=THE_CODE`);
        statuses.push(wrong.status);
        assert.doesNotMatch(await wrong.text(), /WRONG|THE_CODE/);
        const right = await fetch(`${redirect}?state=${encodeURIComponent(state)}&code=THE_CODE&scope=x`);
        statuses.push(right.status);
        assert.match(await right.text(), /You can close this window/);
      })();
    },
  });
  await client;
  assert.deepEqual(result, { mailbox: "login.box@gmail.com" });
  const u = authUrl! as URL;
  assert.equal(u.origin + u.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.match(u.searchParams.get("code_challenge") ?? "", /^[A-Za-z0-9_-]{43}$/);
  assert.match(u.searchParams.get("state") ?? "", /^[A-Za-z0-9_-]{16,}$/);
  assert.match(u.searchParams.get("redirect_uri") ?? "", /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.equal(u.searchParams.get("access_type"), "offline");
  assert.equal(u.searchParams.get("prompt"), "consent");
  assert.equal(u.searchParams.get("client_id"), CLIENT.clientId);
  assert.ok((u.searchParams.get("scope") ?? "").split(" ").includes(GMAIL_SCOPE));
  assert.deepEqual(statuses, [400, 200]);
  const tokenCalls = g.calls.filter((c) => c.url.endsWith("/token"));
  assert.equal(tokenCalls.length, 1, "the wrong state never reached the token endpoint");
  assert.equal(new URLSearchParams(tokenCalls[0]!.init?.body).get("redirect_uri"), u.searchParams.get("redirect_uri"));
  assert.deepEqual(JSON.parse(vault.raw()!), { access_token: "AT", refresh_token: "RT", expires_at: NOW.getTime() + 3599_000, client_secret: "CSECRET" });
  // The listener is closed afterwards.
  await assert.rejects(fetch(u.searchParams.get("redirect_uri")!));
});

test("loopback sign-in: Google's error answer is MailAuthError and nothing is stored", async () => {
  const g = fakeGoogle("C");
  const vault = memVault();
  await assert.rejects(
    googleLoopbackSignIn(CLIENT, {
      fetch: g.fetch,
      vault,
      timeoutMs: 10_000,
      openUrl: (url) => {
        const u = new URL(url);
        void fetch(`${u.searchParams.get("redirect_uri")}?state=${u.searchParams.get("state")}&error=access_denied`);
      },
    }),
    (e: Error) => e instanceof MailAuthError && /access_denied/.test(e.message),
  );
  assert.equal(vault.raw(), null);
});

test("loopback sign-in: timeout is MailAuthError and the listener is closed", async () => {
  let closed = false;
  await assert.rejects(
    googleLoopbackSignIn(CLIENT, {
      fetch: async () => assert.fail("no fetch"),
      vault: memVault(),
      timeoutMs: 20,
      openUrl: () => {},
      listen: async () => ({ port: 4242, close: () => void (closed = true) }),
    }),
    MailAuthError,
  );
  assert.ok(closed);
});

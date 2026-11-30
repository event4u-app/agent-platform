/** "Sign in with Microsoft" through Agent Switch's own app: PKCE + loopback, nothing typed (owner, 2026-11-29). */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-ms-"));
process.env.AGENT_SWITCH_HOME = home;
const { MailAuthError, accessToken } = await import("../src/login-mail.js");
const { COMMON_TENANT, microsoftLoopbackSignIn } = await import("../src/mail/microsoft.js");

type FetchInit = { method?: string; headers?: Record<string, string>; body?: string };
const NOW = new Date("2026-11-29T10:05:00.000Z");
const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const LOGIN = "https://login.microsoftonline.com";

const reply = (status: number, body: unknown) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
function memVault(initial: string | null = null) {
  let v = initial;
  return { get: () => v, set: (x: string) => ((v = x), true), delete: () => ((v = null), true), raw: () => v };
}

function fakeMicrosoft(expectCode: string) {
  const calls: { url: string; init?: FetchInit }[] = [];
  let challenge = "";
  const fetch = async (url: string, init?: FetchInit) => {
    calls.push({ url, init });
    if (url === `${LOGIN}/common/oauth2/v2.0/token`) {
      const b = new URLSearchParams(init?.body ?? "");
      const verifier = b.get("code_verifier") ?? "";
      const ok = b.get("grant_type") === "authorization_code" && b.get("code") === expectCode && b.get("client_id") === CLIENT_ID && !b.has("client_secret") && crypto.createHash("sha256").update(verifier).digest("base64url") === challenge;
      return ok ? reply(200, { access_token: "AT", refresh_token: "RT", expires_in: 3600 }) : reply(400, { error: "invalid_grant" });
    }
    if (url.startsWith("https://graph.microsoft.com/v1.0/me?")) return reply(200, { mail: "Me@Outlook.com", userPrincipalName: "me@outlook.com" });
    return reply(404, {});
  };
  return { fetch, calls, setChallenge: (c: string) => void (challenge = c) };
}

test("sign in with Microsoft: the common endpoint, PKCE and state, a wrong state refused, the code exchanged without a secret", async () => {
  const ms = fakeMicrosoft("THE_CODE");
  const vault = memVault();
  const statuses: number[] = [];
  let authUrl: URL | null = null;
  let browser: Promise<void> = Promise.resolve();
  const result = await microsoftLoopbackSignIn(CLIENT_ID, {
    fetch: ms.fetch,
    vault,
    now: () => NOW,
    timeoutMs: 10_000,
    openUrl: (url) => {
      const u = new URL(url);
      authUrl = u;
      ms.setChallenge(u.searchParams.get("code_challenge") ?? "");
      const redirect = u.searchParams.get("redirect_uri")!;
      browser = (async () => {
        const wrong = await fetch(`${redirect}?state=WRONG&code=THE_CODE`);
        statuses.push(wrong.status);
        assert.doesNotMatch(await wrong.text(), /WRONG|THE_CODE/);
        const right = await fetch(`${redirect}?code=THE_CODE&state=${encodeURIComponent(u.searchParams.get("state")!)}`);
        statuses.push(right.status);
      })();
    },
  });
  await browser;
  assert.deepEqual(result, { mailbox: "Me@Outlook.com" });
  const u = authUrl! as URL;
  assert.equal(u.origin + u.pathname, `${LOGIN}/${COMMON_TENANT}/oauth2/v2.0/authorize`);
  assert.equal(u.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(u.searchParams.get("response_type"), "code");
  assert.equal(u.searchParams.get("code_challenge_method"), "S256");
  assert.match(u.searchParams.get("redirect_uri") ?? "", /^http:\/\/127\.0\.0\.1:\d+\/$/);
  assert.ok((u.searchParams.get("scope") ?? "").split(" ").includes("Mail.ReadWrite"));
  assert.ok((u.searchParams.get("scope") ?? "").split(" ").includes("offline_access"));
  assert.deepEqual(statuses, [400, 200]);
  assert.equal(ms.calls.filter((c) => c.url.endsWith("/token")).length, 1, "the wrong state never reached the token endpoint");
  assert.deepEqual(JSON.parse(vault.raw()!), { access_token: "AT", refresh_token: "RT", expires_at: NOW.getTime() + 3600_000 });
  await assert.rejects(fetch(u.searchParams.get("redirect_uri")!), "the listener is closed afterwards");
});

test("the grant refreshes on the same common endpoint", async () => {
  const vault = memVault(JSON.stringify({ access_token: "OLD", refresh_token: "RT", expires_at: NOW.getTime() + 10_000 }));
  const seen: string[] = [];
  const token = await accessToken({ clientId: CLIENT_ID, tenant: COMMON_TENANT }, vault, async (url) => (seen.push(url), reply(200, { access_token: "NEW", expires_in: 3600 })), () => NOW);
  assert.equal(token, "NEW");
  assert.deepEqual(seen, [`${LOGIN}/common/oauth2/v2.0/token`]);
});

test("a refused consent is MailAuthError and nothing is stored; a timeout closes the listener", async () => {
  const vault = memVault();
  await assert.rejects(
    microsoftLoopbackSignIn(CLIENT_ID, {
      fetch: fakeMicrosoft("C").fetch,
      vault,
      timeoutMs: 10_000,
      openUrl: (url) => {
        const u = new URL(url);
        void fetch(`${u.searchParams.get("redirect_uri")}?state=${u.searchParams.get("state")}&error=consent_required`);
      },
    }),
    (e: Error) => e instanceof MailAuthError && /consent_required/.test(e.message),
  );
  assert.equal(vault.raw(), null);
  let closed = false;
  await assert.rejects(
    microsoftLoopbackSignIn(CLIENT_ID, { fetch: async () => assert.fail("no fetch"), vault: memVault(), timeoutMs: 20, openUrl: () => {}, listen: async () => ({ port: 4243, close: () => void (closed = true) }) }),
    MailAuthError,
  );
  assert.equal(closed, true);
});

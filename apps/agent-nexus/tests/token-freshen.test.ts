import { test } from "node:test";
import assert from "node:assert/strict";

import {
  doctorEnv,
  doctorPath,
  EXPIRY_BUFFER_MS,
  FreshenDeps,
  freshAccessToken,
  freshenToken,
  loginRefreshAllowed,
  needsFreshen,
  tokenExpiresAt,
  usageToken,
} from "../src/token-freshen.js";

const NOW = Date.parse("2026-07-25T12:00:00.000Z");

function cred(expiresAt: number | null, accessToken = "tok-a"): string {
  const oauth: Record<string, unknown> = { accessToken, refreshToken: "ref" };
  if (expiresAt !== null) oauth.expiresAt = expiresAt;
  return JSON.stringify({ claudeAiOauth: oauth });
}

/** A deps harness with recording seams; `store` is the credential the "store"
 *  holds, and `refreshTo` is what a health-check run replaces it with. */
function harness(opts: {
  store: string | null;
  refreshTo?: string | null;
  lastAttempt?: number;
  healthCheckOk?: boolean;
  now?: number;
  cooldownMs?: number;
}): { deps: FreshenDeps; runs: string[]; attempts: number[] } {
  const runs: string[] = [];
  const attempts: number[] = [];
  let store = opts.store;
  const deps: FreshenDeps = {
    now: () => opts.now ?? NOW,
    readCredential: () => store,
    readLastAttempt: () => opts.lastAttempt ?? 0,
    recordAttempt: (_dir, at) => attempts.push(at),
    runHealthCheck: (dir) => {
      runs.push(dir);
      if (opts.healthCheckOk === false) return "/x/claude: ENOENT";
      if (opts.refreshTo !== undefined) store = opts.refreshTo;
      return true;
    },
    cooldownMs: opts.cooldownMs ?? 10 * 60 * 1000,
    bufferMs: EXPIRY_BUFFER_MS,
  };
  return { deps, runs, attempts };
}

test("tokenExpiresAt: reads the claim, null on absent / unparseable", () => {
  assert.equal(tokenExpiresAt(cred(NOW + 1000)), NOW + 1000);
  assert.equal(tokenExpiresAt(cred(null)), null);
  assert.equal(tokenExpiresAt("not json"), null);
  assert.equal(tokenExpiresAt(null), null);
  assert.equal(tokenExpiresAt(JSON.stringify({ claudeAiOauth: { expiresAt: "soon" } })), null);
});

test("needsFreshen: spent once inside the buffer, not before", () => {
  assert.equal(needsFreshen(cred(NOW + EXPIRY_BUFFER_MS + 1_000), NOW), false);
  assert.equal(needsFreshen(cred(NOW + EXPIRY_BUFFER_MS - 1_000), NOW), true);
  assert.equal(needsFreshen(cred(NOW - 1_000), NOW), true);
});

// No evidence of expiry is NOT evidence of expiry — spawning Claude Code on an
// unreadable credential would burn a process on every poll for a profile that
// simply has not run yet.
test("needsFreshen: unreadable / claimless credential is never reported spent", () => {
  assert.equal(needsFreshen(null, NOW), false);
  assert.equal(needsFreshen("not json", NOW), false);
  assert.equal(needsFreshen(cred(null), NOW), false);
});

test("freshenToken: a live token is left alone — no health check, no attempt stamp", () => {
  const h = harness({ store: cred(NOW + 60 * 60 * 1000) });
  assert.equal(freshenToken("/cfg", h.deps), "not-needed");
  assert.deepEqual(h.runs, []);
  assert.deepEqual(h.attempts, []);
});

test("freshenToken: an expired token is refreshed via the health check", () => {
  const h = harness({ store: cred(NOW - 1_000), refreshTo: cred(NOW + 8 * 60 * 60 * 1000, "tok-b") });
  assert.equal(freshenToken("/cfg", h.deps), "refreshed");
  assert.deepEqual(h.runs, ["/cfg"]);
  assert.deepEqual(h.attempts, [NOW]);
});

// The cooldown is what keeps a genuinely dead login (refresh token revoked or
// expired) from spawning a process on every GUI refresh cycle.
test("freshenToken: within the cooldown nothing is spawned", () => {
  const h = harness({ store: cred(NOW - 1_000), lastAttempt: NOW - 60_000, cooldownMs: 10 * 60 * 1000 });
  assert.equal(freshenToken("/cfg", h.deps), "cooling-down");
  assert.deepEqual(h.runs, []);
});

test("freshenToken: past the cooldown it tries again", () => {
  const h = harness({
    store: cred(NOW - 1_000),
    refreshTo: cred(NOW + 8 * 60 * 60 * 1000, "tok-b"),
    lastAttempt: NOW - 11 * 60 * 1000,
    cooldownMs: 10 * 60 * 1000,
  });
  assert.equal(freshenToken("/cfg", h.deps), "refreshed");
  assert.deepEqual(h.runs, ["/cfg"]);
});

test("freshenToken: a missing / unspawnable claude binary degrades to unavailable", () => {
  const h = harness({ store: cred(NOW - 1_000), healthCheckOk: false });
  assert.equal(freshenToken("/cfg", h.deps), "unavailable");
  // The attempt is still stamped: an uninstalled CLI must not be retried on
  // every cycle either.
  assert.deepEqual(h.attempts, [NOW]);
});

// A dead login runs the health check but the store stays expired — reported
// honestly rather than as a refresh, and the stamp holds off the next attempt.
test("freshenToken: health check ran but the token is still spent", () => {
  const h = harness({ store: cred(NOW - 1_000), refreshTo: cred(NOW - 500) });
  assert.equal(freshenToken("/cfg", h.deps), "still-expired");
  assert.deepEqual(h.runs, ["/cfg"]);
});

test("doctorPath lets an npm-installed claude find its node under the service's minimal PATH", { skip: process.platform === "win32" }, () => {
  const minimal = "/usr/bin:/bin:/usr/sbin:/sbin";
  assert.equal(
    doctorPath("/opt/homebrew/bin/claude", "/opt/homebrew/Cellar/node/26.7.0/bin/node", minimal),
    `/opt/homebrew/bin:/opt/homebrew/Cellar/node/26.7.0/bin:${minimal}`,
  );
  // A bare name resolved on PATH adds nothing but node; duplicates are dropped.
  assert.equal(doctorPath("claude", "/usr/bin/node", minimal), minimal);
  assert.equal(doctorPath("/usr/local/bin/claude", "/usr/local/bin/node", undefined), "/usr/local/bin");
});

test("usageToken reports why a spent token was not refreshed, so the service can log it", () => {
  const seen: [string, string | undefined][] = [];
  const h = harness({ store: cred(NOW - 1_000), healthCheckOk: false });
  usageToken("/cfg", h.deps, true, (o, reason) => seen.push([o, reason]));
  assert.deepEqual(seen, [["unavailable", "/x/claude: ENOENT"]]);
});

// Three background health checks once updated Claude Code at the same moment;
// the racing npm installs left no Claude Code installed at all.
test("doctorEnv: the health check never auto-updates Claude Code and targets the profile", () => {
  const env = doctorEnv("/opt/homebrew/bin/claude", "/p/cfg", "/usr/bin/node", { PATH: "/usr/bin", HOME: "/h", DISABLE_AUTOUPDATER: "0" });
  assert.equal(env.DISABLE_AUTOUPDATER, "1");
  assert.equal(env.CLAUDE_CONFIG_DIR, "/p/cfg");
  assert.equal(env.HOME, "/h");
  assert.equal(env.PATH, doctorPath("/opt/homebrew/bin/claude", "/usr/bin/node", "/usr/bin"));
});

test("freshAccessToken: returns the token the store holds AFTER the freshen", () => {
  const h = harness({ store: cred(NOW - 1_000, "tok-old"), refreshTo: cred(NOW + 8 * 60 * 60 * 1000, "tok-new") });
  assert.equal(freshAccessToken("/cfg", h.deps), "tok-new");
});

test("freshAccessToken: an untouched live token comes back unchanged", () => {
  const h = harness({ store: cred(NOW + 60 * 60 * 1000, "tok-live") });
  assert.equal(freshAccessToken("/cfg", h.deps), "tok-live");
  assert.deepEqual(h.runs, []);
});

test("freshAccessToken: no credential at all → null, and nothing is spawned", () => {
  const h = harness({ store: null });
  assert.equal(freshAccessToken("/cfg", h.deps), null);
  assert.deepEqual(h.runs, []);
});

test("usageToken: when a refresh is not allowed a valid token is used, an expired one is not, and nothing is spawned", () => {
  const valid = harness({ store: cred(NOW + 60 * 60 * 1000), refreshTo: cred(NOW + 9e9, "tok-b") });
  assert.equal(usageToken("/p", valid.deps, false), "tok-a");
  const expired = harness({ store: cred(NOW - 1000), refreshTo: cred(NOW + 9e9, "tok-b") });
  assert.equal(usageToken("/p", expired.deps, false), null);
  assert.deepEqual(expired.runs, [], "no refresh may run when it is not allowed");
  // Allowed: an expired login is refreshed as before.
  const own = harness({ store: cred(NOW - 1000), refreshTo: cred(NOW + 9e9, "tok-b") });
  assert.equal(usageToken("/p", own.deps, true), "tok-b");
  assert.deepEqual(own.runs, ["/p"]);
});

test("loginRefreshAllowed: only with Keep accounts signed in on, an own login, and no session running on it", () => {
  const ok = { keepSignedIn: true, sharesDefaultLogin: false, liveSession: false };
  assert.equal(loginRefreshAllowed(ok), true);
  // Each guard alone blocks the refresh.
  assert.equal(loginRefreshAllowed({ ...ok, keepSignedIn: false }), false);
  assert.equal(loginRefreshAllowed({ ...ok, sharesDefaultLogin: true }), false); // whichever side refreshes first signs the other out
  assert.equal(loginRefreshAllowed({ ...ok, liveSession: true }), false); // the running session refreshes its own login
});

test("doctorEnv: shell auth overrides and an inherited config dir never reach the refresh", () => {
  const inherited = {
    PATH: "/usr/bin",
    HOME: "/h",
    ANTHROPIC_API_KEY: "k",
    ANTHROPIC_AUTH_TOKEN: "t",
    CLAUDE_CODE_OAUTH_TOKEN: "o",
    ANTHROPIC_BASE_URL: "https://proxy.invalid",
    CLAUDE_CONFIG_DIR: "/somewhere/else",
  };
  const env = doctorEnv("claude", "/p/cfg", "/usr/bin/node", inherited);
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_BASE_URL"]) assert.equal(k in env, false, k);
  assert.equal(env.CLAUDE_CONFIG_DIR, "/p/cfg");
  assert.equal(env.HOME, "/h");
  assert.equal(inherited.ANTHROPIC_API_KEY, "k", "the caller's env is not mutated");
});

test("freshenToken: a refresh that leaves the store on another account than the pin is identity-changed", () => {
  const h = harness({ store: cred(NOW - 1_000), refreshTo: cred(NOW + 8 * 60 * 60 * 1000, "tok-b") });
  let stamp = "a@example.com";
  h.deps.runHealthCheck = (dir) => {
    h.runs.push(dir);
    stamp = "b@example.com";
    return true;
  };
  let first = true;
  h.deps.readCredential = () => (first ? ((first = false), cred(NOW - 1_000)) : cred(NOW + 8 * 60 * 60 * 1000, "tok-b"));
  h.deps.pinnedEmail = () => "A@example.com";
  h.deps.storeEmail = () => stamp;
  assert.equal(freshenToken("/cfg", h.deps), "identity-changed");
});

test("freshenToken: the pin's own account after a refresh, or no pin at all, is refreshed", () => {
  const same = harness({ store: cred(NOW - 1_000), refreshTo: cred(NOW + 8 * 60 * 60 * 1000, "tok-b") });
  same.deps.pinnedEmail = () => "A@example.com";
  same.deps.storeEmail = () => "a@example.com";
  assert.equal(freshenToken("/cfg", same.deps), "refreshed");
  const unpinned = harness({ store: cred(NOW - 1_000), refreshTo: cred(NOW + 8 * 60 * 60 * 1000, "tok-b") });
  unpinned.deps.pinnedEmail = () => null;
  unpinned.deps.storeEmail = () => "b@example.com";
  assert.equal(freshenToken("/cfg", unpinned.deps), "refreshed");
});

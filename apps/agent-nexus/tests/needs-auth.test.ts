import { test } from "node:test";
import assert from "node:assert/strict";

import type { AuthStatus } from "../src/auth-status.js";

const { authCandidates } = await import("../src/commands/needs.js");

const NOW = Date.parse("2026-11-29T12:00:00Z");
const DAY = 86_400_000;

function row(over: Partial<AuthStatus>): AuthStatus {
  return { provider: "claude", name: "work", state: "connected", expiresAt: null, lastRefreshAt: null, keptFreshBy: "x", detail: "d", ...over };
}

test("4.3: an expiring login is a Needs-you item days ahead, with sign-in as its action", () => {
  const ends = new Date(NOW + 2 * DAY).toISOString();
  const [c] = authCandidates([row({ state: "expiring", expiresAt: ends })]);
  assert.equal(c.kind, "signin");
  assert.equal(c.subject, "claude/work");
  assert.equal(c.ending, "expiring");
  assert.match(c.what, /login ends 2026-12-01/);
  assert.equal(c.verb, "Sign in");
  assert.equal(c.version, `expiring:${ends}`);
});

test("4.3: every typed ending becomes one item with the action that fixes it", () => {
  const rows = [
    row({ name: "a", state: "lent", ending: "lent", lentTo: "p", detail: "Lent to p" }),
    row({ name: "b", state: "sign-in-needed", ending: "refresh-window-ended", expiresAt: new Date(NOW - DAY).toISOString() }),
    row({ name: "c", state: "sign-in-needed", ending: "cleared-by-provider" }),
    row({ name: "d", state: "sign-in-needed", ending: "never-signed-in" }),
    row({ provider: "codex", name: "e", state: "connected", ending: "shares-default-login" }),
  ];
  const out = authCandidates(rows);
  assert.deepEqual(out.map((c) => `${c.subject}:${c.ending}:${c.verb}`), [
    "claude/a:lent:End lease",
    "claude/b:refresh-window-ended:Sign in",
    "claude/c:cleared-by-provider:Sign in",
    "codex/e:shares-default-login:Sign in",
  ], "never-signed-in stays with the identity check's own \"is not signed in\" item");
  assert.equal(out[0].detail, "agent-switch rebind --restore --profile p");
  assert.match(out[0].what, /is lent to p/);
  // 4.4: the standing item for a profile on the default install's login.
  assert.equal(out[3].what, "shares the default install's login — give it its own login");
  assert.equal(out[3].detail, "agent-switch login --provider codex e");
});

test("4.3: a connected login without an ending, or a provider the queue does not cover, adds nothing", () => {
  assert.deepEqual(authCandidates([row({}), row({ provider: "antigravity", state: "sign-in-needed", ending: "never-signed-in" })]), []);
});

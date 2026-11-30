import { test } from "node:test";
import assert from "node:assert/strict";

import { AUTH_ENDINGS, antigravityAuthStatus, claudeAuthStatus, codexAuthStatus, withAccountContext } from "../src/auth-status.js";

const now = Date.parse("2026-11-29T12:00:00Z");
const cred = (extra: Record<string, unknown>) => JSON.stringify({ claudeAiOauth: { accessToken: "at-x", refreshToken: "rt-x", expiresAt: now + 3600e3, ...extra } });

test("4.2: every ended login carries one typed ending; a live one carries none", () => {
  assert.deepEqual([...AUTH_ENDINGS].sort(), ["cleared-by-provider", "lent", "never-signed-in", "refresh-window-ended", "shares-default-login"]);
  assert.equal(claudeAuthStatus("w", null, null, now).ending, "never-signed-in");
  assert.equal(claudeAuthStatus("w", JSON.stringify({ claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0 } }), null, now).ending, "cleared-by-provider");
  const ended = claudeAuthStatus("w", cred({ refreshTokenExpiresAt: now - 1 }), null, now);
  assert.equal(ended.state, "sign-in-needed", "the state the GUI reads is unchanged");
  assert.equal(ended.ending, "refresh-window-ended");
  assert.equal(claudeAuthStatus("w", cred({ refreshTokenExpiresAt: now + 86400e3 }), null, now).ending, undefined, "expiring is a state, not an ending");
  assert.equal(claudeAuthStatus("w", cred({}), null, now).ending, undefined);
  assert.equal(codexAuthStatus("w", null, now).ending, "never-signed-in");
  assert.equal(antigravityAuthStatus("w", false).ending, "never-signed-in");
});

test("3.5: a lent profile reads lent with the restore command, not \"No stored login\"", () => {
  const empty = claudeAuthStatus("a", null, null, now);
  const s = withAccountContext(empty, { lentTo: "p", shared: false });
  assert.equal(s.state, "lent");
  assert.equal(s.ending, "lent");
  assert.equal(s.lentTo, "p");
  assert.equal(s.detail, "Lent to p — `agent-switch rebind --restore --profile p` ends it");
  assert.doesNotMatch(s.detail, /No stored login/);
});

test("4.2: a profile sharing the default install's login says so; a more specific ending wins", () => {
  const live = claudeAuthStatus("d", cred({}), null, now);
  assert.equal(withAccountContext(live, { shared: true }).ending, "shares-default-login");
  assert.equal(withAccountContext(live, { shared: false }).ending, undefined);
  const gone = claudeAuthStatus("d", null, null, now);
  assert.equal(withAccountContext(gone, { shared: true }).ending, "never-signed-in");
});

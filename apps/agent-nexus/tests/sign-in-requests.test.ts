import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-signin-req-"));
process.env.AGENT_SWITCH_HOME = home;
const r = await import("../src/sign-in-requests.js");

const T0 = Date.parse("2026-12-01T10:00:00.000Z");

test("request → take → finish: the app takes an open request once, the CLI reads the outcome", () => {
  const req = r.createRequest("claude", "MBerg", T0);
  assert.equal(r.readRequest(req.id)?.state, "open");
  const taken = r.takeOpenRequests(T0 + 1000);
  assert.deepEqual(taken.map((x) => [x.id, x.provider, x.name]), [[req.id, "claude", "MBerg"]]);
  assert.equal(r.readRequest(req.id)?.state, "taken");
  assert.deepEqual(r.takeOpenRequests(T0 + 2000), [], "taken once");
  assert.equal(r.finishRequest(req.id, "wrong-account", T0 + 3000), true);
  const done = r.readRequest(req.id);
  assert.equal(done?.state, "done");
  assert.equal(done?.outcome, "wrong-account");
});

test("an open request older than the pick-up window is never taken (an app started hours later does not sign in by surprise)", () => {
  const req = r.createRequest("claude", "Old", T0);
  assert.deepEqual(r.takeOpenRequests(T0 + r.PICKUP_WINDOW_MS + 1).filter((x) => x.id === req.id), []);
  assert.equal(r.readRequest(req.id)?.state, "expired");
});

test("finish only applies to a taken request, and only with a known outcome", () => {
  const req = r.createRequest("codex", "W", T0);
  assert.equal(r.finishRequest(req.id, "verified", T0), false, "not taken yet");
  r.takeOpenRequests(T0 + 10);
  assert.equal(r.finishRequest(req.id, "nonsense" as never, T0), false);
  assert.equal(r.finishRequest("../../etc/passwd", "verified", T0), false, "ids are ours only");
  assert.equal(r.finishRequest(req.id, "cancelled", T0), true);
  assert.equal(r.finishRequest(req.id, "verified", T0), false, "done stays done");
  assert.equal(r.readRequest(req.id)?.outcome, "cancelled");
});

test("cancel: an untaken request the CLI gives up on can no longer be taken", () => {
  const req = r.createRequest("claude", "Gone", T0);
  r.cancelRequest(req.id);
  assert.deepEqual(r.takeOpenRequests(T0 + 10).filter((x) => x.id === req.id), []);
});

test("a malformed or foreign file in the folder is ignored, never taken", () => {
  fs.writeFileSync(path.join(r.requestsDir(), "junk.json"), "{not json");
  fs.writeFileSync(path.join(r.requestsDir(), "x.json"), JSON.stringify({ id: "x", provider: "evil", name: "../a", state: "open", createdAt: new Date(T0).toISOString() }));
  assert.deepEqual(r.takeOpenRequests(T0 + 10).filter((x) => x.id === "x"), []);
});

test("exitCodeFor: verified 0, wrong account 4 (login's own code), anything else 1", () => {
  assert.equal(r.exitCodeFor("verified"), 0);
  assert.equal(r.exitCodeFor("wrong-account"), 4);
  for (const o of ["unfinished", "cancelled", "error"] as const) assert.equal(r.exitCodeFor(o), 1);
});

test("waitFor: returns once the predicate holds, null at the deadline", async () => {
  let n = 0;
  const clock = { t: 0 };
  const got = await r.waitFor(() => (++n >= 3 ? "yes" : null), 10_000, { now: () => clock.t, sleep: async (ms) => void (clock.t += ms), stepMs: 500 });
  assert.equal(got, "yes");
  const none = await r.waitFor(() => null, 2000, { now: () => clock.t, sleep: async (ms) => void (clock.t += ms), stepMs: 500 });
  assert.equal(none, null);
});

test("signInViaApp: a fresh mark from the app's poll means running; a stale one does not; off switches it off", () => {
  r.noteAppAlive(T0);
  assert.equal(r.appAlive(T0 + r.ALIVE_MS), true);
  assert.equal(r.appAlive(T0 + r.ALIVE_MS + 1), false);
  assert.equal(r.signInViaApp({ HOME: home }, T0 + 1000), "running");
  assert.equal(r.signInViaApp({ HOME: home, AGENT_NEXUS_APP_SIGNIN: "off" }, T0 + 1000), null);
  assert.equal(r.signInViaApp({ HOME: home }, T0 + r.ALIVE_MS + 1), null, "no mark, no bundle under this HOME");
});

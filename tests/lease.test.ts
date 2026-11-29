import { test } from "node:test";
import assert from "node:assert/strict";

import { effectiveAccount, endLeasesOnce, LEASE_GRACE_MS, LEASE_RETRY_MS, leaseDecision, lentDetail, restoreCommand, runRefusal, type LeaseDeps, type RefusedLeases } from "../src/lease.js";
import { RebindRefused, type BindingMarker } from "../src/rebind.js";

const T0 = Date.parse("2026-11-29T12:00:00Z");
const DAY = 86_400_000;

test("3.5 effectiveAccount: own, lent to a borrower, borrowing from another profile; other providers are always own", () => {
  const d = { borrowing: (n: string) => (n === "p" ? "a" : null), lentTo: (n: string) => (n === "a" ? "p" : null) };
  assert.deepEqual(effectiveAccount("claude", "x", d), { via: "own" });
  assert.deepEqual(effectiveAccount("claude", "a", d), { via: "lease", lentTo: "p" });
  assert.deepEqual(effectiveAccount("claude", "p", d), { via: "lease", borrowedFrom: "a" });
  assert.deepEqual(effectiveAccount("codex", "a", d), { via: "own" });
});

test("3.5 the lent wording names the borrower and the restore that ends it", () => {
  assert.equal(restoreCommand("p"), "agent-switch rebind --restore --profile p");
  assert.equal(lentDetail("p"), "Lent to p — `agent-switch rebind --restore --profile p` ends it");
});

const lease = (over: Partial<Parameters<typeof leaseDecision>[0]> = {}) => ({ boundAt: T0, endsAt: T0 + 5 * DAY, live: true, now: T0 + DAY, ...over });

test("3.3 leaseDecision: a lease with its session and time left is kept", () => {
  assert.deepEqual(leaseDecision(lease()), { kind: "keep" });
});

test("3.3 leaseDecision: endsAt passed → end; the borrowing session gone → end (after a short grace)", () => {
  assert.deepEqual(leaseDecision(lease({ now: T0 + 5 * DAY })), { kind: "end", why: "ended" });
  assert.deepEqual(leaseDecision(lease({ live: false })), { kind: "end", why: "session-gone" });
  // Bound a moment ago with no session yet (the user starts it next): not ended.
  assert.deepEqual(leaseDecision(lease({ live: false, now: T0 + LEASE_GRACE_MS - 1 })), { kind: "keep" });
});

test("3.3 leaseDecision: a refused restore is retried at most hourly", () => {
  const refusedAt = T0 + DAY;
  assert.deepEqual(leaseDecision(lease({ live: false, now: refusedAt + 60_000, refusedAt })), { kind: "wait", until: refusedAt + LEASE_RETRY_MS });
  assert.deepEqual(leaseDecision(lease({ live: false, now: refusedAt + LEASE_RETRY_MS, refusedAt })), { kind: "end", why: "session-gone" });
  assert.equal(LEASE_RETRY_MS, 3_600_000);
});

function marker(over: Partial<BindingMarker> = {}): BindingMarker {
  return { boundToProfile: "a", boundAt: new Date(T0).toISOString(), endsAt: new Date(T0 + 5 * DAY).toISOString(), runningOwnStash: "s1", targetOrigStash: "s2", targetFileMoved: false, ...over };
}

function deps(over: Partial<LeaseDeps> = {}) {
  const logs: string[] = [];
  const restored: string[] = [];
  const activity: string[] = [];
  let now = T0 + DAY;
  const d: LeaseDeps = {
    profiles: () => ["p", "q"],
    binding: (n) => (n === "p" ? marker() : null),
    live: () => false,
    restore: async (n) => void restored.push(n),
    log: (l) => logs.push(l),
    activity: (target, action) => activity.push(`${target}: ${action}`),
    now: () => now,
    ...over,
  };
  return { d, logs, restored, activity, advance: (ms: number) => (now += ms) };
}

test("3.3 endLeasesOnce: a lease whose session is gone is ended by the ordinary restore, once", async () => {
  const f = deps();
  const refused: RefusedLeases = new Map();
  await endLeasesOnce(f.d, refused);
  assert.deepEqual(f.restored, ["p"]);
  assert.equal(f.activity.length, 1);
  assert.match(f.activity[0], /claude\/p: back on its own account/);
  assert.match(f.logs[0], /claude\/p.*session ended/);
  // A live lease is left alone.
  const g = deps({ live: () => true });
  await endLeasesOnce(g.d, new Map());
  assert.deepEqual(g.restored, []);
});

test("3.3 endLeasesOnce: a refused restore is logged once with its reason and not retried every tick", async () => {
  let tries = 0;
  const f = deps({
    restore: async () => {
      tries++;
      throw new RebindRefused("running profile \"p\"'s token changed since the rebind and its account could not be verified");
    },
  });
  const refused: RefusedLeases = new Map();
  await endLeasesOnce(f.d, refused);
  f.advance(60_000);
  await endLeasesOnce(f.d, refused);
  f.advance(60_000);
  await endLeasesOnce(f.d, refused);
  assert.equal(tries, 1, "not retried within the hour");
  assert.equal(f.logs.length, 1);
  assert.match(f.logs[0], /claude\/p.*could not be verified/);
  f.advance(LEASE_RETRY_MS);
  await endLeasesOnce(f.d, refused);
  assert.equal(tries, 2, "retried after an hour");
  assert.equal(f.logs.length, 1, "the same reason is not logged again");
  // The marker ended some other way → its memory is dropped.
  const g = deps({ ...f.d, binding: () => null });
  await endLeasesOnce(g.d, refused);
  assert.equal(refused.size, 0);
});

test("3.3 endLeasesOnce: no binding → nothing read, nothing restored", async () => {
  const f = deps({ binding: () => null });
  await endLeasesOnce(f.d, new Map());
  assert.deepEqual(f.restored, []);
  assert.deepEqual(f.logs, []);
});

test("3.5 run on a lent profile refuses with the restore command; own and borrowing profiles start", () => {
  assert.equal(
    runRefusal("a", { via: "lease", lentTo: "p" }),
    "\"a\" is lent to p — its login serves p's session right now. End the lease first: agent-switch rebind --restore --profile p",
  );
  assert.equal(runRefusal("x", { via: "own" }), null);
  assert.equal(runRefusal("p", { via: "lease", borrowedFrom: "a" }), null);
});

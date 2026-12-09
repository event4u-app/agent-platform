import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as A from "../src/usage-attempt.js";
import * as D from "../src/daemon.js";

const MIN = 60_000;

function profile(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "asw-attempt-"));
}

/** A fetch stand-in that counts the usage requests it is asked for. */
function fakeFetch(replies: any[]) {
  const fn = Object.assign(async () => replies[Math.min(fn.calls++, replies.length - 1)], { calls: 0 });
  return fn;
}

test("recordAttempt: a throttled read with Retry-After waits exactly that, capped at 30 min", () => {
  const dir = profile();
  const now = Date.parse("2026-12-09T10:00:00Z");
  let rec = A.recordAttempt(dir, { outcome: "throttled", retryAfterMs: 10 * MIN }, { now, baseMs: MIN, stamp: "s1" });
  assert.equal(rec.notBefore, new Date(now + 10 * MIN).toISOString());
  assert.equal(rec.failures, 1);
  assert.equal(rec.outcome, "throttled");
  rec = A.recordAttempt(dir, { outcome: "throttled", retryAfterMs: 5 * 60 * MIN }, { now, baseMs: MIN, stamp: "s1" });
  assert.equal(rec.notBefore, new Date(now + 30 * MIN).toISOString(), "capped at 30 min");
  assert.deepEqual(A.readAttempt(dir), rec, "the record is on disk");
  assert.ok(fs.existsSync(path.join(dir, A.ATTEMPT_FILE)));
});

test("recordAttempt: other failures double from the base interval; ok clears it", () => {
  const dir = profile();
  const now = 1_000_000_000;
  let rec = A.recordAttempt(dir, { outcome: "provider-error", status: 503 }, { now, baseMs: MIN });
  assert.equal(rec.notBefore, new Date(now + 2 * MIN).toISOString());
  rec = A.recordAttempt(dir, { outcome: "offline" }, { now, baseMs: MIN });
  assert.equal(rec.notBefore, new Date(now + 4 * MIN).toISOString());
  rec = A.recordAttempt(dir, { outcome: "throttled", retryAfterMs: null }, { now, baseMs: MIN });
  assert.equal(rec.notBefore, new Date(now + 8 * MIN).toISOString(), "throttled without a header doubles too");
  rec = A.recordAttempt(dir, { outcome: "ok", body: {} }, { now, baseMs: MIN });
  assert.equal(rec.failures, 0);
  assert.equal(rec.notBefore, null);
});

test("attemptBlocks: until notBefore, unless the login changed", () => {
  const now = 1_000_000_000;
  const rec = A.nextAttemptRecord(null, "throttled", { now, baseMs: MIN, retryAfterMs: 5 * MIN, stamp: "login-1" });
  assert.equal(A.attemptBlocks(rec, now + 5 * MIN - 1, "login-1"), true);
  assert.equal(A.attemptBlocks(rec, now + 5 * MIN, "login-1"), false);
  assert.equal(A.attemptBlocks(rec, now + 1, "login-2"), false, "signed in again");
  assert.equal(A.attemptBlocks(rec, now + 1, undefined), true, "no login known: time alone decides");
  assert.equal(A.attemptBlocks(null, now), false);
});

test("requests: counted per hour, older than 24 h dropped; a blocked read counts nothing", async () => {
  const dir = profile();
  const t0 = Date.parse("2026-12-08T09:30:00Z");
  A.recordAttempt(dir, { outcome: "ok", body: {} }, { now: t0, baseMs: MIN });
  A.recordAttempt(dir, { outcome: "ok", body: {} }, { now: t0 + 10 * MIN, baseMs: MIN });
  const t1 = Date.parse("2026-12-09T10:05:00Z");
  A.recordAttempt(dir, { outcome: "throttled", retryAfterMs: 20 * MIN }, { now: t1, baseMs: MIN });
  const rec = A.readAttempt(dir)!;
  assert.deepEqual(rec.requests, { "2026-12-09T10": 1 }, "the hour from yesterday 09:00 fell out of the window");
  // A Codex read is recorded but is not an Anthropic request.
  A.recordAttempt(dir, { outcome: "ok", body: {} }, { now: t1 + 30 * MIN, baseMs: MIN, countRequest: false });
  assert.deepEqual(A.readAttempt(dir)!.requests, { "2026-12-09T10": 1 });

  const fetch = fakeFetch([{ outcome: "ok", body: {} }]);
  const before = A.readAttempt(dir);
  const dir2 = profile();
  A.recordAttempt(dir2, { outcome: "throttled", retryAfterMs: 20 * MIN }, { now: t1, baseMs: MIN });
  const snap = await A.readUsageGated(dir2, "tok", { now: t1 + MIN, fetch });
  assert.equal(snap, null);
  assert.equal(fetch.calls, 0);
  assert.deepEqual(A.readAttempt(dir), before);
  assert.deepEqual(A.readAttempt(dir2)!.requests, { "2026-12-09T10": 1 }, "nothing recorded for the blocked read");
});

test("requestSummary: the last 24 h per hour, with a fake clock", () => {
  const now = Date.parse("2026-12-09T10:20:00Z");
  const rec = { requests: { "2026-12-08T10": 9, "2026-12-08T11": 2, "2026-12-09T09": 3, "2026-12-09T10": 4 } } as any;
  assert.deepEqual(A.requestSummary(rec, now), {
    last24h: 9,
    perHour: [
      { hour: "2026-12-08T11", count: 2 },
      { hour: "2026-12-09T09", count: 3 },
      { hour: "2026-12-09T10", count: 4 },
    ],
  });
  assert.deepEqual(A.requestSummary(null, now), { last24h: 0, perHour: [] });
});

test("daemon records throttled until T; a CLI read before T makes no request; a daemon restart before T makes none either", async () => {
  const dir = profile();
  const now = Date.parse("2026-12-09T10:00:00Z");
  const T = now + 10 * MIN;
  // The daemon's read: the server throttles for 10 min.
  const daemonFetch = fakeFetch([{ outcome: "throttled", retryAfterMs: 10 * MIN }]);
  assert.equal(await A.readUsageGated(dir, "tok", { now, baseMs: MIN, fetch: daemonFetch }), null);
  assert.equal(daemonFetch.calls, 1);
  assert.equal(A.readAttempt(dir)!.notBefore, new Date(T).toISOString());

  // A CLI read (status, the app's status --json) before T: no request, and no token is even asked for.
  const cliFetch = fakeFetch([{ outcome: "ok", body: {} }]);
  let tokenAsked = false;
  assert.equal(await A.readUsageGated(dir, () => ((tokenAsked = true), "tok"), { now: T - 1, fetch: cliFetch }), null);
  assert.equal(cliFetch.calls, 0);
  assert.equal(tokenAsked, false);

  // A restarted daemon has no memory of its own; the record on disk still holds it back.
  const reader = (n: string) => (n === "work" ? A.readAttempt(dir) : null);
  assert.deepEqual(D.dueTargets("claude", ["work", "other"], reader, T - 1, () => null), ["other"]);
  assert.deepEqual(D.dueTargets("claude", ["work", "other"], reader, T, () => null), ["work", "other"]);

  // At T the read goes out again, and an ok clears the record.
  const later = fakeFetch([{ outcome: "ok", body: { five_hour: { utilization: 12, resets_at: null } } }]);
  const snap = await A.readUsageGated(dir, "tok", { now: T, fetch: later });
  assert.equal(later.calls, 1);
  assert.ok(snap);
  assert.equal(A.readAttempt(dir)!.notBefore, null);
});

test("no login to read with: the daemon records sign-in-needed without a request; a one-off reader records nothing", async () => {
  const dir = profile();
  const fetch = fakeFetch([{ outcome: "ok", body: {} }]);
  assert.equal(await A.readUsageGated(dir, () => null, { now: 1_000_000, fetch }), null);
  assert.equal(A.readAttempt(dir), null);
  assert.equal(await A.readUsageGated(dir, null, { now: 1_000_000, fetch, stampOf: () => null, recordMissingLogin: true }), null);
  assert.equal(fetch.calls, 0);
  const rec = A.readAttempt(dir)!;
  assert.equal(rec.outcome, "sign-in-needed");
  assert.deepEqual(rec.requests, {});
});

test("every usage reader goes through the gate, and the in-memory backoff is gone", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");
  const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
  const daemon = read("daemon.ts");
  assert.doesNotMatch(daemon, /new Map<string, ProfileBackoff>|backoff: Map</);
  assert.match(daemon.slice(daemon.indexOf("async function snapshotFor("), daemon.indexOf("function loginStampFor(")), /readUsageGated\(/);
  const shared = read("commands/shared.ts");
  assert.match(shared.slice(shared.indexOf("export async function claudeSnapshot("), shared.indexOf("export function cachedUsage(")), /readUsageGated\(/);
  const usage = read("commands/usage.ts");
  assert.match(usage.slice(usage.indexOf("export async function cmdStatus("), usage.indexOf("export async function cmdReset(")), /readUsageGated\(/);
  for (const f of ["daemon.ts", "commands/shared.ts", "commands/usage.ts"]) {
    assert.doesNotMatch(read(f), /\bfetchUsage\(/, `${f} reads usage only through the gate`);
  }
});

test("the daemon logs one request line per account per hour at most", () => {
  const t = Date.parse("2026-12-09T10:59:00Z");
  const rec = { requests: { "2026-12-09T10": 7 } } as any;
  const first = A.requestLogLine("claude/work", rec, undefined, t);
  assert.equal(first.line, null, "the first hour after a start is only noted");
  assert.equal(first.hour, "2026-12-09T10");
  assert.equal(A.requestLogLine("claude/work", rec, first.hour, t + 30_000).line, null, "same hour: quiet");
  const next = A.requestLogLine("claude/work", rec, first.hour, t + 2 * MIN);
  assert.equal(next.line, "usage requests: claude/work made 7 in the hour from 2026-12-09T10:00Z");
  assert.equal(next.hour, "2026-12-09T11");
});

// ---------- readReason: one English phrasing for a failed read ----------

const hhmm = (ms: number) => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function recOf(outcome: any, notBefore: string | null): A.AttemptRecord {
  return { v: 1, at: "2026-12-09T10:00:00.000Z", outcome, failures: outcome === "ok" ? 0 : 1, notBefore, stamp: null, requests: {} };
}

test("readReason: each failed outcome is named; ok and no record say nothing", () => {
  const now = Date.parse("2026-12-09T10:00:00Z");
  assert.equal(A.readReason(null, now), null);
  assert.equal(A.readReason(recOf("ok", null), now), null);
  assert.equal(A.readReason(recOf("sign-in-needed", null), now), "sign in again");
  assert.equal(A.readReason(recOf("refused", null), now), "the provider refused the usage read");
  assert.equal(A.readReason(recOf("provider-error", null), now), "the provider answered with an error");
  assert.equal(A.readReason(recOf("offline", null), now), "offline");
  assert.equal(A.readReason(recOf("unreadable", null), now), "the usage answer had an unknown shape");
});

test("readReason: throttled names the next try in local 24h time, and drops it once past or unknown", () => {
  const now = Date.parse("2026-12-09T10:00:00Z");
  const next = now + 40 * MIN;
  assert.equal(A.readReason(recOf("throttled", new Date(next).toISOString()), now), `the provider is throttling usage reads, next try ${hhmm(next)}`);
  assert.equal(A.readReason(recOf("throttled", new Date(now - MIN).toISOString()), now), "the provider is throttling usage reads");
  assert.equal(A.readReason(recOf("throttled", null), now), "the provider is throttling usage reads");
});

// ---------- review findings: racing readers, empty answers, login stamp, request count ----------

const windowsBody = { five_hour: { utilization: 12, resets_at: "2026-12-09T15:00:00Z" } };

test("a read that started before a newer recorded throttle does not lift its wait, but still counts and returns its snapshot", async () => {
  const dir = profile();
  let clock = Date.parse("2026-12-09T10:00:00Z");
  // Reader B passes the gate and its request is in flight.
  let releaseB!: (r: any) => void;
  const b = A.readUsageGated(dir, "tok", { now: () => clock, baseMs: MIN, fetch: () => new Promise((r) => (releaseB = r)) });
  // Reader A starts later, is throttled and records it while B is still waiting.
  clock += 1_000;
  const aFetch = fakeFetch([{ outcome: "throttled", retryAfterMs: 10 * MIN }]);
  assert.equal(await A.readUsageGated(dir, "tok", { now: () => clock, baseMs: MIN, fetch: aFetch }), null);
  const held = A.readAttempt(dir)!;
  assert.ok(held.notBefore);
  // B's request comes back ok after A recorded.
  clock += 1_000;
  releaseB({ outcome: "ok", body: windowsBody });
  assert.ok(await b, "B still hands its snapshot to its caller");
  const rec = A.readAttempt(dir)!;
  assert.equal(rec.notBefore, held.notBefore, "the newer throttle still holds");
  assert.equal(rec.outcome, "throttled");
  assert.equal(rec.requests[A.hourKey(clock)], 2, "both requests are counted");
  // A third reader is held back.
  const cFetch = fakeFetch([{ outcome: "ok", body: windowsBody }]);
  assert.equal(await A.readUsageGated(dir, "tok", { now: () => clock + 1_000, fetch: cFetch }), null);
  assert.equal(cFetch.calls, 0);
});

test("a request that started after the stored record still replaces it", async () => {
  const dir = profile();
  const t = Date.parse("2026-12-09T10:00:00Z");
  A.recordAttempt(dir, { outcome: "throttled", retryAfterMs: 10 * MIN }, { now: t, baseMs: MIN });
  const rec = A.recordAttempt(dir, { outcome: "ok", body: windowsBody }, { now: t + 11 * MIN, startedAt: t + 10 * MIN, baseMs: MIN });
  assert.equal(rec.notBefore, null);
  assert.equal(rec.outcome, "ok");
});

test("a 200 object with no usage windows is unreadable: recorded, no snapshot, backoff kept", async () => {
  const now = Date.parse("2026-12-09T10:00:00Z");
  const extraOnly = { extra_usage: { is_enabled: true, monthly_limit: 5000, used_credits: 3100, utilization: 62, currency: "USD", decimal_places: 2 } };
  for (const body of [{ message: "temporarily unavailable" }, extraOnly, {}]) {
    const dir = profile();
    A.recordAttempt(dir, { outcome: "provider-error", status: 503 }, { now: now - 5 * MIN, baseMs: MIN });
    const fetch = fakeFetch([{ outcome: "ok", body }]);
    assert.equal(await A.readUsageGated(dir, "tok", { now, baseMs: MIN, fetch }), null, JSON.stringify(body));
    const rec = A.readAttempt(dir)!;
    assert.equal(rec.outcome, "unreadable", JSON.stringify(body));
    assert.equal(rec.failures, 2, "the backoff goes on");
    assert.ok(rec.notBefore);
  }
});

function fixtureBody(name: string): any {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const f = path.join(dir, "tests", "fixtures", name);
    if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n"));
    dir = path.dirname(dir);
  }
  throw new Error(`fixture ${name} not found`);
}

test("the recorded usage answers stay ok", async () => {
  for (const name of ["extra-usage-absent.json", "extra-usage-off.json", "extra-usage-off-stale-limit.json", "extra-usage-on.json"]) {
    const dir = profile();
    const snap = await A.readUsageGated(dir, "tok", { now: 1_000_000_000, fetch: fakeFetch([{ outcome: "ok", body: fixtureBody(name) }]) });
    assert.ok(snap && snap.windows.length > 0, name);
    assert.equal(A.readAttempt(dir)!.outcome, "ok", name);
  }
});

test("the login stamp is taken before the request goes out, so a sign-in during it is not held back", async () => {
  const dir = profile();
  const now = Date.parse("2026-12-09T10:00:00Z");
  let login = "old-login";
  const fetch = async () => {
    login = "new-login"; // the person signs in while the request is in flight
    return { outcome: "throttled" as const, retryAfterMs: 10 * MIN };
  };
  await A.readUsageGated(dir, "tok", { now, baseMs: MIN, fetch, stampOf: () => login });
  const rec = A.readAttempt(dir)!;
  assert.equal(rec.stamp, "old-login");
  assert.equal(A.attemptBlocks(rec, now + MIN, "new-login"), false, "the new login is free to read");
});

test("every HTTP request a read sent is counted, each in the hour it was sent", () => {
  const dir = profile();
  const t1 = Date.parse("2026-12-09T10:59:58Z");
  const t2 = Date.parse("2026-12-09T11:00:01Z");
  const rec = A.recordAttempt(dir, { outcome: "ok", body: windowsBody, sentAt: [t1, t2] }, { now: t2 + 500, baseMs: MIN });
  assert.deepEqual(rec.requests, { "2026-12-09T10": 1, "2026-12-09T11": 1 });
  const again = A.recordAttempt(dir, { outcome: "throttled", retryAfterMs: 2_000, sentAt: [t2 + 1_000, t2 + 3_000] }, { now: t2 + 3_500, baseMs: MIN });
  assert.deepEqual(again.requests, { "2026-12-09T10": 1, "2026-12-09T11": 3 });
});

test("status names the recorded reason when the profile read worked but the usage read failed", async () => {
  const { usageUnavailableLine } = await import("../src/commands/usage.js");
  const now = Date.parse("2026-12-09T10:00:00Z");
  const refused = usageUnavailableLine(recOf("refused", null), true, now)!;
  assert.match(refused, /the provider refused the usage read/);
  assert.doesNotMatch(refused, /API shape/);
  assert.match(usageUnavailableLine(recOf("provider-error", null), true, now)!, /the provider answered with an error/);
  assert.match(usageUnavailableLine(recOf("offline", null), true, now)!, /offline/);
  assert.match(usageUnavailableLine(recOf("unreadable", null), true, now)!, /API shape changed\?/);
  assert.match(usageUnavailableLine(recOf("throttled", null), true, now)!, /throttling/);
  assert.equal(usageUnavailableLine(null, false, now), null, "nothing recorded, profile read failed too: probe the login");
});

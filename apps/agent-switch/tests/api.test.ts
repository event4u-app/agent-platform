import { test } from "node:test";
import assert from "node:assert/strict";

import { classifyAuthStatus } from "../src/api.js";

// The pure core of the read-only login check (checkAuth). A dead login is ONLY
// a 401/403; everything else (offline, transient, API change) is "unknown" so a
// flaky network is never misreported as an expired login.
test("classifyAuthStatus: 401/403 = expired login", () => {
  assert.equal(classifyAuthStatus(401), "expired");
  assert.equal(classifyAuthStatus(403), "expired");
});

test("classifyAuthStatus: 2xx = ok", () => {
  assert.equal(classifyAuthStatus(200), "ok");
  assert.equal(classifyAuthStatus(204), "ok");
});

test("classifyAuthStatus: null (network/timeout) and other statuses = unknown, never expired", () => {
  assert.equal(classifyAuthStatus(null), "unknown");
  assert.equal(classifyAuthStatus(500), "unknown");
  assert.equal(classifyAuthStatus(429), "unknown");
  assert.equal(classifyAuthStatus(302), "unknown");
});

// ---------------------------------------------------------------------------
// Typed usage read (roadmap 2.1), the retry rule (2.2) and the real User-Agent (2.4).
// Every test stubs globalThis.fetch: nothing here reaches the network.
// ---------------------------------------------------------------------------

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as api from "../src/api.js";

type Reply = { status: number; body?: string; headers?: Record<string, string> } | "throw";

function stubFetch(replies: Reply[]): { calls: { url: string; headers: Record<string, string> }[]; restore: () => void } {
  const original = globalThis.fetch;
  const calls: { url: string; headers: Record<string, string> }[] = [];
  let i = 0;
  globalThis.fetch = (async (url: any, init: any) => {
    calls.push({ url: String(url), headers: { ...(init?.headers ?? {}) } });
    const r = replies[Math.min(i++, replies.length - 1)];
    if (r === "throw") throw new TypeError("fetch failed");
    return new Response(r.body ?? "", { status: r.status, headers: r.headers ?? {} });
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

async function readWith(replies: Reply[], waits: number[] = []) {
  const s = stubFetch(replies);
  try {
    const { sentAt, ...read } = await api.fetchUsage("tok", { sleep: async (ms) => void waits.push(ms) });
    return { read, sentAt, calls: s.calls.length, waits, headers: s.calls[0]?.headers };
  } finally {
    s.restore();
  }
}

test("fetchUsage: 200 with a JSON object is ok and carries the body", async () => {
  const { read, calls } = await readWith([{ status: 200, body: '{"five_hour":{"utilization":3}}' }]);
  assert.deepEqual(read, { outcome: "ok", body: { five_hour: { utilization: 3 } } });
  assert.equal(calls, 1);
});

test("fetchUsage: 401 is sign-in-needed", async () => {
  assert.deepEqual((await readWith([{ status: 401 }])).read, { outcome: "sign-in-needed" });
});

test("fetchUsage: 403 is refused", async () => {
  assert.deepEqual((await readWith([{ status: 403 }])).read, { outcome: "refused" });
});

test("fetchUsage: 429 with a long Retry-After is throttled at once, with the server's wait", async () => {
  const { read, calls, waits } = await readWith([{ status: 429, headers: { "retry-after": "120" } }]);
  assert.deepEqual(read, { outcome: "throttled", retryAfterMs: 120_000 });
  assert.equal(calls, 1, "no retry when the server asks for more than 5 s");
  assert.deepEqual(waits, []);
});

test("fetchUsage: 429 without Retry-After is throttled with no wait known, no retry", async () => {
  const { read, calls } = await readWith([{ status: 429 }]);
  assert.deepEqual(read, { outcome: "throttled", retryAfterMs: null });
  assert.equal(calls, 1);
});

test("fetchUsage: 429 asking for 5 s or less is retried once, after exactly that wait", async () => {
  const ok = await readWith([{ status: 429, headers: { "retry-after": "2" } }, { status: 200, body: "{}" }]);
  assert.deepEqual(ok.read, { outcome: "ok", body: {} });
  assert.equal(ok.calls, 2);
  assert.deepEqual(ok.waits, [2_000]);

  const twice = await readWith([{ status: 429, headers: { "retry-after": "5" } }, { status: 429, headers: { "retry-after": "1" } }, { status: 200, body: "{}" }]);
  assert.deepEqual(twice.read, { outcome: "throttled", retryAfterMs: 1_000 });
  assert.equal(twice.calls, 2, "at most one retry inside a call");
  assert.deepEqual(twice.waits, [5_000]);
});

test("fetchUsage reports every HTTP request it sent: one, or two with the in-call retry", async () => {
  const before = Date.now();
  const one = await readWith([{ status: 200, body: '{"five_hour":{"utilization":3}}' }]);
  assert.equal(one.sentAt?.length, 1);
  const two = await readWith([{ status: 429, headers: { "retry-after": "2" } }, { status: 200, body: "{}" }]);
  assert.equal(two.sentAt?.length, 2);
  assert.ok(two.sentAt![0] >= before && two.sentAt![1] >= two.sentAt![0]);
  assert.equal((await readWith(["throw"])).sentAt?.length, 1, "a request that never got an answer was still sent");
});

test("fetchUsage: 5xx and other non-2xx statuses are provider-error with the status", async () => {
  assert.deepEqual((await readWith([{ status: 503 }])).read, { outcome: "provider-error", status: 503 });
  assert.deepEqual((await readWith([{ status: 404 }])).read, { outcome: "provider-error", status: 404 });
});

test("fetchUsage: a network failure or timeout is offline", async () => {
  const { read, calls } = await readWith(["throw"]);
  assert.deepEqual(read, { outcome: "offline" });
  assert.equal(calls, 1);
});

test("fetchUsage: 200 that is not JSON, or not an object, is unreadable", async () => {
  assert.deepEqual((await readWith([{ status: 200, body: "<html>" }])).read, { outcome: "unreadable" });
  assert.deepEqual((await readWith([{ status: 200, body: "[1,2]" }])).read, { outcome: "unreadable" });
  assert.deepEqual((await readWith([{ status: 200, body: "null" }])).read, { outcome: "unreadable" });
});

test("parseRetryAfter reads seconds and an HTTP date", () => {
  const now = Date.parse("2026-12-09T10:00:00Z");
  assert.equal(api.parseRetryAfter("30", now), 30_000);
  assert.equal(api.parseRetryAfter("0", now), 0);
  assert.equal(api.parseRetryAfter("Wed, 09 Dec 2026 10:02:00 GMT", now), 120_000);
  assert.equal(api.parseRetryAfter("Wed, 09 Dec 2026 09:00:00 GMT", now), 0, "a date in the past means now");
  assert.equal(api.parseRetryAfter(null, now), null);
  assert.equal(api.parseRetryAfter("soon", now), null);
});

test("fetchProfile keeps returning the body or null, under the same retry rule", async () => {
  let s = stubFetch([{ status: 200, body: '{"account":{"email":"a@b"}}' }]);
  try {
    assert.deepEqual(await api.fetchProfile("tok"), { account: { email: "a@b" } });
  } finally {
    s.restore();
  }
  s = stubFetch([{ status: 429, headers: { "retry-after": "60" } }]);
  try {
    assert.equal(await api.fetchProfile("tok"), null);
    assert.equal(s.calls.length, 1);
  } finally {
    s.restore();
  }
});

test("the User-Agent carries the package's real version", async () => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  let version: string | null = null;
  for (let i = 0; i < 4 && !version; i++, dir = path.dirname(dir)) {
    const f = path.join(dir, "package.json");
    if (fs.existsSync(f)) {
      const pkg = JSON.parse(fs.readFileSync(f, "utf8"));
      if (pkg.name === "@event4u/agent-switch") version = pkg.version;
    }
  }
  assert.ok(version, "package.json of agent-switch found");
  const { headers } = await readWith([{ status: 200, body: "{}" }]);
  assert.equal(headers?.["User-Agent"], `agent-switch/${version} (+https://github.com/event4u-app/agent-platform)`);
});

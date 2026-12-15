// The project's own checks (road-to-an-environment-that-says-what-it-runs Phase 2): three statements —
// sources, reachable, verified — and a `ready` that never stands on a check that failed.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { type Check, parseManifest } from "../src/manifest.js";
import type { CheckAnswer } from "../src/probe.js";
import { judgeCheck, onGateway, runChecks, safeLocation } from "../src/probe.js";
import { cli, fixture, MANIFEST, mkTree } from "./helpers.js";

const CHECKS = `checks:
  - { path: /, status: 200, text: "shop-web", timeout: 5 }
  - { path: /api/health, status: [200], text: "api ok" }
  - { path: /admin, status: [302], location: /login }
  - { path: /optional, status: 200, required: false }
`;

/** Answers per path; a path not listed gets no answer. */
const answering = (by: Record<string, CheckAnswer>) => async (url: string): Promise<CheckAnswer> => by[new URL(url).pathname] ?? { status: null, location: null, body: "", detail: "no answer" };
const ok = (body: string): CheckAnswer => ({ status: 200, location: null, body, detail: "HTTP 200" });
const GOOD: Record<string, CheckAnswer> = {
  "/": ok("<title>shop-web</title>"),
  "/api/health": ok("api ok"),
  "/admin": { status: 302, location: "http://127.0.0.1:47100/login?next=/admin", body: "", detail: "HTTP 302" },
  "/optional": { status: 404, location: null, body: "", detail: "HTTP 404" },
};

test("2.1: checks parse with defaults; a path behind no route, a bad status and a location without a redirect are refused", () => {
  const m = parseManifest(MANIFEST + CHECKS, "/p/shop/agent-environment.yml");
  assert.deepEqual(m.checks[0], { path: "/", status: [200], text: "shop-web", location: null, timeoutSec: 5, required: true });
  assert.deepEqual(m.checks[2], { path: "/admin", status: [302], text: null, location: "/login", timeoutSec: 10, required: true });
  assert.equal(m.checks[3]?.required, false);
  assert.deepEqual(parseManifest(MANIFEST, "/p/shop/agent-environment.yml").checks, [], "a manifest without checks has none");
  const bad = (c: string): void => assert.throws(() => parseManifest(`${MANIFEST}checks:\n  - ${c}\n`, "/p/shop/agent-environment.yml"));
  bad("{ path: /x, status: 700 }");
  bad("{ path: /x, status: 200, location: /login }");
  bad("{ path: /x, timeout: 0 }");
  bad("{ path: x }");
  bad("{ path: /x, what: 1 }");
  const routed = MANIFEST.replace("- { path: /, service: web, port: 80 }", "- { path: /app/, service: web, port: 80 }");
  assert.throws(() => parseManifest(`${routed}checks:\n  - { path: /elsewhere }\n`, "/p/shop/agent-environment.yml"), /behind no gateway route/);
});

test("2.2: a start whose required checks pass is ready and verified; status names sources, reachable and verified", async (t) => {
  const f = fixture(t, MANIFEST + CHECKS);
  f.engine.databases.add("shop_template");
  const r = await cli(f, ["up", "--json"], { check: answering(GOOD) });
  assert.equal(r.code, 0, r.stderr);
  const st = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(st.state, "ready");
  assert.equal(st.reachable.ok, true);
  assert.equal(st.verified.ok, true);
  assert.equal(st.verified.checks.length, 4);
  assert.equal(st.verified.checks.find((c: { path: string }) => c.path === "/optional").ok, false, "an optional check is shown, never decisive");
  assert.ok(Array.isArray(st.sources.repositories));
  assert.ok(r.lines().some((l) => l.event === "progress" && /check \/admin: HTTP 302/.test(l.detail ?? "")));
  const human = (await cli(f, ["status", "shop.main"])).stdout;
  assert.match(human, /sources {4}the trees asked for \(main main checkout\)/);
  assert.match(human, /reachable  yes/);
  assert.match(human, /verified   yes, 3 required check\(s\) passed/);
  assert.match(human, /check \/optional \(optional\): HTTP 404/);
});

test("2.2: a manifest without checks is reachable and not checked (verified null), never refused", async (t) => {
  const f = fixture(t);
  f.engine.databases.add("shop_template");
  assert.equal((await cli(f, ["up", "--json"])).code, 0);
  const st = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(st.state, "ready");
  assert.equal(st.verified, null);
  assert.equal(st.reachable.ok, true);
});

for (const [name, path_, answer, why] of [
  ["a 404 at the expected path", "/", { status: 404, location: null, body: "Not Found", detail: "HTTP 404" }, /HTTP 404; expected 200/],
  ["a 200 from the wrong service", "/api/health", ok("<title>shop-web</title>"), /without the expected text/],
  ["an unexpected redirect", "/", { status: 301, location: "https://elsewhere.example.com/", body: "", detail: "HTTP 301" }, /HTTP 301, a redirect to https:\/\/elsewhere\.example\.com\/; expected 200/],
  ["a login redirect to the wrong place", "/admin", { status: 302, location: "/oops", body: "", detail: "HTTP 302" }, /expected a redirect to \/login/],
  ["no answer", "/api/health", { status: null, location: null, body: "", detail: "no answer" }, /no answer/],
] as const) {
  test(`2.3: ${name} ends degraded, never verified`, async (t) => {
    const f = fixture(t, MANIFEST + CHECKS);
    f.engine.databases.add("shop_template");
    const r = await cli(f, ["up", "--json"], { check: answering({ ...GOOD, [path_]: answer as CheckAnswer }) });
    assert.equal(r.code === 0 || r.code === 1, true, r.stderr);
    const st = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
    assert.equal(st.state, "degraded");
    assert.equal(st.verified.ok, false);
    assert.equal(st.reachable.ok, true, "the gateway answered: reachable, yet not verified");
    assert.match(st.reason, /check failed: /);
    assert.match(st.verified.detail, why);
  });
}

test("2.3: a missing required tree ends without verified (nothing starts)", async (t) => {
  const f = fixture(t, MANIFEST + CHECKS);
  const r = await cli(f, ["up", "--tree", "gone", "--json"], { check: answering(GOOD) });
  assert.equal(r.code, 2);
  assert.equal(fs.existsSync(path.join(f.home, "environments", "shop.gone")), false);
});

test("2.3: an unreachable environment is not checked, and its verified says why", async (t) => {
  const f = fixture(t, MANIFEST + CHECKS);
  f.engine.databases.add("shop_template");
  mkTree(f, "x");
  await cli(f, ["up", "--tree", "x", "--json"], { check: answering(GOOD), http: async () => ({ ok: false, detail: "no answer" }), clock: { t: Date.parse("2026-12-12T09:00:00Z") } });
  const st = (await cli(f, ["status", "shop.x", "--json"])).json().environment;
  assert.equal(st.reachable.ok, false);
  assert.equal(st.verified.ok, false);
  assert.equal(st.verified.checks.length, 0);
  assert.match(st.verified.detail, /not reachable/);
});

test("2.3: the judge never quotes a body and passes an expected login redirect by path or URL", () => {
  const c = { path: "/admin", status: [302], text: null, location: "/login", timeoutSec: 5, required: true };
  assert.equal(judgeCheck(c, { status: 302, location: "/login", body: "", detail: "" }, "http://127.0.0.1:1/admin").ok, true);
  assert.equal(judgeCheck({ ...c, location: "http://127.0.0.1:1/login" }, { status: 302, location: "/login?x=1", body: "", detail: "" }, "http://127.0.0.1:1/admin").ok, true);
  const r = judgeCheck({ ...c, status: [200], location: null, text: "marker" }, { status: 200, location: null, body: "SECRET=hunter2", detail: "" }, "http://127.0.0.1:1/");
  assert.equal(r.ok, false);
  assert.doesNotMatch(r.detail, /hunter2/);
});

test("review: a check never leaves the gateway, and a redirect's query never reaches a detail", () => {
  assert.throws(() => parseManifest(`${MANIFEST}checks:\n  - { path: ///other.example.com/health }\n`, "/p/shop/agent-environment.yml"), /empty segment/);
  assert.equal(onGateway("http://127.0.0.1:47100/", "//other.example.com/health"), "http://127.0.0.1:47100//other.example.com/health");
  assert.equal(new URL(onGateway("http://127.0.0.1:47100/", "/a/b")).host, "127.0.0.1:47100");
  assert.equal(safeLocation("https://sso.example.com/login?token=SECRET#x", "http://127.0.0.1:1/"), "https://sso.example.com/login");
  assert.equal(safeLocation("/login?next=/admin&sig=SECRET", "http://127.0.0.1:1/admin"), "/login");
  const c = { path: "/", status: [200], text: null, location: null, timeoutSec: 5, required: true };
  const r = judgeCheck(c, { status: 302, location: "https://sso.example.com/cb?code=SECRET", body: "", detail: "" }, "http://127.0.0.1:1/");
  assert.doesNotMatch(r.detail, /SECRET/);
  const l = judgeCheck({ ...c, status: [302], location: "/login" }, { status: 302, location: "/oops?t=SECRET", body: "", detail: "" }, "http://127.0.0.1:1/");
  assert.doesNotMatch(l.detail, /SECRET/);
});

// Found by the side-by-side matrix (2.4) on the real engine: PostgREST answers 503 while it still loads its schema,
// right after the gateway answered, so a check asked once turned a healthy start `degraded`.
const warming = (answers: readonly CheckAnswer[]): { probe: (url: string, ms: number) => Promise<CheckAnswer>; asked: number[] } => {
  const asked: number[] = [];
  return {
    asked,
    probe: async (_url, ms) => {
      asked.push(ms);
      return answers[Math.min(asked.length - 1, answers.length - 1)] as CheckAnswer;
    },
  };
};
const fakeClock = (): { now(): Date; sleep(ms: number): Promise<void> } => {
  let t = Date.parse("2026-12-15T09:00:00Z");
  return { now: () => new Date(t), sleep: async (ms) => void (t += ms) };
};
const busy = (status: number): CheckAnswer => ({ status, location: null, body: "", detail: `HTTP ${status}` });
const refused: CheckAnswer = { status: null, location: null, body: "", detail: "connect ECONNREFUSED 127.0.0.1:1" };

test("2.4 matrix: a check that says 'not yet' (no answer, 502, 503, 504) is asked again within its timeout; the last answer decides", async () => {
  const check = { path: "/api/health", status: [200], text: "notes-api", location: null, timeoutSec: 10, required: true };
  for (const first of [busy(503), busy(502), busy(504), refused]) {
    const w = warming([first, first, ok("[{\"service\":\"notes-api\"}]")]);
    const [r] = await runChecks(w.probe, "http://127.0.0.1:1/", [check], fakeClock());
    assert.equal(r?.ok, true, `after ${first.detail}: ${r?.detail}`);
    assert.equal(w.asked.length, 3);
  }
  // Still warming when the timeout ends: the last answer is the verdict, and the time asked never exceeds the timeout.
  const stuck = warming([busy(503)]);
  const [late] = await runChecks(stuck.probe, "http://127.0.0.1:1/", [check], fakeClock());
  assert.equal(late?.ok, false);
  assert.match(late?.detail ?? "", /HTTP 503; expected 200/);
  assert.ok(stuck.asked.length > 1 && stuck.asked.length <= 11, `asked ${stuck.asked.length} times`);
  assert.ok(stuck.asked.every((ms) => ms <= 10_000 && ms >= 1000), JSON.stringify(stuck.asked));
});

test("2.4 matrix: the timeout is the whole budget — a request that hangs through it is not asked again, a slow answer within it passes", async () => {
  const check = { path: "/api/health", status: [200], text: "notes-api", location: null, timeoutSec: 10, required: true };
  const clock = fakeClock();
  // The probe spends the time it was given (a hung request), then reports no answer.
  const asked: number[] = [];
  const hung = async (_url: string, ms: number): Promise<CheckAnswer> => {
    asked.push(ms);
    await clock.sleep(ms);
    return { status: null, location: null, body: "", detail: "no answer" };
  };
  const [r] = await runChecks(hung, "http://127.0.0.1:1/", [check], clock);
  assert.equal(r?.ok, false);
  assert.deepEqual(asked, [10_000], "one request, given the whole timeout; no retry past it");
  // A single answer that takes 7 of the 10 seconds still passes: an attempt is never cut shorter than the time left.
  const slowClock = fakeClock();
  const slow = async (_url: string, ms: number): Promise<CheckAnswer> => {
    assert.equal(ms, 10_000);
    await slowClock.sleep(7000);
    return ok("notes-api");
  };
  assert.equal((await runChecks(slow, "http://127.0.0.1:1/", [check], slowClock))[0]?.ok, true);
});

test("2.4 matrix: a definite answer is judged at once — a wrong service, a 404, and a 503 the check lists", async () => {
  const check = { path: "/api/health", status: [200], text: "notes-api", location: null, timeoutSec: 10, required: true };
  const cases: [CheckAnswer, Check][] = [
    [ok("<title>notes-web</title>"), check],
    [busy(404), check],
    [busy(500), check],
    [busy(503), { ...check, status: [503], text: null }],
  ];
  for (const [answer, c] of cases) {
    const w = warming([answer, ok("notes-api")]);
    await runChecks(w.probe, "http://127.0.0.1:1/", [c], fakeClock());
    assert.equal(w.asked.length, 1, `${answer.detail} was asked again`);
  }
});

test("2.4 matrix: a start whose API is still warming up when the gateway answers ends ready and verified", async (t) => {
  const f = fixture(t, MANIFEST + CHECKS);
  f.engine.databases.add("shop_template");
  let health = 0;
  const check = async (url: string): Promise<CheckAnswer> => (new URL(url).pathname === "/api/health" && health++ < 2 ? busy(503) : answering(GOOD)(url));
  const r = await cli(f, ["up", "--json"], { check });
  assert.equal(r.code, 0, r.stderr);
  const st = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.equal(st.state, "ready", st.reason);
  assert.equal(st.verified.ok, true);
});

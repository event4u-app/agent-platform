// road-to-a-crowd-that-asks-before-it-arrives, CQ5 = R1: the project's own `playwright test` replays the visit,
// with every browser request through the gate proxy (review round 2, findings 2, 4, 5, 11, 12, 16).
// The integration tests start a fixture site and a "foreign" server on 127.0.0.1 (both stopped at the end) and
// send traffic nowhere else. They run real headless Chromium straight from the generated files (no supervisor:
// the supervisor's own tests cover stopping) and are skipped, with the reason, when Chromium is missing.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as crypto from "node:crypto";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import type { CrowdRun } from "../src/crowd-runs.js";
import { allowedHostsFor, startCrowdProxy, type ProxyRecord } from "../src/crowd-proxy.js";
import { CONFIG_FILE, CROWD_MIN_PAUSE_MS, findPlaywright, REPORTER_FILE, repeatEachFor, runnerFor } from "../src/crowd-runner.js";
import { evaluateStops, parseRecord, VISITS_FILE } from "../src/crowd-stops.js";

// dist-test/tests → apps/agent-nexus
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const REPO_PLAYWRIGHT = path.join(APP, "node_modules", "playwright");

const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));

/** A temp project; with `playwright`, its node_modules/playwright points at the repo's own copy. */
function project(o: { playwright?: boolean } = {}): string {
  const d = tmp("crowd-proj-");
  if (o.playwright) {
    fs.mkdirSync(path.join(d, "node_modules"));
    fs.symlinkSync(fs.realpathSync.native(REPO_PLAYWRIGHT), path.join(d, "node_modules", "playwright"), "dir");
  }
  fs.mkdirSync(path.join(d, "visits"));
  return d;
}

const VISIT = `import { test, expect } from "playwright/test";
test("visit", async ({ page }) => {
  await test.step("home /shop?token=abc", async () => {
    const res = await page.goto("/");
    expect(res.status()).toBe(200);
  });
});
`;

const plan = (visitors: number, seconds: number) => ({ visitors, model: "closed" as const, seconds, estimatedRequests: visitors * seconds, writes: false });

/** The run for the visit already written into `proj` (its sha-256 is the one the card would show). */
function runOf(proj: string, origin: string, visitors: number, seconds: number, hosts?: string[]): CrowdRun {
  const file = path.join(proj, "visits", "home.spec.mjs");
  const sha = fs.existsSync(file) ? crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex") : "";
  return { project: proj, visit: { file: "visits/home.spec.mjs", sha }, hosts: hosts ?? [new URL(origin).host], origin, path: "/", load: { planned: plan(visitors, seconds) } } as CrowdRun;
}

// ---- unit: no browser --------------------------------------------------------------

test("runner: refuses when Playwright is not installed in the project", () => {
  const proj = project();
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), VISIT);
  assert.equal(findPlaywright(proj), null);
  const r = runnerFor(runOf(proj, "http://127.0.0.1:4173", 2, 10), { proxyPort: 4000, evidence: tmp("crowd-ev-") });
  assert.deepEqual(r, { refused: "Playwright is not installed in this project" });
});

test("runner: refuses a visit that fails the visit check, even when it reached the runner", () => {
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), VISIT.replace("test(\"visit\"", 'test.use({ launchOptions: {} });\ntest("visit"'));
  const r = runnerFor(runOf(proj, "http://127.0.0.1:4173", 2, 10), { proxyPort: 4000, evidence: tmp("crowd-ev-") });
  assert.ok("refused" in r);
  assert.match(r.refused, /visit/);
});

test("runner: the project's playwright, a standalone config with the proxy port as an argument, final paths", () => {
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), VISIT);
  fs.writeFileSync(path.join(proj, "playwright.config.ts"), "export default { retries: 5 };\n");
  // A project path with the old placeholder in it must survive untouched (finding 16).
  const evidence = path.join(tmp("crowd-ev-"), "{evidence}");
  fs.mkdirSync(evidence);
  const version = JSON.parse(fs.readFileSync(path.join(REPO_PLAYWRIGHT, "package.json"), "utf8")).version;
  const r = runnerFor(runOf(proj, "http://127.0.0.1:4173", 2, 10, ["127.0.0.1:4173", "stage.example.test:443"]), { proxyPort: 41234, evidence });
  assert.ok(!("refused" in r), JSON.stringify(r));
  assert.equal(r.cmd, process.execPath);
  assert.equal(fs.realpathSync.native(r.args[0]!), fs.realpathSync.native(path.join(REPO_PLAYWRIGHT, "cli.js")));
  assert.deepEqual(r.args.slice(1), ["test", "--config", path.join(evidence, CONFIG_FILE)]);
  assert.deepEqual(r.runner, { name: "playwright", version });
  const config = r.files![CONFIG_FILE]!;
  assert.ok(r.files![REPORTER_FILE]);
  assert.doesNotMatch(config, /playwright\.config/, "the project's own config is never referenced");
  assert.doesNotMatch(config, /globalSetup|webServer|projects|globalTeardown/);
  assert.deepEqual([...config.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]), ["node:url"]);
  assert.match(config, /"workers": 2/);
  assert.match(config, /"retries": 0/);
  assert.match(config, /"globalTimeout": 10000/);
  assert.match(config, new RegExp(`"repeatEach": ${repeatEachFor(2, 10)}`));
  assert.match(config, /"baseURL": "http:\/\/127\.0\.0\.1:4173"/);
  // Every browser request goes to the gate proxy; the bypass list only removes the implicit loopback bypass.
  assert.ok(config.includes(JSON.stringify("--proxy-server=http://127.0.0.1:41234")));
  assert.ok(config.includes(JSON.stringify("--proxy-bypass-list=<-loopback>")));
  assert.doesNotMatch(config, /stage\.example\.test|:80"|:443"/, "no host entry, so no pattern semantics");
});

// Review round 3, finding 9: the runner reads the visit once, checks those bytes against the card's sha-256,
// and the generated config points at a copy of exactly those bytes in the evidence folder.
test("runner: the config runs a copy of the verified bytes in the evidence folder, never the project file", () => {
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), VISIT);
  const evidence = tmp("crowd-ev-");
  const r = runnerFor(runOf(proj, "http://127.0.0.1:4173", 1, 5), { proxyPort: 4000, evidence });
  assert.ok(!("refused" in r), JSON.stringify(r));
  const copies = Object.entries(r.files!).filter(([name]) => name !== CONFIG_FILE && name !== REPORTER_FILE);
  assert.equal(copies.length, 1, JSON.stringify(Object.keys(r.files!)));
  const [name, text] = copies[0]!;
  assert.equal(name, "crowd-visit.mjs");
  // The verified bytes, with only the Playwright import pointed at the project's own Playwright (the copy is
  // outside the project, where the bare specifier does not resolve).
  const testModule = pathToFileURL(fs.realpathSync.native(path.join(REPO_PLAYWRIGHT, "test.mjs"))).href;
  assert.equal(text, VISIT.replace('from "playwright/test"', `from ${JSON.stringify(testModule)}`));
  const config = r.files![CONFIG_FILE]!;
  assert.ok(!config.includes(proj), "the config names nothing in the project folder");
  assert.ok(config.includes(JSON.stringify(evidence)), "testDir is the evidence folder");
  assert.ok(config.includes(name.replace(/\./g, "\\\\.")), "testMatch is the copy");
});

test("runner: a visit that changed after the card (sha-256 differs) is refused, not run", () => {
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), VISIT);
  const run = runOf(proj, "http://127.0.0.1:4173", 1, 5);
  // Swapped for another visit that passes the visit check after the hash was taken.
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), VISIT.replace('page.goto("/")', 'page.goto("/other")'));
  const r = runnerFor(run, { proxyPort: 4000, evidence: tmp("crowd-ev-") });
  assert.ok("refused" in r, JSON.stringify(r));
  assert.match(r.refused, /sha-256|changed/);
});

test("runner: a TypeScript visit is copied as .mts; a visit without a known extension is refused", () => {
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.ts"), VISIT);
  const sha = crypto.createHash("sha256").update(VISIT).digest("hex");
  const ts = runnerFor({ ...runOf(proj, "http://127.0.0.1:4173", 1, 5), visit: { file: "visits/home.spec.ts", sha } }, { proxyPort: 4000, evidence: tmp("crowd-ev-") });
  assert.ok(!("refused" in ts), JSON.stringify(ts));
  assert.ok(ts.files!["crowd-visit.mts"]);
  fs.writeFileSync(path.join(proj, "visits", "home.txt"), VISIT);
  const txt = runnerFor({ ...runOf(proj, "http://127.0.0.1:4173", 1, 5), visit: { file: "visits/home.txt", sha } }, { proxyPort: 4000, evidence: tmp("crowd-ev-") });
  assert.ok("refused" in txt);
});

test("runner: a visit whose bytes are not UTF-8 is refused (the copy must be byte-identical)", () => {
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), Buffer.concat([Buffer.from(VISIT), Buffer.from([0xff, 0xfe])]));
  const r = runnerFor(runOf(proj, "http://127.0.0.1:4173", 1, 5), { proxyPort: 4000, evidence: tmp("crowd-ev-") });
  assert.ok("refused" in r, JSON.stringify(r));
});

test("runner: refuses a proxy port that is not a port", () => {
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), VISIT);
  for (const proxyPort of [0, -1, 70000, 1.5, Number.NaN]) {
    assert.throws(() => runnerFor(runOf(proj, "http://127.0.0.1:4173", 1, 1), { proxyPort, evidence: tmp("crowd-ev-") }), /port/, String(proxyPort));
  }
});

test("runner: the visit budget keeps the average rate at one visit per visitor per CROWD_MIN_PAUSE_MS", () => {
  assert.equal(CROWD_MIN_PAUSE_MS, 1000);
  assert.equal(repeatEachFor(2, 10), 20);
  assert.equal(repeatEachFor(20, 300), 6000);
  assert.equal(repeatEachFor(1, 1), 1);
});

// ---- integration: real headless Chromium against fixtures on 127.0.0.1 --------------

let chromiumMissing: string | false = false;
try {
  const { chromium } = createRequire(path.join(APP, "package.json"))("playwright");
  const b = await chromium.launch({ headless: true });
  await b.close();
} catch (e) {
  chromiumMissing = `Chromium headless shell is not installed for the repo's playwright (${String(e).split("\n")[0]})`;
}
const skip = process.platform === "win32" ? "crowd runs are refused on Windows" : chromiumMissing;

let siteStatus = 200;
const siteHits: { method: string; url: string }[] = [];
let foreignHits = 0;
let site: http.Server;
let foreign: http.Server;
let sitePort = 0;
let foreignPort = 0;

before(async () => {
  if (skip) return;
  foreign = http.createServer((q, s) => {
    foreignHits++;
    q.resume();
    s.end("x");
  });
  site = http.createServer((q, s) => {
    siteHits.push({ method: q.method ?? "", url: q.url ?? "" });
    q.resume();
    if (q.url?.startsWith("/sub.png")) {
      s.writeHead(siteStatus === 429 ? 429 : 200, { "content-type": "image/png" });
      return void s.end();
    }
    s.writeHead(q.method === "GET" && siteStatus === 500 ? 500 : 200, { "content-type": "text/html" });
    // Foreign requests from the page: by host name and by IP literal, an image and a fetch; a sub-request
    // on the site; and a form that posts back to the site.
    s.end(`<!doctype html><title>fixture</title>
<img src="http://localhost:${foreignPort}/a"><img src="http://127.0.0.1:${foreignPort}/b"><img src="/sub.png?k=v">
<form method="post" action="/submit?x=1"><input name="a" value="1"><button id="send">send</button></form>
<script>fetch("http://localhost:${foreignPort}/c").catch(() => {}); fetch("http://127.0.0.1:${foreignPort}/d").catch(() => {});</script>`);
  });
  await new Promise<void>((r) => foreign.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  foreignPort = (foreign.address() as { port: number }).port;
  sitePort = (site.address() as { port: number }).port;
});

after(async () => {
  if (site) await new Promise((r) => site.close(r));
  if (foreign) await new Promise((r) => foreign.close(r));
});

/** Runs the generated config with the project's playwright, through a fresh gate proxy, until it exits. */
async function direct(visit: string, o: { visitors?: number; seconds?: number; status?: number; swap?: string } = {}) {
  siteStatus = o.status ?? 200;
  siteHits.length = 0;
  foreignHits = 0;
  const proj = project({ playwright: true });
  fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), visit);
  const evidence = tmp("crowd-ev-");
  const run = runOf(proj, `http://127.0.0.1:${sitePort}`, o.visitors ?? 1, o.seconds ?? 4);
  const records: ProxyRecord[] = [];
  const proxy = await startCrowdProxy({ allowed: allowedHostsFor(run), onRecord: (r) => records.push(r) });
  try {
    const runner = runnerFor(run, { proxyPort: proxy.port, evidence });
    assert.ok(!("refused" in runner), JSON.stringify(runner));
    for (const [name, text] of Object.entries(runner.files ?? {})) fs.writeFileSync(path.join(evidence, name), text, { flag: "wx" });
    // Round 3, finding 9: what the project file says after this point has no effect on the run.
    if (o.swap !== undefined) fs.writeFileSync(path.join(proj, "visits", "home.spec.mjs"), o.swap);
    const child = spawn(runner.cmd, runner.args, { cwd: proj, stdio: "ignore", env: { ...process.env, ...runner.env } });
    const killer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    await new Promise((r) => child.once("exit", r));
    clearTimeout(killer);
    const f = path.join(evidence, VISITS_FILE);
    const visits = fs.existsSync(f) ? fs.readFileSync(f, "utf8").split(/\r?\n/).filter(Boolean).map(parseRecord).filter((x) => x !== null) : [];
    return { records, stats: proxy.stats(), visits, raw: fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "" };
  } finally {
    await proxy.close();
  }
}

test("R1: through the gate proxy, foreign hosts get no hit by name, IP literal, image or fetch; records say blocked", { skip, timeout: 90_000 }, async () => {
  // The project file is swapped for a visit that would fail after the runner was prepared: the verified copy runs.
  const { records, stats, visits, raw } = await direct(VISIT.replace('const res = await page.goto("/");', 'const res = await page.goto("/");\n    await page.waitForTimeout(500);'), { swap: VISIT.replace("toBe(200)", "toBe(599)") });
  assert.ok(visits.some((r) => r.t === "test" && r.status === "passed"), JSON.stringify(visits.slice(0, 4)));
  assert.equal(foreignHits, 0, "no request reached the foreign server");
  const blocked = records.filter((r) => r.kind === "blocked").map((r) => r.host);
  assert.ok(blocked.includes(`localhost:${foreignPort}`), JSON.stringify(blocked));
  assert.ok(blocked.includes(`127.0.0.1:${foreignPort}`), JSON.stringify(blocked));
  assert.ok(stats.requests >= 2, "the page and its sub-request were forwarded and counted");
  assert.ok(siteHits.some((h) => h.url.startsWith("/sub.png")));
  // No query string anywhere in what the run kept, and no title at all (round 3, finding 12): a step is its
  // index, duration and status.
  assert.doesNotMatch(JSON.stringify(records) + raw, /\?|k=v|token|abc|cookie|<!doctype/i);
  assert.doesNotMatch(raw, /home|shop|"visit"|"test":"|"step":"/, raw.slice(0, 300));
  assert.ok(visits.some((r) => r.t === "step" && r.i === 0 && typeof r.ms === "number"), raw.slice(0, 300));
});

test("R1: a form POST from the page is refused by the proxy and never reaches the site (finding 4)", { skip, timeout: 90_000 }, async () => {
  const visit = VISIT.replace('expect(res.status()).toBe(200);', 'expect(res.status()).toBe(200);\n    await page.locator("#send").click();\n    await page.waitForTimeout(500);');
  const { records } = await direct(visit);
  assert.ok(records.some((r) => r.kind === "refused-write" && r.method === "POST" && r.path === "/submit"), JSON.stringify(records));
  assert.equal(siteHits.filter((h) => h.method === "POST").length, 0, "the site never saw the POST");
});

test("R1: a 429 on a sub-request of a passing visit is counted by the proxy and stops the run too-many (finding 11)", { skip, timeout: 90_000 }, async () => {
  const visit = VISIT.replace('const res = await page.goto("/");', 'const res = await page.goto("/");\n    await page.waitForTimeout(300);');
  const { stats, visits } = await direct(visit, { status: 429 });
  assert.ok(visits.some((r) => r.t === "test" && r.status === "passed"), "the visit itself passed");
  assert.ok(stats.tooMany >= 1, JSON.stringify(stats));
  // Only the visit results: run directly (no supervisor) the runner reaches its global timeout, which the
  // reporter records as a refusal; under the supervisor the planned end comes first.
  const results = visits.filter((r) => r.t === "test" || r.t === "step");
  assert.equal(evaluateStops(results, Date.now()), null, "the reporter alone sees nothing wrong");
  assert.equal(evaluateStops(results, Date.now(), stats)?.reason, "too-many");
});

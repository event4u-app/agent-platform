// road-to-a-crowd-that-asks-before-it-arrives 2.1-2.3: where a crowd may go and
// how big it may be. Every abuse case of the lane's threat model (abuse cases 1,
// 2, 6 and 7) has a test here; nothing in this file opens a socket.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { askDecision, cardVerdict, checkStart, classifyHost, CROWD_CEILING, plannedLoad, isLoopback, parseExtraHost, parseSize, parseTargetUrl, readEnvironmentFile, type AskInput } from "../src/crowd-target.js";

const NOW = new Date("2026-12-07T10:00:00Z");

/** A project folder with a visit file and, when given, an environment file. */
function project(env?: unknown): { dir: string; visit: string } {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-proj-")));
  fs.mkdirSync(path.join(dir, "visits"));
  fs.writeFileSync(path.join(dir, "visits", "shop.spec.ts"), "test('shop', async () => {});\n");
  if (env !== undefined) {
    fs.mkdirSync(path.join(dir, ".agent-harness"));
    fs.writeFileSync(path.join(dir, ".agent-harness", "environments.json"), typeof env === "string" ? env : JSON.stringify(env));
  }
  return { dir, visit: path.join(dir, "visits", "shop.spec.ts") };
}

const CONFIRMED = { by: "owner", at: "2026-12-01T10:00:00Z" };
const ENV = {
  version: 1,
  confirmed: CONFIRMED,
  environments: [
    { name: "stage", class: "staging", hosts: ["stage.example.test"], load: true, maxVisitors: 50, maxSeconds: 600 },
    { name: "stage-shared", class: "staging", hosts: ["shared.example.test"], load: true, maxVisitors: 50, maxSeconds: 600, shares: ["database"] },
    { name: "stage-empty", class: "staging", hosts: ["empty.example.test"], load: true, maxVisitors: 50, maxSeconds: 600, shares: [] },
    { name: "dev", class: "development", hosts: ["dev.example.test"] },
    { name: "live", class: "production", hosts: ["shop.example.test"] },
  ],
};

function input(p: { dir: string; visit: string }, over: Partial<AskInput> = {}): AskInput {
  return { url: "http://127.0.0.1:4173/shop", visitors: "5", seconds: "60", visit: p.visit, allowHosts: [], project: p.dir, cwd: p.dir, ...over };
}

const refused = (r: ReturnType<typeof askDecision>): string => {
  assert.ok("refused" in r, `expected a refusal, got ${JSON.stringify(r)}`);
  return r.refused;
};
const asked = (r: ReturnType<typeof askDecision>) => {
  assert.ok("run" in r, `expected a run, got ${JSON.stringify(r)}`);
  return r.run;
};
const io = { now: NOW, commit: () => null };

// ---- abuse case 1: the target -------------------------------------------------

test("loopback: localhost, 127.0.0.0/8 and [::1] count, also in the forms WHATWG normalises", () => {
  for (const url of ["http://localhost:3000/", "http://127.0.0.1/", "http://127.1.2.3:8080/x", "http://[::1]:5173/", "http://2130706433/", "http://0x7f.1/", "https://LOCALHOST/"]) {
    const t = parseTargetUrl(url);
    assert.ok(t.ok, `${url}: ${JSON.stringify(t)}`);
    assert.equal(isLoopback(t.url.hostname), true, url);
  }
  assert.equal(parseTargetUrl("http://2130706433/").ok && (parseTargetUrl("http://2130706433/") as any).url.host, "127.0.0.1");
});

test("loopback tricks are not loopback: a suffix, a resolver name, a v4-mapped v6, a trailing dot, 0.0.0.0", () => {
  for (const url of ["http://localhost.evil.test/", "http://127.0.0.1.nip.io/", "http://[::ffff:127.0.0.1]/", "http://localhost./", "http://0.0.0.0/", "http://foo.localhost/", "http://host.docker.internal/"]) {
    // Refused by the host syntax (a v6 other than [::1], a trailing dot) or parsed and not loopback.
    const t = parseTargetUrl(url);
    if (t.ok) assert.equal(isLoopback(t.url.hostname), false, url);
  }
  assert.equal(parseTargetUrl("http://[::ffff:127.0.0.1]/").ok, false);
  assert.equal(parseTargetUrl("http://localhost./").ok, false);
});

test("a URL with userinfo, another scheme, a quote, a control char or nothing at all is refused", () => {
  for (const [url, why] of [
    ["http://user:pw@127.0.0.1/", /user name or password/],
    ["http://user@127.0.0.1/", /user name or password/],
    ["ftp://127.0.0.1/", /http or https/],
    ["file:///etc/passwd", /http or https/],
    ["javascript:alert(1)", /http or https/],
    ['http://127.0.0.1/"x', /quote|control/],
    ["http://127.0.0.1/\u0007", /quote|control/],
    ["http://127.0.0.1/ x", /quote|control/],
    ["not a url", /not a URL|quote|control/],
    [undefined, /--url is required/],
    [true, /--url is required/],
    ["", /--url is required/],
  ] as const) {
    const t = parseTargetUrl(url);
    assert.equal(t.ok, false, String(url));
    assert.match((t as { reason: string }).reason, why, String(url));
  }
});

test("the target path is capped at 2048 characters: 2048 is asked, 2049 is refused and says so", () => {
  const p = project();
  const ok = asked(askDecision(input(p, { url: `http://127.0.0.1:4173/${"a".repeat(2047)}` }), io));
  assert.equal(ok.path.length, 2048);
  const why = refused(askDecision(input(p, { url: `http://127.0.0.1:4173/${"a".repeat(2048)}` }), io));
  assert.match(why, /2048/);
  assert.match(why, /path/);
  // Counted after the URL is normalised: percent-encoding makes it longer, never shorter.
  assert.match(refused(askDecision(input(p, { url: `http://127.0.0.1:4173/${"\u00e4".repeat(400)}` }), io)), /2048/);
});

test("the record keeps origin and path only: no query, no fragment", () => {
  const t = parseTargetUrl("http://127.0.0.1:4173/shop/cart?token=s3cret&x=1#frag");
  assert.ok(t.ok);
  assert.deepEqual(t.url, { origin: "http://127.0.0.1:4173", path: "/shop/cart", host: "127.0.0.1:4173", hostname: "127.0.0.1", hostPort: "127.0.0.1:4173" });
});

test("ask: a run's record holds no query string, fragment or userinfo", () => {
  const p = project();
  const run = asked(askDecision(input(p, { url: "http://127.0.0.1:4173/shop?session=abc123#x" }), io));
  const text = JSON.stringify(run);
  assert.equal(run.path, "/shop");
  assert.doesNotMatch(text, /abc123|session=|#x/);
});

test("classifyHost: loopback is local; a declared staging or development host is its class with its entry", () => {
  const file = ENV as any;
  assert.deepEqual(classifyHost("127.0.0.1", "127.0.0.1:4173", file).targetClass, "local");
  const st = classifyHost("stage.example.test", "stage.example.test", file);
  assert.equal(st.targetClass, "staging");
  assert.equal(st.entry?.name, "stage");
  assert.equal(classifyHost("dev.example.test", "dev.example.test", file).targetClass, "development");
});

test("classifyHost: production entry, a production marker and an undeclared host are production or unknown", () => {
  const file = ENV as any;
  assert.equal(classifyHost("shop.example.test", "shop.example.test", file).targetClass, "production");
  assert.equal(classifyHost("prod.example.test", "prod.example.test", file).targetClass, "production");
  assert.equal(classifyHost("elsewhere.test", "elsewhere.test", file).targetClass, "unknown");
  assert.equal(classifyHost("elsewhere.test", "elsewhere.test", undefined).targetClass, "unknown");
  // The harness calls these local; a crowd does not: only exact loopback is local here.
  for (const h of ["0.0.0.0", "foo.localhost", "host.docker.internal", "::ffff:7f00:1"]) assert.equal(classifyHost(h, h, undefined).targetClass, "unknown", h);
  // A production entry naming a loopback address wins over loopback.
  const prodLocal = { version: 1, environments: [{ name: "live", class: "production", hosts: ["127.0.0.1"] }] } as any;
  assert.equal(classifyHost("127.0.0.1", "127.0.0.1:80", prodLocal).targetClass, "production");
});

test("classifyHost: an unconfirmed environment file declares no staging or development", () => {
  const { confirmed: _c, ...unconfirmed } = ENV;
  assert.equal(classifyHost("stage.example.test", "stage.example.test", unconfirmed as any).targetClass, "unknown");
});

test("readEnvironmentFile: missing, broken JSON and a schema error all read as absent", () => {
  assert.equal(readEnvironmentFile(project().dir), undefined);
  assert.equal(readEnvironmentFile(project("{ not json").dir), undefined);
  assert.equal(readEnvironmentFile(project({ version: 2, environments: [] }).dir), undefined);
  assert.equal(readEnvironmentFile(project({ ...ENV, extra: true }).dir), undefined);
  assert.equal(readEnvironmentFile(project(ENV).dir)?.environments.length, 5);
});

test("ask: a declared staging host whose shares are missing is asked, shares null, verdict ask", () => {
  const p = project(ENV);
  const run = asked(askDecision(input(p, { url: "https://stage.example.test/shop" }), io));
  assert.equal(run.targetClass, "staging");
  assert.equal(run.entry, "stage");
  assert.equal(run.shares, null);
  assert.equal(run.state, "asked");
  assert.equal(run.verdict.verdict, "ask");
  assert.match(run.verdict.reason, /shares|CQ7/);
});

test("ask: shares listed, shares empty and shares missing stay three states", () => {
  const p = project(ENV);
  const listed = asked(askDecision(input(p, { url: "https://shared.example.test/" }), io));
  assert.deepEqual(listed.shares, ["database"]);
  assert.equal(listed.verdict.verdict, "ask");
  const empty = asked(askDecision(input(p, { url: "https://empty.example.test/" }), io));
  assert.deepEqual(empty.shares, []);
  assert.equal(empty.verdict.verdict, "run");
  const missing = asked(askDecision(input(p, { url: "https://stage.example.test/" }), io));
  assert.equal(missing.shares, null);
  // Every run is still asked: the card's verdict is advice, the state is `asked` either way.
  for (const r of [listed, empty, missing]) assert.equal(r.state, "asked");
});

test("ask: production, unknown and a production marker are refused, naming CQ8", () => {
  const p = project(ENV);
  for (const url of ["https://shop.example.test/", "https://prod.example.test/", "https://elsewhere.test/", "http://localhost.evil.test/", "http://127.0.0.1.nip.io/"]) {
    assert.match(refused(askDecision(input(p, { url }), io)), /CQ8/, url);
  }
  // Without an environment file nothing but loopback is allowed.
  assert.match(refused(askDecision(input(project(), { url: "https://stage.example.test/" }), io)), /unknown/);
});

test("ask: a missing --url is refused; there is no default target", () => {
  const p = project();
  assert.match(refused(askDecision(input(p, { url: undefined }), io)), /--url is required/);
});

test("ask: every extra host obeys the same rule and lands on the record after the target", () => {
  const p = project(ENV);
  const run = asked(askDecision(input(p, { allowHosts: ["localhost:9000", "stage.example.test:443"] }), io));
  assert.deepEqual(run.hosts, ["127.0.0.1:4173", "localhost:9000", "stage.example.test:443"]);
  assert.match(refused(askDecision(input(p, { allowHosts: ["cdn.example.test:443"] }), io)), /cdn\.example\.test.*unknown/);
  assert.match(refused(askDecision(input(p, { allowHosts: ["shop.example.test:443"] }), io)), /shop\.example\.test.*production/);
  for (const bad of ["user@localhost:80", "localhost/path", "http://localhost", "", "local host"]) {
    assert.equal(parseExtraHost(bad).ok, false, bad);
  }
});

// Review round 2, finding 2: the proxy matches host:port exactly, so an extra host is a plain name with its port.
test("--allow-host: an explicit port is required and kept exactly; :80 is never dropped or doubled", () => {
  const p = project(ENV);
  for (const [raw, host] of [["stage.example.test:80", "stage.example.test:80"], ["STAGE.example.test:443", "stage.example.test:443"], ["127.0.0.1:80", "127.0.0.1:80"], ["[::1]:8080", "[::1]:8080"], ["localhost:3000", "localhost:3000"]] as const) {
    const r = parseExtraHost(raw);
    assert.ok(r.ok, `${raw}: ${JSON.stringify(r)}`);
    assert.equal(r.host, host, raw);
  }
  assert.deepEqual(asked(askDecision(input(p, { allowHosts: ["stage.example.test:80"] }), io)).hosts, ["127.0.0.1:4173", "stage.example.test:80"]);
  assert.match(refused(askDecision(input(p, { allowHosts: ["stage.example.test"] }), io)), /port/);
  for (const bad of ["stage.example.test", "localhost", "[::1]", "stage.example.test:0", "stage.example.test:65536", "stage.example.test:080", "stage.example.test:"]) {
    assert.equal(parseExtraHost(bad).ok, false, bad);
  }
});

test("host syntax: wildcard and pattern characters are refused; only names, IPv4 literals and [::1]", () => {
  for (const bad of ["*.example.test:443", "*:80", "stage*.example.test:443", "stage.example.test.:443", "-stage.example.test:443", "sta_ge.example.test:443", "[::2]:80", "[::ffff:7f00:1]:80", "2130706433:80", "0x7f.1:80", "a..b:80", "<-loopback>:80", "stage.example.test;evil:80"]) {
    assert.equal(parseExtraHost(bad).ok, false, bad);
  }
  for (const bad of ["http://*.example.test/", "http://sta*ge.example.test/", "http://sta_ge.example.test/", "http://[::2]:80/", "http://example.test./"]) {
    assert.equal(parseTargetUrl(bad).ok, false, bad);
  }
  for (const good of ["http://2130706433/", "http://0x7f.1/", "http://[::1]:5173/", "https://stage.example.test/"]) assert.ok(parseTargetUrl(good).ok, good);
});

// ---- abuse case 2: the size ---------------------------------------------------

test("the ceiling is 20 visitors and 300 seconds, frozen", () => {
  assert.deepEqual({ ...CROWD_CEILING }, { maxVisitors: 20, maxSeconds: 300 });
  assert.equal(Object.isFrozen(CROWD_CEILING), true);
});

test("sizes parse strictly and are never clamped: 0, -1, 1.5, 1e3, 21, 301, 20abc are refused", () => {
  for (const v of ["0", "-1", "1.5", "1e3", "20abc", " 5", "05", "", "0x10", true, undefined]) assert.equal(parseSize(v, "visitors").ok, false, String(v));
  assert.match((parseSize("21", "visitors") as { reason: string }).reason, /21.*20/);
  assert.match((parseSize("301", "seconds") as { reason: string }).reason, /301.*300/);
  assert.deepEqual(parseSize("20", "visitors"), { ok: true, n: 20 });
  assert.deepEqual(parseSize("300", "seconds"), { ok: true, n: 300 });
  assert.deepEqual(parseSize("1", "seconds"), { ok: true, n: 1 });
});

test("ask: 20 visitors for 300 s is accepted; 21 or 301 is refused with the number", () => {
  const p = project();
  const run = asked(askDecision(input(p, { visitors: "20", seconds: "300" }), io));
  assert.deepEqual(run.load.planned, { visitors: 20, model: "closed", seconds: 300, estimatedRequests: 6000, writes: false });
  assert.match(refused(askDecision(input(p, { visitors: "21" }), io)), /21/);
  assert.match(refused(askDecision(input(p, { seconds: "301" }), io)), /301/);
});

test("ask: a declared entry's larger ceiling never lifts the crowd's own", () => {
  const p = project(ENV);
  assert.match(refused(askDecision(input(p, { url: "https://stage.example.test/", visitors: "40" }), io)), /40.*20/);
});

// ---- abuse case 7: the visit file -----------------------------------------------

test("ask: the visit is recorded project-relative with its sha-256", () => {
  const p = project();
  const run = asked(askDecision(input(p), io));
  assert.equal(run.visit.file, "visits/shop.spec.ts");
  assert.match(run.visit.sha, /^[0-9a-f]{64}$/);
  assert.equal(run.project, p.dir);
});

test("ask: a visit outside the project, a symlink out of it, a folder or a missing file is refused", () => {
  const p = project();
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-out-")), "v.spec.ts");
  fs.writeFileSync(outside, "x");
  assert.match(refused(askDecision(input(p, { visit: outside }), io)), /inside the project/);
  const link = path.join(p.dir, "visits", "link.spec.ts");
  try {
    fs.symlinkSync(outside, link);
    assert.match(refused(askDecision(input(p, { visit: link }), io)), /inside the project/);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e; // Windows without symlink rights
  }
  assert.match(refused(askDecision(input(p, { visit: path.join(p.dir, "visits") }), io)), /not a file/);
  assert.match(refused(askDecision(input(p, { visit: path.join(p.dir, "nope.ts") }), io)), /not found|no such/);
  assert.match(refused(askDecision(input(p, { visit: undefined }), io)), /--visit/);
});

test("ask: the id has the record's shape and the run is asked, never started", () => {
  const p = project();
  const run = asked(askDecision(input(p), io));
  assert.match(run.id, /^cr-20261207-[0-9a-f]{6}$/);
  assert.equal(run.state, "asked");
  assert.equal(run.pid, undefined);
  assert.equal(run.pgid, undefined);
  assert.equal(run.startedAt, undefined);
  assert.equal(run.load.planned.writes, false);
  assert.equal(run.askedAt, NOW.toISOString());
});

// ---- review findings (slice F1) --------------------------------------------------

test("F1-9: a production marker with a port wins over a staging entry declared without one", () => {
  const env = { ...ENV, productionMarkers: ["stage.example.test:8443"] };
  const file = env as any;
  assert.equal(classifyHost("stage.example.test", "stage.example.test:8443", file).targetClass, "production");
  assert.equal(classifyHost("stage.example.test", "stage.example.test", file).targetClass, "staging");
  const p = project(env);
  assert.match(refused(askDecision(input(p, { url: "https://stage.example.test:8443/" }), io)), /production/);
});

test("F1-10: a declared host's run and card name the environment file and when it was confirmed", () => {
  const p = project(ENV);
  const r = asked(askDecision(input(p, { url: "https://empty.example.test/" }), io));
  assert.deepEqual((r as any).environment, { file: path.join(p.dir, ".agent-harness", "environments.json"), confirmedAt: CONFIRMED.at });
  const local = asked(askDecision(input(p), io));
  assert.equal((local as any).environment, undefined, "loopback is not declared by the file");
});

test("F1-5: checkStart passes the run as it was asked", () => {
  const p = project(ENV);
  assert.equal(checkStart(asked(askDecision(input(p), io))), null);
  assert.equal(checkStart(asked(askDecision(input(p, { url: "https://empty.example.test/" }), io))), null);
});

test("F1-5: checkStart refuses a visit that changed, or a visit file that is gone", () => {
  const p = project(ENV);
  const r = asked(askDecision(input(p), io));
  fs.writeFileSync(p.visit, "test('other', async () => {});\n");
  assert.match(checkStart(r) ?? "", /visit/);
  fs.rmSync(p.visit);
  assert.match(checkStart(r) ?? "", /visit/);
});

test("F1-5: checkStart refuses a host whose class changed in the environment file", () => {
  const p = project(ENV);
  const r = asked(askDecision(input(p, { url: "https://empty.example.test/" }), io));
  const changed = { ...ENV, environments: ENV.environments.map((e) => (e.name === "stage-empty" ? { ...e, class: "production" } : e)) };
  fs.writeFileSync(path.join(p.dir, ".agent-harness", "environments.json"), JSON.stringify(changed));
  assert.match(checkStart(r) ?? "", /production|changed/);
  const shares = { ...ENV, environments: ENV.environments.map((e) => (e.name === "stage-empty" ? { ...e, shares: ["mail"] } : e)) };
  fs.writeFileSync(path.join(p.dir, ".agent-harness", "environments.json"), JSON.stringify(shares));
  assert.match(checkStart(r) ?? "", /shares|changed/);
  fs.writeFileSync(path.join(p.dir, ".agent-harness", "environments.json"), JSON.stringify(ENV));
  const local = asked(askDecision(input(p), io));
  const marker = { ...ENV, productionMarkers: ["127.0.0.1:4173"] };
  fs.writeFileSync(path.join(p.dir, ".agent-harness", "environments.json"), JSON.stringify(marker));
  assert.match(checkStart(local) ?? "", /production|changed/);
});

test("F1-5: checkStart never trusts a stored plan beyond the ceiling, an open model or writes", () => {
  const p = project(ENV);
  const r = asked(askDecision(input(p), io));
  const over = (planned: any) => checkStart({ ...r, load: { planned: { ...r.load.planned, ...planned } } });
  assert.match(over({ visitors: CROWD_CEILING.maxVisitors + 1 }) ?? "", /ceiling|visitors/);
  assert.match(over({ seconds: CROWD_CEILING.maxSeconds + 1 }) ?? "", /ceiling|seconds/);
  assert.match(over({ seconds: 1.5 }) ?? "", /seconds/);
  assert.match(over({ model: "open" }) ?? "", /closed/);
  assert.match(over({ writes: true }) ?? "", /write/);
  assert.match(checkStart({ ...r, targetClass: "production" }) ?? "", /production|changed/);
  assert.match(checkStart({ ...r, hosts: [...r.hosts, "example.com"] }) ?? "", /example\.com/);
});

// ---- review round 3 (slice F3a) --------------------------------------------------

test("F3a-3: a production marker naming the scheme's default port is not missed (WHATWG drops :443 / :80)", () => {
  for (const [url, marker] of [
    ["https://stage.example.test/", "stage.example.test:443"],
    ["http://stage.example.test/", "stage.example.test:80"],
    ["https://stage.example.test:443/shop", "stage.example.test:443"],
  ] as const) {
    const env = { ...ENV, productionMarkers: [marker] };
    const p = project(env);
    assert.match(refused(askDecision(input(p, { url }), io)), /production/, `${url} with marker ${marker}`);
  }
  // An entry naming the default port counts the same way.
  const entry = { ...ENV, environments: [...ENV.environments, { name: "live443", class: "production", hosts: ["stage.example.test:443"] }] };
  assert.match(refused(askDecision(input(project(entry), { url: "https://stage.example.test/" }), io)), /production/);
  // The other scheme's default port is a different host:port: http://…/ is :80, not :443.
  const other = { ...ENV, productionMarkers: ["stage.example.test:443"] };
  const r = asked(askDecision(input(project(other), { url: "http://stage.example.test/" }), io));
  assert.equal(r.targetClass, "staging");
});

test("F3a-3: the start check sees a default-port marker added after the ask", () => {
  const p = project(ENV);
  const r = asked(askDecision(input(p, { url: "https://stage.example.test/" }), io));
  assert.equal(checkStart(r), null);
  fs.writeFileSync(path.join(p.dir, ".agent-harness", "environments.json"), JSON.stringify({ ...ENV, productionMarkers: ["stage.example.test:443"] }));
  assert.match(checkStart(r) ?? "", /production/);
});

// ---- crowd CQ2 and CQ6, arena 2026-12-12 --------------------------------------

test("CQ2: a declared development or review (staging) entry with load: yes and empty shares gets the card verdict run; the gate setting turns it into ask", () => {
  const load = plannedLoad(5, 60);
  for (const cls of ["development", "staging"] as const) {
    const entry = { name: `e-${cls}`, class: cls, hosts: ["e.example.test"], load: true, maxVisitors: 50, maxSeconds: 600, shares: [] as string[] };
    assert.equal(cardVerdict(load, cls, entry).verdict, "run", cls);
    const every = cardVerdict(load, cls, entry, { loadYesUnasked: false, declaredWrites: true });
    assert.equal(every.verdict, "ask", cls);
    assert.match(every.reason, /asked every run/);
    // CD5's other condition stays: a missing `shares` still asks (CQ7).
    const { shares: _s, ...noShares } = entry;
    assert.equal(cardVerdict(load, cls, noShares).verdict, "ask", `${cls} without shares`);
  }
});

test("CQ6: the crowd's planned load never writes, so the writes gate cannot be reached from a crowd card", () => {
  assert.equal(plannedLoad(5, 60).writes, false);
  const entry = { name: "stage", class: "staging" as const, hosts: ["s.example.test"], load: true, maxVisitors: 50, maxSeconds: 600, shares: [] as string[] };
  assert.equal(cardVerdict(plannedLoad(5, 60), "staging", entry, { loadYesUnasked: true, declaredWrites: false }).verdict, "run");
});

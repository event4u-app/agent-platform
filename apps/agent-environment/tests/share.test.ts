// Sharing in the network (roadmap Phase 8) against the fake engine, one test per
// row of the threat model's negative tests (environment.md § Sharing — threat
// model): who may share, the real-data confirmation, the deadline, the
// credential, the published ports, the interface choice and the diagnostics.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { chooseAddress, dataClassOf, shareClock } from "../src/share.js";
import { parseManifest } from "../src/manifest.js";
import { cli, type Clock, fixture, MANIFEST, START, TEMPLATE } from "./helpers.js";

const SYNTHETIC = MANIFEST.replace("  caches: [redis]\n", "  caches: [redis]\n  class: synthetic\n");
const PERSON = { tty: true, env: { USER: "mathias" } };
const LAN = "http://192.168.1.20:47100/";
/** The gateway as a colleague meets it: the shared address asks for access, loopback does not. */
const http = async (url: string) => ({ ok: true, detail: url.startsWith("http://192.168.") ? "HTTP 401" : "HTTP 200" });

function homeFiles(home: string, id = "shop.main") {
  const dir = path.join(home, "environments", id);
  return {
    state: () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")),
    overlay: () => JSON.parse(fs.readFileSync(path.join(dir, "compose.overlay.json"), "utf8")),
    conf: () => fs.readFileSync(path.join(dir, "gateway", "default.conf"), "utf8"),
    credential: path.join(dir, "env", "share.htpasswd"),
  };
}

const published = (overlay: any): [string, any[]][] =>
  Object.entries(overlay.services as Record<string, any>)
    .filter(([, s]) => Array.isArray(s.ports) && s.ports.length)
    .map(([n, s]) => [n, s.ports]);

test("T1: an agent session, a process under an agent program, and an unreadable process table are refused a share; nothing is bound", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up"])).code, 0);
  const h = homeFiles(f.home);
  for (const o of [{ tty: true, env: { CLAUDECODE: "1" } }, { tty: true, ancestry: { agent: "codex" } }, { tty: false }]) {
    const r = await cli(f, ["share", "--json"], { ...o, http });
    assert.equal(r.code, 2, r.stderr);
    assert.equal(r.json().error.needs, "person");
    assert.match(r.stderr, /a person's act/);
  }
  assert.equal(h.state().bind.shared, false);
  assert.equal(h.state().share ?? null, null);
  assert.equal(fs.existsSync(h.credential), false);
  assert.deepEqual(published(h.overlay()).map(([n, p]) => [n, p.map((x: any) => x.host_ip)]), [["ae-gateway", ["127.0.0.1"]]]);
  assert.equal(f.engine.count((a) => a.includes("--force-recreate")), 0, "the engine was never asked to rebind");
});

test("T4/T5/T8: a person's share binds one address behind a fresh credential; the database and cache publish nothing", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up"])).code, 0);
  const h = homeFiles(f.home);
  const r = await cli(f, ["share", "--json"], { ...PERSON, http });
  assert.equal(r.code, 0, r.stderr);
  const j = r.json();
  assert.equal(j.url, LAN);
  assert.equal(j.address, "192.168.1.20");
  assert.equal(j.interface, "en0");
  assert.equal(j.user, "ae");
  assert.match(j.password, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(j.until, new Date(START + 2 * 3_600_000).toISOString(), "the built-in share clock: 2h");
  assert.equal(j.by, "mathias");
  assert.equal(j.dataClass, "synthetic");
  assert.equal(j.probe, "HTTP 401");
  assert.ok(j.notices.some((n: string) => /secure context/.test(n)), "the secure-context notice on every share");

  // Only the gateway publishes; loopback reaches the plain listener, the address the protected one.
  const ov = h.overlay();
  const ports = published(ov);
  assert.deepEqual(ports.map(([n]) => n), ["ae-gateway"]);
  assert.deepEqual(ports[0]?.[1].map((p: any) => [p.host_ip, p.target, p.published]), [["127.0.0.1", 80, "47100"], ["192.168.1.20", 81, "47100"]]);
  for (const svc of ["web", "api", "redis"]) assert.equal(ov.services[svc].ports, undefined, `${svc} publishes nothing`);
  assert.equal(ov.services.db, undefined, "the replaced database runs in the shared server, never in this model");
  assert.equal(ov.services["ae-gateway"].labels["dev.event4u.environment.share-deadline"], j.until);
  assert.ok(ov.services["ae-gateway"].volumes.some((v: any) => v.source === h.credential && v.read_only === true));

  const conf = h.conf();
  assert.match(conf, /listen 80;\n[^]*listen 81;\n[^]*auth_basic "agent-environment shop\.main";\n  auth_basic_user_file \/etc\/nginx\/ae-share\.htpasswd;/);
  assert.doesNotMatch(conf.split("listen 81;")[0] as string, /auth_basic/, "the loopback listener asks nothing");

  // The password is stored nowhere; the file holds a salted hash nginx can check it against.
  const line = fs.readFileSync(h.credential, "utf8").trim();
  assert.ok(!line.includes(j.password));
  const raw = Buffer.from(line.replace(/^ae:\{SSHA\}/, ""), "base64");
  assert.equal(createHash("sha1").update(j.password).update(raw.subarray(20)).digest("hex"), raw.subarray(0, 20).toString("hex"));
  if (process.platform !== "win32") assert.equal(fs.statSync(h.credential).mode & 0o777, 0o600);
  assert.ok(!fs.readFileSync(path.join(f.home, "environments", "shop.main", "state.json"), "utf8").includes(j.password));

  // A second share rotates the credential.
  const again = (await cli(f, ["share", "--json"], { ...PERSON, http })).json();
  assert.notEqual(again.password, j.password);
  assert.notEqual(fs.readFileSync(h.credential, "utf8").trim(), line);

  // 8.5: shown wherever the environment is shown.
  const st = (await cli(f, ["status", "shop.main", "--json"])).json().environment;
  assert.deepEqual([st.bind.shared, st.share.url, st.share.until, st.share.by, st.share.warnings], [true, LAN, again.until, "mathias", []]);
  assert.match((await cli(f, ["status"])).stdout, /shared at http:\/\/192\.168\.1\.20:47100\/ until .* by mathias \(data synthetic\)/);
  assert.equal((await cli(f, ["url", "--json"])).json().shareUrl, LAN);

  // unshare is open to every caller, an agent too.
  const u = await cli(f, ["unshare", "--json"], { env: { CLAUDECODE: "1" } });
  assert.equal(u.code, 0, u.stderr);
  assert.equal(u.json().was.url, LAN);
  assert.equal(fs.existsSync(h.credential), false);
  assert.deepEqual(published(h.overlay())[0]?.[1].map((p: any) => p.host_ip), ["127.0.0.1"]);
  assert.doesNotMatch(h.conf(), /auth_basic|listen 81/);
  assert.equal((await cli(f, ["url", "--json"])).json().shareUrl, null);
});

test("T4: a share that answers without asking for access is taken back to loopback at once", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up"])).code, 0);
  const h = homeFiles(f.home);
  const r = await cli(f, ["share", "--json"], { ...PERSON, http: async () => ({ ok: true, detail: "HTTP 200" }) });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /answered HTTP 200 without asking for access; the share was taken back to 127\.0\.0\.1/);
  assert.equal(h.state().bind.shared, false);
  assert.equal(fs.existsSync(h.credential), false);
  assert.deepEqual(published(h.overlay())[0]?.[1].map((p: any) => p.host_ip), ["127.0.0.1"]);
});

test("T2: real data (or no declared class) is shared only after the person types its name; 30 minutes by default", async (t) => {
  const f = fixture(t); // MANIFEST declares no data.class: it counts as real
  assert.equal((await cli(f, ["up"])).code, 0);
  const h = homeFiles(f.home);

  const none = await cli(f, ["share", "--json"], { ...PERSON, http });
  assert.equal(none.code, 2, "no terminal to ask: refused, no flag replaces the prompt");
  assert.equal(none.json().error.needs, "confirmation");

  let asked = "";
  const wrong = await cli(f, ["share"], { ...PERSON, http, confirm: async (q) => ((asked = q), "yes") });
  assert.equal(wrong.code, 2);
  assert.match(wrong.stderr, /not confirmed; shop\.main stays on 127\.0\.0\.1/);
  assert.match(asked, /class real \(a template made outside agent-environment/, "the record's derived class (7.5), and why");
  assert.match(asked, /plain HTTP/);
  assert.match(asked, new RegExp(`ends at ${new Date(START + 30 * 60_000).toISOString().replace(/\./g, "\\.")}`));
  assert.equal(h.state().bind.shared, false);
  assert.equal(fs.existsSync(h.credential), false);
  assert.equal(f.engine.count((a) => a.includes("--force-recreate")), 0);

  const ok = await cli(f, ["share", "--json"], { ...PERSON, http, confirm: async () => "shop.main" });
  assert.equal(ok.code, 0, ok.stderr);
  assert.equal(ok.json().dataClass, "real");
  assert.equal(ok.json().dataClassDeclared, false);
  assert.equal(ok.json().until, new Date(START + 30 * 60_000).toISOString(), "real shares default to 30 minutes");
});

test("T3: past its deadline the share is gone after the next command: loopback, no credential; a stop ends it too", async (t) => {
  const f = fixture(t, SYNTHETIC);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const h = homeFiles(f.home);
  assert.equal((await cli(f, ["share", "--for", "20m"], { ...PERSON, http, clock })).code, 0);
  clock.t += 19 * 60_000;
  assert.equal(homeFiles(f.home).state().bind.shared, true);
  clock.t += 2 * 60_000;
  const st = await cli(f, ["status", "--json"], { clock });
  assert.match(st.stderr, /sweep: shop\.main: unshared — the share ran out/);
  assert.equal(st.json().environments[0].share, null);
  assert.equal(h.state().bind.shared, false);
  assert.equal(fs.existsSync(h.credential), false);
  assert.deepEqual(published(h.overlay())[0]?.[1].map((p: any) => p.host_ip), ["127.0.0.1"]);

  assert.equal((await cli(f, ["share"], { ...PERSON, http, clock })).code, 0);
  assert.equal((await cli(f, ["stop"], { clock })).code, 0);
  assert.equal(h.state().share, null);
  assert.equal(fs.existsSync(h.credential), false);
  assert.equal((await cli(f, ["start"], { clock })).code, 0);
  assert.deepEqual(published(h.overlay())[0]?.[1].map((p: any) => p.host_ip), ["127.0.0.1"], "a start never reopens the network");
});

test("T3: a share never says never, never outlives the lifetime, and only a running environment is shared", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up", "--for", "1h"])).code, 0);
  const never = await cli(f, ["share", "--for", "never"], { ...PERSON, http });
  assert.equal(never.code, 2);
  assert.match(never.stderr, /a share always ends/);
  const long = (await cli(f, ["share", "--for", "4h", "--json"], { ...PERSON, http })).json();
  assert.equal(long.until, new Date(START + 3_600_000).toISOString(), "cut at the lifetime's deadline");
  assert.ok(long.notices.some((n: string) => /ends with the environment's lifetime/.test(n)));
  assert.equal((await cli(f, ["stop"])).code, 0);
  const stopped = await cli(f, ["share"], { ...PERSON, http });
  assert.equal(stopped.code, 2);
  assert.match(stopped.stderr, /stopped; only a running environment is shared/);
});

test("T6: the address — one candidate by default, never every interface unless named, loopback refused", () => {
  const lo = { address: "127.0.0.1", family: "IPv4", internal: true };
  const ip = (address: string, family = "IPv4") => ({ address, family, internal: false });
  const two = { lo0: [lo], en0: [ip("192.168.1.20")], en7: [ip("10.0.0.5")], docker0: [ip("172.17.0.1")], utun3: [ip("100.70.1.2")] };
  assert.throws(() => chooseAddress(two, undefined), /several networks \(en0 192\.168\.1\.20, en7 10\.0\.0\.5\)/);
  assert.deepEqual(chooseAddress(two, "en7"), { address: "10.0.0.5", interface: "en7" });
  assert.deepEqual(chooseAddress(two, "192.168.1.20"), { address: "192.168.1.20", interface: "en0" });
  assert.deepEqual(chooseAddress({ lo0: [lo], en0: [ip("192.168.1.20")], docker0: [ip("172.17.0.1")] }, undefined), { address: "192.168.1.20", interface: "en0" });
  assert.deepEqual(chooseAddress(two, "0.0.0.0"), { address: "0.0.0.0", interface: null }, "every interface only when named");
  assert.throws(() => chooseAddress(two, "127.0.0.1"), /loopback/);
  assert.throws(() => chooseAddress(two, "wlan9"), /no interface is called wlan9/);
  const pub = { lo0: [lo], en0: [ip("203.0.113.9")] };
  assert.throws(() => chooseAddress(pub, undefined), /no private network address .* --interface/);
  assert.deepEqual(chooseAddress(pub, "en0"), { address: "203.0.113.9", interface: "en0" });
  assert.deepEqual(chooseAddress({ en0: [ip("fe80::1", "IPv6"), ip("fd00::5", "IPv6")] }, "en0"), { address: "fd00::5", interface: "en0" });
});

test("T6/T8: shared on every interface only the protected listener is published, and the person's own browser asks too", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up"])).code, 0);
  const r = await cli(f, ["share", "--interface", "0.0.0.0", "--json"], { ...PERSON, http: async () => ({ ok: true, detail: "HTTP 401" }) });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json().url, LAN, "the address told is the machine's private one");
  assert.ok(r.json().notices.some((n: string) => /every interface/.test(n)));
  assert.deepEqual(published(homeFiles(f.home).overlay())[0]?.[1].map((p: any) => [p.host_ip, p.target]), [["0.0.0.0", 81]]);
});

test("T7: a share warns while a declared debug key is on, and status keeps warning", async (t) => {
  const f = fixture(t, `${SYNTHETIC}debug_keys: [APP_DEBUG]\n`);
  fs.writeFileSync(path.join(f.main, ".env.example"), "APP_URL=http://localhost:8080\nAPP_DEBUG=true\nSTRIPE_KEY=\n");
  assert.equal((await cli(f, ["up"])).code, 0);
  const r = await cli(f, ["share", "--json"], { ...PERSON, http });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json().warnings.length, 1);
  assert.match(r.json().warnings[0], /debug pages are on \(api: APP_DEBUG=true\)/);
  assert.match((await cli(f, ["status", "shop.main"])).stdout, /warning: debug pages are on/);
});

test("8.6: doctor checks each share's address and that it asks for access, reads the firewall, and changes nothing", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up"])).code, 0);
  assert.equal((await cli(f, ["share"], { ...PERSON, http })).code, 0);
  const host = { calls: [] as string[][], async run(bin: string, args: readonly string[]) {
    this.calls.push([bin, ...args]);
    return { code: 0, stdout: args[0] === "--getglobalstate" ? "Firewall is enabled. (State = 1)\n" : "Firewall has block all state set to disabled.\n", stderr: "" };
  } };
  const ok = (await cli(f, ["doctor", "--json"], { http, host })).json();
  assert.deepEqual(ok.shares[0].checks.map((c: any) => [c.check, c.ok]), [["address", true], ["asks-for-access", true]]);
  assert.equal(ok.firewall.state, "on");
  assert.match(ok.firewall.detail, /changes nothing/);
  assert.ok(host.calls.every((c) => c[0] === "/usr/libexec/ApplicationFirewall/socketfilterfw" && /^--get/.test(c[1] as string)), "only reads");

  const moved = await cli(f, ["doctor", "--json"], { http, host, interfaces: () => ({ en0: [{ address: "192.168.1.77", family: "IPv4", internal: false }] }) });
  assert.equal(moved.code, 1);
  assert.match(moved.json().findings.find((x: any) => x.check === "share-address").detail, /changed address: en0 is 192\.168\.1\.77 now/);
  const gone = await cli(f, ["doctor", "--json"], { http, interfaces: () => ({}) });
  assert.match(gone.json().findings.find((x: any) => x.check === "share-address").detail, /the address is gone/);
  const elsewhere = await cli(f, ["doctor", "--json"], { http, interfaces: () => ({ en5: [{ address: "192.168.1.20", family: "IPv4", internal: false }] }) });
  assert.match(elsewhere.json().findings.find((x: any) => x.check === "share-address").detail, /wrong interface: 192\.168\.1\.20 moved from en0 to en5/);
  const open = await cli(f, ["doctor", "--json"], { http: async () => ({ ok: true, detail: "HTTP 200" }) });
  assert.match(open.json().findings.find((x: any) => x.check === "share-open").detail, /answers HTTP 200 without the credential/);
  assert.match((await cli(f, ["status", "shop.main", "--json"], { interfaces: () => ({}) })).json().environment.share.warnings[0], /the address is gone/);
});

test("8.3/9.2: doctor names what the product must read from its environment, and what the manifest leaves open", async (t) => {
  const f = fixture(t, MANIFEST.replace('      DB_DATABASE: "{{db.main.name}}"\n', '      DB_DATABASE: "{{db.main.name}}"\n      SESSION_DOMAIN: localhost\n      CORS_ALLOWED_ORIGINS: "http://localhost:3000,https://shop.test"\n      SESSION_DRIVER: redis\n').replace("links:\n  - { from: web, to: api, probe: \"wget -q -O- http://api:8080/health\", timeout: 2 }\n", ""));
  fs.writeFileSync(path.join(f.main, ".env.example"), "APP_URL=http://localhost:8080\nAPP_DEBUG=true\nVITE_API_URL=http://127.0.0.1:9000/api\nSTRIPE_KEY=\n");
  const r = await cli(f, ["doctor", "--json"]);
  const j = r.json();
  const rows = j.shareReadiness.map((x: any) => `${x.check} ${x.detail.split(" ")[0]} ${x.detail.split(" ")[1]}`);
  assert.ok(rows.includes("absolute-address api: VITE_API_URL"), rows.join("\n"));
  assert.ok(rows.includes("absolute-address api: APP_URL"), "{{env.url}} is an address on 127.0.0.1 too");
  assert.ok(rows.includes("fixed-origin api: CORS_ALLOWED_ORIGINS"));
  assert.ok(rows.includes("cookie-domain api: SESSION_DOMAIN"));
  assert.ok(j.shareReadiness.some((x: any) => x.check === "default-session-cookie" && /api uses sessions but sets no session cookie name/.test(x.detail)));
  assert.deepEqual(j.undecided.map((x: any) => x.check).sort(), ["data-class", "debug-keys", "no-links"]);
  assert.equal(j.shareReadiness.every((x: any) => j.findings.every((y: any) => y.detail !== x.detail)), true, "advice, not counted in ok");
});

test("the share clock: manifest, setting, built-in; a real environment's is cut to 30 minutes unless --for says otherwise", () => {
  const m = parseManifest("version: 1\nproject: p\ncompose: { files: [c.yml] }\ngateway: { routes: [ { path: /, service: w, port: 80 } ] }\nlifetime: { share: 3h }\n", "/x/agent-environment.yml");
  const now = new Date(START);
  const env = { EVENT4U_ENVIRONMENT_HOME: "/nonexistent-ae-home" };
  assert.equal(shareClock(m, env, undefined, "synthetic", null, now).value, "3h");
  assert.equal(shareClock(m, env, undefined, "real", null, now).value, "30m");
  assert.equal(shareClock(m, env, "1h", "real", null, now).value, "1h", "the person named it, and the confirmation names it");
  assert.throws(() => parseManifest("version: 1\nproject: p\ncompose: { files: [c.yml] }\ngateway: { routes: [ { path: /, service: w, port: 80 } ] }\ndata: { class: secret }\n", "/x/a.yml"), /data\.class: synthetic or real/);
});

test("a lifetime change while shared recreates the gateway with its share: binding, credential and a deadline never past the lifetime", async (t) => {
  const f = fixture(t, SYNTHETIC);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const h = homeFiles(f.home);
  const shared = (await cli(f, ["share", "--for", "2h", "--json"], { ...PERSON, http, clock })).json();
  assert.equal(h.state().clocks.share.deadline, shared.until, "the share clock is the share's deadline");
  const bound = (): string[] => (published(h.overlay())[0]?.[1] ?? []).map((p: any) => `${p.host_ip}:${p.target}`);
  assert.deepEqual(bound(), ["127.0.0.1:80", "192.168.1.20:81"]);
  const shareLabel = () => h.overlay().services["ae-gateway"].labels["dev.event4u.environment.share-deadline"];

  // An agent shortens the lifetime below the share: the gateway is recreated, still shared, the share cut to the lifetime.
  clock.t += 30 * 60_000;
  const r = await cli(f, ["lifetime", "--for", "1h", "--json"], { clock, env: { CLAUDECODE: "1" } });
  assert.equal(r.code, 0, r.stderr);
  const cut = new Date(START + 90 * 60_000).toISOString();
  assert.equal(r.json().relabelled, true);
  assert.deepEqual(bound(), ["127.0.0.1:80", "192.168.1.20:81"], "the share binding survives the recreate");
  assert.equal(fs.existsSync(h.credential), true, "the credential stays");
  assert.equal(h.state().bind.shared, true);
  assert.equal(h.state().share.until, cut, "never past the lifetime");
  assert.equal(h.state().clocks.share.deadline, cut);
  assert.equal(shareLabel(), cut);
  assert.match(h.conf(), /auth_basic/, "the network listener still asks for access");

  // --share-for while shared: shortening is open to an agent, lengthening is a person's act, never is refused.
  const shorter = await cli(f, ["lifetime", "--share-for", "15m", "--json"], { clock, env: { CLAUDECODE: "1" } });
  assert.equal(shorter.code, 0, shorter.stderr);
  assert.equal(h.state().share.until, new Date(clock.t + 15 * 60_000).toISOString());
  assert.equal(shareLabel(), h.state().share.until);
  const longer = await cli(f, ["lifetime", "--share-for", "45m"], { clock, env: { CLAUDECODE: "1" } });
  assert.equal(longer.code, 2);
  assert.match(longer.stderr, /a person's act/);
  assert.equal((await cli(f, ["lifetime", "--share-for", "never"], { ...PERSON, clock })).code, 2);
  const person = await cli(f, ["lifetime", "--share-for", "4h", "--json"], { ...PERSON, clock });
  assert.equal(person.code, 0, person.stderr);
  assert.equal(h.state().share.until, cut, "a person's longer share still ends with the lifetime");
  assert.deepEqual(bound(), ["127.0.0.1:80", "192.168.1.20:81"]);

  // Unshare ends the share clock too.
  assert.equal((await cli(f, ["unshare"], { clock })).code, 0);
  assert.equal(h.state().clocks.share.deadline, null);
});

test("a value set with lifetime --share-for before sharing is the share's clock", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up"])).code, 0);
  assert.equal((await cli(f, ["lifetime", "--share-for", "45m"], { env: { CLAUDECODE: "1" } })).code, 0);
  const j = (await cli(f, ["share", "--json"], { ...PERSON, http })).json();
  assert.equal(j.until, new Date(START + 45 * 60_000).toISOString());
});

test("sharing reads the record's data class (7.5); a record without one counts as real", () => {
  const declared = parseManifest(SYNTHETIC, "/p/agent-environment.yml");
  const silent = parseManifest(MANIFEST, "/p/agent-environment.yml");
  assert.deepEqual(dataClassOf({ dataClass: "synthetic", dataClassSource: "the manifest's data.class" }, declared), { dataClass: "synthetic", declared: true, source: "the manifest's data.class" });
  const seeded = parseManifest(MANIFEST.replace("  caches: [redis]\n", `  caches: [redis]\n${TEMPLATE}`), "/p/agent-environment.yml");
  assert.deepEqual(dataClassOf({ dataClass: "synthetic", dataClassSource: "built from the seed (data.template)" }, seeded), { dataClass: "synthetic", declared: false, source: "built from the seed (data.template)" });
  assert.equal(dataClassOf({ dataClass: "synthetic", dataClassSource: "no databases" }, silent).dataClass, "real", "no class declared and not seeded: sharing keeps real");
  assert.equal(dataClassOf({}, declared).dataClass, "real", "no recorded class (rebuilt, never started): real, even when the manifest says synthetic");
  assert.equal(dataClassOf({}, null).declared, false);
});

test("a switch on a shared environment keeps the share: the recreated gateway still listens on the address behind its credential", async (t) => {
  const f = fixture(t, `${SYNTHETIC}switches:\n  flags: { off: { api: { FEATURE: "0" } }, on: { api: { FEATURE: "1" } } }\n`);
  assert.equal((await cli(f, ["up"])).code, 0);
  const h = homeFiles(f.home);
  const shared = (await cli(f, ["share", "--json"], { ...PERSON, http })).json();
  const r = await cli(f, ["switch", "flags", "on", "--json"]);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual((published(h.overlay())[0]?.[1] ?? []).map((p: any) => `${p.host_ip}:${p.target}`), ["127.0.0.1:80", "192.168.1.20:81"]);
  assert.match(h.conf(), /auth_basic/);
  assert.equal(h.overlay().services["ae-gateway"].labels["dev.event4u.environment.share-deadline"], shared.until);
  assert.equal(h.state().share.until, shared.until);
  assert.equal(fs.existsSync(h.credential), true);
});

test("a lost state of a shared environment is rebuilt with its share; past the deadline sweep stops the gateway it cannot bind back", async (t) => {
  const f = fixture(t, SYNTHETIC);
  const clock: Clock = { t: START };
  assert.equal((await cli(f, ["up"], { clock })).code, 0);
  const shared = (await cli(f, ["share", "--for", "1h", "--json"], { ...PERSON, http, clock })).json();
  fs.rmSync(path.join(f.home, "environments", "shop.main"), { recursive: true });
  const s = (await cli(f, ["sweep", "--json"], { clock })).json();
  assert.deepEqual(s.rebuilt, ["shop.main"]);
  const rec = (await cli(f, ["status", "shop.main", "--json"], { clock })).json().environment;
  assert.deepEqual([rec.bind.shared, rec.bind.address, rec.share?.until, rec.clocks.share.deadline, rec.port], [true, "192.168.1.20", shared.until, shared.until, 47100]);

  clock.t += 61 * 60_000;
  const after = await cli(f, ["status", "shop.main", "--json"], { clock });
  assert.match(after.stderr, /sweep: shop\.main: unshared/);
  const back = after.json().environment;
  assert.deepEqual([back.bind.shared, back.share, back.clocks.share.deadline], [false, null, null]);
  assert.equal(back.state, "degraded");
  assert.match(back.reason, /gateway/, "the gateway is down, and the record says so");
  assert.equal(f.engine.containers.get("ae-shop-0-ae-gateway-1")?.state, "exited", "fail closed: the off-loopback listener is gone");
});

test("a rebuilt gateway bound off loopback with no share deadline is taken back at once (fail closed)", async (t) => {
  const f = fixture(t, SYNTHETIC);
  assert.equal((await cli(f, ["up"])).code, 0);
  assert.equal((await cli(f, ["share", "--json"], { ...PERSON, http })).code, 0);
  const gw = f.engine.containers.get("ae-shop-0-ae-gateway-1") as { labels: Record<string, string> };
  gw.labels = { ...gw.labels, "dev.event4u.environment.share-deadline": "none" };
  fs.rmSync(path.join(f.home, "environments", "shop.main"), { recursive: true });
  const s = await cli(f, ["sweep", "--json"]);
  assert.deepEqual(s.json().rebuilt, ["shop.main"]);
  assert.deepEqual(s.json().actions.map((x: any) => [x.env, x.action]), [["shop.main", "unshared"]], "the same sweep takes it back");
  assert.match(s.json().actions[0].detail, /no known share deadline/);
  const r = await cli(f, ["status", "shop.main", "--json"]);
  assert.deepEqual([r.json().environment.bind.shared, r.json().environment.share], [false, null]);
  assert.equal(f.engine.containers.get("ae-shop-0-ae-gateway-1")?.state, "exited");
});

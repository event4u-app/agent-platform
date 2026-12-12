import { spawnSync } from "node:child_process";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

// The offer to bring the background service back once Agent Nexus is gone
// (road-to-nexus-beside-switch step 1.3). Every service manager call goes
// through an injected stand-in: no test starts launchctl, systemctl or schtasks.
process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-svc-return-"));
const S = await import("../src/service.js");
const P = await import("../src/profiles.js");
const { OTHER } = await import("../src/other-product.js");

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const RECORD = path.join(process.env.AGENT_SWITCH_HOME!, "service-stepped-down");
const MANIFEST = path.join(process.env.AGENT_SWITCH_HOME!, "service-manifest.json");

type Call = { cmd: string; args: string[]; detached: boolean };

function fakeOs(platform: NodeJS.Platform, status: (cmd: string, args: string[]) => number = () => 0) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-svc-home-"));
  const calls: Call[] = [];
  const sys = {
    platform,
    home,
    run: (cmd: string, args: string[]) => {
      calls.push({ cmd, args, detached: false });
      return { status: status(cmd, args), out: "" };
    },
    runDetached: (cmd: string, args: string[]) => void calls.push({ cmd, args, detached: true }),
  };
  return { sys, calls, home };
}

const quiet = () => {};

function reset(): void {
  fs.rmSync(RECORD, { force: true });
  fs.rmSync(MANIFEST, { force: true });
}

for (const platform of ["darwin", "linux"] as const) {
  test(`step-down on ${platform} records that it removed this product's registration`, () => {
    reset();
    const { sys, calls, home } = fakeOs(platform);
    const own = S.ownRegistration(platform, home)!;
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, "x");
    S.serviceStepDown(quiet, sys);
    assert.equal(fs.existsSync(own), false, "the registration is gone");
    const rec = JSON.parse(fs.readFileSync(RECORD, "utf8"));
    assert.equal(rec.platform, platform);
    assert.ok(!Number.isNaN(Date.parse(rec.at)), "at is a timestamp");
    if (process.platform !== "win32") assert.equal(fs.statSync(RECORD).mode & 0o777, 0o600);
    assert.ok(calls.every((c) => c.cmd === "launchctl" || c.cmd === "systemctl"), "only the injected service manager was called");
  });

  test(`step-down on ${platform} writes no record when there was no registration to remove`, () => {
    reset();
    const { sys } = fakeOs(platform);
    S.serviceStepDown(quiet, sys);
    assert.equal(fs.existsSync(RECORD), false);
  });
}

test("step-down on Windows records only when the logon task existed before the delete", () => {
  reset();
  const present = fakeOs("win32", (_cmd, args) => (args[0] === "/query" ? 0 : 0));
  S.serviceStepDown(quiet, present.sys);
  assert.deepEqual(present.calls.map((c) => c.args[0]), ["/query", "/delete"]);
  assert.equal(JSON.parse(fs.readFileSync(RECORD, "utf8")).platform, "win32");

  reset();
  const absent = fakeOs("win32", (_cmd, args) => (args[0] === "/query" ? 1 : 0));
  S.serviceStepDown(quiet, absent.sys);
  assert.equal(fs.existsSync(RECORD), false);
});

test("service install deletes the step-down record once it registered the service", () => {
  reset();
  fs.writeFileSync(RECORD, JSON.stringify({ at: new Date().toISOString(), platform: "darwin" }));
  const { sys, calls, home } = fakeOs("darwin");
  S.serviceInstall(quiet, sys);
  assert.equal(fs.existsSync(RECORD), false);
  assert.ok(fs.existsSync(S.ownRegistration("darwin", home)!));
  assert.ok(calls.some((c) => c.cmd === "launchctl" && c.args[0] === "load"));
  reset();
});

test("service uninstall drops the record too: the person said no service", () => {
  reset();
  fs.writeFileSync(RECORD, JSON.stringify({ at: new Date().toISOString(), platform: "darwin" }));
  const { sys, calls } = fakeOs(process.platform === "win32" ? "linux" : process.platform);
  const log = console.log;
  console.log = quiet;
  try {
    S.serviceUninstall(sys);
  } finally {
    console.log = log;
  }
  assert.equal(fs.existsSync(RECORD), false);
  assert.ok(calls.every((c) => c.cmd !== "schtasks" || sys.platform === "win32"));
});

test("the offer is due only while on, recorded, Nexus gone, and this product's own service not installed", () => {
  reset();
  const at = "2026-12-01T10:00:00.000Z";
  const deps = (o: Partial<{ nexus: boolean; owner: string }> = {}) => ({
    nexusFound: () => o.nexus ?? false,
    owner: () => o.owner ?? "none",
    fence: () => null,
    nexusRuns: () => null,
  });
  P.setServiceReturnOffer(true);
  assert.deepEqual(S.serviceReturnStatus(deps()), { enabled: true, due: false, since: null, fenced: null, state: "none", release: null }, "no record");

  fs.writeFileSync(RECORD, JSON.stringify({ at, platform: "darwin" }));
  assert.deepEqual(S.serviceReturnStatus(deps()), { enabled: true, due: true, since: at, fenced: null, state: "due", release: null });
  assert.equal(S.serviceReturnStatus(deps({ nexus: true })).due, false, "Nexus still there");
  assert.equal(S.serviceReturnStatus(deps({ owner: "own" })).due, false, "this product's service installed (this or another build)");
  assert.equal(S.serviceReturnStatus(deps({ owner: "Agent Nexus" })).due, true, "a manifest left by Nexus is not this product's service");

  P.setServiceReturnOffer(false);
  assert.deepEqual(S.serviceReturnStatus(deps()), { enabled: false, due: false, since: at, fenced: null, state: "none", release: null });
  P.setServiceReturnOffer(true);

  fs.writeFileSync(RECORD, "not json");
  assert.equal(S.serviceReturnStatus(deps()).due, true, "an unreadable record still says the service was removed");
  assert.equal(S.serviceReturnStatus(deps()).since, null);
  reset();
});

test("after `npm uninstall -g` of Nexus its manifest may remain: the offer is still due", () => {
  reset();
  P.setServiceReturnOffer(true);
  fs.writeFileSync(RECORD, JSON.stringify({ at: "2026-12-01T10:00:00.000Z", platform: "darwin" }));
  fs.writeFileSync(MANIFEST, JSON.stringify({ label: OTHER.label, files: ["/x/Library/LaunchAgents/com.event4u.agent-nexus.plist"], invocation: { exec: "node", args: ["nexus.js", "service", "run"] } }));
  assert.equal(S.serviceReturnStatus({ nexusFound: () => false, fence: () => null }).due, true, "Nexus's manifest");
  fs.writeFileSync(MANIFEST, JSON.stringify({ label: "com.event4u.agent-switch", files: ["/x/Library/LaunchAgents/com.event4u.agent-switch.plist"] }));
  assert.equal(S.serviceReturnStatus({ nexusFound: () => false, fence: () => null }).due, false, "this product's own manifest");
  reset();
});

test("fenced by an owner record that still names Nexus: status says so, the CLI names the fence instead of `service install`", () => {
  reset();
  P.setServiceReturnOffer(true);
  fs.writeFileSync(RECORD, JSON.stringify({ at: "2026-12-01T10:00:00.000Z", platform: "darwin" }));
  const owner = path.join(process.env.AGENT_SWITCH_HOME!, "owner.json");
  fs.writeFileSync(owner, JSON.stringify({ v: 1, product: OTHER.npm, generation: 1, command: null, service: OTHER.label, autostart: "x", since: "2026-12-01T09:00:00.000Z" }));
  // Nexus may still run (a fresh heartbeat or its service): the plain fence, no release offered.
  const deps = { nexusFound: () => false, owner: () => "none", nexusRuns: () => ({ code: "registered" as const, reason: "its background service is registered" }) };
  try {
    const s = S.serviceReturnStatus(deps);
    assert.equal(s.due, true);
    assert.match(s.fenced ?? "", /Agent Nexus is installed for this user/);
    assert.equal(s.state, "fenced");
    assert.equal(s.release, null);
    const out: string[] = [];
    const log = console.log;
    console.log = (l: string) => void out.push(l);
    try {
      S.cmdServiceReturn("status", false, deps);
      S.cmdServiceReturn("status", true, deps);
    } finally {
      console.log = log;
    }
    const text = out.slice(0, -1).join("\n");
    assert.match(text, /cannot be installed until the owner record is resolved/);
    assert.match(text, /npx @event4u\/agent-switch replace/, "the fence text itself");
    assert.ok(!text.includes(S.SERVICE_RETURN_HINT), "no `service install` hint while fenced");
    assert.match(JSON.parse(out.at(-1)!).fenced, /Agent Nexus is installed/);
  } finally {
    fs.rmSync(owner, { force: true });
    reset();
  }
});

test("dismiss deletes the record, so the offer is not made again", () => {
  reset();
  fs.writeFileSync(RECORD, JSON.stringify({ at: "2026-12-01T10:00:00.000Z", platform: "linux" }));
  S.dismissServiceReturn();
  assert.equal(fs.existsSync(RECORD), false);
  assert.doesNotThrow(() => S.dismissServiceReturn(), "dismissing twice is fine");
});

test("serviceReturnOffer defaults ON — also for a state file written before the key — and persists off", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readServiceReturnOffer(), true);
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, paceSuggest: false }));
  assert.equal(P.readServiceReturnOffer(), true);
  P.setServiceReturnOffer(false);
  assert.equal(P.readServiceReturnOffer(), false);
  P.setActive("codex", null);
  assert.equal(P.readServiceReturnOffer(), false, "survives an unrelated state write");
  P.setServiceReturnOffer(true);
  assert.equal(P.readServiceReturnOffer(), true);
});

test("e2e: `service return` runs in this CLI also while an Agent Nexus beside it takes the other commands", { skip: fs.existsSync(CLI) ? false : "run `npm run build` first" }, () => {
  const nm = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-return-")), "lib", "node_modules", "@event4u");
  const sw = path.join(nm, "agent-switch");
  fs.cpSync(path.dirname(CLI), path.join(sw, "dist"), { recursive: true });
  fs.copyFileSync(path.join(path.dirname(CLI), "..", "package.json"), path.join(sw, "package.json"));
  const nx = path.join(nm, "agent-nexus");
  fs.mkdirSync(path.join(nx, "dist"), { recursive: true });
  fs.writeFileSync(path.join(nx, "package.json"), JSON.stringify({ name: OTHER.npm }));
  fs.writeFileSync(path.join(nx, "dist", "index.js"), `console.log("nexus"); process.exit(7);\n`);
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-return-home-"));
  fs.writeFileSync(path.join(home, "service-stepped-down"), JSON.stringify({ at: "2026-12-01T10:00:00.000Z", platform: process.platform }));
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: "", AGENT_SWITCH_HOME: home };
  delete env.AGENT_SWITCH_BRIDGE;
  try {
    const cli = path.join(sw, "dist", "index.js");
    assert.equal(spawnSync(process.execPath, [cli, "list"], { env, encoding: "utf8" }).status, 7, "other commands go to Nexus");
    const r = spawnSync(process.execPath, [cli, "service", "return", "status", "--json"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { enabled: true, due: false, since: "2026-12-01T10:00:00.000Z", fenced: null, state: "none", release: null }, "Nexus is still there: not due");
  } finally {
    fs.rmSync(path.dirname(path.dirname(path.dirname(nm))), { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/** `die` ends the process; here it throws, so a refusal is something a test can see. */
function dying<T>(fn: () => T): { threw: boolean; err: string } {
  const exit = process.exit;
  const error = console.error;
  const errs: string[] = [];
  process.exit = ((code?: number) => {
    throw new Error(`exit ${code}`);
  }) as typeof process.exit;
  console.error = (l: string) => void errs.push(String(l));
  try {
    fn();
    return { threw: false, err: errs.join("\n") };
  } catch {
    return { threw: true, err: errs.join("\n") };
  } finally {
    process.exit = exit;
    console.error = error;
  }
}

for (const failing of ["daemon-reload", "enable"] as const) {
  test(`Linux service install fails loudly when \`systemctl --user ${failing}\` fails: no manifest, the record stays`, () => {
    reset();
    fs.writeFileSync(RECORD, JSON.stringify({ at: "2026-12-01T10:00:00.000Z", platform: "linux" }));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-svc-home-"));
    const sys = {
      platform: "linux" as const,
      home,
      run: (_cmd: string, args: string[]) => (args.includes(failing) ? { status: 1, out: `Failed to connect to bus: ${failing}` } : { status: 0, out: "" }),
      runDetached: () => {},
    };
    const r = dying(() => S.serviceInstall(quiet, sys));
    assert.equal(r.threw, true, "the install fails");
    assert.match(r.err, new RegExp(`Failed to connect to bus: ${failing}`), "with systemctl's own message");
    assert.equal(fs.existsSync(MANIFEST), false, "no manifest for a service that is not running");
    assert.equal(fs.existsSync(RECORD), true, "the offer stays");
    reset();
  });
}

test("Windows step-down: a refused `/delete` writes no record and keeps the manifest", () => {
  reset();
  fs.writeFileSync(MANIFEST, JSON.stringify({ label: "com.event4u.agent-switch", files: ["schtasks:com.event4u.agent-switch"] }));
  const lines: string[] = [];
  const failed = fakeOs("win32", (_cmd, args) => (args[0] === "/delete" ? 1 : 0));
  S.serviceStepDown((l) => void lines.push(l), failed.sys);
  assert.equal(fs.existsSync(RECORD), false, "nothing was removed");
  assert.equal(fs.existsSync(MANIFEST), true, "the manifest still describes the task");
  assert.match(lines.join("\n"), /not removed|refused/i);

  const ok = fakeOs("win32");
  S.serviceStepDown(quiet, ok.sys);
  assert.equal(fs.existsSync(RECORD), true);
  assert.equal(fs.existsSync(MANIFEST), false);
  reset();
});

test("the LaunchAgent plist escapes exec, args and log path for XML", () => {
  const exec = "/Users/a&b/<node>";
  const args = ['/x/"q"/index.js', "service", "run"];
  const log = "/tmp/l&g<1>.log";
  const xml = S.launchdPlist(exec, args, log);
  const unescape = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const strings = [...xml.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => unescape(m[1]));
  assert.deepEqual(strings, ["com.event4u.agent-switch", exec, ...args, log, log]);
  assert.ok(!/&(?!amp;|lt;|gt;|quot;|apos;)/.test(xml), "no bare ampersand");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// After `npm uninstall -g @event4u/agent-nexus` its owner record still names
// Nexus and fences Agent Switch. Switch offers a release only when Nexus's CLI
// is not found, its heartbeat is stale and no Nexus service is registered or
// running; the release itself is a person's confirmed act, re-checked under the
// replace, ownership and daemon locks (road-to-nexus-beside-switch 1.3, arena
// 2026-12-12 option 2). No test starts launchctl, systemctl or schtasks, nor
// reads a real process.
process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-release-"));
const ROOT = process.env.AGENT_SWITCH_HOME;
const S = await import("../src/service.js");
const P = await import("../src/profiles.js");
const W = await import("../src/ownership.js");
const { OTHER, SELF } = await import("../src/other-product.js");

const OWNER = path.join(ROOT, "owner.json");
const INTENT = path.join(ROOT, "replace.json");
const REPLACE_LOCK = path.join(ROOT, "replace.lock");
const STATE = path.join(ROOT, "daemon-state.json");
const PID = path.join(ROOT, "daemon.pid");
const MANIFEST = path.join(ROOT, "service-manifest.json");
const RECORD = path.join(ROOT, "service-stepped-down");

const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const DAY = 24 * 3600_000;

function nexusOwner(generation = 3): string {
  const text = JSON.stringify({ v: 1, product: OTHER.npm, generation, command: "/old/nexus/dist/index.js", service: OTHER.label, autostart: OTHER.bundleId, since: "2026-12-01T09:00:00.000Z" }, null, 2) + "\n";
  fs.writeFileSync(OWNER, text);
  return text;
}

/** A heartbeat written `ago` ms before NOW, file time included. */
function heartbeat(ago: number, pollIntervalMs = 60_000): void {
  fs.writeFileSync(STATE, JSON.stringify({ lastPoll: new Date(NOW - ago).toISOString(), pollIntervalMs, profiles: {}, lastError: null }));
  const at = new Date(NOW - ago);
  fs.utimesSync(STATE, at, at);
}

function reset(): void {
  for (const f of [OWNER, INTENT, REPLACE_LOCK, STATE, PID, MANIFEST, RECORD]) fs.rmSync(f, { force: true });
  for (const d of ["owner.json.lock", "daemon.pid.lock"]) fs.rmSync(path.join(ROOT, d), { recursive: true, force: true });
  P.setServiceReturnOffer(true);
}

type Reg = { where: string; script: string | null };

/** Nexus gone from every angle, unless a test says otherwise. */
function runs(o: Partial<{ registrations: Reg[]; fileRegistrations: Reg[]; alive: boolean; product: string | null }> = {}) {
  return {
    now: () => NOW,
    registrations: () => o.registrations ?? [],
    fileRegistrations: () => o.fileRegistrations ?? [],
    pidAlive: () => o.alive ?? false,
    pidProduct: () => (o.product === undefined ? OTHER.npm : o.product),
  };
}

function deps(o: Parameters<typeof runs>[0] & { nexus?: boolean } = {}) {
  return { nexusFound: () => o.nexus ?? false, nexusCli: () => o.nexus ?? false, owner: () => "none", nexusRuns: () => S.nexusStillRuns(runs(o)), runsDeps: runs(o) };
}

const offerOf = (d = deps()) => S.serviceReturnStatus(d).release;

function capture(fn: () => void): string[] {
  const out: string[] = [];
  const log = console.log;
  const err = console.error;
  console.log = (l: string) => void out.push(String(l));
  console.error = (l: string) => void out.push(String(l));
  try {
    fn();
  } finally {
    console.log = log;
    console.error = err;
  }
  return out;
}

const LIVE_SCRIPT = path.join(ROOT, "live-nexus", "dist", "index.js");
fs.mkdirSync(path.dirname(LIVE_SCRIPT), { recursive: true });
fs.writeFileSync(LIVE_SCRIPT, "");
const GONE_SCRIPT = path.join(ROOT, "gone-nexus", "dist", "index.js");

test("a live heartbeat with no Nexus CLI on PATH keeps the fence: no fenced-stale, the release is refused", () => {
  reset();
  const before = nexusOwner();
  heartbeat(30_000);
  const s = S.serviceReturnStatus(deps());
  assert.notEqual(s.state, "fenced-stale");
  assert.equal(s.release, null);
  const r = S.releaseNexusClaim({ confirm: true, offer: W.ownerToken(ROOT) }, deps());
  assert.equal(r.released, false);
  assert.equal(r.code, "heartbeat");
  assert.match(r.message, /daemon-state\.json/);
  assert.equal(fs.readFileSync(OWNER, "utf8"), before, "owner.json unchanged");
  assert.ok(W.fenceRefusal(ROOT), "still fenced");
});

test("a Nexus service registered at an existing script, or a live Nexus pid, keeps the fence even with a stale heartbeat", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  const registered = [{ where: "launchd", script: LIVE_SCRIPT }];
  assert.notEqual(S.serviceReturnStatus(deps({ registrations: registered })).state, "fenced-stale", "registered");
  assert.notEqual(S.serviceReturnStatus(deps({ registrations: [{ where: "launchctl print", script: null }] })).state, "fenced-stale", "loaded, script unknown");
  fs.writeFileSync(PID, "4242\n");
  assert.notEqual(S.serviceReturnStatus(deps({ alive: true })).state, "fenced-stale", "a live Nexus daemon");
  assert.notEqual(S.serviceReturnStatus(deps({ alive: true, product: null })).state, "fenced-stale", "a live daemon of unknown product counts as Nexus");
  assert.equal(S.serviceReturnStatus(deps({ alive: true, product: SELF.npm })).state, "fenced-stale", "this product's own daemon is not Nexus");
  const r = S.releaseNexusClaim({ confirm: true, offer: W.ownerToken(ROOT) }, deps({ registrations: registered }));
  assert.equal(r.released, false);
  assert.equal(r.code, "registered");
});

test("finding 4: a manifest naming a deleted script does not hide another registration that points at a working Nexus", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  fs.writeFileSync(MANIFEST, JSON.stringify({ label: OTHER.label, files: ["/x/com.event4u.agent-nexus.plist"], invocation: { exec: process.execPath, args: [GONE_SCRIPT, "service", "run"] } }));
  assert.equal(S.serviceReturnStatus(deps()).state, "fenced-stale", "only the dead manifest: stale");
  assert.notEqual(S.serviceReturnStatus(deps({ registrations: [{ where: "schtasks", script: LIVE_SCRIPT }] })).state, "fenced-stale", "a task repointed to a working Nexus");
  fs.writeFileSync(MANIFEST, JSON.stringify({ label: OTHER.label, files: ["/x/com.event4u.agent-nexus.plist"], invocation: { exec: process.execPath, args: [LIVE_SCRIPT, "service", "run"] } }));
  assert.notEqual(S.serviceReturnStatus(deps()).state, "fenced-stale", "a Nexus manifest whose script exists counts as registered");
});

test("finding 4: the registration probes read LaunchAgents, `launchctl print`, both systemd user folders and the logon task, with a timeout", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-reg-home-"));
  const calls: Array<{ cmd: string; args: string[]; timeout: number }> = [];
  const sys = (platform: NodeJS.Platform, out: Record<string, { status: number; out: string }> = {}, env: NodeJS.ProcessEnv = {}) => ({
    platform,
    home,
    env,
    uid: 501,
    run: (cmd: string, args: string[], timeout: number) => {
      calls.push({ cmd, args, timeout });
      // A clean "not found": launchctl's 113, schtasks's "cannot find".
      return out[cmd] ?? (cmd === "launchctl" ? { status: 113, out: "Could not find service" } : { status: 1, out: "ERROR: The system cannot find the file specified." });
    },
  });
  // macOS: a plist pointing at the live script; a loaded job without a plist.
  const plist = path.join(home, "Library", "LaunchAgents", `${OTHER.label}.plist`);
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.writeFileSync(plist, `<plist><dict><key>ProgramArguments</key><array><string>/usr/bin/node</string><string>${LIVE_SCRIPT}</string><string>service</string></array></dict></plist>`);
  assert.deepEqual(S.nexusRegistrations(sys("darwin")).map((r) => r.script), [LIVE_SCRIPT]);
  assert.ok(calls.some((c) => c.cmd === "launchctl" && c.args.join(" ") === `print gui/501/${OTHER.label}` && c.timeout > 0));
  fs.rmSync(plist);
  const loaded = S.nexusRegistrations(sys("darwin", { launchctl: { status: 0, out: `gui/501/${OTHER.label} = {\n\targuments = {\n\t\t/usr/bin/node\n\t\t${GONE_SCRIPT}\n\t}\n}` } }));
  assert.deepEqual(loaded.map((r) => r.script), [GONE_SCRIPT], "a loaded job whose plist was removed is still probed");
  // Linux: $XDG_CONFIG_HOME as well as ~/.config.
  const xdg = fs.mkdtempSync(path.join(os.tmpdir(), "asw-reg-xdg-"));
  fs.mkdirSync(path.join(xdg, "systemd", "user"), { recursive: true });
  fs.writeFileSync(path.join(xdg, "systemd", "user", OTHER.unit), `[Service]\r\nExecStart="/usr/bin/node" "${LIVE_SCRIPT}" service run\r\n`);
  assert.deepEqual(S.nexusRegistrations(sys("linux", {}, { XDG_CONFIG_HOME: xdg })).map((r) => r.script), [LIVE_SCRIPT]);
  // Windows: the logon task's XML, with a timeout.
  calls.length = 0;
  const win = S.nexusRegistrations(sys("win32", { schtasks: { status: 0, out: `<Exec><Command>C:\\node.exe</Command><Arguments>"${LIVE_SCRIPT}" service run</Arguments></Exec>` } }));
  assert.deepEqual(win.map((r) => r.script), [LIVE_SCRIPT]);
  assert.ok(calls.every((c) => c.timeout > 0), "every probe has a timeout");
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(xdg, { recursive: true, force: true });
});

test("all conditions: fenced-stale; release without --confirm changes nothing, with it Switch can claim the folder", () => {
  reset();
  const before = nexusOwner(3);
  heartbeat(2 * DAY);
  const s = S.serviceReturnStatus(deps());
  assert.equal(s.state, "fenced-stale");
  assert.equal(typeof s.release, "string");
  assert.match(s.fenced ?? "", /Agent Nexus is installed for this user/);

  const dry = S.releaseNexusClaim({ confirm: false, offer: null }, deps());
  assert.equal(dry.released, false);
  assert.ok(dry.message.includes(`--confirm --offer ${s.release}`), "the explanation carries the whole command");
  assert.equal(fs.readFileSync(OWNER, "utf8"), before, "nothing changed without --confirm");

  const r = S.releaseNexusClaim({ confirm: true, offer: s.release }, deps());
  assert.equal(r.released, true, r.message);
  const after = JSON.parse(fs.readFileSync(OWNER, "utf8"));
  assert.equal(after.product, SELF.npm);
  assert.equal(after.generation, 4, "a hand-over raises the generation");
  assert.equal(W.fenceRefusal(ROOT), null, "service install and activate are no longer fenced");
  assert.doesNotThrow(() => W.claimOwner(ROOT, "/opt/switch/dist/index.js"));
  assert.equal(JSON.parse(fs.readFileSync(OWNER, "utf8")).generation, 4, "claimOwner confirms, it does not raise again");
  for (const lock of ["owner.json.lock", "daemon.pid.lock", "replace.lock"]) assert.equal(fs.existsSync(path.join(ROOT, lock)), false, `no ${lock} left behind`);
  assert.notEqual(S.serviceReturnStatus(deps()).state, "fenced-stale");
});

test("finding 5: --confirm without an offer token, or with an empty one, is refused", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  for (const offer of [null, ""]) {
    const r = S.releaseNexusClaim({ confirm: true, offer }, deps());
    assert.equal(r.released, false);
    assert.equal(r.code, "offer-missing");
  }
  assert.equal(fs.readFileSync(OWNER, "utf8"), before);
});

test("a heartbeat between offer and confirm: the release refuses and owner.json is unchanged", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  const offer = offerOf();
  assert.ok(offer);
  heartbeat(5_000);
  const r = S.releaseNexusClaim({ confirm: true, offer }, deps());
  assert.equal(r.released, false);
  assert.equal(r.code, "heartbeat");
  assert.equal(fs.readFileSync(OWNER, "utf8"), before);
});

test("a Nexus claim between offer and confirm: the release refuses and owner.json is unchanged", () => {
  reset();
  nexusOwner(3);
  heartbeat(2 * DAY);
  const offer = offerOf();
  assert.ok(offer);
  const claimed = nexusOwner(4);
  const r = S.releaseNexusClaim({ confirm: true, offer }, deps());
  assert.equal(r.released, false);
  assert.equal(r.code, "changed");
  assert.equal(fs.readFileSync(OWNER, "utf8"), claimed);
});

test("finding 1: the release re-checks the daemon pid under the daemon's own pid lock, after the replace and owner locks", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  fs.writeFileSync(PID, "77\n");
  const seen: Record<string, boolean> = {};
  const offer2 = offerOf(deps({ alive: false }));
  const r2 = S.releaseNexusClaim(
    { confirm: true, offer: offer2 },
    {
      ...deps(),
      runsDeps: {
        ...runs(),
        pidAlive: () => {
          for (const l of ["replace.lock", "owner.json.lock", "daemon.pid.lock"]) seen[l] = fs.existsSync(path.join(ROOT, l));
          return false;
        },
      },
    },
  );
  assert.equal(r2.released, true, r2.message);
  assert.deepEqual(seen, { "replace.lock": true, "owner.json.lock": true, "daemon.pid.lock": true });
});

test("finding 1: a Nexus daemon that took the pid file just before the locks makes the release refuse", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  const offer = offerOf();
  fs.writeFileSync(PID, "88\n");
  const r = S.releaseNexusClaim({ confirm: true, offer }, deps({ alive: true }));
  assert.equal(r.released, false);
  assert.equal(r.code, "running");
  assert.equal(fs.readFileSync(OWNER, "utf8"), before);
});

test("finding 2: a lock taken over while the release held it: no write, and the successor's lock stays", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  const offer = offerOf();
  const lockDir = path.join(ROOT, "owner.json.lock");
  const r = S.releaseNexusClaim(
    { confirm: true, offer },
    {
      ...deps(),
      runsDeps: {
        ...runs(),
        pidAlive: () => false,
        now: () => {
          // While the release holds it, a stale-lock breaker removes this lock and a successor takes it.
          if (fs.existsSync(lockDir)) {
            fs.rmSync(lockDir, { recursive: true, force: true });
            fs.mkdirSync(lockDir);
          }
          return NOW;
        },
      },
    },
  );
  assert.equal(r.released, false);
  assert.equal(r.code, "locked");
  assert.equal(fs.readFileSync(OWNER, "utf8"), before, "nothing written");
  assert.equal(fs.existsSync(lockDir), true, "the successor's lock was not removed");
  fs.rmSync(lockDir, { recursive: true, force: true });
});

test("finding 2: the registration probes run before any lock is taken", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  const offer = offerOf();
  let lockedDuringProbe: boolean | null = null;
  const r = S.releaseNexusClaim(
    { confirm: true, offer },
    { ...deps(), runsDeps: { ...runs(), registrations: () => ((lockedDuringProbe = fs.existsSync(path.join(ROOT, "owner.json.lock"))), []) } },
  );
  assert.equal(r.released, true, r.message);
  assert.equal(lockedDuringProbe, false);
});

test("finding 3: a replace that holds replace.lock, or published replace.json, makes the release refuse", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  const offer = offerOf();
  fs.writeFileSync(REPLACE_LOCK, `${process.pid}\n`);
  const r = S.releaseNexusClaim({ confirm: true, offer }, deps());
  assert.equal(r.released, false);
  assert.equal(r.code, "replace");
  assert.equal(fs.readFileSync(REPLACE_LOCK, "utf8"), `${process.pid}\n`, "the replace's lock is left alone");
  fs.rmSync(REPLACE_LOCK);
  fs.writeFileSync(INTENT, JSON.stringify({ v: 1, from: SELF.npm, to: OTHER.npm, done: [] }));
  assert.equal(S.releaseNexusClaim({ confirm: true, offer }, deps()).code, "replace");
  assert.equal(fs.readFileSync(OWNER, "utf8"), before);
});

test("a pending replace always keeps the fence and is never released", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  fs.writeFileSync(INTENT, JSON.stringify({ v: 1, from: SELF.npm, to: OTHER.npm, done: [] }));
  assert.notEqual(S.serviceReturnStatus(deps()).state, "fenced-stale");
  const r = S.releaseNexusClaim({ confirm: true, offer: W.ownerToken(ROOT) }, deps());
  assert.equal(r.released, false);
  assert.match(r.message, /replace/);
  assert.equal(fs.readFileSync(OWNER, "utf8"), before);
});

test("the Nexus CLI found again keeps the fence", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  assert.notEqual(S.serviceReturnStatus(deps({ nexus: true })).state, "fenced-stale");
  assert.equal(S.releaseNexusClaim({ confirm: true, offer: W.ownerToken(ROOT) }, deps({ nexus: true })).code, "cli-found");
});

test("the setting off: no offer; `release` still explains with its token, and the typed release works", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  P.setServiceReturnOffer(false);
  const s = S.serviceReturnStatus(deps());
  assert.equal(s.state, "none");
  assert.equal(s.release, null);
  const dry = S.releaseNexusClaim({ confirm: false, offer: null }, deps());
  const token = /--offer (\S+)/.exec(dry.message)?.[1] ?? null;
  assert.ok(token);
  assert.equal(S.releaseNexusClaim({ confirm: true, offer: token }, deps()).released, true);
  P.setServiceReturnOffer(true);
});

test("`service return status --json` carries the state; the text names the full command with its token; refusals carry a code", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  const json = JSON.parse(capture(() => S.cmdServiceReturn("status", true, deps())).at(-1)!);
  assert.deepEqual(Object.keys(json).sort(), ["due", "enabled", "fenced", "release", "since", "state"]);
  assert.equal(json.state, "fenced-stale");
  const text = capture(() => S.cmdServiceReturn("status", false, deps())).join("\n");
  assert.ok(text.includes(`agent-switch service return release --confirm --offer ${json.release}`), text);

  const prior = process.exitCode;
  const dry = capture(() => S.cmdServiceReturn("release", false, deps())).join("\n");
  assert.match(dry, /Nothing was changed/);
  assert.equal(JSON.parse(fs.readFileSync(OWNER, "utf8")).product, OTHER.npm);

  const out = capture(() => S.cmdServiceReturn("release", true, deps(), { confirm: true, offer: json.release }));
  assert.deepEqual(JSON.parse(out.at(-1)!), { released: true, code: null, message: JSON.parse(out.at(-1)!).message });
  assert.equal(JSON.parse(fs.readFileSync(OWNER, "utf8")).product, SELF.npm);

  nexusOwner();
  heartbeat(1_000);
  const refusedJson = JSON.parse(capture(() => S.cmdServiceReturn("release", true, deps(), { confirm: true, offer: W.ownerToken(ROOT) })).at(-1)!);
  assert.equal(refusedJson.released, false);
  assert.equal(refusedJson.code, "heartbeat");
  const refused = capture(() => S.cmdServiceReturn("release", false, deps(), { confirm: true, offer: W.ownerToken(ROOT) })).join("\n");
  assert.match(refused, /Nothing was changed/);
  assert.equal(process.exitCode, 1);
  process.exitCode = prior;
  reset();
});

test("finding 8: a Windows rename refused for a moment is retried; a final failure leaves no temp file", () => {
  reset();
  let n = 0;
  const flaky = (from: string, to: string) => {
    if (++n < 3) throw Object.assign(new Error("busy"), { code: "EPERM" });
    fs.renameSync(from, to);
  };
  W.writeOwnerRecord(ROOT, { v: 1, product: SELF.npm, generation: 9 }, { renameSync: flaky, platform: "win32", wait: () => {} });
  assert.equal(JSON.parse(fs.readFileSync(OWNER, "utf8")).generation, 9);
  assert.equal(n, 3);
  const never = () => {
    throw Object.assign(new Error("locked"), { code: "EBUSY" });
  };
  assert.throws(() => W.writeOwnerRecord(ROOT, { v: 1, product: SELF.npm, generation: 10 }, { renameSync: never, platform: "win32", wait: () => {} }), /locked/);
  assert.deepEqual(fs.readdirSync(ROOT).filter((f) => f.startsWith("owner.json.") && f.endsWith(".tmp")), [], "no temp file left");
  assert.equal(JSON.parse(fs.readFileSync(OWNER, "utf8")).generation, 9);
  reset();
});

// ---------- second review: the release fails closed and never takes a lock over ----------

test("A: with the bridge off (`AGENT_SWITCH_BRIDGE=off`) the CLI search still runs for the status and the release", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  // A Nexus CLI on PATH, in both layouts (a link on POSIX, a shim beside node_modules on Windows).
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-nexus-bin-"));
  const pkg = path.join(bin, "node_modules", "@event4u", "agent-nexus");
  fs.mkdirSync(path.join(pkg, "dist"), { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: OTHER.npm }));
  fs.writeFileSync(path.join(pkg, "dist", "index.js"), "");
  if (process.platform === "win32") fs.writeFileSync(path.join(bin, "agent-nexus.cmd"), "");
  else fs.symlinkSync(path.join(pkg, "dist", "index.js"), path.join(bin, "agent-nexus"));
  const saved = { PATH: process.env.PATH, bridge: process.env.AGENT_SWITCH_BRIDGE };
  process.env.PATH = bin;
  process.env.AGENT_SWITCH_BRIDGE = "off";
  try {
    const d = { owner: () => "none", nexusFound: () => false, nexusRuns: () => S.nexusStillRuns(runs()), runsDeps: runs() };
    assert.notEqual(S.serviceReturnStatus(d).state, "fenced-stale", "the status found the CLI");
    const r = S.releaseNexusClaim({ confirm: true, offer: W.ownerToken(ROOT) }, d);
    assert.equal(r.released, false);
    assert.equal(r.code, "cli-found");
    assert.equal(fs.readFileSync(OWNER, "utf8"), before);
  } finally {
    process.env.PATH = saved.PATH;
    if (saved.bridge === undefined) delete process.env.AGENT_SWITCH_BRIDGE;
    else process.env.AGENT_SWITCH_BRIDGE = saved.bridge;
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

for (const lock of ["owner.json.lock", "daemon.pid.lock"]) {
  test(`B: an existing ${lock}, also an old one, is refused at once and left alone`, () => {
    reset();
    const before = nexusOwner();
    heartbeat(2 * DAY);
    const offer = offerOf();
    const dir = path.join(ROOT, lock);
    fs.mkdirSync(dir);
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(dir, old, old);
    const started = Date.now();
    const r = S.releaseNexusClaim({ confirm: true, offer }, deps());
    assert.ok(Date.now() - started < 1_000, "no wait, no retry loop");
    assert.equal(r.released, false);
    assert.equal(r.code, "locked");
    assert.equal(fs.existsSync(dir), true, "a stale lock is not taken over");
    assert.equal(fs.existsSync(path.join(ROOT, "replace.lock")), false, "the locks it did take are gone");
    assert.equal(fs.readFileSync(OWNER, "utf8"), before);
    fs.rmSync(dir, { recursive: true, force: true });
  });
}

test("B: a replace.lock left by a dead process is not taken over either", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  const offer = offerOf();
  fs.writeFileSync(REPLACE_LOCK, "999999999\n");
  const r = S.releaseNexusClaim({ confirm: true, offer }, deps());
  assert.equal(r.code, "replace");
  assert.equal(fs.readFileSync(REPLACE_LOCK, "utf8"), "999999999\n");
});

test("C: a service-manager probe that times out, fails or answers unexpectedly counts as registered (unknown)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-reg-home-"));
  const sys = (platform: NodeJS.Platform, answer: { status: number | null; out: string }) => ({ platform, home, env: {}, uid: 501, run: () => answer });
  for (const [platform, answer, absent] of [
    ["darwin", { status: 113, out: "Could not find service" }, true],
    ["darwin", { status: null, out: "" }, false],
    ["darwin", { status: 5, out: "Input/output error" }, false],
    ["win32", { status: 1, out: "ERROR: The system cannot find the file specified." }, true],
    ["win32", { status: 1, out: "ERROR: Access is denied." }, false],
    ["win32", { status: null, out: "" }, false],
  ] as const) {
    const regs = S.nexusRegistrations(sys(platform, answer));
    if (absent) assert.deepEqual(regs, [], `${platform} ${answer.status}: a clean not-found`);
    else assert.deepEqual(regs.map((r) => r.script), [null], `${platform} ${String(answer.status)} ${answer.out}: unknown keeps the fence`);
  }
  // A plist that cannot be read (a folder in its place) is unknown, not absent.
  fs.mkdirSync(path.join(home, "Library", "LaunchAgents", `${OTHER.label}.plist`), { recursive: true });
  assert.deepEqual(S.nexusRegistrations(sys("darwin", { status: 113, out: "" })).map((r) => r.script), [null]);
  fs.rmSync(home, { recursive: true, force: true });
});

test("D: under the locks the CLI search and the file registrations run again", () => {
  for (const what of ["cli", "file"] as const) {
    reset();
    const before = nexusOwner();
    heartbeat(2 * DAY);
    const offer = offerOf();
    const underLock = () => fs.existsSync(path.join(ROOT, "owner.json.lock"));
    const d = {
      ...deps(),
      nexusCli: () => what === "cli" && underLock(),
      runsDeps: { ...runs(), fileRegistrations: () => (what === "file" && underLock() ? [{ where: "plist", script: LIVE_SCRIPT }] : []) },
    };
    const r = S.releaseNexusClaim({ confirm: true, offer }, d);
    assert.equal(r.released, false, what);
    assert.equal(r.code, what === "cli" ? "cli-found" : "registered");
    assert.equal(fs.readFileSync(OWNER, "utf8"), before);
  }
});

test("E: the logon task's XML is decoded; a quoted path with spaces is found; no path means unknown", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-win-xml-"));
  const script = path.join(dir, "Program Files", "Nexus", "dist", "index.js");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, "");
  const sys = (out: string) => ({ platform: "win32" as const, home: dir, env: {}, uid: null, run: () => ({ status: 0, out }) });
  const xml = `<?xml version="1.0" encoding="UTF-16"?><Task><Actions><Exec><Command>C:\\Program Files\\nodejs\\node.exe</Command><Arguments>&quot;${script}&quot; service run</Arguments></Exec></Actions></Task>`;
  assert.deepEqual(S.nexusRegistrations(sys(xml)).map((r) => r.script), [script]);
  const numeric = xml.replace(/&quot;/g, "&#34;");
  assert.deepEqual(S.nexusRegistrations(sys(numeric)).map((r) => r.script), [script], "numeric entities");
  assert.deepEqual(S.nexusRegistrations(sys("<Task><Exec><Command>C:\\x\\agent-nexus.exe</Command></Exec></Task>")).map((r) => r.script), [null], "no script: unknown");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("F: a present replace.lock makes the status plain `fenced`, never `fenced-stale`", () => {
  reset();
  nexusOwner();
  heartbeat(2 * DAY);
  fs.writeFileSync(RECORD, JSON.stringify({ at: "2026-12-01T10:00:00.000Z", platform: "darwin" }));
  fs.writeFileSync(REPLACE_LOCK, `${process.pid}\n`);
  const s = S.serviceReturnStatus(deps());
  assert.equal(s.state, "fenced");
  assert.equal(s.release, null);
  reset();
});

test("G: an identical-bytes rewrite in the same millisecond still changes the offer token", () => {
  reset();
  const text = nexusOwner();
  const at = new Date(NOW - DAY);
  fs.utimesSync(OWNER, at, at);
  const before = W.ownerToken(ROOT);
  const tmp = `${OWNER}.g.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, OWNER);
  fs.utimesSync(OWNER, at, at);
  assert.equal(fs.statSync(OWNER).mtimeMs, at.getTime(), "the same bytes and the same modification time");
  assert.notEqual(W.ownerToken(ROOT), before);
});

test("H: a pid that comes alive only by the locked re-check makes the release refuse", () => {
  reset();
  const before = nexusOwner();
  heartbeat(2 * DAY);
  fs.writeFileSync(PID, "4343\n");
  const offer = offerOf();
  let calls = 0;
  const r = S.releaseNexusClaim({ confirm: true, offer }, { ...deps(), runsDeps: { ...runs(), pidAlive: () => ++calls > 1 } });
  assert.equal(r.released, false);
  assert.equal(r.code, "running");
  assert.ok(calls >= 2);
  assert.equal(fs.readFileSync(OWNER, "utf8"), before);
});

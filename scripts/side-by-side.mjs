#!/usr/bin/env node
// Agent Switch and Agent Nexus installed side by side on a fresh GitHub-hosted
// runner: both installed globally from their tarballs in each order, with fake
// data, every check named so a failure names what broke.
//
//   node scripts/side-by-side.mjs pack --out DIR
//   node scripts/side-by-side.mjs run --scenario switch-first|nexus-first|old-switch --packs DIR
//   node scripts/side-by-side.mjs plan [--platform linux|darwin|win32]
//
// `run` installs globally and registers services, so it refuses anywhere but a
// GitHub-hosted runner. It uses the runner account's own HOME, which the runner
// throws away after the job, after checking it holds no agent data: launchd,
// systemd and Task Scheduler start a daemon with that account's HOME, so a
// separate fake HOME would leave the service under test reading another folder.
// Decisions that need no install live in side-by-side-checks.mjs.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import {
  OLD_SWITCH,
  PRODUCTS,
  SCENARIOS,
  TRACER_SOURCE,
  answeredBy,
  bridgeStatus,
  childEnv,
  diffData,
  doctorActiveCli,
  doctorShellNote,
  exitCode,
  homeLeftovers,
  plan,
  productOfCommandLine,
  redact,
  registration,
  renderProtocol,
  runnerRefusal,
  seedState,
  serviceManager,
  snapshotData,
  timing,
  tracedScripts,
  updateRefusal,
} from "./side-by-side-checks.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const platform = process.platform;
const win = platform === "win32";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function flag(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
}

// ---------- pack ----------

function pack(out) {
  fs.mkdirSync(out, { recursive: true });
  for (const m of ["agent-switch", "agent-nexus"]) {
    const r = spawnSync("npm", ["pack", "--pack-destination", path.resolve(out)], { cwd: path.join(ROOT, "apps", m), stdio: "inherit", shell: win });
    if (r.status !== 0) process.exit(r.status ?? 1);
  }
  console.log(fs.readdirSync(out).join("\n"));
}

// ---------- run ----------

class Run {
  constructor(scenario, packs) {
    this.scenario = scenario;
    this.planned = plan(scenario, platform);
    this.results = new Map();
    this.steps = [];
    this.observations = [];
    this.home = os.homedir();
    this.temp = process.env.RUNNER_TEMP;
    this.workspace = process.env.GITHUB_WORKSPACE ?? ROOT;
    this.work = path.join(this.temp, "side-by-side");
    this.out = path.join(this.work, "protocol");
    fs.mkdirSync(this.out, { recursive: true });
    this.state = path.join(this.home, ".agent-switch");
    this.env = childEnv(process.env);
    this.manager = { available: false, why: "not probed yet" };
    this.tracer = path.join(this.work, "trace.cjs");
    fs.writeFileSync(this.tracer, TRACER_SOURCE);
    const tgz = fs.readdirSync(packs).filter((f) => f.endsWith(".tgz"));
    const pick = (prefix) => {
      const f = tgz.find((x) => x.startsWith(prefix));
      if (!f) throw new Error(`no ${prefix}*.tgz in ${packs}: ${tgz.join(", ")}`);
      return path.resolve(packs, f);
    };
    this.tgz = { switch: pick("event4u-agent-switch-"), nexus: pick("event4u-agent-nexus-") };
  }

  // --- recording ---

  result(id, status, text) {
    if (!this.planned.some((p) => p.id === id)) throw new Error(`unplanned check ${id}`);
    this.results.set(id, status === "skip" ? { status, why: text } : { status, detail: text });
    const name = this.planned.find((p) => p.id === id).name;
    console.log(`[${status}] ${name}${text ? ` — ${text}` : ""}`);
  }
  check(id, ok, detail) {
    this.result(id, ok ? "pass" : "fail", detail);
  }
  /** A check that needs a service manager: skipped, with the reason, where the runner has none. */
  serviceCheck(id, fn) {
    if (!this.manager.available) return this.result(id, "skip", this.manager.why);
    return fn();
  }
  observe(text) {
    this.observations.push(text);
    console.log(`[observed] ${text}`);
  }

  /** One command, recorded for the protocol. Global commands go through the shell on Windows (npm's .cmd shims). */
  sh(label, cmd, args = [], opts = {}) {
    const shell = opts.shell ?? (win && opts.direct !== true);
    const quote = (a) => (/[\s"&|<>^]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
    const line = [cmd, ...args].map(quote).join(" ");
    const started = Date.now();
    const r = shell
      ? spawnSync(line, { shell: true, encoding: "utf8", env: { ...this.env, ...opts.env }, cwd: opts.cwd, input: opts.input, timeout: opts.timeout ?? 300_000 })
      : spawnSync(cmd, args, { encoding: "utf8", env: { ...this.env, ...opts.env }, cwd: opts.cwd, input: opts.input, timeout: opts.timeout ?? 300_000 });
    const step = { label, cmd: line + (opts.input ? `  <<< ${opts.input}` : ""), status: r.status, ms: Date.now() - started, out: r.stdout ?? "", err: (r.stderr ?? "") + (r.error ? `\n${r.error.message}` : "") };
    this.steps.push(step);
    return { status: r.status, stdout: step.out, stderr: step.err, out: `${step.out}\n${step.err}` };
  }

  /** A command with the tracer loaded into every Node process it starts. */
  traced(label, cmd, args = [], opts = {}) {
    const trace = path.join(this.work, `trace-${this.steps.length}.jsonl`);
    // NODE_OPTIONS reads a backslash inside quotes as an escape; Node takes forward slashes on Windows too.
    const slashed = this.tracer.split(path.sep).join("/");
    const require_ = /\s/.test(slashed) ? `"${slashed}"` : slashed;
    const r = this.sh(label, cmd, args, { ...opts, env: { ...opts.env, NODE_OPTIONS: `--require ${require_}`, SBS_TRACE: trace } });
    const scripts = fs.existsSync(trace) ? tracedScripts(fs.readFileSync(trace, "utf8")) : [];
    this.steps[this.steps.length - 1].out += `\n[trace] node scripts started: ${scripts.join(" -> ") || "none"}`;
    return { ...r, by: answeredBy(scripts) };
  }

  // --- the machine ---

  npmInstall(spec) {
    return this.sh(`npm install -g ${path.basename(spec)}`, "npm", ["install", "-g", spec]);
  }
  npmUninstall(pkg) {
    return this.sh(`npm uninstall -g ${pkg}`, "npm", ["uninstall", "-g", pkg]);
  }
  globalRoot() {
    return this.sh("npm root -g", "npm", ["root", "-g"]).stdout.trim();
  }
  commandGone(bin) {
    return win ? this.sh(`where ${bin}`, "where", [bin]).status !== 0 : this.sh(`command -v ${bin}`, "sh", ["-c", `command -v ${bin}`]).status !== 0;
  }

  probeManager() {
    if (platform === "linux") {
      // A runner has systemd, but no user instance until the account lingers.
      const user = os.userInfo();
      this.sh("let the runner account keep a systemd user instance", "sudo", ["-n", "loginctl", "enable-linger", user.username]);
      const runtime = `/run/user/${user.uid}`;
      for (let i = 0; i < 30 && !fs.existsSync(path.join(runtime, "bus")); i++) spawnSync("sleep", ["1"]);
      Object.assign(this.env, { XDG_RUNTIME_DIR: runtime, DBUS_SESSION_BUS_ADDRESS: `unix:path=${runtime}/bus` });
      this.manager = serviceManager("linux", this.sh("systemd user instance", "systemctl", ["--user", "is-system-running"]));
    } else if (platform === "darwin") {
      this.manager = serviceManager("darwin", this.sh("launchd GUI domain", "launchctl", ["print", `gui/${os.userInfo().uid}`]));
    } else if (win) {
      this.manager = serviceManager("win32", this.sh("Task Scheduler", "schtasks", ["/query", "/fo", "CSV", "/nh"]));
    }
    console.log(this.manager.available ? `service manager: ${this.manager.name}` : `service manager: none — ${this.manager.why}`);
  }

  registration(product) {
    if (platform === "darwin") {
      const file = fs.existsSync(path.join(this.home, "Library", "LaunchAgents", `${product.label}.plist`));
      return registration(platform, product, { file, query: this.sh(`launchd: ${product.label}`, "launchctl", ["list"]) });
    }
    if (platform === "linux") {
      const file = fs.existsSync(path.join(this.home, ".config", "systemd", "user", product.unit));
      return registration(platform, product, { file, query: this.sh(`systemd: ${product.unit}`, "systemctl", ["--user", "is-enabled", product.unit]) });
    }
    return registration(platform, product, { file: false, query: this.sh(`task: ${product.label}`, "schtasks", ["/query", "/tn", product.label, "/v", "/fo", "LIST"]) });
  }

  /** A logon task does not start before a logon; a runner never logs on again. */
  startTask(product) {
    if (win && this.manager.available) this.sh(`start the logon task ${product.label}`, "schtasks", ["/run", "/tn", product.label]);
  }

  /** The daemon holding the shared pid file: its pid and product, or null. */
  daemon() {
    let pid;
    try {
      pid = Number(fs.readFileSync(path.join(this.state, "daemon.pid"), "utf8").trim());
    } catch {
      return null;
    }
    if (!pid) return null;
    try {
      process.kill(pid, 0);
    } catch (e) {
      if (e.code !== "EPERM") return null;
    }
    const cmdline = win
      ? spawnSync("powershell", ["-NoProfile", "-Command", `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`], { encoding: "utf8" }).stdout
      : spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" }).stdout;
    return { pid, product: productOfCommandLine(cmdline) };
  }

  async until(what, fn, ms) {
    const started = Date.now();
    let last;
    while (Date.now() - started < ms) {
      last = fn();
      if (last) break;
      await sleep(1000);
    }
    this.steps.push({ label: `wait: ${what}`, cmd: `(poll every 1 s for up to ${ms / 1000} s)`, status: last ? 0 : 1, ms: Date.now() - started, out: last ? `reached: ${JSON.stringify(last)}` : "not reached", err: "" });
    return last ?? null;
  }
  daemonOf(bin) {
    const d = this.daemon();
    return d && d.product === bin ? d : null;
  }

  // --- shared parts ---

  setup() {
    this.sh("node", "node", ["--version"], { direct: true });
    this.sh("npm", "npm", ["--version"]);
    const left = homeLeftovers(this.home);
    this.check("setup", left.length === 0, left.length ? `found ${left.join(", ")}` : "no agent data, no product service in the runner's HOME");
    if (left.length) throw new Error("the runner's HOME is not fresh; stopped before changing anything");
    this.probeManager();
  }

  seed() {
    const base = path.join(this.work, "project");
    fs.mkdirSync(base, { recursive: true });
    this.project = fs.realpathSync(base);
    this.seeded = seedState(this.state, { project: this.project });
    this.before = snapshotData(this.state);
    this.steps.push({ label: "seed fake data", cmd: `seedState(${this.state})`, status: 0, ms: 0, out: JSON.stringify(this.before, null, 2), err: "" });
  }

  listed(stdout) {
    return ["work", "home", "side"].every((n) => new RegExp(`\\b${n}\\b`).test(stdout));
  }

  dataUnchanged(id) {
    const diff = diffData(this.before, snapshotData(this.state));
    this.check(id, diff.length === 0, diff.length ? `changed: ${diff.join(", ")}` : "profiles, pool, folder rule and usage history as seeded");
  }

  bridgeChecks() {
    const list = this.traced("agent-switch list (traced)", "agent-switch", ["list"]);
    this.check("bridge-list", list.status === 0 && this.listed(list.stdout) && list.by === "agent-nexus", `exit ${list.status}, answered by ${list.by ?? "nothing traced"}, seeded profiles ${this.listed(list.stdout) ? "listed" : "missing"}`);

    const expected = path.join(this.state, "claude", "work", "config");
    const dir = win
      ? this.traced("shell line: agent-switch dir --guard (traced)", "pwsh", ["-NoProfile", "-Command", "Set-Location -LiteralPath $env:SBS_PROJECT; agent-switch dir --guard"], { direct: true, env: { SBS_PROJECT: this.project } })
      : this.traced("shell line: agent-switch dir --guard (traced)", "sh", ["-c", 'cd "$SBS_PROJECT" && agent-switch dir --guard'], { env: { SBS_PROJECT: this.project } });
    const got = dir.stdout.trim().split(/\r?\n/).pop() ?? "";
    const sameDir = win ? got.toLowerCase() === expected.toLowerCase() : got === expected;
    this.check("bridge-dir", dir.status === 0 && sameDir && dir.by === "agent-nexus", `exit ${dir.status}, answered by ${dir.by ?? "nothing traced"}, printed ${redact(got, this)} (rule wants ~/.agent-switch/claude/work/config)`);

    const session = `sbs-${this.scenario}-${Date.now()}`;
    const hook = this.traced("Claude hook: agent-switch __hook-event (traced)", "agent-switch", ["__hook-event"], {
      input: JSON.stringify({ hook_event_name: "Stop", session_id: session, cwd: this.project }),
      env: { CLAUDE_CONFIG_DIR: expected },
    });
    let ring = "";
    try {
      ring = fs.readFileSync(path.join(this.state, "events", "claude-work.jsonl"), "utf8");
    } catch {
      /* not written */
    }
    this.check("bridge-hook", hook.status === 0 && ring.includes(session) && hook.by === "agent-nexus", `exit ${hook.status}, answered by ${hook.by ?? "nothing traced"}, event ${ring.includes(session) ? "stored in events/claude-work.jsonl" : "not stored"}`);

    const bars = this.sh("Nexus' info bar: agent-nexus beside-switch --json", "agent-nexus", ["beside-switch", "--json"]);
    let beside = null;
    try {
      beside = JSON.parse(bars.stdout);
    } catch {
      /* no JSON */
    }
    const bridge = bridgeStatus(this.sh("Switch's info bar: agent-switch nexus-bridge --json", "agent-switch", ["nexus-bridge", "--json"]).stdout);
    this.check("info-bars", !!beside?.installed && !!beside?.bridged && bridge?.active === true, `beside-switch ${JSON.stringify(beside)}, nexus-bridge ${JSON.stringify(bridge)}; the windows themselves are not drawn on a runner`);
  }

  /** What `<state>/active-cli` names: the file's line and the product it belongs to. */
  activeCli() {
    let line = null;
    try {
      line = fs.readFileSync(path.join(this.state, "active-cli"), "utf8").trim() || null;
    } catch {
      /* never written */
    }
    return { line, product: productOfCommandLine(line) };
  }
  observeActiveCli(when) {
    const a = this.activeCli();
    this.observe(`active-cli ${when}: ${a.line ? `${redact(a.line, this)} (${a.product ?? "neither product"})` : "not written"}`);
    return a;
  }

  /** Wall time of one command run `n` times in the seeded project, after warm-ups; nothing recorded per run. */
  time(bin, args, n = 10, warm = 3) {
    const line = [bin, ...args].join(" ");
    const samples = [];
    let failed = 0;
    for (let i = 0; i < warm + n; i++) {
      const t = process.hrtime.bigint();
      const r = spawnSync(line, { shell: true, encoding: "utf8", env: this.env, cwd: this.project, timeout: 60_000 });
      if (r.status !== 0) failed++;
      if (i >= warm) samples.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    const t = { ...timing(samples), failed };
    this.steps.push({ label: `timing: ${line}`, cmd: `${line}  (${warm} warm-ups, then ${n} timed runs, cwd = the seeded project)`, status: failed ? 1 : 0, ms: Math.round(samples.reduce((a, b) => a + b, 0)), out: `mean ${t.mean} ms, median ${t.median} ms, failed runs ${failed}, samples ${samples.map((x) => Math.round(x)).join(" ")}`, err: "" });
    return t;
  }

  /** nexus-beside-switch 5.1: the record the shell wrapper reads, on a real global install. */
  activeCliChecks() {
    const before = this.observeActiveCli("after Nexus was installed and its service set up (no app started)");
    const doctor = doctorActiveCli(this.sh("agent-nexus doctor --json (active-cli)", "agent-nexus", ["doctor", "--json"]).stdout);
    const namesSwitch = before.product === "agent-switch";
    this.check("active-cli-doctor", !!doctor && (doctor.status === "warn") === namesSwitch, `active-cli names ${before.product ?? "nothing known"}; doctor's active-cli check ${doctor ? `${doctor.status}: ${doctor.title}` : "missing"}`);

    const bridged = this.time("agent-switch", ["dir", "--guard"]);
    const direct = this.time("agent-nexus", ["dir", "--guard"]);
    this.observe(`hot path on this runner: agent-switch dir --guard (passed on to Nexus) mean ${bridged.mean} ms / median ${bridged.median} ms; agent-nexus dir --guard mean ${direct.mean} ms / median ${direct.median} ms; n=${direct.n} each after 3 warm-ups; failed runs ${bridged.failed} / ${direct.failed}`);

    this.sh("agent-nexus active-cli-repair on", "agent-nexus", ["active-cli-repair", "on"]);
    const passed = this.sh("a command passed on by Switch: agent-switch dir --guard", "agent-switch", ["dir", "--guard"], { cwd: this.project });
    const after = this.observeActiveCli("after one command passed on with active-cli-repair on");
    this.check("active-cli-repair", passed.status === 0 && namesSwitch && after.product === "agent-nexus", `command exit ${passed.status}; before ${before.product ?? "nothing known"}, after ${after.product ?? "nothing known"}`);
    this.sh("agent-nexus active-cli-repair off (back to the default)", "agent-nexus", ["active-cli-repair", "off"]);
  }

  // --- scenarios ---

  async switchFirst() {
    const SW = PRODUCTS.switch;
    const NX = PRODUCTS.nexus;
    this.npmInstall(this.tgz.switch);
    this.sh("agent-switch version", "agent-switch", ["version"]);
    this.seed();
    const list = this.sh("agent-switch list", "agent-switch", ["list"]);
    this.check("seeded", list.status === 0 && this.listed(list.stdout), `exit ${list.status}`);
    this.sh("Switch writes its shell line: agent-switch shellenv install", "agent-switch", ["shellenv", "install"]);
    // What Switch's app runs at every start; it writes active-cli (5.1).
    this.sh("what Switch's app runs at start: agent-switch activate --auto --json", "agent-switch", ["activate", "--auto", "--json"]);
    this.observeActiveCli("after Switch's activate --auto");

    let switchDaemon = null;
    if (this.manager.available) {
      this.sh("agent-switch service install", "agent-switch", ["service", "install"]);
      this.startTask(SW);
      switchDaemon = await this.until("Switch's daemon runs", () => this.daemonOf(SW.bin), 30_000);
      const reg = this.registration(SW);
      this.check("switch-registered", reg.registered && !!switchDaemon, `${reg.detail}; daemon ${switchDaemon ? `pid ${switchDaemon.pid}` : "not running"}`);
    } else {
      this.result("switch-registered", "skip", this.manager.why);
      this.sh("agent-switch service start (no service manager)", "agent-switch", ["service", "start"]);
      switchDaemon = await this.until("Switch's daemon runs", () => this.daemonOf(SW.bin), 30_000);
    }

    this.npmInstall(this.tgz.nexus);
    this.sh("agent-nexus version", "agent-nexus", ["version"]);
    // Started at once, while Switch's daemon still holds the lock (1.6 on Windows).
    const switchRanAtNexusStart = !!switchDaemon && !!this.daemonOf(SW.bin);
    if (this.manager.available) {
      this.sh("agent-nexus service install", "agent-nexus", ["service", "install"]);
      this.startTask(NX);
    } else {
      this.sh("agent-nexus service start (no service manager)", "agent-nexus", ["service", "start"]);
    }
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return e.code === "EPERM";
      }
    };
    // A daemon that never ran cannot step down: that is a failure, never a pass.
    const steppedDown = switchDaemon ? await this.until("Switch's daemon steps down", () => (!alive(switchDaemon.pid) ? { at: Date.now() } : null), 60_000) : null;
    const downText = !switchDaemon ? "never ran, so it could not step down" : steppedDown ? "stepped down" : `pid ${switchDaemon.pid} still running`;
    this.serviceCheck("switch-gone", () => {
      const reg = this.registration(SW);
      this.check("switch-gone", !reg.registered && !!steppedDown, `${reg.detail}; daemon ${downText}`);
    });
    if (!this.manager.available) this.observe(`Switch's daemon without a service manager: ${downText}`);

    const nexusDaemon = await this.until("Nexus' daemon runs", () => this.daemonOf(NX.bin), 90_000);
    this.serviceCheck("nexus-runs", () => {
      const reg = this.registration(NX);
      this.check("nexus-runs", reg.registered && !!nexusDaemon, `${reg.detail}; daemon ${nexusDaemon ? `pid ${nexusDaemon.pid}` : "not running"}`);
    });
    if (win) {
      this.serviceCheck("handover", () => {
        const after = nexusDaemon && steppedDown ? Math.round((Date.now() - steppedDown.at) / 1000) : null;
        this.check("handover", switchRanAtNexusStart && !!nexusDaemon && after !== null && after <= 60, `Switch's daemon ${switchRanAtNexusStart ? "ran" : "did not run"} when Nexus' task started; Nexus' daemon ${nexusDaemon ? `ran ${after} s after the step-down (seen)` : "never ran"}`);
      });
    }

    this.bridgeChecks();
    this.dataUnchanged("data");
    this.activeCliChecks();

    // 1.4
    const before = this.daemon();
    this.npmUninstall(SW.npm);
    const gone = this.commandGone(SW.bin);
    this.check("switch-removed", gone, gone ? "agent-switch is no longer on PATH" : "agent-switch is still on PATH");
    await sleep(20_000); // longer than one step-down poll, so a stray restart would show
    this.serviceCheck("nexus-untouched", () => {
      const now = this.daemon();
      const reg = this.registration(NX);
      this.check("nexus-untouched", reg.registered && !!before && now?.pid === before.pid && now?.product === NX.bin, `${reg.detail}; daemon before pid ${before?.pid}, now ${now ? `pid ${now.pid} (${now.product})` : "not running"}`);
    });
    const nlist = this.sh("agent-nexus list", "agent-nexus", ["list"]);
    this.check("nexus-lists", nlist.status === 0 && this.listed(nlist.stdout), `exit ${nlist.status}`);
    const doctor = doctorShellNote(this.sh("agent-nexus doctor --json", "agent-nexus", ["doctor", "--json"]).stdout);
    this.check("doctor", doctor.ok, doctor.detail);
  }

  async nexusFirst() {
    const SW = PRODUCTS.switch;
    const NX = PRODUCTS.nexus;
    this.npmInstall(this.tgz.nexus);
    this.sh("agent-nexus version", "agent-nexus", ["version"]);
    this.seed();
    const list = this.sh("agent-nexus list", "agent-nexus", ["list"]);
    this.check("seeded", list.status === 0 && this.listed(list.stdout), `exit ${list.status}`);

    let nexusDaemon = null;
    if (this.manager.available) {
      this.sh("agent-nexus service install", "agent-nexus", ["service", "install"]);
      this.startTask(NX);
      nexusDaemon = await this.until("Nexus' daemon runs", () => this.daemonOf(NX.bin), 60_000);
      const reg = this.registration(NX);
      this.check("nexus-registered", reg.registered && !!nexusDaemon, `${reg.detail}; daemon ${nexusDaemon ? `pid ${nexusDaemon.pid}` : "not running"}`);
    } else {
      this.result("nexus-registered", "skip", this.manager.why);
      this.sh("agent-nexus service start (no service manager)", "agent-nexus", ["service", "start"]);
      nexusDaemon = await this.until("Nexus' daemon runs", () => this.daemonOf(NX.bin), 60_000);
    }

    this.npmInstall(this.tgz.switch);
    this.sh("agent-switch version", "agent-switch", ["version"]);
    this.sh("agent-switch service install (passed on to Nexus)", "agent-switch", ["service", "install"]);
    await sleep(20_000); // longer than one step-down poll
    this.serviceCheck("switch-never", () => {
      const reg = this.registration(SW);
      this.check("switch-never", !reg.registered, reg.detail);
    });
    this.serviceCheck("nexus-keeps", () => {
      const now = this.daemon();
      this.check("nexus-keeps", !!nexusDaemon && now?.pid === nexusDaemon.pid && now?.product === NX.bin, `daemon before pid ${nexusDaemon?.pid}, now ${now ? `pid ${now.pid} (${now.product})` : "not running"}`);
    });

    this.bridgeChecks();
    this.dataUnchanged("data");

    // 1.3
    this.npmUninstall(NX.npm);
    const left = this.daemon();
    this.observe(`right after npm uninstall of Nexus: its registration is ${this.registration(NX).detail}; the daemon holding the pid file is ${left ? `pid ${left.pid} (${left.product ?? "unknown"})` : "none"}`);
    // npm runs no script of Nexus' on uninstall: its daemon retires itself after a minute of its CLI file being gone.
    // The pid file can be released before the process ends: the original pid must be gone too.
    const pidAlive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return e.code === "EPERM";
      }
    };
    const retired = await this.until("Nexus' daemon retires", () => {
      if (left && pidAlive(left.pid)) return null;
      const d = this.daemon();
      return d && d.product !== SW.bin ? null : { daemon: d ? `pid ${d.pid} (${d.product})` : "none" };
    }, 150_000);
    this.serviceCheck("nexus-retired", () => {
      const reg = this.registration(NX);
      this.check("nexus-retired", !!retired && !reg.registered, `${reg.detail}; daemon ${retired ? `gone (now ${retired.daemon})` : `pid ${left?.pid} still running`}`);
    });
    const bridge = bridgeStatus(this.sh("agent-switch nexus-bridge --json", "agent-switch", ["nexus-bridge", "--json"]).stdout);
    const alone = this.traced("agent-switch list (traced)", "agent-switch", ["list"]);
    this.check("switch-alone", bridge?.active === false && alone.status === 0 && this.listed(alone.stdout) && alone.by === "agent-switch", `nexus-bridge ${JSON.stringify(bridge)}; list exit ${alone.status}, answered by ${alone.by ?? "nothing traced"}`);

    if (!this.manager.available) this.result("switch-service-back", "skip", this.manager.why);
    else {
      const since = Date.now();
      this.sh("agent-switch service install", "agent-switch", ["service", "install"]);
      this.startTask(SW);
      const back = await this.until("Switch's daemon runs and polls", () => {
        const d = this.daemonOf(SW.bin);
        let polled = null;
        try {
          polled = JSON.parse(fs.readFileSync(path.join(this.state, "daemon-state.json"), "utf8")).lastPoll;
        } catch {
          /* not yet */
        }
        return d && polled && Date.parse(polled) >= since - 1000 ? { ...d, polled } : null;
      }, 150_000);
      const reg = this.registration(SW);
      this.check("switch-service-back", reg.registered && !!back, `${reg.detail}; daemon ${back ? `pid ${back.pid}, last poll ${back.polled}` : "not running or not polling"}; real usage needs signed-in accounts, which the run never has`);
    }
    this.dataUnchanged("data-after");
  }

  async oldSwitch() {
    const NX = PRODUCTS.nexus;
    this.npmInstall(this.tgz.nexus);
    this.sh("agent-nexus version", "agent-nexus", ["version"]);
    this.seed();

    const old = this.npmInstall(`${PRODUCTS.switch.npm}@${OLD_SWITCH}`);
    const version = this.sh("agent-switch version", "agent-switch", ["version"]).stdout.trim();
    const bridgeFile = path.join(this.globalRoot(), "@event4u", "agent-switch", "dist", "nexus-bridge.js");
    const hasBridge = fs.existsSync(bridgeFile);
    this.check("old-installs", old.status === 0 && version.includes(OLD_SWITCH) && !hasBridge, `install exit ${old.status}; version ${version || "none"}; dist/nexus-bridge.js ${hasBridge ? "present — 1.5 needs another old version" : "absent"}`);

    const service = this.sh("agent-nexus service install", "agent-nexus", ["service", "install"]);
    this.check("refuse-service", updateRefusal(service), `exit ${service.status}`);
    const activate = this.sh("agent-nexus activate", "agent-nexus", ["activate"]);
    this.check("refuse-activate", updateRefusal(activate), `exit ${activate.status}`);

    // The update: @latest is still the old version until a Switch with the bridge is released (2.1).
    this.npmInstall(this.tgz.switch);
    const bridge = bridgeStatus(this.sh("agent-switch nexus-bridge --json", "agent-switch", ["nexus-bridge", "--json"]).stdout);
    const list = this.traced("agent-switch list (traced)", "agent-switch", ["list"]);
    this.check("bridge-after-update", bridge?.active === true && list.status === 0 && list.by === "agent-nexus", `nexus-bridge ${JSON.stringify(bridge)}; list exit ${list.status}, answered by ${list.by ?? "nothing traced"}`);

    if (this.manager.available) {
      const r = this.sh("agent-nexus service install", "agent-nexus", ["service", "install"]);
      this.startTask(NX);
      const d = await this.until("Nexus' daemon runs", () => this.daemonOf(NX.bin), 60_000);
      const reg = this.registration(NX);
      this.check("service-after-update", r.status === 0 && reg.registered && !!d, `exit ${r.status}; ${reg.detail}; daemon ${d ? `pid ${d.pid}` : "not running"}`);
    } else this.result("service-after-update", "skip", this.manager.why);
    this.dataUnchanged("data");
  }

  // --- protocol ---

  finish(error) {
    if (error) this.observe(`the run stopped early: ${error.message}`);
    const clean = (s) => redact(s, this);
    const md = renderProtocol({
      platform,
      scenario: this.scenario,
      planned: this.planned,
      results: this.results,
      manager: this.manager,
      observations: this.observations.map(clean),
      steps: this.steps.map((s) => ({ ...s, cmd: clean(s.cmd), out: clean(s.out), err: clean(s.err) })),
    });
    const name = `protocol-${this.scenario}-${platform}`;
    fs.writeFileSync(path.join(this.out, `${name}.md`), md);
    fs.writeFileSync(path.join(this.out, `${name}.json`), JSON.stringify({ platform, scenario: this.scenario, manager: this.manager, results: Object.fromEntries(this.results), observations: this.observations.map(clean) }, null, 2) + "\n");
    if (process.env.GITHUB_STEP_SUMMARY) {
      const LIMIT = 900_000; // GitHub takes up to 1 MiB per step
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md.length > LIMIT ? `${md.slice(0, LIMIT)}\n\n… cut; the whole protocol is in the artifact.\n` : md);
    }
    for (const p of this.planned) {
      const r = this.results.get(p.id);
      if (!r || r.status === "fail") console.log(`::error title=${p.name.replace(/[:,]/g, " ")}::${r ? clean(String(r.detail ?? "")) : "never ran"}`);
      else if (r.status === "skip") console.log(`::notice title=${p.name.replace(/[:,]/g, " ")}::skipped — ${r.why}`);
    }
    return exitCode(this.planned, this.results);
  }
}

async function run(scenario, packs) {
  const refusal = runnerRefusal(process.env);
  if (refusal) {
    console.error(refusal);
    return 2;
  }
  if (!SCENARIOS.includes(scenario)) {
    console.error(`--scenario must be one of ${SCENARIOS.join(", ")}`);
    return 2;
  }
  const r = new Run(scenario, packs);
  let error = null;
  try {
    r.setup();
    if (scenario === "switch-first") await r.switchFirst();
    else if (scenario === "nexus-first") await r.nexusFirst();
    else await r.oldSwitch();
  } catch (e) {
    error = e;
    console.error(e?.stack ?? e);
  }
  return r.finish(error);
}

const argv = process.argv.slice(2);
const sub = argv[0];
if (sub === "pack") pack(flag(argv, "--out") ?? "packs");
else if (sub === "run") process.exitCode = await run(flag(argv, "--scenario"), flag(argv, "--packs") ?? "packs");
else if (sub === "plan") {
  const p = flag(argv, "--platform") ?? platform;
  for (const s of SCENARIOS) for (const c of plan(s, p)) console.log(`${s}\t${c.service ? "service" : "       "}\t${c.name}`);
} else {
  console.error("usage: side-by-side.mjs pack --out DIR | run --scenario NAME --packs DIR | plan [--platform P]");
  process.exitCode = 2;
}

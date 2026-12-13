/**
 * Background-service control + per-OS installers.
 *
 * `service run` is the foreground loop (for debuggers and service managers);
 * `start/stop/status` manage a detached background process; `install/uninstall`
 * wire the OS's user-level autostart (launchd LaunchAgent, systemd --user unit,
 * Windows Task Scheduler logon task) and record every generated file in a
 * manifest so uninstall removes exactly what was installed.
 *
 * The per-OS file generators are pure (golden-tested). Registration is the only
 * OS-integration step.
 */

import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { ROOT, die } from "./profiles.js";
import { PIDFILE, readDaemonState, readPid, processAlive } from "./daemon.js";
import { daemonLog, guardProcessOutput, runDaemon } from "./daemon.js";
import { OTHER, SELF, findProduct, guardInstall } from "./other-product.js";
import { fenceRefusal } from "./ownership.js";

/** The launchd label and the Windows logon task of Agent Nexus (never Switch's). */
export const SERVICE_LABEL = "com.event4u.agent-nexus";
export const SYSTEMD_UNIT = "agent-nexus.service";
const LABEL = SERVICE_LABEL;
const LOG = path.join(ROOT, "daemon.log");
const MANIFEST = path.join(ROOT, "service-manifest.json");
const LOG_CAP_BYTES = 1_000_000; // 1 MB, single-generation rotation

/** The command a service manager runs: this node + this index.js + `service run`. */
function runInvocation(): { exec: string; args: string[] } {
  const index = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.js");
  return { exec: process.execPath, args: [index, "service", "run"] };
}

// ---------- per-OS service files (pure, golden-tested) ----------

export function launchdPlist(exec: string, args: string[], log: string, label = LABEL): string {
  const argv = [exec, ...args].map((a) => `    <string>${a}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key>
  <array>
${argv}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

export function systemdUnit(exec: string, args: string[]): string {
  return `[Unit]
Description=agent-nexus usage daemon
After=network-online.target

[Service]
Type=simple
ExecStart=${exec} ${args.join(" ")}
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
`;
}

/** Args for `schtasks /create` registering a logon-triggered task. */
export function schtasksCreateArgs(exec: string, args: string[], label = LABEL): string[] {
  const cmd = `"${exec}" ${args.map((a) => `"${a}"`).join(" ")}`;
  return ["/create", "/tn", label, "/tr", cmd, "/sc", "onlogon", "/f"];
}

// ---------- manifest ----------

function readManifestRaw(file: string = MANIFEST): { label?: string; files: string[]; invocation: { exec: string; args: string[] } | null } {
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8"));
    const inv = d?.invocation;
    const invocation = inv && typeof inv.exec === "string" && Array.isArray(inv.args) ? { exec: inv.exec, args: inv.args.map(String) } : null;
    return { ...(typeof d?.label === "string" ? { label: d.label } : {}), files: Array.isArray(d?.files) ? d.files : [], invocation };
  } catch {
    return { files: [], invocation: null };
  }
}

const OWN_FILES = [`${LABEL}.plist`, SYSTEMD_UNIT, `schtasks:${LABEL}`];

/**
 * Whose service the shared manifest describes: `own`, `none`, or the other
 * product's name (else its label). A manifest written before it carried a
 * label is this product's when every file it lists has this product's name.
 */
export function manifestOwner(m: { label?: string; files: string[] }): string {
  const nameOf = (label: string) => (label === OTHER.label ? OTHER.name : label);
  if (m.label !== undefined) return m.label === LABEL ? "own" : nameOf(m.label);
  if (m.files.length === 0) return "none";
  const foreign = m.files.find((f) => !OWN_FILES.includes(path.basename(f)) && !OWN_FILES.includes(f));
  if (!foreign) return "own";
  return foreign.includes(OTHER.label) || foreign.endsWith(OTHER.unit) ? OTHER.name : foreign;
}

/** The CLI script in a process's command line: the first `…index.js` that exists,
 *  read from each word start, so a path with spaces is found too. Pure but for `exists`. */
export function scriptInArgs(args: string, exists: (p: string) => boolean): string | null {
  const line = args.trim();
  for (let start = 0; start < line.length; start++) {
    if (start > 0 && line[start - 1] !== " ") continue;
    for (let end = line.indexOf("index.js", start); end >= 0; end = line.indexOf("index.js", end + 1)) {
      const candidate = line.slice(start, end + "index.js".length);
      const next = line[end + "index.js".length];
      if ((next === undefined || next === " ") && exists(candidate)) return candidate;
    }
  }
  return null;
}

/** The product whose CLI a running process is, from its command line; null when unknown. */
function processProduct(pid: number): string | null {
  if (process.platform === "win32") return null;
  const r = spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8" });
  if (r.status !== 0 || r.error) return null;
  const script = scriptInArgs(r.stdout, fs.existsSync);
  if (!script) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(script), "..", "package.json"), "utf8"))?.name ?? null;
  } catch {
    return null;
  }
}

/** Says whose service it is and marks the command failed, changing nothing. */
function notOurs(owner: string, what: string): void {
  console.error(`error: the ${what} belongs to ${owner}, not to ${SELF.name}; nothing was changed. Use ${owner === OTHER.name ? OTHER.name : "its owner"} to change it.`);
  process.exitCode = 1;
}

function readManifest(): string[] {
  return readManifestRaw().files;
}

function writeManifest(files: string[]): void {
  fs.mkdirSync(ROOT, { recursive: true });
  // The invocation is what `activate` compares against to re-point the service.
  fs.writeFileSync(MANIFEST, JSON.stringify({ label: LABEL, files, invocation: runInvocation() }, null, 2) + "\n", { mode: 0o600 });
}

/** Whether the installed service runs this very CLI. An install from before the
 *  manifest recorded its invocation counts as another one. */
export function serviceTarget(): "not-installed" | "this-cli" | "other-cli" {
  const m = readManifestRaw();
  if (!m.files.length) return "not-installed";
  const me = runInvocation();
  return m.invocation && m.invocation.exec === me.exec && m.invocation.args.join("\0") === me.args.join("\0") ? "this-cli" : "other-cli";
}

/** The CLI file the installed service runs, as its manifest recorded it; null when unknown. */
export function serviceCli(): string | null {
  return readManifestRaw().invocation?.args[0] ?? null;
}

/** What `update` does with the service once the new version is on disk. Our
 *  own service is re-installed so it restarts on the new code; one that runs
 *  another CLI (a dev checkout) is not ours to re-point. */
export function serviceAfterUpdate(
  target: ReturnType<typeof serviceTarget>,
  interactive: boolean,
): "reinstall" | "ask" | "hint" | "leave" {
  if (target === "this-cli") return "reinstall";
  if (target === "other-cli") return "leave";
  return interactive ? "ask" : "hint";
}

/** Runs `service install` through the CLI file on disk — after a self-update
 *  that is the new version, while this process is still the old one. */
export function serviceInstallFromDisk(): number {
  const { exec, args } = runInvocation();
  return spawnSync(exec, [args[0], "service", "install"], { stdio: "inherit" }).status ?? 1;
}

// ---------- install / uninstall ----------

export function serviceInstall(log: (line: string) => void = console.log): void {
  const { exec, args } = runInvocation();
  fs.mkdirSync(ROOT, { recursive: true });

  if (process.platform === "darwin") {
    const plist = path.join(os.homedir(), "Library", "LaunchAgents", `${LABEL}.plist`);
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, launchdPlist(exec, args, LOG));
    spawnSync("launchctl", ["unload", plist], { stdio: "ignore" }); // idempotent
    const r = spawnSync("launchctl", ["load", plist], { encoding: "utf8" });
    if (r.status !== 0) die(`launchctl load failed: ${r.stderr || r.stdout}`);
    writeManifest([plist]);
    log(`Installed LaunchAgent ${plist} (loaded).`);
  } else if (process.platform === "linux") {
    const unit = path.join(os.homedir(), ".config", "systemd", "user", SYSTEMD_UNIT);
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, systemdUnit(exec, args));
    spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
    const r = spawnSync("systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT], { encoding: "utf8" });
    if (r.status !== 0) log(`(note: \`systemctl --user enable --now\` returned nonzero — unit written to ${unit}; enable manually if needed)`);
    writeManifest([unit]);
    log(`Installed systemd user unit ${unit}.`);
  } else if (process.platform === "win32") {
    const r = spawnSync("schtasks", schtasksCreateArgs(exec, args), { encoding: "utf8" });
    if (r.status !== 0) die(`schtasks /create failed: ${r.stderr || r.stdout}`);
    writeManifest([`schtasks:${LABEL}`]); // a task, not a file
    log(`Installed Task Scheduler logon task ${LABEL}.`);
  } else {
    die(`service install is not supported on ${process.platform}`);
  }
}

export function serviceUninstall(): void {
  const owner = manifestOwner(readManifestRaw());
  if (owner !== "own" && owner !== "none") return notOurs(owner, "registered background service");
  const files = readManifest();
  if (process.platform === "darwin") {
    for (const f of files) {
      spawnSync("launchctl", ["unload", f], { stdio: "ignore" });
      fs.rmSync(f, { force: true });
    }
  } else if (process.platform === "linux") {
    spawnSync("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT], { stdio: "ignore" });
    for (const f of files) fs.rmSync(f, { force: true });
    spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
  } else if (process.platform === "win32") {
    spawnSync("schtasks", ["/delete", "/tn", LABEL, "/f"], { stdio: "ignore" });
  }
  fs.rmSync(MANIFEST, { force: true });
  console.log(files.length ? `Uninstalled service (removed: ${files.join(", ")}).` : "Nothing installed.");
}

// ---------- log rotation ----------

/** Single-generation rotation: when the log exceeds the cap, move it to `.1`
 *  (overwriting any previous `.1`) and start fresh. */
export function rotateLog(logFile: string = LOG, capBytes: number = LOG_CAP_BYTES): void {
  try {
    if (fs.statSync(logFile).size > capBytes) fs.renameSync(logFile, logFile + ".1");
  } catch {
    /* no log yet */
  }
}

// ---------- start / stop / status ----------

export function serviceRun(): void {
  rotateLog();
  guardProcessOutput();
  void runDaemon(serviceRunOptions());
}

/** What the registered service's daemon runs with: the lock wait beside Switch, and
 *  the watch for its own CLI file being uninstalled. */
export function serviceRunOptions(): { awaitLock: { heldByStepper: () => boolean }; orphan: { script: string; retire: () => void } } {
  const script = runInvocation().args[0];
  return {
    awaitLock: { heldByStepper: () => switchHoldsDaemonLock() },
    orphan: { script, retire: () => void retireOrphanService(script, daemonLog) },
  };
}

/** The service manager as the orphaned daemon uses it. */
export interface RetireOs {
  platform: NodeJS.Platform;
  /** Runs a tool and waits. */
  run(cmd: string, args: string[]): { status: number | null; out: string };
  /** Starts a tool and does not wait: `launchctl remove` of its own job signals this very daemon. */
  runDetached(cmd: string, args: string[]): void;
}

function machineRetireOs(): RetireOs {
  return {
    platform: process.platform,
    run: (cmd, args) => {
      const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 15_000 });
      return { status: r.error ? null : r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    },
    runDetached: (cmd, args) => spawn(cmd, args, { detached: true, stdio: "ignore" }).unref(),
  };
}

/**
 * The daemon's own CLI file was uninstalled: remove this product's registration
 * when it runs exactly that file, so the service manager does not restart a
 * missing script (launchd's KeepAlive would every 10 s) and Agent Switch can run
 * its own service again. A registration of Switch's, or one re-installed from
 * another CLI since, is left alone. Disabled and gone, not stopped: the daemon
 * exits by itself right after, as Switch's step-down does.
 */
export function retireOrphanService(script: string, log: (line: string) => void, sys: RetireOs = machineRetireOs(), manifest: string = MANIFEST, exists: (p: string) => boolean = fs.existsSync): "removed" | "kept" | "back" | "not-ours" | "other-cli" | "none" {
  // Asked again here: a reinstall to the same path can land after the daemon's last check.
  if (exists(script)) return "back";
  const m = readManifestRaw(manifest);
  const owner = manifestOwner(m);
  if (owner === "none") return "none";
  if (owner !== "own") return "not-ours";
  if (m.invocation?.args[0] !== script) return "other-cli";
  const files = m.files.filter((f) => !f.startsWith("schtasks:"));
  if (sys.platform === "darwin") {
    for (const f of files) fs.rmSync(f, { force: true });
    sys.runDetached("launchctl", ["remove", LABEL]);
  } else if (sys.platform === "linux") {
    const off = sys.run("systemctl", ["--user", "disable", SYSTEMD_UNIT]);
    if (off.status !== 0) {
      log(`The ${SELF.name} systemd unit ${SYSTEMD_UNIT} was not removed although ${script} is gone: ${off.out.trim() || `systemctl exited ${off.status}`}`);
      return "kept";
    }
    for (const f of files) fs.rmSync(f, { force: true });
    sys.run("systemctl", ["--user", "daemon-reload"]);
  } else if (sys.platform === "win32") {
    const del = sys.run("schtasks", ["/delete", "/tn", LABEL, "/f"]);
    if (del.status !== 0) {
      log(`The ${SELF.name} logon task ${LABEL} was not removed although ${script} is gone: ${del.out.trim() || `schtasks exited ${del.status}`}`);
      return "kept";
    }
  }
  fs.rmSync(manifest, { force: true });
  log(`Removed the ${SELF.name} service registration: its CLI ${script} is gone.`);
  return "removed";
}

/** Whether the daemon lock is held by Agent Switch's CLI, which steps down beside
 *  Nexus. Where the holder cannot be read (Windows has no `ps`), a Switch with
 *  the bridge installed counts: waiting then costs at most a minute. */
function switchHoldsDaemonLock(): boolean {
  const pid = readPid();
  if (pid === null || !processAlive(pid)) return false;
  return holderIsSwitch(processProduct(pid), () => findProduct().some((f) => f.bridge === true));
}

/**
 * Whether the shared daemon.pid names a live Nexus service (spawn roadmap 3.5):
 * a live pid alone is not enough, since Agent Switch's CLI may hold the same
 * file. Decided as the daemon lock decides it ({@link holderIsSwitch}).
 */
export function daemonIsNexus(pid: number | null = readPid(), alive: (pid: number) => boolean = processAlive, product: (pid: number) => string | null = processProduct, bridgedSwitchInstalled: () => boolean = () => findProduct().some((f) => f.bridge === true)): boolean {
  if (pid === null || !alive(pid)) return false;
  return !holderIsSwitch(product(pid), bridgedSwitchInstalled);
}

/** Pure decision of `switchHoldsDaemonLock`. */
export function holderIsSwitch(product: string | null, bridgedSwitchInstalled: () => boolean): boolean {
  if (product !== null) return product === OTHER.npm;
  return bridgedSwitchInstalled();
}

/** With a LaunchAgent installed launchd owns the daemon (KeepAlive): a daemon
 *  started or stopped beside it makes launchd start another one every 10 s.
 *  So start, stop and restart go through launchctl. `stop` unloads, because
 *  launchd restarts a killed daemon; the next start or login loads it again.
 *  A `load` of a loaded agent fails harmlessly. Pure. */
export function launchctlSteps(action: "start" | "stop" | "restart", plist: string, uid: number, label = LABEL): string[][] {
  const target = `gui/${uid}/${label}`;
  if (action === "stop") return [["unload", plist]];
  return [["load", plist], action === "restart" ? ["kickstart", "-k", target] : ["kickstart", target]];
}

/** The installed LaunchAgent, when this machine's service is one. */
function installedPlist(): string | null {
  if (process.platform !== "darwin" || manifestOwner(readManifestRaw()) !== "own") return null;
  return readManifest().find((f) => f.endsWith(".plist") && fs.existsSync(f)) ?? null;
}

function viaLaunchd(action: "start" | "stop" | "restart", plist: string): void {
  for (const step of launchctlSteps(action, plist, process.getuid?.() ?? 0)) spawnSync("launchctl", step, { stdio: "ignore" });
  console.log(action === "stop" ? "Stopped the daemon (launchd keeps it stopped until the next start or login)." : `${action === "restart" ? "Restarted" : "Started"} the daemon through launchd. Logs: ${LOG}`);
}

/** Stop and start, through the service manager when one owns the daemon. */
export function serviceRestart(): void {
  const plist = installedPlist();
  if (plist) return viaLaunchd("restart", plist);
  serviceStop();
  serviceStart();
}

export function serviceStart(): void {
  const plist = installedPlist();
  if (plist) return viaLaunchd("start", plist);
  const pid = readPid();
  if (pid && processAlive(pid)) {
    console.log(`Daemon already running (pid ${pid}).`);
    return;
  }
  rotateLog();
  const { exec, args } = runInvocation();
  const out = fs.openSync(LOG, "a");
  const child = spawn(exec, args, { detached: true, stdio: ["ignore", out, out] });
  child.unref();
  console.log(`Started daemon (pid ${child.pid}). Logs: ${LOG}`);
}

export function serviceStop(): void {
  const owner = manifestOwner(readManifestRaw());
  if (owner !== "own" && owner !== "none") return notOurs(owner, "registered background service");
  const plist = installedPlist();
  if (plist) return viaLaunchd("stop", plist);
  const pid = readPid();
  if (!pid || !processAlive(pid)) {
    console.log("Daemon is not running.");
    return;
  }
  // The pid file is shared with the other product; only a daemon proven to be its is left alone.
  if (processProduct(pid) === OTHER.npm) return notOurs(OTHER.name, `running daemon (pid ${pid})`);
  try {
    process.kill(pid, "SIGTERM");
    console.log(`Sent SIGTERM to daemon (pid ${pid}).`);
  } catch (err: any) {
    die(`failed to stop daemon: ${err?.message ?? err}`);
  }
}

export function serviceStatus(): void {
  const pid = readPid();
  const running = pid !== null && processAlive(pid);
  console.log(running ? `Daemon: running (pid ${pid})` : "Daemon: not running");

  const state = readDaemonState();
  if (state) {
    console.log(`  last poll: ${state.lastPoll ?? "never"}`);
    console.log(`  poll interval: ${Math.round(state.pollIntervalMs / 1000)}s`);
    console.log(`  cached profiles: ${Object.keys(state.profiles).join(", ") || "none"}`);
    if (state.lastError) console.log(`  last error: ${state.lastError}`);
  } else {
    console.log("  (no daemon-state.json yet)");
  }

  try {
    const lines = fs.readFileSync(LOG, "utf8").trimEnd().split("\n");
    const tail = lines.slice(-5);
    if (tail.length && tail[0]) {
      console.log("  recent log:");
      for (const l of tail) console.log(`    ${l}`);
    }
  } catch {
    /* no log */
  }
}

/** A pending replace registers and stops services itself; this CLI must not undo that meanwhile. */
function fenced(): void {
  const refusal = fenceRefusal(ROOT);
  if (refusal) die(refusal);
}

export function cmdService(sub?: string): void {
  switch (sub) {
    case "run": return serviceRun();
    case "start": guardInstall(); return serviceStart();
    case "stop": fenced(); return serviceStop();
    case "status": return serviceStatus();
    case "install": guardInstall(); return serviceInstall();
    case "uninstall": fenced(); return serviceUninstall();
    default: die("usage: agent-nexus service run|start|stop|status|install|uninstall");
  }
}

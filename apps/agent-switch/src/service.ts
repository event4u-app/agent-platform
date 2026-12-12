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

import { ROOT, die, readServiceReturnOffer, setServiceReturnOffer } from "./profiles.js";
import { PIDFILE, POOL_POLL_INTERVAL_MS, STATE_FILE, readDaemonState, readPid, processAlive } from "./daemon.js";
import { guardProcessOutput, runDaemon } from "./daemon.js";
import { NEXUS, OTHER, SELF, findProduct, guardInstall, machineProbeEnv } from "./other-product.js";
import { bridgeOff, findNexus, machineBridgeEnv, nexusTakesOver } from "./nexus-bridge.js";
import { fenceRefusal, ownerToken, readIntent, readOwner, releaseOtherClaim, type ReleaseCode, type ReleaseRefusal } from "./ownership.js";

const LABEL = "com.event4u.agent-switch";
const LOG = path.join(ROOT, "daemon.log");
const MANIFEST = path.join(ROOT, "service-manifest.json");
const LOG_CAP_BYTES = 1_000_000; // 1 MB, single-generation rotation
/** Written when the step-down beside Agent Nexus removed this product's own
 *  registration; read for the offer to bring the service back once Nexus is gone. */
export const SERVICE_STEPPED_DOWN = path.join(ROOT, "service-stepped-down");

/** The operating system the service manager runs on, injected so tests never
 *  start launchctl, systemctl or schtasks, nor write into the real home. */
export interface ServiceOs {
  platform: NodeJS.Platform;
  home: string;
  /** Runs a tool and waits; `out` is its stdout and stderr. */
  run(cmd: string, args: string[]): { status: number | null; out: string };
  /** Starts a tool and does not wait for it. */
  runDetached(cmd: string, args: string[]): void;
}

export function machineServiceOs(): ServiceOs {
  return {
    platform: process.platform,
    home: os.homedir(),
    run: (cmd, args) => {
      const r = spawnSync(cmd, args, { encoding: "utf8" });
      return { status: r.error ? null : r.status, out: `${r.stderr ?? ""}${r.stdout ?? ""}` };
    },
    runDetached: (cmd, args) => spawn(cmd, args, { stdio: "ignore", detached: true }).unref(),
  };
}

/** The command a service manager runs: this node + this index.js + `service run`. */
function runInvocation(): { exec: string; args: string[] } {
  const index = path.join(path.dirname(fileURLToPath(import.meta.url)), "index.js");
  return { exec: process.execPath, args: [index, "service", "run"] };
}

// ---------- per-OS service files (pure, golden-tested) ----------

/** A path may hold `&` or `<`: raw in the plist, launchd cannot read it. */
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

export function launchdPlist(exec: string, args: string[], log: string, label = LABEL): string {
  const argv = [exec, ...args].map((a) => `    <string>${xml(a)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${argv}
  </array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

export function systemdUnit(exec: string, args: string[]): string {
  return `[Unit]
Description=agent-switch usage daemon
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

function readManifestRaw(): { label?: string; files: string[]; invocation: { exec: string; args: string[] } | null } {
  try {
    const d = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    const inv = d?.invocation;
    const invocation = inv && typeof inv.exec === "string" && Array.isArray(inv.args) ? { exec: inv.exec, args: inv.args.map(String) } : null;
    return { ...(typeof d?.label === "string" ? { label: d.label } : {}), files: Array.isArray(d?.files) ? d.files : [], invocation };
  } catch {
    return { files: [], invocation: null };
  }
}

const OWN_FILES = [`${LABEL}.plist`, "agent-switch.service", `schtasks:${LABEL}`];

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

/** The longest one service-manager or process probe may take. */
const PROBE_TIMEOUT_MS = 5_000;

/** The product whose CLI a running process is, from its command line; null when unknown. */
function processProduct(pid: number): string | null {
  if (process.platform === "win32") return null;
  const r = spawnSync("ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: PROBE_TIMEOUT_MS });
  if (r.status !== 0 || r.error) return null;
  const script = r.stdout.trim().split(/\s+/).find((a) => /index\.js$/.test(a));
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

export function serviceInstall(log: (line: string) => void = console.log, sys: ServiceOs = machineServiceOs()): void {
  const { exec, args } = runInvocation();
  fs.mkdirSync(ROOT, { recursive: true });

  if (sys.platform === "darwin") {
    const plist = ownRegistration("darwin", sys.home)!;
    fs.mkdirSync(path.dirname(plist), { recursive: true });
    fs.writeFileSync(plist, launchdPlist(exec, args, LOG));
    sys.run("launchctl", ["unload", plist]); // idempotent
    const r = sys.run("launchctl", ["load", plist]);
    if (r.status !== 0) die(`launchctl load failed: ${r.out}`);
    writeManifest([plist]);
    log(`Installed LaunchAgent ${plist} (loaded).`);
  } else if (sys.platform === "linux") {
    const unit = ownRegistration("linux", sys.home)!;
    fs.mkdirSync(path.dirname(unit), { recursive: true });
    fs.writeFileSync(unit, systemdUnit(exec, args));
    // A failed systemctl leaves no service running: no manifest, and the offer stays.
    for (const step of [["daemon-reload"], ["enable", "--now", "agent-switch.service"]]) {
      const r = sys.run("systemctl", ["--user", ...step]);
      if (r.status !== 0) die(`systemctl --user ${step.join(" ")} failed (unit written to ${unit}): ${r.out}`);
    }
    writeManifest([unit]);
    log(`Installed systemd user unit ${unit}.`);
  } else if (sys.platform === "win32") {
    const r = sys.run("schtasks", schtasksCreateArgs(exec, args));
    if (r.status !== 0) die(`schtasks /create failed: ${r.out}`);
    writeManifest([`schtasks:${LABEL}`]); // a task, not a file
    log(`Installed Task Scheduler logon task ${LABEL}.`);
  } else {
    die(`service install is not supported on ${sys.platform}`);
  }
  // The service is back: nothing is left to offer.
  dismissServiceReturn();
}

export function serviceUninstall(sys: ServiceOs = machineServiceOs()): void {
  const owner = manifestOwner(readManifestRaw());
  if (owner !== "own" && owner !== "none") return notOurs(owner, "registered background service");
  const files = readManifest();
  if (sys.platform === "darwin") {
    for (const f of files) {
      sys.run("launchctl", ["unload", f]);
      fs.rmSync(f, { force: true });
    }
  } else if (sys.platform === "linux") {
    sys.run("systemctl", ["--user", "disable", "--now", "agent-switch.service"]);
    for (const f of files) fs.rmSync(f, { force: true });
    sys.run("systemctl", ["--user", "daemon-reload"]);
  } else if (sys.platform === "win32") {
    sys.run("schtasks", ["/delete", "/tn", LABEL, "/f"]);
  }
  fs.rmSync(MANIFEST, { force: true });
  // Removed on purpose: no offer to bring it back.
  dismissServiceReturn();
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
  void runDaemon({ stepDown: { when: () => nexusInstalled(), then: () => serviceStepDown() } });
}

/**
 * Whether Agent Nexus is installed for this user, as the daemon must judge it:
 * its service PATH holds no npm folder, so besides the bridge's own search this
 * looks through every global npm folder the install check knows, plus the
 * common prefixes. No tool is started: this runs every 15 s.
 */
export function nexusInstalled(): boolean {
  if (bridgeOff(process.env)) return false;
  if (nexusTakesOver() !== null) return true;
  return wideNexusPackages().length > 0;
}

/** Nexus packages in every global npm folder the install check knows, also
 *  outside this shell's PATH (another Node version's prefix). No tool is run. */
function wideNexusPackages(): string[] {
  const base = machineProbeEnv();
  const extra = [path.dirname(process.execPath), "/opt/homebrew/bin", "/usr/local/bin"];
  const env = { ...base, env: { ...base.env, PATH: [base.env.PATH ?? base.env.Path ?? "", ...extra].filter(Boolean).join(path.delimiter) }, run: () => null };
  return findProduct(env, NEXUS).filter((f) => f.what.startsWith("npm package") && f.state === "installed").map((f) => f.where);
}

/** The Nexus CLI the daemon's wider search finds, for a CLI fenced by Nexus'
 *  owner record whose own search missed it. Null when there is none, or the
 *  bridge is off. */
export function wideNexusEntry(): string | null {
  if (bridgeOff(process.env)) return null;
  const near = nexusTakesOver();
  if (near) return near;
  for (const dir of wideNexusPackages()) {
    const entry = path.join(dir, "dist", "index.js");
    if (fs.existsSync(entry)) return entry;
  }
  return null;
}

/** The shared manifest goes only while it is ours. Moved aside first and read
 *  again, so a manifest Nexus writes in between is put back, never deleted. */
export function removeOwnManifest(file: string = MANIFEST): void {
  const ownerOf = (f: string): string => {
    try {
      const d = JSON.parse(fs.readFileSync(f, "utf8"));
      return manifestOwner({ label: typeof d?.label === "string" ? d.label : undefined, files: Array.isArray(d?.files) ? d.files.map(String) : [] });
    } catch {
      return "none";
    }
  };
  if (ownerOf(file) !== "own") return;
  const aside = `${file}.agent-switch-${process.pid}`;
  try {
    fs.renameSync(file, aside);
  } catch {
    return;
  }
  const owner = ownerOf(aside);
  if (owner === "own" || owner === "none") fs.rmSync(aside, { force: true });
  else if (!fs.existsSync(file)) fs.renameSync(aside, file);
  else fs.rmSync(aside, { force: true });
}

/** Where this product registers its service, by label and fixed path: beside
 *  Agent Nexus the shared manifest may already be Nexus's. */
export function ownRegistration(platform: NodeJS.Platform = process.platform, home: string = os.homedir()): string | null {
  if (platform === "darwin") return path.join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
  if (platform === "linux") return path.join(home, ".config", "systemd", "user", "agent-switch.service");
  if (platform === "win32") return `schtasks:${LABEL}`;
  return null;
}

/**
 * Beside Agent Nexus: take this product's own service registration out of the
 * service manager, so it is not started again, and leave Nexus's alone. The
 * manifest goes only while it is ours. The registration is removed last: on
 * macOS and Linux that also ends the daemon calling this.
 */
export function serviceStepDown(log: (line: string) => void = console.log, sys: ServiceOs = machineServiceOs()): void {
  if (sys.platform !== "win32") removeOwnManifest();
  const own = ownRegistration(sys.platform, sys.home);
  if (sys.platform === "darwin" && own) {
    const removed = fs.existsSync(own);
    fs.rmSync(own, { force: true });
    if (removed) recordSteppedDown(sys.platform);
    log(`Removed the Agent Switch LaunchAgent ${own}; Agent Nexus runs the background service.`);
    // Not waited for: removing the job signals this very daemon, which exits next anyway.
    sys.runDetached("launchctl", ["remove", LABEL]);
  } else if (sys.platform === "linux" && own) {
    // Disabled and gone, not stopped: a synchronous stop of its own unit would
    // wait for this daemon, which exits by itself right after.
    const removed = fs.existsSync(own);
    sys.run("systemctl", ["--user", "disable", "agent-switch.service"]);
    fs.rmSync(own, { force: true });
    sys.run("systemctl", ["--user", "daemon-reload"]);
    if (removed) recordSteppedDown(sys.platform);
    log(`Removed the Agent Switch systemd unit ${own}; Agent Nexus runs the background service.`);
  } else if (sys.platform === "win32") {
    const removed = sys.run("schtasks", ["/query", "/tn", LABEL]).status === 0;
    const del = sys.run("schtasks", ["/delete", "/tn", LABEL, "/f"]);
    // Refused (a task of another user, a policy): it still runs, so the manifest stays and no offer is recorded.
    if (removed && del.status !== 0) return log(`The Agent Switch logon task ${LABEL} was not removed: ${del.out.trim() || `schtasks exited ${del.status}`}`);
    removeOwnManifest();
    if (removed) recordSteppedDown(sys.platform);
    log(`Removed the Agent Switch logon task ${LABEL}; Agent Nexus runs the background service.`);
  }
}

// ---------- the service after Agent Nexus is gone ----------

/** Temp file + rename, so a reader never sees half a record. */
function recordSteppedDown(platform: NodeJS.Platform): void {
  fs.mkdirSync(ROOT, { recursive: true });
  const tmp = `${SERVICE_STEPPED_DOWN}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), platform }) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, SERVICE_STEPPED_DOWN);
}

/** Drops the step-down record: the offer is not made again. */
export function dismissServiceReturn(): void {
  fs.rmSync(SERVICE_STEPPED_DOWN, { force: true });
}

export interface ServiceReturnDeps {
  nexusFound(): boolean;
  /** Whose service the shared manifest describes (manifestOwner). */
  owner(): string;
  /** Why this CLI may not change the service now (owner record, replace); null when it may. */
  fence(): string | null;
  /** Whether Agent Nexus's CLI is found, whatever the bridge setting (nexusCliFound). */
  nexusCli(): boolean;
  /** Why Agent Nexus may still be running (nexusStillRuns); null when nothing says so. */
  nexusRuns(): ReleaseRefusal | null;
  /** The probes the release runs itself: the slow ones before its locks, the file checks under them. */
  runsDeps: Partial<NexusRunsDeps>;
}

export interface ServiceReturn {
  /** The setting "offer the service again after Agent Nexus is gone". */
  enabled: boolean;
  /** Whether the app offers it now. */
  due: boolean;
  /** When the step-down removed the service; null without a readable record. */
  since: string | null;
  /** The refusal `service install` would give now: an owner record that still
   *  names Agent Nexus survives `npm uninstall -g`. Null when it would install. */
  fenced: string | null;
  /** `due`: offer the install. `fenced`: due, but refused. `fenced-stale`: refused
   *  by a Nexus record although nothing says Nexus runs; the release is offered. */
  state: "none" | "due" | "fenced" | "fenced-stale";
  /** While `fenced-stale`: the owner record as offered, for `release --offer`. */
  release: string | null;
}

/** One place Agent Nexus's service may be registered, and the script it runs; null when that cannot be told. */
export interface NexusRegistration {
  where: string;
  script: string | null;
}

export interface NexusRunsDeps {
  now(): number;
  /** The service manager's own answers (launchctl, schtasks): slow, asked before the release's locks. */
  registrations(): NexusRegistration[];
  /** The registration files (LaunchAgent plist, systemd units): cheap, asked again under the locks. */
  fileRegistrations(): NexusRegistration[];
  pidAlive(pid: number): boolean;
  /** The product a running process is; null when it cannot be told. */
  pidProduct(pid: number): string | null;
}

export interface ProbeSys {
  platform: NodeJS.Platform;
  home: string;
  env: NodeJS.ProcessEnv;
  uid: number | null;
  /** Runs a tool and waits at most `timeoutMs`. */
  run(cmd: string, args: string[], timeoutMs: number): { status: number | null; out: string };
}

function machineProbeSys(): ProbeSys {
  return {
    platform: process.platform,
    home: os.homedir(),
    env: process.env,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
    run: (cmd, args, timeoutMs) => {
      const r = spawnSync(cmd, args, { encoding: "utf8", timeout: timeoutMs, windowsHide: true });
      return { status: r.error ? null : r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
    },
  };
}

/** XML text as written: named and numeric entities decoded. */
function decodeXml(text: string): string {
  const named: Record<string, string> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };
  return text.replace(/&(#x[0-9a-f]+|#\d+|quot|amp|lt|gt|apos);/gi, (whole, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return named[e.toLowerCase()] ?? whole;
  });
}

const SCRIPT = /index\.[cm]?js$/i;

/** The script among command-line words, quoted ("…") or bare. */
function scriptInWords(line: string): string | null {
  for (const m of line.matchAll(/"([^"]*)"|(\S+)/g)) {
    const word = m[1] ?? m[2];
    if (SCRIPT.test(word)) return word;
  }
  return null;
}

/** LaunchAgent plist: the `<string>` that is a script. */
function scriptInPlist(xml: string): string | null {
  for (const m of xml.matchAll(/<string>([^<]*)<\/string>/g)) {
    const word = decodeXml(m[1]).trim();
    if (SCRIPT.test(word)) return word;
  }
  return null;
}

/** systemd unit: the script on its ExecStart line. */
function scriptInUnit(text: string): string | null {
  const line = /^\s*ExecStart\s*=\s*-?(.*)$/m.exec(text.replace(/\r/g, ""));
  return line ? scriptInWords(line[1]) : null;
}

/** `launchctl print`: one argument per line. */
function scriptInLaunchctl(out: string): string | null {
  for (const raw of out.split(/\r?\n/)) {
    const word = raw.trim();
    if (SCRIPT.test(word)) return word;
  }
  return null;
}

/** `schtasks /query /xml`: the task's `<Command>` and `<Arguments>`, entities decoded. */
function scriptInTask(xml: string): string | null {
  const element = (name: string) => {
    const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
    return m ? decodeXml(m[1]).trim() : "";
  };
  const command = element("Command");
  if (SCRIPT.test(command.replace(/^"|"$/g, ""))) return command.replace(/^"|"$/g, "");
  return scriptInWords(element("Arguments"));
}

/** A registration file: absent only on ENOENT or ENOTDIR; any other failure
 *  (a folder in its place, no permission) is a registration of unknown script. */
function fileProbe(found: NexusRegistration[], file: string, scriptOf: (text: string) => string | null): void {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e: any) {
    if (e?.code !== "ENOENT" && e?.code !== "ENOTDIR") found.push({ where: file, script: null });
    return;
  }
  found.push({ where: file, script: scriptOf(text) });
}

/** The registration files of Agent Nexus by its fixed label: the LaunchAgent
 *  plist, the systemd unit under $XDG_CONFIG_HOME and ~/.config. Cheap. */
export function nexusRegistrationFiles(sys: ProbeSys = machineProbeSys()): NexusRegistration[] {
  const found: NexusRegistration[] = [];
  if (sys.platform === "darwin") fileProbe(found, path.join(sys.home, "Library", "LaunchAgents", `${OTHER.label}.plist`), scriptInPlist);
  if (sys.platform === "linux") {
    const dirs = [sys.env.XDG_CONFIG_HOME, path.join(sys.home, ".config")].filter((d): d is string => !!d);
    for (const d of [...new Set(dirs)]) fileProbe(found, path.join(d, "systemd", "user", OTHER.unit), scriptInUnit);
  }
  return found;
}

/**
 * What the service manager itself answers for Agent Nexus's label: a loaded job
 * `launchctl print` still knows after its plist went, the logon task. Each is
 * bounded by a timeout. Only a clean "not found" counts as absent (launchctl's
 * exit 113, schtasks's exit 1 saying it cannot find the task); a timeout, a
 * failed start or any other answer is a registration of unknown script, which
 * keeps the fence. A schtasks speaking another language than English therefore
 * keeps it too: fail closed.
 */
export function nexusRegistrationTools(sys: ProbeSys = machineProbeSys()): NexusRegistration[] {
  const unknown = (where: string): NexusRegistration[] => [{ where, script: null }];
  if (sys.platform === "darwin") {
    const where = `launchctl gui/${sys.uid ?? "?"}/${OTHER.label}`;
    if (sys.uid === null) return unknown(where);
    const r = sys.run("launchctl", ["print", `gui/${sys.uid}/${OTHER.label}`], PROBE_TIMEOUT_MS);
    if (r.status === 0) return [{ where, script: scriptInLaunchctl(r.out) }];
    return r.status === 113 ? [] : unknown(where);
  }
  if (sys.platform === "win32") {
    const where = `schtasks:${OTHER.label}`;
    const r = sys.run("schtasks", ["/query", "/tn", OTHER.label, "/xml"], PROBE_TIMEOUT_MS);
    if (r.status === 0) return [{ where, script: scriptInTask(r.out) }];
    return r.status === 1 && /cannot find/i.test(r.out) ? [] : unknown(where);
  }
  return [];
}

/** Every registration of Agent Nexus's service the service manager holds: its files and its own answers. */
export function nexusRegistrations(sys: ProbeSys = machineProbeSys()): NexusRegistration[] {
  return [...nexusRegistrationFiles(sys), ...nexusRegistrationTools(sys)];
}

/** Agent Nexus's CLI, found whatever `AGENT_SWITCH_BRIDGE` says: that setting
 *  chooses where commands go, not whether Nexus is installed. */
export function nexusCliFound(): boolean {
  const base = machineBridgeEnv();
  if (findNexus({ ...base, vars: { ...base.vars, AGENT_SWITCH_BRIDGE: "on" } }) !== null) return true;
  return wideNexusPackages().length > 0;
}

function runsDepsOf(over: Partial<NexusRunsDeps>): NexusRunsDeps {
  return { now: Date.now, registrations: () => nexusRegistrationTools(), fileRegistrations: () => nexusRegistrationFiles(), pidAlive: processAlive, pidProduct: processProduct, ...over };
}

/**
 * The file checks: heartbeat and pid file. Cheap, so the release repeats them
 * under its locks. The heartbeat is `daemon-state.json`, which the running
 * daemon rewrites every poll: there is no other record a Nexus process keeps
 * fresh, and the CLI it would need on PATH can be missing for a service started
 * from another PATH. Stale past three poll intervals, at least 15 minutes, so
 * one slow or missed poll never reads as gone. The file is shared with this
 * product's daemon, so a fresh one keeps the fence also when it was Switch's:
 * the safe side. A live pid counts unless it is proven this product's.
 */
function nexusBeatOrPid(d: NexusRunsDeps): ReleaseRefusal | null {
  const state = readDaemonState();
  let beat = Number.NaN;
  try {
    beat = fs.statSync(STATE_FILE).mtimeMs;
  } catch {
    /* no heartbeat: stale, if nothing else says Nexus runs */
  }
  const polled = Date.parse(state?.lastPoll ?? "");
  if (!Number.isNaN(polled)) beat = Number.isNaN(beat) ? polled : Math.max(beat, polled);
  const interval = typeof state?.pollIntervalMs === "number" && state.pollIntervalMs > 0 ? state.pollIntervalMs : 0;
  const now = d.now();
  if (!Number.isNaN(beat) && now - beat < Math.max(3 * interval, 3 * POOL_POLL_INTERVAL_MS)) {
    return { code: "heartbeat", reason: `the background service wrote ${STATE_FILE} ${Math.max(0, Math.round((now - beat) / 60_000))} min ago` };
  }
  const pid = readPid(PIDFILE);
  if (pid !== null && d.pidAlive(pid) && d.pidProduct(pid) !== SELF.npm) return { code: "running", reason: `a background process (pid ${pid}) that is not ${SELF.name}'s is running` };
  return null;
}

/** A registration counts while the script it runs exists, or cannot be told:
 *  Nexus's manifest in the shared state folder and every service-manager probe. */
function nexusRegistered(d: NexusRunsDeps, tools = true): ReleaseRefusal | null {
  const m = readManifestRaw();
  const manifest: NexusRegistration[] = manifestOwner(m) === OTHER.name ? [{ where: MANIFEST, script: m.invocation?.args[0] ?? null }] : [];
  const live = [...manifest, ...d.fileRegistrations(), ...(tools ? d.registrations() : [])].find((r) => r.script === null || fs.existsSync(r.script));
  return live ? { code: "registered", reason: `its background service is registered (${live.where})` } : null;
}

/** Why Agent Nexus may still be running; null when nothing says so. */
export function nexusStillRuns(over: Partial<NexusRunsDeps> = {}): ReleaseRefusal | null {
  const d = runsDepsOf(over);
  return nexusBeatOrPid(d) ?? nexusRegistered(d);
}

/** The owner record as offered for release, while it names Agent Nexus, no
 *  replace is pending, Nexus's CLI is not found and nothing says Nexus runs. */
function staleClaim(deps: ServiceReturnDeps): string | null {
  // A replace that holds its lock would refuse the release: no offer.
  if (readIntent(ROOT) || fs.existsSync(path.join(ROOT, "replace.lock"))) return null;
  const owner = readOwner(ROOT);
  if (owner === null || owner === "unreadable" || owner.product !== OTHER.npm) return null;
  if (deps.nexusCli() || deps.nexusRuns() !== null) return null;
  return ownerToken(ROOT);
}

function returnDeps(over: Partial<ServiceReturnDeps>): ServiceReturnDeps {
  const runsDeps = over.runsDeps ?? {};
  return { nexusFound: nexusInstalled, nexusCli: nexusCliFound, owner: () => manifestOwner(readManifestRaw()), fence: () => fenceRefusal(ROOT), nexusRuns: () => nexusStillRuns(runsDeps), ...over, runsDeps };
}

/** Due while the setting is on, the step-down removed this product's service,
 *  Agent Nexus is gone, and this product's own service is not installed again.
 *  A manifest Nexus left behind (its registration outlives an npm uninstall) is not this product's. */
export function serviceReturnStatus(over: Partial<ServiceReturnDeps> = {}): ServiceReturn {
  const deps = returnDeps(over);
  const enabled = readServiceReturnOffer();
  const recorded = fs.existsSync(SERVICE_STEPPED_DOWN);
  let since: string | null = null;
  if (recorded) {
    try {
      const at = JSON.parse(fs.readFileSync(SERVICE_STEPPED_DOWN, "utf8"))?.at;
      since = typeof at === "string" ? at : null;
    } catch {
      /* unreadable: the service was still removed */
    }
  }
  const due = enabled && recorded && !deps.nexusFound() && deps.owner() !== "own";
  const release = enabled ? staleClaim(deps) : null;
  const fenced = due || release ? deps.fence() : null;
  const state = release && fenced ? "fenced-stale" : due && fenced ? "fenced" : due ? "due" : "none";
  return { enabled, due, since, fenced, state, release: state === "fenced-stale" ? release : null };
}

/** The line `service status` prints while the offer is due. */
export const SERVICE_RETURN_HINT = "Agent Nexus is gone and the background service was removed when it stepped down: agent-switch service install";

const releaseCommand = (token: string) => `agent-switch service return release --confirm --offer ${token}`;

/** The hint, or while fenced why `service install` would be refused. */
function serviceReturnHint(s: ServiceReturn): string {
  if (s.state === "fenced-stale" && s.release) {
    return `Agent Nexus is gone: its CLI is not found, its background service has not run for a while and none is registered. Its owner record still fences ${SELF.name}:\n${s.fenced}\nTo release Nexus's claim: ${releaseCommand(s.release)}`;
  }
  if (!s.fenced) return SERVICE_RETURN_HINT;
  return `Agent Nexus is gone and the background service was removed when it stepped down, but it cannot be installed until the owner record is resolved:\n${s.fenced}`;
}

export interface ReleaseResult {
  released: boolean;
  /** Why it was refused; null when released or only explained. */
  code: ReleaseCode | null;
  message: string;
}

/**
 * Releases an owner record that still names Agent Nexus, on a person's
 * confirmation. Without `confirm` it explains and changes nothing. With it,
 * `offer` (the token `status` showed) is required. The slow probes run first
 * (CLI search, service manager), then releaseOtherClaim checks the files again
 * under the locks and refuses when anything changed.
 */
export function releaseNexusClaim(opts: { confirm: boolean; offer: string | null }, over: Partial<ServiceReturnDeps> = {}): ReleaseResult {
  const deps = returnDeps(over);
  if (!opts.confirm) {
    const offered = staleClaim(deps);
    const message = offered
      ? `Agent Nexus's CLI is not found, its background service has not run for a while and none is registered, yet its owner record (${path.join(ROOT, "owner.json")}) still fences ${SELF.name}. Releasing the claim makes ${SELF.name} the owner, so \`agent-switch activate\` and \`agent-switch service install\` work again. Nothing was changed. To release it, run:\n  ${releaseCommand(offered)}`
      : `There is no claim of Agent Nexus to release: ${deps.fence() ?? "the owner record does not name Agent Nexus"}. Nothing was changed.`;
    return { released: false, code: null, message };
  }
  const refuse = (r: ReleaseRefusal): ReleaseResult => ({ released: false, code: r.code, message: `The claim of Agent Nexus was not released: ${r.reason}. Nothing was changed.` });
  if (!opts.offer) return refuse({ code: "offer-missing", reason: "--confirm needs --offer <token>, as `agent-switch service return status` prints it" });
  const d = runsDepsOf(deps.runsDeps);
  const cli = (): ReleaseRefusal | null => (deps.nexusCli() ? { code: "cli-found", reason: "its CLI is found" } : null);
  const before = cli() ?? nexusBeatOrPid(d) ?? nexusRegistered(d);
  if (before) return refuse(before);
  // Under the locks everything cheap again; only launchctl and schtasks stay outside.
  const refusal = releaseOtherClaim(ROOT, opts.offer, () => cli() ?? nexusBeatOrPid(d) ?? nexusRegistered(d, false));
  if (refusal) return refuse(refusal);
  return { released: true, code: null, message: `Released Agent Nexus's claim: ${SELF.name} owns ${ROOT} now. Install the background service with \`agent-switch service install\`.` };
}

/** `agent-switch service return [status|on|off|dismiss|release] [--json]`. Runs here
 *  also beside Agent Nexus (src/index.ts keeps it from the bridge). */
export function cmdServiceReturn(
  sub: string | undefined,
  json: boolean,
  deps: Partial<ServiceReturnDeps> = {},
  opts: { confirm: boolean; offer: string | null } = { confirm: false, offer: null },
): void {
  if (sub === "release") {
    const r = releaseNexusClaim(opts, deps);
    const refused = opts.confirm && !r.released;
    // A refusal goes to stderr: the app shows a failed command's stderr.
    if (json) console.log(JSON.stringify(r));
    else if (refused) console.error(r.message);
    else console.log(r.message);
    if (refused) process.exitCode = 1;
    return;
  }
  if (sub === "on" || sub === "off") setServiceReturnOffer(sub === "on");
  else if (sub === "dismiss") dismissServiceReturn();
  else if (sub !== undefined && sub !== "status") die("usage: agent-switch service return [status|on|off|dismiss|release [--confirm --offer <token>]] [--json]");
  const s = serviceReturnStatus(deps);
  if (json) return void console.log(JSON.stringify(s));
  console.log(`Offer the service again after Agent Nexus is gone: ${s.enabled ? "ON" : "OFF"}.`);
  if (s.due || s.state === "fenced-stale") console.log(serviceReturnHint(s));
  else if (s.since && s.enabled) console.log(`The service was removed when Agent Nexus stepped down (${s.since}); offered once Nexus is gone and no service is installed.`);
}

export function serviceStart(): void {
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
  const back = serviceReturnStatus();
  if (back.due || back.state === "fenced-stale") console.log(serviceReturnHint(back));
}

/** A pending replace registers and stops services itself; this CLI must not undo that meanwhile. */
function fenced(): void {
  const refusal = fenceRefusal(ROOT);
  if (refusal) die(refusal);
}

export function cmdService(sub?: string, arg?: string, json = false): void {
  switch (sub) {
    case "run": return serviceRun();
    case "start": guardInstall(); return serviceStart();
    case "stop": fenced(); return serviceStop();
    case "status": return serviceStatus();
    case "install": guardInstall(); return serviceInstall();
    case "uninstall": fenced(); return serviceUninstall();
    case "return": return cmdServiceReturn(arg, json);
    default: die("usage: agent-switch service run|start|stop|status|install|uninstall|return");
  }
}

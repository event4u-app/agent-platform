/**
 * The crowd run supervisor (road-to-a-crowd-that-asks-before-it-arrives 2.4;
 * threat model, abuse case 4: stop must work).
 *
 * `superviseRun` starts a `starting` run in three parts:
 *
 * 1. Before the store's lock, everything slow: the start-time recheck of the
 *    run against its card (the environment file, the visit's sha-256), the
 *    visit check on the very bytes whose sha matched, the gate proxy (all of
 *    the browser's traffic goes through it, see crowd-proxy.ts), the run's
 *    evidence folder made fresh and its files written without following a
 *    symlink. A proxy that does not start means nothing is spawned.
 * 2. Under the lock, only cheap steps. First the launch is published — this
 *    supervisor's identity and the evidence folder — in a write of its own,
 *    before anything is spawned; the holder writes its own pid and start time
 *    into that folder (`holder.json`) as its first act. It starts the runner
 *    only when the supervisor writes `go` to its stdin, which the supervisor
 *    does once the group is published; EOF or anything else first, and the
 *    holder exits without a runner. Its check that its parent is still the
 *    supervisor stays as a second guard. So a supervisor that dies between the
 *    spawn and the publication of the group never leaves a running runner, only
 *    at most a holder a stop or a reap can follow; such a row is ended only once
 *    the holder is gone, or once no holder file exists and the supervisor is
 *    confirmed gone. Then the
 *    record is read fresh and checked
 *    again (still starting, no other live supervisor, crowd not off, the
 *    visit's sha still the one checked — a string compare), the runner is
 *    spawned and its group published, in ONE step: a stop asked for before
 *    means nothing is spawned, a second supervisor for the same approval finds
 *    the run already running and spawns nothing, and a store write that fails
 *    after the spawn (or a lock another writer took over meanwhile) ends the
 *    group at once.
 * 3. The run: the supervisor ends the group at `seconds` (SIGTERM) and
 *    `seconds + grace` (SIGKILL) — the duration ceiling — and polls the record
 *    for a stop request and the kill switch, the reporter's records and the
 *    proxy's counts for the stop conditions (CD7), and the reporter's file for
 *    a runner whose records stop arriving.
 *
 * The runner does not lead its own group. A small holder process does (its pid
 * is the group id): it starts the runner inside the group, stays alive for the
 * whole run, and is the run's own watchdog — it ends the group (SIGTERM, then
 * SIGKILL after the grace time) at the planned end, when the runner exits, or
 * when a SIGTERM reaches it, whether or not the supervisor or the store still
 * work. Because the holder lives as long as the group, the group's leader is
 * always there to identify: the leader's OS start time is recorded beside the
 * group id, and the group is only ever signalled while its leader is still that
 * process (a pid on its own may have been reused).
 *
 * Playwright starts Chromium detached — in a process group of its own, which
 * the runner group's signals do not reach. So the holder also tracks every
 * descendant of the run while it is alive (a process table read at least every
 * 250 ms: pid, group, start time) and writes them to `procs.json` in the
 * evidence folder. Every end path — the holder's own, the supervisor's,
 * `stopRun` without a supervisor, `reapLost` — signals those processes too,
 * each only while it is still the same process (pid and start time), and a run
 * is ended, and its host released, only once its group AND every tracked
 * process are verified gone. The proxy is closed only after that.
 *
 * Not on Windows: there are no process groups, and a runner that exits first
 * leaves its descendants (the browsers) out of reach of `taskkill /T`. No job
 * object helper exists in this repository, so a crowd run is refused there.
 *
 * Residuals, stated: a process that leaves the run within one table read (less
 * than 250 ms after its start, and whose parent is already gone) is not
 * tracked; the visit is code (see the card's honesty line); a process of the
 * same OS user can write `procs.json` (it can signal that user's processes
 * itself, so this grants nothing new).
 */

import { spawn, type ChildProcess } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { GeneratorRecorder } from "./crowd-generator.js";
import { readCrowdSettings, type CrowdSettings } from "./crowd-settings.js";
import { targetRecorderFor, type TargetMachineRecorder } from "./crowd-target-machine.js";
import { allowedHostsFor, startCrowdProxy, type CrowdProxy, type ProxyRecord } from "./crowd-proxy.js";
import {
  checkGroup,
  CROWD_FILE,
  CrowdEvidenceOutside,
  CrowdEvidenceUsed,
  findRun,
  groupAlive,
  groupOf,
  HOLDER_FILE,
  isActive,
  livenessSnapshot,
  makeEvidence,
  markLostRuns,
  MAX_NOTE,
  NOFOLLOW,
  NONBLOCK,
  pidAlive,
  PROCS_FILE,
  processStart,
  processTable,
  readCrowd,
  readHolder,
  readTracked,
  routesOf,
  setOff,
  supervisorGone,
  trackedAlive,
  withCrowd,
  writeEvidenceFile,
  type CrowdRun,
  type StopReason,
  type Tracked,
} from "./crowd-runs.js";
import { asRunOf, evaluateStops, RecordTail, timingsOf, VISITS_FILE, type CrowdRecord } from "./crowd-stops.js";
import { checkStart } from "./crowd-target.js";
import { checkVisit } from "./crowd-visit.js";

export { groupAlive } from "./crowd-runs.js";

/** How long a runner gets between SIGTERM and SIGKILL. */
export const GRACE_MS = 5000;
const POLL_MS = 250;
/** How often the holder reads the process table for the run's descendants (at most 250 ms). */
export const TRACK_MS = 200;
/** Records kept in memory for one run; the reporter writes at most 100 000. */
const MAX_RECORDS = 200_000;
/** The reporter's first record must arrive within this long of the start… */
export const RECORDS_TIMEOUT_MS = 60_000;
/** …and later records within this long of each other (a visit times out after 30 s), while the runner lives. */
export const RECORDS_STALL_MS = 90_000;
/** Ending attempts on a group that outlives the grace time, before the supervisor gives up and says so. */
const END_RETRIES = 12;

/** Kept for older callers; runners no longer get a placeholder (the evidence folder is passed to the runner factory). */
export const EVIDENCE_TOKEN = "{evidence}";

export interface RunnerCommand {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
  /** Files written into the run's evidence folder before the spawn (plain names only). */
  files?: Record<string, string>;
  /** The runner as the record names it. */
  runner?: { name: string; version: string | null };
}

/** Builds the runner once the proxy's port and the evidence folder are known. */
export type RunnerFactory = (run: CrowdRun, o: { proxyPort: number; evidence: string }) => RunnerCommand | { refused: string };

/** What a signal is sent to: a process group, or one process. */
export type SignalTarget = { group: number } | { pid: number };

export interface SuperviseOptions {
  file?: string;
  graceMs?: number;
  pollMs?: number;
  /** The platform to decide for; tests pass one. */
  platform?: string;
  /** The start-time recheck of the run against its card; tests may pass another. */
  check?: (run: CrowdRun) => string | null;
  /** How a group or process is signalled; tests pass one that does nothing. */
  signal?: (target: SignalTarget, signal: NodeJS.Signals) => void;
  /** Starts the gate proxy; tests may pass one that fails. */
  startProxy?: (allowed: string[], onRecord: (r: ProxyRecord) => void) => Promise<CrowdProxy>;
  /** How long the reporter's first record may take, and how long records may pause (see the constants). */
  recordsTimeoutMs?: number;
  recordsStallMs?: number;
  /** Test seam: runs right after the holder is spawned, before its group is published (a supervisor that dies there). */
  afterSpawn?: (o: { pid: number; evidence: string }) => void;
  /** The generator machine's recording for a run to `host` (capacity 1.1); tests pass stand-in readings. */
  generator?: (host: string) => GeneratorRecorder;
  /** The target machine's recording over SSH for a run to `host` (capacity 2.1); default per the crowd setting `targetRoom`, null when off. */
  target?: (host: string) => TargetMachineRecorder | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const say = (line: string) => console.error(`crowd: ${line}`);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const note = (s: string) => s.slice(0, MAX_NOTE);

/** Why a crowd run cannot start on this platform, or null when it can. */
export function crowdSupported(platform: string = process.platform): string | null {
  return platform === "win32"
    ? "crowd runs are not supported on Windows yet: descendants cannot be tracked there once the runner exits, so a stop could leave browsers running"
    : null;
}

/** Signals a POSIX process group; a group that is gone already is fine (the caller verifies). */
export function killGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pgid, signal);
  } catch {
    // ESRCH: gone already. EPERM: not ours to signal. Either way the caller checks what is left.
  }
}

function sendSignal(t: SignalTarget, signal: NodeJS.Signals): void {
  try {
    process.kill("group" in t ? -t.group : t.pid, signal);
  } catch {
    // gone already, or not ours: the caller verifies
  }
}

/**
 * Whether a group may be signalled: its leader is still the recorded process
 * (`ours`); or, for the supervisor that watched the group from its spawn
 * (`leaderless`), the group is alive while its leader is gone — never while
 * the leader's pid runs as another process. Pure.
 */
export function maySignal(check: "gone" | "ours" | "unconfirmed", leaderless: boolean, leaderAlive: boolean): boolean {
  return check === "ours" || (check === "unconfirmed" && leaderless && !leaderAlive);
}

/**
 * The holder (CommonJS, run with `node -e`): leads the group, starts the runner
 * inside it once the supervisor wrote `go` to its stdin, tracks the run's descendants into `procs.json` (see the module
 * note), tells the supervisor on stdout how it went (`exit <code>`, `deadline`,
 * `error`, and `kill` when the runner itself had to be SIGKILLed), and ends the
 * group and every tracked process — SIGTERM, then SIGKILL after the grace
 * time — at the deadline, when the runner exits, or on a SIGTERM.
 */
const HOLDER = `
const { spawn, execFile, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const [seconds, grace, cmd, args, procsFile, trackMs, holderFile, supervisor] = JSON.parse(process.argv[1]);
const group = process.pid;
const C = fs.constants;
const NOFOLLOW = C.O_NOFOLLOW || 0;
// First act: this process's own identity (pid and OS start time) into the evidence folder,
// so a stop finds the group even when the supervisor dies before it publishes it.
try {
  let start = null;
  if (process.platform === "linux") {
    const s = fs.readFileSync("/proc/" + group + "/stat", "utf8");
    const f = s.slice(s.lastIndexOf(")") + 2).split(" ")[19];
    if (f && /^\\d+$/.test(f)) start = "linux:" + f;
  } else {
    const out = String(execFileSync("ps", ["-o", "lstart=", "-p", String(group)], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5000 })).trim();
    if (out) start = "ps:" + out;
  }
  if (!start) throw new Error("no start time");
  const fd = fs.openSync(holderFile, C.O_WRONLY | C.O_CREAT | C.O_EXCL | NOFOLLOW, 0o600);
  try { fs.writeSync(fd, JSON.stringify({ pid: group, start })); } finally { fs.closeSync(fd); }
} catch {
  try { process.stdout.write("error\\n"); } catch {}
  process.exit(1);
}
// The runner starts only on the supervisor's "go", written once it published the group. A
// supervisor that dies before that closes this pipe: EOF, and no runner is started, so no run goes
// on without the supervisor that checks its stop conditions. The ppid check is the second guard: a
// supervisor already gone (this process was reparented) may have been taken for one that never
// spawned anything.
if (process.ppid !== supervisor) process.exit(0);
let heard = "";
const notGo = () => process.exit(0);
// A supervisor that hangs before publishing keeps the pipe open: the wait ends after the planned
// run time at the latest, so a holder that will never run does not keep the host taken.
const goDeadline = setTimeout(notGo, seconds * 1000);
process.stdin.setEncoding("utf8");
process.stdin.on("end", notGo);
process.stdin.on("error", notGo);
process.stdin.on("data", (chunk) => {
  if (heard === "go\\n") return;
  heard += chunk;
  if (heard === "go\\n") {
    clearTimeout(goDeadline);
    process.stdin.off("end", notGo);
    process.stdin.off("error", notGo);
    process.stdin.on("error", () => {});
    run();
  } else if (!"go\\n".startsWith(heard)) process.exit(0);
});
let ending = false;
let runnerExited = false;
const tracked = new Map();
let written = null;
let scanning = false;
let psPid = 0;
process.stdout.on("error", () => {});
const tell = (line) => { try { process.stdout.write(line + "\\n"); } catch {} };
const sig = (s) => { try { process.kill(-group, s); } catch {} };
function table(cb) {
  if (process.platform === "linux") {
    const rows = [];
    let names;
    try { names = fs.readdirSync("/proc"); } catch { return cb(null); }
    for (const n of names) {
      if (!/^\\d+$/.test(n)) continue;
      try {
        const s = fs.readFileSync("/proc/" + n + "/stat", "utf8");
        const f = s.slice(s.lastIndexOf(")") + 2).split(" ");
        rows.push({ pid: +n, ppid: +f[1], pgid: +f[2], start: "linux:" + f[19] });
      } catch {}
    }
    return cb(rows);
  }
  const child = execFile("ps", ["-A", "-o", "pid=,ppid=,pgid=,lstart="], { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 5000, maxBuffer: 1 << 24 }, (err, out) => {
    if (err) return cb(null);
    const rows = [];
    for (const line of String(out).split("\\n")) {
      const m = /^\\s*(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S.*?)\\s*$/.exec(line);
      if (m) rows.push({ pid: +m[1], ppid: +m[2], pgid: +m[3], start: "ps:" + m[4] });
    }
    cb(rows);
  });
  psPid = child.pid || 0;
}
function save() {
  const text = JSON.stringify([...tracked.values()]);
  if (text === written) return;
  const tmp = procsFile + ".tmp";
  try {
    try { fs.unlinkSync(tmp); } catch {}
    const fd = fs.openSync(tmp, C.O_WRONLY | C.O_CREAT | C.O_EXCL | NOFOLLOW, 0o600);
    try { fs.writeSync(fd, text); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, procsFile);
    written = text;
  } catch {}
}
function scan(then) {
  if (scanning) { if (then) setTimeout(() => scan(then), 20); return; }
  scanning = true;
  table((rows) => {
    scanning = false;
    if (rows) {
      const by = new Map(rows.map((r) => [r.pid, r]));
      for (const [pid, t] of tracked) { const r = by.get(pid); if (!r || r.start !== t.start) tracked.delete(pid); }
      for (let grew = true; grew; ) {
        grew = false;
        for (const r of rows) {
          if (r.pid === group || r.pid === psPid || tracked.has(r.pid)) continue;
          if (r.ppid === group || tracked.has(r.ppid)) { tracked.set(r.pid, { pid: r.pid, pgid: r.pgid, start: r.start }); grew = true; }
        }
      }
      save();
    }
    if (then) then();
  });
}
function killTracked(s) {
  for (const t of tracked.values()) {
    try { process.kill(t.pid, s); } catch {}
    if (t.pgid === t.pid && t.pgid !== group) { try { process.kill(-t.pgid, s); } catch {} }
  }
}
function end() {
  if (ending) return;
  ending = true;
  scan(() => { killTracked("SIGTERM"); sig("SIGTERM"); });
  setTimeout(() => {
    if (!runnerExited) tell("kill");
    // A table read that hangs does not hold the kill back for long.
    const last = setTimeout(() => { killTracked("SIGKILL"); sig("SIGKILL"); }, 2000);
    scan(() => { clearTimeout(last); killTracked("SIGKILL"); sig("SIGKILL"); });
  }, grace);
}
function run() {
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(s, end);
  setTimeout(() => { tell("deadline"); end(); }, seconds * 1000);
  const runner = spawn(cmd, args, { stdio: "ignore" });
  runner.on("error", () => { tell("error"); end(); });
  runner.on("exit", (code) => { runnerExited = true; tell("exit " + (code === null ? "signal" : code)); end(); });
  scan();
  setInterval(() => scan(), trackMs);
}
`;

/** The run's tracked processes that are still the same processes. */
function leftover(evidence: string | undefined): Tracked[] {
  const list = readTracked(evidence);
  return list.length ? trackedAlive(list, processTable()) : [];
}

/**
 * Ends a run's processes: its group and every tracked descendant — SIGTERM,
 * then SIGKILL after the grace time. A group is only signalled when
 * {@link maySignal} allows it, a tracked process only while it is still the
 * same process. Resolves to whether the group and every tracked process are
 * gone.
 */
async function endRun(
  g: Pick<CrowdRun, "pgid" | "pgidStart" | "evidence">,
  graceMs: number,
  poll: number,
  o: { signal?: SuperviseOptions["signal"]; leaderless?: boolean; track?: { killed: boolean }; confirmed?: boolean } = {},
): Promise<boolean> {
  const signal = o.signal ?? sendSignal;
  const groupLive = () => g.pgid !== undefined && groupAlive(g.pgid);
  const done = () => !groupLive() && leftover(g.evidence).length === 0;
  // Set once the group was confirmed as this run's (by the caller, just before, or here when signalled).
  let signalled = !!o.confirmed;
  for (const [sig, wait] of [["SIGTERM", graceMs], ["SIGKILL", graceMs]] as const) {
    const live = leftover(g.evidence);
    const glive = groupLive();
    if (!glive && !live.length) return true;
    const mayGroup = glive && maySignal(checkGroup(g), !!o.leaderless, pidAlive(g.pgid!));
    // A group confirmed and signalled before whose leader (the holder) has exited while the
    // rest of it is still dying: it is waited out below, never signalled again unconfirmed.
    const draining = glive && !mayGroup && signalled && !pidAlive(g.pgid!);
    if (glive && !mayGroup && !draining) return false;
    if (sig === "SIGKILL" && o.track) o.track.killed = true;
    for (const t of live) {
      signal({ pid: t.pid }, sig);
      if (t.pgid === t.pid && t.pgid !== g.pgid) signal({ group: t.pgid }, sig);
    }
    if (mayGroup) {
      signal({ group: g.pgid! }, sig);
      signalled = true;
    }
    const until = Date.now() + wait;
    while (Date.now() < until && !done()) await sleep(Math.max(poll, 50));
  }
  return done();
}

/**
 * Whether the target machine may be read for run `id` now (capacity 2.1): `targetRoom` on, the crowd
 * on, and the run neither stopping nor ended. Asked before every SSH login, so Stop, `crowd off` or
 * `crowd settings set targetRoom off` ends the logins of a running run too. Never throws.
 */
export function targetReadsAllowed(id: string, file: string, settings: () => Pick<CrowdSettings, "targetRoom"> = readCrowdSettings): boolean {
  try {
    if (!settings().targetRoom) return false;
    const doc = readCrowd(file);
    const r = doc.runs.find((x) => x.id === id);
    return !doc.off && !!r && r.state !== "stopping" && r.state !== "ended";
  } catch {
    return false;
  }
}

/** Ends the record (a stop asked for before is the reason); a store that cannot be written is said, not thrown. */
function finish(id: string, file: string, reason: StopReason, now = new Date(), extra: Partial<Pick<CrowdRun, "load" | "routesHit" | "note" | "generator" | "targetMachine" | "timings">> = {}): boolean {
  try {
    withCrowd(file, (doc) => {
      const r = doc.runs.find((x) => x.id === id);
      if (!r) return;
      if (r.state === "ended") {
        // A stop wrote the end first (it does not wait for a slow closing reading): what this
        // supervisor measured is still the run's, and nothing else writes it.
        if (extra.generator && !r.generator) r.generator = extra.generator;
        if (extra.targetMachine && !r.targetMachine) r.targetMachine = extra.targetMachine;
        if (extra.timings && !r.timings) r.timings = extra.timings;
        return;
      }
      r.state = "ended";
      r.endedAt = now.toISOString();
      r.stopReason = r.stopReason ?? reason;
      if (extra.load) r.load = extra.load;
      if (extra.routesHit) r.routesHit = extra.routesHit;
      if (extra.note && !r.note) r.note = note(extra.note);
      if (extra.generator) r.generator = extra.generator;
      if (extra.targetMachine) r.targetMachine = extra.targetMachine;
      if (extra.timings) r.timings = extra.timings;
    });
    return true;
  } catch (e) {
    say(`${id}: the end of the run could not be recorded (${message(e)})`);
    return false;
  }
}

/** Ends a run that never started; the reason is said and kept on the record. */
function endUnstarted(r: CrowdRun, reason: StopReason, why: string): null {
  r.state = "ended";
  r.stopReason = r.stopReason ?? reason;
  r.endedAt = new Date().toISOString();
  r.note = r.note ?? note(`not started: ${why}`);
  say(`${r.id} not started: ${why}`);
  return null;
}

/** Ends a still-starting run without a published group under the lock; anything else is left as it is. */
function refuseStart(id: string, file: string, reason: StopReason, why: string): void {
  try {
    withCrowd(file, (doc) => {
      const r = doc.runs.find((x) => x.id === id);
      // A holder that wrote its identity (a supervisor that died after the spawn) keeps the row for stop and reap.
      if (r && r.state === "starting" && r.pgid === undefined && checkGroup(groupOf(r)) === "gone") endUnstarted(r, reason, why);
    });
  } catch (e) {
    say(`${id} not started: ${why}; the record was not updated (${message(e)})`);
  }
}

/**
 * The visit check at start time on the bytes the runner will read: the file's
 * sha-256 must still be the card's, and its source must pass `checkVisit`.
 * Returns the sha checked, or why the run may not start.
 */
export function visitRefusal(run: Pick<CrowdRun, "project" | "visit">): { sha: string } | { refused: string } {
  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(path.join(run.project, ...run.visit.file.split("/")));
  } catch (e) {
    return { refused: `the visit file ${run.visit.file} could not be read (${(e as NodeJS.ErrnoException).code ?? message(e)})` };
  }
  const sha = crypto.createHash("sha256").update(bytes).digest("hex");
  if (sha !== run.visit.sha) return { refused: `the visit file ${run.visit.file} changed since the ask (its sha-256 differs)` };
  const v = checkVisit(bytes.toString("utf8"));
  if ("refused" in v) return { refused: `the visit file ${run.visit.file} is refused: ${v.refused}` };
  return { sha };
}

/**
 * Runs run `id`, which must be `starting`. `runner` is a fixed command or a
 * factory given the proxy's port and the evidence folder. Returns the run as it
 * ended (or as it was, when it was not started here).
 */
export async function superviseRun(id: string, runner: RunnerCommand | RunnerFactory, o: SuperviseOptions = {}): Promise<CrowdRun | null> {
  const file = o.file ?? CROWD_FILE;
  const grace = o.graceMs ?? GRACE_MS;
  const poll = o.pollMs ?? POLL_MS;
  const check = o.check ?? checkStart;
  const recordsTimeout = o.recordsTimeoutMs ?? RECORDS_TIMEOUT_MS;
  const recordsStall = o.recordsStallMs ?? RECORDS_STALL_MS;
  const unsupported = crowdSupported(o.platform);

  // ---- 1. before the lock: every slow step -------------------------------------------
  const pre = findRun(id, file);
  // Not starting: a stop came first, another supervisor launched it, or it was never answered.
  if (!pre || pre.state !== "starting" || pre.pgid !== undefined) return pre;
  // Another supervisor, alive as the process recorded, owns it.
  const other = pre.pid !== undefined && pre.pid !== process.pid && !supervisorGone(pre);
  if (other) return pre;
  // A holder was spawned already (its supervisor died before publishing the group): stop and reap own that row.
  if (readHolder(pre.evidence)) return pre;
  const off = readCrowd(file).off;
  const why = off ? null : unsupported ?? check(pre);
  if (off) return refuseStart(id, file, "crowd-off", "crowd is off"), findRun(id, file);
  if (why) return refuseStart(id, file, "runner-failed", why), findRun(id, file);
  const visit = visitRefusal(pre);
  if ("refused" in visit) return refuseStart(id, file, "runner-failed", visit.refused), findRun(id, file);
  const myStart = processStart(process.pid);
  if (!myStart) return refuseStart(id, file, "runner-failed", "the supervisor's own process could not be identified"), findRun(id, file);
  // The generator's facts, the target's addresses and its room before the first request (capacity 1.1, CA3):
  // read before the gate proxy exists, so nothing can have reached the target yet.
  const recorder = (o.generator ?? ((host: string) => new GeneratorRecorder({ host })))(pre.host);
  await recorder.begin();
  // The target machine's room over the owner's SSH login (capacity 2.1): started here, never waited for.
  const targetRec = (o.target ?? ((host: string) => targetRecorderFor(host, readCrowdSettings(), { allowed: () => targetReadsAllowed(id, file) })))(pre.host);
  targetRec?.begin();

  const proxyRecords: ProxyRecord[] = [];
  let proxy: CrowdProxy;
  try {
    proxy = await (o.startProxy ?? ((allowed, onRecord) => startCrowdProxy({ allowed, onRecord })))(allowedHostsFor(pre), (r) => {
      if (proxyRecords.length < MAX_RECORDS) proxyRecords.push(r);
    });
  } catch (e) {
    return refuseStart(id, file, "runner-failed", `the gate proxy could not start (${message(e)})`), findRun(id, file);
  }
  const closeProxy = async () => {
    try {
      await proxy.close();
    } catch (e) {
      say(`${id}: the gate proxy did not close cleanly (${message(e)})`);
    }
  };

  let evidence: string;
  let command: RunnerCommand;
  try {
    evidence = makeEvidence(id, file);
    const made = typeof runner === "function" ? runner(pre, { proxyPort: proxy.port, evidence }) : runner;
    if ("refused" in made) throw new Error(made.refused);
    command = made;
    for (const [name, text] of Object.entries(command.files ?? {})) writeEvidenceFile(evidence, name, text);
    // The reporter appends to a file made here, a regular file, never one planted through a symlink.
    writeEvidenceFile(evidence, VISITS_FILE, "");
  } catch (e) {
    await closeProxy();
    const used = e instanceof CrowdEvidenceUsed || e instanceof CrowdEvidenceOutside;
    refuseStart(id, file, "runner-failed", used ? message(e).replace(/^crowd: /, "") : `the runner could not be prepared (${message(e).replace(/^crowd: /, "")})`);
    return findRun(id, file);
  }

  // ---- 2a. under the lock: the launch is published before anything is spawned -------------
  // This supervisor's identity and the evidence folder (where the holder writes its own
  // identity as its first act) are in the store before the spawn: a supervisor that dies
  // between the spawn and the publication of the group leaves a row a stop can follow.
  let launching: boolean;
  try {
    launching = withCrowd(file, (doc) => {
      const r = doc.runs.find((x) => x.id === id);
      if (!r || r.state !== "starting" || r.pgid !== undefined) return false;
      if (r.pid !== undefined && r.pid !== process.pid && r.pid !== pre.pid) return false;
      r.pid = process.pid;
      r.pidStart = myStart;
      r.evidence = evidence;
      return true;
    });
  } catch (e) {
    await closeProxy();
    say(`${id} not started: the launch could not be recorded (${message(e)})`);
    return findRun(id, file);
  }
  if (!launching) {
    await closeProxy();
    return findRun(id, file);
  }

  // ---- 2b. under the lock: re-check, spawn, publish ------------------------------------
  let child: ChildProcess | undefined;
  let claimed: CrowdRun | null;
  try {
    claimed = withCrowd(file, (doc) => {
      const r = doc.runs.find((x) => x.id === id);
      if (!r || r.pgid !== undefined) return null;
      // The launch published above is no longer this one's: another supervisor owns the run.
      if (r.pid !== process.pid || r.evidence !== evidence) return null;
      // A stop that came after the launch was published: nothing was spawned, so the run ends here.
      if (r.state === "stopping") return endUnstarted(r, r.stopReason ?? "stopped", "a stop came before the launch");
      if (r.state !== "starting") return null;
      if (doc.off) return endUnstarted(r, "crowd-off", "crowd is off");
      if (r.visit.sha !== visit.sha || r.visit.file !== pre.visit.file) return endUnstarted(r, "runner-failed", "the run's visit changed while it was being started");
      child = spawn(process.execPath, ["-e", HOLDER, JSON.stringify([r.load.planned.seconds, grace, command.cmd, command.args, path.join(evidence, PROCS_FILE), TRACK_MS, path.join(evidence, HOLDER_FILE), process.pid])], {
        cwd: r.project || undefined,
        detached: true,
        stdio: ["pipe", "pipe", "ignore"],
        windowsHide: true,
        env: { ...process.env, ...command.env, AGENT_NEXUS_CROWD_RUN: id, AGENT_NEXUS_CROWD_EVIDENCE: evidence },
      });
      child.once("error", () => undefined);
      child.stdin?.on("error", () => undefined);
      if (child.pid === undefined) return endUnstarted(r, "runner-failed", "the runner could not be spawned");
      o.afterSpawn?.({ pid: child.pid, evidence });
      const start = processStart(child.pid);
      if (!start) {
        killGroup(child.pid, "SIGKILL");
        return endUnstarted(r, "runner-failed", "the runner's process could not be identified, so it could not be stopped safely");
      }
      r.pid = process.pid;
      r.pidStart = myStart;
      r.pgid = child.pid;
      r.pgidStart = start;
      r.evidence = evidence;
      if (command.runner) r.runner = { ...command.runner };
      r.startedAt = new Date().toISOString();
      r.state = "running";
      return { ...r };
    });
  } catch (e) {
    // The store failed around the spawn: whatever was spawned is ended now, never left without a record.
    (child as ChildProcess | undefined)?.stdin?.end();
    const pid = (child as ChildProcess | undefined)?.pid;
    if (pid !== undefined) {
      killGroup(pid, "SIGKILL");
      const until = Date.now() + Math.max(grace, 1000);
      while ((groupAlive(pid) || leftover(evidence).length) && Date.now() < until) {
        for (const t of leftover(evidence)) sendSignal({ pid: t.pid }, "SIGKILL");
        await sleep(20);
      }
      if (groupAlive(pid)) say(`${id}: runner group ${pid} is still alive after a failed store write; check manually (ps -g ${pid})`);
    }
    await closeProxy();
    say(`${id}: ${message(e)}`);
    finish(id, file, "runner-failed", new Date(), { note: `the start could not be recorded (${message(e)})` });
    return findRun(id, file);
  }
  if (!claimed || !child) {
    // A holder spawned but not published hears EOF instead of "go" and starts no runner.
    (child as ChildProcess | undefined)?.stdin?.end();
    await closeProxy();
    return findRun(id, file);
  }

  // ---- 3. the run ---------------------------------------------------------------------
  const holder = child as ChildProcess;
  // The group is published: the holder may start the runner now.
  holder.stdin?.end("go\n");
  recorder.running();
  targetRec?.running();
  const g = { pgid: claimed.pgid!, pgidStart: claimed.pgidStart!, evidence };
  const startedAt = Date.parse(claimed.startedAt!);
  const deadline = startedAt + claimed.load.planned.seconds * 1000;
  let holderGone = false;
  let runnerCode: string | null = null;
  let holderDeadline = false;
  let holderKilled = false;
  let holderClosed = false;
  holder.once("exit", () => {
    holderGone = true;
  });
  holder.once("close", () => {
    holderClosed = true;
  });
  let buffered = "";
  holder.stdout?.setEncoding("utf8");
  holder.stdout?.on("data", (chunk: string) => {
    buffered += chunk;
    for (let i = buffered.indexOf("\n"); i >= 0; i = buffered.indexOf("\n")) {
      const line = buffered.slice(0, i).trim();
      buffered = buffered.slice(i + 1);
      if (line === "deadline") holderDeadline = true;
      else if (line.startsWith("exit ")) runnerCode = line.slice(5);
      else if (line === "error") runnerCode = "error";
      else if (line === "kill") holderKilled = true;
    }
  });
  holder.stdout?.on("error", () => undefined);

  // The reporter's records, read while the run is live (CD7 stop conditions).
  const visits = path.join(evidence, VISITS_FILE);
  const tail = new RecordTail(visits);
  const records: CrowdRecord[] = [];
  let lastRecordAt = startedAt;
  const take = (more: CrowdRecord[]) => {
    if (more.length) lastRecordAt = Date.now();
    for (const x of more) if (records.length < MAX_RECORDS) records.push(x);
  };
  const recent = (now: number): CrowdRecord[] => {
    let i = records.length;
    while (i > 0 && records[i - 1]!.at >= now - 60_000) i--;
    return records.slice(i);
  };
  /**
   * The reporter's file is still a regular file, or why not. Checked before every
   * read, so a FIFO swapped in never reaches a blocking open: lstat, then an open
   * that neither follows a symlink nor waits for a FIFO's writer, then fstat.
   */
  const visitsTrouble = (): string | null => {
    const replaced = "the runner's records file was replaced by something that is not a file";
    try {
      if (!fs.lstatSync(visits).isFile()) return replaced;
    } catch {
      return "the runner's records file disappeared";
    }
    let fd: number;
    try {
      fd = fs.openSync(visits, fs.constants.O_RDONLY | NONBLOCK | NOFOLLOW);
    } catch {
      return replaced;
    }
    try {
      return fs.fstatSync(fd).isFile() ? null : replaced;
    } catch {
      return replaced;
    } finally {
      fs.closeSync(fd);
    }
  };
  /** The records appended since the last read; nothing is read from a file that is not a regular file. */
  const readRecords = (): string | null => {
    const t = visitsTrouble();
    if (t) return t;
    take(tail.read());
    return tail.trouble ? `the runner's record file was replaced: ${tail.trouble}` : null;
  };
  /** A runner whose records do not arrive (missing, replaced, or stalled) while it lives. */
  const stalled = (now: number): string | null => {
    const t = visitsTrouble();
    if (t) return t;
    if (!records.length && now - startedAt >= recordsTimeout) return `the runner wrote no record within ${Math.round(recordsTimeout / 1000)} s`;
    if (records.length && now - lastRecordAt >= recordsStall) return `the runner's records stopped arriving (none for ${Math.round(recordsStall / 1000)} s)`;
    return null;
  };

  // At the planned end the run ends `planned-end`; it becomes `ceiling` when the runner had to be SIGKILLed.
  let reason: StopReason | null = null;
  let stopNote: string | null = null;
  let atDeadline = false;
  const stopping = (why: StopReason) => {
    try {
      withCrowd(file, (doc) => {
        const r = doc.runs.find((x) => x.id === id);
        if (r && isActive(r)) {
          r.state = "stopping";
          r.stopReason = r.stopReason ?? why;
        }
      });
    } catch (e) {
      // The stop goes on: ending the group never waits on the store.
      say(`${id}: ${message(e)}`);
    }
  };
  while (!holderGone) {
    await sleep(Math.max(1, Math.min(poll, deadline - Date.now())));
    if (holderGone) break;
    if (Date.now() >= deadline || holderDeadline) {
      reason = "planned-end";
      atDeadline = true;
      break;
    }
    const trouble = readRecords();
    const now = Date.now();
    const tripped = trouble ? null : evaluateStops(recent(now), now, proxy.stats());
    const stall = tripped ? null : (trouble ?? stalled(now));
    if (tripped || stall) {
      reason = tripped ? tripped.reason : "runner-failed";
      if (stall) stopNote = stall;
      say(`${id}: stopping (${reason}): ${tripped ? tripped.detail : stall}`);
      stopping(reason);
      break;
    }
    const doc = readCrowd(file);
    const r = doc.runs.find((x) => x.id === id);
    if (!r || r.state === "stopping" || r.state === "ended") {
      reason = r?.stopReason ?? "stopped";
      break;
    }
    if (doc.off) {
      reason = "crowd-off";
      break;
    }
  }
  if (reason === null && holderDeadline) {
    reason = "planned-end";
    atDeadline = true;
  }
  const endedAt = Date.now();

  // The processes are ended first; the record follows, and a store error never skips the end.
  const track = { killed: false };
  const endOpts = { ...(o.signal ? { signal: o.signal } : {}), leaderless: true, track };
  let gone = await endRun(g, grace, Math.min(poll, 50), endOpts);
  // The holder's last lines (`exit`, `kill`) are read before the outcome is decided.
  for (const until = Date.now() + 1000; gone && !holderClosed && Date.now() < until; ) await sleep(10);
  readRecords();
  // The last batch counts too: a refusal or a runner failure written just before the end is not lost.
  const last = evaluateStops(records, endedAt, proxy.stats());
  if (last && (reason === null || reason === "planned-end")) reason = last.reason;
  if (atDeadline && reason === "planned-end" && (holderKilled || track.killed)) reason = "ceiling";
  // A runner that ended by itself ended well only when it exited 0 (an `end` record does not outweigh a non-zero exit).
  const outcome: StopReason = reason ?? (runnerCode === "0" || (runnerCode === null && records.some((x) => x.t === "end")) ? "planned-end" : "runner-failed");
  if (reason === null && outcome === "runner-failed" && !stopNote) stopNote = runnerCode === null ? "the runner ended without saying how" : `the runner exited with ${runnerCode}`;
  const stats = proxy.stats();
  const asRun = asRunOf(claimed.load.planned, (endedAt - startedAt) / 1000, stats);
  const routesHit = routesOf(stats.paths);

  for (let i = 0; !gone && i < END_RETRIES; i++) {
    if (i === 0) {
      say(`${id}: the run's processes are still alive after the grace time; trying again (check: ps -g ${g.pgid})`);
      try {
        withCrowd(file, (doc) => {
          const r = doc.runs.find((x) => x.id === id);
          if (r && isActive(r)) {
            r.state = "stopping";
            r.stopReason = r.stopReason ?? outcome;
          }
        });
      } catch (e) {
        say(`${id}: ${message(e)}`);
      }
    }
    await sleep(Math.max(grace, 250));
    gone = await endRun(g, grace, 50, endOpts);
  }
  if (!gone) {
    // The proxy stays the browser's only way out while its processes may live; it goes with this process.
    say(`${id}: the run's processes are still alive; stop them by hand (ps -g ${g.pgid}; ${path.join(evidence, PROCS_FILE)} lists the others)`);
    await closeProxy();
    await recorder.end();
    await targetRec?.end();
    return findRun(id, file);
  }
  await closeProxy();
  // After the last request: the runner's processes are gone and the proxy is closed.
  const [generator, targetMachine] = await Promise.all([recorder.end(), targetRec?.end()]);
  const timings = timingsOf(records);
  finish(id, file, outcome, new Date(), { load: { ...claimed.load, asRun }, ...(routesHit ? { routesHit } : {}), ...(stopNote ? { note: stopNote } : {}), generator, ...(targetMachine ? { targetMachine } : {}), ...(timings ? { timings } : {}) });
  return findRun(id, file);
}

/**
 * Stops run `id`: marks it stopping with `reason`, ends its processes (the
 * runner group and every tracked descendant; SIGTERM, then SIGKILL after the
 * grace time) and ends the record once they are verified gone. Works without
 * the supervisor. `stopped` is false — with what to do in `message` — when a
 * process is still alive after the grace time or the group cannot be confirmed
 * to be this run's; the run is then not ended.
 */
export async function stopRun(id: string, o: SuperviseOptions & { reason?: StopReason } = {}): Promise<{ stopped: boolean; message: string }> {
  const file = o.file ?? CROWD_FILE;
  const grace = o.graceMs ?? GRACE_MS;
  const sig = o.signal ? { signal: o.signal } : {};
  const pre: CrowdRun | null = readCrowd(file).runs.find((x) => x.id === id) ?? null;
  if (!pre) return { stopped: false, message: `no crowd run ${id}` };
  if (!isActive(pre)) return { stopped: false, message: `${id} is not running (${pre.state})` };
  let r: CrowdRun | null;
  try {
    r = withCrowd(file, (doc) => {
      const x = doc.runs.find((y) => y.id === id);
      if (!x || !isActive(x)) return x ? { ...x } : null;
      x.state = "stopping";
      x.stopReason = x.stopReason ?? o.reason ?? "stopped";
      return { ...x };
    });
  } catch (e) {
    // The stop could not be recorded, so its outcome is not known: the processes this run
    // can be confirmed to own are still ended, but the answer is never "stopped" from a row
    // read before the lock (a supervisor that does not see the stop may go on).
    const now = findRun(id, file);
    if (now && isActive(now)) {
      const g = groupOf(now);
      if (g.pgid === undefined || checkGroup(g) !== "unconfirmed") await endRun(g, grace, 50, sig);
    }
    return { stopped: false, message: `${id}: the stop could not be recorded (${message(e)}), so it may still be running; check manually (agent-nexus crowd show ${id})` };
  }
  if (!r) return { stopped: false, message: `no crowd run ${id}` };
  if (r.state === "ended") return { stopped: true, message: `${id} stopped` };
  // A row whose group was never published (its supervisor died between the spawn and the
  // publication) is followed through the holder's own record in the evidence folder.
  const g = groupOf(r);
  const check = g.pgid !== undefined ? checkGroup(g) : "gone";
  if (check === "unconfirmed")
    return {
      stopped: false,
      message: `${id}: could not confirm that process group ${g.pgid} is still this run's runner (its leader is gone or is another process), so nothing was signalled; check manually (ps -g ${g.pgid})`,
    };
  // Confirmed ours just now: if its leader (the holder) exits on its own while the rest of the
  // group is still dying, the group is waited out rather than reported as "could not confirm".
  if (!(await endRun(g, grace, 50, { ...sig, confirmed: check === "ours" })))
    return { stopped: false, message: `${id}: the run's processes are still running after the grace time; check manually (ps -g ${g.pgid}${r.evidence ? `; ${path.join(r.evidence, PROCS_FILE)} lists the others` : ""})` };
  // Nothing of the run is left. A live supervisor writes the end itself (with what the run did),
  // and one still launching finds the stop under the lock and spawns nothing; give it a moment.
  if (r.pid !== undefined && r.pid !== process.pid && !supervisorGone(r)) {
    const until = Date.now() + grace + 2000;
    while (Date.now() < until && findRun(id, file)?.state !== "ended") await sleep(25);
  }
  try {
    withCrowd(file, (doc) => {
      const x = doc.runs.find((y) => y.id === id);
      if (!x || x.state === "ended") return;
      x.state = "ended";
      x.endedAt = new Date().toISOString();
      x.stopReason = x.stopReason ?? o.reason ?? "stopped";
    });
  } catch (e) {
    return { stopped: false, message: `${id}: its processes are gone, but the end could not be recorded (${message(e)}); check manually (agent-nexus crowd show ${id})` };
  }
  return { stopped: true, message: `${id} stopped` };
}

/**
 * Ends runs whose supervisor is gone (`supervisor-lost`) and their processes;
 * a run is ended only once its processes are verified gone. Returns the lost
 * runs as they are now.
 */
export async function reapLost(o: SuperviseOptions & { alive?: (pid: number) => boolean } = {}): Promise<CrowdRun[]> {
  const file = o.file ?? CROWD_FILE;
  const grace = o.graceMs ?? GRACE_MS;
  // Liveness is read before the lock (no process table read while the store is locked).
  const live = o.alive ? null : livenessSnapshot(readCrowd(file));
  const lost = withCrowd(file, (doc) => (live ? markLostRuns(doc, live.alive, new Date(), live.group, live.startOf) : markLostRuns(doc, o.alive)));
  for (const r of lost) {
    if (r.state === "ended") continue;
    const g = groupOf(r);
    const check = g.pgid !== undefined ? checkGroup(g) : "gone";
    if (check === "unconfirmed") {
      say(`${r.id}: could not confirm that process group ${g.pgid} is still this run's runner; check manually (ps -g ${g.pgid})`);
      continue;
    }
    if (await endRun(g, grace, 50, { ...(o.signal ? { signal: o.signal } : {}), confirmed: check === "ours" })) finish(r.id, file, "supervisor-lost");
    else say(`${r.id}: the run's processes are still running after the grace time; check manually (ps -g ${g.pgid})`);
  }
  return lost.map((r) => findRun(r.id, file) ?? r);
}

/**
 * The kill switch: refuses asks and starts from now on, and stops every active
 * run. `failed` names every stop that could not be verified, and `error` a
 * flag that could not be saved; both mean the person has to look.
 */
export async function crowdOff(o: SuperviseOptions = {}): Promise<{ stopped: string[]; failed: string[]; error?: string }> {
  const file = o.file ?? CROWD_FILE;
  let error: string | undefined;
  try {
    setOff(true, file);
  } catch (e) {
    error = message(e);
  }
  const active = readCrowd(file).runs.filter(isActive);
  const results = await Promise.all(active.map(async (r) => ({ id: r.id, ...(await stopRun(r.id, { ...o, reason: "crowd-off" })) })));
  return {
    stopped: results.filter((x) => x.stopped).map((x) => x.id),
    failed: results.filter((x) => !x.stopped).map((x) => x.message),
    ...(error ? { error } : {}),
  };
}

/**
 * After `answer --start` launched the supervisor: waits (bounded) until the
 * record shows the run running — or ended, with the reason it did not start.
 */
export async function awaitStart(id: string, o: { file?: string; waitMs?: number; pollMs?: number } = {}): Promise<{ started: CrowdRun } | { refused: string } | { pending: string }> {
  const file = o.file ?? CROWD_FILE;
  const until = Date.now() + (o.waitMs ?? 15_000);
  for (;;) {
    const r = findRun(id, file);
    if (!r) return { refused: `${id} is gone from the store` };
    // Started means spawned: a start time and a published group. A stop before the start is not one.
    if (r.startedAt && r.pgid !== undefined && (r.state === "running" || r.state === "stopping" || r.state === "ended")) return { started: r };
    if (r.state === "ended") return { refused: r.note ?? `it ended (${r.stopReason ?? "no reason recorded"})` };
    if (Date.now() >= until) return { pending: `${id} is still ${r.state}; see agent-nexus crowd show ${id}` };
    await sleep(o.pollMs ?? 100);
  }
}

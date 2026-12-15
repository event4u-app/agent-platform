// Two-environments 1.5: a docker command outlives the process that began it. A SIGKILL of that
// process leaves its `docker` child running (reparented), and a `docker exec` client that dies
// leaves its process in the container running too. So every docker command this process runs is
// recorded under the home before it is spawned, its pid added as it spawns, and the record removed
// when it ends; a record whose owner is gone while its command still runs is a command left running.
// A start waits for one that names its Compose project or one of its databases, until the time the
// command was given ends, and refuses with the reason past that; the other acts refuse at once.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { DEFAULT_TIMEOUT_MS, type Engine, engineUnanswered } from "./engine.js";
import { busy, engineDown, EnvError, EXIT, refused } from "./errors.js";
import { guardCheck, type GuardInput } from "./guard.js";
import { alive, type Env, layout, openHome, readJson, writeGuarded } from "./home.js";

export interface CommandRecord {
  schema: 1;
  /** The process that runs the command and removes the record when it ends. */
  owner: number;
  /** The command's own process, once spawned; null between the record and the spawn. */
  pid: number | null;
  /** When it was recorded, by the wall clock: a live process with its pid that began later is another one. */
  at: number;
  /** When the time it was given (its timeout) ends, by the run's clock (ms). */
  until: number;
  /** `docker <args>`, or a notice when the guard withheld them (such a record names every resource). */
  args: string[] | null;
}

const WITHHELD = null;
const STORE = "environment.commands";

/**
 * The engine of one CLI run with every command recorded (a home that does not exist yet records nothing: there is no
 * environment to protect). The record is written before the spawn, so a process killed between the two still leaves it.
 */
export function recording(inner: Engine, env: Env, now: () => Date, guard?: GuardInput): Engine {
  /** Records `args` while `go` runs them; `timeoutMs` is the time they are given. */
  async function recorded<T>(args: readonly string[], timeoutMs: number, go: (started: (pid: number) => void) => Promise<T>): Promise<T> {
    const home = openHome(env, false);
    if (!home) return go(() => undefined);
    const file = path.join(layout(home).commands, `${process.pid}-${randomBytes(6).toString("hex")}.json`);
    let stored: string[] | null = [...args];
    try {
      guardCheck(STORE, args.join(" "), guard);
    } catch (e) {
      if (!(e instanceof EnvError)) throw e;
      stored = WITHHELD;
    }
    const rec: CommandRecord = { schema: 1, owner: process.pid, pid: null, at: Date.now(), until: now().getTime() + timeoutMs, args: stored };
    writeGuarded(STORE, file, `${JSON.stringify(rec)}\n`, guard);
    try {
      return await go((pid) => writeGuarded(STORE, file, `${JSON.stringify({ ...rec, pid })}\n`, guard));
    } finally {
      fs.rmSync(file, { force: true });
    }
  }
  const wrapped: Engine = {
    run: (args, opts = {}) =>
      recorded(args, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS, (mark) =>
        inner.run(args, {
          ...opts,
          started: (pid) => {
            mark(pid);
            opts.started?.(pid);
          },
        }),
      ),
  };
  const attach = inner.attach?.bind(inner);
  // A command on the terminal (a shell, an action a person follows) has no timeout of its own: it is given the longest
  // time a start gives a command, so one left running is waited for that long and then refused on.
  if (attach) wrapped.attach = (args, opts = {}) => recorded(args, ATTACH_MS, (mark) => attach(args, { started: (pid) => (mark(pid), opts.started?.(pid)) }));
  return wrapped;
}

/** The time a command on the terminal is given (the longest a start gives one: creating and starting the containers). */
export const ATTACH_MS = 1_800_000;

/** Seconds since a live process began; null when it cannot be read (not POSIX, or gone). */
function ageOf(pid: number): number | null {
  if (process.platform === "win32") return null;
  try {
    const out = execFileSync("ps", ["-o", "etime=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000 }).trim();
    const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(out);
    if (!m) return null;
    return Number(m[1] ?? 0) * 86_400 + Number(m[2] ?? 0) * 3_600 + Number(m[3]) * 60 + Number(m[4]);
  } catch {
    return null;
  }
}

/**
 * Whether `pid` is the process that was there at `at`: alive, and (where its age can be read) begun no later than that,
 * with a second of slack for the age's resolution. A pid the system gave to a later process is not it.
 */
export function sameProcess(pid: number, at: number): boolean {
  if (!alive(pid)) return false;
  const age = ageOf(pid);
  // Not readable (Windows, or ps missing): a live pid counts, the safe side.
  if (age === null) return true;
  return Date.now() - age * 1000 <= at + 2_000;
}

const flat = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * For a record whose pid was never written (its process was killed between the record and the spawn): whether a live
 * process runs exactly its arguments, after any program (`docker` or its full path). Null where the process table is
 * not read this way (Windows, or ps missing): the record then counts until its time ends.
 */
function runsArgs(args: readonly string[]): boolean | null {
  if (process.platform === "win32") return null;
  let out: string;
  try {
    out = execFileSync("ps", ["-axww", "-o", "args="], { encoding: "utf8", env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, maxBuffer: 64 << 20 });
  } catch {
    return null;
  }
  const want = ` ${flat(args.join(" "))}`;
  return out.split("\n").some((l) => flat(l).endsWith(want) && !/^\S*ps /.test(flat(l)));
}

export interface LeftRunning {
  file: string;
  rec: CommandRecord;
}

/**
 * The commands left running by a process that is gone, among those `names` picks out. A record of a gone owner whose
 * command ended is removed here; one whose command was never seen to spawn counts until the time it was given ends.
 */
export function leftRunning(env: Env, now: Date, names: (rec: CommandRecord) => boolean): LeftRunning[] {
  const home = openHome(env, false);
  if (!home) return [];
  const dir = layout(home).commands;
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out: LeftRunning[] = [];
  for (const f of files) {
    const file = path.join(dir, f);
    let rec: CommandRecord | null = null;
    try {
      rec = readJson<CommandRecord>(file);
    } catch {
      rec = null;
    }
    if (!rec || typeof rec.owner !== "number" || typeof rec.at !== "number" || typeof rec.until !== "number") {
      // Written whole (a rename), so one that cannot be read was not written by a run: removed once it is a minute old.
      try {
        if (Date.now() - fs.statSync(file).mtimeMs > 60_000) fs.rmSync(file, { force: true });
      } catch {
        // gone meanwhile
      }
      continue;
    }
    if (sameProcess(rec.owner, rec.at)) continue;
    const runs = rec.pid !== null ? sameProcess(rec.pid, rec.at) : (rec.args !== null ? runsArgs(rec.args) : null) ?? now.getTime() < rec.until;
    if (!runs) {
      fs.rmSync(file, { force: true });
      continue;
    }
    if (names(rec)) out.push({ file, rec });
  }
  return out;
}

/** Whether a command names `name` as a whole word: an argument that is it, or SQL and paths that hold it. Withheld arguments name everything. */
export function names(rec: CommandRecord, name: string): boolean {
  if (rec.args === null) return true;
  const word = new RegExp(`(^|[^A-Za-z0-9_$.-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_$.-]|$)`);
  return rec.args.some((a) => a === name || word.test(a));
}

/** A command's Compose project (`compose -p <name>`), or null. */
const projectOf = (rec: CommandRecord): string | null => {
  const a = rec.args ?? [];
  const i = a.indexOf("-p");
  return a[0] === "compose" && i > 0 ? (a[i + 1] ?? null) : null;
};

/** The commands left running against a Compose project or one of `databases`. */
export function leftOn(env: Env, now: Date, composeProject: string | null, databases: readonly string[]): LeftRunning[] {
  return leftRunning(env, now, (r) => r.args === null || (composeProject !== null && projectOf(r) === composeProject) || databases.some((d) => names(r, d)));
}

/** What a start or another act of an environment waits for or refuses on, from the records. */
export const leftWaiting = (env: Env, now: Date, composeProject: string | null, databases: readonly string[]): Waiting[] => leftOn(env, now, composeProject, databases).map(waiting);

/** Compose's options naming files: left out of what a person reads, they would fill it before the act shows. */
const FILE_OPTIONS = new Set(["-f", "--env-file", "--project-directory"]);

const short = (args: string[] | null): string => {
  if (args === null) return "its arguments were withheld";
  const shown = args.filter((a, i) => !FILE_OPTIONS.has(a) && !FILE_OPTIONS.has(args[i - 1] as string));
  const text = `docker ${shown.join(" ")}`;
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
};

/** Something a start waits for: a command left running, or a database client it left in the server container. */
export interface Waiting {
  /** The same thing on each look (a record's file, a container and pid). */
  key: string;
  /** When the time it was given ends, by the run's clock (ms). */
  until: number;
  /** It, in words. */
  what: string;
  /** How a person ends it. */
  end: string;
}

/** A command left running, as a start waits for it. */
export function waiting(c: LeftRunning): Waiting {
  return {
    key: c.file,
    until: c.rec.until,
    what: `a docker command left running by process ${c.rec.owner}, which is gone (${c.rec.pid === null ? "its own process unknown" : `process ${c.rec.pid}`}: ${short(c.rec.args)})`,
    end: c.rec.pid === null ? "Let it finish" : `Let it finish, or end it (kill ${c.rec.pid})`,
  };
}

/** A running one-off container (`docker compose run`), as the engine reports it. */
export interface OneOff {
  name: string;
  project: string;
  service: string;
  /** Config.Env: what it was given (`-e KEY=value` among them). */
  env: string[];
  /** State.StartedAt, ms; NaN when it cannot be read. */
  began: number;
}

/**
 * Two-environments 1.6: the running one-off containers (`docker compose run`) the label filters pick out. The engine
 * owns such a container, not the `docker compose run` client that began it: a group kill or a broken pipe that ends
 * the client leaves it running, and no command record shows it then. Null when the engine does not answer and
 * `downIsNone`; any other failed listing refuses with the reason (it is not taken as "none").
 */
export async function runningOneOffs(engine: Engine, labels: readonly string[], downIsNone = false): Promise<OneOff[] | null> {
  const ps = await engine.run(["ps", "-q", "--no-trunc", "--filter", "label=com.docker.compose.oneoff=True", ...labels.flatMap((l) => ["--filter", `label=${l}`])]);
  if (ps.code !== 0) {
    if (engineUnanswered(ps.stderr)) {
      if (downIsNone) return null;
      throw engineDown(`the container engine does not answer (${ps.stderr.trim()})`);
    }
    throw refused(`the running one-off containers could not be listed (docker ps: ${ps.stderr.trim()})`);
  }
  const ids = ps.stdout.split(/\s+/).filter(Boolean);
  if (!ids.length) return [];
  // One that ended between the two calls is missing from the answer, and docker says so ("No such object: <id>", exit
  // non-zero): it no longer runs. Anything else left out, or an answer that is not the list, is not taken as "none".
  const r = await engine.run(["inspect", ...ids]);
  const unread = (why: string): EnvError => refused(`the running one-off containers could not be read (docker inspect: ${why})`);
  let rows: { Id?: string; Name?: string; Config?: { Env?: string[] | null; Labels?: Record<string, string> | null }; State?: { Running?: boolean; StartedAt?: string } }[];
  try {
    rows = JSON.parse(r.stdout);
  } catch {
    throw unread(r.stderr.trim() || r.stdout.trim().slice(0, 200) || "no answer");
  }
  if (!Array.isArray(rows)) throw unread(r.stdout.trim().slice(0, 200));
  const seen = new Set(rows.map((c) => c.Id ?? ""));
  const missing = ids.filter((id) => ![...seen].some((x) => x === id || x.startsWith(id)));
  const gone = (id: string): boolean => new RegExp(`No such (object|container): ${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(r.stderr);
  if (missing.some((id) => !gone(id))) throw unread(r.stderr.trim() || `no answer for ${missing.join(", ")}`);
  // A failed exit is trusted only as far as docker explained it: every container it left out, gone.
  if (r.code !== 0 && !missing.length) throw unread(r.stderr.trim() || `exit ${r.code}`);
  // A running row is read only whole: without its name, Compose's labels or its env it could be a seed taken for another one-off.
  const whole = (c: (typeof rows)[number]): boolean => !!c.Name && !!c.Config?.Labels?.["com.docker.compose.service"] && !!c.Config.Labels["com.docker.compose.project"] && Array.isArray(c.Config.Env);
  const part = rows.find((c) => c.State?.Running && !whole(c));
  if (part) throw unread(`the answer for ${part.Id ?? part.Name ?? "a container"} leaves out its name, labels or env`);
  return rows
    .filter((c) => c.State?.Running)
    .map((c) => ({
      name: (c.Name ?? "").replace(/^\//, ""),
      project: c.Config?.Labels?.["com.docker.compose.project"] ?? "",
      service: c.Config?.Labels?.["com.docker.compose.service"] ?? "",
      env: c.Config?.Env ?? [],
      began: Date.parse(c.State?.StartedAt ?? ""),
    }));
}

/**
 * A one-off container as a start waits for it, given `ms` from the moment it began; `seed` names the template database
 * when it is a template build's seed. A start time that cannot be read gives it no time: refused at once rather than
 * waited for without end.
 */
export function oneOffWaiting(c: OneOff, ms: number, seed: string | null): Waiting {
  const began = Number.isFinite(c.began) ? new Date(c.began).toISOString() : "at a time that could not be read";
  return {
    key: `one-off ${c.name}`,
    until: Number.isFinite(c.began) ? c.began + ms : 0,
    what: seed ? `the seed container ${c.name} of a template build that still runs on ${seed} (service ${c.service}, begun ${began})` : `the one-off container ${c.name} of service ${c.service} that still runs in ${c.project} (begun ${began})`,
    end: `Let it finish, or end it (docker rm -f ${c.name})`,
  };
}

/** A database client a cut-off copy left in the server container, as a start waits for it. */
export function clientWaiting(container: string, database: string, c: { pid: number; command: string }, until: number): Waiting {
  const cmd = c.command.length > 160 ? `${c.command.slice(0, 157)}...` : c.command;
  return { key: `${container} ${c.pid}`, until, what: `a database client in ${container} that still works on ${database} (process ${c.pid} in the container: ${cmd})`, end: `Let it finish, or end it (docker exec ${container} kill ${c.pid})` };
}

/** What a start says when the server container's processes cannot be read (no shell or no /proc there). */
export const unreadable = (container: string, database: string): string =>
  `the processes in ${container} could not be read (no shell or no /proc there); a client a cut-off copy left working on ${database} there would not be seen`;

/** The other acts on an environment (stop, remove, switch, repair, share, lifetime, reset) refuse at once while one runs. */
export function refuseLeftOn(id: string, left: readonly Waiting[]): void {
  const w = left[0];
  if (w) throw busy(`${id}: ${w.what} still runs; no second command runs beside it. ${w.end}; agent-environment up ${id} waits for it`);
}

export interface WaitClock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

/**
 * A start waits for what `find` returns, one line for each when it is first seen, until nothing is left; past the
 * time one was given it refuses. `find` is asked again each second, so what ends is seen to end.
 */
export async function waitFor(id: string, find: () => Waiting[] | Promise<Waiting[]>, clock: WaitClock, said: (line: string) => void): Promise<void> {
  const seen = new Set<string>();
  for (;;) {
    const left = await find();
    if (!left.length) return;
    const late = left.find((w) => clock.now().getTime() >= w.until);
    if (late) throw new LeftRunningError(`${id} is not started: ${late.what} still runs past the time it was given (${new Date(late.until).toISOString()}); no second command runs beside it. ${late.end}, then start again`);
    for (const w of left) {
      if (seen.has(w.key)) continue;
      seen.add(w.key);
      said(`waiting for ${w.what}; it was given until ${new Date(w.until).toISOString()}, and nothing runs beside it`);
    }
    await clock.sleep(1_000);
  }
}

/** A start refused because something it would run beside is still running (exit busy: try again later). */
export class LeftRunningError extends EnvError {
  constructor(message: string) {
    super(EXIT.busy, message, { needs: "left-running" });
  }
}

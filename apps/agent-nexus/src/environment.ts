/**
 * The bridge to Agent Environment (road-to-environments-started-from-nexus 1.1): a separate
 * product with its own CLI, `agent-environment`, that starts a running copy of a project for a
 * tree. Nexus stores nothing about environments — no store table, no cache, no file. Every call
 * runs one `agent-environment … --json` and its answer is passed on; every value shown is read
 * again from `status --json`, so the window and the CLI never disagree on a deadline.
 *
 * The call: no shell, an argument array, values as `--name=value` (a value is never read as an
 * option), a timeout, an output cap, the caller's environment (so the product can tell a person
 * from an agent, its contract § Who may open) and a working folder: the folder the call names
 * (the product finds the manifest and the tree from it), else a neutral one, never Nexus's own.
 *
 * A start takes minutes, so `up` and `start` always run with `--detach`: the operation id comes
 * back at once, and the progress is read with `status <env> --json`, one short call per reading
 * (watchOperation), never by holding one call open past its timeout.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { agentSearchPath } from "./agent-path.js";
import { probeRoot } from "./other-product.js";
import { findOnPath } from "./tooling.js";

/** The Agent Environment contract this Nexus speaks; 2 adds sources, reachable and verified to a record. */
export const ENVIRONMENT_CONTRACT = 2;
/** Agent Environment answers Nexus still reads: 1 lacks the three statements, every other field is the same. */
export const ENVIRONMENT_CONTRACTS_READ: readonly number[] = [1, 2];
export const ENVIRONMENT_INSTALL = "npm install -g @event4u/agent-environment";
/** The capability `status --json` names when Agent Environment honours the removal claim; its `REMOVAL_CLAIM_CAPABILITY` is the same (a root test keeps them equal). */
export const REMOVAL_CLAIM_CAPABILITY = "removal-claim";
/** A read answers at once; nothing here waits on the container engine. */
export const READ_TIMEOUT_MS = 10_000;
/**
 * An act stops or recreates containers, and the product gives each engine call 120 s (a Compose
 * teardown, `logs`, `ps`); a call cut off before the product finished would leave its record
 * behind the engine, so an act gets more than that.
 */
export const ACT_TIMEOUT_MS = 180_000;
/**
 * `sweep` stops or removes every environment past its clock, one after another, and the product gives a single
 * Compose teardown 600 s; a sweep that removes several must not be cut off by this bridge first (the product's own
 * records would then lag the engine). 30 minutes covers three such teardowns plus the rest; the bridge never times
 * out before the product does, so nothing is killed half-way.
 */
export const SWEEP_TIMEOUT_MS = 30 * 60_000;
/**
 * `setup` clones every missing member of an environment repository and fetches the others, one after another, and
 * the product sets Git no timeout of its own; `setup --undo` checks and removes whole checkouts. A call this bridge
 * cuts off stops the product mid-clone and shows the person no result, so the bridge waits long: 30 minutes covers
 * several large clones over a slow line.
 */
export const SETUP_TIMEOUT_MS = 30 * 60_000;
/**
 * `run` carries a named action (a test suite, a migration) that the product lets run up to an hour when it
 * captures the output; the bridge waits a little longer, so the product's own limit is the one that ends it.
 */
export const RUN_TIMEOUT_MS = 65 * 60_000;
/**
 * `repair` recreates one part (`docker compose up --force-recreate <service>`), which the product gives the engine up
 * to 30 minutes for (an image pull or a slow build); the bridge waits a little longer, so the product's limit ends it.
 */
export const REPAIR_TIMEOUT_MS = 35 * 60_000;
/** Far above any status of one machine; a larger answer is not Agent Environment's. */
export const ENVIRONMENT_OUTPUT_CAP = 8 * 1024 * 1024;

/** How to start agent-environment: the program and the arguments before its own. */
export interface EnvironmentCommand {
  file: string;
  prefix: string[];
}

export type Unavailable = "timeout" | "failed" | "not-json" | "contract";

export type EnvironmentReply =
  | { kind: "absent" }
  | { kind: "unavailable"; reason: Unavailable }
  | { kind: "json"; exit: number; json: Record<string, unknown> };

/** The sub-commands that start an operation: always detached from here. */
const DETACHED = new Set(["up", "start"]);
/** Sub-commands that change an environment or the engine: the longer timeout. */
const ACTS = new Set(["up", "start", "stop", "remove", "switch", "reset", "share", "unshare", "sweep", "doctor", "logs"]);
const LIFETIME_CHANGES = ["--for", "--extend", "--keep", "--share-for"];

/**
 * agent-environment on a search PATH. On Windows npm installs a `.cmd` shim, which starts only
 * through cmd.exe; that is never used here (an argument would be read by the shell). The shim's
 * target, the package's `dist/index.js` beside it, is run with this node instead; a `.cmd`
 * without it counts as absent. The alias `agent-env` is not looked for: another package owns
 * that name on npm (the product's contract § Names).
 */
export function findEnvironment(
  searchPath: string,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
  node: string = process.execPath,
  onPath: (name: string, searchPath: string, platform: NodeJS.Platform) => string | null = findOnPath,
): EnvironmentCommand | null {
  if (platform !== "win32") {
    const found = onPath("agent-environment", searchPath, platform);
    // The call runs in another folder: a program found through a relative PATH entry is named absolutely.
    return found ? { file: path.resolve(found), prefix: [] } : null;
  }
  for (const dir of searchPath.split(";")) {
    if (!dir) continue;
    const exe = path.win32.join(dir, "agent-environment.exe");
    if (exists(exe)) return { file: exe, prefix: [] };
    if (exists(path.win32.join(dir, "agent-environment.cmd"))) {
      const entry = path.win32.join(dir, "node_modules", "@event4u", "agent-environment", "dist", "index.js");
      if (exists(entry)) return { file: node, prefix: [entry] };
    }
  }
  return null;
}

/**
 * Where agent-environment is looked for: the login PATH agents are found on. Under the isolated
 * test runner (its marker beside the probe root) only the PATH the caller gave, so no test
 * reaches an agent-environment installed on the developer's machine.
 */
export function environmentSearchPath(env: Record<string, string | undefined> = process.env): string {
  if (probeRoot(env, fs.existsSync)) return env.PATH ?? env.Path ?? "";
  return agentSearchPath();
}

/**
 * The arguments of one call: the command, positionals, `--json`, each value as `--name=value`
 * (a repeated option once per value), the switches, and `--detach` for a start.
 */
export function environmentArgs(
  command: string,
  positionals: readonly string[],
  values: Readonly<Record<string, string | readonly string[]>>,
  switches: readonly string[] = [],
): string[] {
  const opts = Object.entries(values).flatMap(([k, v]) => (typeof v === "string" ? [v] : [...v]).map((one) => `--${k}=${one}`));
  return [command, ...positionals, "--json", ...opts, ...switches.filter((s) => s !== "detach").map((s) => `--${s}`), ...(DETACHED.has(command) ? ["--detach"] : [])];
}

/** The timeout of one call: an act waits on the container engine, a read does not. */
export function timeoutFor(args: readonly string[]): number {
  const sub = args[0] ?? "";
  // A share preview (`share --preview`, `lifetime --share-for … --preview`) computes the facts and changes nothing.
  if ((sub === "share" || sub === "lifetime") && args.includes("--preview")) return READ_TIMEOUT_MS;
  if (sub === "sweep") return SWEEP_TIMEOUT_MS;
  if (sub === "run") return RUN_TIMEOUT_MS;
  if (sub === "repair") return REPAIR_TIMEOUT_MS;
  if (sub === "setup") return SETUP_TIMEOUT_MS;
  // Installing on a machine, a simulated machine's start and uninstalling move a runtime and containers: minutes.
  if (sub === "machine" && (args[1] === "install" || args[1] === "uninstall" || (args[1] === "add" && args.includes("--simulated")))) return SETUP_TIMEOUT_MS;
  // --reach asks every machine over SSH, 15 s each at most, at once; add and remove only write here.
  if (sub === "machine" && args[1] !== "list") return ACT_TIMEOUT_MS;
  if (sub === "machine" && args.includes("--reach")) return ACT_TIMEOUT_MS;
  // --all-machines reads every installed machine over SSH (15 s each, at once).
  if (sub === "status" && args.includes("--all-machines")) return ACT_TIMEOUT_MS;
  if (ACTS.has(sub)) return ACT_TIMEOUT_MS;
  if (sub === "settings" && (args[1] === "set" || args[1] === "unset")) return ACT_TIMEOUT_MS;
  // --services asks the engine for every part's state.
  if (sub === "status" && args.includes("--services")) return ACT_TIMEOUT_MS;
  if (sub === "lifetime" && args.some((a) => LIFETIME_CHANGES.some((f) => a === f || a.startsWith(`${f}=`)))) return ACT_TIMEOUT_MS;
  return READ_TIMEOUT_MS;
}

interface Spawned {
  status: number | null;
  stdout: string;
  timedOut: boolean;
  failed: boolean;
}

/** `terminal`: the person's own terminal keeps stdin and stderr (the typed id a `real` share asks for). */
export type EnvironmentSpawn = (cmd: EnvironmentCommand, args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number, terminal: boolean) => Spawned;

export const realSpawn: EnvironmentSpawn = (cmd, args, cwd, env, timeoutMs, terminal) => {
  const r = spawnSync(cmd.file, [...cmd.prefix, ...args], {
    cwd,
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: ENVIRONMENT_OUTPUT_CAP,
    windowsHide: true,
    // stdin closed unless a person's terminal asked: a `real` share asks there for the id; elsewhere it is refused, never hung.
    stdio: terminal ? ["inherit", "pipe", "inherit"] : ["ignore", "pipe", "pipe"],
  });
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return { status: r.status, stdout: r.stdout ?? "", timedOut: code === "ETIMEDOUT", failed: !!r.error };
};

export interface EnvironmentDeps {
  env?: NodeJS.ProcessEnv;
  find?: () => EnvironmentCommand | null;
  spawn?: EnvironmentSpawn;
  /** The folder the product resolves the manifest and the tree from; else a neutral one. */
  cwd?: string;
  timeoutMs?: number;
  /** The call may use the caller's terminal (stdin is one); only `share` asks there. */
  terminal?: boolean;
}

function start(deps: EnvironmentDeps): { cmd: EnvironmentCommand | null; env: NodeJS.ProcessEnv; spawn: EnvironmentSpawn; cwd: string } {
  const env = deps.env ?? process.env;
  const searchPath = deps.find ? "" : environmentSearchPath(env);
  const cmd = deps.find ? deps.find() : findEnvironment(searchPath);
  return { cmd, env: deps.find ? env : { ...env, PATH: searchPath }, spawn: deps.spawn ?? realSpawn, cwd: deps.cwd ?? os.tmpdir() };
}

/** The answer's JSON: the whole output, else its first line (a start's `accepted` event). */
function parse(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    const first = stdout.split(/\r?\n/).find((l) => l.trim() !== "");
    if (first === undefined) throw new Error("empty");
    return JSON.parse(first);
  }
}

/** One `agent-environment … --json` call, its answer checked against the contract. */
export function callEnvironment(args: string[], deps: EnvironmentDeps = {}): EnvironmentReply {
  const s = start(deps);
  if (!s.cmd) return { kind: "absent" };
  // Only the terminal's own share asks there; a preview asks nothing and the window's act carries its proof.
  const asks = args[0] === "share" && !args.includes("--preview") && !args.includes("--from-window");
  const r = s.spawn(s.cmd, args, s.cwd, s.env, deps.timeoutMs ?? timeoutFor(args), deps.terminal === true && asks);
  if (r.timedOut) return { kind: "unavailable", reason: "timeout" };
  if (r.failed || r.status === null) return { kind: "unavailable", reason: "failed" };
  let json: unknown;
  try {
    json = parse(r.stdout);
  } catch {
    return { kind: "unavailable", reason: r.status === 0 ? "not-json" : "failed" };
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { kind: "unavailable", reason: "not-json" };
  if (!ENVIRONMENT_CONTRACTS_READ.includes((json as { contract?: unknown }).contract as number)) return { kind: "unavailable", reason: "contract" };
  return { kind: "json", exit: r.status, json: json as Record<string, unknown> };
}

export type EnvironmentInstalled =
  | { installed: false }
  | { installed: true; version: string | null }
  | { installed: true; unavailable: Unavailable };

/** Whether agent-environment is there, speaks this contract, and its version (one call). */
export function environmentStatus(deps: EnvironmentDeps = {}): EnvironmentInstalled {
  const r = callEnvironment(["--version", "--json"], deps);
  if (r.kind === "absent") return { installed: false };
  if (r.kind === "unavailable") return { installed: true, unavailable: r.reason };
  if (r.exit !== 0) return { installed: true, unavailable: "failed" };
  return { installed: true, version: typeof r.json.version === "string" ? r.json.version : null };
}

/** One reading of a start's progress. */
export interface Reading {
  state: string;
  reason: string | null;
  op: string | null;
}

export type WatchEnd =
  | { kind: "ended"; state: string; json: Record<string, unknown> }
  | { kind: "gave-up"; state: string; json: Record<string, unknown> }
  /** Another operation took the environment over: how the watched one ended is not known here. */
  | { kind: "superseded"; op: string; json: Record<string, unknown> }
  | { kind: "absent" }
  | { kind: "unavailable"; reason: Unavailable }
  | { kind: "error"; exit: number; json: Record<string, unknown> };

export interface WatchDeps extends EnvironmentDeps {
  sleep?: (ms: number) => void;
  now?: () => number;
  intervalMs?: number;
  /** How long the watch goes on; a start past it is left running, the watch gives up. */
  maxMs?: number;
  /** The operation being watched (the `accepted` line's `op`). */
  op?: string;
}

const blockFor = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/**
 * A start's progress: `status <env> --json` every interval until the environment is no longer
 * `starting`. Each reading is its own short call; nothing is kept between them.
 */
export function watchOperation(envId: string, deps: WatchDeps = {}, onReading: (r: Reading) => void = () => {}): WatchEnd {
  const sleep = deps.sleep ?? blockFor;
  const now = deps.now ?? Date.now;
  const interval = deps.intervalMs ?? 2_000;
  const until = now() + (deps.maxMs ?? 30 * 60_000);
  for (;;) {
    const r = callEnvironment(["status", envId, "--json"], deps);
    if (r.kind === "absent") return r;
    if (r.kind === "unavailable") return r;
    if (r.exit !== 0) return { kind: "error", exit: r.exit, json: r.json };
    const e = (r.json.environment ?? {}) as Record<string, unknown>;
    const state = typeof e.state === "string" ? e.state : "unknown";
    const op = typeof e.op === "string" ? e.op : null;
    if (deps.op !== undefined && op !== null && op !== deps.op) return { kind: "superseded", op, json: r.json };
    onReading({ state, reason: typeof e.reason === "string" ? e.reason : null, op });
    if (state !== "starting") return { kind: "ended", state, json: r.json };
    if (now() + interval > until) return { kind: "gave-up", state, json: r.json };
    sleep(interval);
  }
}

/** One environment as a tree's removal reads it: its id, state and every repository folder it runs from. */
export interface EnvironmentOfTrees {
  id: string;
  state: string;
  dirs: string[];
  /** The tree name of its key; a record rebuilt from the engine's labels names only main checkouts in `dirs`. */
  tree?: string;
}

export type TreeEnvironments =
  | { kind: "absent" }
  | { kind: "unavailable"; reason: Unavailable | "no-removal-claim" }
  | { kind: "known"; list: EnvironmentOfTrees[] };

/**
 * Every environment of the machine with the folders it runs from, for the tree removal rule
 * (road-to-a-tree-of-its-own-and-one-step-to-ship 4.6). One `status --json --read-only` call:
 * a reading here never sweeps or rewrites a record. The list form, not `--tree <name>`: tree
 * names repeat across repositories and a `--tree <repo>=<dir>` environment carries another
 * name, while each record names its folders exactly. A non-zero exit or an answer without the
 * list is `unavailable`, never an empty list.
 */
export function treeEnvironments(deps: EnvironmentDeps = {}): TreeEnvironments {
  const r = callEnvironment(["status", "--json", "--read-only"], deps);
  if (r.kind !== "json") return r;
  if (r.exit !== 0) return { kind: "unavailable", reason: "failed" };
  if (!Array.isArray(r.json.environments)) return { kind: "unavailable", reason: "not-json" };
  // An Agent Environment that does not honour Nexus's removal claim (older than tree 4.7) would start in a tree while it
  // is removed, unseen: its list is not trusted, as one that does not answer (tree 4.8 (5)).
  const caps = r.json.capabilities;
  if (!Array.isArray(caps) || !caps.includes(REMOVAL_CLAIM_CAPABILITY)) return { kind: "unavailable", reason: "no-removal-claim" };
  const list: EnvironmentOfTrees[] = [];
  for (const e of r.json.environments as unknown[]) {
    if (typeof e !== "object" || e === null) continue;
    const { id, state, trees, tree, holding } = e as { id?: unknown; state?: unknown; trees?: unknown; tree?: unknown; holding?: unknown };
    if (typeof id !== "string" || typeof state !== "string") continue;
    const dirs = typeof trees === "object" && trees !== null ? Object.values(trees as Record<string, unknown>).flatMap((t) => (typeof t === "object" && t !== null && typeof (t as { dir?: unknown }).dir === "string" ? [(t as { dir: string }).dir] : [])) : [];
    // The folders a start moving the environment elsewhere still holds until it ends (tree 4.7): they keep their tree too.
    if (Array.isArray(holding)) for (const h of holding) if (typeof h === "string") dirs.push(h);
    list.push({ id, state, dirs, ...(typeof tree === "string" ? { tree } : {}) });
  }
  return { kind: "known", list };
}

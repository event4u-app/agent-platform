/**
 * The bridge to Agent Space, the owner's own memory (road-to-a-memory-that-travels-with-its-owner
 * 3.2/3.3, decision D5): a separate product with its own CLI, `agent-space`. Nexus stores none of
 * it — no store table, no cache, no log of entry text. Every call runs one `agent-space … --json`
 * and its answer is passed on; titles and bodies are the person's own text that may hold text from
 * mail or chat, so they are never logged and never put into a notification.
 *
 * The call: no shell, an argument array, values as `--name=value` (a value is never read as an
 * option), 10 s, an output cap, the caller's environment (EVENT4U_SPACE_HOME included) and a
 * neutral working folder, never a repository. A body goes on stdin, never into argv.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { agentSearchPath } from "./agent-path.js";
import { probeRoot } from "./other-product.js";
import { findOnPath, parseVersionToken } from "./tooling.js";

export const SPACE_CONTRACT = 1;
export const SPACE_INSTALL = "npm install -g @event4u/agent-space";
export const SPACE_TIMEOUT_MS = 10_000;
/** Far above any list a person keeps; a larger answer is not Agent Space's. */
export const SPACE_OUTPUT_CAP = 8 * 1024 * 1024;

/** How to start agent-space: the program and the arguments before its own. */
export interface SpaceCommand {
  file: string;
  prefix: string[];
}

export type Unavailable = "timeout" | "failed" | "not-json" | "contract";

export type SpaceReply =
  | { kind: "absent" }
  | { kind: "unavailable"; reason: Unavailable }
  | { kind: "json"; exit: number; json: Record<string, unknown> };

/**
 * agent-space on a search PATH. On Windows npm installs a `.cmd` shim, which starts only through
 * cmd.exe; that is never used here (an argument would be read by the shell). The shim's target, the
 * package's `dist/index.js` beside it, is run with this node instead; a `.cmd` without it counts as absent.
 */
export function findSpace(
  searchPath: string,
  platform: NodeJS.Platform = process.platform,
  exists: (p: string) => boolean = fs.existsSync,
  node: string = process.execPath,
): SpaceCommand | null {
  if (platform !== "win32") {
    const found = findOnPath("agent-space", searchPath, platform);
    return found ? { file: found, prefix: [] } : null;
  }
  for (const dir of searchPath.split(";")) {
    if (!dir) continue;
    const exe = path.win32.join(dir, "agent-space.exe");
    if (exists(exe)) return { file: exe, prefix: [] };
    if (exists(path.win32.join(dir, "agent-space.cmd"))) {
      const entry = path.win32.join(dir, "node_modules", "@event4u", "agent-space", "dist", "index.js");
      if (exists(entry)) return { file: node, prefix: [entry] };
    }
  }
  return null;
}

/**
 * Where agent-space is looked for: the login PATH agents are found on. Under the isolated test
 * runner (its marker beside the probe root) only the PATH the caller gave, so no test reaches an
 * agent-space installed on the developer's machine.
 */
export function spaceSearchPath(env: Record<string, string | undefined> = process.env): string {
  if (probeRoot(env, fs.existsSync)) return env.PATH ?? env.Path ?? "";
  return agentSearchPath();
}

/** The arguments of one call: the command, positionals, `--json`, then each value as `--name=value`. */
export function spaceArgs(command: string, positionals: readonly string[], values: Readonly<Record<string, string>>, switches: readonly string[] = []): string[] {
  return [command, ...positionals, "--json", ...Object.entries(values).map(([k, v]) => `--${k}=${v}`), ...switches.map((s) => `--${s}`)];
}

interface Spawned {
  status: number | null;
  stdout: string;
  timedOut: boolean;
  failed: boolean;
}

export type SpaceSpawn = (cmd: SpaceCommand, args: string[], input: string | undefined, env: NodeJS.ProcessEnv, timeoutMs: number) => Spawned;

export const realSpawn: SpaceSpawn = (cmd, args, input, env, timeoutMs) => {
  const r = spawnSync(cmd.file, [...cmd.prefix, ...args], {
    cwd: os.tmpdir(),
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: SPACE_OUTPUT_CAP,
    windowsHide: true,
    ...(input === undefined ? { stdio: ["ignore", "pipe", "pipe"] as const } : { input }),
  });
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return { status: r.status, stdout: r.stdout ?? "", timedOut: code === "ETIMEDOUT", failed: !!r.error };
};

export interface SpaceDeps {
  env?: NodeJS.ProcessEnv;
  find?: () => SpaceCommand | null;
  spawn?: SpaceSpawn;
  timeoutMs?: number;
}

function start(deps: SpaceDeps): { cmd: SpaceCommand | null; env: NodeJS.ProcessEnv; spawn: SpaceSpawn; timeoutMs: number } {
  const env = deps.env ?? process.env;
  const searchPath = deps.find ? "" : spaceSearchPath(env);
  const cmd = deps.find ? deps.find() : findSpace(searchPath);
  return { cmd, env: deps.find ? env : { ...env, PATH: searchPath }, spawn: deps.spawn ?? realSpawn, timeoutMs: deps.timeoutMs ?? SPACE_TIMEOUT_MS };
}

/** One `agent-space … --json` call, its answer checked against the contract. */
export function callSpace(args: string[], input?: string, deps: SpaceDeps = {}): SpaceReply {
  const s = start(deps);
  if (!s.cmd) return { kind: "absent" };
  const r = s.spawn(s.cmd, args, input, s.env, s.timeoutMs);
  if (r.timedOut) return { kind: "unavailable", reason: "timeout" };
  if (r.failed || r.status === null) return { kind: "unavailable", reason: "failed" };
  let json: unknown;
  try {
    json = JSON.parse(r.stdout);
  } catch {
    return { kind: "unavailable", reason: r.status === 0 ? "not-json" : "failed" };
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return { kind: "unavailable", reason: "not-json" };
  if ((json as { contract?: unknown }).contract !== SPACE_CONTRACT) return { kind: "unavailable", reason: "contract" };
  return { kind: "json", exit: r.status, json: json as Record<string, unknown> };
}

export type SpaceStatus =
  | { installed: false }
  | { installed: true; version: string | null }
  | { installed: true; unavailable: Unavailable };

/** Whether agent-space is there and its version, from `agent-space --version` (one call). */
export function spaceStatus(deps: SpaceDeps = {}): SpaceStatus {
  const s = start(deps);
  if (!s.cmd) return { installed: false };
  const r = s.spawn(s.cmd, ["--version"], undefined, s.env, s.timeoutMs);
  if (r.timedOut) return { installed: true, unavailable: "timeout" };
  if (r.failed || r.status !== 0) return { installed: true, unavailable: "failed" };
  return { installed: true, version: parseVersionToken(r.stdout) };
}

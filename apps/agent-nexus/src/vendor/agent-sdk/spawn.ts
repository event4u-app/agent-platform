// Generated from packages/agent-sdk by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The default runner: spawns `agent-nexus` (or `bin`) as a child process. The
 * only file in the package that does process I/O; `planSpawn` is the pure part
 * that decides what to spawn.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { lineSplitter } from "./reader.js";
import type { Channel, Runner, RunResult } from "./runner.js";

export interface SpawnOptions {
  /** The program to run; default `agent-nexus` from PATH. */
  bin?: string;
  /** Arguments put before every call's own (e.g. a script path when `bin` is `node`). */
  prefix?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** What `planSpawn` reads of the machine; the defaults are this process's. */
export interface SpawnContext {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** The Node that runs a package's entry point directly. */
  node: string;
  isFile(p: string): boolean;
}

export type SpawnPlan =
  | { command: string; args: string[]; verbatim: boolean; error?: undefined }
  /** Nothing can be spawned safely; reported as a failed run. */
  | { error: string };

/** The npm entry point a global `agent-nexus.cmd` shim runs, relative to the shim's folder. */
const NEXUS_ENTRY = ["node_modules", "@event4u", "agent-nexus", "dist", "index.js"];

/** cmd.exe's own characters: each is caret-escaped so cmd hands it on literally. */
const CMD_META = /[()%!^"<>&|]/g;
const caret = (s: string) => s.replace(CMD_META, "^$&");

/**
 * One argument for a batch shim reached through `cmd.exe /c`. The shim's `%*`
 * hands the text to Node, which splits it by the Windows argv rules, so it is
 * quoted for those first (a quote escaped, the backslashes before a quote or the
 * end doubled). The line is then read twice by cmd, once for `/c` and once
 * when the shim expands `%*`, so every cmd character is caret-escaped twice.
 */
function cmdArg(a: string): string {
  const argv = `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return caret(caret(argv));
}

/** The first `name` + PATHEXT extension on PATH, or null. Never the current folder. */
function onWindowsPath(name: string, ctx: SpawnContext): string | null {
  const env = ctx.env;
  const dirs = (env.Path ?? env.PATH ?? "").split(";").filter(Boolean);
  const exts = path.win32.extname(name) ? [""] : (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = path.win32.join(dir.replace(/^"(.*)"$/, "$1"), name + ext.toLowerCase());
      if (ctx.isFile(p)) return p;
    }
  }
  return null;
}

/**
 * What to spawn for `bin argv`. Off Windows: `bin` as named. On Windows a bare
 * name is looked up on PATH: an `.exe` runs directly; a `.cmd` / `.bat` shim
 * (npm's `agent-nexus.cmd`), which Node cannot spawn without a shell, runs its
 * own Node entry point when it sits beside it, else goes through
 * `cmd.exe /d /s /c` with every argument quoted and escaped. Nothing found:
 * `bin` as named, so the failure is Node's own ENOENT. Pure.
 */
export function planSpawn(bin: string, argv: readonly string[], ctx: SpawnContext): SpawnPlan {
  const direct = { command: bin, args: [...argv], verbatim: false };
  if (ctx.platform !== "win32") return direct;
  const named = /[\\/]/.test(bin) ? bin : onWindowsPath(bin, ctx);
  if (!named) return direct;
  const ext = path.win32.extname(named).toLowerCase();
  if (ext !== ".cmd" && ext !== ".bat") return { command: named, args: [...argv], verbatim: false };
  const entry = path.win32.join(path.win32.dirname(named), ...NEXUS_ENTRY);
  if (path.win32.basename(named, ext).toLowerCase() === "agent-nexus" && ctx.isFile(entry)) return { command: ctx.node, args: [entry, ...argv], verbatim: false };
  // A quote cannot be escaped inside the quoted program path, and a % there would expand.
  if (/[%!"]/.test(named)) return { error: `cannot run ${named} through cmd.exe: its path has a %, ! or quote; set bin to node and prefix to the agent-nexus entry script` };
  if (argv.some((a) => /[\r\n]/.test(a))) return { error: "an argument with a line break cannot pass through cmd.exe; send such text on stdin" };
  const line = [`"${named}"`, ...argv.map(cmdArg)].join(" ");
  return { command: ctx.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}

const here = (env: NodeJS.ProcessEnv): SpawnContext => ({
  platform: process.platform,
  env,
  node: process.execPath,
  isFile: (p) => {
    try {
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  },
});

export function spawnRunner(options: SpawnOptions = {}): Runner {
  const bin = options.bin ?? "agent-nexus";
  const env = options.env ?? process.env;
  const ctx = here(env);
  const plan = (args: readonly string[]) => planSpawn(bin, [...(options.prefix ?? []), ...args], ctx);
  const spawnOpts = (p: { verbatim: boolean }) => ({ cwd: options.cwd, env, windowsHide: true, windowsVerbatimArguments: p.verbatim });
  return {
    run(args, runOptions) {
      return new Promise<RunResult>((resolve) => {
        const p = plan(args);
        if (p.error !== undefined) return resolve({ code: null, stdout: "", stderr: p.error });
        const withStdin = runOptions?.stdin !== undefined;
        const child = spawn(p.command, p.args, { ...spawnOpts(p), stdio: [withStdin ? "pipe" : "ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        // Piped above; the conditional stdin widens the type to nullable.
        child.stdout!.setEncoding("utf8").on("data", (d: string) => (stdout += d));
        child.stderr!.setEncoding("utf8").on("data", (d: string) => (stderr += d));
        child.on("error", (e) => resolve({ code: null, stdout, stderr: stderr + e.message }));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
        if (withStdin && child.stdin) {
          // A program that exits without reading its stdin breaks the pipe; its exit is the answer.
          child.stdin.on("error", () => {});
          child.stdin.end(runOptions.stdin);
        }
      });
    },
    open(args): Channel {
      const p = plan(args);
      if (p.error !== undefined) {
        return { lines: (async function* () {})(), write: () => {}, end: () => {}, exited: Promise.resolve({ code: null, stderr: p.error }) };
      }
      const child = spawn(p.command, p.args, { ...spawnOpts(p), stdio: ["pipe", "pipe", "pipe"] });
      let stderr = "";
      child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
      const exited = new Promise<{ code: number | null; stderr: string }>((resolve) => {
        child.on("error", (e) => resolve({ code: null, stderr: stderr + e.message }));
        child.on("close", (code) => resolve({ code, stderr }));
      });
      // A write after the process ended would throw EPIPE asynchronously; the exit is reported through `exited`.
      child.stdin.on("error", () => {});
      const split = lineSplitter();
      const lines = (async function* () {
        child.stdout.setEncoding("utf8");
        try {
          for await (const chunk of child.stdout) yield* split.push(chunk as string);
        } catch {
          // stdout broke with the process; what it wrote so far was yielded.
        }
        yield* split.end();
      })();
      return {
        lines,
        write: (line) => void (child.stdin.writable && child.stdin.write(line + "\n")),
        end: () => void child.stdin.end(),
        exited,
      };
    },
  };
}

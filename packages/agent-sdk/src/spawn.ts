/**
 * The default runner: spawns `agent-nexus` (or `bin`) as a child process. The
 * only file in the package that does process I/O.
 */

import { spawn } from "node:child_process";

import { lineSplitter } from "./reader.ts";
import type { Channel, Runner, RunResult } from "./runner.ts";

export interface SpawnOptions {
  /** The program to run; default `agent-nexus` from PATH. */
  bin?: string;
  /** Arguments put before every call's own (e.g. a script path when `bin` is `node`). */
  prefix?: readonly string[];
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export function spawnRunner(options: SpawnOptions = {}): Runner {
  const bin = options.bin ?? "agent-nexus";
  const argv = (args: readonly string[]) => [...(options.prefix ?? []), ...args];
  const spawnOpts = { cwd: options.cwd, env: options.env ?? process.env };
  return {
    run(args) {
      return new Promise<RunResult>((resolve) => {
        const child = spawn(bin, argv(args), { ...spawnOpts, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
        child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
        child.on("error", (e) => resolve({ code: null, stdout, stderr: stderr + e.message }));
        child.on("close", (code) => resolve({ code, stdout, stderr }));
      });
    },
    open(args): Channel {
      const child = spawn(bin, argv(args), { ...spawnOpts, stdio: ["pipe", "pipe", "pipe"] });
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

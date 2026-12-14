// The one way to the container engine: `docker <args>` through execFile with an
// argument array, a timeout and no shell. Everything else builds arguments.
import { execFile, spawn } from "node:child_process";

import { engineDown } from "./errors.js";

export interface RunOptions {
  timeoutMs?: number;
  /** Extra variables for the engine process only (a password docker exec -e NAME forwards). */
  env?: Record<string, string>;
  cwd?: string;
  /** Told the command's pid as soon as it is spawned, before it can do anything (in-flight.ts records it). */
  started?: (pid: number) => void;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface Engine {
  /** Runs `docker <args>`; never throws for a non-zero exit, only when the binary cannot run. */
  run(args: readonly string[], opts?: RunOptions): Promise<ExecResult>;
  /**
   * Runs `docker <args>` on this process's terminal (stdin, stdout and stderr inherited) and answers
   * its exit code: a shell, or a named action a person follows as it runs. Absent: nothing can attach.
   */
  attach?(args: readonly string[], opts?: Pick<RunOptions, "started">): Promise<number>;
}

export const DEFAULT_TIMEOUT_MS = 120_000;

export class DockerEngine implements Engine {
  constructor(private readonly bin = "docker") {}

  run(args: readonly string[], opts: RunOptions = {}): Promise<ExecResult> {
    return new Promise((resolve, reject) => {
      // Standard input is closed at once: a docker that asks (Compose's "recreate?") reads EOF and takes its default.
      const child = execFile(
        this.bin,
        [...args],
        {
          timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBuffer: 64 << 20,
          cwd: opts.cwd,
          env: opts.env ? { ...process.env, ...opts.env } : process.env,
          windowsHide: true,
        },
        (err, stdout, stderr) => {
          if (err && (err as NodeJS.ErrnoException).code === "ENOENT") {
            reject(engineDown(`${this.bin} was not found; install Docker (or set EVENT4U_ENVIRONMENT_DOCKER to its path)`));
            return;
          }
          const code = err ? (typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : 1) : 0;
          resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        },
      );
      if (typeof child.pid === "number") opts.started?.(child.pid);
      child.stdin?.on("error", () => {});
      child.stdin?.end();
    });
  }

  attach(args: readonly string[], opts: Pick<RunOptions, "started"> = {}): Promise<number> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.bin, [...args], { stdio: "inherit", windowsHide: true });
      if (typeof child.pid === "number") opts.started?.(child.pid);
      child.on("error", (err) => reject((err as NodeJS.ErrnoException).code === "ENOENT" ? engineDown(`${this.bin} was not found; install Docker (or set EVENT4U_ENVIRONMENT_DOCKER to its path)`) : err));
      child.on("close", (code) => resolve(code ?? 1));
    });
  }
}

/** Whether a failed call's stderr says the engine itself does not answer. */
export const engineUnanswered = (stderr: string): boolean => /Cannot connect to the Docker daemon|error during connect|Is the docker daemon running/i.test(stderr);

/** Runs and refuses (exit 5 when the engine does not answer, else `fail`) on a non-zero exit. */
export async function must(engine: Engine, args: readonly string[], what: string, opts?: RunOptions): Promise<string> {
  const r = await engine.run(args, opts);
  if (r.code !== 0) {
    if (engineUnanswered(r.stderr)) {
      throw engineDown(`the container engine does not answer (${firstLine(r.stderr)})`);
    }
    throw new EngineFailure(`${what} failed: ${firstLine(r.stderr) || `exit ${r.code}`}`, r);
  }
  return r.stdout;
}

export class EngineFailure extends Error {
  constructor(
    message: string,
    readonly result: ExecResult,
  ) {
    super(message);
  }
}

export const firstLine = (text: string): string => text.trim().split(/\r?\n/).filter(Boolean).slice(-1)[0] ?? "";

/** The engine a CLI run uses: docker, or the binary EVENT4U_ENVIRONMENT_DOCKER names. */
export function engineFrom(env: Readonly<Record<string, string | undefined>>): Engine {
  return new DockerEngine(env.EVENT4U_ENVIRONMENT_DOCKER || "docker");
}

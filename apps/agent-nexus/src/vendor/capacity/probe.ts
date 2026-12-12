// Generated from packages/capacity by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * Runs the machine readers' probe commands (`sysctl`, `vm_stat`) with three
 * promises (spawn roadmap 1.4): a probe that hangs answers nothing within its
 * timeout (under 1 s) and is ended; after a failure the next try waits, the
 * wait doubling up to a cap, and a success resets it; at most one probe process
 * is alive at a time — a call while one runs answers nothing and starts none.
 * Nothing answered is `null`, which the verdict reads as `unknown`: a failed
 * probe never holds a start.
 */

import { spawn as nodeSpawn } from "node:child_process";

export interface ProberOptions {
  /** How long a probe may take before it is ended; default 800 ms. */
  timeoutMs?: number;
  /** The first wait after a failure; doubles per failure in a row. Default 1 s. */
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  spawn?: typeof nodeSpawn;
}

/** A probe's stdout is a few lines; anything longer is not one. */
const OUTPUT_MAX = 64 * 1024;

export class Prober {
  readonly timeoutMs: number;
  private readonly base: number;
  private readonly max: number;
  private readonly now: () => number;
  private readonly spawnFn: typeof nodeSpawn;
  private running = false;
  /** Failures in a row; 0 after a success. */
  failures = 0;
  /** Epoch ms before which no probe starts; 0: now. */
  nextTryAt = 0;
  /** Probe processes started so far. */
  spawned = 0;
  lastPid: number | null = null;

  constructor(o: ProberOptions = {}) {
    this.timeoutMs = o.timeoutMs ?? 800;
    this.base = o.baseBackoffMs ?? 1000;
    this.max = o.maxBackoffMs ?? 60_000;
    this.now = o.now ?? Date.now;
    this.spawnFn = o.spawn ?? nodeSpawn;
  }

  /** Whether a probe process is alive now. */
  get busy(): boolean {
    return this.running;
  }

  /** The command's stdout, or null: it failed, hung, is backing off, or another probe runs. */
  run(cmd: string, args: readonly string[]): Promise<string | null> {
    if (this.running || this.now() < this.nextTryAt) return Promise.resolve(null);
    this.running = true;
    return new Promise((resolve) => {
      let out = "";
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const finish = (value: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (value === null) {
          this.failures++;
          this.nextTryAt = this.base > 0 ? this.now() + Math.min(this.max, this.base * 2 ** (this.failures - 1)) : 0;
        } else {
          this.failures = 0;
          this.nextTryAt = 0;
        }
        resolve(value);
      };
      let child: ReturnType<typeof nodeSpawn>;
      try {
        child = this.spawnFn(cmd, [...args], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
      } catch {
        this.running = false;
        finish(null);
        return;
      }
      this.spawned++;
      this.lastPid = child.pid ?? null;
      // The answer is given at the timeout; the slot frees only once the ended process is gone.
      timer = setTimeout(() => {
        child.kill("SIGKILL");
        finish(null);
      }, this.timeoutMs);
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (d: string) => {
        out += d;
        if (out.length > OUTPUT_MAX) child.kill("SIGKILL");
      });
      child.on("error", () => {
        this.running = false;
        finish(null);
      });
      child.on("close", (code) => {
        this.running = false;
        finish(code === 0 && out.length <= OUTPUT_MAX ? out : null);
      });
    });
  }
}

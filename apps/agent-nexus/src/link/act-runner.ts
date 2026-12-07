/**
 * The acting group's runner for `mcp serve` (src/link/act.ts): this same build
 * as a child process, so every act keeps the guards of its ordinary command
 * (the single-load guard, the folder rule, `run -p`'s denied approvals). A
 * child gets its argv as an array and its text on stdin, never through a shell.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { deliver } from "../commands/send.js";
import { CHILD_OUTPUT_MAX, type ActChild, type ActRunner } from "./act.js";

const VERB_TIMEOUT_MS = 60_000;
const STDERR_MAX = 16 * 1024;

const self = (): string[] => [process.argv[1]!];

/** How long a stopped child's process tree gets to end on SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 3000;

/** Ends `pid` and every process it started: its own group on POSIX (it leads one), its tree on Windows. */
function killTree(pid: number, signal: NodeJS.Signals): void {
  if (process.platform === "win32") {
    const t = spawn("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore", windowsHide: true });
    t.on("error", () => undefined);
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // the group is gone already
  }
}

/**
 * `node <file> <argv>` with `stdin` written and closed. The child leads its own
 * process group (POSIX), so a stop reaches the provider it started too; `done`
 * settles on `close`, after every process holding its output has ended, so a
 * slot is free only once the work is gone.
 */
export function spawnHeadless(file: string, argv: string[], o: { cwd: string; stdin: string; env: Record<string, string> }): ActChild {
  const child = spawn(process.execPath, [file, ...argv], { cwd: o.cwd, env: { ...process.env, ...o.env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" });
  let stdout = "";
  let stderr = "";
  let closed = false;
  let grace: NodeJS.Timeout | undefined;
  // Read up to the cap; past it the result line is lost and the turn reads as failed, never as a partial answer.
  child.stdout.on("data", (b: Buffer) => {
    if (stdout.length <= CHILD_OUTPUT_MAX) stdout += b.toString("utf8");
  });
  child.stderr.on("data", (b: Buffer) => {
    if (stderr.length <= STDERR_MAX) stderr += b.toString("utf8");
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(o.stdin);
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.on("error", (e) => {
      closed = true;
      clearTimeout(grace);
      resolve({ code: null, stdout, stderr: stderr || e.message });
    });
    child.on("close", (code) => {
      closed = true;
      clearTimeout(grace);
      resolve({ code, stdout, stderr });
    });
  });
  const kill = () => {
    if (closed || child.pid === undefined || grace) return;
    const pid = child.pid;
    killTree(pid, "SIGTERM");
    if (process.platform !== "win32") grace = setTimeout(() => killTree(pid, "SIGKILL"), KILL_GRACE_MS);
  };
  return { done, kill };
}

export const selfActRunner: ActRunner = {
  headless: (argv, o) => spawnHeadless(self()[0]!, argv, o),
  verb: (argv) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [...self(), ...argv], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true, timeout: VERB_TIMEOUT_MS });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (b: Buffer) => {
        if (stdout.length <= STDERR_MAX) stdout += b.toString("utf8");
      });
      child.stderr.on("data", (b: Buffer) => {
        if (stderr.length <= STDERR_MAX) stderr += b.toString("utf8");
      });
      child.on("error", (e) => resolve({ status: null, stdout, stderr: stderr || e.message }));
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    }),
  // No wait: the chat takes it between turns; a hosted terminal is refused (no label reaches keystrokes).
  deliver: (key, text) => deliver(key, text, { source: "mcp", mode: "mcp", labelOnly: true, wait: false }),
};

/**
 * The host registry's folder of a hosted session (`<root>/host/sessions.json`), what `host end` and `compact` act
 * on; null when the registry does not hold the key. An unreadable registry holds nothing.
 */
export function hostedFolder(root: string): (key: string) => { cwd: string | null } | null {
  return (key) => {
    try {
      const o = JSON.parse(fs.readFileSync(path.join(root, "host", "sessions.json"), "utf8")) as Record<string, { cwd?: unknown }>;
      const row = o && typeof o === "object" && Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;
      if (!row || typeof row !== "object") return null;
      return { cwd: typeof row.cwd === "string" && row.cwd ? row.cwd : null };
    } catch {
      return null;
    }
  };
}

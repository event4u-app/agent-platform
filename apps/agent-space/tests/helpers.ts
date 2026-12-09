// Shared by every test: a fresh Space home per test, the compiled CLI, and the
// paths of the source tree (fixtures and snapshots are not compiled).
import { spawn, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** The compiled CLI beside the compiled tests (dist-test/src/index.js). */
export const CLI = path.join(here, "..", "src", "index.js");

function walkUp(from: string, found: (dir: string) => boolean): string {
  let dir = from;
  for (;;) {
    if (found(dir)) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error(`not found above ${from}`);
    dir = up;
  }
}

/** apps/agent-space, wherever the compiled test runs from. */
export const APP_DIR = walkUp(here, (d) => {
  const p = path.join(d, "package.json");
  return fs.existsSync(p) && JSON.parse(fs.readFileSync(p, "utf8")).name === "@event4u/agent-space";
});
export const REPO_ROOT = walkUp(here, (d) => fs.existsSync(path.join(d, "pnpm-workspace.yaml")));
export const FIXTURES = path.join(APP_DIR, "tests", "fixtures");

/** A fresh, real (symlink-free) temp folder that holds a Space home. */
export function tempDir(t: { after: (fn: () => void) => void }, prefix = "space-"): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function tempHome(t: { after: (fn: () => void) => void }): string {
  return path.join(tempDir(t), "space");
}

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  input?: string;
  env?: Record<string, string>;
  preload?: string;
}

function childEnv(home: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...process.env, EVENT4U_SPACE_HOME: home, ...extra };
}

function nodeArgs(args: string[], preload?: string): string[] {
  return [...(preload ? ["--import", pathToFileURL(preload).href] : []), CLI, ...args];
}

export function run(home: string, args: string[], opts: RunOptions = {}): RunResult {
  const r: SpawnSyncReturns<string> = spawnSync(process.execPath, nodeArgs(args, opts.preload), {
    env: childEnv(home, opts.env),
    input: opts.input ?? "",
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
}

export function runAsync(home: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, nodeArgs(args, opts.preload), { env: childEnv(home, opts.env), stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ status: code ?? -1, stdout, stderr }));
  });
}

/** The parsed JSON answer of a `--json` run. */
export function json(r: RunResult): any {
  try {
    return JSON.parse(r.stdout);
  } catch {
    throw new Error(`not JSON (exit ${r.status}): ${r.stdout}\n${r.stderr}`);
  }
}

/** Every file below `dir`, folders excluded. */
export function filesBelow(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? filesBelow(p) : [p];
  });
}

/** sha256 of every file below `dir`, keyed by path. */
export function snapshotFiles(dir: string): Map<string, string> {
  return new Map(filesBelow(dir).map((f) => [f, createHash("sha256").update(fs.readFileSync(f)).digest("hex")]));
}

/** Text with CRLF folded, for comparisons that must not depend on Git's checkout. */
export const lf = (text: string): string => text.replace(/\r\n/g, "\n");

export function vaultDir(home: string, vault = "personal"): string {
  return path.join(home, "vaults", vault);
}

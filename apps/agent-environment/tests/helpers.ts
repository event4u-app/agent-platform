// Shared by every test: a fresh Environment home per test, the compiled CLI,
// and the paths of the source tree (fixtures and snapshots are not compiled).
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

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

/** apps/agent-environment, wherever the compiled test runs from. */
export const APP_DIR = walkUp(here, (d) => {
  const p = path.join(d, "package.json");
  return fs.existsSync(p) && JSON.parse(fs.readFileSync(p, "utf8")).name === "@event4u/agent-environment";
});
export const FIXTURES = path.join(APP_DIR, "tests", "fixtures");

/** A fresh, real (symlink-free) temp folder. */
export function tempDir(t: { after: (fn: () => void) => void }, prefix = "environment-"): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A path for a home that does not exist yet. */
export function tempHome(t: { after: (fn: () => void) => void }): string {
  return path.join(tempDir(t), "home");
}

/** A copy of a fixture folder in a fresh temp folder, so a test may write into it. */
export function copyFixture(t: { after: (fn: () => void) => void }, name: string): string {
  const to = path.join(tempDir(t, "fixture-"), name);
  fs.cpSync(path.join(FIXTURES, name), to, { recursive: true });
  return to;
}

export interface RunResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  cwd?: string;
  env?: Record<string, string>;
}

export function run(home: string, args: string[], opts: RunOptions = {}): RunResult {
  const r: SpawnSyncReturns<string> = spawnSync(process.execPath, [CLI, ...args], {
    cwd: opts.cwd ?? path.dirname(home),
    env: { ...process.env, EVENT4U_ENVIRONMENT_HOME: home, ...opts.env },
    input: "",
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status ?? -1, stdout: r.stdout, stderr: r.stderr };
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

/** sha256 of every file below `dir`, keyed by path relative to it. */
export function snapshotFiles(dir: string): Map<string, string> {
  return new Map(filesBelow(dir).map((f) => [path.relative(dir, f), createHash("sha256").update(fs.readFileSync(f)).digest("hex")]));
}

/** Text with CRLF folded, for comparisons that must not depend on Git's checkout. */
export const lf = (text: string): string => text.replace(/\r\n/g, "\n");

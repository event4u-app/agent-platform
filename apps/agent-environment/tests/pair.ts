// The test driver for the fixture projects of road-to-two-environments-side-by-
// side (tests/fixtures/project-a, project-b, project-b-shared). The fixtures are
// plain projects; everything Agent Environment needs to know about them (the
// manifest, the trees, the expectations) is written here, outside them.
//
// A run copies a fixture into a temporary folder as a git repository with its
// own commit, adds linked worktrees under `.worktrees/<tree>` the way a
// developer would, and drives the CLI in this process against the real engine.
// Only resources carrying the run's own environment labels are ever removed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { callerFrom } from "../src/caller.js";
import { main, realDeps } from "../src/cli.js";
import { L, listResources } from "../src/compose.js";
import { DockerEngine } from "../src/engine.js";
import { APP_DIR } from "./helpers.js";

export const ON = process.env.AE_DOCKER_TESTS === "1";
export const SKIP = !ON && "set AE_DOCKER_TESTS=1 to run against the container engine";
export const FIXTURES = path.join(APP_DIR, "tests", "fixtures");

const GIT_ENV = { GIT_AUTHOR_NAME: "fixture", GIT_AUTHOR_EMAIL: "fixture@example.com", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.com", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull };

/**
 * git in a fixture copy only: every GIT_* variable of the caller is dropped (a run started from a hook
 * carries GIT_DIR, GIT_INDEX_FILE, GIT_WORK_TREE, which would aim these commands at the caller's own
 * repository), and no global or system config, hook or signing applies.
 */
export function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...args], { cwd, encoding: "utf8", env: { ...env, ...GIT_ENV }, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/**
 * A temporary folder for a run. On Linux the engine creates a missing bind source as root inside it
 * (finding F2: the mount-point stub), which the test user cannot delete; a throwaway container hands
 * the folder back first. Removed after the test.
 */
export function pairTemp(t: { after: (fn: () => void | Promise<void>) => void }, prefix: string): string {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => {
    if (process.platform === "linux" && typeof process.getuid === "function") {
      execFileSync("docker", ["run", "--rm", "-v", `${dir}:/w`, "busybox:1.36", "chown", "-R", `${process.getuid()}:${process.getgid?.() ?? 0}`, "/w"], { stdio: "ignore" });
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

export function copyTree(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copyTree(a, b);
    else {
      fs.copyFileSync(a, b);
      fs.chmodSync(b, fs.statSync(a).mode & 0o777);
    }
  }
}

/** A fixture as its own git repository at `dir`, one commit on main. */
export function materialize(fixture: string, dir: string): string {
  copyTree(path.join(FIXTURES, fixture), dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `${fixture} as written`);
  return fs.realpathSync.native(dir);
}

/** A linked worktree of `repo` on a branch of the same name, at `.worktrees/<tree>` (ignored through info/exclude). */
export function addTree(repo: string, tree: string): string {
  const exclude = path.join(repo, ".git", "info", "exclude");
  if (!fs.readFileSync(exclude, "utf8").includes("/.worktrees/")) fs.appendFileSync(exclude, "/.worktrees/\n");
  git(repo, "worktree", "add", "-q", "-b", tree, path.join(".worktrees", tree));
  return fs.realpathSync.native(path.join(repo, ".worktrees", tree));
}

export interface AeRun {
  code: number;
  out: string;
  /** The --json lines of the run. */
  lines: Record<string, any>[];
  result: Record<string, any> | undefined;
}

export interface Ae {
  home: string;
  engine: DockerEngine;
  run(args: readonly string[], cwd?: string): Promise<AeRun>;
  /** Every container, volume and network of `id`, removed; and the images built for it. */
  purge(id: string): Promise<void>;
}

/**
 * The CLI in this process with its own home and port range. The supervisor is
 * not started (it would outlive the run); the caller is a person.
 */
export function aeHome(root: string, portBase: number): Ae {
  const home = path.join(root, "ae-home");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "ports.base": portBase }));
  const env = { EVENT4U_ENVIRONMENT_HOME: home, HOME: root };
  const engine = new DockerEngine();
  const run = async (args: readonly string[], cwd = root): Promise<AeRun> => {
    let out = "";
    const io = { env, tty: false, out: (s: string) => (out += s), err: (s: string) => (out += s) };
    const real = realDeps(io);
    const deps = { ...real, cwd, caller: callerFrom({}, { agent: null }), spawnDetached: (a: string[]) => (a[0] === "__supervise" ? null : real.spawnDetached(a)) };
    const code = await main([...args], io, deps);
    const lines = out
      .split("\n")
      .filter((l) => l.startsWith("{\""))
      .flatMap((l) => {
        try {
          return [JSON.parse(l) as Record<string, any>];
        } catch {
          return [];
        }
      });
    return { code, out, lines, result: [...lines].reverse().find((l) => l.event === "result") };
  };
  const purge = async (id: string): Promise<void> => {
    const owned = await listResources(engine, { owned: true, id });
    for (const r of owned.filter((x) => x.kind === "container")) await engine.run(["rm", "-f", "-v", r.id]);
    for (const r of owned.filter((x) => x.kind !== "container")) await engine.run([r.kind, "rm", r.name]);
    // Images Compose built for it are named after its Compose project, ae-<project>-<slot>; remove --data leaves them.
    const project = id.slice(0, id.lastIndexOf("."));
    // By tag, never by ID and never forced: another tag on the same image keeps it.
    const imgs = await engine.run(["image", "ls", "--filter", `reference=ae-${project}-*`, "--format", "{{.Repository}}:{{.Tag}}"]);
    for (const tag of new Set(imgs.stdout.split(/\s+/).filter((x) => x.startsWith(`ae-${project}-`)))) {
      const r = await engine.run(["image", "rm", tag]);
      if (r.code !== 0) process.stderr.write(`purge: ${tag} stays: ${r.stderr.trim()}\n`);
    }
    const left = await listResources(engine, { owned: true, id });
    if (left.length) process.stderr.write(`purge: ${id} still has ${left.map((r) => `${r.kind} ${r.name}`).join(", ")}\n`);
  };
  return { home, engine, run, purge };
}

/** An environment's container for a service, by the Compose labels the engine gives it. */
export async function containerOf(engine: DockerEngine, id: string, service: string): Promise<string> {
  const r = await engine.run(["ps", "-q", "--filter", `label=${L.id}=${id}`, "--filter", `label=com.docker.compose.service=${service}`]);
  const cid = r.stdout.trim().split(/\s+/)[0];
  assert.ok(cid, `no running container for ${service} in ${id}`);
  return cid as string;
}

/** `docker exec` in a running container; the exit code and the output. */
export async function execIn(engine: DockerEngine, container: string, cmd: readonly string[]): Promise<{ code: number; out: string }> {
  const r = await engine.run(["exec", container, ...cmd], { timeoutMs: 60_000 });
  return { code: r.code, out: (r.stdout + r.stderr).trim() };
}

/** GET (or another method) against an environment's address; status and body. */
export async function http(url: string, init: RequestInit = {}): Promise<{ status: number; body: string; headers: Headers }> {
  const r = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(15_000), ...init });
  return { status: r.status, body: await r.text(), headers: r.headers };
}

/** Polls `check` once a second until it returns true or `seconds` pass; the last value. */
export async function eventually(seconds: number, check: () => Promise<boolean>): Promise<boolean> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    try {
      if (await check()) return true;
    } catch {
      // not yet
    }
    if (Date.now() > end) return false;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

/**
 * One browser context: cookies kept per host name, never per port, as a
 * browser keeps them. Two environments on 127.0.0.1 share this jar.
 */
export class CookieJar {
  private readonly jar = new Map<string, Map<string, string>>();

  async fetch(url: string): Promise<{ status: number; body: string }> {
    const host = new URL(url).hostname;
    const cookies = this.jar.get(host) ?? new Map<string, string>();
    const header = [...cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    const r = await fetch(url, { redirect: "manual", headers: header ? { cookie: header } : {}, signal: AbortSignal.timeout(15_000) });
    for (const c of r.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const eq = (pair as string).indexOf("=");
      const k = (pair as string).slice(0, eq).trim();
      const v = (pair as string).slice(eq + 1).trim();
      if (/expires=Thu, 01 Jan 1970/i.test(c) || v === "deleted" || v === "") cookies.delete(k);
      else cookies.set(k, v);
    }
    this.jar.set(host, cookies);
    return { status: r.status, body: await r.text() };
  }

  /** The cookie names this context holds, per host name. */
  namesByHost(): Record<string, string[]> {
    return Object.fromEntries([...this.jar].map(([host, c]) => [host, [...c.keys()]]));
  }
}

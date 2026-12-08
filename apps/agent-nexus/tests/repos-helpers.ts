// A seeded state root with one Claude session over the BUILT CLI, working in a folder
// that holds two repositories (road-to-projects-that-know-their-repositories 4.1, 4.4).
// Every path is a temp folder; nothing reads the person's own state.
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { writeLaunch } from "../src/launches.js";

export const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
export const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
export const ID = "4a1b2c3d-0000-4000-8000-0000000004a1";
export const KEY = `claude/work/${ID}`;

export const git = (r: string, ...a: string[]) => execFileSync("git", ["-C", r, ...a], { encoding: "utf8" }).trim();

function repo(dir: string, file: string): string {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.name", "t");
  git(dir, "config", "user.email", "t@example.com");
  git(dir, "config", "core.autocrlf", "false");
  git(dir, "config", "commit.gpgsign", "false");
  fs.writeFileSync(path.join(dir, file), "one\ntwo\n");
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "base");
  fs.writeFileSync(path.join(dir, file), "one\nTWO\n");
  return fs.realpathSync.native(dir);
}

export interface Workspace {
  home: string;
  ws: string;
  app: string;
  api: string;
  outside: string;
  run: (...args: string[]) => ReturnType<typeof spawnSync> & { stdout: string; stderr: string };
}

/** `ws/app` and `ws/api` (each with one changed file) and `outside` (a repository no session reaches). The
 *  session works in `cwd`; with `reach` a launch record stores that reach, without it there is no record. */
export function workspace(opts: { cwd: "app" | "ws"; reach?: ("app" | "api" | "ws" | "outside")[] }): Workspace {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repos-")));
  const ws = path.join(home, "ws");
  const app = repo(path.join(ws, "app"), "a.txt");
  const api = repo(path.join(ws, "api"), "b.txt");
  const outside = repo(path.join(home, "outside"), "c.txt");
  const where = { app, api, ws: fs.realpathSync.native(ws), outside };
  const cwd = where[opts.cwd];
  const cfg = path.join(home, "claude", "work", "config");
  const proj = path.join(cfg, "projects", "-ws");
  fs.mkdirSync(proj, { recursive: true });
  const ts = new Date(Date.now() - 60_000).toISOString();
  fs.writeFileSync(
    path.join(proj, `${ID}.jsonl`),
    [
      { type: "user", cwd, sessionId: ID, timestamp: ts, uuid: "u1", message: { role: "user", content: "change things" } },
      { type: "assistant", cwd, sessionId: ID, timestamp: ts, uuid: "a1", message: { role: "assistant", model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "Done." }] } },
    ]
      .map((o) => JSON.stringify(o))
      .join("\n") + "\n",
  );
  if (opts.reach) {
    const file = path.join(home, "store", "agent-switch.db");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const ok = writeLaunch(
      file,
      { id: "launch-4a1", provider: "claude", account: "work", sessionId: ID, origin: "as-terminal", cwd, startedAt: ts, reach: { projectId: null, projectRevision: null, reach: opts.reach.map((r) => where[r]) } },
      {},
    );
    if (!ok) throw new Error("the launch record was not written");
  }
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", cwd: home });
  return { home, ws: where.ws, app, api, outside, run };
}

/** A JSON answer and its exit status. */
export function json(r: { status: number | null; stdout: string; stderr: string }): { status: number | null; o: Record<string, unknown> } {
  try {
    return { status: r.status, o: JSON.parse(r.stdout) as Record<string, unknown> };
  } catch {
    throw new Error(`not JSON (status ${r.status}): ${r.stdout}\n${r.stderr}`);
  }
}

/** `o` without its `repositories` field. */
export const withoutRepositories = (o: Record<string, unknown>) => {
  const { repositories: _r, ...rest } = o;
  return rest;
};

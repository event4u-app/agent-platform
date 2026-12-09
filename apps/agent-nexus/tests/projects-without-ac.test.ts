// road-to-projects-that-know-their-repositories AC7, Nexus half: the project features
// (add, list, resolve --start, git) work with no agent-config installed or reachable
// and none of its settings files present. The built CLI runs with a PATH that has no
// agent-config in it, in a temp home; the test proves the stripped PATH really hides it,
// so a pass cannot be an accident of the machine it runs on. Nothing here starts an
// agent, pushes or opens a PR.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

const made: string[] = [];
const tmp = () => {
  const d = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-noac-")));
  made.push(d);
  return d;
};
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
const AC_NAMES = process.platform === "win32" ? ["agent-config.cmd", "agent-config.exe", "agent-config.ps1", "agent-config"] : ["agent-config"];
const GIT_NAMES = process.platform === "win32" ? ["git.exe", "git.cmd"] : ["git"];
const holdsAc = (d: string) => AC_NAMES.some((n) => fs.existsSync(path.join(d, n)));

/** The folders of the current PATH, in order. */
const pathDirs = () => (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter(Boolean);

/** The first git launcher on the real PATH, found before anything is stripped. */
function gitBinary(): string {
  for (const d of pathDirs()) for (const n of GIT_NAMES) if (fs.existsSync(path.join(d, n))) return path.join(d, n);
  throw new Error("git is not on PATH: this test needs it");
}

let gitDir: string | undefined;
/** A folder git can be reached through while every folder holding an agent-config stays off PATH. */
function gitBinDir(): string | undefined {
  const real = gitBinary();
  if (!holdsAc(path.dirname(real))) return undefined; // git's own folder is clean: it stays on PATH as it is
  if (gitDir) return gitDir;
  if (process.platform === "win32") throw new Error(`git lives in ${path.dirname(real)}, which also holds agent-config; no link can be made here without a copy: move git or agent-config`);
  gitDir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-noac-bin-"));
  made.push(gitDir);
  fs.symlinkSync(real, path.join(gitDir, "git"));
  return gitDir;
}

/** The current PATH without any folder that holds an agent-config launcher, plus a way to reach git. */
function pathWithoutAc(): string {
  const keep = pathDirs().filter((d) => !holdsAc(d));
  const link = gitBinDir();
  return (link ? [link, ...keep] : keep).join(path.delimiter);
}

function env(home: string): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, PATH: pathWithoutAc(), AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, NO_COLOR: "1" };
  delete e.Path;
  for (const k of Object.keys(e)) if (/^(AGENT_CONFIG|AC_|EVENT4U)/i.test(k)) delete e[k];
  return e;
}

function cli(home: string, args: string[], cwd?: string): { out: string; err: string; status: number | null } {
  const r = spawnSync(process.execPath, [CLI, ...args], { env: env(home), cwd, encoding: "utf8" });
  return { out: r.stdout, err: r.stderr, status: r.status };
}
const json = (home: string, args: string[], cwd?: string) => {
  const r = cli(home, [...args, "--json"], cwd);
  try {
    return JSON.parse(r.out);
  } catch {
    throw new Error(`not JSON (exit ${r.status}): ${r.out}${r.err}`);
  }
};

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8", env: env(dir) });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  return dir;
}

function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(path.relative(dir, p));
    }
  };
  walk(dir);
  return out.sort();
}

test("AC7: the test's own environment has no agent-config to call", () => {
  const r = spawnSync("agent-config", ["--version"], { env: env(tmp()), encoding: "utf8", shell: process.platform === "win32" });
  // Through cmd (win32) a missing program is cmd's own failure, not ENOENT: a non-zero exit with nothing on stdout.
  if (process.platform === "win32") {
    assert.ok(r.status !== 0 && r.stdout.trim() === "", `agent-config must not be found on the stripped PATH (status ${r.status}, stdout ${JSON.stringify(r.stdout)})`);
  } else {
    assert.equal((r.error as NodeJS.ErrnoException | undefined)?.code, "ENOENT", "agent-config must not be found on the stripped PATH");
  }
  const g = spawnSync("git", ["--version"], { env: env(tmp()), encoding: "utf8", shell: process.platform === "win32" });
  assert.equal(g.status, 0, "git must still be reachable on the stripped PATH");
});

test("AC7: project add, list, resolve --start and git work with no agent-config on PATH and none of its files", gate, () => {
  const home = tmp();
  const work = tmp();
  const api = gitRepo(path.join(work, "api"));
  const web = gitRepo(path.join(work, "web"));

  const added = json(home, ["project", "add", api, "--name", "Shop"]);
  assert.equal(added.written, true);
  const id = added.projects[0].id as string;
  assert.equal(json(home, ["project", "add-repo", id, web]).project.members.length, 2);

  const listed = json(home, ["project", "list"]);
  assert.deepEqual(listed.projects.map((p: { name: string }) => p.name), ["Shop"]);

  const start = json(home, ["project", "resolve", "--project", "Shop", "--start"]);
  assert.equal(fs.realpathSync.native(start.cwd), api, "a project start lands in the main repository");
  const other = json(home, ["project", "resolve", "--project", "Shop", "--repo", web, "--start"]);
  assert.equal(fs.realpathSync.native(other.cwd), web);
  assert.equal(json(home, ["project", "resolve", web]).kind, "stored");

  const git = cli(home, ["project", "git", id, "--json"]);
  assert.equal(git.status, 0, git.err);
  assert.equal(JSON.parse(git.out).members.length, 2, "project git reads both checkouts");

  // Nexus wrote its own store and nothing of agent-config's: no settings file, no user-global folder.
  assert.deepEqual(files(home).filter((f) => /agent-settings|\.agent-user|\.event4u|linked_projects/i.test(f)), []);
  assert.equal(fs.existsSync(path.join(home, ".event4u")), false);
  for (const repo of [api, web]) assert.equal(fs.existsSync(path.join(repo, ".agent-settings.yml")), false, "no project settings written into a repository");
});

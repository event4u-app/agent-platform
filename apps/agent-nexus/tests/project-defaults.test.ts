// road-to-projects-that-know-their-repositories 2.1 (backend): a project's start
// defaults move from the window's localStorage into the project record, written
// only by an explicit `project set-default` (revisioned like every write). Kept
// by an older binary as an unknown key; a field this build does not know inside
// them survives a write; --clear removes them. Temp homes only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { parseArgs } from "../src/args.js";
import { createProject, ProjectError, readProjects, removeMember, renameProject, setStartDefaults } from "../src/projects.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const built = fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)";
const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-pdef-")));

function gitRepo(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  return dir;
}

const code = (fn: () => unknown): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    if (e instanceof ProjectError) return e.code;
    throw e;
  }
};

function world() {
  const home = tmp();
  const work = tmp();
  const api = gitRepo(path.join(work, "api"));
  const web = gitRepo(path.join(work, "web"));
  const file = path.join(home, "projects.json");
  const p = createProject("Shop", [api, web], { file, main: api });
  return { home, work, api, web, file, p };
}

test("2.1: set-default stores the default member and per-tool choices, raises the revision, refuses a stale one", () => {
  const w = world();
  const a = setStartDefaults(w.p.id, { repo: w.web, tool: "claude", where: "hosted", model: "opus", effort: "high", account: "work", tree: true }, { file: w.file, expect: w.p.revision });
  assert.equal(a.revision, w.p.revision + 1);
  assert.deepEqual(a.startDefaults, { repo: w.web, tool: "claude", where: "hosted", tools: { claude: { model: "opus", effort: "high", account: "work", tree: true } } });
  assert.equal(code(() => setStartDefaults(w.p.id, { tool: "codex", model: "gpt-5" }, { file: w.file, expect: w.p.revision })), "stale-revision");
  const b = setStartDefaults(w.p.id, { tool: "codex", model: "gpt-5", tree: false }, { file: w.file, expect: a.revision });
  assert.deepEqual(b.startDefaults?.tools, { claude: { model: "opus", effort: "high", account: "work", tree: true }, codex: { model: "gpt-5", tree: false } });
  assert.equal(b.startDefaults?.tool, "codex", "naming a tool makes it the default tool");
  assert.deepEqual(readProjects(w.file).projects[0]!.startDefaults, b.startDefaults);
});

test("2.1: bad values are refused and write nothing", () => {
  const w = world();
  const bad = (patch: Parameters<typeof setStartDefaults>[1]) => code(() => setStartDefaults(w.p.id, patch, { file: w.file }));
  assert.equal(bad({ repo: w.work }), "no-member");
  assert.equal(bad({ model: "opus" }), "bad-value", "a choice belongs to a tool");
  assert.equal(bad({ tool: "vim" as never }), "bad-value");
  assert.equal(bad({ tool: "claude", model: "two\nlines" }), "bad-value");
  assert.equal(bad({ tool: "claude", account: "a/b" }), "bad-value");
  assert.equal(bad({ where: "cloud" as never }), "bad-value");
  assert.equal(bad({ clear: true, tool: "claude", model: "x" }), "bad-value", "--clear takes nothing but a tool");
  assert.equal(bad({}), "bad-value", "nothing to set");
  assert.equal(readProjects(w.file).projects[0]!.revision, w.p.revision);
});

test("2.1: --clear removes all defaults, or one tool's; removing the default member drops it", () => {
  const w = world();
  setStartDefaults(w.p.id, { repo: w.web, tool: "claude", model: "opus" }, { file: w.file });
  setStartDefaults(w.p.id, { tool: "codex", model: "gpt-5" }, { file: w.file });
  const one = setStartDefaults(w.p.id, { clear: true, tool: "codex" }, { file: w.file });
  assert.deepEqual(one.startDefaults?.tools, { claude: { model: "opus" } });
  assert.equal(one.startDefaults?.tool, "claude", "the default tool falls back to one still set");
  const gone = removeMember(w.p.id, w.web, { file: w.file });
  assert.equal(gone.startDefaults?.repo, undefined);
  const none = setStartDefaults(w.p.id, { clear: true }, { file: w.file });
  assert.equal(none.startDefaults, undefined);
  assert.ok(!("startDefaults" in JSON.parse(fs.readFileSync(w.file, "utf8")).projects[0]), "cleared from the file");
});

test("2.1: a field this build does not know inside the defaults survives a write; a project without defaults gets none", () => {
  const w = world();
  setStartDefaults(w.p.id, { tool: "claude", model: "opus" }, { file: w.file });
  const raw = JSON.parse(fs.readFileSync(w.file, "utf8"));
  raw.projects[0].startDefaults.later = { x: 1 };
  raw.projects[0].startDefaults.tools.claude.sandbox = "strict";
  fs.writeFileSync(w.file, JSON.stringify(raw));
  renameProject(w.p.id, "Shop 2", { file: w.file });
  setStartDefaults(w.p.id, { tool: "claude", effort: "low" }, { file: w.file });
  const after = JSON.parse(fs.readFileSync(w.file, "utf8")).projects[0].startDefaults;
  assert.deepEqual(after.later, { x: 1 });
  assert.equal(after.tools.claude.sandbox, "strict");
  assert.equal(after.tools.claude.effort, "low");
  const other = createProject("Docs", [gitRepo(path.join(w.work, "docs"))], { file: w.file });
  assert.equal(other.startDefaults, undefined);
});

test("4.3: the advisor is a remembered name for Claude, round-trips through the file, and is refused for a tool without one", () => {
  const w = world();
  const a = setStartDefaults(w.p.id, { tool: "claude", model: "sonnet", advisor: "opus" }, { file: w.file });
  assert.deepEqual(a.startDefaults?.tools, { claude: { model: "sonnet", advisor: "opus" } });
  assert.deepEqual(readProjects(w.file).projects[0]!.startDefaults?.tools, { claude: { model: "sonnet", advisor: "opus" } });
  assert.equal(code(() => setStartDefaults(w.p.id, { tool: "codex", advisor: "opus" }, { file: w.file })), "bad-value");
  assert.equal(code(() => setStartDefaults(w.p.id, { tool: "claude", advisor: "--x y" }, { file: w.file })), "bad-value");
  assert.equal(code(() => setStartDefaults(w.p.id, { advisor: "opus" }, { file: w.file })), "bad-value");
  const kept = setStartDefaults(w.p.id, { tool: "claude", effort: "low" }, { file: w.file });
  assert.deepEqual(kept.startDefaults?.tools?.claude, { model: "sonnet", advisor: "opus", effort: "low" });
});

test("2.1 CLI: project set-default with --revision, and project show --json carries startDefaults", { skip: built }, () => {
  const w = world();
  const run = (...a: string[]) => {
    const r = spawnSync("node", [CLI, "project", ...a, "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: w.home, HOME: w.home, USERPROFILE: w.home, NO_COLOR: "1" }, encoding: "utf8" });
    return { status: r.status, body: JSON.parse(r.stdout) };
  };
  const set = run("set-default", w.p.id, "--revision", String(w.p.revision), "--repo", w.web, "--tool", "codex", "--model", "gpt-5", "--effort", "high", "--account", "work", "--tree", "off", "--where", "terminal");
  assert.equal(set.status, 0, JSON.stringify(set.body));
  assert.deepEqual(set.body.project.startDefaults, { repo: w.web, tool: "codex", where: "terminal", tools: { codex: { model: "gpt-5", effort: "high", account: "work", tree: false } } });
  assert.deepEqual(run("show", w.p.id).body.project.startDefaults, set.body.project.startDefaults);
  const stale = run("set-default", w.p.id, "--revision", String(w.p.revision), "--tool", "claude");
  assert.deepEqual([stale.status, stale.body.error], [1, "stale-revision"]);
  assert.deepEqual([run("set-default", w.p.id, "--tree", "maybe", "--tool", "claude").body.error], ["bad-value"]);
  const cleared = run("set-default", w.p.id, "--clear");
  assert.equal(cleared.body.project.startDefaults, undefined);
});

test("2.1: --tool, --tree and --where take a value for `project` only; elsewhere they stay switches", () => {
  assert.deepEqual(parseArgs(["project", "set-default", "p-1", "--tree", "off", "--where", "hosted", "--tool", "codex"]).flags, { tree: "off", where: "hosted", tool: "codex" });
  assert.deepEqual(parseArgs(["project", "set-default", "p-1", "--tree", "off"]).positional, ["set-default", "p-1"]);
  assert.deepEqual(parseArgs(["sessions", "--tree"]).flags, { tree: true });
  assert.deepEqual(parseArgs(["focus", "k", "--where", "--json"]).flags, { where: true, json: true });
});

// road-to-a-tree-of-its-own-and-one-step-to-ship 2.1 (ADR-012 3 as amended):
// the repository default "new sessions get their own tree", the install-level
// rule for a new and an existing installation, the one-time offer, and where
// a start decides its placement.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { freshStart, placeStart } from "../src/start-choice.js";
import { offerCandidate, readTreeDefaults, repoKey, setTreeDefault, storeHasHistory, treeDefaultFor, TREE_DEFAULT_OFFER } from "../src/worktree-default.js";
import { LAUNCHES_SCHEMA } from "../src/store/store.js";
import { openDriverSync } from "../src/store/driver.js";

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-wtd-")));

function repo(): { root: string; repo: string } {
  const root = tmp();
  const r = path.join(root, "app");
  fs.mkdirSync(path.join(r, "sub"), { recursive: true });
  const g = (...a: string[]) => execFileSync("git", ["-C", r, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(r, "sub", "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  return { root, repo: r };
}

test("a new installation (no store yet) defaults to on and is never offered anything", () => {
  const d = readTreeDefaults(path.join(tmp(), "worktree-default.json"), () => false);
  assert.deepEqual([d.install, d.installBy, d.offer], ["on", "new-installation", "none"]);
});

test("an installation that already started sessions keeps today's behaviour (off) and is offered the default once", () => {
  const d = readTreeDefaults(path.join(tmp(), "worktree-default.json"), () => true);
  assert.deepEqual([d.install, d.installBy, d.offer], ["off", "existing-installation", "pending"]);
});

test("the first read is written, so a later read keeps the answer after sessions exist", () => {
  const file = path.join(tmp(), "worktree-default.json");
  readTreeDefaults(file, () => false);
  assert.ok(fs.existsSync(file));
  const again = readTreeDefaults(file, () => true);
  assert.equal(again.install, "on", "a new installation stays new after its first session");
});

test("storeHasHistory: no store file is a new installation; a launch record or a session row is an existing one", () => {
  const root = tmp();
  assert.equal(storeHasHistory(root), false);
  const file = path.join(root, "store", "agent-switch.db");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = openDriverSync(file);
  db.exec(LAUNCHES_SCHEMA);
  db.close();
  assert.equal(storeHasHistory(root), false, "an empty store has started nothing");
  const w = openDriverSync(file);
  w.run("INSERT INTO launches (id, provider, account, origin, cwd, started_at) VALUES ('l1', 'claude', 'work', 'as-chat', '/r', '2026-12-01T00:00:00Z')");
  w.close();
  assert.equal(storeHasHistory(root), true);
});

test("a repository's own value wins over the install default; off for one repository restores today's behaviour there", () => {
  const { repo: r } = repo();
  const file = path.join(tmp(), "worktree-default.json");
  readTreeDefaults(file, () => false);
  assert.deepEqual(treeDefaultFor(r, file), { on: true, source: "install", repo: repoKey(r), git: true });
  setTreeDefault("off", { repo: repoKey(r)! }, file);
  assert.deepEqual(treeDefaultFor(path.join(r, "sub"), file), { on: false, source: "repo", repo: repoKey(r), git: true });
});

test("--all off is everywhere: the install default goes off and every repository's own value is dropped; it answers the offer", () => {
  const { repo: r } = repo();
  const file = path.join(tmp(), "worktree-default.json");
  readTreeDefaults(file, () => true);
  setTreeDefault("on", { repo: repoKey(r)! }, file);
  assert.equal(treeDefaultFor(r, file).on, true);
  const d = setTreeDefault("off", { all: true }, file);
  assert.deepEqual([d.install, d.offer, Object.keys(d.repos).length], ["off", "answered", 0]);
  assert.equal(treeDefaultFor(r, file).on, false);
});

test("outside git the default is never on: there is nothing to make a tree of", () => {
  const file = path.join(tmp(), "worktree-default.json");
  readTreeDefaults(file, () => false);
  assert.deepEqual(treeDefaultFor(tmp(), file), { on: false, source: "install", repo: null, git: false });
});

test("the offer is one Needs-you System item while pending, with a fixed version so Later hides it for good", () => {
  const file = path.join(tmp(), "worktree-default.json");
  const d = readTreeDefaults(file, () => true);
  const c = offerCandidate(d)!;
  assert.deepEqual([c.kind, c.subject, c.version, c.verb], ["update", TREE_DEFAULT_OFFER, "1", "Turn on"]);
  assert.equal(offerCandidate(setTreeDefault("on", { all: true }, file)), null, "answered: never again");
  assert.equal(offerCandidate(readTreeDefaults(path.join(tmp(), "x.json"), () => false)), null, "a new installation is not offered");
});

test("placeStart: asked wins both ways; the default decides only a fresh start in a git checkout", () => {
  const { repo: r } = repo();
  const on = () => ({ on: true });
  const off = () => ({ on: false });
  assert.deepEqual(placeStart(r, true, { read: off }), { tree: true, why: "asked" });
  assert.deepEqual(placeStart(r, false, { read: on }), { tree: false, why: "asked-off" });
  assert.deepEqual(placeStart(r, undefined, { read: on }), { tree: true, why: "default" });
  assert.deepEqual(placeStart(r, undefined, { read: off }), { tree: false, why: "default-off" });
  assert.deepEqual(placeStart(r, undefined, { read: on, continuation: true }), { tree: false, why: "continuation" });
  assert.deepEqual(placeStart(tmp(), undefined, { read: on }), { tree: false, why: "not-git" });
});

test("placeStart: a start inside a tree already is placed — the default makes no second one", () => {
  const { repo: r } = repo();
  const tree = path.join(r, ".worktrees", "t1");
  execFileSync("git", ["-C", r, "worktree", "add", "-q", "-b", "worktree-t1", tree]);
  assert.deepEqual(placeStart(tree, undefined, { read: () => ({ on: true }) }), { tree: false, why: "in-tree" });
});

test("freshStart: a resume, continue or fork continues a session and never gets a tree of its own", () => {
  assert.equal(freshStart("claude", []), true);
  assert.equal(freshStart("claude", ["fix the login"]), true);
  assert.equal(freshStart("claude", ["--model", "opus", "go"]), true);
  assert.equal(freshStart("claude", ["--resume", "9f640d3b-0a51-47b5-944c-934d3148a098"]), false);
  assert.equal(freshStart("claude", ["-c"]), false);
  assert.equal(freshStart("claude", ["--resume", "9f640d3b-0a51-47b5-944c-934d3148a098", "--fork-session"]), false);
  assert.equal(freshStart("claude", ["mcp", "list"]), false, "a subcommand is not a session");
  assert.equal(freshStart("codex", []), true);
  assert.equal(freshStart("codex", ["resume", "abc"]), false);
  assert.equal(freshStart("antigravity", []), true);
});

// ---------- the command ----------

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cmd = new URL("../src/commands/worktree-default.js", import.meta.url).href;
void HERE;

function cli(home: string, args: string[], cwd: string) {
  const code = `const { cmdWorktreeDefault } = await import(${JSON.stringify(cmd)}); const { parseArgs } = await import(${JSON.stringify(new URL("../src/args.js", import.meta.url).href)}); const p = parseArgs(["worktree-default", ...${JSON.stringify(args)}]); cmdWorktreeDefault(p.positional, p.flags);`;
  return spawnSync(process.execPath, ["--input-type=module", "-e", code], { cwd, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", timeout: 20_000 });
}

test("worktree-default status --json: the value for the folder's repository, where it comes from, and who shares the checkout", () => {
  const { repo: r } = repo();
  const home = tmp();
  const s = cli(home, ["status", "--cwd", r, "--json"], home);
  assert.equal(s.status, 0, s.stderr);
  const o = JSON.parse(s.stdout);
  assert.deepEqual([o.on, o.source, o.repo, o.git, o.install, o.installBy, o.offer], [true, "install", repoKey(r), true, "on", "new-installation", "none"]);
  assert.deepEqual(o.shared, []);
});

test("worktree-default on|off for one repository, and --all; a plain status says it in words", () => {
  const { repo: r } = repo();
  const home = tmp();
  assert.equal(cli(home, ["off", "--cwd", r], home).status, 0);
  const st = cli(home, ["status", "--cwd", r], home);
  assert.match(st.stdout, /off for .*app.*this repository's own setting/s);
  assert.equal(cli(home, ["on", "--all"], home).status, 0);
  const all = JSON.parse(cli(home, ["status", "--cwd", r, "--json"], home).stdout);
  assert.deepEqual([all.on, all.source, all.install, all.offer], [true, "install", "on", "none"], "a new installation was never offered anything");
});

test("worktree-default task-folders: off by default, on and off stored, status names it; a wrong value is refused", () => {
  const { repo: r } = repo();
  const home = tmp();
  assert.equal(JSON.parse(cli(home, ["status", "--cwd", r, "--json"], home).stdout).taskFolders, "off");
  const on = cli(home, ["task-folders", "on", "--json"], home);
  assert.equal(on.status, 0, on.stderr);
  assert.deepEqual(JSON.parse(on.stdout), { ok: true, taskFolders: "on" });
  assert.equal(JSON.parse(cli(home, ["status", "--cwd", r, "--json"], home).stdout).taskFolders, "on");
  assert.match(cli(home, ["status", "--cwd", r], home).stdout, /Task folders: on/);
  const off = cli(home, ["task-folders", "off"], home);
  assert.match(off.stdout, /each repository's own \.worktrees/);
  assert.equal(JSON.parse(cli(home, ["task-folders", "--json"], home).stdout).taskFolders, "off");
  assert.notEqual(cli(home, ["task-folders", "maybe"], home).status, 0);
  assert.notEqual(cli(home, ["task-folders", "on", "--all"], home).status, 0);
});

test("worktree-default refuses what it cannot do: no value, a folder outside git, --all with --cwd", () => {
  const home = tmp();
  assert.notEqual(cli(home, ["maybe"], home).status, 0);
  const outside = cli(home, ["on", "--cwd", tmp()], home);
  assert.notEqual(outside.status, 0);
  assert.match(outside.stderr, /not a git repository/);
  assert.notEqual(cli(home, ["on", "--all", "--cwd", home], home).status, 0);
});

// ---------- said at the start (2.4, G7) ----------

test("sharedCheckout: two live fixture sessions in one checkout are named for a start there; a tree of it, an ended one and another repo are not", async () => {
  const { sharedCheckout } = await import("../src/commands/diff.js");
  const { repo: r } = repo();
  const { repo: other } = repo();
  const tree = path.join(r, ".worktrees", "t2");
  execFileSync("git", ["-C", r, "worktree", "add", "-q", "-b", "worktree-t2", tree]);
  const rows = [
    { key: "claude/work/a", toplevel: r, live: true },
    { key: "codex/cx/b", toplevel: r, live: true },
    { key: "claude/work/ended", toplevel: r, live: false },
    { key: "claude/work/in-tree", toplevel: tree, live: true },
    { key: "claude/work/elsewhere", toplevel: other, live: true },
  ];
  assert.deepEqual(sharedCheckout(path.join(r, "sub"), rows), ["claude/work/a", "codex/cx/b"]);
  assert.deepEqual(sharedCheckout(tree, rows), ["claude/work/in-tree"]);
  assert.deepEqual(sharedCheckout(tmp(), rows), [], "outside git nobody shares a checkout");
});

test("sharedLine: names each session, offers a tree, and offers to join one Agent Nexus hosts; it never says the start is refused", async () => {
  const { sharedLine } = await import("../src/commands/worktree-default.js");
  assert.equal(sharedLine([]), null);
  const line = sharedLine([{ key: "claude/work/a", title: "Fix login", hosted: false }, { key: "codex/cx/b", title: null, hosted: true }])!;
  assert.match(line, /claude\/work\/a \(Fix login\), codex\/cx\/b/);
  assert.match(line, /start with --worktree/);
  assert.match(line, /agent-nexus host attach codex\/cx\/b/);
  assert.doesNotMatch(line, /refus/);
});

// ---------- a continuation keeps the tree (2.3, W6) ----------

test("windowCwd: a hosted session moved to another account resumes in its own window's folder — its tree — not where the command runs", async () => {
  const { windowCwd } = await import("../src/commands/takeover.js");
  const rows = [{ key: "claude/work/a", cwd: "/code/app/.worktrees/fix-a1b2" }, { key: "claude/work/b", cwd: "/code/app" }];
  assert.equal(windowCwd(rows, "claude/work/a", "/Applications"), "/code/app/.worktrees/fix-a1b2");
  assert.equal(windowCwd(rows, "claude/work/gone", "/here"), "/here");
});

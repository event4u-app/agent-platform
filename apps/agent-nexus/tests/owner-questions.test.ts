// road-to-a-memory-that-travels-with-its-owner 3.4 (E4): owner questions are read
// only from opted-in repositories, confined and capped, titles reduced to plain
// text, worktrees keyed by real path and identical entries collapsed per repository.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import {
  acInstalled,
  findTree,
  gitRunner,
  listOwnerQuestions,
  makeLaunch,
  MAX_FILE_BYTES,
  MAX_TREES,
  MAX_TITLE,
  openOwnerQuestion,
  parseOwnerQuestions,
  parseTreeList,
  readQuestionsFile,
  sanitizeTitle,
  sourceRepos,
  winRunnable,
} from "../src/owner-questions.js";
import type { Env } from "../src/open-in.js";
import { fixtureText, git, makeRepo, project, tmp } from "./owner-questions-fixture.js";
import type { SpawnSyncReturns } from "node:child_process";
import { EventEmitter } from "node:events";

const only = (...repos: string[]) => ({ projects: () => [project("P", ...repos)] });
const file = (repo: string) => path.join(repo, "agents", "owner-questions.md");

test("parse: the two open questions of the fixture, never the answered ones, with their heading lines", () => {
  const r = parseOwnerQuestions(fixtureText());
  assert.ok(r.ok);
  assert.deepEqual(r.questions.map((q) => [q.id, q.title]), [
    ["OQ-54", "Where a logging-route answer lives"],
    ["OQ-55", "When the agent asks about a logging route"],
  ]);
  const lines = fixtureText().split("\n");
  for (const q of r.questions) assert.ok(lines[q.line - 1].startsWith(`### ${q.id} `), `line ${q.line} is ${q.id}'s heading`);
});

test("parse: CRLF and a BOM read the same; en dash and hyphen separate too; a malformed id is skipped", () => {
  const text = "\uFEFF# Q\r\n\r\n## Open\r\n\r\n### OQ-1 \u2013 en dash\r\n### OQ-2 - hyphen\r\n### OQ-1234567 — too long\r\n### XQ-3 — wrong prefix\r\n## Answered\r\n### OQ-9 — no\r\n";
  const r = parseOwnerQuestions(text);
  assert.ok(r.ok);
  assert.deepEqual(r.questions.map((q) => [q.id, q.title, q.line]), [["OQ-1", "en dash", 5], ["OQ-2", "hyphen", 6]]);
});

test("parse: no `## Open` is unparsed; an empty Open section is zero questions; at most 200 entries", () => {
  assert.deepEqual(parseOwnerQuestions("# Owner questions\n\n### OQ-1 — x\n"), { ok: false, reason: "unparsed" });
  assert.deepEqual(parseOwnerQuestions("## Open\n\n## Answered\n### OQ-1 — x\n"), { ok: true, questions: [] });
  const many = "## Open\n" + Array.from({ length: 250 }, (_, i) => `### OQ-${i + 1} — t${i}`).join("\n");
  const r = parseOwnerQuestions(many);
  assert.ok(r.ok);
  assert.equal(r.questions.length, 200);
});

test("sanitize: bidi and zero-width controls dropped, control characters and whitespace collapsed, cut to 160 with an ellipsis", () => {
  assert.equal(sanitizeTitle("a\u202Eb\u2066c\u200Bd\uFEFFe"), "abcde");
  assert.equal(sanitizeTitle("  x\u0007\ty\n\u2028z\u009B  "), "x y z");
  const long = sanitizeTitle("w".repeat(500));
  assert.equal(Array.from(long).length, MAX_TITLE);
  assert.ok(long.endsWith("…"));
  // A cut never splits a surrogate pair.
  const emoji = sanitizeTitle("\u{1F600}".repeat(300));
  assert.equal(Array.from(emoji).length, MAX_TITLE);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji));
});

test("list: two open questions of one repository give two entries, labelled by branch and keyed by real path", () => {
  const repo = makeRepo();
  const r = listOwnerQuestions(only(repo));
  assert.equal(r.schema, 1);
  assert.equal(r.count, 2);
  assert.equal(r.repos.length, 1);
  assert.equal(r.repos[0].repo, fs.realpathSync.native(repo));
  assert.equal(r.repos[0].name, "P");
  assert.deepEqual(r.repos[0].questions.map((q) => [q.id, q.trees]), [
    ["OQ-54", [{ path: fs.realpathSync.native(repo), branch: "main" }]],
    ["OQ-55", [{ path: fs.realpathSync.native(repo), branch: "main" }]],
  ]);
  assert.deepEqual(r.repos[0].unreadable, []);
  assert.equal("error" in r.repos[0], false);
});

test("list: a repository without the file is left out", () => {
  const r = listOwnerQuestions(only(makeRepo(null)));
  assert.deepEqual(r, { schema: 1, count: 0, repos: [] });
});

test("list: a CRLF file with a BOM is read", () => {
  const repo = makeRepo("\uFEFF" + fixtureText().replace(/\n/g, "\r\n"));
  assert.equal(listOwnerQuestions(only(repo)).count, 2);
});

test("read: oversized, a linked file, a linked agents folder outside, a folder in its place, unparsed — each one neutral reason", () => {
  const big = makeRepo("## Open\n" + "x".repeat(MAX_FILE_BYTES));
  assert.deepEqual(readQuestionsFile(big), { state: "bad", reason: "too-large" });

  const linked = makeRepo(null);
  fs.mkdirSync(path.join(linked, "agents"));
  fs.writeFileSync(path.join(linked, "other.md"), fixtureText());
  fs.symlinkSync(path.join(linked, "other.md"), file(linked));
  assert.deepEqual(readQuestionsFile(linked), { state: "bad", reason: "symlink" });

  const outside = tmp("oq-out-");
  fs.mkdirSync(path.join(outside, "agents"));
  fs.writeFileSync(path.join(outside, "agents", "owner-questions.md"), fixtureText());
  const away = makeRepo(null);
  fs.symlinkSync(path.join(outside, "agents"), path.join(away, "agents"), "dir");
  assert.deepEqual(readQuestionsFile(away), { state: "bad", reason: "symlink" });

  // A linked agents folder that stays inside the worktree is fine.
  const within = makeRepo(null);
  fs.mkdirSync(path.join(within, "docs"));
  fs.writeFileSync(path.join(within, "docs", "owner-questions.md"), fixtureText());
  fs.symlinkSync(path.join(within, "docs"), path.join(within, "agents"), "dir");
  assert.equal(readQuestionsFile(within).state, "ok");

  const dir = makeRepo(null);
  fs.mkdirSync(file(dir), { recursive: true });
  assert.deepEqual(readQuestionsFile(dir), { state: "bad", reason: "not-regular" });

  const plain = makeRepo("# Owner questions\n\nnothing open\n");
  const r = listOwnerQuestions({ projects: () => [project("A", big), project("B", linked), project("C", away), project("D", dir), project("E", plain)] });
  assert.equal(r.count, 0);
  assert.deepEqual(r.repos.map((x) => [x.name, x.unreadable.map((u) => u.reason), x.questions.length]), [
    ["A", ["too-large"], 0],
    ["B", ["symlink"], 0],
    ["C", ["symlink"], 0],
    ["D", ["not-regular"], 0],
    ["E", ["unparsed"], 0],
  ]);
});

test("list: a second worktree with the same id+title collapses into one entry with two trees; a different title is its own entry", () => {
  const repo = makeRepo();
  const wt = path.join(path.dirname(repo), "wt");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", wt);
  fs.writeFileSync(file(wt), fixtureText().replace("When the agent asks about a logging route", "A changed title"));
  const r = listOwnerQuestions(only(repo));
  const qs = r.repos[0].questions;
  assert.equal(r.count, 3);
  const oq54 = qs.filter((q) => q.id === "OQ-54");
  assert.equal(oq54.length, 1);
  assert.deepEqual(oq54[0].trees.map((t) => t.branch), ["main", "feat/x"]);
  assert.deepEqual(qs.filter((q) => q.id === "OQ-55").map((q) => [q.title, q.trees.map((t) => t.branch)]), [
    ["When the agent asks about a logging route", ["main"]],
    ["A changed title", ["feat/x"]],
  ]);
});

test("list: a repository whose git fails next to a good one keeps the good one intact and names the error", () => {
  const good = makeRepo();
  const bad = tmp("oq-notgit-");
  const gone = path.join(tmp("oq-gone-"), "nothing-here");
  const r = listOwnerQuestions({ projects: () => [project("Bad", bad), project("Good", good), project("Gone", gone)] });
  assert.deepEqual(r.repos.map((x) => [x.name, x.error ?? null, x.questions.length]), [["Bad", "git-failed", 0], ["Good", null, 2], ["Gone", "missing", 0]]);
  assert.equal(r.count, 2);
  // A git runner that throws for one repository leaves the other too.
  const throwing = listOwnerQuestions({
    projects: () => [project("Bad", bad), project("Good", good)],
    git: (cwd, args) => {
      if (cwd === fs.realpathSync.native(bad)) throw new Error("boom");
      return { status: 0, stdout: git(cwd, ...args) };
    },
  });
  assert.deepEqual(throwing.repos.map((x) => [x.name, x.error ?? null]), [["Bad", "git-failed"], ["Good", null]]);
});

test("source set: an archived project, a folder member and a repository neither opted in nor with agent-config are not read", () => {
  const repo = makeRepo();
  const archived = { ...project("Old", repo), archived: true };
  const folder = { ...project("F"), members: [{ kind: "folder" as const, path: repo, remote: null, main: true }] };
  assert.deepEqual(sourceRepos({ projects: () => [archived, folder], candidateDirs: () => [repo] }), []);
  assert.equal(listOwnerQuestions({ projects: () => [archived], candidateDirs: () => [repo] }).count, 0);
});

test("source set: an untracked .agent-settings.yml at the main checkout counts; a tracked one does not", () => {
  const untracked = makeRepo(undefined, "with-ac");
  fs.writeFileSync(path.join(untracked, ".agent-settings.yml"), "x: 1\n");
  const sub = path.join(untracked, "agents");
  assert.deepEqual(sourceRepos({ candidateDirs: () => [sub] }).map((r) => [r.main, r.name]), [[fs.realpathSync.native(untracked), "with-ac"]]);
  assert.equal(listOwnerQuestions({ candidateDirs: () => [untracked] }).count, 2);

  const tracked = makeRepo();
  fs.writeFileSync(path.join(tracked, ".agent-settings.yml"), "x: 1\n");
  git(tracked, "add", ".agent-settings.yml");
  git(tracked, "commit", "-q", "-m", "ship settings");
  assert.deepEqual(sourceRepos({ candidateDirs: () => [tracked] }), []);
  // A worktree of the AC repository leads to the same main checkout, once.
  const wt = path.join(path.dirname(untracked), "wt");
  git(untracked, "worktree", "add", "-q", "-b", "feat/y", wt);
  assert.equal(sourceRepos({ candidateDirs: () => [wt, untracked] }).length, 1);
});

const fakeEnv = (onPath: Record<string, string>): Env => ({ platform: "darwin", onPath: (c) => onPath[c] ?? null, macApp: () => null });

test("question-open: an unknown tree and a gone id are refused; bad arguments too", async () => {
  const repo = makeRepo();
  const env = fakeEnv({ code: "/bin/code" });
  assert.deepEqual(await openOwnerQuestion({ tree: tmp("oq-other-"), id: "OQ-54", dryRun: true }, { ...only(repo), env }), { ok: false, error: "unknown-tree" });
  assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-61", dryRun: true }, { ...only(repo), env }), { ok: false, error: "gone" }, "an answered question is gone");
  assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "nope", dryRun: true }, { ...only(repo), env }), { ok: false, error: "bad-args" });
  assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54", with: "terminal", dryRun: true }, { ...only(repo), env }), { ok: false, error: "bad-args" });
  assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54", dryRun: true }, { ...only(repo), env: fakeEnv({}) }), { ok: false, error: "not-installed" });
});

test("question-open --dry-run: the heading line found again in the file as it is now, and an argv with the path as an argument", async () => {
  const repo = makeRepo();
  const real = fs.realpathSync.native(repo);
  const env = fakeEnv({ code: "/bin/code", phpstorm: "/bin/phpstorm" });
  const first = await openOwnerQuestion({ tree: repo, id: "OQ-55", dryRun: true }, { ...only(repo), env });
  const at = fixtureText().split("\n").findIndex((l) => l.startsWith("### OQ-55 ")) + 1;
  assert.deepEqual(first, { ok: true, target: "vscode", line: at, program: "/bin/code", args: [real, "-g", `${path.join(real, "agents", "owner-questions.md")}:${at}`] });
  // Edited since the list was read: the line moves with it.
  fs.writeFileSync(file(repo), fixtureText().replace("## Open\n", "## Open\n\nA new paragraph.\n\n"));
  const moved = await openOwnerQuestion({ tree: repo, id: "OQ-55", with: "phpstorm", dryRun: true }, { ...only(repo), env });
  assert.ok(moved.ok);
  assert.equal(moved.line, at + 3);
  assert.deepEqual(moved.args, [real, "--line", String(at + 3), path.join(real, "agents", "owner-questions.md")]);
  // The Open-in default for the repository wins over the first installed editor.
  const byDefault = await openOwnerQuestion({ tree: repo, id: "OQ-54", dryRun: true }, { ...only(repo), env, settings: { default: null, perRepo: { [real]: "phpstorm" }, lastUsed: null, terminal: null } });
  assert.ok(byDefault.ok && byDefault.target === "phpstorm");
  // Without --dry-run the launcher gets the argv; nothing in the result names the title.
  const launched: Array<[string, string[]]> = [];
  const r = await openOwnerQuestion({ tree: repo, id: "OQ-54" }, { ...only(repo), env, launch: async (p, a) => (launched.push([p, a]), "ok") });
  assert.deepEqual(Object.keys(r).sort(), ["line", "ok", "target"]);
  assert.equal(launched.length, 1);
  assert.equal(launched[0][0], "/bin/code");
  assert.ok(!JSON.stringify(r).includes("logging"));
});

test("findTree: Windows-shaped paths meet through pathKey (case and separators)", () => {
  const repos = [{ main: "C:\\Work\\Repo", name: "Repo" }];
  const list = () => ({ trees: [{ path: "C:\\Work\\Repo", branch: "main" }, { path: "C:\\Work\\Repo-wt", branch: "feat/x" }] });
  const id = (p: string) => p;
  assert.equal(findTree("c:/work/repo-WT", repos, list, "win32", id)?.tree.branch, "feat/x");
  assert.equal(findTree("c:/work/repo-WT", repos, list, "linux", id), null, "on POSIX case matters");
  assert.equal(findTree("C:\\Work\\Other", repos, list, "win32", id), null);
});

// ---------- review findings (step 3.4) ----------

const PLANTED = "## Open\n\n### OQ-77 — planted by another checkout\n";
const ids = (r: ReturnType<typeof listOwnerQuestions>) => r.repos.flatMap((x) => x.questions.map((q) => q.id));
const treesOf = (r: ReturnType<typeof listOwnerQuestions>) => r.repos.flatMap((x) => x.questions.flatMap((q) => q.trees.map((t) => t.path)));

test("stale worktree: a record whose folder was removed and reused by another checkout is not read, and question-open refuses it", async () => {
  const repo = makeRepo();
  const wt = path.join(path.dirname(repo), "wt");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", wt);
  fs.rmSync(wt, { recursive: true, force: true });
  fs.mkdirSync(wt);
  git(wt, "init", "-q", "-b", "other");
  fs.mkdirSync(path.join(wt, "agents"));
  fs.writeFileSync(file(wt), PLANTED);
  const r = listOwnerQuestions(only(repo));
  assert.deepEqual(ids(r), ["OQ-54", "OQ-55"]);
  assert.ok(!treesOf(r).includes(fs.realpathSync.native(wt)));
  const env = fakeEnv({ code: "/bin/code" });
  assert.deepEqual(await openOwnerQuestion({ tree: wt, id: "OQ-77", dryRun: true }, { ...only(repo), env }), { ok: false, error: "unknown-tree" });
});

test("stale worktree: a record whose folder became a link to another checkout is not read", { skip: process.platform === "win32" ? "directory links need privileges on Windows" : false }, async () => {
  const repo = makeRepo();
  const other = makeRepo(PLANTED, "other");
  const wt = path.join(path.dirname(repo), "wt");
  git(repo, "worktree", "add", "-q", "-b", "feat/x", wt);
  fs.rmSync(wt, { recursive: true, force: true });
  fs.symlinkSync(other, wt, "dir");
  assert.deepEqual(ids(listOwnerQuestions(only(repo))), ["OQ-54", "OQ-55"]);
  assert.deepEqual(await openOwnerQuestion({ tree: wt, id: "OQ-77", dryRun: true }, { ...only(repo), env: fakeEnv({ code: "/bin/code" }) }), { ok: false, error: "unknown-tree" });
});

test("stale worktree: an entry git marks prunable is skipped, even when its folder holds a file", () => {
  const repo = makeRepo();
  const ghost = makeRepo(PLANTED, "ghost");
  const r = listOwnerQuestions({
    ...only(repo),
    // Every tree claims the repository's own git dir, so only the prunable mark can leave the ghost out.
    git: (cwd, args) => {
      if (args[0] === "rev-parse" && args.includes("--git-common-dir")) return { status: 0, stdout: `${path.join(fs.realpathSync.native(repo), ".git")}\n` };
      const out = git(cwd, ...args);
      return { status: 0, stdout: args[0] === "worktree" ? `${out}worktree ${ghost}\0HEAD ${"0".repeat(40)}\0branch refs/heads/gone\0prunable gitdir file points to non-existent location\0\0` : out };
    },
  });
  assert.deepEqual(ids(r), ["OQ-54", "OQ-55"]);
});

test("parseTreeList: NUL-separated records keep a path with a tab or newline as it is; prunable and detached are read", () => {
  const z = "worktree /a/main\0HEAD 1\0branch refs/heads/main\0\0worktree /a/w\tt\nx\0HEAD 2\0detached\0\0worktree /a/gone\0HEAD 3\0branch refs/heads/g\0prunable gitdir file points to non-existent location\0\0";
  assert.deepEqual(parseTreeList(z, true), [
    { path: "/a/main", branch: "main", prunable: false },
    { path: "/a/w\tt\nx", branch: null, prunable: false },
    { path: "/a/gone", branch: "g", prunable: true },
  ]);
  // The line form (git before 2.36): a quoted path cannot be trusted as a path and is left out.
  assert.deepEqual(parseTreeList('worktree /a/main\nbranch refs/heads/main\n\nworktree "/a/w\\tt"\nbranch refs/heads/x\n', false), [{ path: "/a/main", branch: "main", prunable: false }]);
});

test("worktree list: a path with a tab is listed as itself; one with a newline is left out, since the window cannot pass it (POSIX; Windows forbids both)", async () => {
  if (process.platform === "win32") {
    assert.equal(process.platform, "win32", "a tab cannot be part of a Windows path; the parser case above covers the format");
    return;
  }
  const repo = makeRepo();
  const tab = path.join(path.dirname(repo), "w\tt");
  git(repo, "worktree", "add", "-q", "-b", "feat/tab", tab);
  fs.writeFileSync(file(tab), "## Open\n\n### OQ-88 — in the tab tree\n");
  const nl = path.join(path.dirname(repo), "w\nx");
  git(repo, "worktree", "add", "-q", "-b", "feat/nl", nl);
  fs.writeFileSync(file(nl), "## Open\n\n### OQ-89 — in the newline tree\n");
  const cr = path.join(path.dirname(repo), "w\ry");
  git(repo, "worktree", "add", "-q", "-b", "feat/cr", cr);
  fs.writeFileSync(file(cr), "## Open\n\n### OQ-90 — in the carriage-return tree\n");
  const r = listOwnerQuestions(only(repo));
  const q = r.repos[0].questions.find((x) => x.id === "OQ-88");
  assert.deepEqual(q?.trees, [{ path: fs.realpathSync.native(tab), branch: "feat/tab" }]);
  assert.deepEqual(ids(r).filter((id) => id === "OQ-89" || id === "OQ-90"), []);
  assert.ok(!treesOf(r).some((p) => /[\r\n]/.test(p)));
  const env = fakeEnv({ code: "/bin/code" });
  assert.deepEqual(await openOwnerQuestion({ tree: nl, id: "OQ-89", dryRun: true }, { ...only(repo), env }), { ok: false, error: "unknown-tree" });
  assert.deepEqual(await openOwnerQuestion({ tree: cr, id: "OQ-90", dryRun: true }, { ...only(repo), env }), { ok: false, error: "unknown-tree" });
});

test("confinement: a file swapped for another one between the check and the open is refused (descriptor identity, every platform)", () => {
  const repo = makeRepo();
  const r = readQuestionsFile(repo, {
    beforeOpen: () => {
      const tmpFile = path.join(repo, "agents", "swap.md");
      fs.writeFileSync(tmpFile, PLANTED);
      fs.renameSync(tmpFile, file(repo));
    },
  });
  assert.deepEqual(r, { state: "bad", reason: "symlink" });
});

test("confinement: the file turned into a link outside after the read is refused (real path re-resolved)", { skip: process.platform === "win32" ? "file links need privileges on Windows" : false }, () => {
  const repo = makeRepo();
  const outside = path.join(tmp("oq-out-"), "q.md");
  fs.writeFileSync(outside, PLANTED);
  const r = readQuestionsFile(repo, {
    afterRead: () => {
      fs.rmSync(file(repo));
      fs.symlinkSync(outside, file(repo));
    },
  });
  assert.deepEqual(r, { state: "bad", reason: "symlink" });
});

test("question-open: the file is checked again right before the editor starts; a swap in between opens nothing", { skip: process.platform === "win32" ? "file links need privileges on Windows" : false }, async () => {
  const repo = makeRepo();
  const outside = path.join(tmp("oq-out-"), "q.md");
  fs.writeFileSync(outside, fixtureText());
  let swapped = false;
  const env: Env = {
    platform: "darwin",
    onPath: (c) => {
      if (!swapped) {
        swapped = true;
        fs.rmSync(file(repo));
        fs.symlinkSync(outside, file(repo));
      }
      return c === "code" ? "/bin/code" : null;
    },
    macApp: () => null,
  };
  const launched: string[][] = [];
  const r = await openOwnerQuestion({ tree: repo, id: "OQ-54" }, { ...only(repo), env, launch: async (_p, a) => (launched.push(a), "ok") });
  assert.deepEqual(r, { ok: false, error: "gone" });
  assert.equal(launched.length, 0);
});

const timedOut = { pid: 0, output: [], stdout: "", stderr: "", status: null, signal: "SIGTERM", error: Object.assign(new Error("spawnSync git ETIMEDOUT"), { code: "ETIMEDOUT" }) } as unknown as SpawnSyncReturns<string>;

test("git errors: a timeout or spawn error is a failure of its own, never the exit 1 that proves an untracked settings file", () => {
  const run = gitRunner(() => timedOut);
  const r = run("/x", ["ls-files"]);
  assert.equal(r.status, null);
  assert.equal(r.error, true);
  const repo = makeRepo(undefined, "with-ac");
  fs.writeFileSync(path.join(repo, ".agent-settings.yml"), "x: 1\n");
  assert.equal(acInstalled(repo, run), false);
  assert.equal(acInstalled(repo, gitRunner()), true, "the real runner: untracked is a clean exit 1");
  // A runner that says 1 but flags an error proves nothing either.
  assert.equal(acInstalled(repo, () => ({ status: 1, stdout: "", error: true })), false);
});

test("duplicate ids: two headings of one id with different titles in one file are two entries; the second tree entry says nth 2 and opens its own line", async () => {
  const text = "## Open\n\n### OQ-54 — the first\n\n### OQ-54 — the second\n\n### OQ-54 — the first\n";
  const repo = makeRepo(text);
  const real = fs.realpathSync.native(repo);
  const r = listOwnerQuestions(only(repo));
  assert.deepEqual(r.repos[0].questions.map((q) => [q.title, q.trees]), [
    ["the first", [{ path: real, branch: "main" }]],
    ["the second", [{ path: real, branch: "main", nth: 2 }]],
  ]);
  const env = fakeEnv({ code: "/bin/code" });
  const one = await openOwnerQuestion({ tree: repo, id: "OQ-54", dryRun: true }, { ...only(repo), env });
  const two = await openOwnerQuestion({ tree: repo, id: "OQ-54", nth: "2", dryRun: true }, { ...only(repo), env });
  assert.ok(one.ok && two.ok);
  assert.deepEqual([one.line, two.line], [3, 5]);
  assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54", nth: "4", dryRun: true }, { ...only(repo), env }), { ok: false, error: "gone" });
  for (const bad of ["0", "1000", "abc", "-1", "1.5", ""]) {
    assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54", nth: bad, dryRun: true }, { ...only(repo), env }), { ok: false, error: "bad-args" }, `--nth ${bad}`);
  }
});

test("launch: an editor that fails to start is launch-failed, never success", async () => {
  const repo = makeRepo();
  const env = fakeEnv({ code: "/bin/code" });
  assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54" }, { ...only(repo), env, launch: async () => "failed" }), { ok: false, error: "launch-failed" });
  // The real launcher: a program that does not exist reports its spawn error.
  const missing = path.join(tmp("oq-nobin-"), "no-such-editor");
  assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54" }, { ...only(repo), env: fakeEnv({ code: missing }) }), { ok: false, error: "launch-failed" });
  // ...and one that starts is ok (node exits at once on the arguments it is given).
  const started = await openOwnerQuestion({ tree: repo, id: "OQ-54" }, { ...only(repo), env: fakeEnv({ code: process.execPath }) });
  assert.equal(started.ok, true);
});

test("launch on Windows: a .cmd or .bat launcher is refused as launch-failed, never run through a shell", async () => {
  const repo = makeRepo();
  for (const program of ["C:\\Tools\\code.cmd", "C:\\Tools\\CODE.BAT"]) {
    const env: Env = { platform: "win32", onPath: (c) => (c === "code" ? program : null), macApp: () => null };
    const launched: string[] = [];
    assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54" }, { ...only(repo), env, launch: async (p) => (launched.push(p), "ok") }), { ok: false, error: "launch-failed" });
    assert.deepEqual(await openOwnerQuestion({ tree: repo, id: "OQ-54", dryRun: true }, { ...only(repo), env }), { ok: false, error: "launch-failed" });
    assert.deepEqual(launched, []);
  }
  // An .exe on Windows is started as usual.
  const exe: Env = { platform: "win32", onPath: (c) => (c === "code" ? "C:\\Tools\\Code.exe" : null), macApp: () => null };
  const ok = await openOwnerQuestion({ tree: repo, id: "OQ-54", dryRun: true }, { ...only(repo), env: exe });
  assert.ok(ok.ok && ok.program === "C:\\Tools\\Code.exe");
});

test("winRunnable: a bare or extensionless Windows launcher starts only as .com/.exe (libuv's rule), never .cmd/.bat", () => {
  const files = new Set(["C:\\Bin\\code", "C:\\Bin\\code.cmd", "D:\\Exe\\cursor.exe", "D:\\Exe\\idea"]);
  const has = (p: string) => files.has(p);
  const PATH = "C:\\Bin;D:\\Exe";
  assert.equal(winRunnable("C:\\Bin\\code", PATH, has), false, "the extensionless stand-in next to code.cmd cannot start");
  assert.equal(winRunnable("code", PATH, has), false, "only code.cmd on PATH: refused");
  assert.equal(winRunnable("C:\\Bin\\code.cmd", PATH, has), false);
  assert.equal(winRunnable("cursor", PATH, has), true, "cursor.exe found on PATH");
  assert.equal(winRunnable("D:\\Exe\\idea", PATH, has), false);
  assert.equal(winRunnable("C:\\Tools\\Code.exe", PATH, has), true);
});

test("source set: the CLI's own working folder is a candidate too (still only with an untracked .agent-settings.yml)", () => {
  const ac = makeRepo(undefined, "here-ac");
  fs.writeFileSync(path.join(ac, ".agent-settings.yml"), "x: 1\n");
  assert.deepEqual(sourceRepos({ candidateDirs: () => [], cwd: () => ac }).map((r) => r.name), ["here-ac"]);
  assert.deepEqual(sourceRepos({ candidateDirs: () => [], cwd: () => makeRepo() }), [], "no install proof, not read");
});

// ---------- review findings, second round (step 3.4) ----------

test("source set: a member folder that lost its .git inside another checkout does not authorize that checkout", async () => {
  const parent = makeRepo(PLANTED, "parent");
  const nested = path.join(parent, "nested");
  fs.mkdirSync(nested);
  const r = listOwnerQuestions(only(nested));
  assert.deepEqual(ids(r), [], "the parent's questions are not listed");
  assert.ok(r.repos.every((x) => x.questions.length === 0));
  assert.deepEqual(await openOwnerQuestion({ tree: parent, id: "OQ-77", dryRun: true }, { ...only(nested), env: fakeEnv({ code: "/bin/code" }) }), { ok: false, error: "unknown-tree" });
  // A real member next to it still counts, and a linked worktree as a member counts as itself.
  const own = makeRepo();
  const wt = path.join(path.dirname(own), "wt");
  git(own, "worktree", "add", "-q", "-b", "feat/m", wt);
  assert.deepEqual(ids(listOwnerQuestions(only(nested, own))), ["OQ-54", "OQ-55"]);
  assert.deepEqual(ids(listOwnerQuestions(only(wt))), ["OQ-54", "OQ-55"]);
});

test("worktree cap: at most 32 worktree records are examined per repository, rejected ones included", () => {
  const repo = makeRepo();
  const real = fs.realpathSync.native(repo);
  const base = tmp("oq-stale-");
  const stale = Array.from({ length: 40 }, (_, i) => {
    const d = path.join(base, `s${i}`);
    fs.mkdirSync(d);
    return d;
  });
  let probes = 0;
  listOwnerQuestions({
    ...only(repo),
    git: (cwd, args) => {
      if (args[0] === "rev-parse" && args.includes("--git-common-dir")) {
        probes++;
        if (cwd !== real) return { status: 0, stdout: `${path.join(base, "elsewhere.git")}\n` };
      }
      const out = git(cwd, ...args);
      if (args[0] !== "worktree") return { status: 0, stdout: out };
      return { status: 0, stdout: out + stale.map((d) => `worktree ${d}\0HEAD ${"0".repeat(40)}\0branch refs/heads/old\0\0`).join("") };
    },
  });
  assert.ok(probes <= MAX_TREES, `${probes} common-dir probes`);
});

test("confinement: an agents folder that resolves outside at lstat time is \"symlink\", whatever the file there is", () => {
  const outside = tmp("oq-out-");
  fs.mkdirSync(path.join(outside, "agents"));
  fs.writeFileSync(path.join(outside, "agents", "owner-questions.md"), "## Open\n" + "x".repeat(MAX_FILE_BYTES));
  const big = makeRepo(null);
  fs.symlinkSync(path.join(outside, "agents"), path.join(big, "agents"), "junction");
  assert.deepEqual(readQuestionsFile(big), { state: "bad", reason: "symlink" });

  const outsideDir = tmp("oq-out-");
  fs.mkdirSync(path.join(outsideDir, "agents", "owner-questions.md"), { recursive: true });
  const dir = makeRepo(null);
  fs.symlinkSync(path.join(outsideDir, "agents"), path.join(dir, "agents"), "junction");
  assert.deepEqual(readQuestionsFile(dir), { state: "bad", reason: "symlink" });
});

test("confinement: the agents folder turned into a link outside after the read is refused", { skip: process.platform === "win32" ? "directory swaps of a junction in use are not portable" : false }, () => {
  const repo = makeRepo();
  const outside = tmp("oq-out-");
  fs.mkdirSync(path.join(outside, "agents"));
  fs.writeFileSync(path.join(outside, "agents", "owner-questions.md"), PLANTED);
  const r = readQuestionsFile(repo, {
    afterRead: () => {
      fs.renameSync(path.join(repo, "agents"), path.join(repo, "agents-old"));
      fs.symlinkSync(path.join(outside, "agents"), path.join(repo, "agents"), "dir");
    },
  });
  assert.deepEqual(r, { state: "bad", reason: "symlink" });
});

class FakeChild extends EventEmitter {
  unref() {}
}

const fakeSpawn = (script: (c: FakeChild) => void) => {
  const calls: string[] = [];
  const fn = (program: string) => {
    calls.push(program);
    const c = new FakeChild();
    setImmediate(() => script(c));
    return c as unknown as ReturnType<typeof import("node:child_process").spawn>;
  };
  return { fn, calls };
};

test("launch through macOS open: its exit status decides; a non-zero exit after starting is launch-failed", async () => {
  const failing = fakeSpawn((c) => {
    c.emit("spawn");
    setImmediate(() => c.emit("exit", 1, null));
  });
  assert.equal(await makeLaunch(failing.fn)("open", ["-na", "Visual Studio Code", "--args", "/x"]), "failed");
  const fine = fakeSpawn((c) => {
    c.emit("spawn");
    setImmediate(() => c.emit("exit", 0, null));
  });
  assert.equal(await makeLaunch(fine.fn)("open", ["-na", "Visual Studio Code", "--args", "/x"]), "ok");
  const killed = fakeSpawn((c) => {
    c.emit("spawn");
    setImmediate(() => c.emit("exit", null, "SIGKILL"));
  });
  assert.equal(await makeLaunch(killed.fn)("open", ["/x"]), "failed");
  // Another launcher keeps the spawn wait: started is ok, whatever it does later.
  const editor = fakeSpawn((c) => {
    c.emit("spawn");
    setImmediate(() => c.emit("exit", 1, null));
  });
  assert.equal(await makeLaunch(editor.fn)("/bin/code", ["/x"]), "ok");
  // Through openOwnerQuestion, with the plan macOS gives an app found by bundle name.
  const repo = makeRepo();
  const env: Env = { platform: "darwin", onPath: () => null, macApp: (n) => (n === "Visual Studio Code" ? `/Applications/${n}.app` : null) };
  const viaOpen = await openOwnerQuestion({ tree: repo, id: "OQ-54", with: "vscode" }, { ...only(repo), env, launch: makeLaunch(failing.fn) });
  assert.deepEqual(viaOpen, { ok: false, error: "launch-failed" });
  const viaOpenOk = await openOwnerQuestion({ tree: repo, id: "OQ-54", with: "vscode" }, { ...only(repo), env, launch: makeLaunch(fine.fn) });
  assert.equal(viaOpenOk.ok, true);
});

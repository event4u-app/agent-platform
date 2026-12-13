import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { deleteMergedBranch, inventoryVerdicts, nativeTreeRows, nexusBranch, parseWorktreeList, removeTree, taskFolderOf, treeKey, treeMaker, treesCanGo, type RemoveDeps } from "../src/worktrees.js";
import { newWorktree } from "../src/start-choice.js";

const MAIN = "/code/app";
/** `git worktree list --porcelain` of one repository with a tree of every maker, a locked one and a detached one. */
const PORCELAIN = [
  `worktree ${MAIN}\nHEAD 1111111111111111111111111111111111111111\nbranch refs/heads/main\n`,
  `worktree ${MAIN}/.worktrees/event-store-k3x9\nHEAD 2222222222222222222222222222222222222222\nbranch refs/heads/worktree-event-store-k3x9\n`,
  `worktree /code/app.worktrees/claude-20261123-090507\nHEAD 3333333333333333333333333333333333333333\nbranch refs/heads/agent-switch/claude-20261123-090507\n`,
  `worktree ${MAIN}/.claude/worktrees/quiet-fox\nHEAD 4444444444444444444444444444444444444444\nbranch refs/heads/worktree-quiet-fox\n`,
  `worktree ${MAIN}/.worktrees/feat/login\nHEAD 5555555555555555555555555555555555555555\nbranch refs/heads/feat/login\nlocked working on it\n`,
  `worktree /tmp/scratch\nHEAD 6666666666666666666666666666666666666666\ndetached\n`,
].join("\n");

test("parseWorktreeList: every tree with head, branch, lock and which one is the main checkout", () => {
  const rows = parseWorktreeList(PORCELAIN);
  assert.equal(rows.length, 6);
  assert.deepEqual(rows[0], { path: MAIN, head: "1111111111111111111111111111111111111111", branch: "main", locked: false, main: true });
  assert.equal(rows[4]!.locked, true);
  assert.equal(rows[4]!.branch, "feat/login");
  assert.equal(rows[5]!.branch, null);
  assert.equal(rows.filter((r) => r.main).length, 1);
});

test("treeMaker: nexus, nexus-earlier, claude, agent-config, other — by folder, and for .worktrees by the branch", () => {
  const rows = parseWorktreeList(PORCELAIN);
  assert.deepEqual(
    rows.map((r) => treeMaker(r, MAIN)),
    ["other", "nexus", "nexus-earlier", "claude", "agent-config", "other"],
  );
  // In .worktrees a tree whose branch is not worktree-<its folder> is agent-config's skill's.
  assert.equal(treeMaker({ path: `${MAIN}/.worktrees/x`, branch: "worktree-y", head: null, locked: false, main: false }, MAIN), "agent-config");
  assert.equal(treeMaker({ path: `${MAIN}/.worktrees/x`, branch: null, head: null, locked: false, main: false }, MAIN), "agent-config");
  // The old Nexus shape is known by its folder, whatever the branch.
  assert.equal(treeMaker({ path: "/code/app.worktrees/codex-1", branch: "renamed", head: null, locked: false, main: false }, MAIN), "nexus-earlier");
});

test("inventoryVerdicts: agent-config's safe rows can go, the others say why; nothing read → unknown", () => {
  const json = JSON.stringify({
    trunk: "refs/remotes/origin/main",
    rows: [
      { path: MAIN, branch: "main", classification: "review", reasons: ["main worktree"], isMain: true, mergedIntoTrunk: true, mergeEvidence: null, tip: "1", standardLocation: false, registered: false },
      { path: `${MAIN}/.worktrees/event-store-k3x9`, branch: "worktree-event-store-k3x9", classification: "safe", reasons: [], isMain: false },
      { path: `${MAIN}/.claude/worktrees/quiet-fox`, branch: "worktree-quiet-fox", classification: "review", reasons: ["dirty", "unpushed commits"], isMain: false },
      { path: "/code/app.worktrees/claude-20261123-090507", classification: "live", reasons: ["live session"], isMain: false },
    ],
    counts: { total: 4, safe: 1, review: 2, live: 1, reviewReasons: {} },
  });
  const v = inventoryVerdicts(json);
  assert.ok(v);
  // Keyed for comparison (`treeKey`), never by the spelling: on Windows the key has backslashes and no case.
  assert.deepEqual(v.get(treeKey(`${MAIN}/.worktrees/event-store-k3x9`)), { removable: true, reasons: [] });
  assert.deepEqual(v.get(treeKey(`${MAIN}/.claude/worktrees/quiet-fox`)), { removable: false, reasons: ["dirty", "unpushed commits"] });
  assert.deepEqual(v.get(treeKey("/code/app.worktrees/claude-20261123-090507")), { removable: false, reasons: ["live session"] });
  assert.equal(inventoryVerdicts("not json"), null);
  assert.equal(inventoryVerdicts(JSON.stringify({ rows: "x" })), null);
  assert.equal(inventoryVerdicts(JSON.stringify({ rows: [{ path: 1 }] }))?.size, 0, "a row without the fields read is skipped");
});

test("treesCanGo: one System item for the merged sessions' removable trees, versioned by the set; none when there is none", () => {
  const c = treesCanGo([{ path: "/a/.worktrees/x" }, { path: "/a/.worktrees/y" }]);
  assert.ok(c);
  assert.equal(c.kind, "update", "no new attention kind");
  assert.equal(c.session, undefined, "a System item: it names no session");
  assert.equal(c.subject, "worktrees");
  assert.equal(c.what, "2 trees can go");
  assert.equal(treesCanGo([{ path: "/a/.worktrees/x" }])!.what, "1 tree can go");
  assert.notEqual(treesCanGo([{ path: "/a/.worktrees/x" }])!.version, c.version, "a new tree brings a snoozed item back");
  assert.equal(treesCanGo([{ path: "/a/.worktrees/y" }, { path: "/a/.worktrees/x" }])!.version, c.version, "order does not matter");
  assert.equal(treesCanGo([]), null);
});

// ---------- removal (4.3), against real git in a temp repository ----------

/** A repository `app` (main) with a remote whose main has the first commit. */
function repo(): { repo: string; g: (...a: string[]) => string; gIn: (dir: string, ...a: string[]) => string } {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-rm-")));
  const r = path.join(root, "app");
  fs.mkdirSync(r);
  const gIn = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" }).trim();
  const g = (...a: string[]) => gIn(r, ...a);
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(r, "f.txt"), "x");
  g("add", ".");
  g("commit", "-qm", "init");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", path.join(root, "origin.git")]);
  g("remote", "add", "origin", path.join(root, "origin.git"));
  g("push", "-q", "origin", "main");
  g("remote", "set-head", "origin", "main");
  return { repo: r, g, gIn };
}

function deps(): RemoveDeps & { journal: { path: string; action: string }[] } {
  const journal: { path: string; action: string }[] = [];
  return { ac: null, mergedHead: () => false, journal, record: (e) => void journal.push({ path: e.path, action: e.action }) } as RemoveDeps & { journal: typeof journal };
}

test("removeTree: a clean tree whose work is on the trunk is removed and journalled; its branch stays", () => {
  const { repo: r, g } = repo();
  const t = newWorktree(r, "claude", { name: "done", base: "fresh" });
  const d = deps();
  const preview = removeTree(t.dir, { yes: false }, d);
  assert.equal(preview.removed, false);
  assert.match(preview.plan ?? "", /would remove/);
  assert.ok(fs.existsSync(t.dir), "without --yes nothing happens");
  const res = removeTree(t.dir, { yes: true }, d);
  assert.equal(res.removed, true, res.refused ?? "");
  assert.equal(res.by, "git");
  assert.equal(fs.existsSync(t.dir), false);
  assert.equal(g("branch", "--list", t.branch).replace(/^[*+ ]+/, ""), t.branch, "the branch is never deleted");
  assert.deepEqual(d.journal, [{ path: t.dir, action: "worktree removed" }]);
  assert.equal(res.main, r, "the main checkout is named, so the branch can be offered afterwards");
  assert.equal(res.nexusBranch, true);
  assert.equal(res.head, g("rev-parse", t.branch), "the tree's head is the tip the app passes to delete-branch");
});

test("removeTree: a branch with Nexus's name in a tree Nexus did not make there is not offered (provenance by location)", () => {
  const { repo: r, g } = repo();
  // agent-switch/<…> in a folder of its own, not <repo>.worktrees/: the branch prefix alone is no proof.
  const elsewhere = path.join(path.dirname(r), "elsewhere");
  g("worktree", "add", "-q", "-b", "agent-switch/foo", elsewhere);
  const a = removeTree(elsewhere, { yes: true }, deps());
  assert.equal(a.removed, true, a.refused ?? "");
  assert.equal(a.nexusBranch, false);
  // worktree-<name> in Claude's own .claude/worktrees: Claude made it.
  const claude = path.join(r, ".claude", "worktrees", "bar");
  g("worktree", "add", "-q", "-b", "worktree-bar", claude);
  const b = removeTree(claude, { yes: true }, deps());
  assert.equal(b.removed, true, b.refused ?? "");
  assert.equal(b.nexusBranch, false);
  // The earlier Nexus shape, by its folder <repo>.worktrees/<name>: offered.
  const earlier = path.join(path.dirname(r), "app.worktrees", "claude-1");
  g("worktree", "add", "-q", "-b", "agent-switch/claude-1", earlier);
  const c = removeTree(earlier, { yes: true }, deps());
  assert.equal(c.removed, true, c.refused ?? "");
  assert.equal(c.nexusBranch, true);
});

test("removeTree: a dirty tree is refused as git worktree remove refuses it, a changed or an untracked file alike", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "dirty", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "f.txt"), "changed");
  const d = deps();
  const res = removeTree(t.dir, { yes: true }, d);
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /contains modified or untracked files/);
  assert.ok(fs.existsSync(path.join(t.dir, "f.txt")));
  assert.deepEqual(d.journal, [{ path: t.dir, action: "worktree kept" }], "the refusal is journalled, never a removal");
  const u = newWorktree(r, "claude", { name: "untracked", base: "fresh" });
  fs.writeFileSync(path.join(u.dir, "new.txt"), "mine");
  const kept = removeTree(u.dir, { yes: true }, deps());
  assert.equal(kept.removed, false);
  assert.match(kept.refused ?? "", /contains modified or untracked files/);
  assert.equal(fs.readFileSync(path.join(u.dir, "new.txt"), "utf8"), "mine");
});

test("removeTree: a tree with commits on no other branch, remote or merged PR is kept", () => {
  const { repo: r, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "work", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "new.txt"), "y");
  gIn(t.dir, "add", ".");
  gIn(t.dir, "commit", "-qm", "work");
  const res = removeTree(t.dir, { yes: true }, deps());
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /not merged/);
  assert.ok(fs.existsSync(t.dir));
  // A merged PR with that head (a squash merge) proves it.
  const merged = removeTree(t.dir, { yes: true }, { ...deps(), mergedHead: (sha) => sha === gIn(t.dir, "rev-parse", "HEAD") });
  assert.equal(merged.removed, true, merged.refused ?? "");
});

test("removeTree: a local branch alone is no proof — only a remote-tracking ref or a merged PR is", () => {
  const { repo: r, g, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "local", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "new.txt"), "y");
  gIn(t.dir, "add", ".");
  gIn(t.dir, "commit", "-qm", "work");
  const tip = gIn(t.dir, "rev-parse", "HEAD");
  g("branch", "copy-of-work", tip);
  const res = removeTree(t.dir, { yes: true }, deps());
  assert.equal(res.removed, false, "another local branch at the tip does not make it merged");
  assert.match(res.refused ?? "", /not merged/);
  assert.ok(fs.existsSync(t.dir));
  g("push", "-q", "origin", "copy-of-work");
  const pushed = removeTree(t.dir, { yes: true }, deps());
  assert.equal(pushed.removed, true, pushed.refused ?? "");
});

/** A repository whose trunk ignores `.env`, `secrets/` and `node_modules/`. */
function repoIgnoring(include?: string): ReturnType<typeof repo> {
  const x = repo();
  fs.writeFileSync(path.join(x.repo, ".gitignore"), ".env\nsecrets/\nnode_modules/\n");
  x.g("add", ".gitignore");
  x.g("commit", "-qm", "ignore");
  x.g("push", "-q", "origin", "main");
  if (include !== undefined) {
    fs.writeFileSync(path.join(x.repo, ".worktreeinclude"), include);
    fs.writeFileSync(path.join(x.repo, ".env"), "TOKEN=from-main");
  }
  return x;
}

test("removeTree: a tree holding ignored files that are not reproducible is kept, naming them, never their contents", () => {
  const { repo: r } = repoIgnoring();
  const t = newWorktree(r, "claude", { name: "keeps", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, ".env"), "TOKEN=only-here");
  fs.mkdirSync(path.join(t.dir, "secrets"));
  fs.writeFileSync(path.join(t.dir, "secrets", "key.pem"), "PRIVATE");
  const d = deps();
  const preview = removeTree(t.dir, { yes: false }, d);
  assert.equal(preview.plan, undefined, "the preview already says it stays");
  assert.match(preview.refused ?? "", /ignored/);
  const res = removeTree(t.dir, { yes: true }, d);
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /\.env/);
  assert.match(res.refused ?? "", /secrets\/key\.pem/);
  assert.doesNotMatch(res.refused ?? "", /only-here|PRIVATE/);
  assert.equal(fs.readFileSync(path.join(t.dir, ".env"), "utf8"), "TOKEN=only-here");
});

test("removeTree: ignored files under well-known regenerable folders do not keep a tree", () => {
  const { repo: r } = repoIgnoring();
  const t = newWorktree(r, "claude", { name: "deps", base: "fresh" });
  fs.mkdirSync(path.join(t.dir, "node_modules", "pkg"), { recursive: true });
  fs.writeFileSync(path.join(t.dir, "node_modules", "pkg", "index.js"), "x");
  const res = removeTree(t.dir, { yes: true }, deps());
  assert.equal(res.removed, true, res.refused ?? "");
});

test("removeTree: the .worktreeinclude copies made at birth go when unchanged, and keep the tree once edited", () => {
  const { repo: r } = repoIgnoring(".env\n");
  const same = newWorktree(r, "claude", { name: "copy", base: "fresh" });
  assert.deepEqual(same.copied, [".env"]);
  const res = removeTree(same.dir, { yes: true }, deps());
  assert.equal(res.removed, true, res.refused ?? "");
  const edited = newWorktree(r, "claude", { name: "edited", base: "fresh" });
  fs.writeFileSync(path.join(edited.dir, ".env"), "TOKEN=changed-in-tree");
  const kept = removeTree(edited.dir, { yes: true }, deps());
  assert.equal(kept.removed, false);
  assert.match(kept.refused ?? "", /\.env/);
  assert.ok(fs.existsSync(path.join(edited.dir, ".env")));
});

test("removeTree: never a locked tree, never the main checkout, never git worktree remove (it deletes by path), never --force or prune", () => {
  const { repo: r, g } = repo();
  const t = newWorktree(r, "claude", { name: "locked", base: "fresh" });
  g("worktree", "lock", t.dir);
  const calls: string[][] = [];
  const spy: RemoveDeps = { ...deps(), git: (cwd, args) => (calls.push(args), RealGit(cwd, args)) };
  assert.match(removeTree(t.dir, { yes: true }, spy).refused ?? "", /locked/);
  assert.ok(fs.existsSync(t.dir));
  assert.match(removeTree(r, { yes: true }, spy).refused ?? "", /main checkout/);
  g("worktree", "unlock", t.dir);
  assert.equal(removeTree(t.dir, { yes: true }, spy).removed, true);
  const flat = calls.map((a) => a.join(" "));
  assert.equal(flat.some((a) => a.startsWith("worktree remove")), false, flat.join("\n"));
  assert.equal(flat.some((a) => / --force| -f\b|prune|branch -[dD]/.test(a)), false, flat.join("\n"));
});

test("removeTree: with agent-config installed its apply decides, for that branch only", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "ac", base: "fresh" });
  const asked: string[][] = [];
  const ac = (args: string[]) => {
    asked.push(args);
    return { status: 0, stdout: JSON.stringify({ outcomes: [{ path: t.dir, branch: t.branch, tip: null, evidence: "merged-ancestor", removed: true, error: null }], counts: {} }) };
  };
  const res = removeTree(t.dir, { yes: true }, { ...deps(), ac });
  assert.equal(res.by, "agent-config");
  assert.equal(res.removed, true);
  assert.deepEqual(asked[0]!.slice(0, 2), ["worktree:cleanup", "apply"]);
  assert.ok(asked[0]!.includes(`--branch=${t.branch}`));
  const kept = removeTree(t.dir, { yes: true }, { ...deps(), ac: () => ({ status: 0, stdout: JSON.stringify({ outcomes: [], counts: {} }) }) });
  assert.equal(kept.removed, false);
  assert.match(kept.refused ?? "", /agent-config/);
});

function RealGit(cwd: string, args: string[]) {
  try {
    return { status: 0, stdout: execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }), stderr: "" };
  } catch (e) {
    const x = e as { status?: number; stdout?: string; stderr?: string };
    return { status: x.status ?? 1, stdout: x.stdout ?? "", stderr: x.stderr ?? "" };
  }
}

test("listTrees: a repository the session reaches through its launch (a second checkout) is listed with its trees", async () => {
  const { listTrees } = await import("../src/commands/worktrees.js");
  const { gitFacts } = await import("../src/git-facts.js");
  const a = repo();
  const b = repo();
  const tree = path.join(path.dirname(b.repo), "app-tree");
  b.g("worktree", "add", "-q", "-b", "side", tree);
  const facts = gitFacts(a.repo)!;
  const row = { key: "claude/p/11111111-2222-3333-4444-555555555555", row: { live: false } as never, git: { ...facts, cwd: a.repo, cwdSource: "test" } };
  const seen: string[] = [];
  const reachOf = (key: string) => (seen.push(key), [a.repo, b.repo]);
  const out = listTrees([row], null, reachOf);
  assert.deepEqual(seen, [row.key], "the reach is read from the session's launch");
  assert.deepEqual(out.map((r) => r.repository), [facts.repoRoot, fs.realpathSync.native(b.repo)]);
  const second = out[1];
  assert.deepEqual(second.worktrees.map((w) => [w.path, w.main]), [[fs.realpathSync.native(b.repo), true], [fs.realpathSync.native(tree), false]]);
  // The session works in A, not in B's trees.
  assert.deepEqual(second.worktrees.flatMap((w) => w.sessions), []);
  // Without a launch reach only the session's own repository is listed.
  assert.deepEqual(listTrees([row], null, () => []).map((r) => r.repository), [facts.repoRoot]);
});

test("listTrees 4.6: a linked tree an environment uses carries the environment and its reason; the main checkout never asks; one read per listing", async () => {
  const { listTrees } = await import("../src/commands/worktrees.js");
  const { gitFacts } = await import("../src/git-facts.js");
  const a = repo();
  const tree = path.join(path.dirname(a.repo), "app-env");
  a.g("worktree", "add", "-q", "-b", "env", tree);
  const other = path.join(path.dirname(a.repo), "app-plain");
  a.g("worktree", "add", "-q", "-b", "plain", other);
  const facts = gitFacts(a.repo)!;
  const row = { key: "claude/p/11111111-2222-3333-4444-555555555556", row: { live: false } as never, git: { ...facts, cwd: a.repo, cwdSource: "test" } };
  let reads = 0;
  const envs = () => (reads++, { kind: "known" as const, list: [{ id: "app.env", state: "ready", dirs: [tree, a.repo] }] });
  const [r] = listTrees([row], null, () => [], envs);
  const by = new Map(r!.worktrees.map((w) => [w.path, w]));
  assert.deepEqual(by.get(fs.realpathSync.native(tree))!.environment, {
    reason: "environment app.env runs in it: `agent-environment stop app.env` stops it, `agent-environment remove app.env --data` removes it",
    environments: [{ id: "app.env", state: "ready" }],
  });
  assert.equal(by.get(fs.realpathSync.native(other))!.environment, null);
  assert.equal(by.get(fs.realpathSync.native(tree))!.removable, false, "a tree the removal refuses is never listed as removable");
  assert.equal(by.get(fs.realpathSync.native(a.repo))!.environment, null, "the main checkout is never removed, so it is never asked about");
  assert.equal(reads, 1);
  // Product absent: every tree as before.
  const [plain] = listTrees([row], null, () => [], () => ({ kind: "absent" as const }));
  assert.deepEqual(plain!.worktrees.map((w) => w.environment), [null, null, null]);
});

test("nativeTreeRows: a tree path as git prints it (forward slashes on Windows; here a link) becomes the native, canonical one", () => {
  const real = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-native-")));
  const alias = `${real}-alias`;
  fs.symlinkSync(real, alias, "junction");
  const rows = nativeTreeRows(parseWorktreeList(`worktree ${alias}\nHEAD abc\nbranch refs/heads/main\n`));
  assert.deepEqual(rows.map((r) => [r.path, r.branch, r.main]), [[real, "main", true]]);
});

// ---------- the merged branch after a removal (second pass 3.4), against real git ----------

/** Real git that records every call's args. */
function spyGit(calls: string[][]): RemoveDeps["git"] {
  return (cwd, args) => (calls.push(args), RealGit(cwd, args));
}
const noForce = (calls: string[][]) => calls.map((a) => a.join(" ")).filter((a) => /branch .*-D|--force|-f\b|push .*--delete|push .*:/.test(a));

/** The GUI allowlist's NEXUS_BRANCH class (gui/src-tauri/cli-allowlist.json): the app never offers a branch it cannot run. */
const ALLOWLIST = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../gui/src-tauri/cli-allowlist.json"), "utf8")) as { classes: Record<string, string> };
const allowlisted = (b: string) => new RegExp(`^(?:${ALLOWLIST.classes.NEXUS_BRANCH})$`).test(b);
/** The same samples as gui/src/cli-allowlist.test.ts. */
const BRANCH_SAMPLES: readonly [string, boolean][] = [
  ["worktree-event-store-k3x9", true],
  ["worktree-a.b_c", true],
  ["agent-switch/claude-20261123-090507", true],
  ["agent-switch/a/b", true],
  ["agent-switch/überarbeitung", false],
  ["worktree-über", false],
  ["worktree-a b", false],
  ["agent-switch/a b", false],
  ["worktree-a..b", false],
  ["agent-switch/../x", false],
  ["worktree--x", false],
  ["agent-switch/-x", false],
  ["worktree-a/b", false],
  ["worktree-", false],
  ["feat/login", false],
  ["-D", false],
];

test("nexusBranch accepts exactly what the GUI allowlist's NEXUS_BRANCH accepts", () => {
  for (const [b, ok] of BRANCH_SAMPLES) {
    assert.equal(nexusBranch(b), ok, `nexusBranch ${b}`);
    assert.equal(allowlisted(b), ok, `allowlist ${b}`);
  }
});

test("nexusBranch: worktree-<name> and agent-switch/<…> only", () => {
  assert.equal(nexusBranch("worktree-done"), true);
  assert.equal(nexusBranch("agent-switch/claude-20261123-090507"), true);
  assert.equal(nexusBranch("worktree-a/b"), false, "no further / after worktree-");
  assert.equal(nexusBranch("worktree-"), false);
  assert.equal(nexusBranch("agent-switch/"), false);
  assert.equal(nexusBranch("feat/login"), false);
  assert.equal(nexusBranch("main"), false);
  assert.equal(nexusBranch("-D"), false);
});

test("deleteMergedBranch: a merged Nexus branch whose tree is gone — a plan without yes, then git branch -d, journalled", () => {
  const { repo: r, g } = repo();
  const t = newWorktree(r, "claude", { name: "merged", base: "fresh" });
  assert.equal(removeTree(t.dir, { yes: true }, deps()).removed, true);
  const calls: string[][] = [];
  const journal: { action: string; ok: boolean }[] = [];
  const d: RemoveDeps = { ...deps(), git: spyGit(calls), record: (e) => void journal.push({ action: e.action, ok: e.ok }) };
  const plan = deleteMergedBranch(r, t.branch, { yes: false }, d);
  assert.equal(plan.deleted, false);
  assert.match(plan.plan ?? "", /git branch -d/);
  assert.equal(plan.refused, undefined);
  assert.equal(g("branch", "--list", t.branch).replace(/^[*+ ]+/, ""), t.branch, "without yes nothing happens");
  const res = deleteMergedBranch(r, t.branch, { yes: true }, d);
  assert.equal(res.deleted, true, res.refused ?? "");
  assert.equal(g("branch", "--list", t.branch), "");
  assert.ok(calls.some((a) => a.join(" ") === `branch -d ${t.branch}`), calls.map((a) => a.join(" ")).join("\n"));
  assert.deepEqual(noForce(calls), []);
  assert.deepEqual(journal, [{ action: "branch deleted", ok: true }]);
  assert.equal(g("ls-remote", "origin", "main").length > 0, true, "the remote is never touched");
});

test("deleteMergedBranch: the result carries the deleted tip and the journal says how to restore it, never that the reflog keeps it", () => {
  const { repo: r, g } = repo();
  const t = newWorktree(r, "claude", { name: "tipped", base: "fresh" });
  const sha = g("rev-parse", t.branch);
  assert.equal(removeTree(t.dir, { yes: true }, deps()).removed, true);
  const reasons: string[] = [];
  const res = deleteMergedBranch(r, t.branch, { yes: true, tip: sha }, { ...deps(), record: (e) => void reasons.push(e.reason) });
  assert.equal(res.deleted, true, res.refused ?? "");
  assert.equal(res.tip, sha);
  assert.equal(reasons.length, 1);
  assert.doesNotMatch(reasons[0]!, /reflog/, "git branch -d deletes the branch's own reflog");
  assert.match(reasons[0]!, new RegExp(`git branch ${t.branch} ${sha}`));
  // The restore line works: the commit is still there.
  g("branch", t.branch, sha);
  assert.equal(g("rev-parse", t.branch), sha);
});

test("deleteMergedBranch: --tip that is not the branch's tip is refused before any git write", () => {
  const { repo: r, g } = repo();
  const t = newWorktree(r, "claude", { name: "moved", base: "fresh" });
  const sha = g("rev-parse", t.branch);
  assert.equal(removeTree(t.dir, { yes: true }, deps()).removed, true);
  for (const tip of ["0".repeat(40), "not-a-sha"]) {
    const calls: string[][] = [];
    const res = deleteMergedBranch(r, t.branch, { yes: true, tip }, { ...deps(), git: spyGit(calls) });
    assert.equal(res.deleted, false, tip);
    assert.match(res.refused ?? "", /moved since it was offered/, tip);
    assert.equal(calls.some((a) => a[0] === "branch"), false, "no branch command at all");
  }
  assert.equal(g("rev-parse", t.branch), sha);
  assert.equal(deleteMergedBranch(r, t.branch, { yes: true, tip: sha.toUpperCase() }, deps()).deleted, true, "the same sha in capitals is the same tip");
});

test("deleteMergedBranch: a branch that moves between the check and the deletion is kept (the tip is read again right before git branch -d)", () => {
  const { repo: r, g, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "racy", base: "fresh" });
  const sha = g("rev-parse", t.branch);
  assert.equal(removeTree(t.dir, { yes: true }, deps()).removed, true);
  g("branch", "other", sha);
  const calls: string[][] = [];
  // Someone moves the branch while Nexus checks the merge.
  const git: RemoveDeps["git"] = (cwd, args) => {
    calls.push(args);
    if (args[0] === "for-each-ref") {
      gIn(r, "checkout", "-q", "other");
      fs.writeFileSync(path.join(r, "late.txt"), "z");
      gIn(r, "add", ".");
      gIn(r, "commit", "-qm", "late");
      gIn(r, "branch", "-f", t.branch, "HEAD");
      gIn(r, "checkout", "-q", "main");
    }
    return RealGit(cwd, args);
  };
  const res = deleteMergedBranch(r, t.branch, { yes: true, tip: sha }, { ...deps(), git });
  assert.equal(res.deleted, false);
  assert.match(res.refused ?? "", /moved since it was offered/);
  assert.equal(calls.some((a) => a[0] === "branch"), false, "git branch -d never ran");
  assert.notEqual(g("rev-parse", t.branch), sha);
});

test("deleteMergedBranch: a branch whose commits are on no remote and in no merged PR is refused before git is asked", () => {
  const { repo: r, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "local", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "new.txt"), "y");
  gIn(t.dir, "add", ".");
  gIn(t.dir, "commit", "-qm", "work");
  gIn(r, "worktree", "remove", t.dir);
  const calls: string[][] = [];
  const res = deleteMergedBranch(r, t.branch, { yes: true }, { ...deps(), git: spyGit(calls) });
  assert.equal(res.deleted, false);
  assert.match(res.refused ?? "", /not merged/);
  assert.equal(calls.some((a) => a[0] === "branch"), false, "no branch command at all");
  assert.equal(gIn(r, "branch", "--list", t.branch).replace(/^[*+ ]+/, ""), t.branch);
});

test("deleteMergedBranch: a branch pushed but not merged (its tip only on its own remote copy) is refused before git is asked", () => {
  const { repo: r, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "pushed", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "new.txt"), "y");
  gIn(t.dir, "add", ".");
  gIn(t.dir, "commit", "-qm", "work");
  gIn(t.dir, "push", "-q", "-u", "origin", t.branch);
  gIn(r, "worktree", "remove", t.dir);
  const calls: string[][] = [];
  const res = deleteMergedBranch(r, t.branch, { yes: true }, { ...deps(), git: spyGit(calls) });
  assert.equal(res.deleted, false);
  assert.match(res.refused ?? "", /not merged/);
  assert.equal(calls.some((a) => a[0] === "branch"), false, "no branch command at all");
  assert.equal(gIn(r, "branch", "--list", t.branch).replace(/^[*+ ]+/, ""), t.branch);
});

test("deleteMergedBranch: git's own refusal (a squash-merged tip, 'not fully merged') is returned as it is, never retried with -D", () => {
  const { repo: r, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "squashed", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "new.txt"), "y");
  gIn(t.dir, "add", ".");
  gIn(t.dir, "commit", "-qm", "work");
  const tip = gIn(t.dir, "rev-parse", "HEAD");
  gIn(r, "worktree", "remove", t.dir);
  const calls: string[][] = [];
  const journal: { action: string; ok: boolean }[] = [];
  // A merged PR has its head (a squash merge): Nexus's gate passes, git still says no.
  const res = deleteMergedBranch(r, t.branch, { yes: true }, { ...deps(), git: spyGit(calls), mergedHead: (sha) => sha === tip, record: (e) => void journal.push({ action: e.action, ok: e.ok }) });
  assert.equal(res.deleted, false);
  assert.match(res.refused ?? "", /not fully merged/);
  assert.equal(gIn(r, "branch", "--list", t.branch).replace(/^[*+ ]+/, ""), t.branch);
  assert.equal(calls.filter((a) => a[0] === "branch").length, 1, "asked once");
  assert.deepEqual(noForce(calls), []);
  assert.deepEqual(journal, [{ action: "branch kept", ok: false }]);
});

test("deleteMergedBranch: a branch checked out in a tree (or the main checkout) is refused", () => {
  const { repo: r, g } = repo();
  const t = newWorktree(r, "claude", { name: "busy", base: "fresh" });
  const calls: string[][] = [];
  const res = deleteMergedBranch(r, t.branch, { yes: true }, { ...deps(), git: spyGit(calls) });
  assert.equal(res.deleted, false);
  assert.match(res.refused ?? "", /checked out/);
  assert.equal(calls.some((a) => a[0] === "branch"), false);
  assert.ok(fs.existsSync(t.dir));
  g("worktree", "remove", t.dir);
  g("checkout", "-q", t.branch);
  assert.match(deleteMergedBranch(r, t.branch, { yes: true }, deps()).refused ?? "", /checked out/);
});

test("deleteMergedBranch: a branch Nexus did not make is refused, whatever its state", () => {
  const { repo: r, g } = repo();
  g("branch", "feat-login");
  g("branch", "worktree-a/b");
  for (const b of ["feat-login", "worktree-a/b", "main", "-D"]) {
    const res = deleteMergedBranch(r, b, { yes: true }, deps());
    assert.equal(res.deleted, false, b);
    assert.match(res.refused ?? "", /not a branch Agent Nexus made/, b);
  }
  assert.equal(g("branch", "--list", "feat-login").replace(/^[*+ ]+/, ""), "feat-login");
  assert.match(deleteMergedBranch(r, "worktree-gone", { yes: true }, deps()).refused ?? "", /no branch/);
  assert.match(deleteMergedBranch(path.join(r, "..", "nowhere"), "worktree-x", { yes: true }, deps()).refused ?? "", /not .*git/);
});

test("removeTree 4.6: a tree an environment still uses is refused before agent-config or git is asked, naming the environment; product absent removes as before", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "envd", base: "fresh" });
  const asked: string[][] = [];
  const ac = (args: string[]) => (asked.push(args), { status: 0, stdout: "{}" });
  const keeps = { ...deps(), ac, environments: () => ({ kind: "known" as const, list: [{ id: "app.envd", state: "stopped", dirs: [t.dir] }] }) };
  for (const yes of [false, true]) {
    const res = removeTree(t.dir, { yes }, keeps);
    assert.equal(res.removed, false);
    assert.equal(res.plan, undefined, "a kept tree has no plan");
    assert.equal(res.refused, "environment app.envd is stopped and keeps its data: `agent-environment remove app.envd --data` removes it");
    assert.deepEqual(res.environments, [{ id: "app.envd", state: "stopped" }]);
  }
  assert.deepEqual(asked, [], "agent-config's apply is never reached");
  assert.ok(fs.existsSync(t.dir));
  const silent = removeTree(t.dir, { yes: false }, { ...deps(), environments: () => ({ kind: "unavailable" as const, reason: "failed" as const }) });
  assert.match(silent.refused ?? "", /^Agent Environment did not answer \(failed\)/);
  assert.deepEqual(silent.environments, [], "no answer: an empty list, so the app says so in its own language");
  const res = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "absent" as const }) });
  assert.equal(res.removed, true, res.refused ?? "");
});

// ---------- 4.7: a start between the read and the removal ----------

/** The tree's admin folder in the git directory, as git names it in the tree's .git file. */
const adminOf = (dir: string): string => path.resolve(dir, /^gitdir: (.+?)\s*$/m.exec(fs.readFileSync(path.join(dir, ".git"), "utf8"))![1]!);
/** The removal claims in an admin folder (one file per removal: agent-nexus-removal.<token>.json). */
const claimsIn = (admin: string): string[] => (fs.existsSync(admin) ? fs.readdirSync(admin).filter((n) => /^agent-nexus-removal\..+\.json$/.test(n)) : []);
const claimed = (dir: string): boolean => claimsIn(adminOf(dir)).length > 0;
const otherClaim = (dir: string, token: string, at: number): string => {
  const file = path.join(adminOf(dir), `agent-nexus-removal.${token}.json`);
  fs.writeFileSync(file, JSON.stringify({ schema: 1, by: "agent-nexus", pid: 2147483646, host: os.hostname(), at: new Date(at).toISOString(), token, tree: dir }));
  return file;
};

/**
 * Agent Environment's start as its contract states it: the record (`starting`) is written first, then the claims are
 * read; a claim that holds refuses the start (exit 3) and the record is taken back. Returns whether the start ran.
 */
function startIn(dir: string, records: { id: string; state: string; dirs: string[] }[]): boolean {
  const rec = { id: "app.late", state: "starting", dirs: [dir] };
  records.push(rec);
  if (claimed(dir)) {
    records.splice(records.indexOf(rec), 1);
    return false;
  }
  return true;
}

test("removeTree 4.7: a start that lands between Nexus's read and the removal sees Nexus's claim and is refused; the tree goes", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "race", base: "fresh" });
  const admin = adminOf(t.dir);
  const records: { id: string; state: string; dirs: string[] }[] = [];
  let started: boolean | null = null;
  const res = removeTree(t.dir, { yes: true }, {
    ...deps(),
    environments: () => ({ kind: "known" as const, list: [...records] }),
    step: (at) => {
      if (at === "removing") started = startIn(t.dir, records);
    },
  });
  assert.equal(started, false, "the start between the read and the removal is refused: it read the claim");
  assert.equal(res.removed, true, res.refused ?? "");
  assert.equal(fs.existsSync(admin), false, "the claim went with the tree's admin folder");
});

test("removeTree 4.7: a start whose record is written before Nexus reads keeps the tree with 4.6's reason, and the claim is dropped", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "first", base: "fresh" });
  const records: { id: string; state: string; dirs: string[] }[] = [];
  let claimSeen = false;
  const res = removeTree(t.dir, { yes: true }, {
    ...deps(),
    environments: () => ({ kind: "known" as const, list: [...records] }),
    step: (at) => {
      if (at !== "claimed") return;
      claimSeen = claimed(t.dir);
      // The start wrote its record before this claim existed (it read no claim then): it runs.
      records.push({ id: "app.first", state: "starting", dirs: [t.dir] });
    },
  });
  assert.equal(claimSeen, true, "the claim is written before status is read");
  assert.equal(res.removed, false);
  assert.equal(res.refused, "environment app.first runs in it: `agent-environment stop app.first` stops it, `agent-environment remove app.first --data` removes it");
  assert.ok(fs.existsSync(t.dir));
  assert.equal(claimed(t.dir), false, "a refusal drops the claim");
});

test("removeTree 4.7: every later refusal drops the claim too (not merged, agent-config keeps it); a plan writes none", () => {
  const { repo: r, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "later", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "g.txt"), "y");
  gIn(t.dir, "add", ".");
  gIn(t.dir, "commit", "-qm", "local only");
  const seen: string[] = [];
  const watch = { ...deps(), environments: () => ({ kind: "known" as const, list: [] }), step: (at: string) => void seen.push(`${at}:${claimed(t.dir)}`) };
  const kept = removeTree(t.dir, { yes: true }, watch);
  assert.match(kept.refused ?? "", /not merged/);
  assert.deepEqual(seen, ["claimed:true", "removing:true"]);
  assert.equal(claimed(t.dir), false);
  const ac = () => ({ status: 0, stdout: JSON.stringify({ outcomes: [{ path: t.dir, removed: false, error: "not in the proven set" }] }) });
  const byAc = removeTree(t.dir, { yes: true }, { ...watch, ac });
  assert.match(byAc.refused ?? "", /agent-config kept it/);
  assert.equal(claimed(t.dir), false);
  seen.length = 0;
  removeTree(t.dir, { yes: false }, watch);
  assert.deepEqual(seen, [], "without yes nothing is removed, so nothing is claimed");
});

test("removeTree 4.7: agent-config that does not answer in time keeps the claim (its git may still remove) and Nexus's own rule is not tried", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "slowac", base: "fresh" });
  const res = removeTree(t.dir, { yes: true }, { ...deps(), ac: () => ({ status: -1, stdout: "", timedOut: true as const }), environments: () => ({ kind: "known" as const, list: [] }) });
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /did not answer in time/);
  assert.ok(fs.existsSync(t.dir), "Nexus's own removal was not tried");
  assert.equal(claimed(t.dir), true, "the claim stays until it goes stale");
});

test("removeTree 4.7: a claim Nexus cannot write keeps the tree while Agent Environment is installed, and is no reason without it", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX permissions, not as root" : false }, () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "nowrite", base: "fresh" });
  const admin = adminOf(t.dir);
  fs.chmodSync(admin, 0o500);
  let kept: ReturnType<typeof removeTree>;
  try {
    kept = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "known" as const, list: [] }) });
  } finally {
    fs.chmodSync(admin, 0o700);
  }
  assert.equal(kept.removed, false);
  assert.match(kept.refused ?? "", /^the tree could not be marked for removal, so a start of Agent Environment in it would not be seen/);
  fs.chmodSync(admin, 0o500);
  let gone: ReturnType<typeof removeTree>;
  try {
    gone = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "absent" as const }) });
  } finally {
    if (fs.existsSync(admin)) fs.chmodSync(admin, 0o700);
  }
  assert.equal(gone.refused === undefined || !/could not be marked/.test(gone.refused), true, gone.refused ?? "");
});

test("removeTree 4.7: another removal's live claim refuses this one and stays; a stale one is deleted and the removal goes on", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "busy", base: "fresh" });
  const at = Date.parse("2026-12-13T10:00:00Z");
  const file = otherClaim(t.dir, "theirs", at);
  const before = fs.readFileSync(file, "utf8");
  const busy = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "absent" as const }), now: () => new Date(at + 9 * 60_000) });
  assert.equal(busy.removed, false);
  assert.match(busy.refused ?? "", /^another removal of this tree is running/);
  assert.equal(fs.readFileSync(file, "utf8"), before, "its process being gone frees nothing: the removal may run in a child that outlived it");
  assert.deepEqual(claimsIn(adminOf(t.dir)), [path.basename(file)], "this removal's own claim is gone again");
  const res = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "absent" as const }), now: () => new Date(at + 11 * 60_000) });
  assert.equal(res.removed, true, res.refused ?? "");
});

test("removeTree 4.7: a claim another removal writes while this one runs is not dropped by it (each drops only its own file)", () => {
  const { repo: r, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "two", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "g.txt"), "y");
  gIn(t.dir, "add", ".");
  gIn(t.dir, "commit", "-qm", "local only");
  let file = "";
  removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "known" as const, list: [] }), step: (at) => void (at === "removing" && (file = otherClaim(t.dir, "someone-else", Date.now()))) });
  assert.deepEqual(claimsIn(adminOf(t.dir)), [path.basename(file)]);
});

test("removeTree 4.7: a removal that would begin more than 5 minutes after it asked Agent Environment is refused, and drops its claim", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "slow", base: "fresh" });
  const clock = { t: Date.parse("2026-12-13T10:00:00Z") };
  const res = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "known" as const, list: [] }), now: () => new Date(clock.t), step: (s) => void (s === "removing" && (clock.t += 6 * 60_000)) });
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /more than 5 minutes passed/);
  assert.ok(fs.existsSync(t.dir));
  assert.equal(claimed(t.dir), false);
});

test("removeTree 4.7: agent-config is not asked when the branch left the claimed tree (its apply picks the tree by branch)", () => {
  const { repo: r, g, gIn } = repo();
  const t = newWorktree(r, "claude", { name: "moved", base: "fresh" });
  const asked: string[][] = [];
  const ac = (args: string[]) => (asked.push(args), { status: 0, stdout: "{}" });
  const other = path.join(r, "..", "other");
  const res = removeTree(t.dir, { yes: true }, { ...deps(), ac, environments: () => ({ kind: "known" as const, list: [] }), step: (s) => {
    if (s !== "removing") return;
    gIn(t.dir, "checkout", "-q", "--detach");
    g("worktree", "add", "-q", other, t.branch);
  } });
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /no longer checked out in this tree/);
  assert.deepEqual(asked, []);
});

test("agentConfig 4.7: agent-config ended by a signal counts as not done (its git may go on), never as not installed", { skip: process.platform === "win32" ? "a POSIX shell script stands in for agent-config" : false }, async () => {
  const { agentConfig } = await import("../src/worktrees.js");
  const bin = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-acsig-")));
  fs.writeFileSync(path.join(bin, "agent-config"), "#!/bin/sh\n[ \"$1\" = --version ] && exit 0\nkill -9 $$\n", { mode: 0o755 });
  const before = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${before ?? ""}`;
  try {
    assert.deepEqual(agentConfig(["worktree:cleanup", "apply"]), { status: -1, stdout: "", timedOut: true });
  } finally {
    process.env.PATH = before;
  }
});

test("removeTree 4.7: a claim written whose neighbours cannot be listed is deleted again, never left behind", { skip: process.platform === "win32" || process.getuid?.() === 0 ? "POSIX permissions, not as root" : false }, () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "nolist", base: "fresh" });
  const admin = adminOf(t.dir);
  fs.chmodSync(admin, 0o300);
  let res: ReturnType<typeof removeTree>;
  try {
    res = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "known" as const, list: [] }) });
  } finally {
    fs.chmodSync(admin, 0o700);
  }
  assert.match(res.refused ?? "", /could not be marked/);
  assert.deepEqual(claimsIn(admin), []);
});

// ---------- 4.8: what the removal claim could not cover yet ----------

test("removeTree 4.8 (2): a removal that runs long renews its claim while it runs, so a start then is still refused", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "long", base: "fresh" });
  // The claim is written nine minutes "ago": without a renewal it would no longer hold a minute later.
  const then = new Date(Date.now() - 9 * 60_000);
  let atDuring: number | null = null;
  const ac = () => {
    // agent-config's git removing a large tree: the main thread blocks, as spawnSync does (up to 5 s, so a slow start
    // of the renewing thread on a loaded runner is waited for).
    const [name] = claimsIn(adminOf(t.dir));
    const file = path.join(adminOf(t.dir), name!);
    for (let i = 0; i < 100; i++) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      try {
        atDuring = Date.parse(JSON.parse(fs.readFileSync(file, "utf8")).at);
      } catch {
        continue; // read while it was rewritten
      }
      if (atDuring > then.getTime() + 8 * 60_000) break;
    }
    return { status: 0, stdout: JSON.stringify({ outcomes: [{ path: t.dir, removed: false, error: "kept" }] }) };
  };
  removeTree(t.dir, { yes: true }, { ...deps(), ac, now: () => then, renewEveryMs: 50, environments: () => ({ kind: "known" as const, list: [] }) });
  assert.ok(atDuring !== null && atDuring > then.getTime() + 8 * 60_000, `the claim's at was renewed while the removal ran (at ${atDuring === null ? "none" : new Date(atDuring).toISOString()})`);
  assert.equal(claimed(t.dir), false, "a refusal still drops it");
});

test("removeTree 4.8 (2): a claim kept because agent-config did not answer is no longer renewed (it goes stale on its own)", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "slowrenew", base: "fresh" });
  const res = removeTree(t.dir, { yes: true }, { ...deps(), renewEveryMs: 30, ac: () => ({ status: -1, stdout: "", timedOut: true as const }), environments: () => ({ kind: "known" as const, list: [] }) });
  assert.match(res.refused ?? "", /did not answer in time/);
  const [name] = claimsIn(adminOf(t.dir));
  const file = path.join(adminOf(t.dir), name!);
  const before = fs.readFileSync(file, "utf8");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
  assert.equal(fs.readFileSync(file, "utf8"), before, "nothing renews it after removeTree returned");
});

test("removeTree 4.8 (5): an Agent Environment that does not name the removal claim keeps the tree, as one that does not answer", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "oldae", base: "fresh" });
  const res = removeTree(t.dir, { yes: true }, { ...deps(), environments: () => ({ kind: "unavailable" as const, reason: "no-removal-claim" as const }) });
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /older than the removal claim/);
  assert.match(res.refused ?? "", /npm install -g @event4u\/agent-environment/);
  assert.ok(fs.existsSync(t.dir));
  assert.equal(claimed(t.dir), false, "the claim is dropped with the refusal");
});

test("removeTree 4.8 (6): a tree whose folder name holds a backslash is not the tree with a slash there (POSIX)", { skip: process.platform === "win32" ? "a backslash separates folders on Windows" : false }, () => {
  const { repo: r, g } = repo();
  const back = path.join(path.dirname(r), "x\\y");
  const slash = path.join(path.dirname(r), "x", "y");
  g("worktree", "add", "-q", "-b", "with-backslash", back);
  g("worktree", "add", "-q", "-b", "with-slash", slash);
  const res = removeTree(slash, { yes: true }, { ...deps(), mergedHead: () => true, environments: () => ({ kind: "absent" as const }) });
  assert.equal(res.removed, true, res.refused ?? "");
  assert.equal(res.path, slash);
  assert.equal(res.branch, "with-slash");
  assert.equal(fs.existsSync(slash), false);
  assert.ok(fs.existsSync(back), "the tree named with a backslash stays");
  const viaAc = removeTree(back, { yes: true }, { ...deps(), ac: () => ({ status: 0, stdout: JSON.stringify({ outcomes: [{ path: back.replace(/\\/g, "/"), removed: true }] }) }), environments: () => ({ kind: "absent" as const }) });
  assert.equal(viaAc.removed, false, "agent-config's outcome for another path is not this tree's");
});

test("inventoryVerdicts 4.8 (6): on POSIX a verdict for /r/a\\b is not the verdict for /r/a/b (the listing and the round read it by tree)", () => {
  const v = inventoryVerdicts(JSON.stringify({ rows: [
    { path: "/r/.worktrees/a\\b", classification: "safe", reasons: [] },
    { path: "/r/.worktrees/a/b", classification: "review", reasons: ["unpushed"] },
  ] }), "linux")!;
  assert.equal(v.size, 2);
  assert.equal(v.get(treeKey("/r/.worktrees/a/b", "linux"))?.removable, false);
  assert.equal(v.get(treeKey("/r/.worktrees/a\\b", "linux"))?.removable, true);
  assert.equal(v.get(treeKey("/r/.worktrees/a/b/", "linux"))?.removable, false, "a trailing separator still names the tree");
});

test("inventoryVerdicts 4.8 (6) Windows CI: agent-config's `C:/…` rows meet Nexus's native `C:\\…` paths, any case, any trailing separator", () => {
  const v = inventoryVerdicts(JSON.stringify({ rows: [
    { path: "C:/Users/me/env/.worktrees/t/api", classification: "safe", reasons: [] },
    { path: "C:/Users/me/env/.worktrees/t/lib", classification: "review", reasons: ["dirty"] },
  ] }), "win32")!;
  assert.equal(v.size, 2);
  assert.deepEqual(v.get(treeKey("C:\\Users\\me\\env\\.worktrees\\t\\api", "win32")), { removable: true, reasons: [] });
  assert.equal(v.get(treeKey("c:\\users\\ME\\env\\.worktrees\\t\\lib\\", "win32"))?.removable, false);
  // Review finding (Codex): dropping trailing separators never strips a root down to nothing or to a bare drive.
  assert.notEqual(treeKey("/", "win32"), treeKey("C:\\Users\\me\\env\\.worktrees\\t\\api", "win32"));
  assert.equal(treeKey("/", "win32"), "\\");
  assert.equal(treeKey("//", "linux"), "/");
  assert.equal(treeKey("C:\\", "win32"), "c:\\", "C: alone names the drive's current folder, not its root");
  assert.equal(treeKey("C:/", "win32"), treeKey("c:\\\\", "win32"));
  // The key is for comparison only: what is shown or passed on keeps its own spelling.
  assert.equal(treeKey("C:/Users/me/env/.worktrees/t/api", "win32"), "c:\\users\\me\\env\\.worktrees\\t\\api");
});

test("treeMaker 4.8 (6) second review: on POSIX a backslash in a folder name is no separator (maker labels)", { skip: process.platform === "win32" ? "a backslash separates folders on Windows" : false }, () => {
  const row = (p: string, branch: string | null = "b") => ({ path: p, head: null, branch, locked: false, main: false });
  assert.equal(treeMaker(row("/r/.claude\\worktrees/x"), "/r"), "other");
  assert.equal(treeMaker(row("/r/.claude/worktrees/x"), "/r"), "claude");
  assert.equal(treeMaker(row("/r.worktrees\\x"), "/r"), "other");
});

test("taskFolderOf 4.8 (6) merge: on POSIX a backslash in a member's folder name stays part of the name", { skip: process.platform === "win32" ? "a backslash separates folders on Windows" : false }, () => {
  const row = { path: "/env/.worktrees/t/sub\\dir", branch: "worktree-t", main: false };
  assert.deepEqual(taskFolderOf(row, "/elsewhere/sub\\dir"), { root: "/env", task: "t", member: "sub\\dir" });
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { inventoryVerdicts, nativeTreeRows, parseWorktreeList, removeTree, treeMaker, treesCanGo, type RemoveDeps } from "../src/worktrees.js";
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
  assert.deepEqual(v.get(`${MAIN}/.worktrees/event-store-k3x9`), { removable: true, reasons: [] });
  assert.deepEqual(v.get(`${MAIN}/.claude/worktrees/quiet-fox`), { removable: false, reasons: ["dirty", "unpushed commits"] });
  assert.deepEqual(v.get("/code/app.worktrees/claude-20261123-090507"), { removable: false, reasons: ["live session"] });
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
});

test("removeTree: a dirty tree is refused by git itself, and git's words are shown as they are", () => {
  const { repo: r } = repo();
  const t = newWorktree(r, "claude", { name: "dirty", base: "fresh" });
  fs.writeFileSync(path.join(t.dir, "f.txt"), "changed");
  const d = deps();
  const res = removeTree(t.dir, { yes: true }, d);
  assert.equal(res.removed, false);
  assert.match(res.refused ?? "", /contains modified or untracked files/);
  assert.ok(fs.existsSync(path.join(t.dir, "f.txt")));
  assert.deepEqual(d.journal, [{ path: t.dir, action: "worktree kept" }], "the refusal is journalled, never a removal");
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

test("removeTree: never a locked tree, never the main checkout, never with --force, never prune", () => {
  const { repo: r, g } = repo();
  const t = newWorktree(r, "claude", { name: "locked", base: "fresh" });
  g("worktree", "lock", t.dir);
  const calls: string[][] = [];
  const spy: RemoveDeps = { ...deps(), git: (cwd, args) => (calls.push(args), RealGit(cwd, args)) };
  assert.match(removeTree(t.dir, { yes: true }, spy).refused ?? "", /locked/);
  assert.ok(fs.existsSync(t.dir));
  assert.match(removeTree(r, { yes: true }, spy).refused ?? "", /main checkout/);
  g("worktree", "unlock", t.dir);
  removeTree(t.dir, { yes: true }, spy);
  const flat = calls.map((a) => a.join(" "));
  assert.ok(flat.some((a) => a.startsWith("worktree remove")), flat.join("\n"));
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

test("nativeTreeRows: a tree path as git prints it (forward slashes on Windows; here a link) becomes the native, canonical one", () => {
  const real = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-native-")));
  const alias = `${real}-alias`;
  fs.symlinkSync(real, alias, "junction");
  const rows = nativeTreeRows(parseWorktreeList(`worktree ${alias}\nHEAD abc\nbranch refs/heads/main\n`));
  assert.deepEqual(rows.map((r) => [r.path, r.branch, r.main]), [[real, "main", true]]);
});

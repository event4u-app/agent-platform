// road-to-a-tree-of-its-own-and-one-step-to-ship 4.5: archiving a session offers
// its own tree once through 4.2's item; a dirty or unmerged tree is named, never
// offered; nothing is removed outside 4.3.
import { test } from "node:test";
import assert from "node:assert/strict";

import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { Store, storeFile } from "../src/store/store.js";
import { ROOT } from "../src/profiles.js";
import { libraryEntry } from "../src/library.js";

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-07T12:00:00Z");
const pr = (headSha: string, lifecycle: string, n: number) => ({ repo: "o/r", number: n, url: "", headRepo: "o/r", headSha, lifecycle, mergeable: "MERGEABLE", review: "NONE", ci: "SUCCESS", failingChecks: [], updatedAt: new Date(NOW - 2 * DAY).toISOString() });
const cache = { "o/r": { fetchedAt: "t", rateRemaining: null, rateLimit: null, prs: [pr("merged-clean", "MERGED", 1), pr("merged-dirty", "MERGED", 2), pr("open", "OPEN", 3)] } };
const row = (key: string, top: string, headSha: string, over: object = {}) => ({ key, row: { live: false } as any, git: { remote: "git@github.com:o/r.git", headSha, toplevel: top, repoRoot: "/r", worktree: true, dirty: false, cwd: top, cwdSource: "test", ...over } as any });
const rows = [
  row("claude/w/clean", "/r/.worktrees/clean", "merged-clean"),
  row("claude/w/dirty", "/r/.worktrees/dirty", "merged-dirty", { dirty: true }),
  row("claude/w/unmerged", "/r/.worktrees/unmerged", "open"),
];

/** agent-config stand-in that records every call: only the read-only inventory may be asked. */
function spyAc() {
  const calls: string[][] = [];
  const ac = (args: string[]) => (calls.push(args), { status: 0, stdout: JSON.stringify({ rows: [] }) });
  return { ac, calls };
}

test("libraryRound: of a merged-clean, a dirty-merged and a clean-unmerged tree only the first is offered in 4.2's item; the dirty one is named; nothing is removed", { skip }, async () => {
  const { libraryRound } = await import("../src/commands/library.js");
  const { treeCandidates } = await import("../src/commands/needs.js");
  const spy = spyAc();
  const r = await libraryRound(NOW, { rows, cache: cache as any, ac: spy.ac });
  assert.equal(r.archived, 2, "the two sessions whose PR merged more than 24 h ago are archived");
  assert.deepEqual(r.trees.offered, [{ key: "claude/w/clean", path: "/r/.worktrees/clean" }]);
  assert.deepEqual(r.trees.named, [{ key: "claude/w/dirty", path: "/r/.worktrees/dirty", reason: "uncommitted changes" }]);
  const st = await Store.open(storeFile(ROOT));
  try {
    assert.equal(libraryEntry(st, "claude/w/unmerged")?.archived ?? false, false, "an unmerged session is not archived by the round");
  } finally {
    st.close();
  }
  // The offer is 4.2's item, nothing new: one System item naming only the first tree.
  const items = treeCandidates(rows, cache as any, spy.ac);
  assert.equal(items.length, 1);
  assert.equal(items[0]!.what, "1 tree can go");
  assert.equal(items[0]!.detail, "clean");
  // Nothing removed: agent-config was only asked for its read-only inventory, never `apply`.
  assert.ok(spy.calls.length > 0);
  for (const c of spy.calls) assert.deepEqual(c.slice(0, 2), ["worktree:cleanup", "inventory"]);
  // Archived once: a second round reports no tree again.
  const again = await libraryRound(NOW, { rows, cache: cache as any, ac: spy.ac });
  assert.deepEqual([again.archived, again.trees.offered, again.trees.named], [0, [], []]);
});

test("archivedTree: merged and clean is offered; dirty, unmerged, a live session in it or agent-config's no are named with the reason; no tree of its own is null", async () => {
  const { archivedTree } = await import("../src/worktrees.js");
  const none = null;
  assert.deepEqual(archivedTree("claude/w/clean", rows, cache as any, none), { path: "/r/.worktrees/clean", offered: true });
  assert.deepEqual(archivedTree("claude/w/dirty", rows, cache as any, none), { path: "/r/.worktrees/dirty", offered: false, reason: "uncommitted changes" });
  assert.deepEqual(archivedTree("claude/w/unmerged", rows, cache as any, none), { path: "/r/.worktrees/unmerged", offered: false, reason: "branch not merged" });
  const live = [...rows, { ...row("claude/w/other", "/r/.worktrees/clean", "x"), row: { live: true } as any }];
  assert.deepEqual(archivedTree("claude/w/clean", live, cache as any, none), { path: "/r/.worktrees/clean", offered: false, reason: "a live session works in it" });
  const acNo = () => ({ status: 0, stdout: JSON.stringify({ rows: [{ path: "/r/.worktrees/clean", classification: "review", reasons: ["local-only ignored file"] }] }) });
  assert.deepEqual(archivedTree("claude/w/clean", rows, cache as any, acNo), { path: "/r/.worktrees/clean", offered: false, reason: "agent-config keeps it: local-only ignored file" });
  assert.equal(archivedTree("claude/w/main", [row("claude/w/main", "/r", "merged-clean", { worktree: false })], cache as any, none), null);
  assert.equal(archivedTree("claude/w/unknown", rows, cache as any, none), null);
});

test("sessions archive by hand: one line says the tree is offered under Needs you › System, or that it stays and why", async () => {
  const { archiveTreeLine } = await import("../src/commands/library.js");
  assert.equal(archiveTreeLine({ path: "/r/.worktrees/clean", offered: true }), "Its tree /r/.worktrees/clean can go now: offered under Needs you › System (nothing is removed until you confirm there).");
  assert.equal(archiveTreeLine({ path: "/r/.worktrees/unmerged", offered: false, reason: "branch not merged" }), "Its tree /r/.worktrees/unmerged stays: branch not merged.");
});

test("sessions archive <s> in a tree of its own: the line names why it stays, and --json carries `tree`", { skip }, async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { execFileSync, spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-arch-")));
  const repo = path.join(home, "repo");
  fs.mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a"), "1");
  g("add", ".");
  g("commit", "-qm", "one");
  g("remote", "add", "origin", "git@github.com:o/r.git");
  g("update-ref", "refs/remotes/origin/main", "HEAD");
  const tree = path.join(repo, ".worktrees", "hand");
  g("worktree", "add", "-q", "-b", "worktree-hand", tree);
  g("-C", tree, "branch", "-q", "-u", "origin/main");
  const cfg = path.join(home, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-tree"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  fs.writeFileSync(path.join(cfg, "projects", "-tree", "9999-hand.jsonl"), JSON.stringify({ type: "user", cwd: tree }) + "\n");
  const cli = fileURLToPath(new URL("../src/index.js", import.meta.url));
  const run = (...a: string[]) => spawnSync(process.execPath, [cli, "sessions", ...a], { env: { ...process.env, AGENT_SWITCH_HOME: home, AGENT_NEXUS_GIT_TIMEOUT_MS: "30000" }, encoding: "utf8" });
  const text = run("archive", "9999-hand");
  assert.equal(text.status, 0, text.stderr);
  const lines = text.stdout.replace(/\r\n/g, "\n").trim().split("\n");
  assert.match(lines[0]!, /claude\/work\/9999-hand .*archived/);
  assert.equal(lines[1], `Its tree ${tree} stays: branch not merged.`);
  const json = run("archive", "9999-hand", "--json");
  assert.equal(json.status, 0, json.stderr);
  const o = JSON.parse(json.stdout);
  assert.deepEqual([o.archived, o.tree], [true, { path: tree, offered: false, reason: "branch not merged" }]);
  assert.ok(fs.existsSync(tree), "archiving never removes the tree");
  // Unarchive says nothing about a tree.
  const back = run("unarchive", "9999-hand", "--json");
  assert.equal(JSON.parse(back.stdout).tree, undefined);
});

test("archivedTree: a tree Needs you does not watch (its session is past Needs you's scan) is named with the command that removes it, never reported as offered", async () => {
  const { archivedTree } = await import("../src/worktrees.js");
  const watched = new Set(["claude/w/dirty"]);
  assert.deepEqual(archivedTree("claude/w/clean", rows, cache as any, null, { watched }), {
    path: "/r/.worktrees/clean",
    offered: false,
    reason: "its session is older than the ones Needs you watches; `agent-nexus worktrees remove /r/.worktrees/clean` removes it",
  });
  assert.deepEqual(archivedTree("claude/w/clean", rows, cache as any, null, { watched: new Set(["claude/w/clean"]) }), { path: "/r/.worktrees/clean", offered: true });
});

test("libraryRound: sessions sharing one repository ask agent-config's inventory once, and one tree once", { skip }, async () => {
  const { libraryRound } = await import("../src/commands/library.js");
  const shared = [
    row("claude/s/a", "/s/.worktrees/one", "merged-clean"),
    row("claude/s/b", "/s/.worktrees/one", "merged-clean"),
    row("claude/s/c", "/s/.worktrees/two", "merged-clean"),
  ].map((r) => ({ ...r, git: { ...r.git, repoRoot: "/s" } }));
  const spy = spyAc();
  const r = await libraryRound(NOW, { rows: shared, cache: cache as any, ac: spy.ac });
  assert.equal(r.archived, 3);
  assert.deepEqual(r.trees.offered.map((t) => t.path), ["/s/.worktrees/one", "/s/.worktrees/two"]);
  assert.equal(spy.calls.length, 1, "one inventory call for the one repository");
});

// road-to-a-tree-of-its-own-and-one-step-to-ship 4.6: a tree an environment still uses stays, named with the
// command that stops or removes the environment. The reader is injected: no agent-environment runs here.
const envAt = (id: string, state: string, dir: string) => ({ id, state, dirs: [dir] });
const known = (...list: ReturnType<typeof envAt>[]) => () => ({ kind: "known" as const, list });

test("treeStays 4.6: no environment offers the tree; a running one and a stopped one keep it with the command; product absent changes nothing; not answering keeps it", async () => {
  const { treeStays } = await import("../src/worktrees.js");
  const clean = rows[0]!;
  assert.equal(treeStays(clean, rows, cache as any, known()), null, "none: offered as before");
  assert.equal(treeStays(clean, rows, cache as any, known(envAt("app.other", "ready", "/r/.worktrees/other"))), null, "another tree's environment does not keep this one");
  assert.equal(
    treeStays(clean, rows, cache as any, known(envAt("app.clean", "ready", "/r/.worktrees/clean"))),
    "environment app.clean runs in it: `agent-environment stop app.clean` stops it, `agent-environment remove app.clean --data` removes it",
  );
  assert.equal(
    treeStays(clean, rows, cache as any, known(envAt("app.clean", "stopped", "/r/.worktrees/clean"))),
    "environment app.clean is stopped and keeps its data: `agent-environment remove app.clean --data` removes it",
  );
  assert.equal(
    treeStays(clean, rows, cache as any, known(envAt("app.clean", "parked", "/r/.worktrees/clean"))),
    "environment app.clean is parked and keeps its data: `agent-environment remove app.clean --data` removes it",
  );
  assert.equal(treeStays(clean, rows, cache as any, () => ({ kind: "absent" as const })), null, "product absent: nothing changes");
  assert.equal(
    treeStays(clean, rows, cache as any, () => ({ kind: "unavailable" as const, reason: "timeout" as const })),
    "Agent Environment did not answer (timeout), so whether an environment uses it is unknown: `agent-environment status` shows it",
  );
  // A tree that stays for git's reason never asks the product.
  let asked = 0;
  assert.equal(treeStays(rows[1]!, rows, cache as any, () => (asked++, { kind: "absent" as const })), "uncommitted changes");
  assert.equal(asked, 0);
});

test("archivedTree and 4.2's item 4.6: a tree with an environment is named, never offered; the round still offers a tree without one", async () => {
  const { archivedTree } = await import("../src/worktrees.js");
  const { treeCandidates } = await import("../src/commands/needs.js");
  const env = known(envAt("app.clean", "ready", "/r/.worktrees/clean"));
  const t = archivedTree("claude/w/clean", rows, cache as any, null, { environments: env });
  assert.deepEqual(t, { path: "/r/.worktrees/clean", offered: false, reason: "environment app.clean runs in it: `agent-environment stop app.clean` stops it, `agent-environment remove app.clean --data` removes it" });
  assert.deepEqual(treeCandidates(rows, cache as any, null, env), [], "kept trees make no item");
  const items = treeCandidates(rows, cache as any, null, known(envAt("app.x", "stopped", "/r/.worktrees/x")));
  assert.equal(items.length, 1);
  assert.equal(items[0]!.detail, "clean");
});

test("environmentKeeps (review): a folder below the tree keeps it, the main checkout above it never does; a record rebuilt with main checkouts keeps the tree of its name in that repository only", async () => {
  const { environmentKeeps } = await import("../src/worktrees.js");
  const read = (list: { id: string; state: string; dirs: string[]; tree?: string }[]) => () => ({ kind: "known" as const, list });
  assert.equal(environmentKeeps("/r/.worktrees/task", read([{ id: "a.x", state: "ready", dirs: ["/r/.worktrees/task/services/api"] }]))?.environments[0]!.id, "a.x");
  assert.equal(environmentKeeps("/r/.worktrees/task", read([{ id: "a.main", state: "ready", dirs: ["/r"], tree: "main" }]), "/r"), null, "the main checkout's environment keeps no tree");
  assert.equal(environmentKeeps("/r/.worktrees/task-2", read([{ id: "a.t", state: "ready", dirs: ["/r/.worktrees/task"] }])), null, "a sibling with a longer name is not below");
  assert.equal(environmentKeeps("/r/.worktrees/task", read([{ id: "a.task", state: "stopped", dirs: ["/r"], tree: "task" }]), "/r")?.environments[0]!.id, "a.task", "rebuilt: the tree's name in its repository");
  assert.equal(environmentKeeps("/r/.worktrees/task", read([{ id: "b.task", state: "stopped", dirs: ["/other"], tree: "task" }]), "/r"), null, "the same name in another repository");
  assert.deepEqual(environmentKeeps("/r/.worktrees/task", () => ({ kind: "unavailable" as const, reason: "timeout" as const }))?.environments, []);
});

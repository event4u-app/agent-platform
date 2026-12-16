import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { bundleRoot, BUNDLE_REL, isBundleDir, labelOf, memberPatch, readBundle, removeBundle, scrub, shuffleOrder, writeBundle } from "../src/swarm-bundle.js";
import { bundleSwarm, cmdSwarm, headOf, readResults, type Self } from "../src/commands/swarm.js";
import { newWorktree } from "../src/start-choice.js";
import { addSwarm, findSwarm, taskSha, updateSwarm, type Swarm } from "../src/swarms.js";

const tmp = (p = "asw-swb-") => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));

function repo(): { dir: string; g: (...a: string[]) => string } {
  const dir = path.join(tmp(), "app");
  fs.mkdirSync(dir);
  const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(dir, "cache.ts"), "export const ttl = 60;\n");
  g("add", ".");
  g("commit", "-qm", "init");
  return { dir, g };
}

const TASK = "Make the cache expire after five minutes";

/** The CLI as the bundle reads it: windows listed, each conversation's task and last message. */
function cli(claims: Record<string, string>): Self {
  return (args) => {
    if (args[0] === "host" && args[1] === "list") return { ok: true, out: JSON.stringify({ hosted: Object.keys(claims).map((key) => ({ key, alive: true })) }), err: "" };
    if (args[0] === "timeline" && claims[args[1]!] !== undefined) return { ok: true, out: JSON.stringify({ events: [{ t: "turn", id: "t" }, { t: "message", role: "user", text: TASK }, { t: "message", role: "assistant", text: claims[args[1]!] }, { t: "turn.end", ok: true }] }), err: "" };
    return { ok: false, out: "", err: "unexpected" };
  };
}

test("shuffleOrder: the seed alone decides the order; two seeds, two orders; labels A, B, C", () => {
  assert.deepEqual(shuffleOrder(4, "seed-one"), shuffleOrder(4, "seed-one"));
  assert.notDeepEqual(shuffleOrder(4, "seed-one"), shuffleOrder(4, "seed-two"));
  assert.deepEqual([...shuffleOrder(5, "x")].sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual([0, 1, 2].map(labelOf), ["A", "B", "C"]);
  assert.throws(() => labelOf(26));
});

test("scrub: a member's own folder, branch and session id go, in either slash direction; short strings stay", () => {
  assert.equal(scrub("in /r/.worktrees/x on worktree-x as abcd-1234 and C:\\r\\.worktrees\\x", ["/r/.worktrees/x", "worktree-x", "abcd-1234", "C:/r/.worktrees/x"]), "in <hidden> on <hidden> as <hidden> and <hidden>");
  assert.equal(scrub("a b", ["a"]), "a b");
});

test("bundleRoot (3.5): inside the repository under an ignored path it made ignored itself, never a tracked one; else the state folder", () => {
  const { dir, g } = repo();
  const home = tmp();
  const root = bundleRoot(dir, undefined, home);
  assert.equal(root, path.join(dir, ...BUNDLE_REL.split("/")));
  assert.equal(execFileSync("git", ["-C", dir, "check-ignore", "-q", `${BUNDLE_REL}/x`]).length, 0, "ignored");
  assert.ok(fs.readFileSync(path.join(dir, ".git", "info", "exclude"), "utf8").includes(`/${BUNDLE_REL}/`));
  // Once something under that path is tracked, bundles go to the state folder instead.
  fs.mkdirSync(path.join(dir, BUNDLE_REL), { recursive: true });
  fs.writeFileSync(path.join(dir, BUNDLE_REL, "keep.txt"), "x");
  g("add", "-f", BUNDLE_REL);
  assert.equal(bundleRoot(dir, undefined, home), path.join(home, "swarm-bundles"));
  // Outside git: the state folder.
  assert.equal(bundleRoot(tmp(), undefined, home), path.join(home, "swarm-bundles"));
});

test("isBundleDir / removeBundle: only a folder this module made is ever removed", () => {
  const home = tmp();
  const dir = path.join(home, "swarm-bundles", "sw-20261202-abcdef");
  assert.equal(isBundleDir(dir), true);
  assert.equal(isBundleDir(path.join(home, "agents", "runtime", "swarm", "sw-20261202-abcdef")), true);
  assert.equal(isBundleDir(home), false);
  assert.equal(isBundleDir(path.join(home, "swarm-bundles", "../etc")), false);
  const other = path.join(home, "not-a-bundle");
  fs.mkdirSync(other);
  assert.equal(removeBundle(other), false);
  assert.ok(fs.existsSync(other));
  assert.throws(() => writeBundle(other, "t", []), /not a swarm bundle folder/);
  writeBundle(dir, "task\n", [{ label: "A", facts: { state: "done" }, claims: "c\n", patch: null }]);
  assert.deepEqual(readBundle(dir), { task: "task\n", labels: [{ label: "A", facts: { state: "done" }, claims: "c\n", patch: null }] });
  assert.equal(removeBundle(dir), true);
  assert.equal(fs.existsSync(dir), false);
});

test("memberPatch: tracked and untracked changes against the start commit, without touching the index", () => {
  const { dir, g } = repo();
  const start = headOf(dir)!;
  fs.writeFileSync(path.join(dir, "cache.ts"), "export const ttl = 300;\n");
  fs.writeFileSync(path.join(dir, "new.ts"), "export {};\n");
  g("add", "cache.ts");
  g("commit", "-qm", "member commit");
  fs.writeFileSync(path.join(dir, "new.ts"), "export const x = 1;\n");
  const p = memberPatch(dir, start);
  assert.ok("patch" in p);
  assert.match(p.patch, /-export const ttl = 60;\n\+export const ttl = 300;/);
  assert.match(p.patch, /new file mode[\s\S]*\+export const x = 1;/);
  assert.equal(g("status", "--porcelain").trim(), "?? new.ts", "its index and files are as they were");
  assert.deepEqual(memberPatch(dir, "0".repeat(40)), { error: "its start commit is not in its folder" });
});

/** A worktree swarm of two members: one changed the cache, one only talked. */
function worktreeSwarm(): { s: Swarm; dir: string; claude: ReturnType<typeof newWorktree>; codex: ReturnType<typeof newWorktree> } {
  const { dir } = repo();
  const claude = newWorktree(dir, "claude", { name: "m1", base: "here" });
  const codex = newWorktree(dir, "codex", { name: "m2", base: "here" });
  fs.writeFileSync(path.join(claude.cwd, "cache.ts"), "export const ttl = 300;\n");
  const start = headOf(dir)!;
  const s = addSwarm({
    folder: dir,
    task: TASK,
    worktree: true,
    members: [
      { tool: "claude", model: "opus", effort: "high", account: "work", state: "started", key: "claude/work/aaaa1111-2222", cwd: claude.cwd, startSha: start },
      { tool: "codex", model: "gpt-5", effort: "", account: "side", state: "started", key: "codex/side/bbbb3333-4444", thread: "codex/side/bbbb3333-4444", threadBy: "hook", cwd: codex.cwd, startSha: start },
      { tool: "claude", model: "", effort: "", account: null, state: "failed", error: "no claude account" },
    ],
  });
  return { s, dir, claude, codex };
}

function allText(dir: string): string {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => `${e.name}\n${fs.readFileSync(path.join(e.parentPath, e.name), "utf8")}`).join("\n");
}

test("swarm bundle (3.2): per label change.patch, facts.json, claims.md; task.md once; no tool, model, account, session, branch or path in it; the key in swarms.json", () => {
  const { s, dir, claude, codex } = worktreeSwarm();
  const self = cli({ "claude/work/aaaa1111-2222": `Done in ${claude.cwd} on ${claude.branch}: ttl is 300.`, "codex/side/bbbb3333-4444": "I would set the ttl to 300." });
  const b = bundleSwarm(s, { self, report: () => null, seed: "seed-one", remember: () => {} });
  assert.deepEqual(b.labels, ["A", "B"]);
  assert.ok(b.dir.startsWith(path.join(dir, "agents", "runtime", "swarm")), b.dir);
  const names = fs.readdirSync(b.dir).sort();
  assert.deepEqual(names, ["A", "B", "task.md"]);
  assert.equal(fs.readFileSync(path.join(b.dir, "task.md"), "utf8"), `${TASK}\n`);
  const stored = findSwarm(s.id)!;
  assert.equal(stored.bundle!.seed, "seed-one");
  assert.deepEqual([...stored.bundle!.order].sort(), [0, 1]);
  // The label of the member that changed the cache carries the patch; the other's patch is empty.
  const changed = labelOf(stored.bundle!.order.indexOf(0));
  assert.match(fs.readFileSync(path.join(b.dir, changed, "change.patch"), "utf8"), /\+export const ttl = 300;/);
  const facts = JSON.parse(fs.readFileSync(path.join(b.dir, changed, "facts.json"), "utf8"));
  assert.deepEqual({ change: facts.change, files: facts.files, added: facts.added, removed: facts.removed, state: facts.state }, { change: "patch", files: 1, added: 1, removed: 1, state: "done" });
  // F13: nothing names who did it.
  const text = allText(b.dir);
  for (const leak of ["claude", "codex", "opus", "gpt-5", "work", "side", "aaaa1111-2222", "bbbb3333-4444", claude.branch, codex.branch, claude.cwd, codex.cwd, dir, "m1", "m2"]) assert.ok(!text.includes(leak), `the bundle names ${leak}`);
  assert.match(fs.readFileSync(path.join(b.dir, changed, "claims.md"), "utf8"), /^Done in <hidden> on <hidden>: ttl is 300\.\n$/);
  // Never a tracked path.
  assert.equal(execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" }).trim(), "");
  // Another seed, another order of the same two members.
  // seed-one deals [0, 1] for two members, s1 deals [1, 0].
  assert.deepEqual(stored.bundle!.order, shuffleOrder(2, "seed-one"));
  assert.notDeepEqual(shuffleOrder(2, "seed-one"), shuffleOrder(2, "s1"));
  const again = bundleSwarm(findSwarm(s.id)!, { self, report: () => null, seed: "s1", remember: () => {} });
  assert.notDeepEqual(findSwarm(s.id)!.bundle!.order, stored.bundle!.order, "two seeds, two orders");
  assert.equal(again.dir, b.dir, "rewritten in place");
});

test("swarm results (3.4): the owner and a judge read the same change from the bundle", () => {
  const { s, claude } = worktreeSwarm();
  const self = cli({ "claude/work/aaaa1111-2222": "ttl is 300", "codex/side/bbbb3333-4444": "no change" });
  bundleSwarm(s, { self, report: () => null, seed: "seed-one", remember: () => {} });
  const stored = findSwarm(s.id)!;
  const ownerView = readResults(stored, false, () => claude.branch)!;
  const blindView = readResults(stored, true)!;
  assert.ok("results" in ownerView && "labels" in blindView);
  const card = ownerView.results[0]!;
  assert.equal(card.tool, "claude");
  const judged = blindView.labels.find((l) => l.label === card.label)!;
  assert.equal(card.patch, judged.patch, "same change on the card and in the judge folder");
  assert.equal(card.patch, fs.readFileSync(path.join(stored.bundle!.dir, card.label!, "change.patch"), "utf8"));
  assert.match(ownerView.results[2]!.note ?? "", /did not start/);
  assert.doesNotMatch(JSON.stringify(blindView), /claude|codex|opus|"work"|\/work\/|aaaa1111/);
});

test("swarm bundle (3.3): members in one shared folder bundle as change: unavailable, text only", () => {
  const { dir } = repo();
  const start = headOf(dir)!;
  const s = addSwarm({
    folder: dir,
    task: TASK,
    worktree: false,
    members: [
      { tool: "claude", model: "", effort: "", account: "a", state: "started", key: "claude/a/cccc", cwd: dir, startSha: start },
      { tool: "codex", model: "", effort: "", account: "b", state: "started", key: "codex/b/dddd", cwd: dir, startSha: start },
    ],
  });
  const b = bundleSwarm(s, { self: cli({ "claude/a/cccc": "one", "codex/b/dddd": "two" }), report: () => null, seed: "s", remember: () => {} });
  for (const l of b.labels) {
    assert.equal(fs.existsSync(path.join(b.dir, l, "change.patch")), false);
    const f = JSON.parse(fs.readFileSync(path.join(b.dir, l, "facts.json"), "utf8"));
    assert.equal(f.change, "unavailable");
    assert.match(f.why, /shared one folder/);
  }
});

test("swarm end / remove (3.5): no bundle folder afterwards", async () => {
  const { s } = worktreeSwarm();
  const self = cli({ "claude/work/aaaa1111-2222": "a", "codex/side/bbbb3333-4444": "b" });
  const quiet = console.log;
  console.log = () => {};
  try {
    cmdSwarm("bundle", s.id, {}, self);
    const dir = findSwarm(s.id)!.bundle!.dir;
    assert.ok(fs.existsSync(dir));
    // Trees are left to the one removal (they hold a change); only the bundle is asserted here.
    cmdSwarm("end", s.id, { yes: true }, self, () => false);
    assert.equal(fs.existsSync(dir), false);
    const t = worktreeSwarm();
    cmdSwarm("bundle", t.s.id, {}, cli({ "claude/work/aaaa1111-2222": "a", "codex/side/bbbb3333-4444": "b" }));
    const dir2 = findSwarm(t.s.id)!.bundle!.dir;
    cmdSwarm("remove", t.s.id, {});
    assert.equal(fs.existsSync(dir2), false);
  } finally {
    console.log = quiet;
  }
});

test("the stored task sha matches the task a member's transcript holds", () => {
  const s = addSwarm({ folder: "/x", task: TASK, worktree: false, members: [] });
  assert.equal(s.taskSha, taskSha(TASK));
  assert.equal(updateSwarm(s.id, (x) => x)!.taskSha, taskSha(TASK));
});

test("bundleSwarm (2.5): how a Codex member's conversation was found never reaches the bundle or the blind results", () => {
  const { dir } = repo();
  const start = headOf(dir)!;
  const key = "codex/b/win-1";
  const s = addSwarm({ folder: dir, task: TASK, worktree: false, members: [{ tool: "codex", model: "", effort: "", account: "b", state: "started", key, cwd: dir, startSha: start, startedAt: new Date().toISOString() }] });
  const hook = { event: "SessionStart", source: "startup", sessionId: "thread-1", at: new Date(Date.now() + 1000).toISOString(), lineage: { parent: key, kind: "started_by" as const, source: "host" as const } };
  const self: Self = (args) => (args[0] === "timeline" && args[1] === "codex/b/thread-1" ? cli({ "codex/b/thread-1": "done" })(args) : args[0] === "host" ? { ok: true, out: JSON.stringify({ hosted: [{ key, alive: true }] }), err: "" } : { ok: false, out: "", err: "unexpected" });
  for (const ring of [[hook], []]) {
    const b = bundleSwarm(s, { self, report: () => null, seed: "s", remember: () => {}, ringOf: () => ring });
    const files = fs.readdirSync(b.dir, { recursive: true }).map(String).filter((f) => fs.statSync(path.join(b.dir, f)).isFile());
    assert.ok(files.length > 0);
    for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(b.dir, f), "utf8"), /binding|guessed|"bound"/, f);
    assert.doesNotMatch(JSON.stringify(readResults(findSwarm(s.id)!, true) ?? {}), /binding|guessed|bound/);
  }
});

test("swarm bundle (M1): a guessed, never stored Codex thread id and its full key are scrubbed from the answer and the patch", () => {
  const { dir } = repo();
  const wt = newWorktree(dir, "codex", { name: "m3", base: "here" });
  const start = headOf(dir)!;
  const thread = "guess0000-aaaa-bbbb-cccc-123456789abc";
  const conv = `codex/side/${thread}`;
  fs.writeFileSync(path.join(wt.cwd, "cache.ts"), `// from ${conv} and ${thread}\nexport const ttl = 300;\n`);
  const startedAt = new Date().toISOString();
  const s = addSwarm({
    folder: dir,
    task: TASK,
    worktree: true,
    members: [{ tool: "codex", model: "gpt-5", effort: "", account: "side", state: "started", key: "codex/side/host-win-1", cwd: wt.cwd, startSha: start, startedAt }],
  });
  const self: Self = (args) => {
    if (args[0] === "host" && args[1] === "list") return { ok: true, out: JSON.stringify({ hosted: [{ key: "codex/side/host-win-1", alive: true }] }), err: "" };
    if (args[0] === "sessions") return { ok: true, out: JSON.stringify([{ sessionId: thread, cwd: wt.cwd, birthtimeMs: Date.now() }]), err: "" };
    if (args[0] === "timeline" && args[1] === conv) return { ok: true, out: JSON.stringify({ events: [{ t: "message", role: "user", text: TASK }, { t: "message", role: "assistant", text: `Done, see ${conv} (thread ${thread}).` }, { t: "turn.end", ok: true }] }), err: "" };
    return { ok: false, out: "", err: "unexpected" };
  };
  const b = bundleSwarm(s, { self, report: () => null, seed: "seed-one", remember: () => {}, ringOf: () => [] });
  const text = allText(b.dir);
  assert.ok(!text.includes(thread), "no thread id anywhere in the bundle");
  assert.ok(text.includes("<hidden>"));
  assert.match(fs.readFileSync(path.join(b.dir, "A", "change.patch"), "utf8"), /\+export const ttl = 300;/);
});

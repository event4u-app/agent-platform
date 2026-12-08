import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { checkoutKey, reachedCheckout, repositoriesOf, resolveRepoScope, scanCheckouts, sessionCheckouts, type Checkout } from "../src/checkouts.js";

const tmp = (p: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const repoAt = (dir: string) => {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["-C", dir, "init", "-q", "-b", "main"]);
  return fs.realpathSync.native(dir);
};
/** A folder git would see as a checkout, without running git: only the scan reads it. */
const markAt = (dir: string) => {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  return fs.realpathSync.native(dir);
};
/** No git at all: a folder is a checkout's toplevel only when it holds `.git` itself. */
const noGit = { toplevelOf: (dir: string) => (fs.existsSync(path.join(dir, ".git")) ? fs.realpathSync.native(dir) : null) };

test("sessionCheckouts: a session in one repository has that one checkout, marked as where it started", () => {
  const repo = repoAt(path.join(tmp("asw-co-one-"), "app"));
  fs.mkdirSync(path.join(repo, "src"));
  const got = sessionCheckouts({ cwd: path.join(repo, "src"), reach: [path.join(repo, "src")] });
  assert.deepEqual(got, [{ toplevel: repo, name: "app", start: true }]);
});

test("sessionCheckouts: a parent folder of two repositories reaches both, sorted by path, none of them its start (4.4)", () => {
  const parent = tmp("asw-co-parent-");
  const b = repoAt(path.join(parent, "b-api"));
  const a = repoAt(path.join(parent, "a-web"));
  fs.mkdirSync(path.join(parent, "notes"));
  const got = sessionCheckouts({ cwd: parent, reach: [parent] });
  assert.deepEqual(got, [
    { toplevel: a, name: "a-web", start: false },
    { toplevel: b, name: "b-api", start: false },
  ]);
});

test("sessionCheckouts: reach order is kept, a checkout reached twice is listed once, start follows the cwd", () => {
  const parent = tmp("asw-co-order-");
  const a = repoAt(path.join(parent, "a"));
  const b = repoAt(path.join(parent, "b"));
  const got = sessionCheckouts({ cwd: b, reach: [b, a, path.join(b, "."), parent] });
  assert.deepEqual(got, [
    { toplevel: b, name: "b", start: true },
    { toplevel: a, name: "a", start: false },
  ]);
});

test("sessionCheckouts: no launch record means [cwd]; a cwd outside the reach is still listed first", () => {
  const parent = tmp("asw-co-cwd-");
  const a = repoAt(path.join(parent, "a"));
  const b = repoAt(path.join(parent, "b"));
  assert.deepEqual(sessionCheckouts({ cwd: a, reach: [] }), [{ toplevel: a, name: "a", start: true }]);
  assert.deepEqual(sessionCheckouts({ cwd: b, reach: [a] }), [
    { toplevel: b, name: "b", start: true },
    { toplevel: a, name: "a", start: false },
  ]);
});

test("scanCheckouts: depth at most 3 below the folder; a found repository is not descended into", () => {
  const root = tmp("asw-co-depth-");
  const d1 = markAt(path.join(root, "one"));
  const d3 = markAt(path.join(root, "x", "y", "three"));
  markAt(path.join(root, "x", "y", "z", "four"));
  markAt(path.join(d1, "packages", "nested"));
  assert.deepEqual(scanCheckouts(root), [d1, d3]);
});

test("scanCheckouts: hidden folders, node_modules, vendor, dist, build, target and .worktrees are skipped", () => {
  const root = tmp("asw-co-skip-");
  for (const s of [".hidden", "node_modules", "vendor", "dist", "build", "target", ".worktrees"]) markAt(path.join(root, s, "r"));
  markAt(path.join(root, "x", "node_modules"));
  const kept = markAt(path.join(root, "kept"));
  assert.deepEqual(scanCheckouts(root), [kept]);
});

test("scanCheckouts: stops at the cap (a small one injected), keeping the first by path", () => {
  const root = tmp("asw-co-cap-");
  const a = markAt(path.join(root, "a"));
  const b = markAt(path.join(root, "b"));
  markAt(path.join(root, "c"));
  assert.deepEqual(scanCheckouts(root, { maxFound: 2 }), [a, b]);
  assert.equal(scanCheckouts(root).length, 3);
});

test("scanCheckouts: a symbolic link is never followed, even to a repository", { skip: process.platform === "win32" ? "symlinks need privileges on Windows" : false }, () => {
  const root = tmp("asw-co-link-");
  const outside = tmp("asw-co-outside-");
  markAt(path.join(outside, "repo"));
  fs.symlinkSync(outside, path.join(root, "link"));
  fs.symlinkSync(path.join(outside, "repo"), path.join(root, "repo-link"));
  assert.deepEqual(scanCheckouts(root), []);
});

test("sessionCheckouts: two checkouts with the same folder name are told apart by their parent", () => {
  const root = tmp("asw-co-names-");
  const one = markAt(path.join(root, "one", "app"));
  const two = markAt(path.join(root, "two", "app"));
  const solo = markAt(path.join(root, "solo"));
  assert.deepEqual(sessionCheckouts({ cwd: root, reach: [root] }, noGit), [
    { toplevel: one, name: "one/app", start: false },
    { toplevel: solo, name: "solo", start: false },
    { toplevel: two, name: "two/app", start: false },
  ]);
});

test("reachedCheckout: only a toplevel in the list; a path inside it, a parent, `..` and a link outside are refused", () => {
  const root = tmp("asw-co-pick-");
  const a = markAt(path.join(root, "a"));
  const outside = markAt(tmp("asw-co-out-"));
  const list: Checkout[] = [{ toplevel: a, name: "a", start: true }];
  fs.mkdirSync(path.join(a, "src"));
  assert.equal(reachedCheckout(a, list)?.toplevel, a);
  assert.equal(reachedCheckout(`${a}${path.sep}`, list)?.toplevel, a);
  assert.equal(reachedCheckout(path.join(a, "src"), list), null);
  assert.equal(reachedCheckout(root, list), null);
  assert.equal(reachedCheckout(`${a}${path.sep}..${path.sep}..${path.sep}${path.basename(outside)}`, list), null);
  assert.equal(reachedCheckout(`${a}${path.sep}src${path.sep}..`, list)?.toplevel, a, "`..` back to the toplevel is the toplevel");
  assert.equal(reachedCheckout(outside, list), null);
  assert.equal(reachedCheckout("", list), null);
  if (process.platform !== "win32") {
    fs.symlinkSync(outside, path.join(root, "to-outside"));
    assert.equal(reachedCheckout(path.join(root, "to-outside"), list), null);
  }
});

test("checkoutKey: Windows compares without case, POSIX with it", () => {
  assert.equal(checkoutKey("/No/Such/Repo", "win32"), checkoutKey("/no/such/repo", "win32"));
  assert.notEqual(checkoutKey("/No/Such/Repo", "linux"), checkoutKey("/no/such/repo", "linux"));
});

test("resolveRepoScope: a refused --repo runs no git anywhere near it and reads no facts", () => {
  const root = tmp("asw-co-scope-");
  const a = markAt(path.join(root, "a"));
  const b = markAt(path.join(root, "b"));
  const outside = markAt(tmp("asw-co-scope-out-"));
  const asked: string[] = [];
  const facts: string[] = [];
  const deps = {
    toplevelOf: (dir: string) => (asked.push(dir), noGit.toplevelOf(dir)),
    factsOf: (dir: string) => (facts.push(dir), null),
  };
  for (const bad of [outside, path.join(a, ".."), root, path.join(a, ".git")]) {
    const r = resolveRepoScope({ cwd: a, reach: [a], repo: bad }, deps);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.equal(r.code, "not-reached");
      assert.equal(r.error, `not-reached: ${bad} is not a checkout this session reaches`);
    }
    assert.ok(!asked.some((d) => checkoutKey(d) === checkoutKey(bad)), `git asked about ${bad}`);
  }
  assert.deepEqual(facts, [], "no facts read on a refusal");
  // A member the session does not reach is refused too, though it is a real checkout.
  const notReached = resolveRepoScope({ cwd: a, reach: [a], repo: b }, deps);
  assert.equal(notReached.ok, false);
  const ok = resolveRepoScope({ cwd: a, reach: [a, b], repo: b }, deps);
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.equal(ok.folder, b);
    assert.deepEqual(ok.repositories.map((r) => [r.name, r.start]), [["a", true], ["b", false]]);
  }
  const none = resolveRepoScope({ cwd: a, reach: [a] }, deps);
  assert.ok(none.ok);
  if (none.ok) assert.equal(none.folder, null, "no --repo: the caller keeps today's folder");
});

test("repositoriesOf: branch and changed from each checkout's facts; null and 0 without an answer", () => {
  const list: Checkout[] = [
    { toplevel: "/r/a", name: "a", start: true },
    { toplevel: "/r/b", name: "b", start: false },
  ];
  const got = repositoriesOf(list, (t) => (t === "/r/a" ? { branch: "feat", changed: 3 } : null));
  assert.deepEqual(got, [
    { toplevel: "/r/a", name: "a", start: true, branch: "feat", changed: 3 },
    { toplevel: "/r/b", name: "b", start: false, branch: null, changed: 0 },
  ]);
});

// 4.1 / 4.4 in `sessions --json`: a row gets `repositories` only when it reaches more than one checkout,
// or works in a folder that is no repository but holds some; a one-repository row stays as it was.
const R = await import("./repos-helpers.js");
type Row = { sessionId: string; git: unknown; repositories?: { toplevel: string; name: string; start: boolean; git: { branch: string | null } | null }[] };
const rowOf = (w: ReturnType<typeof R.workspace>): Row => {
  const r = w.run("sessions", "--json");
  assert.equal(r.status, 0, r.stderr);
  const row = (JSON.parse(r.stdout) as Row[]).find((x) => x.sessionId === R.ID);
  assert.ok(row, "the session is listed");
  return row;
};

test("sessions --json: a one-repository row has no `repositories` field", R.gate, () => {
  const row = rowOf(R.workspace({ cwd: "app" }));
  assert.ok(row.git);
  assert.equal("repositories" in row, false);
});

test("sessions --json: a parent-folder row lists each repository it reaches with its git facts (4.4)", R.gate, () => {
  const w = R.workspace({ cwd: "ws", reach: ["ws"] });
  const row = rowOf(w);
  assert.equal(row.git, null);
  assert.deepEqual(row.repositories?.map((r) => [r.toplevel, r.name, r.start, r.git?.branch]), [
    [w.api, "api", false, "main"],
    [w.app, "app", false, "main"],
  ]);
});

test("sessions --json: a row whose launch reaches two checkouts lists both, its start first", R.gate, () => {
  const w = R.workspace({ cwd: "app", reach: ["app", "api"] });
  const row = rowOf(w);
  assert.deepEqual(row.repositories?.map((r) => [r.name, r.start]), [["app", true], ["api", false]]);
});

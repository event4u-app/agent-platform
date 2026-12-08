import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { changesIn, parseNumstatZ, parsePorcelainZ } from "../src/commands/changes.js";

test("parsePorcelainZ: status letters, a rename's source path is skipped", () => {
  const out = [" M a.ts", "A  b.ts", " D c.ts", "R  new.ts", "old.ts", "?? d.txt", ""].join("\0");
  assert.deepEqual(parsePorcelainZ(out), [
    { status: "M", path: "a.ts" },
    { status: "A", path: "b.ts" },
    { status: "D", path: "c.ts" },
    { status: "R", path: "new.ts" },
    { status: "?", path: "d.txt" },
  ]);
  assert.deepEqual(parsePorcelainZ(""), []);
});

test("parseNumstatZ: counts, binary as 0/0, a rename keyed by its new path", () => {
  const out = ["3\t1\ta.ts", "-\t-\timg.png", "2\t0\t", "old.ts", "new.ts", ""].join("\0");
  const m = parseNumstatZ(out);
  assert.deepEqual(m.get("a.ts"), { added: 3, removed: 1 });
  assert.deepEqual(m.get("img.png"), { added: 0, removed: 0 });
  assert.deepEqual(m.get("new.ts"), { added: 2, removed: 0 });
  assert.equal(m.size, 3);
});

test("changesIn: a real worktree — modified, deleted, untracked with its line count, names with spaces", () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-changes-")));
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "keep.ts"), "a\nb\n");
  fs.writeFileSync(path.join(repo, "gone.ts"), "x\n");
  g("add", ".");
  g("commit", "-qm", "one");
  fs.writeFileSync(path.join(repo, "keep.ts"), "a\nB\nc\n");
  fs.rmSync(path.join(repo, "gone.ts"));
  fs.writeFileSync(path.join(repo, "new file.md"), "1\n2\n3\n4\n");
  const files = changesIn(repo)!;
  const by = new Map(files.map((f) => [f.path, f]));
  assert.deepEqual(by.get("keep.ts"), { status: "M", path: "keep.ts", added: 2, removed: 1 });
  assert.deepEqual(by.get("gone.ts"), { status: "D", path: "gone.ts", added: 0, removed: 1 });
  assert.deepEqual(by.get("new file.md"), { status: "?", path: "new file.md", added: 4, removed: 0 });
  assert.equal(files.length, 3);
  assert.equal(changesIn(path.join(os.tmpdir(), "asw-no-such-dir")), null);
});

test("changeInventory: sorted by path, capped, the rest counted; changesIn is its file list", async () => {
  const { changeInventory, MAX_CHANGED_FILES } = await import("../src/commands/changes.js");
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-changes-cap-")));
  execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
  for (let i = MAX_CHANGED_FILES + 2; i > 0; i--) fs.writeFileSync(path.join(repo, `f${String(i).padStart(4, "0")}.txt`), "x\n");
  const inv = changeInventory(repo)!;
  assert.equal(inv.files.length, MAX_CHANGED_FILES);
  assert.equal(inv.more, 2);
  assert.equal(inv.files[0].path, "f0001.txt");
  assert.deepEqual(changesIn(repo), inv.files);
});

// road-to-projects-that-know-their-repositories 4.1 and 4.4: one section per reached checkout, `--repo` to pick one.
const R = await import("./repos-helpers.js");

test("changes --json, one repository: today's fields unchanged, plus one `repositories` entry", R.gate, () => {
  const w = R.workspace({ cwd: "app" });
  const { status, o } = R.json(w.run("changes", R.ID, "--json"));
  assert.equal(status, 0);
  assert.deepEqual(R.withoutRepositories(o), {
    key: R.KEY,
    worktree: w.app,
    source: { kind: "git" },
    files: [{ status: "M", path: "a.txt", added: 1, removed: 1 }],
    more: 0,
    shelves: [],
    stashes: [],
  });
  assert.deepEqual(Object.keys(o), ["key", "worktree", "source", "files", "more", "shelves", "stashes", "repositories"]);
  assert.deepEqual(o.repositories, [{ toplevel: w.app, name: "app", start: true, branch: "main", changed: 1 }]);
});

test("changes --json in a parent folder of two repositories: today's non-git answer plus a section per repository (4.4)", R.gate, () => {
  const w = R.workspace({ cwd: "ws", reach: ["ws"] });
  const { status, o } = R.json(w.run("changes", R.ID, "--json"));
  assert.equal(status, 0);
  assert.equal(o.worktree, w.ws);
  assert.deepEqual(o.source, { kind: "local", snapshot: null });
  assert.deepEqual(o.repositories, [
    { toplevel: w.api, name: "api", start: false, branch: "main", changed: 1 },
    { toplevel: w.app, name: "app", start: false, branch: "main", changed: 1 },
  ]);
  const api = R.json(w.run("changes", R.ID, "--json", "--repo", w.api));
  assert.equal(api.status, 0);
  assert.equal(api.o.worktree, w.api);
  assert.deepEqual(api.o.source, { kind: "git" });
  assert.deepEqual(api.o.files, [{ status: "M", path: "b.txt", added: 1, removed: 1 }]);
});

test("changes --repo: a reached checkout answers and acts; anything else is refused and nothing is written", R.gate, () => {
  const w = R.workspace({ cwd: "app", reach: ["app", "api"] });
  const all = R.json(w.run("changes", R.ID, "--json"));
  assert.deepEqual((all.o.repositories as { name: string; start: boolean }[]).map((r) => [r.name, r.start]), [["app", true], ["api", false]]);
  const api = R.json(w.run("changes", R.ID, "--json", "--repo", w.api));
  assert.equal(api.o.worktree, w.api);
  assert.deepEqual(api.o.files, [{ status: "M", path: "b.txt", added: 1, removed: 1 }]);
  // An op runs in the named checkout.
  assert.equal(w.run("changes", R.ID, "rollback", "b.txt", "--repo", w.api, "--json").status, 0);
  assert.equal(fs.readFileSync(path.join(w.api, "b.txt"), "utf8"), "one\ntwo\n");
  assert.equal(fs.readFileSync(path.join(w.app, "a.txt"), "utf8"), "one\nTWO\n", "the start checkout is untouched");
  // Outside, a path inside a reached checkout, `..` out of one: refused before git runs, nothing rolled back.
  for (const bad of [w.outside, path.join(w.app, "sub"), `${w.app}${path.sep}..${path.sep}..${path.sep}outside`]) {
    const r = R.json(w.run("changes", R.ID, "rollback", "c.txt", "--repo", bad, "--json"));
    assert.equal(r.status, 2, bad);
    assert.deepEqual(r.o, { ok: false, error: `not-reached: ${bad} is not a checkout this session reaches`, code: "not-reached" });
    const read = w.run("changes", R.ID, "--repo", bad);
    assert.notEqual(read.status, 0);
    assert.match(read.stderr, /error: not-reached: .* is not a checkout this session reaches/);
  }
  assert.equal(fs.readFileSync(path.join(w.outside, "c.txt"), "utf8"), "one\nTWO\n", "the outside repository is untouched");
  if (process.platform !== "win32") {
    const link = path.join(w.home, "link-out");
    fs.symlinkSync(w.outside, link);
    assert.equal(R.json(w.run("changes", R.ID, "--json", "--repo", link)).status, 2, "a link pointing outside is refused");
  }
});

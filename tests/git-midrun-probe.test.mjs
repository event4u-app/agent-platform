// The git mid-run probe's own logic (env-repository 5.5b): how it compares a folder before and after a git call,
// what it calls a verdict, how it reads an strace log and how it writes a row. Git itself is not run here.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  diffSnapshots,
  verdictOf,
  parseStraceLine,
  summarizeStrace,
  formatRow,
  formatReport,
  incompleteCases,
  CASES,
} from "../scripts/probes/git-midrun.mjs";

test("a snapshot diff names what was added, removed and changed, nothing else", () => {
  const before = new Map([["theirs", "h1"], ["refs/", "d"], ["refs/heads/", "d"], ["refs/heads/b1", "h2"]]);
  const after = new Map([["theirs", "h1x"], ["refs/", "d"], ["refs/heads/", "d"], ["refs/heads/b1.lock", "h3"]]);
  assert.deepEqual(diffSnapshots(before, after), { added: ["refs/heads/b1.lock"], removed: ["refs/heads/b1"], changed: ["theirs"] });
  assert.deepEqual(diffSnapshots(before, new Map(before)), { added: [], removed: [], changed: [] });
});

test("the verdict says whether the swap happened and whether anything reached the folder behind the link", () => {
  const empty = { added: [], removed: [], changed: [] };
  assert.equal(verdictOf({ swap: "swapped", victim: empty }), "stayed");
  assert.equal(verdictOf({ swap: "swapped", victim: { ...empty, removed: ["refs/heads/b1"] } }), "escaped");
  assert.equal(verdictOf({ swap: "refused EPERM operation not permitted", victim: empty }), "no swap (refused EPERM operation not permitted)");
  assert.equal(verdictOf({ swap: "not reached", victim: empty }), "no swap (not reached)");
  // a write that reached the victim without a completed swap is still an escape, never hidden behind "no swap"
  assert.equal(verdictOf({ swap: "not reached", victim: { ...empty, added: ["x"] } }), "escaped");
});

test("an strace line gives the call, the path and what the path is relative to", () => {
  assert.deepEqual(parseStraceLine('412 openat(AT_FDCWD, "/tmp/p/main/.git/refs/heads/b1.lock", O_RDWR|O_CREAT|O_EXCL|O_CLOEXEC, 0666) = 3'), [
    { pid: "412", call: "openat", path: "/tmp/p/main/.git/refs/heads/b1.lock", base: "abs" },
  ]);
  assert.deepEqual(parseStraceLine('412 openat(AT_FDCWD, "refs/heads/b1.lock", O_RDWR|O_CREAT|O_EXCL|O_CLOEXEC, 0666) = 3'), [
    { pid: "412", call: "openat", path: "refs/heads/b1.lock", base: "cwd" },
  ]);
  assert.deepEqual(parseStraceLine('412 mkdirat(5, "objects", 0777) = 0'), [{ pid: "412", call: "mkdirat", path: "objects", base: "fd" }]);
  assert.deepEqual(parseStraceLine('412 rename("refs/heads/b1.lock", "refs/heads/b1") = 0'), [
    { pid: "412", call: "rename", path: "refs/heads/b1.lock", base: "cwd" },
    { pid: "412", call: "rename", path: "refs/heads/b1", base: "cwd" },
  ]);
  assert.deepEqual(parseStraceLine('412 symlink("/x/victim", "/x/main/.git") = 0'), [{ pid: "412", call: "symlink", path: "/x/main/.git", base: "abs" }]);
  assert.deepEqual(parseStraceLine('412 unlinkat(AT_FDCWD, "refs/heads/b1", 0 <unfinished ...>'), [
    { pid: "412", call: "unlinkat", path: "refs/heads/b1", base: "cwd" },
  ]);
  // reads, resumed halves and non-write calls are not writes
  assert.deepEqual(parseStraceLine('412 openat(AT_FDCWD, "/tmp/p/main/.git/HEAD", O_RDONLY) = 3'), []);
  assert.deepEqual(parseStraceLine("412 <... openat resumed>) = 3"), []);
  assert.deepEqual(parseStraceLine('412 newfstatat(AT_FDCWD, "refs", {st_mode=S_IFDIR|0755}, 0) = 0'), []);
  assert.deepEqual(parseStraceLine('412 execve("/usr/bin/git", ["git", "fetch"], 0x7ff /* 30 vars */) = 0'), [
    { pid: "412", call: "execve", path: "/usr/bin/git", base: "abs" },
  ]);
});

test("an strace summary counts git's writes before and after the swap, by base, and leaves the hook's own calls out", () => {
  const log = [
    '100 execve("/usr/bin/git", ["git", "update-ref"], 0x1 /* 3 vars */) = 0',
    '100 openat(AT_FDCWD, "/T/main/.git/refs/heads/b1.lock", O_RDWR|O_CREAT|O_EXCL, 0666) = 3',
    '101 execve("/bin/sh", ["sh", "hook"], 0x1 /* 3 vars */) = 0',
    '101 execve("/usr/bin/node", ["node", "swap.mjs"], 0x1 /* 3 vars */) = 0',
    '101 openat(AT_FDCWD, "/T/flag", O_WRONLY|O_CREAT|O_TRUNC, 0666) = 4',
    '101 rename("/T/main/.git", "/T/main/.git.moved") = 0',
    '101 symlink("/T/victim", "/T/main/.git") = 0',
    '100 unlink("/T/main/.git/refs/heads/b1") = 0',
    '100 unlinkat(AT_FDCWD, "refs/heads/b1.lock", 0) = 0',
    '100 unlink("/T/main/.git/refs/heads/b1") = 0',
  ].join("\n");
  const s = summarizeStrace(log, "/T");
  assert.equal(s.swapSeen, true);
  assert.deepEqual(s.before, { abs: 1, cwd: 0, fd: 0 });
  assert.deepEqual(s.after, { abs: 2, cwd: 1, fd: 0 });
  assert.deepEqual(s.afterPaths, ["unlink abs <t>/main/.git/refs/heads/b1", "unlinkat cwd refs/heads/b1.lock"]);
  const none = summarizeStrace('100 execve("/usr/bin/git", ["git"], 0x1 /* 3 vars */) = 0\n', "/T");
  assert.equal(none.swapSeen, false);
  assert.deepEqual(none.after, { abs: 0, cwd: 0, fd: 0 });
});

test("given the swapped folder, only the hook's rename of that folder starts the after-swap count", () => {
  const log = [
    '100 execve("/usr/bin/git", ["git", "fetch"], 0x1 /* 3 vars */) = 0',
    '101 execve("/usr/bin/node", ["node", "x"], 0x1 /* 3 vars */) = 0',
    '101 rename("/T/elsewhere.tmp", "/T/elsewhere") = 0',
    '100 unlink("/T/main/.git/a.lock") = 0',
    '101 rename("/T/main/.git", "/T/main/.git.moved") = 0',
    '100 unlink("/T/main/.git/b.lock") = 0',
  ].join("\n");
  const s = summarizeStrace(log, "/T", "/T/main/.git");
  assert.deepEqual(s.before, { abs: 1, cwd: 0, fd: 0 });
  assert.deepEqual(s.afterPaths, ["unlink abs <t>/main/.git/b.lock"]);
});

test("a run with a case that failed to set up, never reached the swap, or lost its trace is incomplete", () => {
  const empty = { added: [], removed: [], changed: [] };
  const ok = { id: "a", swap: "swapped", victim: empty, strace: { swapSeen: true } };
  assert.deepEqual(incompleteCases([ok], { strace: true }), []);
  assert.deepEqual(incompleteCases([{ ...ok, swap: "refused EBUSY x" }], { strace: false }), [], "a refused swap is a measured answer");
  assert.deepEqual(incompleteCases([{ ...ok, id: "b", setupError: true }], { strace: false }), ["b: setup failed"]);
  assert.deepEqual(incompleteCases([{ ...ok, id: "c", swap: "not reached" }], { strace: false }), ["c: the hook never swapped"]);
  assert.deepEqual(incompleteCases([{ ...ok, id: "d", strace: undefined }], { strace: true }), ["d: no strace log"]);
});

test("a measured row names the case, the platform, git's version and the verdict; the report keeps every case", () => {
  const empty = { added: [], removed: [], changed: [] };
  const r = {
    id: "update-ref-dash-C",
    call: "update-ref -d",
    form: "git -C <main>",
    swapped: "<main>/.git",
    status: 0,
    swap: "swapped",
    victim: { ...empty, removed: ["refs/heads/b1"] },
    moved: ["refs/heads/b1", "refs/heads/b1.lock"],
  };
  const row = formatRow(r, { os: "Linux", git: "git version 2.43.0" });
  assert.equal(
    row,
    "| update-ref -d | git -C <main> | <main>/.git | Linux | git version 2.43.0 | 0 | escaped | removed refs/heads/b1 | refs/heads/b1, refs/heads/b1.lock |",
  );
  const text = formatReport([r], { os: "Linux", git: "git version 2.43.0", node: "v24.0.0" });
  assert.match(text, /^\| call \| form \| swapped folder \| platform \| git \| exit \| verdict \| behind the link \| left in the moved folder \|$/m);
  assert.ok(text.includes(row));
  assert.match(text, /"id": "update-ref-dash-C"/, "the raw results ride along as JSON");
});

test("the probe measures each git call 5.5 lists, held (GIT_DIR) and by path (-C)", () => {
  const calls = new Set(CASES.map((c) => c.call));
  assert.deepEqual([...calls].sort(), ["fetch", "update-ref -d", "worktree add"]);
  for (const call of calls) {
    const forms = CASES.filter((c) => c.call === call).map((c) => c.form);
    assert.ok(forms.some((f) => f.startsWith("held")), `${call}: a held form`);
    assert.ok(forms.some((f) => f.startsWith("git -C")), `${call}: a -C form`);
  }
  assert.equal(new Set(CASES.map((c) => c.id)).size, CASES.length, "ids are unique");
});

test("the probe measures Nexus' two-phase tree add of 5.5e, each phase with the git directory swapped", () => {
  const add = CASES.filter((c) => c.id.startsWith("worktree-add-5.5e-"));
  assert.deepEqual(add.map((c) => c.id).sort(), ["worktree-add-5.5e-checkout", "worktree-add-5.5e-entry"]);
  for (const c of add) {
    assert.equal(c.swapped, "<main>/.git");
    assert.match(c.form, /^held <main>\/\.git.*GIT_DIR=\./);
  }
});

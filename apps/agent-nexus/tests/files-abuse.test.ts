// The file service's abuse cases (docs/contracts/files.md § Abuse cases), one negative test each.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { duplicate, move, newFile, newFolder, rename, trash } from "../src/files/ops.js";
import { checkName, isSecretName, openRoot, resolveIn, segments } from "../src/files/paths.js";
import { list, read, stat } from "../src/files/read.js";
import { search } from "../src/files/search.js";
import { expectRefused, snap, tmp, world } from "./files-helpers.js";

const posixOnly = { skip: process.platform === "win32" ? "symlinks need a privilege on Windows" : false };

test("A1: a link out of the checkout is refused for reads, as a source and as a target", posixOnly, () => {
  const w = world();
  const outside = tmp("asw-outside-");
  fs.writeFileSync(path.join(outside, "secret.txt"), "out\n");
  fs.symlinkSync(outside, path.join(w.root, "out"));
  fs.symlinkSync(path.join(outside, "secret.txt"), path.join(w.root, "out.txt"));
  const before = snap(outside);
  expectRefused(() => list(w.root, "out"), "outside");
  expectRefused(() => read(w.root, "out/secret.txt"), "outside");
  expectRefused(() => read(w.root, "out.txt"), "outside");
  expectRefused(() => stat(w.root, "out.txt"), "outside");
  expectRefused(() => newFile(w.deps, w.root, "out/new.txt"), "outside");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "out"), "outside");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "out.txt" }], w.root, "dest"), "outside");
  expectRefused(() => trash(w.deps, [{ root: w.root, path: "out" }]), "outside");
  expectRefused(() => rename(w.deps, w.root, "out/secret.txt", "x.txt"), "outside");
  assert.deepEqual(snap(outside), before, "nothing outside changed");
  // Listed, never followed.
  const e = list(w.root, "").entries.find((x) => x.name === "out")!;
  assert.deepEqual(e.link, { inside: false, target: null, to: "dir" });
  // Search does not follow it either.
  assert.equal(search([w.root], "out", { mode: "text", includeIgnored: true }).hits.filter((h) => h.path.startsWith("out/")).length, 0);
});

test("A1: a link inside the checkout that points inside it is fine", posixOnly, () => {
  const w = world();
  fs.symlinkSync(path.join(w.root, "src"), path.join(w.root, "src-link"));
  assert.ok(list(w.root, "src-link").entries.some((e) => e.name === "b.ts"));
  assert.equal(read(w.root, "src-link/b.ts").content, "export const b = 1;\n");
});

test("A2: '..', absolute, drive, UNC and NUL paths are refused", () => {
  const w = world();
  for (const p of ["../x", "src/../../x", "/etc/hosts", "C:\\x", "C:x", "\\\\server\\share", "a\0b", "src//b.ts", "./a.txt"]) {
    expectRefused(() => segments(p), "bad-path");
    expectRefused(() => read(w.root, p), "bad-path");
  }
  expectRefused(() => newFile(w.deps, w.root, "../escape.txt"), "bad-path");
  assert.ok(!fs.existsSync(path.join(w.base, "escape.txt")));
  expectRefused(() => openRoot("relative/dir"), "bad-root");
  expectRefused(() => openRoot(path.join(w.root, "nope")), "bad-root");
});

test("A3: .git, in any case, is refused for reads and writes, never listed", () => {
  const w = world();
  fs.mkdirSync(path.join(w.root, ".git"));
  fs.writeFileSync(path.join(w.root, ".git", "config"), "[core]\n");
  for (const p of [".git", ".git/config", ".GIT/config", "src/.git"]) expectRefused(() => resolveIn(w.root, p), "git-dir");
  expectRefused(() => read(w.root, ".git/config"), "git-dir");
  expectRefused(() => newFile(w.deps, w.root, ".git/hooks"), "git-dir");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, ".git"), "git-dir");
  expectRefused(() => rename(w.deps, w.root, "a.txt", ".git"), "bad-name");
  expectRefused(() => openRoot(path.join(w.root, ".git")), "git-dir");
  assert.ok(!list(w.root, "").entries.some((e) => e.name === ".git"));
});

test("A4: another tree's folder (its own .git) is refused, and listed as a checkout", () => {
  const w = world();
  const tree = path.join(w.root, ".worktrees", "t1");
  fs.mkdirSync(tree, { recursive: true });
  fs.writeFileSync(path.join(tree, ".git"), "gitdir: ../../.git/worktrees/t1\n");
  fs.writeFileSync(path.join(tree, "x.ts"), "x\n");
  expectRefused(() => list(w.root, ".worktrees/t1"), "other-checkout");
  expectRefused(() => read(w.root, ".worktrees/t1/x.ts"), "other-checkout");
  expectRefused(() => newFile(w.deps, w.root, ".worktrees/t1/y.ts"), "other-checkout");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, ".worktrees/t1"), "other-checkout");
  expectRefused(() => trash(w.deps, [{ root: w.root, path: ".worktrees/t1" }]), "other-checkout");
  assert.equal(list(w.root, ".worktrees").entries[0].checkout, true);
  assert.equal(search([w.root], "x", { mode: "text", includeIgnored: true }).hits.some((h) => h.path.includes("t1")), false);
});

test("A5: the checkout root itself is never a source or target", () => {
  const w = world();
  expectRefused(() => trash(w.deps, [{ root: w.root, path: "" }]), "root");
  expectRefused(() => rename(w.deps, w.root, ".", "x"), "root");
  expectRefused(() => duplicate(w.deps, w.root, ""), "root");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "" }], w.root, "dest"), "root");
  assert.ok(fs.existsSync(w.root));
});

test("A6: an existing target is never overwritten (also by case on a case-folding volume)", () => {
  const w = world();
  fs.writeFileSync(path.join(w.root, "dest", "a.txt"), "other\n");
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "dest"), "exists");
  expectRefused(() => rename(w.deps, w.root, "src/b.ts", "lib"), "exists");
  expectRefused(() => newFile(w.deps, w.root, "a.txt"), "exists");
  expectRefused(() => newFolder(w.deps, w.root, "src"), "exists");
  expectRefused(() => duplicate(w.deps, w.root, "a.txt", { to: "src/b.ts" }), "exists");
  if (process.platform === "darwin" || process.platform === "win32") expectRefused(() => newFile(w.deps, w.root, "A.TXT"), "exists");
  assert.equal(fs.readFileSync(path.join(w.root, "dest", "a.txt"), "utf8"), "other\n");
});

test("A7: names with control characters, quotes, Windows-reserved words or separators are refused everywhere", () => {
  const w = world();
  for (const n of ["", ".", "..", "a\nb", "tab\there", 'say"hi"', "a<b", "a>b", "a:b", "a|b", "a?b", "a*b", "a/b", "a\\b", "trail.", "trail ", "CON", "nul.txt", "Com1", "LPT9.log", "com¹", ".git", ".GIT", "x".repeat(256)]) {
    expectRefused(() => checkName(n), "bad-name");
  }
  expectRefused(() => newFile(w.deps, w.root, "src/aux.ts"), "bad-name");
  expectRefused(() => rename(w.deps, w.root, "a.txt", "bad\u0007name"), "bad-name");
  for (const ok of ["a.txt", ".env.local", "über.md", "con-tent", "x".repeat(255)]) checkName(ok);
});

test("A8: a name taken between the check and the write fails the write, never overwrites", () => {
  const w = world();
  const target = path.join(w.root, "dest", "a.txt");
  w.deps.at = (p) => {
    if (p === "step0:saved") fs.writeFileSync(target, "raced\n");
  };
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "dest"), "exists");
  assert.equal(fs.readFileSync(target, "utf8"), "raced\n");
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "alpha\n");
  // A folder target that fills after its placeholder is made: the kernel refuses the rename.
  const w2 = world();
  w2.deps.at = (p) => {
    // POSIX: dest/lib is this move's placeholder; Windows: no placeholder, the racer makes the folder.
    if (p === "step0:reserved") {
      fs.mkdirSync(path.join(w2.root, "dest", "lib"), { recursive: true });
      fs.writeFileSync(path.join(w2.root, "dest", "lib", "raced.txt"), "x");
    }
  };
  expectRefused(() => move(w2.deps, [{ root: w2.root, path: "src/lib" }], w2.root, "dest"), "exists");
  assert.ok(fs.existsSync(path.join(w2.root, "src", "lib", "c.ts")));
  assert.equal(fs.readFileSync(path.join(w2.root, "dest", "lib", "raced.txt"), "utf8"), "x");
});

test("A9: a parent folder swapped for a link mid-move puts the item back and refuses", posixOnly, () => {
  const w = world();
  const outside = tmp("asw-swap-");
  w.deps.at = (p) => {
    if (p === "step0:saved") {
      // dest becomes a link out of the root between the check and the rename.
      fs.renameSync(path.join(w.root, "dest"), path.join(w.base, "dest-was"));
      fs.symlinkSync(outside, path.join(w.root, "dest"));
    }
  };
  expectRefused(() => move(w.deps, [{ root: w.root, path: "a.txt" }], w.root, "dest"), "outside");
  assert.equal(fs.readFileSync(path.join(w.root, "a.txt"), "utf8"), "alpha\n", "moved back");
  assert.deepEqual(fs.readdirSync(outside), [], "nothing stays outside");
});

test("A10: secret files: read gives no content, search neither scans nor returns them", () => {
  const w = world();
  const env = [".", "env"].join("");
  fs.writeFileSync(path.join(w.root, env), "API_KEY=abc123\n");
  fs.writeFileSync(path.join(w.root, `${env}.production`), "API_KEY=abc123\n");
  fs.writeFileSync(path.join(w.root, `${env}.example`), "API_KEY=\n");
  fs.writeFileSync(path.join(w.root, "server.pem"), "-----BEGIN PRIVATE KEY-----\n");
  const r = read(w.root, env);
  assert.equal(r.secret, true);
  assert.equal(r.content, null);
  assert.equal(read(w.root, "server.pem").content, null);
  assert.equal(read(w.root, `${env}.example`).secret, false);
  assert.equal(list(w.root, "").entries.find((e) => e.name === env)?.secret, true);
  const s = search([w.root], "API_KEY", { includeIgnored: true });
  assert.deepEqual(s.hits.map((h) => h.path), [`${env}.example`]);
  assert.equal(s.skipped.secret, 3);
  const n = search([w.root], "env", { mode: "name", includeIgnored: true });
  assert.deepEqual(n.hits.map((h) => h.path), [`${env}.example`]);
  assert.ok(isSecretName("id_ed25519") && isSecretName("store.p12") && !isSecretName("key.ts"));
});

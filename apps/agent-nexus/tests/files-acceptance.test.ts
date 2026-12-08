// road-to-a-project-tree-that-keeps-its-references: acceptance criteria AC1 (no account, no session) and
// AC6 (a link out, .git and another checkout are refused as targets), through the built CLI and the ops API.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { duplicate, move, newFile, newFolder, rename, trash, writeFiles } from "../src/files/ops.js";
import { expectRefused, gitRepo, snap, tmp, world } from "./files-helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, "../..");
const CLI = path.join(APP, "dist", "index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };
const posixOnly = { skip: process.platform === "win32" ? "symlinks need a privilege on Windows" : false };

function cliWorld() {
  const base = tmp("asw-files-acc-");
  const home = path.join(base, "home");
  const root = path.join(base, "repo");
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(root, "src"), { recursive: true });
  fs.mkdirSync(path.join(root, "dest"));
  fs.writeFileSync(path.join(root, "a.txt"), "alpha\n");
  fs.writeFileSync(path.join(root, "src", "b.ts"), "export const b = 1;\nimport { c } from \"./c\";\n");
  fs.writeFileSync(path.join(root, "src", "c.ts"), "export const c = 2;\n");
  const g = gitRepo(root);
  g("add", ".");
  g("commit", "-qm", "init");
  // An empty HOME: no account, no session store, nothing signed in.
  const run = (args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, "files", ...args], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, XDG_DATA_HOME: path.join(home, "xdg") } });
    let json: any = null;
    try {
      json = JSON.parse(r.stdout);
    } catch {
      /* plain output */
    }
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, json };
  };
  return { base, home, root, run };
}

test("AC1: tree, stat, read, search, usages, new-file, rename, move, delete and undo all work with an empty home (no account, no session)", gate, () => {
  const f = cliWorld();
  assert.deepEqual(fs.readdirSync(f.home), [], "no account or session store exists before");
  const ok = (args: string[]) => {
    const r = f.run([...args, "--json"]);
    assert.equal(r.status, 0, `${args.join(" ")}: ${r.stderr}${r.stdout}`);
    return r.json;
  };
  assert.deepEqual(ok(["list", "--root", f.root]).entries.map((e: { name: string }) => e.name), ["dest", "src", "a.txt"]);
  assert.equal(ok(["stat", "--root", f.root, "--path", "a.txt"]).kind, "file");
  assert.equal(ok(["read", "--root", f.root, "--path", "a.txt"]).content, "alpha\n");
  assert.equal(ok(["search", "--root", f.root, "--query", "alpha"]).hits[0].path, "a.txt");
  assert.ok(ok(["usages", "--root", f.root, "--path", "src/c.ts"]), "usages answers");
  const nf = ok(["new-file", "--root", f.root, "--path", "dest/new.txt"]);
  assert.equal(nf.ok, true);
  assert.ok(fs.existsSync(path.join(f.root, "dest", "new.txt")));
  assert.equal(ok(["undo", "--entry", nf.entry]).ok, true);
  assert.ok(!fs.existsSync(path.join(f.root, "dest", "new.txt")));
  assert.equal(ok(["rename", "--root", f.root, "--path", "a.txt", "--name", "z.txt"]).ok, true);
  assert.ok(fs.existsSync(path.join(f.root, "z.txt")));
  const mv = ok(["move", "--root", f.root, "--path", "z.txt", "--to", "dest"]);
  assert.equal(mv.ok, true);
  assert.ok(fs.existsSync(path.join(f.root, "dest", "z.txt")));
  assert.equal(ok(["undo", "--entry", mv.entry]).ok, true);
  const d = ok(["delete", "--root", f.root, "--path", "z.txt"]);
  assert.equal(d.ok, true);
  assert.ok(!fs.existsSync(path.join(f.root, "z.txt")));
  assert.equal(ok(["undo", "--entry", d.entry]).ok, true);
  assert.equal(fs.readFileSync(path.join(f.root, "z.txt"), "utf8"), "alpha\n");
  // Nothing wrote an account or a session next to the files work.
  assert.ok(!fs.existsSync(path.join(f.home, "accounts")) && !fs.existsSync(path.join(f.home, "sessions")));
});

test("AC6 (CLI): a link out, .git and another checkout are refused as targets of new-file, move and duplicate; nothing changes", { ...gate, ...posixOnly }, () => {
  const f = cliWorld();
  const outside = tmp("asw-files-acc-out-");
  fs.symlinkSync(outside, path.join(f.root, "out"));
  const other = path.join(f.root, ".worktrees", "t1");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, ".git"), "gitdir: ../../.git/worktrees/t1\n");
  const before = [snap(f.root), snap(outside)];
  const cases: [string[], string][] = [
    [["new-file", "--path", "out/x.txt"], "outside"],
    [["move", "--path", "a.txt", "--to", "out"], "outside"],
    [["duplicate", "--path", "a.txt", "--to", "out/copy.txt"], "outside"],
    [["new-file", "--path", ".git/x"], "git-dir"],
    [["move", "--path", "a.txt", "--to", ".git"], "git-dir"],
    [["duplicate", "--path", "a.txt", "--to", ".git/copy"], "git-dir"],
    [["new-folder", "--path", ".git/hooks2"], "git-dir"],
    [["new-file", "--path", ".worktrees/t1/x.txt"], "other-checkout"],
    [["move", "--path", "a.txt", "--to", ".worktrees/t1"], "other-checkout"],
    [["duplicate", "--path", "a.txt", "--to", ".worktrees/t1/copy.txt"], "other-checkout"],
    [["delete", "--path", ".worktrees/t1"], "other-checkout"],
    [["rename", "--path", ".worktrees/t1", "--name", "t2"], "other-checkout"],
    [["delete", "--path", ""], "root"],
    [["rename", "--path", "", "--name", "x"], "root"],
  ];
  for (const [args, code] of cases) {
    const r = f.run([args[0], "--root", f.root, ...args.slice(1), "--json"]);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.equal(r.json.error, code, args.join(" "));
  }
  assert.deepEqual([snap(f.root), snap(outside)], before, "every refusal left both trees as they were");
});

test("AC6 (ops API): writes, folders and copies into a link out, .git or another checkout are refused", posixOnly, () => {
  const w = world();
  const outside = tmp("asw-files-acc-out-");
  fs.symlinkSync(outside, path.join(w.root, "out"));
  fs.mkdirSync(path.join(w.root, ".git"));
  const other = path.join(w.root, ".worktrees", "t1");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, ".git"), "gitdir: x\n");
  const before = [snap(w.root), snap(outside)];
  for (const [dir, code] of [["out", "outside"], [".git", "git-dir"], [".worktrees/t1", "other-checkout"]] as const) {
    expectRefused(() => newFolder(w.deps, w.root, `${dir}/f`), code);
    expectRefused(() => newFile(w.deps, w.root, `${dir}/f.txt`), code);
    expectRefused(() => duplicate(w.deps, w.root, "a.txt", { to: `${dir}/f.txt` }), code);
    expectRefused(() => move(w.deps, [{ root: w.root, path: "src" }], w.root, dir), code);
    expectRefused(() => writeFiles(w.deps, [{ root: w.root, path: `${dir}/f.txt`, content: Buffer.from("x"), expect: "none" }]), code);
  }
  expectRefused(() => trash(w.deps, [{ root: w.root, path: ".worktrees/t1" }]), "other-checkout");
  expectRefused(() => rename(w.deps, w.root, ".worktrees/t1", "t2"), "other-checkout");
  assert.deepEqual([snap(w.root), snap(outside)], before);
});

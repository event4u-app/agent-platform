// Roadmap 1.5: one Git repository per vault, none at the home root, modes per D4.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { CLI, json, run, tempHome, vaultDir } from "./helpers.js";

function objects(repo: string): string {
  const r = spawnSync("git", ["-C", repo, "cat-file", "--batch-all-objects", "--batch"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

test("vault add and list; each vault is its own repository; the home has none", (t) => {
  const home = tempHome(t);
  assert.equal(run(home, ["init"]).status, 0);
  assert.equal(run(home, ["vault", "add", "work"]).status, 0);
  assert.equal(run(home, ["vault", "add", "work"]).status, 2, "a second add of one name is refused");
  const listed = json(run(home, ["vault", "list", "--json"]));
  assert.equal(listed.contract, 1);
  assert.deepEqual(listed.vaults.map((v: any) => v.name), ["personal", "work"]);
  for (const v of ["personal", "work"]) {
    assert.ok(fs.statSync(path.join(vaultDir(home, v), ".git")).isDirectory());
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(vaultDir(home, v), "vault.json"), "utf8")), { schema: 1, name: v, team: false });
  }
  assert.equal(fs.existsSync(path.join(home, ".git")), false);
});

test("an entry made and dropped in one vault is in no Git object of another", (t) => {
  const home = tempHome(t);
  run(home, ["vault", "add", "work"]);
  const marker = "only-in-personal-7f3a9c";
  const a = json(run(home, ["add", "--kind", "note", "--title", marker, "--body", marker, "--json"]));
  assert.equal(run(home, ["drop", a.id]).status, 0);
  fs.rmSync(path.join(vaultDir(home), "items", `${a.id}.md`));
  const other = objects(vaultDir(home, "work"));
  assert.ok(!other.includes(marker));
  assert.equal(other, "", "the other vault holds no object at all");
  assert.equal(fs.existsSync(path.join(home, ".git")), false);
});

test("a copy between vaults is refused until publish (7.2)", (t) => {
  const home = tempHome(t);
  run(home, ["vault", "add", "work"]);
  const a = json(run(home, ["add", "--kind", "note", "--title", "x", "--json"]));
  const r = run(home, ["copy", a.id, "--to", "work"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /copies between vaults come with publish \(roadmap 7\.2\)/);
  assert.deepEqual(fs.readdirSync(path.join(vaultDir(home, "work"), "items")), []);
});

test("an unknown vault is not created by a write", (t) => {
  const home = tempHome(t);
  const r = run(home, ["add", "--kind", "note", "--title", "x", "--vault", "nope"]);
  assert.equal(r.status, 1);
  assert.equal(fs.existsSync(vaultDir(home, "nope")), false);
});

test("folders 0700 and files 0600 on POSIX, whatever the umask", (t) => {
  if (process.platform === "win32") {
    t.diagnostic("Windows: no mode claims (D4), branch skipped on purpose");
    assert.equal(process.platform, "win32");
    return;
  }
  const home = tempHome(t);
  // umask 000: the CLI must set the modes itself, not rely on the umask.
  const r = spawnSync("sh", ["-c", 'umask 000; exec "$0" "$@"', process.execPath, CLI, "add", "--kind", "note", "--title", "modes", "--json"], {
    env: { ...process.env, EVENT4U_SPACE_HOME: home },
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr);
  const a = JSON.parse(r.stdout);
  const check = (p: string) => {
    const st = fs.statSync(p);
    const mode = st.mode & 0o777;
    if (st.isDirectory()) assert.equal(mode, 0o700, `${p}: ${mode.toString(8)}`);
    else assert.equal(mode, 0o600, `${p}: ${mode.toString(8)}`);
  };
  const walk = (p: string): void => {
    check(p);
    if (fs.statSync(p).isDirectory()) for (const e of fs.readdirSync(p)) walk(path.join(p, e));
  };
  walk(home);
  check(path.join(vaultDir(home), "items", `${a.id}.md`));
});

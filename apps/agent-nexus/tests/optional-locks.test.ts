// environment-repository 5.5f: git takes and renames its lock files by their full path, so every lock a call takes is a
// window for a git directory swapped for a link. A read that refreshes the index (`git status`, `git diff`) takes the
// index lock only as an optional cache write; with GIT_OPTIONAL_LOCKS=0 it takes none. These readers must leave a stale
// index as it is, which is what a call with no lock looks like from outside.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { gitStatus } from "../src/approvals-record.js";
import { changesIn } from "../src/commands/changes.js";
import { realGit } from "../src/resume.js";

const git = (cwd: string, ...a: string[]) => {
  const r = spawnSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};

/** A repository whose index records an older mtime for `f` than the file has: a refreshing read would rewrite the index. */
function staleRepo(): { dir: string; index: string } {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-optlocks-")));
  git(dir, "init", "-q");
  fs.writeFileSync(path.join(dir, "f"), "same\n");
  git(dir, "add", "f");
  git(dir, "commit", "-q", "-m", "one");
  const later = new Date(Date.now() + 120_000);
  fs.utimesSync(path.join(dir, "f"), later, later);
  return { dir, index: path.join(dir, ".git", "index") };
}

const fingerprint = (file: string) => {
  const st = fs.statSync(file, { bigint: true });
  return `${st.ino}:${st.mtimeNs}:${fs.readFileSync(file).toString("base64")}`;
};

test("5.5f: a plain git status rewrites a stale index (the cache write the readers below must not make)", (t) => {
  const { dir, index } = staleRepo();
  const before = fingerprint(index);
  spawnSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "1" } });
  if (fingerprint(index) === before) return t.skip("this git does not refresh the index on status; the readers below prove nothing here");
});

test("5.5f: resume's dirty probe, the approvals status reader and changesIn take no index lock", async () => {
  const { dir, index } = staleRepo();
  const before = fingerprint(index);
  assert.equal(realGit.dirty(dir), false);
  assert.equal(fingerprint(index), before, "resume's dirty probe rewrote the index");
  const read = await new Promise<{ top: string; out: string } | null>((done) => gitStatus(dir, done));
  assert.ok(read);
  assert.equal(fingerprint(index), before, "the approvals status reader rewrote the index");
  assert.deepEqual(changesIn(dir), []);
  assert.equal(fingerprint(index), before, "changesIn rewrote the index");
});

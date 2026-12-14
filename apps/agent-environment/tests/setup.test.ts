// setup and setup --undo (environment-repository roadmap 2.1, 2.2): members are cloned from
// bare repositories this test builds in temp folders (file:// URLs); nothing touches the
// network or the person's Git config.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import * as path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { MANIFEST_FILE } from "../src/manifest.js";
import { firstLine, maskCredentials } from "../src/git.js";
import { setup, setupText, undoSetup, undoText } from "../src/setup.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { json, lf, run, tempDir } from "./helpers.js";

type T = { after: (fn: () => void) => void; skip: (msg?: string) => void };

interface Box {
  readonly root: string;
  readonly home: string;
  readonly env: Record<string, string>;
}

function box(t: T): Box {
  const root = tempDir(t, "setup-");
  const home = path.join(root, "home");
  const gitconfig = path.join(root, "gitconfig");
  fs.writeFileSync(gitconfig, "[init]\n\tdefaultBranch = main\n");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith("GIT_") && k !== "HOME" && k !== "USERPROFILE") env[k] = v;
  Object.assign(env, { HOME: root, USERPROFILE: root, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: gitconfig, EVENT4U_ENVIRONMENT_HOME: home });
  return { root, home, env };
}

function git(b: Box, cwd: string, ...args: string[]): string {
  const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, env: b.env, encoding: "utf8", input: "" });
  assert.equal(r.status, 0, `git ${args.join(" ")} in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
}

interface Remote {
  readonly url: string;
  readonly work: string;
}

/** A bare repository with one commit on main and one more on dev; `ignore` adds a .gitignore for *.local. */
function remote(b: Box, name: string, ignore = false): Remote {
  const work = path.join(b.root, "work", name);
  fs.mkdirSync(work, { recursive: true });
  git(b, work, "init", "-q", "-b", "main");
  fs.writeFileSync(path.join(work, "README"), `${name}\n`);
  if (ignore) fs.writeFileSync(path.join(work, ".gitignore"), "*.local\n");
  git(b, work, "add", ".");
  git(b, work, "commit", "-q", "-m", "first");
  git(b, work, "checkout", "-q", "-b", "dev");
  fs.writeFileSync(path.join(work, "DEV"), "dev\n");
  git(b, work, "add", ".");
  git(b, work, "commit", "-q", "-m", "dev");
  git(b, work, "checkout", "-q", "main");
  const bare = path.join(b.root, "remotes", `${name}.git`);
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  git(b, b.root, "clone", "-q", "--bare", "--", work, bare);
  git(b, work, "remote", "add", "origin", bare);
  return { url: pathToFileURL(bare).href, work };
}

/** A new commit on the remote's main. */
function pushCommit(b: Box, r: Remote): string {
  fs.writeFileSync(path.join(r.work, "NEW"), "new\n");
  git(b, r.work, "add", ".");
  git(b, r.work, "commit", "-q", "-m", "new");
  git(b, r.work, "push", "-q", "origin", "main");
  return git(b, r.work, "rev-parse", "HEAD");
}

/** An environment repository (itself a Git repository) whose file lists `members` (YAML lines below `members:`). */
function envRepo(b: Box, members: string, name = "shop"): string {
  const dir = path.join(b.root, `${name}-environment`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), `schema: 1\nname: ${name}\nproject:\n  members:\n${members}`);
  git(b, dir, "init", "-q", "-b", "main");
  return fs.realpathSync.native(dir);
}

const member = (name: string, p: string, url?: string, extra = ""): string => `    ${name}:\n      path: ${p}\n${url ? `      remote: "${url}"\n` : ""}${extra}`;

const byName = <R extends { name: string }>(list: readonly R[]): Record<string, R> => Object.fromEntries(list.map((m) => [m.name, m]));

function recordFile(b: Box, repo: string, name = "shop"): string {
  const id = createHash("sha256").update(repo).digest("hex").slice(0, 12);
  return path.join(fs.realpathSync.native(b.home), "setups", `${name}-${id}.json`);
}

const read = (f: string): string => lf(fs.readFileSync(f, "utf8"));

test("2.1: missing members are cloned at their path, a nested one included, on the named branch", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const web = remote(b, "web");
  const repo = envRepo(b, member("api", "group/api", api.url, "      branch: dev\n") + member("web", "web", web.url));
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.ok, true);
  const m = byName(r.members);
  assert.equal(m.api?.result, "cloned");
  assert.equal(m.web?.result, "cloned");
  assert.equal(m.api?.dir, path.join(repo, "group", "api"));
  assert.equal(git(b, path.join(repo, "group", "api"), "rev-parse", "--abbrev-ref", "HEAD"), "dev");
  assert.ok(fs.existsSync(path.join(repo, "group", "api", "DEV")));
  assert.equal(git(b, path.join(repo, "web"), "rev-parse", "--abbrev-ref", "HEAD"), "main");
  assert.equal(r.repository, repo);
  assert.equal(r.name, "shop");
  const text = setupText(r);
  assert.match(text, /api\s+group\/api\s+cloned/);
  assert.ok(/^[\x20-\x7e\n]*$/.test(text), "ASCII only");
});

test("2.1: an optional member is skipped unless named with `with`; an unknown name is a usage error", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const docs = remote(b, "docs");
  const repo = envRepo(b, member("api", "api", api.url) + member("docs", "docs", docs.url, "      optional: true\n"));
  const first = byName(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members);
  assert.equal(first.docs?.result, "skipped");
  assert.match(first.docs?.reason ?? "", /optional; setup --with docs clones it/);
  assert.equal(fs.existsSync(path.join(repo, "docs")), false);
  const second = byName(setup({ env: b.env, start: repo, with: ["docs"], guard: guardWrite }).members);
  assert.equal(second.docs?.result, "cloned");
  assert.throws(() => setup({ env: b.env, start: repo, with: ["nope"], guard: guardWrite }), (e: { exit?: number; message: string }) => e.exit === 2 && /nope/.test(e.message) && /api/.test(e.message) && /docs/.test(e.message));
});

test("2.1: no environment repository above is not found (exit 1)", (t) => {
  const b = box(t);
  const plain = path.join(b.root, "plain");
  fs.mkdirSync(plain);
  assert.throws(() => setup({ env: b.env, start: plain, with: [], guard: guardWrite }), (e: { exit?: number; message: string }) => e.exit === 1 && /no environment repository/.test(e.message));
});

test("2.1: a member without a remote is skipped; a folder without .git and a file are never touched", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("local", "local") + member("plain", "plain", remote(b, "plain").url) + member("file", "file", remote(b, "file").url));
  fs.mkdirSync(path.join(repo, "plain"));
  fs.writeFileSync(path.join(repo, "plain", "keep"), "mine\n");
  fs.writeFileSync(path.join(repo, "file"), "a file\n");
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const m = byName(r.members);
  assert.deepEqual([m.local?.result, m.local?.reason], ["skipped", "no remote"]);
  assert.equal(m.plain?.result, "skipped");
  assert.match(m.plain?.reason ?? "", /no \.git/);
  assert.equal(m.file?.result, "skipped");
  assert.match(m.file?.reason ?? "", /file/);
  assert.deepEqual(fs.readdirSync(path.join(repo, "plain")), ["keep"]);
  assert.equal(read(path.join(repo, "file")), "a file\n");
  assert.equal(r.record, null, "nothing cloned, nothing recorded");
  assert.equal(r.pinned, true, "the first setup registers the repository (roadmap 5.5a)");
  assert.deepEqual(fs.readdirSync(b.home), ["roots"], "the home holds only the pin");
});

test("2.1: a member outside the repository is skipped and nothing is created outside", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("lib", "../outside-lib", remote(b, "lib").url));
  const m = byName(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members);
  assert.equal(m.lib?.result, "skipped");
  assert.match(m.lib?.reason ?? "", /outside the environment repository/);
  assert.equal(fs.existsSync(path.join(b.root, "outside-lib")), false);
});

test("2.1: a member reached through a symlink out of the repository is skipped and the target untouched", (t) => {
  const b = box(t);
  const elsewhere = path.join(b.root, "elsewhere");
  fs.mkdirSync(elsewhere);
  const repo = envRepo(b, member("api", "link/api", remote(b, "api").url));
  try {
    fs.symlinkSync(elsewhere, path.join(repo, "link"), "dir");
  } catch {
    t.skip("symlinks need a privilege here (Windows without developer mode)");
    return;
  }
  const m = byName(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members);
  assert.equal(m.api?.result, "skipped");
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

test("2.1: a present clean member is fetched: the new commit is in origin, HEAD and the tree unchanged; a second run clones nothing", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  assert.equal(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0]?.result, "cloned");
  const dir = path.join(repo, "api");
  const head = git(b, dir, "rev-parse", "HEAD");
  const newer = pushCommit(b, api);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.deepEqual([r.members[0]?.result, r.members[0]?.reason], ["fetched", null]);
  assert.equal(git(b, dir, "rev-parse", "origin/main"), newer);
  assert.equal(git(b, dir, "rev-parse", "HEAD"), head);
  assert.equal(fs.existsSync(path.join(dir, "NEW")), false);
  assert.equal(git(b, dir, "status", "--porcelain"), "");
});

test("2.1: a dirty member is skipped and untouched: no fetch, file content and HEAD identical", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const dir = path.join(repo, "api");
  fs.writeFileSync(path.join(dir, "README"), "my change\n");
  const head = git(b, dir, "rev-parse", "HEAD");
  const origin = git(b, dir, "rev-parse", "origin/main");
  pushCommit(b, api);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.members[0]?.result, "skipped");
  assert.match(r.members[0]?.reason ?? "", /dirty/);
  assert.equal(read(path.join(dir, "README")), "my change\n");
  assert.equal(git(b, dir, "rev-parse", "HEAD"), head);
  assert.equal(git(b, dir, "rev-parse", "origin/main"), origin, "no fetch");
});

test("2.1: an empty .git folder in a member is never mistaken for the environment repository itself", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url));
  fs.mkdirSync(path.join(repo, "api", ".git"), { recursive: true });
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.members[0]?.result, "skipped");
  assert.deepEqual(fs.readdirSync(path.join(repo, "api", ".git")), []);
});

test("2.1: a clone that fails is reported with Git's message and leaves no folder behind", (t) => {
  const b = box(t);
  const gone = pathToFileURL(path.join(b.root, "remotes", "gone.git")).href;
  const repo = envRepo(b, member("api", "group/api", gone));
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.ok, false);
  assert.equal(r.members[0]?.result, "failed");
  assert.ok((r.members[0]?.reason ?? "").length > 0);
  assert.equal(fs.existsSync(path.join(repo, "group", "api")), false);
  assert.equal(fs.existsSync(path.join(repo, "group")), false);
});

test("2.1: setup started deep inside a member works", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const web = remote(b, "web");
  const repo = envRepo(b, member("api", "api", api.url) + member("web", "web", web.url));
  git(b, repo, "clone", "-q", "--", api.url, path.join(repo, "api"));
  const deep = path.join(repo, "api", "deep", "er");
  fs.mkdirSync(deep, { recursive: true });
  const r = setup({ env: b.env, start: deep, with: [], guard: guardWrite });
  assert.equal(r.repository, repo);
  assert.equal(byName(r.members).web?.result, "cloned");
});

test("2.1: git missing from PATH is a clear error (exit 1)", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url));
  const env = { ...b.env, PATH: path.join(b.root, "no-bin"), Path: path.join(b.root, "no-bin") };
  assert.throws(() => setup({ env, start: repo, with: [], guard: guardWrite }), (e: { exit?: number; message: string }) => e.exit === 1 && /git is not installed or not on PATH/.test(e.message));
});

test("2.2: the record names exactly the cloned members, in the home, and merges across runs", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const docs = remote(b, "docs");
  const repo = envRepo(b, member("api", "api", api.url, "      branch: dev\n") + member("docs", "docs", docs.url, "      optional: true\n") + member("own", "own", remote(b, "own").url));
  git(b, repo, "clone", "-q", "--", remote(b, "own2").url, path.join(repo, "own"));
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const file = recordFile(b, repo);
  assert.equal(r.record, file);
  const rec = JSON.parse(read(file));
  assert.equal(rec.schema, 1);
  assert.equal(rec.repository, repo);
  assert.equal(rec.name, path.basename(file, ".json"));
  assert.deepEqual(rec.cloned.map((c: { member: string }) => c.member), ["api"]);
  assert.deepEqual({ ...rec.cloned[0], at: "x", identity: "i" }, { member: "api", path: "api", dir: path.join(repo, "api"), remote: api.url, branch: "dev", at: "x", identity: "i", created: [] });
  assert.match(rec.cloned[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  const st = fs.statSync(path.join(repo, "api", ".git"), { bigint: true });
  assert.deepEqual(rec.cloned[0].identity, { dev: String(st.dev), ino: String(st.ino) });
  setup({ env: b.env, start: repo, with: ["docs"], guard: guardWrite });
  assert.deepEqual(JSON.parse(read(file)).cloned.map((c: { member: string }) => c.member).sort(), ["api", "docs"]);
  const again = setup({ env: b.env, start: repo, with: ["docs"], guard: guardWrite });
  assert.ok(again.members.every((m) => m.result !== "cloned"), "idempotent");
  assert.equal(again.record, file);
});

test("2.2: undo removes a clean cloned member and keeps every member with something of the person's in it", (t) => {
  const b = box(t);
  const names = ["clean", "dirty", "ignored", "local", "stash", "pre"];
  const remotes = Object.fromEntries(names.map((n) => [n, remote(b, n, n === "ignored")]));
  const repo = envRepo(b, names.map((n) => member(n, n === "clean" ? `group/${n}` : n, remotes[n]?.url)).join(""));
  git(b, repo, "clone", "-q", "--", remotes.pre?.url as string, path.join(repo, "pre"));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const at = (n: string): string => path.join(repo, n);
  fs.writeFileSync(path.join(at("dirty"), "README"), "changed\n");
  fs.writeFileSync(path.join(at("ignored"), "x.local"), "secret of mine\n");
  fs.writeFileSync(path.join(at("local"), "MINE"), "mine\n");
  git(b, at("local"), "add", ".");
  git(b, at("local"), "commit", "-q", "-m", "mine");
  fs.writeFileSync(path.join(at("stash"), "README"), "stashed\n");
  git(b, at("stash"), "stash", "-q");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed.map((x) => x.name), ["clean"]);
  assert.equal(fs.existsSync(path.join(repo, "group", "clean")), false);
  const kept = Object.fromEntries(u.kept.map((k) => [k.name, k.reason]));
  assert.match(kept.dirty ?? "", /uncommitted, untracked or ignored files/);
  assert.match(kept.ignored ?? "", /uncommitted, untracked or ignored files/);
  assert.match(kept.local ?? "", /commits not on a remote/);
  assert.match(kept.stash ?? "", /a stash/);
  assert.match(kept.pre ?? "", /not cloned by setup/);
  for (const n of ["dirty", "ignored", "local", "stash", "pre"]) assert.ok(fs.existsSync(path.join(at(n), ".git")), n);
  assert.equal(read(path.join(at("ignored"), "x.local")), "secret of mine\n");
  const file = recordFile(b, repo);
  assert.deepEqual(JSON.parse(read(file)).cloned.map((c: { member: string }) => c.member).sort(), ["dirty", "ignored", "local", "stash"]);
  assert.match(undoText(u), /clean .*removed/);
  // Cleaned up, the rest goes; the record with it.
  git(b, at("dirty"), "checkout", "--", "README");
  fs.rmSync(path.join(at("ignored"), "x.local"));
  git(b, at("local"), "reset", "-q", "--hard", "origin/main");
  git(b, at("stash"), "stash", "drop", "-q");
  const second = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(second.removed.map((x) => x.name).sort(), ["dirty", "ignored", "stash"]);
  // The commit reset away is still in the reflog: the member stays.
  assert.match(byName(second.kept).local?.reason ?? "", /commits not on a remote, the reflog included/);
  assert.ok(fs.existsSync(path.join(at("local"), ".git")));
  assert.deepEqual(JSON.parse(read(file)).cloned.map((c: { member: string }) => c.member), ["local"]);
  assert.equal(fs.existsSync(path.join(repo, "group")), false, "the parent folder setup created goes with the member");
  assert.ok(fs.existsSync(path.join(at("pre"), ".git")));
});

test("2.2: undo keeps a member another worktree uses", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  git(b, path.join(repo, "api"), "worktree", "add", "-q", path.join(b.root, "api-wt"), "-b", "topic", "origin/main");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  assert.match(u.kept[0]?.reason ?? "", /other worktrees use it/);
});

test("2.2: undo without a record removes nothing and says so", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url));
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  assert.equal(u.record, null);
  assert.match(u.kept[0]?.reason ?? "", /not cloned by setup/);
  assert.match(undoText(u), /nothing/i);
});

test("2.2: a recorded member replaced by a symlink is kept and its target untouched", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const target = path.join(b.root, "target");
  git(b, b.root, "clone", "-q", "--", api.url, target);
  fs.rmSync(path.join(repo, "api"), { recursive: true, force: true });
  try {
    fs.symlinkSync(target, path.join(repo, "api"), "dir");
  } catch {
    t.skip("symlinks need a privilege here (Windows without developer mode)");
    return;
  }
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  assert.match(u.kept[0]?.reason ?? "", /a symlink/);
  assert.ok(fs.existsSync(path.join(target, ".git")));
  assert.ok(fs.lstatSync(path.join(repo, "api")).isSymbolicLink());
});

test("2.2: a recorded member that is already gone is dropped from the record", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  fs.rmSync(path.join(repo, "api"), { recursive: true, force: true });
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.match(u.kept[0]?.reason ?? "", /already gone/);
  assert.equal(u.record, null);
  assert.equal(fs.existsSync(recordFile(b, repo)), false);
});

test("CLI: setup --json clones and exits 0, setup --undo --json removes it, --undo with --with is a usage error", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "shop-api", api.url));
  const up = run(b.home, ["setup", "--json"], { cwd: repo, env: b.env });
  assert.equal(up.status, 0, up.stderr);
  const out = json(up);
  assert.equal(out.contract, 2);
  assert.deepEqual(out.members.map((m: { name: string; result: string }) => [m.name, m.result]), [["api", "cloned"]]);
  assert.equal(run(b.home, ["setup", "--undo", "--with", "api"], { cwd: repo, env: b.env }).status, 2);
  const undo = run(b.home, ["setup", "--undo", "--json"], { cwd: path.join(repo, "shop-api"), env: b.env });
  assert.equal(undo.status, 0, undo.stderr);
  assert.deepEqual(json(undo).removed.map((m: { name: string }) => m.name), ["api"]);
  assert.equal(fs.existsSync(path.join(repo, "shop-api")), false);
});

test("CLI: a member setup could not clone makes setup exit 1", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "shop-api", pathToFileURL(path.join(b.root, "no-such.git")).href));
  const r = run(b.home, ["setup", "--json"], { cwd: repo, env: b.env });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(json(r).members[0].result, "failed");
});

test("finding 1: a clone that fails never deletes a checkout at its path (two members aliasing through an in-repo symlink)", (t) => {
  const b = box(t);
  // b's remote does not exist, so b's clone really fails (2.2b (f): it used to succeed and be skipped).
  const repo = envRepo(b, member("a", "x/api", remote(b, "a").url) + member("b", "y/api", pathToFileURL(path.join(b.root, "remotes", "gone.git")).href));
  fs.mkdirSync(path.join(repo, "x"));
  try {
    dirLink(path.join(repo, "x"), path.join(repo, "y"));
  } catch {
    t.skip("directory links are not available here");
    return;
  }
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const m = byName(r.members);
  assert.equal(m.a?.result, "cloned");
  assert.equal(m.b?.result, "failed", "b's clone itself fails");
  assert.ok(fs.existsSync(path.join(repo, "x", "api", ".git")), "a's checkout survives b's failure");
  assert.equal(read(path.join(repo, "x", "api", "README")), "a\n");
  assert.deepEqual(fs.readdirSync(path.join(repo, "x")), ["api"], "no clone temp folder left");
});

test("finding 1: a failed clone leaves no temp folder beside the target", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", pathToFileURL(path.join(b.root, "remotes", "gone.git")).href));
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.members[0]?.result, "failed");
  assert.deepEqual(fs.readdirSync(repo).filter((n) => n.includes("agent-env-clone")), []);
});

test("finding 2: undo keeps a checkout that replaced the one setup cloned, and one recorded without an identity", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const web = remote(b, "web");
  const repo = envRepo(b, member("api", "api", api.url) + member("web", "web", web.url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  fs.renameSync(path.join(repo, "api"), path.join(b.root, "moved-api"));
  git(b, b.root, "clone", "-q", "--", api.url, path.join(repo, "api"));
  const file = recordFile(b, repo);
  const rec = JSON.parse(read(file));
  for (const c of rec.cloned) if (c.member === "web") delete c.identity;
  fs.writeFileSync(file, JSON.stringify(rec));
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  const kept = byName(u.kept);
  assert.match(kept.api?.reason ?? "", /not the checkout setup cloned: it was replaced since/);
  assert.match(kept.web?.reason ?? "", /recorded without an identity; check and delete it yourself/);
  assert.ok(fs.existsSync(path.join(repo, "api", ".git")));
  assert.ok(fs.existsSync(path.join(repo, "web", ".git")));
});

test("finding 2: undo keeps a member whose origin was changed since setup", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  git(b, path.join(repo, "api"), "remote", "set-url", "origin", remote(b, "other").url);
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  assert.match(u.kept[0]?.reason ?? "", /replaced since/);
});

test("finding 3: undo keeps edits hidden by assume-unchanged or skip-worktree", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("au", "au", remote(b, "au").url) + member("sw", "sw", remote(b, "sw").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  git(b, path.join(repo, "au"), "update-index", "--assume-unchanged", "README");
  fs.writeFileSync(path.join(repo, "au", "README"), "hidden edit\n");
  git(b, path.join(repo, "sw"), "update-index", "--skip-worktree", "README");
  fs.writeFileSync(path.join(repo, "sw", "README"), "hidden edit\n");
  assert.equal(git(b, path.join(repo, "au"), "status", "--porcelain"), "", "status shows it clean");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  for (const n of ["au", "sw"]) {
    assert.match(byName(u.kept)[n]?.reason ?? "", /assume-unchanged or skip-worktree/);
    assert.equal(read(path.join(repo, n, "README")), "hidden edit\n");
  }
});

test("finding 5: a credential in Git's error output never reaches a reason or the text", (t) => {
  const b = box(t);
  // The file's remote matches origin; an insteadOf rewrite adds the token, so only Git's message carries it.
  const gone = pathToFileURL(path.join(b.root, "gone.git")).href;
  const repo = envRepo(b, member("api", "api", gone));
  git(b, repo, "clone", "-q", "--", remote(b, "api").url, path.join(repo, "api"));
  git(b, path.join(repo, "api"), "remote", "set-url", "origin", gone);
  git(b, path.join(repo, "api"), "config", `url.${gone}?access_token=SECRET.insteadOf`, gone);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.members[0]?.result, "failed");
  assert.ok(!JSON.stringify(r).includes("SECRET"), JSON.stringify(r));
  assert.ok(!setupText(r).includes("SECRET"));
  assert.equal(maskCredentials("fatal: unable to access 'https://user:SECRET@host/x.git/?access_token=SECRET&b=2': nope"), "fatal: unable to access 'https://<masked>@host/x.git/?<masked>': nope");
  assert.equal(firstLine("\n  fatal: ssh://me:SECRET@h/x and https://tok@h/y?SECRET \n"), "fatal: ssh://<masked>@h/x and https://<masked>@h/y?<masked>");
});

test("finding 6: a present member whose origin differs from the file's remote is not fetched", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const other = remote(b, "other");
  const repo = envRepo(b, member("api", "api", api.url));
  git(b, repo, "clone", "-q", "--", other.url, path.join(repo, "api"));
  const before = git(b, path.join(repo, "api"), "rev-parse", "origin/main");
  pushCommit(b, other);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.deepEqual([r.members[0]?.result, r.members[0]?.reason], ["skipped", "its origin differs from the file's remote; setup leaves it"]);
  assert.equal(git(b, path.join(repo, "api"), "rev-parse", "origin/main"), before, "no fetch");
});

test("finding 6: a member whose .git is a file (linked worktree) is not fetched, and undo keeps it", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url) + member("wt", "wt", api.url));
  const main = path.join(b.root, "main-api");
  git(b, b.root, "clone", "-q", "--", api.url, main);
  git(b, main, "worktree", "add", "-q", path.join(repo, "wt"), "-b", "topic", "origin/main");
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.deepEqual([byName(r.members).wt?.result, byName(r.members).wt?.reason], ["skipped", "its .git is a file (a linked worktree); setup leaves it"]);
  // setup's own clone replaced by a linked worktree: undo keeps it.
  fs.rmSync(path.join(repo, "api"), { recursive: true, force: true });
  git(b, main, "worktree", "add", "-q", path.join(repo, "api"), "-b", "topic2", "origin/main");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  assert.equal(byName(u.kept).api?.reason, "its .git is a file (a linked worktree); setup leaves it");
  assert.ok(fs.existsSync(path.join(repo, "api", ".git")));
});

test("finding 6: undo removes the parent folders the clone created once they are empty", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "group/deep/api", remote(b, "api").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.deepEqual(JSON.parse(read(recordFile(b, repo))).cloned[0].created, ["group", "group/deep"]);
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed.map((x) => x.name), ["api"]);
  assert.equal(fs.existsSync(path.join(repo, "group")), false);
});

test("finding 7: a home inside a Git tree refuses before anything is cloned", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url));
  const env = { ...b.env, EVENT4U_ENVIRONMENT_HOME: path.join(repo, "home") };
  assert.throws(() => setup({ env, start: repo, with: [], guard: guardWrite }));
  assert.equal(fs.existsSync(path.join(repo, "api")), false);
});

test("finding 7: the final record carries no pending entry", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url) + member("gone", "gone", pathToFileURL(path.join(b.root, "gone.git")).href));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const rec = JSON.parse(read(recordFile(b, repo)));
  assert.deepEqual(rec.cloned.map((c: { member: string }) => c.member), ["api"]);
  assert.equal(rec.cloned[0].pending, undefined);
});

test("finding 8: members the environment repository's Git does not ignore are named", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "api", remote(b, "api").url) + member("web", "group/web", remote(b, "web").url));
  fs.writeFileSync(path.join(repo, ".gitignore"), "/api/\n");
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.deepEqual(r.unignored, ["group/web"]);
  assert.match(setupText(r), /not ignored by shop-environment's Git: add these to its \.gitignore: group\/web/);
  assert.equal(read(path.join(repo, ".gitignore")), "/api/\n", "setup never writes .gitignore");
  fs.writeFileSync(path.join(repo, ".gitignore"), "/api/\n/group/\n");
  const again = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.deepEqual(again.unignored, []);
  assert.doesNotMatch(setupText(again), /not ignored/);
});

test("review b0e3489e4: undo from inside a member with a relative home keeps using the same store", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "shop-api", remote(b, "api").url));
  const up = run(b.home, ["setup", "--json"], { cwd: repo, env: { ...b.env, EVENT4U_ENVIRONMENT_HOME: path.join("..", "home") } });
  assert.equal(up.status, 0, up.stderr);
  const undo = run(b.home, ["setup", "--undo", "--json"], { cwd: path.join(repo, "shop-api"), env: { ...b.env, EVENT4U_ENVIRONMENT_HOME: path.join("..", "..", "home") } });
  assert.equal(undo.status, 0, undo.stderr);
  assert.deepEqual(json(undo).removed.map((m: { name: string }) => m.name), ["api"]);
  assert.equal(fs.existsSync(recordFile(b, repo)), false, "the record in the original store drops the removed member (and goes once empty)");
});

test("review b0e3489e4: undo removes a parent folder two cloned members shared once both are gone", (t) => {
  const b = box(t);
  const repo = envRepo(b, `${member("api", "group/api", remote(b, "api").url)}${member("web", "group/web", remote(b, "web").url)}`);
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed.map((x) => x.name).sort(), ["api", "web"]);
  assert.equal(fs.existsSync(path.join(repo, "group")), false);
});

// Step 2.2b: review residue of setup / setup --undo, one test per letter.

/** A directory link that needs no privilege on Windows (a junction); a plain symlink elsewhere. */
function dirLink(target: string, link: string): void {
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

test("2.2b (a): undo keeps a member whose initialised submodule has an edit hidden by submodule.<name>.ignore=all", (t) => {
  const b = box(t);
  const sub = remote(b, "sub");
  const api = remote(b, "api");
  git(b, api.work, "-c", "protocol.file.allow=always", "submodule", "add", "-q", "--", sub.url, "sub");
  git(b, api.work, "commit", "-q", "-m", "submodule");
  git(b, api.work, "push", "-q", "origin", "main");
  const repo = envRepo(b, member("api", "api", api.url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const dir = path.join(repo, "api");
  git(b, dir, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "-q");
  git(b, dir, "config", "submodule.sub.ignore", "all");
  fs.writeFileSync(path.join(dir, "sub", "README"), "edited inside the submodule\n");
  assert.equal(git(b, dir, "status", "--porcelain"), "", "status hides it");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  assert.match(byName(u.kept).api?.reason ?? "", /uncommitted, untracked or ignored files/);
  assert.equal(read(path.join(dir, "sub", "README")), "edited inside the submodule\n");
});

test("2.2b (b): a recorded parent folder replaced by a link to an outside folder never lets undo remove a folder out there", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "group/deep/api", remote(b, "api").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const outside = path.join(b.root, "outside");
  fs.mkdirSync(path.join(outside, "deep"), { recursive: true });
  fs.renameSync(path.join(repo, "group"), path.join(b.root, "moved-group"));
  try {
    dirLink(outside, path.join(repo, "group"));
  } catch {
    t.skip("directory links are not available here");
    return;
  }
  undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.ok(fs.existsSync(path.join(outside, "deep")), "the empty folder outside the repository survives");
  assert.ok(fs.existsSync(path.join(b.root, "moved-group", "deep", "api", ".git")), "the moved clone is untouched");
});

test("2.2b (c): a present member is fetched from origin, never from the remote its branch tracks", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  const dir = path.join(repo, "api");
  git(b, repo, "clone", "-q", "--", api.url, dir);
  // upstream does not exist: any fetch that contacts it fails, so "fetched" proves it was never asked.
  git(b, dir, "remote", "add", "upstream", pathToFileURL(path.join(b.root, "remotes", "no-upstream.git")).href);
  git(b, dir, "config", "branch.main.remote", "upstream");
  const newer = pushCommit(b, api);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.members[0]?.result, "fetched");
  assert.equal(git(b, dir, "rev-parse", "origin/main"), newer, "origin was fetched");
  const up = spawnSync("git", ["rev-parse", "--verify", "-q", "refs/remotes/upstream/main"], { cwd: dir, env: b.env, encoding: "utf8" });
  assert.notEqual(up.status, 0, "upstream was never contacted");
});

test("2.2b (c): a present member with no remote in the file is skipped, never fetched", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api"));
  const dir = path.join(repo, "api");
  git(b, repo, "clone", "-q", "--", api.url, dir);
  const before = git(b, dir, "rev-parse", "origin/main");
  pushCommit(b, api);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.deepEqual([r.members[0]?.result, r.members[0]?.reason], ["skipped", "no remote"]);
  assert.equal(git(b, dir, "rev-parse", "origin/main"), before, "no fetch");
});

test("2.2b (d): a parent folder two members shared still goes after a partial undo, whichever member recorded it", (t) => {
  const b = box(t);
  const repo = envRepo(b, `${member("api", "group/api", remote(b, "api").url)}${member("web", "group/web", remote(b, "web").url)}`);
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  fs.writeFileSync(path.join(repo, "group", "web", "mine"), "mine\n");
  const first = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(first.removed.map((x) => x.name), ["api"]);
  assert.ok(fs.existsSync(path.join(repo, "group", "web")));
  fs.rmSync(path.join(repo, "group", "web", "mine"));
  const second = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(second.removed.map((x) => x.name), ["web"]);
  assert.equal(fs.existsSync(path.join(repo, "group")), false, "the shared parent setup created is gone");
});

test("2.2b (e): a parent spelled in another case on a case-insensitive volume is no symlink: undo removes the clean clone", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("api", "apps/api", remote(b, "api").url));
  fs.writeFileSync(path.join(b.root, "case-probe"), "");
  const insensitive = fs.existsSync(path.join(b.root, "CASE-PROBE"));
  fs.mkdirSync(path.join(repo, "Apps"));
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  assert.equal(r.members[0]?.result, "cloned");
  if (insensitive) {
    assert.deepEqual(fs.readdirSync(repo).filter((n) => n.toLowerCase() === "apps"), ["Apps"], "one folder, the person's spelling");
  } else {
    assert.ok(fs.existsSync(path.join(repo, "apps", "api", ".git")), "a case-sensitive volume holds apps beside Apps");
  }
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual([u.removed.map((x) => x.name), u.kept.map((x) => x.reason)], [["api"], []]);
  assert.ok(fs.existsSync(path.join(repo, "Apps")), "the person's folder stays");
  assert.equal(fs.existsSync(path.join(repo, "Apps", "api")), false);
});

test("2.2b review: undo keeps a member whose initialised submodule holds a stash the parent's status cannot see", (t) => {
  const b = box(t);
  const sub = remote(b, "sub");
  const api = remote(b, "api");
  git(b, api.work, "-c", "protocol.file.allow=always", "submodule", "add", "-q", "--", sub.url, "sub");
  git(b, api.work, "commit", "-q", "-m", "submodule");
  git(b, api.work, "push", "-q", "origin", "main");
  const repo = envRepo(b, member("api", "api", api.url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const dir = path.join(repo, "api");
  git(b, dir, "-c", "protocol.file.allow=always", "submodule", "update", "--init", "-q");
  fs.writeFileSync(path.join(dir, "sub", "README"), "stashed inside the submodule\n");
  git(b, path.join(dir, "sub"), "stash", "-q");
  assert.equal(git(b, dir, "status", "--porcelain", "--ignore-submodules=none"), "", "the parent sees nothing");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed, []);
  assert.match(byName(u.kept).api?.reason ?? "", /submodule/);
  assert.notEqual(git(b, path.join(dir, "sub"), "stash", "list"), "");
});

test("2.2b review: on a case-insensitive volume a parent spelled two ways still goes after a partial undo", (t) => {
  const b = box(t);
  fs.writeFileSync(path.join(b.root, "case-probe"), "");
  const insensitive = fs.existsSync(path.join(b.root, "CASE-PROBE"));
  const repo = envRepo(b, `${member("api", "Group/api", remote(b, "api").url)}${member("web", "group/web", remote(b, "web").url)}`);
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const web = insensitive ? path.join(repo, "Group", "web") : path.join(repo, "group", "web");
  fs.writeFileSync(path.join(web, "mine"), "mine\n");
  assert.deepEqual(undoSetup({ env: b.env, start: repo, guard: guardWrite }).removed.map((x) => x.name), ["api"]);
  fs.rmSync(path.join(web, "mine"));
  assert.deepEqual(undoSetup({ env: b.env, start: repo, guard: guardWrite }).removed.map((x) => x.name), ["web"]);
  assert.deepEqual(fs.readdirSync(repo).filter((n) => n.toLowerCase() === "group"), [], insensitive ? "the one shared parent is gone" : "both parents are gone");
});

// Step 2.2c: undo acts on a folder through the checked-folder helper (packages/app-support plain-dir), so a
// parent swapped for a link between undo's check and its removal never reaches the link's target.

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const WATCHED = ["lstatSync", "statSync", "renameSync", "rmSync", "rmdirSync", "readdirSync", "existsSync"] as const;

/**
 * Runs `fn`, calling `after(i)` right after the i-th call (from 1) to a watched fs function or
 * `realpathSync.native` returns. Returns how many such calls `fn` made.
 */
function stepped(after: (i: number) => void, fn: () => void): number {
  const saved = new Map<string, unknown>(WATCHED.map((k) => [k, nodeFs[k]]));
  const savedNative = nodeFs.realpathSync.native;
  let i = 0;
  let inside = false;
  const wrap = <F extends (...a: never[]) => unknown>(real: F): F =>
    function (this: unknown, ...a: Parameters<F>) {
      try {
        return real.apply(this, a);
      } finally {
        // The swap itself goes through the same functions and is not a step of `fn`.
        if (!inside) {
          inside = true;
          try {
            after(++i);
          } finally {
            inside = false;
          }
        }
      }
    } as F;
  for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = wrap(saved.get(k) as (...a: never[]) => unknown);
  nodeFs.realpathSync.native = wrap(savedNative);
  syncBuiltinESMExports();
  try {
    fn();
  } finally {
    for (const k of WATCHED) (nodeFs as unknown as Record<string, unknown>)[k] = saved.get(k);
    nodeFs.realpathSync.native = savedNative;
    syncBuiltinESMExports();
  }
  return i;
}

/** Every folder and file below `dir` with the files' bytes: an empty folder removed out there shows. */
function tree(dir: string): string {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      const rel = path.relative(dir, p).split(path.sep).join("/");
      if (e.isDirectory()) {
        out.push(`${rel}/`);
        walk(p);
      } else out.push(`${rel}=${e.isFile() ? fs.readFileSync(p, "utf8") : "?"}`);
    }
  };
  walk(dir);
  return out.sort().join("|");
}

/**
 * Sets up a member at `group/deep/api` in a fresh environment repository, then swaps `swapped` (relative to
 * the repository) for a link to an outside folder after step k of undo, for every k. Returns the steps after
 * which the outside folder was left changed.
 */
function undoSweep(t: T, swapped: string, outsideLayout: (outside: string) => void): { steps: number; acted: number[] } {
  const b = box(t);
  const url = remote(b, "api").url;
  let n = 0;
  const fresh = (): string => {
    const repo = envRepo(b, member("api", "group/deep/api", url), `s${++n}`);
    setup({ env: b.env, start: repo, with: [], guard: guardWrite });
    return repo;
  };
  const plain = fresh();
  const steps = stepped(() => {}, () => undoSetup({ env: b.env, start: plain, guard: guardWrite }));
  assert.equal(fs.existsSync(path.join(plain, "group")), false, "without a swap undo removes the member and its parents");
  const acted: number[] = [];
  for (let k = 1; k <= steps; k++) {
    const repo = fresh();
    const outside = path.join(b.root, `outside-${k}`);
    fs.mkdirSync(outside);
    outsideLayout(outside);
    const before = tree(outside);
    const at = path.join(repo, ...swapped.split("/"));
    stepped((i) => {
      if (i !== k || !fs.existsSync(at)) return;
      nodeFs.renameSync(at, `${at}.moved`);
      dirLink(outside, at);
    }, () => {
      try {
        undoSetup({ env: b.env, start: repo, guard: guardWrite });
      } catch {
        /* a refusal is a fine outcome; the outside folder decides */
      }
    });
    if (tree(outside) !== before) acted.push(k);
  }
  return { steps, acted };
}

function linksAvailable(t: T): boolean {
  const probe = tempDir(t, "link-probe-");
  try {
    dirLink(probe, path.join(probe, "l"));
    return true;
  } catch {
    return false;
  }
}

test("2.2c: a parent swapped for a link after any step of undo never has an empty folder removed out there", (t) => {
  if (!linksAvailable(t)) return t.skip("directory links are not available here");
  const r = undoSweep(t, "group", (outside) => fs.mkdirSync(path.join(outside, "deep")));
  assert.ok(r.steps >= 10, `${r.steps} steps`);
  assert.deepEqual(r.acted, [], `steps that changed the outside folder: ${r.acted.join(", ")} of ${r.steps}`);
});

test("2.2c: the member's own folder swapped for a link after any step of undo never has anything removed or moved out there", (t) => {
  if (!linksAvailable(t)) return t.skip("directory links are not available here");
  const r = undoSweep(t, "group/deep", (outside) => {
    fs.mkdirSync(path.join(outside, "api"));
    fs.writeFileSync(path.join(outside, "api", "theirs"), "theirs\n");
  });
  assert.deepEqual(r.acted, [], `steps that changed the outside folder: ${r.acted.join(", ")} of ${r.steps}`);
});

test("2.2c review: the repository itself swapped for a link after any step of undo never has a folder removed out there", (t) => {
  if (!linksAvailable(t)) return t.skip("directory links are not available here");
  const r = undoSweep(t, "", (outside) => fs.mkdirSync(path.join(outside, "group", "deep"), { recursive: true }));
  assert.deepEqual(r.acted, [], `steps that changed the outside folder: ${r.acted.join(", ")} of ${r.steps}`);
});

// A pid no system hands out (above Linux's pid_max): its process is gone.
const DEAD = 4194305 + 7;

/** The tag a stopped undo's aside name carries for the folder at `p`: 8 random hex digits and its inode's low 32 bits. */
const tagOf = (p: string): string => `01234567${(fs.lstatSync(p, { bigint: true }).ino & 0xffffffffn).toString(16).padStart(8, "0")}`;

test("2.2c: undo finishes what a stopped undo left of a recorded member, and leaves every other aside-shaped entry alone", (t) => {
  const b = box(t);
  const repo = envRepo(b, ["api", "web", "cut"].map((n) => member(n, `group/${n}`, remote(b, n).url)).join(""));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const group = path.join(repo, "group");
  fs.writeFileSync(path.join(group, "web", "mine"), "mine\n");
  fs.renameSync(path.join(group, "web"), path.join(group, `.web.${DEAD}-0123456789abcdef.aside`));
  // As a stopped undo leaves it: the tag's last 8 hex digits record the moved folder's inode (5.5d review).
  fs.renameSync(path.join(group, "cut"), path.join(group, `.cut.${DEAD}-${tagOf(path.join(group, "cut"))}.removing`));
  const other = path.join(group, `.notes.${DEAD}-fedcba9876543210.removing`);
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, "f"), "not undo's\n");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(u.removed.map((x) => x.name), ["api"]);
  assert.match(byName(u.kept).web?.reason ?? "", /uncommitted, untracked or ignored files/);
  assert.equal(read(path.join(group, "web", "mine")), "mine\n", "the stopped undo's member is back under its name, with the person's file");
  assert.equal(read(path.join(other, "f")), "not undo's\n", "an entry no record names is never removed");
  assert.deepEqual(fs.readdirSync(group).sort(), [path.basename(other), "web"].sort());
  assert.deepEqual(JSON.parse(read(recordFile(b, repo))).cloned.map((c: { member: string }) => c.member), ["web"]);
});

test("5.5d review: a stopped undo's removing entry whose tag records another folder is never removed", (t) => {
  const b = box(t);
  const repo = envRepo(b, member("cut", "group/cut", remote(b, "cut").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const group = path.join(repo, "group");
  // A folder put at a removing name of a recorded member: its tag does not record its inode.
  const planted = path.join(group, `.cut.${DEAD}-0123456789abcdef.removing`);
  fs.mkdirSync(planted);
  fs.writeFileSync(path.join(planted, "f"), "not undo's\n");
  const u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.equal(read(path.join(planted, "f")), "not undo's\n");
  assert.match(byName(u.kept).cut?.reason ?? "", /not the entry undo moved there/);
});

test("2.2c review: a stopped removal undo cannot finish keeps its member in the record", (t) => {
  if (process.platform === "win32") return t.skip("a folder's mode does not stop a removal on Windows");
  if (process.getuid?.() === 0) return t.skip("root removes regardless of a folder's mode");
  const b = box(t);
  const repo = envRepo(b, member("cut", "group/cut", remote(b, "cut").url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const stranded = path.join(repo, "group", `.cut.${DEAD}-${tagOf(path.join(repo, "group", "cut"))}.removing`);
  fs.renameSync(path.join(repo, "group", "cut"), stranded);
  const locked = path.join(stranded, "locked");
  fs.mkdirSync(locked);
  fs.writeFileSync(path.join(locked, "f"), "f\n");
  fs.chmodSync(locked, 0o500);
  let u: ReturnType<typeof undoSetup>;
  try {
    u = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  } finally {
    // Before the temp folder's own cleanup, which cannot remove a folder it may not write.
    fs.chmodSync(locked, 0o700);
  }
  assert.deepEqual(u.removed, []);
  assert.match(byName(u.kept).cut?.reason ?? "", /stopped undo/);
  assert.deepEqual(JSON.parse(read(recordFile(b, repo))).cloned.map((c: { member: string }) => c.member), ["cut"]);
});

test("5.5i: an undo whose removal stops part-way names the removing entry and keeps the member; the next undo finishes it", (t) => {
  if (process.platform === "win32") return t.skip("a folder's mode does not stop a removal on Windows");
  if (process.getuid?.() === 0) return t.skip("root removes regardless of a folder's mode");
  const b = box(t);
  const cut = remote(b, "cut");
  for (const d of ["a", "z"]) {
    fs.mkdirSync(path.join(cut.work, d));
    fs.writeFileSync(path.join(cut.work, d, "f"), `${d}\n`);
  }
  git(b, cut.work, "add", ".");
  git(b, cut.work, "commit", "-q", "-m", "folders");
  git(b, cut.work, "push", "-q", "origin", "main");
  const repo = envRepo(b, member("cut", "group/cut", cut.url));
  setup({ env: b.env, start: repo, with: [], guard: guardWrite });
  const group = path.join(repo, "group");
  // A clean clone (a folder's mode is not a change git sees) whose `z` cannot be emptied.
  fs.chmodSync(path.join(group, "cut", "z"), 0o500);
  const removingIn = (): string[] => (fs.existsSync(group) ? fs.readdirSync(group).filter((n) => n.endsWith(".removing")) : []);
  let first: ReturnType<typeof undoSetup>;
  try {
    first = undoSetup({ env: b.env, start: repo, guard: guardWrite });
    assert.deepEqual(first.removed, []);
    const reason = byName(first.kept).cut?.reason ?? "";
    const named = /it is at (\S+\.removing) and could not be removed whole/.exec(reason)?.[1];
    assert.ok(named, reason);
    assert.ok(fs.existsSync(named), `${named} is named but not there`);
    assert.deepEqual(removingIn(), [path.basename(named)]);
    assert.deepEqual(JSON.parse(read(recordFile(b, repo))).cloned.map((c: { member: string }) => c.member), ["cut"]);
    fs.chmodSync(path.join(named, "z"), 0o700);
  } finally {
    // Before the temp folder's own cleanup, which cannot remove a folder it may not write.
    for (const n of fs.readdirSync(group)) {
      try {
        fs.chmodSync(path.join(group, n, "z"), 0o700);
      } catch {
        /* gone */
      }
    }
  }
  const second = undoSetup({ env: b.env, start: repo, guard: guardWrite });
  assert.deepEqual(removingIn(), []);
  assert.equal(fs.existsSync(path.join(group, "cut")), false);
  assert.equal(fs.existsSync(group), false, "the parent folder setup created goes once the member is finished");
  assert.equal(second.kept.find((k) => k.name === "cut")?.reason ?? "already gone", "already gone");
  const file = recordFile(b, repo);
  const left = fs.existsSync(file) ? JSON.parse(read(file)).cloned.map((c: { member: string }) => c.member) : [];
  assert.deepEqual(left, [], "the finished member is gone from the record");
});

// Step 5.5c (environment-repository roadmap): the member fetch runs in the member's own .git held as git's working
// directory (GIT_DIR=.), reached from the pinned repository by plain names, so the member folder or its .git swapped
// for a link before the fetch, or after any step of setup, gets no ref or object out there.

/**
 * A fresh environment repository whose member `api` is cloned and then one commit behind its remote; `swapped`
 * (relative to the repository) is swapped for a link to a copy of itself before setup's first step (k = 0) and after
 * step k, for every k. Returns the steps after which the copy out there was changed.
 */
function fetchSweep(t: T, swapped: string, mode: "link" | "absent" = "link"): { steps: number; acted: number[]; swaps: number; threw: string[] } {
  const b = box(t);
  const api = remote(b, "api");
  let n = 0;
  const fresh = (): string => {
    const repo = envRepo(b, member("api", "api", api.url), `f${++n}`);
    assert.equal(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0]?.result, "cloned");
    fs.writeFileSync(path.join(api.work, "NEW"), `new ${n}\n`);
    git(b, api.work, "add", ".");
    git(b, api.work, "commit", "-q", "-m", `new ${n}`);
    git(b, api.work, "push", "-q", "origin", "main");
    return repo;
  };
  const plain = fresh();
  const steps = stepped(() => {}, () => setup({ env: b.env, start: plain, with: [], guard: guardWrite }));
  assert.equal(git(b, path.join(plain, "api"), "rev-parse", "origin/main"), git(b, api.work, "rev-parse", "HEAD"), "without a swap setup fetches");
  const acted: number[] = [];
  const threw: string[] = [];
  let swaps = 0;
  for (let k = 0; k <= steps; k++) {
    const repo = fresh();
    const at = path.join(repo, ...swapped.split("/"));
    const outside = path.join(b.root, `outside-${n}`);
    fs.cpSync(at, outside, { recursive: true });
    const before = tree(outside);
    let did = false;
    const swap = (): void => {
      if (did || !fs.existsSync(at)) return;
      try {
        nodeFs.renameSync(at, `${at}.moved`);
      } catch (e) {
        // Windows refuses to rename a folder held as a working directory (or one above it): the protection there.
        if (process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes((e as NodeJS.ErrnoException).code ?? "")) return;
        throw e;
      }
      // "absent" (5.5d): the name stays empty, so a step that finds no folder there is swept too.
      if (mode === "link") dirLink(outside, at);
      did = true;
    };
    if (k === 0) swap();
    stepped((i) => {
      if (i === k) swap();
    }, () => {
      try {
        setup({ env: b.env, start: repo, with: [], guard: guardWrite });
      } catch (e) {
        // A swapped member is that member's outcome; setup itself must still answer for every member.
        threw.push(`${k}: ${(e as Error).message}`);
      }
    });
    if (did) swaps++;
    if (tree(outside) !== before) acted.push(k);
  }
  return { steps, acted, swaps, threw };
}

test("5.5c: the member's .git swapped for a link before or after any step of setup gets no fetched ref or object out there", (t) => {
  if (!linksAvailable(t)) return t.skip("directory links are not available here");
  const r = fetchSweep(t, "api/.git");
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.acted, [], `steps that changed the folder out there: ${r.acted.join(", ")} of ${r.steps}`);
  assert.deepEqual(r.threw, []);
});

test("5.5c: the member's folder swapped for a link before or after any step of setup gets no fetched ref or object out there", (t) => {
  if (!linksAvailable(t)) return t.skip("directory links are not available here");
  const r = fetchSweep(t, "api");
  assert.ok(r.swaps > 0, `${r.steps} steps`);
  assert.deepEqual(r.acted, [], `steps that changed the folder out there: ${r.acted.join(", ")} of ${r.steps}`);
  assert.deepEqual(r.threw, []);
});

test("5.5d: the member's .git or folder moved away (its name left empty) before or after any step of setup ends no setup", (t) => {
  for (const at of ["api/.git", "api"]) {
    const r = fetchSweep(t, at, "absent");
    assert.ok(r.swaps > 0, `${at}: ${r.steps} steps`);
    assert.deepEqual(r.threw, [], at);
  }
});

for (const sub of ["objects", "refs/remotes"]) {
  test(`5.5d: the member's .git/${sub} swapped for a link before setup gets nothing fetched behind it, and the member is not fetched`, (t) => {
    if (!linksAvailable(t)) return t.skip("directory links are not available here");
    const b = box(t);
    const api = remote(b, "api");
    const repo = envRepo(b, member("api", "api", api.url));
    assert.equal(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0]?.result, "cloned");
    fs.writeFileSync(path.join(api.work, "NEW"), "new\n");
    git(b, api.work, "add", ".");
    git(b, api.work, "commit", "-q", "-m", "new");
    git(b, api.work, "push", "-q", "origin", "main");
    const at = path.join(repo, "api", ".git", ...sub.split("/"));
    const outside = path.join(b.root, "outside");
    fs.cpSync(at, outside, { recursive: true });
    fs.renameSync(at, `${at}.moved`);
    dirLink(outside, at);
    const before = tree(outside);
    const out = setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0];
    assert.equal(tree(outside), before, "the link's target changed");
    assert.notEqual(out?.result, "fetched");
    assert.match(out?.reason ?? "", /link/);
  });
}

test("5.5d review: a member's .git with a commondir file naming another repository is not fetched, and that repository gets nothing", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  assert.equal(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0]?.result, "cloned");
  fs.writeFileSync(path.join(api.work, "NEW"), "new\n");
  git(b, api.work, "add", ".");
  git(b, api.work, "commit", "-q", "-m", "new");
  git(b, api.work, "push", "-q", "origin", "main");
  const other = path.join(b.root, "other");
  git(b, b.root, "clone", "-q", api.url, other);
  git(b, other, "reset", "-q", "--hard", "HEAD~1");
  git(b, other, "update-ref", "refs/remotes/origin/main", "HEAD");
  const before = tree(path.join(other, ".git", "refs"));
  fs.writeFileSync(path.join(repo, "api", ".git", "commondir"), path.join(other, ".git"));
  const out = setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0];
  assert.notEqual(out?.result, "fetched");
  assert.match(out?.reason ?? "", /commondir/);
  assert.equal(tree(path.join(other, ".git", "refs")), before);
});

test("5.5c review: a member whose .git is a link to another repository's .git below the root is not fetched there", (t) => {
  if (!linksAvailable(t)) return t.skip("directory links are not available here");
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  const other = path.join(repo, "other");
  git(b, repo, "clone", "-q", "--", api.url, other);
  const dir = path.join(repo, "api");
  fs.mkdirSync(dir);
  fs.cpSync(path.join(other, "README"), path.join(dir, "README"));
  dirLink(path.join(other, ".git"), path.join(dir, ".git"));
  const before = git(b, other, "rev-parse", "origin/main");
  pushCommit(b, api);
  const r = byName(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members);
  assert.equal(r.api?.result, "skipped", r.api?.reason ?? "");
  assert.equal(git(b, other, "rev-parse", "origin/main"), before, "nothing fetched into the other repository");
});

test("5.5c review: an origin rewritten by url.<base>.insteadOf into a relative folder is not fetched", (t) => {
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  assert.equal(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0]?.result, "cloned");
  const dir = path.join(repo, "api");
  git(b, dir, "config", `url.../elsewhere.git.insteadOf`, api.url);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0];
  assert.equal(r?.result, "skipped", r?.reason ?? "");
  assert.match(r?.reason ?? "", /relative folder/);
});

test("5.5c review: a member whose folder is spelled in another case on a case-insensitive file system is still fetched", (t) => {
  const b = box(t);
  const probe = path.join(b.root, "CaseProbe");
  fs.mkdirSync(probe);
  if (!fs.existsSync(path.join(b.root, "caseprobe"))) return t.skip("this file system tells cases apart");
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  assert.equal(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0]?.result, "cloned");
  fs.renameSync(path.join(repo, "api"), path.join(repo, "API"));
  const newer = pushCommit(b, api);
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0];
  assert.equal(r?.result, "fetched", r?.reason ?? "");
  assert.equal(git(b, path.join(repo, "API"), "rev-parse", "origin/main"), newer);
});

// Step 5.5e: git names its lock files by their full path even in the held .git, so a .git swapped for a link WHILE git
// fetches may have a lock file of the same name renamed onto its ref or deleted out there (ADR-012 in Agent Nexus,
// Git's lock files). Setup cannot stop that one rename; it looks again when git returns and never reports a fetch then.
test("5.5e: the member's .git swapped for a link DURING git's fetch is reported as failed with what it may have cost", (t) => {
  if (process.platform === "win32") return t.skip("the swap renames a folder git holds open, which Windows refuses");
  const b = box(t);
  const api = remote(b, "api");
  const repo = envRepo(b, member("api", "api", api.url));
  assert.equal(setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0]?.result, "cloned");
  pushCommit(b, api);
  const common = path.join(repo, "api", ".git");
  const outside = path.join(b.root, "outside");
  fs.cpSync(common, outside, { recursive: true });
  const hooks = path.join(b.root, "hooks");
  fs.mkdirSync(hooks);
  const flag = path.join(hooks, "swapped");
  git(b, path.join(repo, "api"), "config", "core.hooksPath", hooks);
  fs.writeFileSync(path.join(hooks, "reference-transaction"), `#!/bin/sh\n[ "$1" = prepared ] || exit 0\n[ -e '${flag}' ] && exit 0\n: > '${flag}'\nmv '${common}' '${common}.moved' && ln -s '${outside}' '${common}'\nexit 0\n`, { mode: 0o755 });
  const r = setup({ env: b.env, start: repo, with: [], guard: guardWrite }).members[0];
  assert.ok(fs.existsSync(flag), "the hook swapped the .git");
  assert.equal(r?.result, "failed", r?.reason ?? "");
  assert.match(r?.reason ?? "", /changed while git fetched; git names its lock files by their full path/);
});

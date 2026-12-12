// `project init` as a library function (environment-repository roadmap 2.3): fake checkouts built in a temp folder,
// a `.git` with a hand-written config and HEAD, no Git process, no network.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { guardCheck } from "../src/guard.js";
import { MANIFEST_FILE, parseProjectFile } from "../src/manifest.js";
import { memberRelative, projectInit, projectInitText } from "../src/project-init.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { json, run, tempDir, tempHome } from "./helpers.js";

type T = { after: (fn: () => void) => void };
const passing = (store: string) => ({ ok: true as const, store });
const refusing = () => ({ ok: false as const, store: "environment.manifest", reason: "secret-found" as const, findings: [{ rule: "x", kind: "token", line: 1, column: 1, confidence: "high" as const, masked: "<masked>" as const }] });
const base = { repos: [] as { role?: string; dir: string }[], write: false, guard: passing, falsePositive: [] as number[] };

const TOKEN = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";

/** A fake checkout: .git folder with `config` (LF or CRLF) and HEAD. */
function checkout(dir: string, opts: { origin?: string; head?: string; originHead?: string; crlf?: boolean; config?: string } = {}): void {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  const nl = opts.crlf ? "\r\n" : "\n";
  const config = opts.config ?? [`[core]`, `\tbare = false`, ...(opts.origin ? [`; a comment`, `[remote "origin"]`, `\turl = ${opts.origin}`, `\tfetch = +refs/heads/*:refs/remotes/origin/*`] : [])].join(nl) + nl;
  fs.writeFileSync(path.join(dir, ".git", "config"), config);
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), `ref: refs/heads/${opts.head ?? "main"}\n`);
  if (opts.originHead) {
    fs.mkdirSync(path.join(dir, ".git", "refs", "remotes", "origin"), { recursive: true });
    fs.writeFileSync(path.join(dir, ".git", "refs", "remotes", "origin", "HEAD"), `ref: refs/remotes/origin/${opts.originHead}\n`);
  }
}

function folder(t: T, name = "shop-environment"): string {
  const dir = path.join(tempDir(t), name);
  fs.mkdirSync(dir);
  return dir;
}

test("a folder of checkouts: members sorted by name, remote and branch read from Git's files, first is main", (t) => {
  const env = folder(t);
  checkout(path.join(env, "shop-web"), { origin: "https://example.invalid/shop/web.git", head: "feature", originHead: "develop" });
  checkout(path.join(env, "shop-api"), { origin: "git@example.invalid:shop/api.git" });
  // a worktree-style checkout: `.git` is a file; config lives in the common dir, HEAD in the worktree's own
  const common = path.join(env, "bare.git");
  fs.mkdirSync(path.join(common, "worktrees", "wt"), { recursive: true });
  fs.writeFileSync(path.join(common, "config"), `[remote "origin"]\n\turl = https://example.invalid/shop/tree.git\n`);
  fs.writeFileSync(path.join(common, "worktrees", "wt", "HEAD"), "ref: refs/heads/wt-branch\n");
  fs.writeFileSync(path.join(common, "worktrees", "wt", "commondir"), "../..\n");
  fs.mkdirSync(path.join(env, "shop-tree"));
  fs.writeFileSync(path.join(env, "shop-tree", ".git"), `gitdir: ${path.join(common, "worktrees", "wt")}\n`);
  // no origin
  checkout(path.join(env, "shop-zlib"));
  // not a checkout
  fs.mkdirSync(path.join(env, "docs"));

  const r = projectInit({ ...base, cwd: env });
  assert.equal(r.name, "shop");
  assert.equal(r.target, path.join(env, MANIFEST_FILE));
  assert.equal(r.written, false);
  assert.deepEqual(r.members.map((m) => m.name), ["shop-api", "shop-tree", "shop-web", "shop-zlib"]);
  assert.deepEqual(r.members.map((m) => [m.path, m.remote, m.branch]), [
    ["shop-api", "git@example.invalid:shop/api.git", "main"],
    ["shop-tree", "https://example.invalid/shop/tree.git", "wt-branch"],
    ["shop-web", "https://example.invalid/shop/web.git", "develop"],
    ["shop-zlib", null, "main"],
  ]);
  assert.ok(r.undecided.some((u) => u.key === "project.members.shop-zlib.remote" && /no remote named origin/.test(u.reason)));
  const parsed = parseProjectFile(r.yaml, env);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.file?.project?.main, "shop-api");
  assert.equal(parsed.file?.environment, undefined);
  assert.match(r.yaml, /^# Undecided/m);
  assert.ok(r.read.includes("shop-api:.git/config"));
  assert.equal(fs.existsSync(r.target), false);
  assert.match(projectInitText(r), /nothing written/);
});

test("a token remote is never copied, never echoed, and named as undecided", (t) => {
  const env = folder(t);
  checkout(path.join(env, "shop-api"), { origin: `https://user:${TOKEN}@example.invalid/shop/api.git` });
  checkout(path.join(env, "shop-web"), { origin: "https://example.invalid/shop/web.git" });
  const r = projectInit({ ...base, cwd: env });
  const all = `${r.yaml}${JSON.stringify(r)}${projectInitText(r)}`;
  assert.equal(all.includes(TOKEN), false);
  assert.equal(all.includes("user:"), false);
  assert.equal(r.members[0]?.remote, null);
  assert.ok(r.undecided.some((u) => u.key === "project.members.shop-api.remote" && /credential/.test(u.reason)));
  assert.deepEqual(parseProjectFile(r.yaml, env).errors, []);
});

test("explicit repos: role names the member, paths are relative to the target, outside members are undecided", (t) => {
  const env = folder(t);
  const outside = path.join(tempDir(t), "elsewhere");
  checkout(path.join(env, "api-src"), { origin: "https://example.invalid/a.git" });
  checkout(outside, { origin: "https://example.invalid/o.git" });
  const r = projectInit({ ...base, cwd: env, repos: [{ role: "api", dir: "api-src" }, { role: "other", dir: outside }] });
  assert.deepEqual(r.members.map((m) => m.name), ["api", "other"]);
  assert.equal(r.members[0]?.path, "api-src");
  assert.match(r.members[1]?.path ?? "", /^\.\.\//);
  assert.ok(r.undecided.some((u) => u.key === "project.members.other.path" && /outside the environment repository; setup will not place it/.test(u.reason)));
  assert.deepEqual(parseProjectFile(r.yaml, env).errors, []);
});

test("--into targets another folder, --name overrides the derived name", (t) => {
  const root = tempDir(t);
  const into = path.join(root, "Platform-Environment");
  fs.mkdirSync(into);
  checkout(path.join(root, "app"), { origin: "https://example.invalid/app.git" });
  const r = projectInit({ ...base, cwd: root, into, repos: [{ dir: "app" }] });
  assert.equal(r.name, "platform");
  assert.equal(r.target, path.join(into, MANIFEST_FILE));
  assert.equal(r.members[0]?.path, "../app");
  assert.equal(projectInit({ ...base, cwd: root, into, name: "mine", repos: [{ dir: "app" }] }).name, "mine");
});

test("usage errors: no repository, bad folder name, duplicate names, bad project name", (t) => {
  const env = folder(t);
  const exit2 = (e: { exit?: number }) => e.exit === 2;
  assert.throws(() => projectInit({ ...base, cwd: env }), exit2);
  const odd = path.join(env, "_tools");
  checkout(odd, {});
  assert.throws(() => projectInit({ ...base, cwd: env }), (e: { exit?: number; message: string }) => e.exit === 2 && /--repo <name>=<dir>/.test(e.message));
  checkout(path.join(env, "a"), {});
  checkout(path.join(env, "b"), {});
  assert.throws(() => projectInit({ ...base, cwd: env, repos: [{ role: "x", dir: "a" }, { role: "x", dir: "b" }] }), (e: { exit?: number; message: string }) => e.exit === 2 && /twice/.test(e.message));
  const bad = folder(t, "Not_A Name");
  checkout(path.join(bad, "a"), {});
  assert.throws(() => projectInit({ ...base, cwd: bad }), (e: { exit?: number; message: string }) => e.exit === 2 && /--name/.test(e.message));
});

test("--write writes the file, refuses an existing one, and leaves no temp file", (t) => {
  const env = folder(t);
  checkout(path.join(env, "shop-api"), { origin: "https://example.invalid/a.git" });
  const r = projectInit({ ...base, cwd: env, write: true });
  assert.equal(r.written, true);
  assert.equal(fs.readFileSync(r.target, "utf8"), r.yaml);
  assert.deepEqual(fs.readdirSync(env).filter((n) => n.endsWith(".tmp")), []);
  fs.writeFileSync(r.target, "mine\n");
  assert.throws(() => projectInit({ ...base, cwd: env, write: true }), (e: { exit?: number }) => e.exit === 2);
  assert.equal(fs.readFileSync(r.target, "utf8"), "mine\n");
});

test("the guard refuses a secret-shaped value: exit 4, no file", (t) => {
  const env = folder(t);
  checkout(path.join(env, "shop-api"), { origin: "https://example.invalid/a.git" });
  assert.throws(() => projectInit({ ...base, cwd: env, write: true, guard: refusing }), (e: { exit?: number }) => e.exit === 4);
  assert.equal(fs.existsSync(path.join(env, MANIFEST_FILE)), false);
});

test("2.2b (f): the real guard finds a secret in the proposal: exit 4, no file; --false-positive on its line lets it through", (t) => {
  const env = folder(t);
  checkout(path.join(env, TOKEN), { origin: "https://example.invalid/a.git" });
  assert.throws(() => projectInit({ ...base, cwd: env, write: true, guard: guardWrite }), (e: { exit?: number }) => e.exit === 4);
  assert.equal(fs.existsSync(path.join(env, MANIFEST_FILE)), false);
  const proposal = projectInit({ ...base, cwd: env, guard: guardWrite });
  const lines = proposal.yaml.split("\n").flatMap((l, i) => (l.includes(TOKEN) ? [i + 1] : []));
  assert.ok(lines.length > 0, proposal.yaml);
  const ok = projectInit({ ...base, cwd: env, write: true, guard: guardWrite, falsePositive: lines });
  assert.equal(ok.written, true);
});

test("2.2b review: the CLI exits 4 on a secret in the proposal and forwards --false-positive", (t) => {
  const dir = folder(t);
  checkout(path.join(dir, TOKEN), { origin: "https://example.invalid/a.git" });
  const home = tempHome(t);
  const refused = run(home, ["project", "init", "--write", "--json"], { cwd: dir });
  assert.equal(refused.status, 4, refused.stderr);
  assert.equal(fs.existsSync(path.join(dir, MANIFEST_FILE)), false);
  const yaml = json(run(home, ["project", "init", "--json"], { cwd: dir })).yaml as string;
  const lines = yaml.split("\n").flatMap((l, i) => (l.includes(TOKEN) ? ["--false-positive", String(i + 1)] : []));
  const ok = run(home, ["project", "init", "--write", "--json", ...lines], { cwd: dir });
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(fs.existsSync(path.join(dir, MANIFEST_FILE)));
});

test("the false-positive option never lets through a refusal that names no finding", () => {
  const empty = () => ({ ok: false as const, store: "environment.manifest", reason: "secret-found" as const, findings: [] });
  assert.throws(() => guardCheck("environment.manifest", "x: 1\n", empty, [1]), (e: { exit?: number }) => e.exit === 4);
});

test("a CRLF config file is read, comments and other remotes are ignored", (t) => {
  const env = folder(t);
  checkout(path.join(env, "shop-api"), {
    config: `[core]\r\n\tbare = false\r\n# [remote "origin"]\r\n[remote "upstream"]\r\n\turl = https://example.invalid/up.git\r\n[remote "origin"]\r\n\turl = https://example.invalid/shop/api.git\r\n[branch "main"]\r\n\tremote = origin\r\n`,
  });
  const r = projectInit({ ...base, cwd: env });
  assert.equal(r.members[0]?.remote, "https://example.invalid/shop/api.git");
  assert.equal(r.yaml.includes("\r"), false);
  assert.deepEqual(parseProjectFile(r.yaml, env).errors, []);
});

test("CLI: project init --json proposes, --write writes, an extra word is a usage error", (t) => {
  const dir = folder(t);
  checkout(path.join(dir, "shop-api"), { origin: "git@example.invalid:shop/api.git", head: "ref: refs/heads/main" });
  const home = tempHome(t);
  const r = run(home, ["project", "init", "--json"], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(json(r).written, false);
  assert.deepEqual(parseProjectFile(json(r).yaml, dir).errors, []);
  const w = run(home, ["project", "init", "--write", "--json"], { cwd: dir });
  assert.equal(w.status, 0, w.stderr);
  assert.ok(fs.existsSync(path.join(dir, MANIFEST_FILE)));
  assert.equal(run(home, ["project", "init", "--write"], { cwd: dir }).status, 2);
  assert.equal(run(home, ["project", "init", "extra"], { cwd: dir }).status, 2);
  assert.equal(run(home, ["project", "--repo", dir], { cwd: dir }).status, 2, "project (the view) takes no --repo");
});

test("review 4: a member on another drive or share is told before any slash conversion (path.win32 values)", () => {
  const w = path.win32;
  assert.deepEqual(memberRelative("C:\\env", "C:\\env\\api", w), { rel: "api" });
  assert.deepEqual(memberRelative("C:\\env", "C:\\shared\\lib", w), { rel: "../shared/lib" });
  assert.deepEqual(memberRelative("C:\\env", "C:\\env", w), { rel: "" });
  assert.deepEqual(memberRelative("C:\\env", "D:\\work\\api", w), { elsewhere: true });
  assert.deepEqual(memberRelative("C:\\env", "\\\\srv\\share\\api", w), { elsewhere: true });
  assert.deepEqual(memberRelative("/env", "/env/api", path.posix), { rel: "api" });
});

test("review 4: the own folder is a usage error, not an invalid proposal; a token in a query is never printed", (t) => {
  const env = folder(t);
  checkout(env, { origin: "https://example.invalid/x.git" });
  assert.throws(() => projectInit({ ...base, cwd: env, repos: [{ role: "self", dir: env }] }), (e: { exit?: number; message: string }) => e.exit === 2 && /own folder/.test(e.message));
  const e2 = folder(t, "q-environment");
  checkout(path.join(e2, "api"), { origin: `https://example.invalid/r.git?access_token=${TOKEN}` });
  const r = projectInit({ ...base, cwd: e2 });
  assert.equal(`${r.yaml}${JSON.stringify(r)}${projectInitText(r)}`.includes(TOKEN), false);
  assert.equal(r.members[0]?.remote, null);
  assert.ok(r.undecided.some((u) => u.key === "project.members.api.remote" && /query or fragment/.test(u.reason)));
});

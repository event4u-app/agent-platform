// `project init --update` (environment-repository roadmap 4.1): an existing project file gains the members it does
// not list yet. A person's text stays as it is (comments, order, other keys); a member that differs on disk is shown,
// never rewritten; a write happens only at the version shown (`--expect`). Fake checkouts, no Git process.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { MANIFEST_FILE, parseProjectFile } from "../src/manifest.js";
import { projectInit, projectInitText, publishExclusive } from "../src/project-init.js";
import { json, run, tempDir, tempHome } from "./helpers.js";

type T = { after: (fn: () => void) => void };
const passing = (store: string) => ({ ok: true as const, store });
const refusing = () => ({ ok: false as const, store: "environment.manifest", reason: "secret-found" as const, findings: [{ rule: "x", kind: "token", line: 1, column: 1, confidence: "high" as const, masked: "<masked>" as const }] });
const base = { repos: [] as { role?: string; dir: string }[], write: false, guard: passing, falsePositive: [] as number[] };

function checkout(dir: string, origin?: string, head = "main"): void {
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "config"), origin ? `[remote "origin"]\n\turl = ${origin}\n` : "[core]\n");
  fs.writeFileSync(path.join(dir, ".git", "HEAD"), `ref: refs/heads/${head}\n`);
}

const PERSON = [
  "# the shop's environment repository — written by hand",
  "schema: 1",
  "name: shop",
  "project:",
  "  main: api",
  "  members:",
  "    api:",
  "      path: shop-api # the backend",
  '      remote: "https://example.invalid/shop/api.git"',
  "      branch: main",
  "      role: backend",
  "environment:",
  "  compose: { repository: api, files: [compose.yml] }",
  "  gateway: { routes: [ { path: /, service: web, port: 80 } ] }",
  "",
].join("\n");

function envRepo(t: T, text = PERSON): string {
  const dir = path.join(tempDir(t), "shop-environment");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, MANIFEST_FILE), text);
  checkout(path.join(dir, "shop-api"), "https://example.invalid/shop/api.git");
  return dir;
}

test("--update proposes the members the file does not list, keeps the person's text, and writes nothing", (t) => {
  const env = envRepo(t);
  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git", "develop");
  const r = projectInit({ ...base, cwd: env, update: true });
  assert.equal(r.written, false);
  assert.equal(r.update, true);
  assert.match(r.version ?? "", /^[0-9a-f]{16}$/);
  assert.deepEqual(r.changes, [{ change: "add", member: "shop-web", path: "shop-web" }]);
  assert.ok(r.yaml.startsWith("# the shop's environment repository — written by hand\n"), "the person's comment stays");
  assert.match(r.yaml, /path: shop-api # the backend/);
  assert.match(r.yaml, /environment:\n {2}compose:/);
  const parsed = parseProjectFile(r.yaml, env);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(Object.keys(parsed.file?.project?.members ?? {}), ["api", "shop-web"]);
  assert.equal(parsed.file?.project?.members["shop-web"]?.branch, "develop");
  assert.equal(parsed.file?.project?.main, "api", "main is the person's");
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), PERSON, "nothing written");
});

test("a member that differs on disk is shown, never rewritten", (t) => {
  const env = envRepo(t);
  fs.rmSync(path.join(env, "shop-api"), { recursive: true });
  checkout(path.join(env, "shop-api"), "https://example.invalid/shop/api-moved.git", "trunk");
  const r = projectInit({ ...base, cwd: env, update: true });
  assert.deepEqual(r.changes, [
    { change: "differs", member: "api", path: "shop-api", key: "remote", file: "https://example.invalid/shop/api.git", disk: "https://example.invalid/shop/api-moved.git" },
    { change: "differs", member: "api", path: "shop-api", key: "branch", file: "main", disk: "trunk" },
  ]);
  assert.equal(r.yaml, PERSON, "a difference alone changes no text");
  const w = projectInit({ ...base, cwd: env, update: true, write: true, expect: r.version as string });
  assert.equal(w.written, false, "nothing to add: nothing written");
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), PERSON);
});

test("--write --update writes only at the version shown; a file edited since is refused untouched", (t) => {
  const env = envRepo(t);
  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git");
  const shown = projectInit({ ...base, cwd: env, update: true });
  assert.throws(() => projectInit({ ...base, cwd: env, update: true, write: true }), (e: { exit?: number; message: string }) => e.exit === 2 && /--expect/.test(e.message));
  const edited = PERSON.replace("role: backend", "role: api");
  fs.writeFileSync(path.join(env, MANIFEST_FILE), edited);
  assert.throws(() => projectInit({ ...base, cwd: env, update: true, write: true, expect: shown.version as string }), (e: { exit?: number; message: string }) => e.exit === 2 && /changed since/.test(e.message));
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), edited);
  const again = projectInit({ ...base, cwd: env, update: true });
  const w = projectInit({ ...base, cwd: env, update: true, write: true, expect: again.version as string });
  assert.equal(w.written, true);
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), again.yaml);
  assert.match(again.yaml, /role: api/);
  assert.deepEqual(fs.readdirSync(env).filter((n) => n.endsWith(".tmp")), []);
  assert.deepEqual(projectInit({ ...base, cwd: env, update: true }).changes, [], "written once: nothing more to add");
});

test("--update with CRLF line ends keeps them", (t) => {
  const crlf = PERSON.replace(/\n/g, "\r\n");
  const env = envRepo(t, crlf);
  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git");
  const r = projectInit({ ...base, cwd: env, update: true });
  assert.ok(r.yaml.includes("\r\n") && !/[^\r]\n/.test(r.yaml), "every line ends in CRLF");
  assert.deepEqual(parseProjectFile(r.yaml.replace(/\r\n/g, "\n"), env).errors, []);
});

test("--update refuses: no file, a file without a project section, a name the file already uses, a symlinked file, a secret", (t) => {
  const bare = path.join(tempDir(t), "bare-environment");
  fs.mkdirSync(bare);
  checkout(path.join(bare, "a"), "https://example.invalid/a.git");
  assert.throws(() => projectInit({ ...base, cwd: bare, update: true }), (e: { exit?: number; message: string }) => e.exit === 2 && /no .* to update/.test(e.message));

  const flat = path.join(tempDir(t), "flat-environment");
  fs.mkdirSync(flat);
  checkout(path.join(flat, "a"), "https://example.invalid/a.git");
  fs.writeFileSync(path.join(flat, MANIFEST_FILE), "schema: 1\nname: flat\nenvironment:\n  compose: { files: [compose.yml] }\n  gateway: { routes: [ { path: /, service: api, port: 80 } ] }\n");
  assert.throws(() => projectInit({ ...base, cwd: flat, update: true }), (e: { exit?: number; message: string }) => e.exit === 2 && /project section/.test(e.message));

  const env = envRepo(t);
  checkout(path.join(env, "elsewhere"), "https://example.invalid/x.git");
  assert.throws(() => projectInit({ ...base, cwd: env, update: true, repos: [{ role: "api", dir: path.join(env, "elsewhere") }] }), (e: { exit?: number; message: string }) => e.exit === 2 && /already/.test(e.message));

  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git");
  const shown = projectInit({ ...base, cwd: env, update: true });
  assert.throws(() => projectInit({ ...base, cwd: env, update: true, write: true, expect: shown.version as string, guard: refusing }), (e: { exit?: number }) => e.exit === 4);
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), PERSON);

  const real = path.join(tempDir(t), "real.yml");
  fs.writeFileSync(real, PERSON);
  fs.rmSync(path.join(env, MANIFEST_FILE));
  let linked = true;
  try {
    fs.symlinkSync(real, path.join(env, MANIFEST_FILE));
  } catch (e) {
    // Windows without the symlink privilege: the case cannot be built there.
    if ((e as NodeJS.ErrnoException).code !== "EPERM") throw e;
    linked = false;
  }
  if (linked) {
    assert.throws(() => projectInit({ ...base, cwd: env, update: true }), (e: { exit?: number; message: string }) => e.exit === 2 && /symlink/.test(e.message));
  }
});

test("without --update an existing file is still never replaced", (t) => {
  const env = envRepo(t);
  assert.throws(() => projectInit({ ...base, cwd: env, write: true }), (e: { exit?: number }) => e.exit === 2);
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), PERSON);
});

test("the text answer names every change and the command that writes it", (t) => {
  const env = envRepo(t);
  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git");
  const r = projectInit({ ...base, cwd: env, update: true });
  const text = projectInitText(r);
  assert.match(text, /add shop-web \(shop-web\)/);
  assert.match(text, new RegExp(`--update --write --expect ${r.version}`));
});

test("CLI: project init --update --json shows, --write --expect writes, --expect without --update is a usage error", (t) => {
  const env = envRepo(t);
  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git");
  const home = tempHome(t);
  const r = run(home, ["project", "init", "--update", "--json"], { cwd: env });
  assert.equal(r.status, 0, r.stderr);
  const shown = json(r);
  assert.equal(shown.update, true);
  assert.deepEqual(shown.changes, [{ change: "add", member: "shop-web", path: "shop-web" }]);
  const w = run(home, ["project", "init", "--update", "--write", `--expect=${shown.version}`, "--json"], { cwd: env });
  assert.equal(w.status, 0, w.stderr);
  assert.equal(json(w).written, true);
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), shown.yaml);
  assert.equal(run(home, ["project", "init", "--expect", "0123456789abcdef"], { cwd: env }).status, 2);
});

test("review: an edit that lands between the version check and the replace is never written over", (t) => {
  const env = envRepo(t);
  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git");
  const shown = projectInit({ ...base, cwd: env, update: true });
  const late = PERSON.replace("role: backend", "role: saved-late");
  assert.throws(
    () => projectInit({ ...base, cwd: env, update: true, write: true, expect: shown.version as string, beforeReplace: () => fs.writeFileSync(path.join(env, MANIFEST_FILE), late) }),
    (e: { exit?: number; message: string }) => e.exit === 2 && /changed while/.test(e.message),
  );
  assert.equal(fs.readFileSync(path.join(env, MANIFEST_FILE), "utf8"), late, "the late edit stays");
  assert.deepEqual(fs.readdirSync(env).filter((n) => n.startsWith(".")), [], "no temp or old file left");
});

test("review: inserted lines take the line end of the members block, not the first CRLF in the file", (t) => {
  const mixed = PERSON.replace("schema: 1\n", "schema: 1\r\n");
  const env = envRepo(t, mixed);
  checkout(path.join(env, "shop-web"), "https://example.invalid/shop/web.git");
  const r = projectInit({ ...base, cwd: env, update: true });
  assert.ok(r.yaml.startsWith(mixed.slice(0, mixed.indexOf("environment:"))), "the text before the insertion is unchanged");
  assert.ok(!r.yaml.slice(mixed.indexOf("environment:") - 60).includes("\r"), "the added member's lines end in LF like the block around them");
});

test("review 2: a file a stopped update left moved aside is named, never proposed over", (t) => {
  const env = envRepo(t);
  // What a process stopped between moving the file aside and publishing the new one leaves behind.
  fs.renameSync(path.join(env, MANIFEST_FILE), path.join(env, `.${MANIFEST_FILE}.123.abc.old`));
  assert.throws(
    () => projectInit({ ...base, cwd: env, update: true }),
    (e: { exit?: number; message: string }) => e.exit === 2 && e.message.includes(`.${MANIFEST_FILE}.123.abc.old`) && /rename it back/.test(e.message),
  );
});

test("review 2: a copy that fails half-way leaves no partial file at the target", (t) => {
  const dir = tempDir(t);
  const tmp = path.join(dir, "new.tmp");
  const target = path.join(dir, MANIFEST_FILE);
  fs.writeFileSync(tmp, "schema: 1\n");
  const noLink = () => {
    throw Object.assign(new Error("no links here"), { code: "EPERM" });
  };
  const halfCopy = (_from: string, to: string) => {
    fs.writeFileSync(to, "sch", { flag: "wx" });
    throw Object.assign(new Error("disk gone"), { code: "EIO" });
  };
  assert.throws(() => publishExclusive(tmp, target, noLink, halfCopy), /disk gone/);
  assert.equal(fs.existsSync(target), false);
});

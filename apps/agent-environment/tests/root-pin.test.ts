// The environment repository's root identity (environment-repository roadmap 5.5a): the device and inode
// of the repository's folder are pinned where it is registered on this machine (setup, project pin), and
// every read refuses a repository whose folder is no longer the pinned one, with the way back named
// (project pin after a real move, project unpin). Nothing here touches the person's real state.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import type { Caller } from "../src/caller.js";
import { MANIFEST_FILE } from "../src/manifest.js";
import { findEnvironmentRepository } from "../src/project.js";
import { checkFolderPin, checkRepositoryPin, pinOnFirstSetup, pinRepository, readPins, unpinRepository } from "../src/root-pin.js";
import { setup } from "../src/setup.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { json, run, tempDir, tempHome } from "./helpers.js";

const WIN = process.platform === "win32";
const PERSON: Caller = { person: true, why: "a test stands in for the person" };
const AGENT: Caller = { person: false, why: "a test stands in for an agent session" };

const PROJECT = `schema: 1\nname: shop\nproject:\n  main: api\n  members:\n    api:\n      path: shop-api\n`;

interface Box {
  readonly root: string;
  readonly home: string;
  readonly env: Record<string, string>;
  /** The folder holding the environment repository, which a swap replaces with a link. */
  readonly parent: string;
  /** The environment repository, as spelled below `parent`. */
  readonly repo: string;
}

function box(t: { after: (fn: () => void) => void }): Box {
  const root = fs.realpathSync.native(tempDir(t, "root-pin-"));
  const home = tempHome(t);
  const parent = path.join(root, "work");
  const repo = path.join(parent, "shop-environment");
  fs.mkdirSync(path.join(repo, "shop-api"), { recursive: true });
  fs.writeFileSync(path.join(repo, MANIFEST_FILE), PROJECT);
  return { root, home, env: { EVENT4U_ENVIRONMENT_HOME: home }, parent, repo };
}

/** A link at `at` to `target`: a junction on Windows (no privilege needed), a symbolic link elsewhere. */
function link(target: string, at: string): void {
  fs.symlinkSync(target, at, WIN ? "junction" : "dir");
}

/** Moves the real folder holding the repository away and puts a link to an attacker's copy in its place. */
function swapParent(b: Box): string {
  const evil = path.join(b.root, "evil");
  fs.mkdirSync(path.join(evil, "shop-environment", "shop-api"), { recursive: true });
  fs.writeFileSync(path.join(evil, "shop-environment", MANIFEST_FILE), PROJECT);
  fs.renameSync(b.parent, path.join(b.root, "work-moved-away"));
  link(evil, b.parent);
  return path.join(evil, "shop-environment");
}

const pinFile = (b: Box): string[] => {
  const dir = path.join(b.home, "roots");
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

test("5.5a: a pinned repository whose parent folder was swapped for a link before the read is refused, naming the way back", (t) => {
  const b = box(t);
  const pinned = json(run(b.home, ["project", "pin", "--dir", b.repo, "--json"]));
  assert.equal(pinned.repository, b.repo);
  assert.equal(pinned.changed, "new");
  assert.match(pinned.pin.ino, /^[0-9]+$/);
  const before = run(b.home, ["project", "--dir", path.join(b.repo, "shop-api"), "--json"]);
  assert.equal(before.status, 0, before.stderr);
  assert.equal(json(before).pin.ino, pinned.pin.ino, "project --json carries the pin a consumer checks again");
  swapParent(b);
  const r = run(b.home, ["project", "--dir", path.join(b.repo, "shop-api"), "--json"]);
  assert.equal(r.status, 2, r.stdout);
  const e = json(r).error;
  assert.equal(e.code, "root-pin-mismatch");
  assert.equal(e.kind, "replaced");
  assert.equal(e.pinned.dir, b.repo);
  assert.equal(e.repin, `agent-environment project pin --dir ${b.repo}`);
  assert.equal(e.unpin, `agent-environment project unpin --dir ${b.repo}`);
  const text = run(b.home, ["project", "--dir", path.join(b.repo, "shop-api")]);
  assert.equal(text.status, 2);
  assert.match(text.stderr, /pinned at .*shop-environment is not the folder there now/);
  assert.match(text.stderr, /agent-environment project pin --dir /);
});

test("5.5a: the same swap is refused for setup before anything is cloned or recorded", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const evilRepo = swapParent(b);
  assert.throws(
    () => setup({ env: b.env, start: b.repo, with: [], guard: guardWrite }),
    (e: { exit?: number; detail?: { code?: string } }) => e.exit === 2 && e.detail?.code === "root-pin-mismatch",
  );
  assert.deepEqual(fs.readdirSync(path.join(evilRepo, "shop-api")), []);
  assert.equal(fs.existsSync(path.join(b.home, "setups")), false);
});

test("5.5a: a repository replaced at its pinned path (a new folder there) is refused", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  fs.renameSync(b.repo, path.join(b.parent, "old"));
  fs.mkdirSync(path.join(b.repo, "shop-api"), { recursive: true });
  fs.writeFileSync(path.join(b.repo, MANIFEST_FILE), PROJECT);
  assert.throws(
    () => findEnvironmentRepository(b.repo, b.env),
    (e: { detail?: { code?: string; kind?: string } }) => e.detail?.code === "root-pin-mismatch" && e.detail?.kind === "replaced",
  );
});

test("5.5a: a moved repository is refused until the person pins it again; an agent may not re-pin", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const moved = path.join(b.root, "elsewhere");
  fs.renameSync(b.repo, moved);
  assert.throws(
    () => findEnvironmentRepository(moved, b.env),
    (e: { detail?: { code?: string; kind?: string; repin?: string } }) => e.detail?.code === "root-pin-mismatch" && e.detail?.kind === "moved" && e.detail?.repin === `agent-environment project pin --dir ${moved}`,
  );
  assert.throws(() => pinRepository({ env: b.env, start: moved, guard: guardWrite, caller: AGENT }), (e: { detail?: { needs?: string } }) => e.detail?.needs === "person");
  const cli = run(b.home, ["project", "pin", "--dir", moved, "--json"], { env: { CLAUDECODE: "1" } });
  assert.equal(cli.status, 2);
  assert.equal(json(cli).error.needs, "person");
  const again = pinRepository({ env: b.env, start: moved, guard: guardWrite, caller: PERSON });
  assert.equal(again.changed, "replaced");
  assert.deepEqual(again.dropped.map((p: { dir: string }) => p.dir), [b.repo]);
  assert.equal(findEnvironmentRepository(moved, b.env)?.dir, moved);
  assert.deepEqual(readPins(b.env).map((p: { dir: string }) => p.dir), [moved]);
});

test("5.5a: unpin is the way out: a person's act; afterwards the repository reads as an unpinned one", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  assert.equal(pinFile(b).length, 1);
  assert.throws(() => unpinRepository({ env: b.env, dir: b.repo, caller: AGENT }), (e: { detail?: { needs?: string } }) => e.detail?.needs === "person");
  fs.rmSync(b.repo, { recursive: true });
  const gone = unpinRepository({ env: b.env, dir: b.repo, caller: PERSON });
  assert.deepEqual(gone.removed.map((p: { dir: string }) => p.dir), [b.repo], "a pin is removable by its path even when the folder is gone");
  assert.equal(pinFile(b).length, 0);
  assert.deepEqual(unpinRepository({ env: b.env, dir: b.repo, caller: PERSON }).removed, []);
  const none = run(b.home, ["project", "unpin", "--dir", b.repo, "--json"], { env: { CLAUDECODE: "1" } });
  assert.equal(none.status, 2, "unpin from an agent session is refused even when nothing is pinned");
});

test("5.5a: setup pins a repository on its first run, never re-pins, and an unpinned repository reads as before", (t) => {
  const b = box(t);
  assert.equal(checkRepositoryPin(b.env, b.repo, b.repo), null);
  const r = setup({ env: b.env, start: b.repo, with: [], guard: guardWrite });
  assert.equal(r.pin?.dir, b.repo);
  assert.equal(r.pinned, true);
  assert.equal(pinFile(b).length, 1);
  const again = setup({ env: b.env, start: b.repo, with: [], guard: guardWrite });
  assert.equal(again.pinned, false);
  assert.equal(again.pin?.ino, r.pin?.ino);
  const view = json(run(b.home, ["project", "--dir", b.repo, "--json"]));
  assert.equal(view.pin.dir, b.repo);
});

test("5.5a: without a pin nothing changes: the swapped parent is read as today (the first registration is trusted)", (t) => {
  const b = box(t);
  const evilRepo = swapParent(b);
  const v = json(run(b.home, ["project", "--dir", b.repo, "--json"]));
  assert.equal(v.repository, evilRepo);
  assert.equal(v.pin, null);
});

test("5.5a: an unreadable pin file is refused with its path, never skipped", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const [name] = pinFile(b);
  fs.writeFileSync(path.join(b.home, "roots", name as string), "{not json");
  assert.throws(() => findEnvironmentRepository(b.repo, b.env), (e: { exit?: number; message: string }) => e.exit === 2 && /roots/.test(e.message) && /delete/.test(e.message));
});

test("5.5a: home lists the roots store with its delete path", (t) => {
  const b = box(t);
  const h = json(run(b.home, ["home", "--json"]));
  const roots = h.stores.find((s: { name: string }) => s.name === "environment-roots");
  assert.ok(roots, JSON.stringify(h.stores.map((s: { name: string }) => s.name)));
  assert.match(roots.delete_path, /agent-environment project unpin/);
});

// Review fixes (Codex, 2026-12-13).

const mismatchOf = (r: { status: number; stdout: string; stderr: string }): { code?: string; kind?: string } => (r.status === 2 ? json(r).error : {});

test("5.5a review: a repository registered through a link is refused when that link is retargeted", (t) => {
  const b = box(t);
  const alias = path.join(b.root, "current");
  link(b.parent, alias);
  const spelled = path.join(alias, "shop-environment");
  const p = pinRepository({ env: b.env, start: spelled, guard: guardWrite, caller: AGENT });
  assert.equal(p.pin.via, spelled);
  const evil = path.join(b.root, "evil");
  fs.mkdirSync(path.join(evil, "shop-environment"), { recursive: true });
  fs.writeFileSync(path.join(evil, "shop-environment", MANIFEST_FILE), PROJECT);
  fs.rmSync(alias, WIN ? { recursive: false } : {});
  link(evil, alias);
  const e = mismatchOf(run(b.home, ["project", "--dir", spelled, "--json"]));
  assert.equal(e.code, "root-pin-mismatch");
  assert.equal(e.kind, "replaced");
});

test("5.5a review: the substitute's file is never read: malformed YAML or a missing start still get the pin's refusal", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const evilRepo = swapParent(b);
  fs.writeFileSync(path.join(evilRepo, MANIFEST_FILE), "project: [unclosed\n");
  assert.equal(mismatchOf(run(b.home, ["project", "--dir", b.repo, "--json"])).code, "root-pin-mismatch");
  assert.equal(mismatchOf(run(b.home, ["project", "--dir", path.join(b.repo, "no-such-member"), "--json"])).code, "root-pin-mismatch");
});

test("5.5a review: plan, doctor, init and project init --update refuse a pinned repository that is another folder now", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const evilRepo = swapParent(b);
  const before = fs.readFileSync(path.join(evilRepo, MANIFEST_FILE), "utf8");
  // Each names the repository by the path as spelled (a process started in the swapped folder gets its real path from
  // the system; there the original folder, if a shell still holds it, is found at its new place and refused as moved).
  const file = path.join(b.repo, MANIFEST_FILE);
  for (const args of [["plan", "--manifest", file], ["doctor", "--manifest", file], ["init", "--out", b.repo, "--force"], ["project", "init", "--update", "--into", b.repo]]) {
    const r = run(b.home, [...args, "--json"], { cwd: b.root });
    assert.equal(mismatchOf(r).code, "root-pin-mismatch", `${args.join(" ")}: ${r.stdout}${r.stderr}`);
  }
  assert.equal(fs.readFileSync(path.join(evilRepo, MANIFEST_FILE), "utf8"), before, "nothing written into the substitute");
});

test("5.5a review: setup never pins a folder other than the one it read, nor replaces a pin made meanwhile", (t) => {
  const b = box(t);
  const seen = { dev: "1", ino: "1" };
  assert.throws(() => pinOnFirstSetup(b.env, guardWrite, b.repo, b.repo, seen), /changed while setup read it/);
  assert.equal(pinFile(b).length, 0);
  // Another run pinned another folder at this path first: setup checks against that pin, never overwrites it.
  const real = pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT }).pin;
  const [name] = pinFile(b);
  fs.writeFileSync(path.join(b.home, "roots", name as string), JSON.stringify({ schema: 1, ...real, ino: `${BigInt(real.ino) + 1n}` }));
  assert.throws(() => pinOnFirstSetup(b.env, guardWrite, b.repo, b.repo, { dev: real.dev, ino: real.ino }), (e: { detail?: { code?: string } }) => e.detail?.code === "root-pin-mismatch");
  assert.equal(JSON.parse(fs.readFileSync(path.join(b.home, "roots", name as string), "utf8")).ino, `${BigInt(real.ino) + 1n}`);
});

test("5.5a review: a re-pin whose write fails keeps the old pin", (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const moved = path.join(b.root, "elsewhere");
  fs.renameSync(b.repo, moved);
  const failing = () => {
    throw new Error("the guard failed");
  };
  assert.throws(() => pinRepository({ env: b.env, start: moved, guard: failing as never, caller: PERSON }));
  assert.deepEqual(readPins(b.env).map((p: { dir: string }) => p.dir), [b.repo]);
});

test("5.5a review: an unreadable pin store refuses, it is never taken for no pins", { skip: WIN || process.getuid?.() === 0 ? "POSIX permissions, not as root" : false }, (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const roots = path.join(b.home, "roots");
  fs.chmodSync(roots, 0o000);
  try {
    assert.throws(() => findEnvironmentRepository(b.repo, b.env), (e: { exit?: number; message: string }) => e.exit === 2 && /could not be read/.test(e.message));
  } finally {
    fs.chmodSync(roots, 0o700);
  }
});

test("5.5a review: a path with a space is one word in the commands the refusal names", (t) => {
  const b = box(t);
  const spaced = path.join(b.root, "my work", "shop-environment");
  fs.mkdirSync(path.join(spaced, "shop-api"), { recursive: true });
  fs.writeFileSync(path.join(spaced, MANIFEST_FILE), PROJECT);
  pinRepository({ env: b.env, start: spaced, guard: guardWrite, caller: AGENT });
  const moved = path.join(b.root, "moved env");
  fs.renameSync(spaced, moved);
  const e = json(run(b.home, ["project", "--dir", moved, "--json"])).error;
  const q = (p: string) => (WIN ? `"${p}"` : `'${p}'`);
  assert.equal(e.repin, `agent-environment project pin --dir ${q(moved)}`);
  assert.equal(e.unpin, `agent-environment project unpin --dir ${q(spaced)}`);
  assert.equal(e.repin_dir, moved);
});

test("5.5a review 2: a target folder that cannot be resolved for another reason than absence is refused, not taken as unpinned", { skip: WIN || process.getuid?.() === 0 ? "POSIX permissions, not as root" : false }, (t) => {
  const b = box(t);
  pinRepository({ env: b.env, start: b.repo, guard: guardWrite, caller: AGENT });
  const locked = path.join(b.root, "locked");
  fs.mkdirSync(path.join(locked, "inner"), { recursive: true });
  fs.chmodSync(locked, 0o000);
  try {
    assert.throws(() => checkFolderPin(b.env, path.join(locked, "inner")), (e: { exit?: number; message: string }) => e.exit === 2 && /could not be read/.test(e.message));
    assert.equal(checkFolderPin(b.env, path.join(b.root, "not-there-yet")), null);
  } finally {
    fs.chmodSync(locked, 0o700);
  }
});

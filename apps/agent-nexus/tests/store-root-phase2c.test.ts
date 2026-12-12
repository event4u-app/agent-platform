// road-to-every-store-kept-inside-its-root 2.8: profile import, rename and the
// legacy-layout move keep every profile below the state root when a folder on
// the way (the provider folder, the profile, its config) is a link (a junction
// on Windows): nothing is copied, written, moved or removed behind it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import type { CredentialStore } from "../src/credentials.js";

const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const HOME = realTmp("asw-p2c-root-");
process.env.AGENT_SWITCH_HOME = HOME;
const P = await import("../src/profiles.js");

const linkDir = (target: string, link: string) => fs.symlinkSync(target, link, "junction");

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out.sort();
}

function reset(): void {
  for (const e of fs.readdirSync(HOME)) fs.rmSync(path.join(HOME, e), { recursive: true, force: true });
}

function fakeStore(cred = "SEED"): CredentialStore {
  return { read: () => cred, readDefault: () => cred, removeEntry: () => true, clearStale() {} };
}

/** A profile's config with one file, made at `<base>/<name>/config`. */
function plantProfile(base: string, name: string): string {
  const cfg = path.join(base, name, "config");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  return cfg;
}

// ---- rename ----

test("2.8 rename: a linked provider folder renames nothing and seeds no credential behind it", () => {
  reset();
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  plantProfile(elsewhere, "old");
  linkDir(elsewhere, path.join(HOME, "claude"));
  const before = filesBelow(elsewhere);
  assert.throws(() => P.renameProfile("claude", "old", "new", fakeStore()), /link/);
  assert.deepEqual(filesBelow(elsewhere), before, "nothing renamed or written behind the link");
});

test("2.8 rename: a profile folder that is a link is refused before it moves", () => {
  reset();
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  plantProfile(elsewhere, "old");
  fs.mkdirSync(path.join(HOME, "claude"), { recursive: true });
  linkDir(path.join(elsewhere, "old"), path.join(HOME, "claude", "old"));
  const before = filesBelow(elsewhere);
  assert.throws(() => P.renameProfile("claude", "old", "new", fakeStore()), /link/);
  assert.deepEqual(filesBelow(elsewhere), before, "no credential seeded behind the link");
  assert.ok(fs.lstatSync(path.join(HOME, "claude", "old")).isSymbolicLink(), "the link stays where it was");
  assert.equal(fs.existsSync(path.join(HOME, "claude", "new")), false);
});

test("2.8 rename: a plain profile still moves and carries its credential", () => {
  reset();
  plantProfile(path.join(HOME, "claude"), "old");
  P.renameProfile("claude", "old", "new", fakeStore("CRED"));
  assert.equal(fs.readFileSync(path.join(P.configDir("claude", "new"), ".credentials.json"), "utf8"), "CRED");
  assert.equal(fs.existsSync(P.profileDir("claude", "old")), false);
});

// ---- legacy-layout move ----

test("2.8 legacy move: a linked claude/ folder gets no copy and the legacy profile stays", () => {
  reset();
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  plantProfile(HOME, "work");
  linkDir(elsewhere, path.join(HOME, "claude"));
  const moved = P.migrateLegacyLayout(fakeStore());
  assert.deepEqual(moved, []);
  assert.deepEqual(filesBelow(elsewhere), [], "nothing copied behind the link");
  assert.ok(fs.existsSync(path.join(HOME, "work", "config", ".claude.json")), "the legacy profile is kept");
  assert.equal(fs.existsSync(path.join(HOME, ".layout-v2")), false, "re-scanned next time");
});

test("2.8 legacy move: a legacy config that is a link is neither copied through nor deleted", () => {
  reset();
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  fs.writeFileSync(path.join(elsewhere, "secret.txt"), "theirs");
  fs.mkdirSync(path.join(HOME, "work"));
  linkDir(elsewhere, path.join(HOME, "work", "config"));
  P.migrateLegacyLayout(fakeStore());
  assert.deepEqual(filesBelow(elsewhere), [path.join(elsewhere, "secret.txt")], "no credential seeded behind the link, nothing removed");
  assert.equal(fs.readFileSync(path.join(elsewhere, "secret.txt"), "utf8"), "theirs");
  const cfg = path.join(HOME, "claude", "work", "config");
  assert.ok(!fs.existsSync(cfg) || !fs.lstatSync(cfg).isSymbolicLink(), "no link carried into the new layout");
});

test("2.8 legacy move: a plain legacy profile still moves", () => {
  reset();
  plantProfile(HOME, "work");
  assert.deepEqual(P.migrateLegacyLayout(fakeStore("FRESH")), ["work"]);
  assert.equal(fs.readFileSync(path.join(HOME, "claude", "work", "config", ".credentials.json"), "utf8"), "FRESH");
  assert.equal(fs.existsSync(path.join(HOME, "work")), false);
});

test("2.8 legacy move: a second launch that finished the move meanwhile keeps its copy", () => {
  reset();
  plantProfile(HOME, "work");
  fs.writeFileSync(path.join(HOME, "work", "config", "note.txt"), "keep me");
  // The other launch passes the same checks and finishes first: its copy lands, the legacy folder goes.
  const racing: CredentialStore = {
    ...fakeStore("RACE"),
    read: () => {
      fs.mkdirSync(path.join(HOME, "claude"), { recursive: true });
      fs.cpSync(path.join(HOME, "work"), path.join(HOME, "claude", "work"), { recursive: true });
      fs.rmSync(path.join(HOME, "work"), { recursive: true });
      return "RACE";
    },
  };
  assert.deepEqual(P.migrateLegacyLayout(racing), []);
  assert.equal(fs.readFileSync(path.join(HOME, "claude", "work", "config", "note.txt"), "utf8"), "keep me", "the other launch's copy is not removed");
});

test("2.8 legacy move: a destination made by someone else meanwhile is left alone", () => {
  reset();
  plantProfile(HOME, "work");
  const racing: CredentialStore = {
    ...fakeStore("RACE"),
    read: () => {
      fs.mkdirSync(path.join(HOME, "claude", "work", "config"), { recursive: true });
      fs.writeFileSync(path.join(HOME, "claude", "work", "config", "theirs.txt"), "theirs");
      return "RACE";
    },
  };
  assert.deepEqual(P.migrateLegacyLayout(racing), []);
  assert.equal(fs.readFileSync(path.join(HOME, "claude", "work", "config", "theirs.txt"), "utf8"), "theirs", "a destination this call did not make is not removed");
  assert.ok(fs.existsSync(path.join(HOME, "work", "config", ".claude.json")), "the legacy profile stays for the user to resolve");
});

test("2.8 legacy move: runs under a lock in the state root and leaves no lock behind", () => {
  reset();
  plantProfile(HOME, "work");
  let held = false;
  const watching: CredentialStore = {
    ...fakeStore("SEED"),
    read: () => {
      held = fs.existsSync(path.join(HOME, ".layout-v2.lock"));
      return "SEED";
    },
  };
  assert.deepEqual(P.migrateLegacyLayout(watching), ["work"]);
  assert.ok(held, "the move ran while the lock was held");
  assert.equal(fs.existsSync(path.join(HOME, ".layout-v2.lock")), false, "the lock is released");
});

// ---- import (through the CLI: it reads the default install from HOME) ----

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `pnpm run build` first (dist/index.js missing)" };

function plantClaudeHome(): string {
  const fakeHome = realTmp("asw-p2c-home-");
  const claude = path.join(fakeHome, ".claude");
  fs.mkdirSync(path.join(claude, "projects", "-repo"), { recursive: true });
  fs.writeFileSync(path.join(claude, "projects", "-repo", "a.jsonl"), "{}\n");
  fs.writeFileSync(path.join(claude, "settings.json"), JSON.stringify({ model: "opus" }));
  fs.writeFileSync(path.join(fakeHome, ".claude.json"), "{}");
  return fakeHome;
}

function runImport(home: string, fakeHome: string, args: string[]) {
  const env = { ...process.env, AGENT_SWITCH_HOME: home, HOME: fakeHome, USERPROFILE: fakeHome };
  return spawnSync("node", [CLI, "import", ...args], { env, encoding: "utf8" });
}

test("2.8 import: a linked claude/ folder gets no copy of the default install", gate, () => {
  const home = realTmp("asw-p2c-imp-");
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  const fakeHome = plantClaudeHome();
  linkDir(elsewhere, path.join(home, "claude"));
  const r = runImport(home, fakeHome, ["imp"]);
  assert.notEqual(r.status, 0, "refused");
  assert.match(r.stderr, /link/);
  assert.deepEqual(filesBelow(elsewhere), [], "nothing copied behind the link");
});

// The profile must not exist yet (`import` refuses an existing one before it copies), so the
// link sits at the profile folder, or at its config as a link to a folder not there yet.
test("2.8 import: a profile folder that is a link (no config/ behind it) gets no copy", gate, () => {
  const home = realTmp("asw-p2c-imp-");
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  const fakeHome = plantClaudeHome();
  fs.mkdirSync(path.join(home, "claude"), { recursive: true });
  linkDir(elsewhere, path.join(home, "claude", "imp"));
  const r = runImport(home, fakeHome, ["imp"]);
  assert.notEqual(r.status, 0, "refused");
  assert.doesNotMatch(r.stderr, /already exists/, "the copy was reached, not the early refusal");
  assert.match(r.stderr, /link/);
  assert.deepEqual(filesBelow(elsewhere), [], "nothing copied behind the link");
});

test("2.8 import: a profile config that is a link to a missing folder is not written through", gate, () => {
  const home = realTmp("asw-p2c-imp-");
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  const fakeHome = plantClaudeHome();
  fs.mkdirSync(path.join(home, "claude", "imp"), { recursive: true });
  linkDir(path.join(elsewhere, "cfg"), path.join(home, "claude", "imp", "config"));
  const r = runImport(home, fakeHome, ["imp"]);
  assert.notEqual(r.status, 0, "refused");
  assert.doesNotMatch(r.stderr, /already exists/, "the copy was reached, not the early refusal");
  assert.match(r.stderr, /link/);
  assert.equal(fs.existsSync(path.join(elsewhere, "cfg")), false, "no folder made behind the link");
  assert.deepEqual(filesBelow(elsewhere), [], "nothing copied behind the link");
});

test("2.8 import: a plain import still copies the install", gate, () => {
  const home = realTmp("asw-p2c-imp-");
  const fakeHome = plantClaudeHome();
  const r = runImport(home, fakeHome, ["imp", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const cfg = path.join(home, "claude", "imp", "config");
  assert.equal(fs.readFileSync(path.join(cfg, "projects", "-repo", "a.jsonl"), "utf8"), "{}\n");
  assert.equal(JSON.parse(fs.readFileSync(path.join(cfg, "settings.json"), "utf8")).model, "opus");
  assert.deepEqual(JSON.parse(r.stdout).notCopied, []);
});

test("2.8 import: a file link in the install is left out and named", gate, (t) => {
  const home = realTmp("asw-p2c-imp-");
  const fakeHome = plantClaudeHome();
  const outside = realTmp("asw-p2c-outside-");
  fs.writeFileSync(path.join(outside, "CLAUDE.md"), "mine");
  try {
    // A file link needs the symlink privilege on Windows (developer mode or admin); a junction cannot point at a file.
    fs.symlinkSync(path.join(outside, "CLAUDE.md"), path.join(fakeHome, ".claude", "CLAUDE.md"), "file");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EPERM" || code === "EACCES") {
      t.skip(`no file symlink could be made here (${code}; on Windows that needs developer mode or admin)`);
      return;
    }
    throw e;
  }
  const r = runImport(home, fakeHome, ["imp", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const cfg = path.join(home, "claude", "imp", "config");
  assert.equal(fs.existsSync(path.join(cfg, "CLAUDE.md")), false, "a link in the install is not copied");
  assert.deepEqual(JSON.parse(r.stdout).notCopied, ["CLAUDE.md"]);
  assert.equal(fs.readFileSync(path.join(outside, "CLAUDE.md"), "utf8"), "mine");
});

// ---- the shared-login marker in the profile folder ----

test("2.8 the shared-login mark is neither written nor removed behind a profile folder that is a link", () => {
  reset();
  const elsewhere = realTmp("asw-p2c-elsewhere-");
  fs.writeFileSync(path.join(elsewhere, P.SHARED_LOGIN_MARKER), "theirs");
  fs.mkdirSync(path.join(HOME, "claude"), { recursive: true });
  linkDir(elsewhere, path.join(HOME, "claude", "linked"));
  assert.throws(() => P.setSharesDefaultLogin("claude", "linked", true), /link/);
  P.setSharesDefaultLogin("claude", "linked", false);
  assert.equal(fs.readFileSync(path.join(elsewhere, P.SHARED_LOGIN_MARKER), "utf8"), "theirs", "the file behind the link is neither replaced nor removed");
});

test("2.8 the shared-login mark is still set and cleared in a plain profile folder", () => {
  reset();
  plantProfile(path.join(HOME, "claude"), "plain");
  const mark = path.join(P.profileDir("claude", "plain"), P.SHARED_LOGIN_MARKER);
  P.setSharesDefaultLogin("claude", "plain", true);
  assert.match(fs.readFileSync(mark, "utf8"), /^imported /);
  P.setSharesDefaultLogin("claude", "plain", false);
  assert.equal(fs.existsSync(mark), false);
});

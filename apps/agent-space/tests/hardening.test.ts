// Review findings of phase 1: locks, symlinks, vault creation, the entry
// writer, option parsing, origins, modes and the build. Each test reproduces
// one finding against the code before its fix.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { SpaceError } from "../src/errors.js";
import { parseEntry, serializeEntry, setBody } from "../src/entry.js";
import { repoValue } from "../src/origin.js";
import { addEntry, editEntry, takeLock } from "../src/store.js";
import { addVault } from "../src/vault.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { APP_DIR, CLI, json, run, tempDir, tempHome, vaultDir } from "./helpers.js";

const POSIX = process.platform !== "win32";
const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

/** Makes a symlink, or returns false where the platform refuses (Windows without the privilege). */
function link(target: string, at: string, type: "dir" | "file" = "dir"): boolean {
  try {
    fs.symlinkSync(target, at, type === "dir" ? "junction" : "file");
    return true;
  } catch {
    assert.equal(process.platform, "win32", "symlink creation failed off Windows");
    return false;
  }
}

const exit3 = (e: unknown): boolean => e instanceof SpaceError && e.exit === 3;

function age(p: string, seconds = 120): void {
  const then = new Date(Date.now() - seconds * 1000);
  fs.utimesSync(p, then, then);
}

function ageLock(lock: string): void {
  for (const e of fs.readdirSync(lock)) age(path.join(lock, e));
  age(lock);
}

// --- 1: a lock that is a symlink is never followed ---------------------------------

test("a .lock symlink to a folder of the home is refused, and that folder survives", (t) => {
  const home = tempHome(t);
  const id = json(run(home, ["add", "--kind", "note", "--title", "keep", "--json"])).id;
  const shared = path.join(vaultDir(home), "shared");
  fs.writeFileSync(path.join(shared, "important.txt"), "do not delete\n");
  const entry = path.join(vaultDir(home), "items", `${id}.md`);
  if (!link(shared, `${entry}.lock`)) return;
  age(shared);
  const before = fs.readFileSync(entry, "utf8");
  const r = run(home, ["edit", id, "--title", "changed"]);
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stderr, /lock/);
  assert.ok(fs.existsSync(path.join(shared, "important.txt")), "the linked folder was deleted");
  assert.equal(fs.readFileSync(entry, "utf8"), before);
});

// --- 2: a lock carries its owner; a writer that lost it writes nothing --------------

test("a writer paused past the lock's age loses it: it aborts and the new holder's edit survives", (t) => {
  const env = { EVENT4U_SPACE_HOME: tempHome(t) };
  const { id, file } = addEntry({ env, vault: "personal", kind: "note", title: "start", guard: guardWrite });
  assert.throws(
    () =>
      editEntry({
        env,
        vault: "personal",
        id,
        change: { title: "A" },
        guard: guardWrite,
        beforeCommit: () => {
          ageLock(`${file}.lock`);
          editEntry({ env, vault: "personal", id, change: { title: "B" }, guard: guardWrite });
        },
      }),
    exit3,
  );
  assert.match(fs.readFileSync(file, "utf8"), /title: B/);
  assert.equal(fs.existsSync(`${file}.lock`), false, "B released its lock");
});

test("a writer that lost its lock neither writes nor removes the new holder's lock", (t) => {
  const env = { EVENT4U_SPACE_HOME: tempHome(t) };
  const e = addEntry({ env, vault: "personal", kind: "note", title: "start", guard: guardWrite });
  const before = fs.readFileSync(e.file, "utf8");
  let b: ReturnType<typeof takeLock> | undefined;
  assert.throws(
    () =>
      editEntry({
        env,
        vault: "personal",
        id: e.id,
        change: { title: "A" },
        guard: guardWrite,
        beforeCommit: () => {
          ageLock(`${e.file}.lock`);
          // B takes the stale lock over and holds it; the entry's bytes do not change.
          b = takeLock(e.vault.root, e.file, e.id);
        },
      }),
    exit3,
  );
  assert.equal(fs.readFileSync(e.file, "utf8"), before, "A wrote without its lock");
  assert.ok(b?.owns(), "A removed B's lock");
  b?.release();
  assert.equal(fs.existsSync(`${e.file}.lock`), false);
});

test("while one writer holds the lock, another one writes nothing", (t) => {
  const env = { EVENT4U_SPACE_HOME: tempHome(t) };
  const { id, file } = addEntry({ env, vault: "personal", kind: "note", title: "start", guard: guardWrite });
  let second: unknown = null;
  editEntry({
    env,
    vault: "personal",
    id,
    change: { title: "A" },
    guard: guardWrite,
    beforeCommit: () => {
      try {
        editEntry({ env, vault: "personal", id, change: { title: "B" }, guard: guardWrite, lockWaitMs: 100 });
        second = "wrote";
      } catch (e) {
        second = e;
      }
      assert.doesNotMatch(fs.readFileSync(file, "utf8"), /title: B/, "B wrote while A held the lock");
    },
  });
  assert.ok(exit3(second), `B: ${String(second)}`);
  assert.match(String((second as Error).message), /another writer/);
  assert.match(fs.readFileSync(file, "utf8"), /title: A/);
});

// --- 7: no endless loop on a lock that cannot be inspected or removed -------------

test("a stale lock that is no lock agent-space made ends in exit 3, never a loop", (t) => {
  if (!POSIX || isRoot) {
    t.diagnostic("needs POSIX permissions and a non-root user; skipped on purpose");
    return;
  }
  const home = tempHome(t);
  const id = json(run(home, ["add", "--kind", "note", "--title", "x", "--json"])).id;
  const lock = path.join(vaultDir(home), "items", `${id}.md.lock`);
  fs.mkdirSync(path.join(lock, "stuck"), { recursive: true });
  fs.chmodSync(path.join(lock, "stuck"), 0o000);
  age(lock);
  try {
    const r = spawnSync(process.execPath, [CLI, "edit", id, "--title", "y"], { env: { ...process.env, EVENT4U_SPACE_HOME: home }, encoding: "utf8", timeout: 20_000 });
    assert.equal(r.status, 3, `status ${r.status} signal ${r.signal}: ${r.stderr}`);
    assert.match(r.stderr, /lock/);
  } finally {
    fs.chmodSync(path.join(lock, "stuck"), 0o700);
  }
});

// --- 3: a zone or vault folder that is a symlink inside the home ------------------

test("a zone folder linked to another vault's shared/ is refused; doctor reports it", (t) => {
  const home = tempHome(t);
  assert.equal(run(home, ["init"]).status, 0);
  assert.equal(run(home, ["vault", "add", "work"]).status, 0);
  const items = path.join(vaultDir(home), "items");
  fs.rmSync(items, { recursive: true });
  if (!link(path.join(vaultDir(home, "work"), "shared"), items)) return;
  const r = run(home, ["add", "--kind", "note", "--title", "private note"]);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /symlink/);
  assert.deepEqual(fs.readdirSync(path.join(vaultDir(home, "work"), "shared")), []);
  const d = json(run(home, ["doctor", "--json"]));
  assert.ok(d.findings.some((f: any) => f.check === "invalid-vault" && f.file === "vaults/personal/items"), JSON.stringify(d.findings));
});

test("a vault folder linked to another vault is refused", (t) => {
  const home = tempHome(t);
  assert.equal(run(home, ["vault", "add", "work"]).status, 0);
  if (!link(vaultDir(home, "work"), vaultDir(home, "alias"))) return;
  const r = run(home, ["add", "--kind", "note", "--title", "x", "--vault", "alias"]);
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(vaultDir(home, "work"), "items")), []);
});

// --- 6: vault.json and vaults/ are never followed through a link ------------------

test("a symlinked vault.json is refused: an outside team: true does not open the vault to team entries", (t) => {
  const home = tempHome(t);
  assert.equal(run(home, ["init"]).status, 0);
  const outside = path.join(tempDir(t, "space-outside-"), "vault.json");
  fs.writeFileSync(outside, JSON.stringify({ schema: 1, name: "personal", team: true }));
  const meta = path.join(vaultDir(home), "vault.json");
  fs.rmSync(meta);
  if (!link(outside, meta, "file")) return;
  const r = run(home, ["add", "--kind", "note", "--title", "x", "--set", "team=true"]);
  assert.equal(r.status, 2, r.stderr);
  assert.deepEqual(fs.readdirSync(path.join(vaultDir(home), "items")), []);
  const d = json(run(home, ["doctor", "--json"]));
  assert.ok(d.findings.some((f: any) => f.check === "invalid-vault"), JSON.stringify(d.findings));
});

test("a symlinked vaults/ is not enumerated: doctor and vault list name nothing outside the home", (t) => {
  const home = tempHome(t);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const outside = tempDir(t, "space-outside-");
  fs.mkdirSync(path.join(outside, "outsidename"));
  if (!link(outside, path.join(home, "vaults"))) return;
  const d = run(home, ["doctor", "--json"]);
  assert.doesNotMatch(d.stdout, /outsidename/);
  assert.ok(json(d).findings.some((f: any) => f.check === "invalid-vault" && f.file === "vaults"), d.stdout);
  const l = run(home, ["vault", "list", "--json"]);
  assert.equal(l.status, 2, l.stdout);
  assert.doesNotMatch(l.stdout, /outsidename/);
});

// --- 4: the vault name passes the guard; git init takes no user config -------------

test("vault add runs the guard over vault.json before anything is created", (t) => {
  const home = tempHome(t);
  const env = { EVENT4U_SPACE_HOME: home };
  const refuse = (store: string) => ({ ok: false as const, store, reason: "secret-found" as const, findings: [{ rule: "stub", kind: "stub", line: 1, column: 1, confidence: "high" as const, masked: "<masked>" }] });
  assert.throws(() => addVault(env, "work", refuse as never), (e: unknown) => e instanceof SpaceError && e.exit === 4);
  assert.equal(fs.existsSync(vaultDir(home, "work")), false);
});

test("git init of a vault takes no branch name, template or setting from the user's git config", (t) => {
  const home = tempHome(t);
  const dir = tempDir(t, "space-gitcfg-");
  const global = path.join(dir, "gitconfig");
  fs.writeFileSync(global, "[init]\n\tdefaultBranch = leaked-global\n");
  const r = run(home, ["vault", "add", "work"], {
    env: { GIT_CONFIG_GLOBAL: global, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "init.defaultBranch", GIT_CONFIG_VALUE_0: "leaked-env" },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(fs.readFileSync(path.join(vaultDir(home, "work"), ".git", "HEAD"), "utf8").trim(), "ref: refs/heads/main");
});

// --- 5: a body after a closing --- without a newline ------------------------------

test("a body added after a closing --- without a newline starts on its own line (LF and CRLF)", () => {
  const lf = "---\nschema: 1\ntitle: t\n---";
  assert.equal(serializeEntry(setBody(parseEntry(lf), "new body")), "---\nschema: 1\ntitle: t\n---\nnew body\n");
  const crlf = "---\r\nschema: 1\r\ntitle: t\r\n---";
  assert.equal(serializeEntry(setBody(parseEntry(crlf), "new body")), "---\r\nschema: 1\r\ntitle: t\r\n---\r\nnew body\r\n");
  assert.equal(serializeEntry(setBody(parseEntry(lf), "")), lf, "an empty body changes nothing");
});

// --- 13: a __proto__ header key is a field like any other -------------------------

test("a __proto__ header key stays a field: shown, and a second one is a duplicate", () => {
  const p = parseEntry('---\nschema: 1\n__proto__: ["x"]\n---\n');
  assert.ok(Object.hasOwn(p.fields, "__proto__"));
  assert.equal(Object.getPrototypeOf(p.fields), Object.prototype);
  assert.equal(JSON.stringify(p.fields), '{"schema":"1","__proto__":["x"]}');
  assert.throws(() => parseEntry("---\n__proto__: a\n__proto__: b\n---\n"), /twice/);
});

test("--set __proto__=… keeps the value as a field", (t) => {
  const home = tempHome(t);
  const a = json(run(home, ["add", "--kind", "note", "--title", "p", "--set", "__proto__=kept", "--json"]));
  assert.equal(a.header.__proto__, "kept");
  assert.equal(json(run(home, ["show", a.id, "--json"])).header.__proto__, "kept");
});

// --- 9: an option never takes the next option as its value -----------------------

test("an option that needs a value refuses the next --option as its value; --x=--y gives one", (t) => {
  const home = tempHome(t);
  const r = run(home, ["add", "--kind", "note", "--title", "--json"]);
  assert.equal(r.status, 2, r.stdout);
  assert.match(r.stderr, /--title needs a value/);
  assert.equal(fs.existsSync(path.join(vaultDir(home), "items")) ? fs.readdirSync(path.join(vaultDir(home), "items")).length : 0, 0);
  const ok = json(run(home, ["add", "--kind", "note", "--title=--json", "--json"]));
  assert.equal(ok.header.title, "--json");
});

test("every command refuses a positional it does not take", (t) => {
  const home = tempHome(t);
  for (const args of [["init", "interveiw"], ["list", "extra"], ["doctor", "x"], ["add", "stray", "--kind", "note", "--title", "t"], ["help", "x"]]) {
    const r = run(home, args);
    assert.equal(r.status, 2, `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /usage/, args.join(" "));
  }
  assert.equal(fs.existsSync(home), false, "a refused command created the home");
});

// --- 10: an origin that decodes to whitespace is refused at input ----------------

test("an origin with a space after decoding is refused at input, with its reason", (t) => {
  assert.throws(() => repoValue("https://github.com/team/my%20repo.git"), /space/);
  // The scp form is not decoded (as in agent-config): its %20 stays and the value is canonical.
  assert.equal(repoValue("git@github.com:team/my%20repo.git"), "github.com/team/my%20repo");
  const home = tempHome(t);
  const r = run(home, ["add", "--kind", "project", "--title", "W", "--repos", "https://github.com/team/my%20repo.git"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /has a space after decoding/);
});

// --- 8: modes are tightened on use -----------------------------------------------

test("a restored home with 0755 folders is tightened to 0700 on the next write", (t) => {
  if (!POSIX) {
    t.diagnostic("Windows: no mode claims (D4), branch skipped on purpose");
    return;
  }
  const home = tempHome(t);
  assert.equal(run(home, ["init"]).status, 0);
  const dirs = [home, path.join(home, "vaults"), vaultDir(home), path.join(vaultDir(home), "items")];
  for (const d of dirs) fs.chmodSync(d, 0o755);
  assert.ok(json(run(home, ["doctor", "--json"])).findings.some((f: any) => f.check === "mode-too-wide"));
  const id = json(run(home, ["add", "--kind", "note", "--title", "m", "--json"])).id;
  for (const d of dirs) assert.equal(fs.statSync(d).mode & 0o777, 0o700, d);
  assert.equal(fs.statSync(path.join(vaultDir(home), "items", `${id}.md`)).mode & 0o777, 0o600);
});

// --- 11: the build runs on Windows script shells -------------------------------

test("the build script needs no POSIX shell command", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(APP_DIR, "package.json"), "utf8"));
  assert.doesNotMatch(pkg.scripts.build, /(^|&&|;)\s*chmod\b/);
  assert.ok(!pkg.files.some((f: string) => f.startsWith("scripts")), "the build helper is not published");
});

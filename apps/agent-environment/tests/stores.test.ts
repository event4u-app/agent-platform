// The home and its stores: every store refuses a secret-shaped value except the
// rendered env files; names never become paths; a symlink is never followed.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { test } from "node:test";

import { homePath } from "../src/home.js";
import { STORES, readStore, storeParts, storeSpec, writeStore } from "../src/stores.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";
import { APP_DIR, json, run, tempDir, tempHome } from "./helpers.js";

// A PEM private-key header: high confidence for the detector, and no real key.
const SECRET = ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" ") + "\nMIIEowIBAAKCAQEA" + "x".repeat(60) + "\n-----END RSA PRIVATE KEY-----\n";
const NAMES: Readonly<Record<string, string[]>> = {
  environments: ["galawork@main"],
  slots: [],
  operations: ["op-1"],
  settings: [],
  "rendered-env": ["galawork@main", "api"],
  templates: ["galawork"],
  setups: ["shop-0123456789ab"],
};

test("the home is $EVENT4U_ENVIRONMENT_HOME, else ~/.event4u/environment", () => {
  assert.equal(homePath({ EVENT4U_ENVIRONMENT_HOME: "/x/y" }), path.resolve("/x/y"));
  assert.match(homePath({}), /[\\/]\.event4u[\\/]environment$/);
});

test("every store but rendered-env refuses a secret-shaped value and leaves no file or folder", (t) => {
  for (const s of STORES) {
    const home = tempHome(t);
    const names = NAMES[s.name] as string[];
    if (s.secrets) {
      const file = writeStore({ env: { EVENT4U_ENVIRONMENT_HOME: home }, store: s.name, names, text: SECRET, guard: guardWrite });
      assert.equal(fs.readFileSync(file, "utf8"), SECRET, `${s.name} keeps what it was given`);
      continue;
    }
    assert.throws(
      () => writeStore({ env: { EVENT4U_ENVIRONMENT_HOME: home }, store: s.name, names, text: SECRET, guard: guardWrite }),
      (e: { exit?: number }) => e.exit === 4,
      `${s.name} refuses`,
    );
    assert.equal(fs.existsSync(home), false, `${s.name}: a refusal creates no home`);
  }
});

test("only the rendered env files are declared to hold secrets", () => {
  assert.deepEqual(STORES.filter((s) => s.secrets).map((s) => s.name), ["rendered-env"]);
});

test("a missing guard refuses every guarded store", (t) => {
  const home = tempHome(t);
  assert.throws(() => writeStore({ env: { EVENT4U_ENVIRONMENT_HOME: home }, store: "settings", names: [], text: "{}\n", guard: undefined }), (e: { exit?: number }) => e.exit === 4);
});

test("a clean text is written below the home, folders 0700 and the file 0600 on POSIX, and read back", (t) => {
  const home = tempHome(t);
  const env = { EVENT4U_ENVIRONMENT_HOME: home };
  const file = writeStore({ env, store: "environments", names: ["galawork@main"], text: '{"schema":1}\n', guard: guardWrite });
  assert.equal(file, path.join(fs.realpathSync.native(home), "environments", "galawork@main", "environment.json"));
  assert.equal(readStore(env, "environments", ["galawork@main"]), '{"schema":1}\n');
  assert.equal(readStore(env, "environments", ["other@main"]), null);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test("a name is never a path: separators, dots and parent steps are refused", () => {
  const spec = storeSpec("environments");
  for (const bad of ["..", ".", "a/b", "a\\b", "", "../x", " x"]) assert.throws(() => storeParts(spec, [bad]), (e: { exit?: number }) => e.exit === 2, JSON.stringify(bad));
  assert.throws(() => storeParts(spec, []), /takes 1 name/);
  assert.deepEqual(storeParts(storeSpec("rendered-env"), ["p@t", "web"]), ["environments", "p@t", "env", "web.env"]);
});

test("a symlinked store folder is refused, nothing written through it", (t) => {
  if (process.platform === "win32") return t.skip("symlinks need privileges on Windows");
  const root = tempDir(t);
  const home = path.join(root, "home");
  const outside = path.join(root, "outside");
  fs.mkdirSync(home, { mode: 0o700 });
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(home, "environments"));
  assert.throws(() => writeStore({ env: { EVENT4U_ENVIRONMENT_HOME: home }, store: "environments", names: ["p@main"], text: "{}\n", guard: guardWrite }), /symlink/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("home lists every store with its path and delete path and creates nothing", (t) => {
  const home = tempHome(t);
  const r = run(home, ["home", "--json"]);
  assert.equal(r.status, 0, r.stderr);
  const j = json(r);
  assert.equal(j.contract, 1);
  assert.equal(j.exists, false);
  assert.deepEqual(j.stores.map((s: { name: string }) => s.name), STORES.map((s) => s.name));
  for (const s of j.stores) assert.ok(s.delete_path.length > 0 && s.path.startsWith(path.resolve(home)), s.name);
  assert.equal(fs.existsSync(home), false);
});

test("store-manifest.json declares every home store with a delete path, and only rendered-env without the guard", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(APP_DIR, "store-manifest.json"), "utf8"));
  const rows = new Map<string, { path: string; delete_path: string; guard: unknown }>(manifest.stores.map((s: { name: string }) => [s.name, s]));
  for (const s of STORES) {
    const row = rows.get(`environment-${s.name}`);
    assert.ok(row, `environment-${s.name} has a row`);
    assert.equal(row.path, [".event4u", "environment", ...s.parts].join("/"));
    assert.ok(row.delete_path.length > 0);
    assert.equal(typeof row.guard === "string", !s.secrets, `${s.name}: guard`);
  }
});

// Review findings B and C.
test("a name ending in a dot or space, or a Windows device name, is refused", () => {
  const spec = storeSpec("environments");
  for (const bad of ["shop@topic.", "shop@topic ", "con", "CON", "nul.json", "Com1", "lpt9.x", "aux"]) assert.throws(() => storeParts(spec, [bad]), (e: { exit?: number }) => e.exit === 2, JSON.stringify(bad));
  for (const good of ["console", "com10", "shop@topic.v2"]) assert.doesNotThrow(() => storeParts(spec, [good]), good);
});

test("a home inside a Git work tree is refused for writing and nothing lands there; reading stays allowed", (t) => {
  for (const marker of ["dir", "file"] as const) {
    const tree = tempDir(t);
    if (marker === "dir") fs.mkdirSync(path.join(tree, ".git"));
    else fs.writeFileSync(path.join(tree, ".git"), "gitdir: /nowhere\n");
    const home = path.join(tree, "sub", "home");
    const env = { EVENT4U_ENVIRONMENT_HOME: home };
    assert.throws(() => writeStore({ env, store: "rendered-env", names: ["p@main", "api"], text: "A=1\n", guard: guardWrite }), (e: { exit?: number; message: string }) => e.exit === 2 && /Git/.test(e.message), marker);
    assert.equal(fs.existsSync(path.join(tree, "sub")), false, `${marker}: nothing created`);
    assert.equal(readStore(env, "rendered-env", ["p@main", "api"]), null);
    fs.mkdirSync(home, { recursive: true });
    assert.throws(() => writeStore({ env, store: "settings", names: [], text: "{}\n", guard: guardWrite }), /Git/, `${marker}: existing home`);
  }
});

test("a home reached through a symlink into a Git work tree is refused", (t) => {
  if (process.platform === "win32") return t.skip("symlinks need privileges on Windows");
  const root = tempDir(t);
  const tree = path.join(root, "tree");
  fs.mkdirSync(path.join(tree, ".git"), { recursive: true });
  fs.symlinkSync(tree, path.join(root, "link"));
  const env = { EVENT4U_ENVIRONMENT_HOME: path.join(root, "link", "home") };
  assert.throws(() => writeStore({ env, store: "settings", names: [], text: "{}\n", guard: guardWrite }), /Git/);
  assert.equal(fs.existsSync(path.join(tree, "home")), false);
});

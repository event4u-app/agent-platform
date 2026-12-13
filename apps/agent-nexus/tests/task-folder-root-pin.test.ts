// The environment repository's root identity on Nexus's side (environment-repository 5.5a): Agent Environment
// pins the repository's folder (device and inode) and `project --json` carries the pin; a start checks the folder
// it acts on against it, so a folder above the root swapped for a link before the start reads the root's path
// gets nothing made behind the link. Without a pin the root is what its path reaches (ADR-012 § what is trusted).
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { confinedRoot, confineTaskFolders, TREES_DIR, type RootIdentity } from "../src/start-choice.js";
import { pinOf } from "../src/task-folder.js";
import { reserveTaskFolder } from "../src/tree-set.js";

const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

interface Box {
  base: string;
  root: string;
  pin: RootIdentity;
  victim: string;
}

/** An environment repository at `<base>/work/shop-environment`, pinned as it is now. */
function box(t: { after: (fn: () => void) => void }): Box {
  const base = realTmp("nx-rootpin-");
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, "work", "shop-environment");
  fs.mkdirSync(root, { recursive: true });
  const st = fs.statSync(root, { bigint: true });
  const victim = path.join(base, "victim", "shop-environment");
  fs.mkdirSync(victim, { recursive: true });
  return { base, root, pin: { dev: String(st.dev), ino: String(st.ino) }, victim };
}

/** The folder above the root moved away and a link to the victim's parent in its place (a junction on Windows). */
function swapParent(b: Box): void {
  const parent = path.dirname(b.root);
  fs.renameSync(parent, `${parent}.moved`);
  fs.symlinkSync(path.dirname(b.victim), parent, "junction");
}

test("5.5a: a task folder is not reserved behind a root whose parent was swapped before the start: the pin refuses it", (t) => {
  const b = box(t);
  swapParent(b);
  const why = reserveTaskFolder(b.root, path.join(b.root, TREES_DIR, "t1"), b.pin);
  assert.match(why ?? "", /^refused: .*shop-environment is not the environment repository Agent Environment pinned/);
  assert.deepEqual(fs.readdirSync(b.victim), [], "nothing made behind the link");
});

test("5.5a: the folders down to a member's place are refused the same way (the tree add's path)", (t) => {
  const b = box(t);
  swapParent(b);
  assert.throws(() => confineTaskFolders(b.root, path.join(b.root, TREES_DIR, "t1", "api"), b.pin), /not the environment repository Agent Environment pinned/);
  assert.throws(() => confinedRoot(b.root, b.pin), /agent-environment project --dir /);
  assert.deepEqual(fs.readdirSync(b.victim), []);
});

test("5.5a: the root that is the pinned one is used; without a pin the path is trusted, as ADR-012 records", (t) => {
  const b = box(t);
  assert.equal(confinedRoot(b.root, b.pin).dir, b.root);
  assert.equal(reserveTaskFolder(b.root, path.join(b.root, TREES_DIR, "t1"), b.pin), null);
  assert.ok(fs.existsSync(path.join(b.root, TREES_DIR, "t1")));
  swapParent(b);
  assert.equal(reserveTaskFolder(b.root, path.join(b.root, TREES_DIR, "t2")), null, "unpinned: the path alone decides");
  assert.ok(fs.existsSync(path.join(b.victim, TREES_DIR, "t2")), "which is what the pin exists to stop");
});

test("5.5a: the pin is read from project --json only when it is a device and an inode in digits", () => {
  assert.deepEqual(pinOf({ dir: "/env", dev: "16777232", ino: "123456789012345678", at: "2026-12-13T00:00:00Z" }), { dev: "16777232", ino: "123456789012345678" });
  for (const bad of [null, undefined, "x", {}, { dev: 1, ino: 2 }, { dev: "1", ino: "" }, { dev: "1", ino: "-2" }, { dev: "a", ino: "2" }]) assert.equal(pinOf(bad), undefined, JSON.stringify(bad));
});

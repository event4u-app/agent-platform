// A write confined to the Nexus root stays there even when a parent folder of
// the target is swapped for a link (a junction on Windows) after the folders
// were checked: the check happens, then someone who can rename entries under
// the root renames `bridge/` (or `voice/`) away and plants a link to elsewhere
// in its place, right before the file is opened. Nothing may land behind it.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { inboxDir, submitMessage } from "../src/bridge/inbox.js";
import { setMute } from "../src/voice/control.js";
import { setVoiceSetting } from "../src/voice/settings.js";
import { confineDir, stillConfined, writeConfined } from "../src/plain-dir.js";
import { makeEvidence, writeEvidenceFile } from "../src/crowd-runs.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));

/** Every regular file below `dir`, so a test can say nothing landed there. */
function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

/**
 * Renames `folder` away and plants a link to `elsewhere` in its place. Windows
 * gets a junction, which needs no privilege; elsewhere the type is ignored.
 */
function swapForLink(folder: string, elsewhere: string): void {
  nodeFs.renameSync(folder, `${folder}.moved`);
  nodeFs.symlinkSync(elsewhere, folder, "junction");
}

/**
 * Runs `fn` with `swap()` done by "another process" right before the first
 * open or write of a `.tmp` / `.partial` file below `under`: after every check
 * the code made of its folders, before its file exists.
 */
async function swappedBeforeOpen<T>(under: string, swap: () => void, fn: () => T | Promise<T>): Promise<T> {
  const realOpen = nodeFs.openSync;
  const realWrite = nodeFs.writeFileSync;
  const realPOpen = nodeFs.promises.open;
  let done = false;
  const maybe = (p: unknown) => {
    if (done || typeof p !== "string" || !p.startsWith(under) || !/\.(tmp|partial)$/.test(p)) return;
    done = true;
    swap();
  };
  nodeFs.openSync = function (this: unknown, p: fs.PathLike, ...rest: unknown[]) {
    maybe(p);
    return (realOpen as (...a: unknown[]) => number).call(this, p, ...rest);
  } as typeof fs.openSync;
  nodeFs.writeFileSync = function (this: unknown, p: fs.PathOrFileDescriptor, ...rest: unknown[]) {
    maybe(p);
    return (realWrite as (...a: unknown[]) => void).call(this, p, ...rest);
  } as typeof fs.writeFileSync;
  nodeFs.promises.open = async function (p: fs.PathLike, ...rest: unknown[]) {
    maybe(p);
    return (realPOpen as (...a: unknown[]) => Promise<fs.promises.FileHandle>)(p, ...rest);
  } as typeof fs.promises.open;
  syncBuiltinESMExports();
  try {
    const out = await fn();
    assert.ok(done, "the swap ran: the code opened a temp file below the root");
    return out;
  } finally {
    nodeFs.openSync = realOpen;
    nodeFs.writeFileSync = realWrite;
    nodeFs.promises.open = realPOpen;
    syncBuiltinESMExports();
  }
}

const KEY = "claude/work/0b6f1c2e-1111-4222-8333-944455556677";

test("a spoken message is not written behind bridge/ swapped for a link after the check", async () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  // The same layout behind the link, so a write that follows it succeeds there.
  fs.mkdirSync(path.join(elsewhere, path.relative(path.join(root, "bridge"), inboxDir(root, KEY))), { recursive: true });
  fs.mkdirSync(inboxDir(root, KEY), { recursive: true });
  await swappedBeforeOpen(
    root,
    () => swapForLink(path.join(root, "bridge"), elsewhere),
    () => assert.throws(() => submitMessage(root, KEY, { text: "spoken words", source: "voice", mode: "voice" }), /symlink|outside|changed/),
  );
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

test("a spoken message is not written behind the chat's own folder swapped for a link after the check", async () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  fs.mkdirSync(inboxDir(root, KEY), { recursive: true });
  await swappedBeforeOpen(
    root,
    () => swapForLink(inboxDir(root, KEY), elsewhere),
    () => assert.throws(() => submitMessage(root, KEY, { text: "spoken words", source: "voice", mode: "voice" }), /symlink|outside|changed/),
  );
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

test("with no swap a spoken message is written as before", () => {
  const root = realTmp("asw-confined-root-");
  const nonce = submitMessage(root, KEY, { text: "spoken words", source: "voice", mode: "voice" });
  const o = JSON.parse(fs.readFileSync(path.join(inboxDir(root, KEY), `${nonce}.json`), "utf8"));
  assert.equal(o.text, "spoken words");
  assert.deepEqual(fs.readdirSync(inboxDir(root, KEY)), [`${nonce}.json`], "no temp file left");
});

test("the mute flag is not written behind voice/ swapped for a link after the check", async () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  fs.mkdirSync(path.join(root, "voice"));
  await swappedBeforeOpen(
    root,
    () => swapForLink(path.join(root, "voice"), elsewhere),
    () => assert.throws(() => setMute(root, true), /symlink|outside|changed/),
  );
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

test("a voice setting is not written behind voice/ swapped for a link after the check", async () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  fs.mkdirSync(path.join(root, "voice"));
  await swappedBeforeOpen(
    path.join(root, "voice"),
    () => swapForLink(path.join(root, "voice"), elsewhere),
    () => assert.throws(() => setVoiceSetting(root, "hint", "on"), /symlink|outside|changed/),
  );
  assert.deepEqual(
    filesBelow(elsewhere).filter((f) => !f.endsWith(".lock")),
    [],
    "nothing but the lock landed behind the link",
  );
});

test("crowd evidence is not written behind crowd-runs/ swapped for a link after the folder was made", { skip: process.platform === "win32" ? "crowd runs are refused on Windows" : false }, () => {
  const state = realTmp("asw-confined-state-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  const file = path.join(state, "crowd.json");
  const id = "cr-20261210-a1b2c3";
  let dir: string;
  try {
    dir = makeEvidence(id, file);
  } catch (e) {
    // The id shape is the store's; take one it accepts.
    throw new Error(`pick a run id makeEvidence accepts: ${(e as Error).message}`);
  }
  fs.mkdirSync(path.join(elsewhere, id));
  swapForLink(path.join(state, "crowd-runs"), elsewhere);
  assert.throws(() => writeEvidenceFile(dir, "command.txt", "secret prompt"), /symlink|outside/);
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

const openHandleSkip = { skip: process.platform === "win32" ? "Windows refuses to rename a folder while a file in it is open, so this swap cannot happen there" : false };

test("writeConfined: a swap between the open and the write leaves no bytes behind the link", openHandleSkip, () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  const c = confineDir(root, ["a", "b"], (d) => `${d} is a symlink`);
  assert.equal(c.dir, path.join(root, "a", "b"));
  assert.equal(stillConfined(c), true);
  fs.mkdirSync(path.join(elsewhere, "b"));
  // fstat runs right after the open: swap there, so the file exists and the folder above it moves.
  const realFstat = nodeFs.fstatSync;
  let swapped = false;
  nodeFs.fstatSync = function (this: unknown, ...a: unknown[]) {
    if (!swapped) {
      swapped = true;
      swapForLink(path.join(root, "a"), elsewhere);
    }
    return (realFstat as (...x: unknown[]) => fs.Stats).apply(this, a);
  } as typeof fs.fstatSync;
  syncBuiltinESMExports();
  try {
    assert.throws(() => writeConfined(c, "out.json", "private"), /symlink|outside|changed/);
  } finally {
    nodeFs.fstatSync = realFstat;
    syncBuiltinESMExports();
  }
  assert.ok(swapped);
  assert.equal(stillConfined(c), false, "the folder is no longer the one checked");
  for (const f of [...filesBelow(elsewhere), ...filesBelow(path.join(root, "a.moved"))]) assert.equal(fs.readFileSync(f, "utf8"), "", `no bytes in ${f}`);
  assert.deepEqual(filesBelow(elsewhere), [], "the empty file it made was removed too");
});

test("writeConfined: a swap right before the rename publishes nothing behind the link and nothing in place", openHandleSkip, () => {
  for (const back of [false, true]) {
    const root = realTmp("asw-confined-root-");
    const elsewhere = realTmp("asw-confined-elsewhere-");
    fs.mkdirSync(path.join(elsewhere, "b"));
    const c = confineDir(root, ["a", "b"], (d) => `${d} is a symlink`);
    // `back`: the link points at the moved folder itself, so the rename by path succeeds through it.
    const target = () => (back ? path.join(root, "a.moved") : elsewhere);
    const realRename = nodeFs.renameSync;
    let swapped = false;
    nodeFs.renameSync = function (this: unknown, from: fs.PathLike, to: fs.PathLike) {
      if (!swapped && String(from).endsWith(".tmp")) {
        swapped = true;
        realRename(path.join(root, "a"), path.join(root, "a.moved"));
        nodeFs.symlinkSync(target(), path.join(root, "a"), "junction");
      }
      return realRename.call(this, from, to);
    } as typeof fs.renameSync;
    syncBuiltinESMExports();
    try {
      assert.throws(() => writeConfined(c, "out.json", "private"));
    } finally {
      nodeFs.renameSync = realRename;
      syncBuiltinESMExports();
    }
    assert.ok(swapped);
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
    for (const f of filesBelow(path.join(root, "a.moved"))) assert.equal(fs.readFileSync(f, "utf8"), "", `no bytes left in ${f}`);
    assert.equal(fs.existsSync(path.join(root, "a.moved", "b", "out.json")), false, "not published");
  }
});

test("writeConfined: writes and replaces a planted link at the target instead of writing through it", () => {
  const root = realTmp("asw-confined-root-");
  const victim = path.join(realTmp("asw-confined-victim-"), "victim");
  fs.writeFileSync(victim, "untouched");
  const c = confineDir(root, ["v"], (d) => `${d} is a symlink`);
  fs.symlinkSync(victim, path.join(c.dir, "out.json"));
  writeConfined(c, "out.json", "mine");
  assert.equal(fs.readFileSync(victim, "utf8"), "untouched");
  assert.equal(fs.lstatSync(path.join(c.dir, "out.json")).isFile(), true);
  assert.equal(fs.readFileSync(path.join(c.dir, "out.json"), "utf8"), "mine");
  assert.deepEqual(fs.readdirSync(c.dir), ["out.json"]);
  assert.throws(() => writeConfined(c, "../escape", "x"), /plain name/);
});

test("confineDir refuses a link among the folders and names it", () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  fs.symlinkSync(elsewhere, path.join(root, "a"), "junction");
  assert.throws(() => confineDir(root, ["a", "b"], (d) => `${d} is a symlink`), /a is a symlink/);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
});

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

import { inboxDir, submitAnswer, submitDraft, submitMessage } from "../src/bridge/inbox.js";
import { clearPending, pendingDir, readPending, writePending } from "../src/bridge/pending.js";
import { setMute } from "../src/voice/control.js";
import { setVoiceSetting } from "../src/voice/settings.js";
import { confineDir, stillConfined, writeConfined } from "../src/plain-dir.js";
import { makeEvidence, writeEvidenceFile } from "../src/crowd-runs.js";
const heldSkip = { skip: process.platform === "win32" ? "the write runs inside the folder held as the working directory, which Windows refuses to rename (tests/confined-held.test.ts measures that refusal), so this swap cannot happen there" : false };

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
    // A plain name is resolved against the working directory: the confined write opens it inside the held folder.
    const abs = typeof p === "string" ? path.resolve(p) : null;
    if (done || abs === null || !abs.startsWith(under) || !/\.(tmp|partial)$/.test(abs)) return;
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

test("a spoken message is not written behind bridge/ swapped for a link after the check", heldSkip, async () => {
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

test("a spoken message is not written behind the chat's own folder swapped for a link after the check", heldSkip, async () => {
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

const typed = (root: string) => submitMessage(root, KEY, { text: "typed words", source: "cli" });
const answer = (root: string) => submitAnswer(root, KEY, { approvalId: "r1", decision: "allow", source: "cli" });
const draft = (root: string) => submitDraft(root, KEY, { text: "draft words", source: "cli" });
const ITEM = { id: "r1", tool: "Bash", summary: "npm test", since: "2026-12-11T00:00:00Z" };

for (const [what, send] of [["a typed message", typed], ["an answer", answer], ["a draft", draft]] as const) {
  test(`${what} is not written behind bridge/ swapped for a link after the check`, heldSkip, async () => {
    const root = realTmp("asw-confined-root-");
    const elsewhere = realTmp("asw-confined-elsewhere-");
    fs.mkdirSync(path.join(elsewhere, path.relative(path.join(root, "bridge"), inboxDir(root, KEY))), { recursive: true });
    fs.mkdirSync(inboxDir(root, KEY), { recursive: true });
    await swappedBeforeOpen(
      root,
      () => swapForLink(path.join(root, "bridge"), elsewhere),
      () => assert.throws(() => send(root), /symlink|outside|changed/),
    );
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  });

  test(`${what} is not written behind the chat's own folder swapped for a link after the check`, heldSkip, async () => {
    const root = realTmp("asw-confined-root-");
    const elsewhere = realTmp("asw-confined-elsewhere-");
    fs.mkdirSync(inboxDir(root, KEY), { recursive: true });
    await swappedBeforeOpen(
      root,
      () => swapForLink(inboxDir(root, KEY), elsewhere),
      () => assert.throws(() => send(root), /symlink|outside|changed/),
    );
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  });

  test(`with no swap ${what} is written as before`, () => {
    const root = realTmp("asw-confined-root-");
    const nonce = send(root);
    const st = fs.statSync(path.join(inboxDir(root, KEY), `${nonce}.json`));
    if (process.platform !== "win32") assert.equal(st.mode & 0o777, 0o600);
    assert.deepEqual(fs.readdirSync(inboxDir(root, KEY)), [`${nonce}.json`], "no temp file left");
  });
}

test("a pending entry is not written behind bridge/ swapped for a link after the check", heldSkip, async () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "pending"));
  fs.mkdirSync(pendingDir(root), { recursive: true });
  await swappedBeforeOpen(
    root,
    () => swapForLink(path.join(root, "bridge"), elsewhere),
    () => assert.throws(() => writePending(root, { key: KEY, pid: process.pid, items: [ITEM] }), /symlink|outside|changed/),
  );
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

test("a pending entry is not written behind pending/ swapped for a link after the check", heldSkip, async () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  fs.mkdirSync(pendingDir(root), { recursive: true });
  await swappedBeforeOpen(
    root,
    () => swapForLink(pendingDir(root), elsewhere),
    () => assert.throws(() => writePending(root, { key: KEY, pid: process.pid, items: [ITEM] }), /symlink|outside|changed/),
  );
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

test("with no swap a pending entry is written, read and cleared as before", () => {
  const root = realTmp("asw-confined-root-");
  writePending(root, { key: KEY, pid: process.pid, items: [ITEM] });
  const names = fs.readdirSync(pendingDir(root));
  assert.equal(names.length, 1, "one file, no temp left");
  assert.match(names[0], /^[0-9a-f]{32}\.json$/);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(pendingDir(root), names[0])).mode & 0o777, 0o600);
  assert.deepEqual(readPending(root).map((f) => f.key), [KEY]);
  clearPending(root, KEY);
  assert.deepEqual(fs.readdirSync(pendingDir(root)), []);
});

test("clearing or pruning pending entries never deletes behind bridge/ swapped for a link", () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  writePending(root, { key: KEY, pid: process.pid, items: [ITEM] });
  writePending(root, { key: "claude/w/dead", pid: 999_999_999, items: [ITEM] });
  // The same files behind the link, as if the folder had simply been moved there.
  fs.cpSync(path.join(root, "bridge"), elsewhere, { recursive: true });
  swapForLink(path.join(root, "bridge"), elsewhere);
  const before = filesBelow(elsewhere).sort();
  assert.equal(before.length, 2);
  clearPending(root, KEY);
  writePending(root, { key: KEY, pid: process.pid, items: [] });
  assert.deepEqual(readPending(root), [], "nothing is read through the link");
  assert.deepEqual(filesBelow(elsewhere).sort(), before, "nothing behind the link was deleted");
});

test("the mute flag is not written behind voice/ swapped for a link after the check", heldSkip, async () => {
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

test("a voice setting is not written behind voice/ swapped for a link after the check", heldSkip, async () => {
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

test("writeConfined: a reader that takes the file right after the rename does not make the write fail", () => {
  const root = realTmp("asw-confined-root-");
  const c = confineDir(root, ["q"], (d) => `${d} is a symlink`);
  const realRename = nodeFs.renameSync;
  const taken = path.join(c.dir, "out.json.taken");
  const out = writeConfined(c, "out.json", "message", {
    rename: (tmp, file) => {
      realRename(tmp, file);
      // The consumer claims it at once, as the bridge does with `.taken`.
      realRename(file, taken);
    },
  });
  assert.equal(out, path.join(c.dir, "out.json"));
  assert.equal(fs.readFileSync(taken, "utf8"), "message", "the claimed file keeps its bytes");
});

test("store-root 3.2: a pending folder swapped for a link during a read surfaces nothing behind it and prunes nothing there", () => {
  const root = realTmp("asw-confined-root-");
  const elsewhere = realTmp("asw-confined-elsewhere-");
  writePending(root, { key: "claude/w/one", pid: process.pid, items: [ITEM] });
  writePending(root, { key: "claude/w/two", pid: process.pid, items: [ITEM] });
  fs.cpSync(pendingDir(root), elsewhere, { recursive: true });
  const before = filesBelow(elsewhere).sort();
  let swapped = false;
  const read = readPending(root, () => {
    if (swapped) return true;
    // The first file was read; the folder is swapped before the second one, which then counts as alive.
    swapForLink(pendingDir(root), elsewhere);
    swapped = true;
    return false;
  });
  assert.ok(swapped, "the swap ran during the read");
  assert.deepEqual(read, [], "nothing behind the link is surfaced");
  assert.deepEqual(filesBelow(elsewhere).sort(), before, "nothing behind the link was removed");
});

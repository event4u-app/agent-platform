import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { Store, storeFile } from "../src/store/store.js";
import { openDriver, StoreUnavailable } from "../src/store/driver.js";
import { conversationEntry, kept, keepOptedOut, libraryAll, libraryEntry, updateConversation, updateLibrary, vaultClear, vaultPrune } from "../src/library.js";
import { eventFile, type HookEventRecord } from "../src/hooks.js";

// road-to-a-window-that-keeps-its-conversation 1.3 (D5, F9): name, pin, tags, archive and keep belong to
// the conversation — read and written at its root key — and a kept conversation is copied to the vault
// with every part. An entry written under a later part before this change is still read (fallback) and
// moves to the root on the next write (migration).

const skip = await openDriver(":memory:").then(
  (d) => (d.close(), false as const),
  (e) => (e instanceof StoreUnavailable ? e.message : (() => { throw e; })()),
);

const ID = { a: "aaaa-1111-0001", b: "bbbb-2222-0002", c: "cccc-3333-0003" };
const KEY = { a: `claude/work/${ID.a}`, b: `claude/work/${ID.b}`, c: `claude/work/${ID.c}` };
const line = (o: object) => JSON.stringify(o) + "\n";
const transcript = (id: string) => line({ type: "user", uuid: `${id}-u`, timestamp: "2026-12-05T10:00:00.000Z", cwd: "/work/fx", sessionId: id, message: { role: "user", content: `prompt ${id}` } });

function home(parts: (keyof typeof ID)[]): { home: string; cfg: string } {
  const h = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "nx-libconv-")));
  const cfg = path.join(h, "claude", "work", "config");
  fs.mkdirSync(path.join(cfg, "projects", "-work-fx"), { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), "{}");
  for (const p of parts) fs.writeFileSync(path.join(cfg, "projects", "-work-fx", `${ID[p]}.jsonl`), transcript(ID[p]));
  return { home: h, cfg };
}

/** Record `child` as cleared from `parent` in the account's hook ring, as the bridge does. */
function clear(h: string, child: string, parent: string): void {
  const ring = eventFile(h, "claude", "work");
  fs.mkdirSync(path.dirname(ring), { recursive: true });
  const rec: HookEventRecord = { event: "SessionStart", sessionId: child, at: "2026-12-05T10:00:00.000Z", lineage: { parent, kind: "cleared", source: "bridge" } as HookEventRecord["lineage"] };
  fs.appendFileSync(ring, line(rec));
}

/** `sessions <action> <arg> [value]` through the library command, in its own process on this home. */
function lib(h: string, action: string, arg: string | undefined, value?: string, flags: Record<string, unknown> = { json: true }): string {
  const mod = new URL("../src/commands/library.js", import.meta.url).href;
  const code = `const { cmdLibrary } = await import(${JSON.stringify(mod)}); await cmdLibrary(${JSON.stringify(action)}, ${JSON.stringify(arg)}, ${JSON.stringify(value)}, ${JSON.stringify(flags)});`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, AGENT_SWITCH_HOME: h }, encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

async function withStore<T>(h: string, f: (s: Store) => T): Promise<T> {
  const s = await Store.open(storeFile(h));
  try {
    return f(s);
  } finally {
    s.close();
  }
}

test("rename, clear, name stays: the name is the conversation's, read the same through the tip and the root", { skip }, async () => {
  const { home: h } = home(["a", "b"]);
  try {
    lib(h, "name", ID.a, "Login rewrite");
    clear(h, ID.b, KEY.a);
    // The tip answers for the conversation; a tag written through it lands on the root.
    const e = JSON.parse(lib(h, "tag", ID.b, "auth"));
    assert.deepEqual([e.key, e.name, e.tags], [KEY.a, "Login rewrite", ["auth"]]);
    await withStore(h, (s) => {
      assert.equal(libraryEntry(s, KEY.b), null, "nothing is stored under the later part");
      const conv = { root: KEY.a, parts: [KEY.a, KEY.b] };
      assert.equal(conversationEntry(s, conv)!.name, "Login rewrite");
      assert.deepEqual(libraryAll(s).map((x) => x.key), [KEY.a]);
    });
    // `sessions library --json`: one entry, the conversation's, with the tip's facts.
    const l = JSON.parse(lib(h, "library", undefined));
    assert.deepEqual(l.entries.map((x: { key: string; name: string }) => [x.key, x.name]), [[KEY.a, "Login rewrite"]]);
  } finally {
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("an entry stored under a later part is read through the conversation and moves to the root on the next write", { skip }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-libmig-"));
  const s = await Store.open(storeFile(root));
  try {
    const conv = { root: KEY.a, parts: [KEY.a, KEY.b, KEY.c] };
    updateLibrary(s, KEY.b, { name: "Old name", addTag: "legacy", archived: true });
    updateLibrary(s, KEY.c, { addTag: "newer" });
    const read = conversationEntry(s, conv)!;
    assert.deepEqual([read.key, read.name, read.tags.sort(), read.archived], [KEY.a, "Old name", ["legacy", "newer"], true]);
    const e = updateConversation(s, conv, { pinned: true });
    assert.deepEqual([e.key, e.name, e.tags.sort(), e.pinned, e.archived], [KEY.a, "Old name", ["legacy", "newer"], true, true]);
    assert.equal(libraryEntry(s, KEY.b), null);
    assert.equal(libraryEntry(s, KEY.c), null);
    assert.deepEqual(libraryAll(s).map((x) => x.key), [KEY.a]);
    // The root's own name wins over a part's.
    updateLibrary(s, KEY.c, { name: "Part name" });
    assert.equal(conversationEntry(s, conv)!.name, "Old name");
  } finally {
    s.close();
  }
});

test("a kept conversation is copied to the vault with every part; restore brings back each part that is gone", { skip }, async () => {
  const { home: h, cfg } = home(["a", "b", "c"]);
  try {
    clear(h, ID.b, KEY.a);
    clear(h, ID.c, ID.b);
    lib(h, "vault", ID.c, undefined, {});
    for (const id of [ID.a, ID.b, ID.c]) assert.ok(fs.existsSync(path.join(h, "vault", "claude", "work", id, "transcript.jsonl")), id);
    await withStore(h, (s) => {
      assert.equal(libraryEntry(s, KEY.a)!.pinned, true, "pinned at the root");
      assert.equal(libraryEntry(s, KEY.c), null);
    });
    // Claude's cleanup takes the two older parts: restoring through any part brings both back.
    for (const id of [ID.a, ID.b]) fs.rmSync(path.join(cfg, "projects", "-work-fx", `${id}.jsonl`));
    lib(h, "vault", ID.c, "restore", {});
    for (const id of [ID.a, ID.b]) assert.equal(fs.readFileSync(path.join(cfg, "projects", "-work-fx", `${id}.jsonl`), "utf8"), transcript(id), id);
  } finally {
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("pinning a conversation copies every part now; the retention rule and a clear treat its parts as the conversation's", { skip }, async () => {
  const { home: h, cfg } = home(["a", "b"]);
  try {
    clear(h, ID.b, KEY.a);
    lib(h, "pin", ID.a);
    for (const id of [ID.a, ID.b]) assert.ok(fs.existsSync(path.join(h, "vault", "claude", "work", id, "transcript.jsonl")), id);
    const conv = { root: KEY.a, parts: [KEY.a, KEY.b] };
    const of = (k: string) => (conv.parts.includes(k) ? conv : { root: k, parts: [k] });
    await withStore(h, (s) => {
      // An age cap of zero would prune every unkept copy: the pinned conversation's parts stay.
      s.db.run("UPDATE vault SET copied_at = ?", new Date(Date.now() - 100 * 86_400_000).toISOString());
      assert.deepEqual(vaultPrune(s, h, { maxAgeDays: 1, maxBytes: null }, Date.now(), of).removed, []);
      const r = vaultClear(s, h, { provider: "claude", account: "work" }, of);
      assert.deepEqual(r.removed.sort(), [KEY.a, KEY.b]);
      assert.deepEqual(r.released, [KEY.a], "the conversation is released once, at its root");
      assert.equal(kept(conversationEntry(s, conv)), false);
      assert.equal(keepOptedOut(s, KEY.a), true);
    });
    assert.ok(fs.existsSync(path.join(cfg, "projects", "-work-fx", `${ID.b}.jsonl`)), "the transcripts stay");
  } finally {
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("review #14: `sessions vault clear` releases the conversation of a part whose copy is the only one left, so the next round does not copy it back", { skip }, async () => {
  const { home: h } = home(["a", "b"]);
  try {
    clear(h, ID.b, KEY.a);
    lib(h, "pin", ID.a);
    // Only B's copy is left in the vault (A's went earlier); the conversation stays pinned at its root A.
    fs.rmSync(path.join(h, "vault", "claude", "work", ID.a), { recursive: true, force: true });
    await withStore(h, (s) => s.db.run("DELETE FROM vault WHERE key = ?", KEY.a));
    const r = JSON.parse(lib(h, "vault", "clear", "work", { yes: true, json: true }));
    assert.deepEqual(r.removed, [KEY.b]);
    assert.deepEqual(r.released, [KEY.a], "removing a part's copy releases its conversation, at the root");
    await withStore(h, (s) => {
      assert.equal(kept(conversationEntry(s, { root: KEY.a, parts: [KEY.a, KEY.b] })), false);
      assert.equal(keepOptedOut(s, KEY.a), true, "the root is opted out of auto-keep");
    });
  } finally {
    fs.rmSync(h, { recursive: true, force: true });
  }
});

test("the name lookups read a name stored under a later part: a ref's title and `sessions --json`'s library", { skip }, async () => {
  const { foldCandidates } = await import("../src/conversation-edges.js");
  const { conversationIndex } = await import("../src/vendor/agent-core/index.js");
  const { libraryFacts } = await import("../src/commands/library.js");
  const idx = conversationIndex([{ parent: KEY.a, child: KEY.b }]);
  const cand = (key: string) => ({ key, title: `${key} title` });
  assert.equal(foldCandidates([cand(KEY.a), cand(KEY.b)], idx, new Map([[KEY.b, "Stored on the tip"]]))[0].title, "Stored on the tip");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-libfacts-"));
  const s = await Store.open(storeFile(root));
  try {
    updateLibrary(s, KEY.b, { name: "Stored on the tip" });
    assert.equal(libraryFacts(s, KEY.a, null, Date.now(), idx(KEY.a)).library!.name, "Stored on the tip");
    assert.equal(libraryFacts(s, KEY.a, null).library, null, "without the conversation only the key itself is read");
  } finally {
    s.close();
  }
});

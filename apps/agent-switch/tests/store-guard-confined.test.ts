// road-to-a-quarantine-kept-inside-its-root 1.2: the store guard's quarantine
// and hit counter stay below Agent Switch's state root when a folder on the way
// is a link (a junction on Windows): nothing lands, is read, is renamed or is
// removed behind it. Mirrors Agent Nexus's tests/store-root-phase2a.test.ts 2.1.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { cleanForStore, onRearm, quarantineState, readGuardHits, rearmGuard, setGuardForTests } from "../src/store-guard.js";
import { guardWrite } from "../src/vendor/secret-guard/index.js";

const WIN = process.platform === "win32";
/** Every fixture folder this file made; removed after each case. */
const made: string[] = [];
const realTmp = (prefix: string) => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
};
/** A folder link: a junction on Windows (no privilege needed), a symlink elsewhere. */
const linkDir = (target: string, link: string) => fs.symlinkSync(target, link, "junction");
/** CRLF-safe: Windows runners may check out or write with CRLF. */
const text = (f: string) => fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n");

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

const broken = () => {
  throw new Error("boom");
};

/** Runs `fn` with the store guard's state root at a fresh folder, then puts both back. */
function withGuardRoot(fn: (root: string) => void): void {
  const before = process.env.AGENT_SWITCH_HOME;
  const root = realTmp("asw-guard-root-");
  process.env.AGENT_SWITCH_HOME = root;
  try {
    fn(root);
  } finally {
    if (before === undefined) delete process.env.AGENT_SWITCH_HOME;
    else process.env.AGENT_SWITCH_HOME = before;
    setGuardForTests(guardWrite);
    // The state root first: removing it drops the link itself, never what it points to.
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("a held write does not land behind guard/ that is a link, and the write is still not stored unguarded", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-guard-elsewhere-");
    linkDir(elsewhere, path.join(root, "guard"));
    setGuardForTests(broken);
    assert.equal(cleanForStore("activity", "switched to work"), null, "nowhere to hold it: dropped, never stored");
    assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
  });
});

test("a held write does not land behind the product's quarantine folder that is a link", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-guard-elsewhere-");
    fs.mkdirSync(path.join(root, "guard", "quarantine"), { recursive: true });
    linkDir(elsewhere, path.join(root, "guard", "quarantine", "agent-switch"));
    setGuardForTests(broken);
    assert.equal(cleanForStore("activity", "switched to work"), null);
    assert.deepEqual(filesBelow(elsewhere), []);
  });
});

test("entries planted behind a linked quarantine folder are neither counted, replayed, renamed nor removed", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-guard-elsewhere-");
    const planted = path.join(elsewhere, "activity.jsonl");
    fs.writeFileSync(planted, JSON.stringify({ at: "x", store: "activity", text: "planted" }) + "\n");
    fs.mkdirSync(path.join(root, "guard", "quarantine"), { recursive: true });
    linkDir(elsewhere, path.join(root, "guard", "quarantine", "agent-switch"));
    const replayed: string[] = [];
    onRearm("activity", (t) => replayed.push(t));
    assert.deepEqual(quarantineState(), { stores: {}, total: 0 });
    const r = rearmGuard();
    assert.equal(r.working, true);
    assert.deepEqual(replayed, []);
    assert.deepEqual(fs.readdirSync(elsewhere), ["activity.jsonl"], "not renamed, not removed");
    assert.match(text(planted), /planted/);
  });
});

test("the hits counter is neither read nor written behind guard/ that is a link", () => {
  withGuardRoot((root) => {
    const elsewhere = realTmp("asw-guard-elsewhere-");
    fs.writeFileSync(path.join(elsewhere, "hits.json"), JSON.stringify({ planted: { count: 9, categories: {}, last: "" } }));
    linkDir(elsewhere, path.join(root, "guard"));
    assert.deepEqual(readGuardHits(), {}, "a read through a link returns nothing");
    setGuardForTests((store) => ({ ok: false, reason: "secret-found", store, findings: [{ kind: "token", start: 0, end: 4 }] }) as never);
    cleanForStore("events", "abcd and more");
    assert.deepEqual(JSON.parse(text(path.join(elsewhere, "hits.json"))), { planted: { count: 9, categories: {}, last: "" } }, "the planted counter is untouched");
    assert.deepEqual(fs.readdirSync(elsewhere), ["hits.json"]);
  });
});

test("the quarantine still holds and replays in a plain folder", () => {
  withGuardRoot((root) => {
    const replayed: string[] = [];
    onRearm("activity", (t) => replayed.push(t));
    setGuardForTests(broken);
    assert.equal(cleanForStore("activity", "switched to work"), null);
    assert.deepEqual(quarantineState(), { stores: { activity: 1 }, total: 1 });
    if (!WIN) assert.equal(fs.statSync(path.join(root, "guard", "quarantine", "agent-switch", "activity.jsonl")).mode & 0o777, 0o600);
    setGuardForTests(guardWrite);
    assert.deepEqual(rearmGuard(), { working: true, replayed: 1, refused: 0, superseded: 0, kept: 0 });
    assert.deepEqual(replayed, ["switched to work"]);
    assert.equal(quarantineState().total, 0);
    assert.deepEqual(fs.readdirSync(path.join(root, "guard", "quarantine", "agent-switch")), [], "the drained file is gone");
  });
});

test("the hits counter is still written and read back in a plain folder", () => {
  withGuardRoot((root) => {
    setGuardForTests((store) => ({ ok: false, reason: "secret-found", store, findings: [{ kind: "token", start: 0, end: 4 }] }) as never);
    cleanForStore("events", "abcd and more");
    assert.equal(readGuardHits().events?.count, 1);
    assert.ok(fs.existsSync(path.join(root, "guard", "hits.json")));
  });
});

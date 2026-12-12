// road-to-every-store-kept-inside-its-root Phase 1: each single writer keeps
// its file below its root (the Nexus state root or a profile's config folder)
// when a folder on the way is a link (a junction on Windows), and the cleanups
// next to them delete nothing through one.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire, syncBuiltinESMExports } from "node:module";

import { AttachmentRefused, STAGING_TTL_MS, cleanStaging, resolveAttachment, stagingDir } from "../src/bridge/attachments.js";
import { prepareCarry, type CarryContext } from "../src/carry.js";
import { moveDesktopSession, type DesktopLocation } from "../src/desktop-sessions.js";
import { applySharing, removeSharing } from "../src/share.js";
import { transferCodexSession } from "../src/sessions.js";

const nodeFs = createRequire(import.meta.url)("node:fs") as typeof fs;
const WIN = process.platform === "win32";
const realTmp = (prefix: string) => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
/** A folder link: a junction on Windows (no privilege needed), a symlink elsewhere. */
const linkDir = (target: string, link: string) => fs.symlinkSync(target, link, "junction");

function filesBelow(dir: string): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesBelow(p));
    else out.push(p);
  }
  return out;
}

// ---- 1.1 staged attachments ----

function attachmentOpts(root: string) {
  const cwd = path.join(root, "repo");
  fs.mkdirSync(cwd, { recursive: true });
  return { cwd, staging: stagingDir(root, "claude/work/s1") };
}

test("1.1 a dropped file is not staged behind attachments/ that is a link", () => {
  const root = realTmp("asw-p1-root-");
  const elsewhere = realTmp("asw-p1-elsewhere-");
  linkDir(elsewhere, path.join(root, "attachments"));
  const o = attachmentOpts(root);
  assert.throws(() => resolveAttachment({ file: { name: "notes.txt", data: Buffer.from("private").toString("base64") } }, o), (e: Error) => e instanceof AttachmentRefused && /link/.test(e.message));
  assert.deepEqual(filesBelow(elsewhere), [], "nothing landed behind the link");
});

test("1.1 a dropped file is not staged behind the session's staging folder that is a link", () => {
  const root = realTmp("asw-p1-root-");
  const elsewhere = realTmp("asw-p1-elsewhere-");
  const o = attachmentOpts(root);
  fs.mkdirSync(path.dirname(o.staging), { recursive: true });
  linkDir(elsewhere, o.staging);
  assert.throws(() => resolveAttachment({ file: { name: "notes.txt", data: Buffer.from("private").toString("base64") } }, o), AttachmentRefused);
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("1.1 staging still works and keeps the same-bytes reuse and the planted-name refusal", () => {
  const root = realTmp("asw-p1-root-");
  const o = attachmentOpts(root);
  const drop = (data: string) => resolveAttachment({ file: { name: "notes.txt", data: Buffer.from(data).toString("base64") } }, o) as { ref: string };
  const first = drop("hello");
  assert.equal(fs.readFileSync(first.ref.slice(1), "utf8"), "hello");
  assert.deepEqual(drop("hello"), first, "the same bytes stage to the same file");
  assert.deepEqual(fs.readdirSync(o.staging), [path.basename(first.ref)], "no temp file left");
  // Other bytes, or a link, already at the name a new file stages to: refused, the planted one left alone.
  const sha = crypto.createHash("sha256").update("other").digest("hex");
  const leaf = path.join(o.staging, `${sha.slice(0, 16)}-notes.txt`);
  fs.writeFileSync(leaf, "planted");
  assert.throws(() => drop("other"), /taken by something else/);
  assert.equal(fs.readFileSync(leaf, "utf8"), "planted");
  const sha2 = crypto.createHash("sha256").update("third").digest("hex");
  const victim = path.join(root, "victim");
  fs.writeFileSync(victim, "third");
  fs.symlinkSync(victim, path.join(o.staging, `${sha2.slice(0, 16)}-notes.txt`));
  assert.throws(() => drop("third"), /taken by something else/, "a link holding the same bytes is not taken as the staged copy");
});

test("1.1 the staging sweep deletes nothing behind attachments/ that is a link", () => {
  const root = realTmp("asw-p1-root-");
  const elsewhere = realTmp("asw-p1-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "abc"));
  const old = path.join(elsewhere, "abc", "old.txt");
  fs.writeFileSync(old, "theirs");
  const past = (Date.now() - STAGING_TTL_MS - 60_000) / 1000;
  fs.utimesSync(old, past, past);
  linkDir(elsewhere, path.join(root, "attachments"));
  assert.equal(cleanStaging(root), 0);
  assert.equal(fs.readFileSync(old, "utf8"), "theirs");
});

test("1.1 the staging sweep deletes nothing behind a session folder that is a link, and still sweeps the rest", () => {
  const root = realTmp("asw-p1-root-");
  const elsewhere = realTmp("asw-p1-elsewhere-");
  const past = (Date.now() - STAGING_TTL_MS - 60_000) / 1000;
  const theirs = path.join(elsewhere, "old.txt");
  fs.writeFileSync(theirs, "theirs");
  fs.utimesSync(theirs, past, past);
  fs.mkdirSync(path.join(root, "attachments", "own"), { recursive: true });
  const mine = path.join(root, "attachments", "own", "old.txt");
  fs.writeFileSync(mine, "mine");
  fs.utimesSync(mine, past, past);
  linkDir(elsewhere, path.join(root, "attachments", "linked"));
  assert.equal(cleanStaging(root), 1);
  assert.equal(fs.existsSync(mine), false);
  assert.equal(fs.readFileSync(theirs, "utf8"), "theirs");
});

// ---- 1.2 carry-over note ----

const carryCtx = (handoffDir: string): CarryContext => ({ key: "claude/work/tip-0001", root: "claude/work/root-0001", provider: "claude", account: "work", sessionId: "tip-0001", cwd: "/work/app", contextTokens: 50_000, handoffDir, env: {} });

test("1.2 the note is not made behind .agent-switch/ (above the handoff folder) that is a link", () => {
  const cfg = realTmp("asw-p1-cfg-");
  const elsewhere = realTmp("asw-p1-elsewhere-");
  fs.mkdirSync(path.join(elsewhere, "handoff"));
  linkDir(elsewhere, path.join(cfg, ".agent-switch"));
  assert.throws(() => prepareCarry("note", carryCtx(path.join(cfg, ".agent-switch", "handoff")), [], {}), /link/);
  assert.deepEqual(filesBelow(elsewhere), [], "no note behind the link");
});

test("1.2 with no link the note file is made where it was", () => {
  const cfg = realTmp("asw-p1-cfg-");
  const dir = path.join(cfg, ".agent-switch", "handoff");
  const out = prepareCarry("note", carryCtx(dir), [], {});
  assert.equal(out.kind, "note");
  assert.equal((out as { notePath: string }).notePath, path.join(dir, "note-root-0001.md"));
  assert.ok(fs.lstatSync(path.join(dir, "note-root-0001.md")).isFile());
});

// ---- 1.3 Desktop session record ----

function desktopFixture() {
  const base = realTmp("asw-p1-desktop-");
  const srcFolder = path.join(base, "source", "claude-code-sessions", "acc-a", "org-a");
  fs.mkdirSync(srcFolder, { recursive: true });
  const metaFile = path.join(srcFolder, "local_0001.json");
  fs.writeFileSync(metaFile, JSON.stringify({ sessionId: "s1" }));
  const loc = { kind: "claude-code-sessions", metaFile } as DesktopLocation;
  const targetDir = path.join(base, "target");
  fs.mkdirSync(targetDir);
  return { loc, metaFile, targetDir };
}

test("1.3 a Desktop session record is not filed behind claude-code-sessions/ that is a link", () => {
  const { loc, metaFile, targetDir } = desktopFixture();
  const elsewhere = realTmp("asw-p1-elsewhere-");
  linkDir(elsewhere, path.join(targetDir, "claude-code-sessions"));
  assert.throws(() => moveDesktopSession(loc, { dir: targetDir, accountUuid: "acc-b", orgUuid: "org-b" }), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.ok(fs.existsSync(metaFile), "the source record stays");
});

test("1.3 with no link the record is moved as before", () => {
  const { loc, metaFile, targetDir } = desktopFixture();
  const out = moveDesktopSession(loc, { dir: targetDir, accountUuid: "acc-b", orgUuid: "org-b" });
  assert.equal(out.metaFile, path.join(targetDir, "claude-code-sessions", "acc-b", "org-b", "local_0001.json"));
  assert.equal(JSON.parse(fs.readFileSync(out.metaFile, "utf8")).sessionId, "s1");
  assert.equal(fs.existsSync(metaFile), false);
});

// ---- 1.4 prompt history backup and unshare copy ----

function shareFixture() {
  const root = realTmp("asw-p1-share-");
  const source = path.join(root, "source");
  const target = path.join(root, "profile", "config");
  fs.mkdirSync(source, { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  return { root, source, target };
}

test("1.4 merging a profile's prompt history writes nothing through a link planted at the merge file", { skip: WIN ? "prompt history is not shared on Windows" : false }, () => {
  const { root, source, target } = shareFixture();
  fs.writeFileSync(path.join(source, "history.jsonl"), '{"display":"a","timestamp":1}\n');
  fs.writeFileSync(path.join(target, "history.jsonl"), '{"display":"b","timestamp":2}\n');
  const victim = path.join(root, "victim");
  fs.writeFileSync(victim, "untouched");
  fs.symlinkSync(victim, path.join(source, "history.jsonl.agent-switch-merge"));
  applySharing(source, target, false);
  assert.equal(fs.readFileSync(victim, "utf8"), "untouched");
  assert.equal(fs.readFileSync(path.join(source, "history.jsonl"), "utf8").split("\n").filter(Boolean).length, 2, "the merge still happened");
  assert.ok(fs.readdirSync(target).some((n) => n.startsWith("history.jsonl.pre-share")), "the original is kept as a backup");
});

test("1.4 unsharing writes the history copy into the profile, never through a link planted at its name", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = shareFixture();
  fs.writeFileSync(path.join(source, "history.jsonl"), "shared\n");
  applySharing(source, target, false);
  assert.ok(fs.lstatSync(path.join(target, "history.jsonl")).isSymbolicLink());
  const victim = path.join(root, "victim");
  fs.writeFileSync(victim, "untouched");
  // Right after the link is removed, someone plants a link at its name.
  const realUnlink = nodeFs.unlinkSync;
  nodeFs.unlinkSync = function (this: unknown, p: fs.PathLike) {
    realUnlink.call(this, p);
    if (String(p) === path.join(target, "history.jsonl")) nodeFs.symlinkSync(victim, p);
  } as typeof fs.unlinkSync;
  syncBuiltinESMExports();
  try {
    const actions = removeSharing(target);
    assert.ok(actions.some((a) => /its copy was not kept/.test(a)), "the lost copy is reported, not swallowed");
  } finally {
    nodeFs.unlinkSync = realUnlink;
    syncBuiltinESMExports();
  }
  assert.equal(fs.readFileSync(victim, "utf8"), "untouched");
});

test("1.4 with no link, unsharing leaves the profile its own copy of the history", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { source, target } = shareFixture();
  fs.writeFileSync(path.join(source, "history.jsonl"), "shared\n");
  applySharing(source, target, false);
  removeSharing(target);
  const st = fs.lstatSync(path.join(target, "history.jsonl"));
  assert.ok(st.isFile() && !st.isSymbolicLink());
  assert.equal(fs.readFileSync(path.join(target, "history.jsonl"), "utf8"), "shared\n");
});

test("1.4 a manifest that is a link is neither read nor written through", () => {
  const { root, target } = shareFixture();
  // The person's own folder link in the profile, named only by a manifest planted as a link.
  const own = path.join(target, "skills");
  fs.symlinkSync(root, own, "junction");
  const planted = path.join(root, "planted.json");
  fs.writeFileSync(planted, JSON.stringify({ links: ["skills"] }));
  fs.symlinkSync(planted, path.join(target, ".agent-switch-shared.json"));
  assert.deepEqual(removeSharing(target), []);
  assert.ok(fs.lstatSync(own).isSymbolicLink(), "the linked manifest was not read, so nothing it names was unlinked");
  assert.deepEqual(JSON.parse(fs.readFileSync(planted, "utf8")).links, ["skills"], "the planted file was not written");
});

test("1.4 a manifest entry that is not a plain name unlinks nothing outside the profile", () => {
  const { root, target } = shareFixture();
  const outsideLink = path.join(root, "outside-link");
  fs.symlinkSync(root, outsideLink, "junction");
  fs.writeFileSync(path.join(target, ".agent-switch-shared.json"), JSON.stringify({ links: ["../../outside-link"] }));
  assert.deepEqual(removeSharing(target), []);
  assert.ok(fs.lstatSync(outsideLink).isSymbolicLink());
});

test("1.4 a prompt history that is a link is not merged into the shared one", { skip: WIN ? "prompt history is not shared on Windows" : false }, () => {
  const { root, source, target } = shareFixture();
  fs.writeFileSync(path.join(source, "history.jsonl"), '{"display":"a","timestamp":1}\n');
  const outside = path.join(root, "outside.jsonl");
  fs.writeFileSync(outside, '{"display":"outside","timestamp":2}\n');
  fs.writeFileSync(path.join(target, "history.jsonl"), '{"display":"b","timestamp":3}\n');
  fs.rmSync(path.join(source, "history.jsonl"));
  fs.symlinkSync(outside, path.join(source, "history.jsonl"));
  assert.throws(() => applySharing(source, target, false), /is a link/);
  assert.equal(fs.readFileSync(outside, "utf8"), '{"display":"outside","timestamp":2}\n');
});

// ---- 1.5 Codex rollout copy ----

function codexFixture() {
  const base = realTmp("asw-p1-codex-");
  const src = path.join(base, "src");
  const rel = path.join("sessions", "2026", "07", "14", "rollout-2026-07-14T10-00-00-0001.jsonl");
  fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
  fs.writeFileSync(path.join(src, rel), '{"type":"session_meta"}\n');
  const tgt = path.join(base, "tgt");
  fs.mkdirSync(tgt);
  return { loc: { configDir: src, rollout: path.join(src, rel), rel }, tgt, rel };
}

test("1.5 a Codex rollout is not copied behind sessions/ that is a link", () => {
  const { loc, tgt } = codexFixture();
  const elsewhere = realTmp("asw-p1-elsewhere-");
  linkDir(elsewhere, path.join(tgt, "sessions"));
  assert.throws(() => transferCodexSession(loc, tgt), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
  assert.ok(fs.existsSync(loc.rollout), "the source rollout stays");
});

test("1.5 a Codex rollout is not copied behind a date folder that is a link", () => {
  const { loc, tgt } = codexFixture();
  const elsewhere = realTmp("asw-p1-elsewhere-");
  fs.mkdirSync(path.join(tgt, "sessions", "2026"), { recursive: true });
  linkDir(elsewhere, path.join(tgt, "sessions", "2026", "07"));
  assert.throws(() => transferCodexSession(loc, tgt), /link/);
  assert.deepEqual(filesBelow(elsewhere), []);
});

test("1.5 with no link the rollout moves as before and a collision is refused", () => {
  const { loc, tgt, rel } = codexFixture();
  const out = transferCodexSession(loc, tgt);
  assert.equal(out.targetJsonl, path.join(tgt, rel));
  assert.equal(fs.readFileSync(path.join(tgt, rel), "utf8"), '{"type":"session_meta"}\n');
  assert.equal(fs.existsSync(loc.rollout), false);
  const again = codexFixture();
  fs.mkdirSync(path.dirname(path.join(again.tgt, rel)), { recursive: true });
  fs.writeFileSync(path.join(again.tgt, rel), "theirs");
  assert.throws(() => transferCodexSession(again.loc, again.tgt), /already has/);
  assert.equal(fs.readFileSync(path.join(again.tgt, rel), "utf8"), "theirs");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  assertValidSessionId,
  cleanupForkVehicle,
  codexSessionCommand,
  codexSessionId,
  deleteSession,
  detectRunningClaudeProfile,
  encodeProjectDir,
  listSessions,
  listCodexSessions,
  locateSession,
  locateCodexSession,
  markLive,
  readSessionHeader,
  restoreSession,
  sharedHistory,
  sweepTrash,
  transferSession,
  transferCodexSession,
} from "../src/sessions.js";
import * as S from "../src/sessions.js";

// A canonical UUID for the delete/restore tests (assertValidSessionId requires one).
const UID = "11111111-1111-4111-8111-111111111111";

// The transfer layer moves OPAQUE transcript blobs between profile config
// dirs. These tests drive the pure file mechanics on seeded fakes — the real
// `claude --resume` semantics are contract-gated (see the roadmap, Phase 2).

const WIN = process.platform === "win32";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "asw-sessions-"));
}

/** Seed a fake transcript; returns its path. First line mimics the metadata
 *  shape ONLY as far as our defensive header read cares (cwd/summary). */
function seedSession(configDir: string, encDir: string, id: string, opts: { cwd?: string; summary?: string; mtimeMs?: number } = {}): string {
  const dir = path.join(configDir, "projects", encDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  const header = JSON.stringify({ cwd: opts.cwd, summary: opts.summary, type: "whatever" });
  // A said word makes it a session the list shows; an empty one is left out.
  fs.writeFileSync(file, `${header}\n{"type":"user","opaque":"blob line 2"}\n`);
  if (opts.mtimeMs !== undefined) fs.utimesSync(file, new Date(opts.mtimeMs), new Date(opts.mtimeMs));
  return file;
}

test("encodeProjectDir replaces every non-alphanumeric with '-' (documented scheme)", () => {
  assert.equal(encodeProjectDir("/Users/me/my project"), "-Users-me-my-project");
  assert.equal(encodeProjectDir("C:\\work\\repo.git"), "C--work-repo-git");
  assert.equal(encodeProjectDir("abc123"), "abc123");
});

test("readSessionHeader finds the cwd past Claude Code's leading metadata lines", () => {
  const root = tmp();
  try {
    // Claude Code 2.1.x opens a transcript with metadata lines that carry no cwd
    // (mode, permission-mode, atis-latch, file-history-snapshot); the first
    // message line is the first one that names the folder.
    const f = path.join(root, "current.jsonl");
    const lines = [
      { type: "mode", mode: "default", sessionId: UID },
      { type: "permission-mode", permissionMode: "default", sessionId: UID },
      { type: "atis-latch", atis: {}, sessionId: UID },
      { type: "file-history-snapshot", messageId: "m1", snapshot: {}, isSnapshotUpdate: false },
      { type: "user", cwd: "/Users/me/code/agent switch", sessionId: UID, message: { role: "user", content: "hi" } },
      { type: "summary", summary: "Fix the folder start" },
    ];
    fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    assert.deepEqual(readSessionHeader(f), { cwd: "/Users/me/code/agent switch", summary: "Fix the folder start" });

    // A broken line in between is skipped, not fatal.
    const mixed = path.join(root, "mixed.jsonl");
    fs.writeFileSync(mixed, `{"type":"mode"}\nnot json\n{"type":"user","cwd":"/w"}\n`);
    assert.deepEqual(readSessionHeader(mixed), { cwd: "/w", summary: null });

    // The read stays inside the 64 KiB cap: a cwd that only appears beyond it is
    // not found (no slurping of a large transcript).
    const late = path.join(root, "late.jsonl");
    fs.writeFileSync(late, `{"type":"mode","pad":"${"p".repeat(70 * 1024)}"}\n{"type":"user","cwd":"/late"}\n`);
    assert.deepEqual(readSessionHeader(late), { cwd: null, summary: null });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("readSessionHeader takes Claude Code's newest ai-title, which lands past the head", () => {
  const root = tmp();
  try {
    // Current Claude Code writes no summary line; it repeats an ai-title record
    // through the transcript, the first one about 1 MB in. The newest wins.
    const pad = (n: number) => JSON.stringify({ type: "assistant", pad: "p".repeat(n) });
    const title = (t: string) => JSON.stringify({ type: "ai-title", aiTitle: t, sessionId: UID });
    const f = path.join(root, "titled.jsonl");
    const lines = [JSON.stringify({ type: "user", cwd: "/repo", sessionId: UID }), pad(80 * 1024), title("First guess"), pad(80 * 1024), title("Import jobs every 15 minutes"), pad(2 * 1024)];
    fs.writeFileSync(f, lines.join("\n") + "\n");
    assert.deepEqual(readSessionHeader(f), { cwd: "/repo", summary: "Import jobs every 15 minutes" });

    // A short transcript holds both in one read; the title outranks a legacy summary.
    const small = path.join(root, "small.jsonl");
    fs.writeFileSync(small, [JSON.stringify({ type: "summary", summary: "old" }), JSON.stringify({ type: "user", cwd: "/s" }), title("New")].join("\n") + "\n");
    assert.deepEqual(readSessionHeader(small), { cwd: "/s", summary: "New" });

    // A blank title is no title.
    const blank = path.join(root, "blank.jsonl");
    fs.writeFileSync(blank, [JSON.stringify({ type: "user", cwd: "/b", summary: "kept" }), title("  ")].join("\n") + "\n");
    assert.deepEqual(readSessionHeader(blank), { cwd: "/b", summary: "kept" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("readSessionHeader: the user's /rename title beats agent-config's refined title, which beats the ai-title (ADR-305)", () => {
  const root = tmp();
  try {
    const pad = (n: number) => JSON.stringify({ type: "assistant", pad: "p".repeat(n) });
    const ai = (t: string) => JSON.stringify({ type: "ai-title", aiTitle: t, sessionId: UID });
    const f = path.join(root, `${UID}.jsonl`);
    const sidecar = path.join(root, `${UID}.agent-title.json`);
    fs.writeFileSync(f, [JSON.stringify({ type: "user", cwd: "/r" }), ai("First prompt guess")].join("\n") + "\n");
    assert.equal(readSessionHeader(f).summary, "First prompt guess");

    fs.writeFileSync(sidecar, JSON.stringify({ schema: 1, session_id: UID, title: "Billing CSV export", revision: 2 }));
    assert.equal(readSessionHeader(f).summary, "Billing CSV export");

    // A /rename lands mid-file and is repeated later; the tail read finds it past the head cap.
    const custom = JSON.stringify({ type: "custom-title", customTitle: "Meine Session", sessionId: UID });
    fs.appendFileSync(f, [pad(80 * 1024), custom, ai("First prompt guess"), pad(80 * 1024), custom].join("\n") + "\n");
    assert.equal(readSessionHeader(f).summary, "Meine Session");

    // agent-config's sessions.auto_title: false hides refined titles (ADR-305).
    const home = path.join(root, "ev");
    fs.mkdirSync(path.join(home, "settings"), { recursive: true });
    const prev = process.env.EVENT4U_CONFIG_HOME;
    process.env.EVENT4U_CONFIG_HOME = home;
    try {
      fs.unlinkSync(path.join(root, `${UID}.jsonl`));
      fs.writeFileSync(f, ai("First prompt guess") + "\n");
      S.resetRefinedTitlesCache();
      assert.equal(readSessionHeader(f).summary, "Billing CSV export");
      fs.writeFileSync(path.join(home, "settings", ".agent-settings.yml"), "personal:\n  ide: x\nsessions:\n  auto_title: false\n");
      S.resetRefinedTitlesCache();
      assert.equal(readSessionHeader(f).summary, "First prompt guess");
    } finally {
      if (prev === undefined) delete process.env.EVENT4U_CONFIG_HOME;
      else process.env.EVENT4U_CONFIG_HOME = prev;
      S.resetRefinedTitlesCache();
    }

    // A broken sidecar degrades to the host title, never to an error.
    const g = path.join(root, "other.jsonl");
    fs.writeFileSync(g, ai("Host title") + "\n");
    fs.writeFileSync(path.join(root, "other.agent-title.json"), "{not json");
    assert.equal(readSessionHeader(g).summary, "Host title");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the refined-title sidecar travels with its session: transfer, fork cleanup, trash, restore, purge", () => {
  const root = tmp();
  try {
    const sidecar = (jsonl: string) => jsonl.replace(/\.jsonl$/, "") + ".agent-title.json";
    const src = path.join(root, "src-cfg");
    const tgt = path.join(root, "tgt-cfg");
    seedSession(src, "-proj", UID, {});
    const loc = locateSession(src, UID)!;
    fs.writeFileSync(sidecar(loc.jsonl), JSON.stringify({ title: "Moved title" }));
    const res = transferSession(loc, tgt, false);
    assert.equal(fs.existsSync(sidecar(loc.jsonl)), false);
    assert.equal(readSessionHeader(res.targetJsonl).summary, "Moved title");

    cleanupForkVehicle(tgt, "-proj", UID);
    assert.equal(fs.existsSync(sidecar(res.targetJsonl)), false);

    const cfg = path.join(root, "cfg");
    seedSession(cfg, "-proj", UID, { cwd: "/proj" });
    const l2 = locateSession(cfg, UID)!;
    fs.writeFileSync(sidecar(l2.jsonl), JSON.stringify({ title: "Trashed title" }));
    const del = deleteSession(l2, { now: 1000 });
    assert.equal(fs.existsSync(sidecar(l2.jsonl)), false);
    restoreSession(cfg, del.trashId!);
    assert.equal(readSessionHeader(l2.jsonl).summary, "Trashed title");

    deleteSession(locateSession(cfg, UID)!, { purge: true });
    assert.equal(fs.existsSync(sidecar(l2.jsonl)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("readSessionHeader reads the legacy first-line header, defensively", () => {
  const root = tmp();
  try {
    const f = seedSession(path.join(root, "cfg"), "-proj", "s1", { cwd: "/proj", summary: "hello" });
    assert.deepEqual(readSessionHeader(f), { cwd: "/proj", summary: "hello" });

    // Unparseable first line → nulls, never a throw (format is version-unstable).
    const bad = path.join(root, "bad.jsonl");
    fs.writeFileSync(bad, "not json at all\n{}\n");
    assert.deepEqual(readSessionHeader(bad), { cwd: null, summary: null });

    // Missing file → nulls.
    assert.deepEqual(readSessionHeader(path.join(root, "gone.jsonl")), { cwd: null, summary: null });

    // A first line larger than the 64 KiB cap counts as unparseable — the read
    // must stay capped (opaque-blob rule), not slurp the file.
    const huge = path.join(root, "huge.jsonl");
    fs.writeFileSync(huge, `{"cwd":"${"x".repeat(70 * 1024)}"}\n`);
    assert.deepEqual(readSessionHeader(huge), { cwd: null, summary: null });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("listSessions orders by mtime (newest first) and respects the limit", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const t = Date.now();
    seedSession(cfg, "-proj-a", "old", { mtimeMs: t - 60_000 });
    seedSession(cfg, "-proj-a", "new", { mtimeMs: t });
    seedSession(cfg, "-proj-b", "mid", { mtimeMs: t - 30_000 });
    // Non-transcript noise must be ignored.
    fs.writeFileSync(path.join(cfg, "projects", "-proj-a", "sessions-index.json"), "{}");

    const rows = listSessions(cfg, 10);
    assert.deepEqual(rows.map((r) => r.sessionId), ["new", "mid", "old"]);
    assert.equal(rows[0].projectDir, "-proj-a");

    assert.equal(listSessions(cfg, 2).length, 2);
    assert.deepEqual(listSessions(path.join(root, "nope"), 5), []); // no projects dir → empty
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("listSessions lists only sessions you can open (owner, 2026-11-24): nothing from a temp folder, nothing empty", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const t = Date.now();
    const seedRun = (encDir: string, id: string, body: string, mtimeMs: number) => {
      const dir = path.join(cfg, "projects", encDir);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${id}.jsonl`);
      fs.writeFileSync(file, body);
      fs.utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
    };
    const said = (entrypoint: string) => `${JSON.stringify({ type: "user", cwd: "/x", entrypoint, message: { role: "user", content: "hi" } })}\n`;
    // AI-council calls put their huge request lines first: no cwd or entrypoint in the head.
    seedRun(encodeProjectDir("/private/var/folders/_s/abc123/T"), "council", `${JSON.stringify({ type: "api-request-blob", data: "x".repeat(70 * 1024) })}\n${said("sdk-cli")}`, t);
    seedRun(encodeProjectDir("/private/var/folders/_s/abc123/T/dl-unopim-1"), "nested", said("sdk-cli"), t - 1_000);
    seedRun(encodeProjectDir("/private/tmp/claude-501/scratchpad/s1-cwd"), "cwd", said("cli"), t - 2_000);
    seedRun(encodeProjectDir("/private/tmp/claude-501/x/scratchpad-readers"), "readers", said("sdk-cli"), t - 3_000);
    seedRun(encodeProjectDir("/fake-os-tmp/work"), "ostmp", said("cli"), t - 4_000);
    // Opened and left before a word was said: nothing to open.
    seedRun("-Users-me-code-app", "empty", `${JSON.stringify({ type: "summary", cwd: "/Users/me/code/app" })}\n`, t - 20 * 60_000);
    // Just started, nothing written yet: a live session, it stays.
    seedRun("-Users-me-code-app", "fresh", "", t - 9_000);
    // The chat bridge runs `claude -p` too: in a real project it is a hosted chat and stays.
    seedRun("-Users-me-code-app", "hosted", said("sdk-cli"), t - 6_000);
    seedRun("-Users-me-code-app", "terminal", said("cli"), t - 7_000);
    seedRun("-Users-me-code-other", "next", said("cli"), t - 8_000);

    // This test's own home sits in the real temp folder, so the temp folders are given here.
    const temp = ["/private/var/folders", "/private/tmp", "/fake-os-tmp"].map(encodeProjectDir);
    assert.deepEqual(listSessions(cfg, 10, undefined, temp).map((r) => r.sessionId), ["hosted", "terminal", "next", "fresh"]);
    // Hidden sessions never take a slot from the cap.
    assert.deepEqual(listSessions(cfg, 2, undefined, temp).map((r) => r.sessionId), ["hosted", "terminal"]);
    // A profile that itself lives in a temp folder is a sandbox: nothing there is hidden, the abandoned empty one aside.
    assert.deepEqual(listSessions(cfg, 10, undefined, [...temp, encodeProjectDir(path.resolve(cfg))]).length, 9);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("markLive marks the newest transcript of a live pid's project dir — nothing else", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const t = Date.now();
    seedSession(cfg, "-live-proj", "older", { mtimeMs: t - 60_000 });
    seedSession(cfg, "-live-proj", "newest", { mtimeMs: t });
    seedSession(cfg, "-other-proj", "elsewhere", { mtimeMs: t });
    // A live session pid file for THIS test process (alive by definition).
    fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(cfg, "sessions", `${process.pid}.json`), "{}");

    const rows = listSessions(cfg, 10);
    markLive(cfg, rows, () => "/live/proj"); // injected cwd → encodes to -live-proj
    const by = Object.fromEntries(rows.map((r) => [r.sessionId, r.live]));
    assert.equal(by.newest, true); // the running session appends to the newest file
    assert.equal(by.older, false); // same dir, but history
    assert.equal(by.elsewhere, false); // different project dir
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("listSessions reads a header only for the rows it returns", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const t = Date.now();
    for (let i = 0; i < 12; i++) seedSession(cfg, `-p${i % 3}`, `s${i}`, { cwd: `/p${i}`, mtimeMs: t - i * 1000 });
    const read: string[] = [];
    const rows = listSessions(cfg, 4, (f) => (read.push(f), readSessionHeader(f)));
    assert.equal(rows.length, 4);
    assert.equal(read.length, 4);
    assert.deepEqual(rows.map((r) => r.sessionId), ["s0", "s1", "s2", "s3"]);
    assert.equal(rows[0].cwd, "/p0");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("markLive trusts the registry's sessionId over the cwd guess, and carries its status", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const t = Date.now();
    // The registry names the OLDER transcript — the cwd guess would pick the newest.
    seedSession(cfg, "-live-proj", "named", { mtimeMs: t - 60_000 });
    seedSession(cfg, "-live-proj", "newest", { mtimeMs: t });
    fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
    fs.writeFileSync(
      path.join(cfg, "sessions", `${process.pid}.json`),
      JSON.stringify({ pid: process.pid, sessionId: "named", status: "busy", statusUpdatedAt: t }),
    );

    const rows = listSessions(cfg, 10);
    markLive(cfg, rows, () => { throw new Error("cwd guess must not run when the registry names the session"); });
    const named = rows.find((r) => r.sessionId === "named")!;
    const newest = rows.find((r) => r.sessionId === "newest")!;
    assert.equal(named.live, true);
    assert.equal(named.hostStatus, "busy");
    assert.equal(named.hostStatusAt, t);
    assert.equal(named.liveSource, "registry");
    assert.equal(newest.live, false);
    assert.equal(newest.hostStatus, undefined);
    assert.equal("hostStatusAt" in newest, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("markLive leaves hostStatusAt out when the registry gives a word but no time", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    seedSession(cfg, "-live-proj", "named", { mtimeMs: Date.now() });
    fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(cfg, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "named", status: "idle" }));
    const rows = listSessions(cfg, 10);
    markLive(cfg, rows, () => null);
    assert.equal(rows[0].hostStatus, "idle");
    assert.equal("hostStatusAt" in rows[0], false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("markLive falls back to the cwd guess for an unreadable registry file", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    seedSession(cfg, "-live-proj", "newest", { mtimeMs: Date.now() });
    fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(cfg, "sessions", `${process.pid}.json`), "{not json");
    const rows = listSessions(cfg, 10);
    markLive(cfg, rows, () => "/live/proj");
    assert.equal(rows[0].live, true);
    assert.equal(rows[0].liveSource, "cwd");
    assert.equal(rows[0].hostStatus, undefined);
    assert.equal("hostStatusAt" in rows[0], false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("locateSession finds the transcript and its checkpoint subdir", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    seedSession(cfg, "-proj", "sid", {});
    assert.equal(locateSession(cfg, "missing"), null);
    let loc = locateSession(cfg, "sid");
    assert.ok(loc);
    assert.equal(loc.projectDir, "-proj");
    assert.equal(loc.checkpointDir, null);

    fs.mkdirSync(path.join(cfg, "projects", "-proj", "sid"), { recursive: true });
    loc = locateSession(cfg, "sid");
    assert.ok(loc?.checkpointDir?.endsWith("sid"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transferSession moves copy→verify→delete; keepSource keeps the original", () => {
  const root = tmp();
  try {
    const src = path.join(root, "src-cfg");
    const tgt = path.join(root, "tgt-cfg");
    seedSession(src, "-proj", "sid", {});
    fs.mkdirSync(path.join(src, "projects", "-proj", "sid"), { recursive: true });
    fs.writeFileSync(path.join(src, "projects", "-proj", "sid", "ckpt"), "x");

    const loc = locateSession(src, "sid")!;
    const res = transferSession(loc, tgt, false);
    assert.equal(fs.existsSync(res.targetJsonl), true); // arrived
    assert.equal(fs.existsSync(loc.jsonl), false); // move: source gone
    assert.equal(fs.existsSync(path.join(tgt, "projects", "-proj", "sid", "ckpt")), true); // checkpoint too
    assert.ok(res.actions.some((a) => a.includes("verified")));

    // keepSource: the source file survives (fork mode).
    const src2 = path.join(root, "src2-cfg");
    const tgt2 = path.join(root, "tgt2-cfg");
    seedSession(src2, "-proj", "sid2", {});
    const loc2 = locateSession(src2, "sid2")!;
    transferSession(loc2, tgt2, true);
    assert.equal(fs.existsSync(loc2.jsonl), true);
    assert.equal(fs.existsSync(path.join(tgt2, "projects", "-proj", "sid2.jsonl")), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transferSession REFUSES a target collision — an existing same-id transcript is never overwritten", () => {
  const root = tmp();
  try {
    const src = path.join(root, "src-cfg");
    const tgt = path.join(root, "tgt-cfg");
    seedSession(src, "-proj", "sid", {});
    seedSession(tgt, "-proj", "sid", { summary: "the target's own truth" });
    const before = fs.readFileSync(path.join(tgt, "projects", "-proj", "sid.jsonl"), "utf8");

    assert.throws(() => transferSession(locateSession(src, "sid")!, tgt, false), /refusing to overwrite/);
    // Both copies untouched.
    assert.equal(fs.readFileSync(path.join(tgt, "projects", "-proj", "sid.jsonl"), "utf8"), before);
    assert.equal(fs.existsSync(path.join(src, "projects", "-proj", "sid.jsonl")), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sharedHistory detects one linked projects/ tree (share on --history)", { skip: WIN ? "POSIX symlinks" : false }, () => {
  const root = tmp();
  try {
    const src = path.join(root, "src-cfg");
    const tgt = path.join(root, "tgt-cfg");
    fs.mkdirSync(path.join(src, "projects"), { recursive: true });
    fs.mkdirSync(tgt, { recursive: true });
    fs.symlinkSync(path.join(src, "projects"), path.join(tgt, "projects"), "dir");
    assert.equal(sharedHistory(src, tgt), true);

    const solo = path.join(root, "solo-cfg");
    fs.mkdirSync(path.join(solo, "projects"), { recursive: true });
    assert.equal(sharedHistory(src, solo), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("cleanupForkVehicle removes the original-id transfer copy (the g02 divergence trap)", () => {
  const root = tmp();
  try {
    const tgt = path.join(root, "tgt-cfg");
    seedSession(tgt, "-proj", "sid", {});
    fs.mkdirSync(path.join(tgt, "projects", "-proj", "sid"), { recursive: true });
    cleanupForkVehicle(tgt, "-proj", "sid");
    assert.equal(fs.existsSync(path.join(tgt, "projects", "-proj", "sid.jsonl")), false);
    assert.equal(fs.existsSync(path.join(tgt, "projects", "-proj", "sid")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------- Codex parity (g03 outcome (a)) ----------------------------------
// Codex sessions are date-partitioned rollout files:
//   <config>/sessions/YYYY/MM/DD/rollout-<ISO8601>-<uuid>.jsonl[.zst]
// with no encoded-cwd dir and no checkpoint subdir. These drive the pure file
// mechanics on seeded fakes (the real `codex resume` semantics are verified by
// scripts/spikes/g03, not re-run here).

const UUID_A = "019f621b-287b-7001-820f-bdfcd4cb21cc";
const UUID_B = "019f6218-a8db-7981-81cd-97b3cfcc8d36";

/** Seed a fake codex rollout under a home; returns its path. */
function seedCodexRollout(
  configDir: string,
  datePath: string,
  ts: string,
  uuid: string,
  opts: { zst?: boolean; mtimeMs?: number; bytes?: string } = {},
): string {
  const dir = path.join(configDir, "sessions", datePath);
  fs.mkdirSync(dir, { recursive: true });
  const ext = opts.zst ? ".jsonl.zst" : ".jsonl";
  const file = path.join(dir, `rollout-${ts}-${uuid}${ext}`);
  fs.writeFileSync(file, opts.bytes ?? `{"type":"session_meta","id":"${uuid}"}\n{"opaque":"blob"}\n`);
  if (opts.mtimeMs !== undefined) fs.utimesSync(file, new Date(opts.mtimeMs), new Date(opts.mtimeMs));
  return file;
}

test("codexSessionId extracts the trailing UUID, never the timestamp", () => {
  assert.equal(codexSessionId(`rollout-2026-07-14T21-29-34-${UUID_A}.jsonl`), UUID_A);
  assert.equal(codexSessionId(`rollout-2026-07-14T21-29-34-${UUID_A}.jsonl.zst`), UUID_A);
  assert.equal(codexSessionId("rollout-2026-07-14T21-29-34.jsonl"), null); // no uuid
  assert.equal(codexSessionId("not-a-rollout.txt"), null);
});

test("listCodexSessions walks the date partitions, newest first, capped", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "codex");
    seedCodexRollout(cfg, "2026/07/12", "2026-07-12T01-00-00", UUID_A, { mtimeMs: 1000 });
    seedCodexRollout(cfg, "2026/07/14", "2026-07-14T02-00-00", UUID_B, { mtimeMs: 3000 });
    const rows = listCodexSessions(cfg, 10);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].sessionId, UUID_B); // newest first
    assert.equal(rows[0].projectDir, path.join("2026", "07", "14"));
    assert.equal(rows[0].cwd, null); // rollout blob never read
    assert.equal(listCodexSessions(cfg, 1).length, 1);
    assert.deepEqual(listCodexSessions(path.join(root, "nope"), 5), []); // no sessions dir → empty
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("listCodexSessions leaves out sessions in a temp folder, like the Claude list (owner, 2026-11-24)", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "codex");
    const meta = (uuid: string, cwd: string) => `${JSON.stringify({ timestamp: "t", type: "session_meta", payload: { id: uuid, cwd, originator: "codex_exec", source: "exec", base_instructions: "x".repeat(300 * 1024) } })}\n`;
    const ids = ["11111111-1111-4111-8111-1111111111a1", "11111111-1111-4111-8111-1111111111a2", "11111111-1111-4111-8111-1111111111a3", "11111111-1111-4111-8111-1111111111a4"];
    // AI-council calls run `codex exec` in the OS temp folder.
    seedCodexRollout(cfg, "2026/11/24", "2026-11-24T13-01-00", ids[0], { mtimeMs: 4000, bytes: meta(ids[0], "/private/var/folders/_s/abc123/T") });
    seedCodexRollout(cfg, "2026/11/24", "2026-11-24T13-02-00", ids[1], { mtimeMs: 3000, bytes: meta(ids[1], "/Users/me/code/app") });
    seedCodexRollout(cfg, "2026/11/24", "2026-11-24T13-03-00", ids[2], { mtimeMs: 2000, bytes: meta(ids[2], "/private/tmp/claude-501/scratchpad") });
    seedCodexRollout(cfg, "2026/11/24", "2026-11-24T13-04-00", ids[3], { mtimeMs: 1000, bytes: meta(ids[3], "/Users/me/code/other") });
    // This test's own home sits in the real temp folder, so the temp folders are given here.
    const temp = ["/private/var/folders", "/private/tmp"].map(encodeProjectDir);
    const rows = listCodexSessions(cfg, 10, temp);
    assert.deepEqual(rows.map((r) => r.cwd), ["/Users/me/code/app", "/Users/me/code/other"]);
    // Hidden sessions never take a slot from the cap.
    assert.deepEqual(listCodexSessions(cfg, 1, temp).map((r) => r.cwd), ["/Users/me/code/app"]);
    // A profile that itself lives in a temp folder is a sandbox: nothing there is hidden.
    assert.equal(listCodexSessions(cfg, 10, [...temp, encodeProjectDir(path.resolve(cfg))]).length, 4);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("locateCodexSession finds the rollout by id and preserves its relative path", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "codex");
    seedCodexRollout(cfg, "2026/07/14", "2026-07-14T02-00-00", UUID_A);
    assert.equal(locateCodexSession(cfg, "missing"), null);
    const loc = locateCodexSession(cfg, UUID_A);
    assert.ok(loc);
    assert.equal(loc!.rel, path.join("sessions", "2026", "07", "14", `rollout-2026-07-14T02-00-00-${UUID_A}.jsonl`));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transferCodexSession moves copy→verify→delete, preserving the date partition", () => {
  const root = tmp();
  try {
    const src = path.join(root, "src");
    const tgt = path.join(root, "tgt");
    const srcFile = seedCodexRollout(src, "2026/07/14", "2026-07-14T02-00-00", UUID_A, { bytes: "line1\nline2\n" });
    const loc = locateCodexSession(src, UUID_A)!;
    const res = transferCodexSession(loc, tgt);
    const tgtFile = path.join(tgt, "sessions", "2026", "07", "14", `rollout-2026-07-14T02-00-00-${UUID_A}.jsonl`);
    assert.equal(res.targetJsonl, tgtFile);
    assert.equal(fs.existsSync(tgtFile), true); // copied to same relative path
    assert.equal(fs.existsSync(srcFile), false); // source removed (move)
    assert.equal(fs.readFileSync(tgtFile, "utf8"), "line1\nline2\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transferCodexSession REFUSES a target collision — never overwrites a same-id rollout", () => {
  const root = tmp();
  try {
    const src = path.join(root, "src");
    const tgt = path.join(root, "tgt");
    seedCodexRollout(src, "2026/07/14", "2026-07-14T02-00-00", UUID_A);
    seedCodexRollout(tgt, "2026/07/14", "2026-07-14T02-00-00", UUID_A); // same rel path already there
    const loc = locateCodexSession(src, UUID_A)!;
    assert.throws(() => transferCodexSession(loc, tgt), /refusing to overwrite/);
    assert.equal(fs.existsSync(loc.rollout), true); // source untouched on refusal
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------- per-session delete / restore / sweep -----------------------------

test("assertValidSessionId accepts a UUID and rejects traversal / non-UUID ids", () => {
  assertValidSessionId(UID); // no throw
  for (const bad of ["../../etc/passwd", "a/b", "..", "", "abc12345", `${UID}/x`]) {
    assert.throws(() => assertValidSessionId(bad), /invalid session id/);
  }
});

test("deleteSession (trash) relocates transcript + checkpoint + manifest; restoreSession round-trips", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    seedSession(cfg, "-proj", UID, { cwd: "/proj" });
    fs.mkdirSync(path.join(cfg, "projects", "-proj", UID), { recursive: true }); // checkpoint dir
    fs.writeFileSync(path.join(cfg, "projects", "-proj", UID, "ckpt"), "x");

    const loc = locateSession(cfg, UID)!;
    const res = deleteSession(loc, { now: 1000 });
    assert.equal(res.mode, "trash");
    assert.equal(res.trashId, `1000-${UID}`);
    assert.equal(fs.existsSync(loc.jsonl), false); // source gone
    assert.equal(fs.existsSync(loc.checkpointDir!), false);

    const dest = path.join(cfg, ".agent-switch-trash", `1000-${UID}`);
    assert.equal(fs.existsSync(path.join(dest, "projects", "-proj", `${UID}.jsonl`)), true);
    assert.equal(fs.existsSync(path.join(dest, "projects", "-proj", UID, "ckpt")), true);
    assert.equal(fs.existsSync(path.join(dest, "manifest.json")), true);

    const r = restoreSession(cfg, res.trashId!);
    assert.equal(fs.existsSync(r.restored), true);
    assert.equal(fs.existsSync(path.join(cfg, "projects", "-proj", `${UID}.jsonl`)), true);
    assert.equal(fs.existsSync(path.join(cfg, "projects", "-proj", UID, "ckpt")), true);
    assert.equal(fs.existsSync(dest), false); // trash entry consumed
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("deleteSession (purge) removes transcript + checkpoint irreversibly, no trash", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    seedSession(cfg, "-proj", UID);
    fs.mkdirSync(path.join(cfg, "projects", "-proj", UID), { recursive: true });
    fs.writeFileSync(path.join(cfg, "projects", "-proj", UID, "ckpt"), "x");
    const loc = locateSession(cfg, UID)!;
    const res = deleteSession(loc, { purge: true });
    assert.equal(res.mode, "purge");
    assert.equal(res.residue.length, 0);
    assert.equal(fs.existsSync(loc.jsonl), false);
    assert.equal(fs.existsSync(loc.checkpointDir!), false);
    assert.equal(fs.existsSync(path.join(cfg, ".agent-switch-trash")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("deleteSession succeeds and restores when there is no checkpoint dir", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    seedSession(cfg, "-proj", UID);
    const loc = locateSession(cfg, UID)!;
    assert.equal(loc.checkpointDir, null);
    const res = deleteSession(loc, { now: 2000 });
    assert.equal(fs.existsSync(loc.jsonl), false);
    restoreSession(cfg, res.trashId!);
    assert.equal(fs.existsSync(path.join(cfg, "projects", "-proj", `${UID}.jsonl`)), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("deleteSession refuses a transcript that resolves OUTSIDE the profile tree", { skip: WIN ? "POSIX symlinks" : false }, () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const outside = path.join(root, "outside.jsonl");
    fs.writeFileSync(outside, "secret\n");
    const projDir = path.join(cfg, "projects", "-proj");
    fs.mkdirSync(projDir, { recursive: true });
    fs.symlinkSync(outside, path.join(projDir, `${UID}.jsonl`));
    const loc = locateSession(cfg, UID)!;
    assert.throws(() => deleteSession(loc, { purge: true }), /outside/);
    assert.equal(fs.existsSync(outside), true); // never touched
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sweepTrash reports the session ids it swept", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const trash = path.join(cfg, ".agent-switch-trash");
    fs.mkdirSync(path.join(trash, `1000-${UID}`), { recursive: true });
    fs.mkdirSync(path.join(trash, `9000000000000-${UID.replace(/^./, "9")}`), { recursive: true });
    const seen: string[] = [];
    assert.equal(sweepTrash(cfg, 1000 + 8 * 24 * 60 * 60 * 1000, undefined, (id) => seen.push(id)), 1);
    assert.deepEqual(seen, [UID]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("sweepTrash drops entries older than the TTL, keeps fresh ones", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const trash = path.join(cfg, ".agent-switch-trash");
    fs.mkdirSync(path.join(trash, `1000-${UID}`), { recursive: true }); // old
    fs.mkdirSync(path.join(trash, `9000000000000-${UID}`), { recursive: true }); // fresh
    const now = 1000 + 8 * 24 * 60 * 60 * 1000; // 8 days past the old entry
    assert.equal(sweepTrash(cfg, now), 1);
    assert.equal(fs.existsSync(path.join(trash, `1000-${UID}`)), false);
    assert.equal(fs.existsSync(path.join(trash, `9000000000000-${UID}`)), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("codexSessionCommand maps the native archive/delete/unarchive verbs", () => {
  assert.deepEqual(codexSessionCommand("archive", UID), ["archive", UID]);
  assert.deepEqual(codexSessionCommand("delete", UID), ["delete", UID]);
  assert.deepEqual(codexSessionCommand("unarchive", UID), ["unarchive", UID]);
});

// ---------- detectRunningClaudeProfile (rebind config-home auto-detection) ----

test("detectRunningClaudeProfile returns the single profile whose session is live", () => {
  const live = new Map<string, number[]>([["work", [1234]]]); // only 'work' has a live pid
  const r = detectRunningClaudeProfile(
    ["work", "privat", "test"],
    (p) => `/cfg/${p}`,
    (dir) => live.get(dir.replace("/cfg/", "")) ?? [],
  );
  assert.deepEqual(r, { kind: "single", profile: "work" });
});

test("detectRunningClaudeProfile reports ambiguity when more than one profile is running", () => {
  const r = detectRunningClaudeProfile(
    ["work", "privat"],
    (p) => `/cfg/${p}`,
    () => [999], // every profile looks live
  );
  assert.deepEqual(r, { kind: "ambiguous", profiles: ["work", "privat"] });
});

test("detectRunningClaudeProfile returns none when no profile has a live session", () => {
  const r = detectRunningClaudeProfile(["work", "privat"], (p) => `/cfg/${p}`, () => []);
  assert.deepEqual(r, { kind: "none" });
});

test("detectRunningClaudeProfile maps each profile through configDirOf", () => {
  const seen: string[] = [];
  detectRunningClaudeProfile(["a", "b"], (p) => `/home/${p}/.claude`, (dir) => {
    seen.push(dir);
    return [];
  });
  assert.deepEqual(seen, ["/home/a/.claude", "/home/b/.claude"]);
});

test("awaitingAnswer: an open AskUserQuestion / ExitPlanMode at the end of a transcript waits on the user", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "asw-await-"));
  try {
    const ask = (id: string, name = "AskUserQuestion") => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name, input: {} }] } });
    const result = (id: string) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "x" }] } });
    const bash = (id: string) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: {} }] } });
    const meta = JSON.stringify({ type: "permission-mode" });
    const file = (name: string, lines: string[]) => {
      const f = path.join(dir, name);
      fs.writeFileSync(f, lines.join("\n") + "\n");
      return f;
    };
    assert.equal(S.awaitingAnswer(file("open.jsonl", [ask("t1"), result("t1"), ask("t2"), meta])), true);
    // Which question is open, so a new one right after the last is told apart.
    assert.equal(S.openQuestion(file("open2.jsonl", [ask("t1"), result("t1"), ask("t2"), meta])), "t2");
    assert.equal(S.openQuestion(file("none.jsonl", [ask("t1"), result("t1")])), null);
    assert.equal(S.awaitingAnswer(file("plan.jsonl", [ask("p1", "ExitPlanMode")])), true);
    assert.equal(S.awaitingAnswer(file("answered.jsonl", [ask("t1"), result("t1")])), false);
    assert.equal(S.awaitingAnswer(file("tool.jsonl", [bash("b1")])), false, "a running tool is not a question");
    assert.equal(S.awaitingAnswer(path.join(dir, "missing.jsonl")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("listSessions dates a session by its last transcript event, not by a later touch of the file", () => {
  const root = tmp();
  try {
    const cfg = path.join(root, "cfg");
    const now = Date.now();
    const write = (id: string, lastEventMs: number | null, fileMtimeMs: number) => {
      const dir = path.join(cfg, "projects", "-p");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `${id}.jsonl`);
      // A said turn either way; with no event time it carries no timestamp at all.
      const lines: Record<string, string>[] = [lastEventMs === null ? { type: "user", cwd: "/p" } : { type: "user", cwd: "/p", timestamp: new Date(lastEventMs).toISOString() }];
      if (lastEventMs !== null) lines.push({ type: "system", cwd: "/p", timestamp: new Date(lastEventMs).toISOString() });
      // Metadata records after the last turn carry no timestamp.
      fs.writeFileSync(file, [...lines.map((l) => JSON.stringify(l)), JSON.stringify({ type: "ai-title", aiTitle: id })].join("\n") + "\n");
      fs.utimesSync(file, new Date(fileMtimeMs), new Date(fileMtimeMs));
    };
    const week = 8 * 24 * 3600_000;
    write("touched-old", now - week, now); // an outside process touched it a moment ago
    write("recent", now - 60_000, now - 60_000);
    write("no-stamps", null, now - 120_000); // nothing to read → the file time stands
    write("skewed", now + 3600_000, now - 180_000); // an event "after" the write → the file time stands

    const rows = listSessions(cfg, 10);
    assert.deepEqual(rows.map((r) => r.sessionId), ["recent", "no-stamps", "skewed", "touched-old"]);
    assert.equal(rows.find((r) => r.sessionId === "touched-old")!.mtimeMs, now - week);
    // The file time as the filesystem stores it (some round utimes below a millisecond).
    assert.equal(rows.find((r) => r.sessionId === "skewed")!.mtimeMs, fs.statSync(path.join(cfg, "projects", "-p", "skewed.jsonl")).mtimeMs);

    // The cap counts true activity: a touched old file never pushes a recent one out.
    assert.deepEqual(listSessions(cfg, 1).map((r) => r.sessionId), ["recent"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

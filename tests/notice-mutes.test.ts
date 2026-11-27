import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

process.env.AGENT_SWITCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-mutes-"));
const C = await import("../src/notice-category.js");
const D = await import("../src/daemon.js");
const NF = await import("../src/notifications.js");

test("noticeCategory: each alert-type switch covers only the notices its label names", () => {
  assert.equal(C.noticeCategory({ kind: "success", key: "switch:r1" }), "switch");
  assert.equal(C.noticeCategory({ kind: "warning", key: "arm:claude/work" }), "switch", "an armed switch that did not run");
  assert.equal(C.noticeCategory({ kind: "info", key: "codex-auto-reset:codex/a" }), "switch");
  assert.equal(C.noticeCategory({ kind: "warning", key: "fetch-failed:claude/work" }), "fetch");
  assert.equal(C.noticeCategory({ kind: "info", key: "threshold:claude/work" }), "threshold");
  assert.equal(C.noticeCategory({ kind: "warning", key: "limit-near:claude/work" }), "threshold");
  assert.equal(C.noticeCategory({ kind: "error", key: "switch:r2" }), "error");
  assert.equal(C.noticeCategory({ kind: "warning", category: "fetch" }), "fetch", "an explicit category wins");
  // Session notices, limit asks, limit resets and protection are not governed by these switches.
  for (const n of [
    { kind: "warning" as const },
    { kind: "info" as const },
    { kind: "info" as const, key: "switch-ask:claude/work" },
    { kind: "info" as const, key: "free-again:claude/work" },
    { kind: "info" as const, key: "protection:claude/work" },
    { kind: "warning" as const, category: "bogus" },
  ]) assert.equal(C.noticeCategory(n), null, JSON.stringify(n));
});

test("mutes: default mutes only fetch failures, so a waiting session is never hidden by default", () => {
  assert.deepEqual(NF.readMutedNotices(), ["fetch"]);
  assert.equal(C.isNoticeMuted({ kind: "warning", key: "fetch-failed:claude/w" }, NF.readMutedNotices()), true);
  assert.equal(C.isNoticeMuted({ kind: "warning", title: "Claude is waiting" } as any, NF.readMutedNotices()), false);
  NF.writeMutedNotices(["threshold", "bogus" as any]);
  assert.deepEqual(NF.readMutedNotices(), ["threshold"]);
  NF.writeMutedNotices([]);
  assert.deepEqual(NF.readMutedNotices(), [], "an explicit empty set is kept");
});

test("daemon notify: a muted alert type is listed but never popped on the desktop", () => {
  let sent = 0;
  const deps = { osOn: () => true, quiet: () => null, os: () => (sent++, true), now: () => new Date(), muted: () => ["threshold"] };
  D.notify({ kind: "info", title: "Usage threshold crossed", message: "work 80%", key: "threshold:claude/work" }, {}, deps);
  assert.equal(sent, 0);
  assert.equal(NF.readNotifications().at(-1)?.title, "Usage threshold crossed", "still in the list");
  D.notify({ kind: "info", title: "Limit reset", message: "work is free again", key: "free-again:claude/work" }, {}, deps);
  assert.equal(sent, 1, "a notice the switch does not govern still pops");
});

const CLI = (() => {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    const c = path.join(dir, "dist", "index.js");
    if (fs.existsSync(c)) return c;
    dir = path.dirname(dir);
  }
  throw new Error("dist/index.js not found");
})();

test("notify-mute: read, set, refuse an unknown type, clear; notify --category is stored", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-mutes-cli-"));
  const run = (...args: string[]) => execFileSync("node", [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
  try {
    assert.deepEqual(JSON.parse(run("notify-mute", "status", "--json")), { muted: ["fetch"], set: false });
    run("notify-mute", "switch,error");
    assert.deepEqual(JSON.parse(run("notify-mute", "--json")), { muted: ["switch", "error"], set: true });
    assert.throws(() => run("notify-mute", "switch,nope"), /notify-mute/);
    assert.deepEqual(JSON.parse(run("notify-mute", "--json")).muted, ["switch", "error"], "a refused value changes nothing");
    run("notify-mute", "none");
    assert.deepEqual(JSON.parse(run("notify-mute", "--json")), { muted: [], set: true });
    const created = JSON.parse(run("notify", "--kind", "warning", "--title", "Usage fetch failed", "--message", "x", "--category", "fetch", "--json"));
    assert.equal(created.category, "fetch");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("the GUI's notice-category helpers are the CLI's, byte for byte", () => {
  const read = (rel: string) => {
    let dir = path.dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 6; i++) {
      const c = path.join(dir, rel);
      if (fs.existsSync(c)) return fs.readFileSync(c, "utf8");
      dir = path.dirname(dir);
    }
    throw new Error(`not found: ${rel}`);
  };
  const body = (src: string) => src.slice(src.indexOf("export type NoticeCategory"));
  assert.equal(body(read(path.join("gui", "src", "notice-category.ts"))), body(read(path.join("src", "notice-category.ts"))), "gui/src/notice-category.ts drifted from src/notice-category.ts");
});

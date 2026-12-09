// Defect G4 (roadmap P4.1(a), P4.2, P4.4): an unreadable host registry is never
// written over. Its bytes are kept aside, the registry is rebuilt from the
// private tmux server, and a window the registry does not know is listed as
// unregistered with the command that ends it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { HOST_SESSION, TmuxHost } from "../src/host/tmux-host.js";
import { waitForScreen } from "./tmux-wait.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "asw-reg-"));
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const regFile = (root: string) => path.join(root, "host", "sessions.json");
const aside = (root: string) => fs.readdirSync(path.join(root, "host")).filter((n) => n.startsWith("sessions.json.unreadable-")).sort();
// Line endings as written on any platform: a test compares content, never CRLF against LF.
const read = (file: string) => fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");

/** A program that waits for input and draws a prompt. */
function waiter(dir: string): string {
  const bin = path.join(dir, "waiter");
  fs.writeFileSync(bin, '#!/bin/sh\nwhile printf "> "; IFS= read -r l; do echo "got: $l"; done\n', { mode: 0o755 });
  return bin;
}

test("an unreadable registry: start keeps every running window, the old bytes are kept aside, it is said once", () => {
  if (!TmuxHost.available()) {
    // Without tmux there is no window to keep: hosting refuses before any registry write.
    assert.throws(() => new TmuxHost(tmp(), { socket: `as-test-g4-${process.pid}` }).start({ provider: "claude", account: "work", configDir: "/cfg", cwd: os.tmpdir(), bin: "/bin/true" }));
    return;
  }
  const root = tmp();
  const bin = waiter(root);
  const socket = `as-test-g4-${process.pid}`;
  const notices: string[] = [];
  const host = new TmuxHost(root, { socket, notice: (l) => notices.push(l) });
  try {
    const a = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin });
    const b = host.start({ provider: "claude", account: "side", configDir: "/cfg/side", cwd: root, bin });
    const cx = host.start({ provider: "codex", account: "work", configDir: "/cfg/cx", cwd: root, bin });
    for (const s of [a, b, cx]) assert.ok(waitForScreen(() => host.capture(s.key), (x) => x.includes(">")).includes(">"));
    fs.writeFileSync(regFile(root), "{ half a registry", { mode: 0o600 });
    const c = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin });
    const keys = host.list().map((s) => s.key).sort();
    assert.deepEqual(keys, [a.key, b.key, c.key].sort(), "both earlier Claude sessions are listed again, next to the new one");
    const rebuilt = host.record(a.key)!;
    assert.deepEqual([rebuilt.provider, rebuilt.account, rebuilt.sessionId, rebuilt.window, fs.realpathSync.native(rebuilt.cwd)], ["claude", "work", a.sessionId, a.window, fs.realpathSync.native(root)]);
    // A Codex window's argv names no session id: it cannot be rebuilt, and it is listed, never dropped.
    assert.deepEqual(host.unregistered().map((u) => u.window), [cx.window]);
    assert.ok(host.list().every((s) => s.alive));
    const kept = aside(root);
    assert.equal(kept.length, 1);
    assert.equal(read(path.join(root, "host", kept[0]!)), "{ half a registry");
    if (process.platform !== "win32") assert.equal(fs.statSync(path.join(root, "host", kept[0]!)).mode & 0o777, 0o600);
    assert.equal(notices.length, 1, `said once: ${notices.join(" | ")}`);
    assert.match(notices[0]!, /could not be read/);
    assert.match(notices[0]!, new RegExp(kept[0]!.replace(/[.]/g, "\\.")));
    assert.match(notices[0]!, /1 window\(s\) listed as unregistered/);
    // Readable again: nothing more is kept aside or said.
    host.list();
    host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin });
    assert.equal(aside(root).length, 1);
    assert.equal(notices.length, 1);
  } finally {
    host.killServer();
  }
});

/**
 * A tmux stand-in for the registry's own reads: `list-windows` answers from `windows.json` in `ctl`
 * (each field of `-F` filled in), or fails while `ctl/fail` exists; a new window is `@9`.
 */
function fakeTmux(ctl: string): string {
  fs.mkdirSync(ctl, { recursive: true });
  const bin = path.join(ctl, "tmux");
  fs.writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require("fs"), path = require("path");
const ctl = ${JSON.stringify(ctl)};
const args = process.argv.slice(6);
if (args[0] === "list-windows") {
  if (fs.existsSync(path.join(ctl, "fail"))) { process.stderr.write("lost the server\\n"); process.exit(1); }
  const f = args[args.indexOf("-F") + 1];
  let ws = [];
  try { ws = JSON.parse(fs.readFileSync(path.join(ctl, "windows.json"), "utf8")); } catch {}
  const v = { window_id: "window", pane_dead: "dead", window_name: "name", pane_start_path: "cwd", pane_start_command: "command" };
  for (const w of ws) process.stdout.write(f.replace(/#\\{(\\w+)\\}/g, (_, k) => k === "pane_dead" ? (w.dead ? "1" : "0") : String(w[v[k]] ?? "")) + "\\n");
  process.exit(0);
}
if (args.includes("new-window") || args.includes("new-session")) process.stdout.write("@9\\n");
process.exit(0);
`,
    { mode: 0o755 },
  );
  return bin;
}

const ID = "0b6f1c2e-1111-4222-8333-944455556601";

test("a missing registry is an empty one, silently; three kept-aside copies at most", { skip: process.platform === "win32" ? "the tmux host does not run on Windows; the tmux stand-in here is a shell script" : false }, () => {
  const root = tmp();
  const notices: string[] = [];
  const ctl = path.join(root, "ctl");
  const host = new TmuxHost(root, { socket: "never-used", tmux: fakeTmux(ctl), notice: (l) => notices.push(l) });
  assert.equal(host.record("claude/work/x"), null);
  assert.deepEqual(notices, [], "ENOENT says nothing");
  assert.equal(fs.existsSync(path.join(root, "host")), false, "and writes nothing");
  fs.mkdirSync(path.join(root, "host"), { recursive: true });
  for (const t of ["2026-01-01T00-00-00-000Z", "2026-01-02T00-00-00-000Z", "2026-01-03T00-00-00-000Z", "2026-01-04T00-00-00-000Z"])
    fs.writeFileSync(path.join(root, "host", `sessions.json.unreadable-${t}`), "old");
  // Valid JSON that is not a registry counts as unreadable too.
  fs.writeFileSync(regFile(root), "[1,2]");
  assert.equal(host.record("claude/work/x"), null);
  const kept = aside(root);
  assert.equal(kept.length, 3, kept.join(", "));
  assert.equal(read(path.join(root, "host", kept[2]!)), "[1,2]", "the newest is the one just kept");
  assert.deepEqual(kept.slice(0, 2), ["sessions.json.unreadable-2026-01-03T00-00-00-000Z", "sessions.json.unreadable-2026-01-04T00-00-00-000Z"]);
  assert.deepEqual(JSON.parse(read(regFile(root))), {});
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /Rebuilt from the tmux server: 0 session/);
});

test("windows are listed first: a server that cannot be read leaves the unreadable file as it is, a write refuses, a later call recovers", { skip: process.platform === "win32" ? "the tmux host does not run on Windows; the tmux stand-in here is a shell script" : false }, () => {
  for (const unlisted of ["fails", "no tmux"]) {
    const root = tmp();
    const notices: string[] = [];
    const ctl = path.join(root, "ctl");
    const stub = fakeTmux(ctl);
    if (unlisted === "fails") fs.writeFileSync(path.join(ctl, "fail"), "");
    const host = new TmuxHost(root, { socket: "s", tmux: unlisted === "fails" ? stub : path.join(root, "no-tmux"), notice: (l) => notices.push(l) });
    fs.mkdirSync(path.join(root, "host"), { recursive: true });
    fs.writeFileSync(regFile(root), "{ half a registry");
    assert.equal(host.record(`claude/work/${ID}`), null, unlisted);
    if (unlisted === "fails") assert.deepEqual(host.list(), []);
    assert.equal(read(regFile(root)), "{ half a registry", `${unlisted}: the file is left as it was`);
    assert.deepEqual(aside(root), [], `${unlisted}: nothing kept aside yet`);
    assert.equal(notices.length, 1, `${unlisted}: said once: ${notices.join(" | ")}`);
    assert.match(notices[0]!, /tmux server could not be read/);
    assert.match(notices[0]!, /left as it is/);
    if (unlisted === "fails") {
      // A start's write refuses rather than write a registry without the windows still running.
      assert.throws(() => host.start({ provider: "claude", account: "work", configDir: "/cfg", cwd: root, bin: "/bin/true" }));
      assert.equal(read(regFile(root)), "{ half a registry");
      assert.deepEqual(aside(root), []);
      // The server answers again: the next call recovers.
      fs.rmSync(path.join(ctl, "fail"));
      fs.writeFileSync(path.join(ctl, "windows.json"), JSON.stringify([{ window: "@1", name: "work:0b6f1c2e", cwd: "/w", command: `claude --session-id ${ID}` }]));
      assert.equal(host.record(`claude/work/${ID}`)?.window, "@1");
      assert.equal(aside(root).length, 1);
      assert.equal(read(path.join(root, "host", aside(root)[0]!)), "{ half a registry");
    }
  }
});

test("a registry whose entries are not sessions is unreadable too: host list never crashes on it", { skip: process.platform === "win32" ? "the tmux host does not run on Windows; the tmux stand-in here is a shell script" : false }, () => {
  const bodies = [`{"claude/w/${ID}":null}`, `{"claude/w/${ID}":{"key":"claude/w/${ID}","provider":"claude","account":"w","sessionId":"${ID}"}}`, `{"claude/w/${ID}":"@1"}`];
  for (const body of bodies) {
    const root = tmp();
    const host = new TmuxHost(root, { socket: "s", tmux: fakeTmux(path.join(root, "ctl")), notice: () => {} });
    fs.mkdirSync(path.join(root, "host"), { recursive: true });
    fs.writeFileSync(regFile(root), body);
    assert.deepEqual(host.list(), [], body);
    assert.deepEqual(host.unregistered(), []);
    assert.equal(aside(root).length, 1, body);
    assert.equal(read(path.join(root, "host", aside(root)[0]!)), body);
    assert.deepEqual(JSON.parse(read(regFile(root))), {});
  }
});

test("host list shows a window behind the registry's back as unregistered, with the command that ends it", () => {
  if (!TmuxHost.available()) {
    // No tmux: no private server, so nothing can run behind the registry; host list --json says so.
    if (fs.existsSync(CLI)) {
      const r = spawnSync(process.execPath, [CLI, "host", "list", "--json"], { encoding: "utf8", env: { ...process.env, AGENT_SWITCH_HOME: tmp() } });
      assert.deepEqual(JSON.parse(r.stdout).unregistered, []);
    }
    return;
  }
  const root = tmp();
  const bin = waiter(root);
  const socket = `as-test-g4u-${process.pid}`;
  const host = new TmuxHost(root, { socket });
  try {
    const s = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin });
    const made = spawnSync("tmux", ["-L", socket, "-f", "/dev/null", "new-window", "-d", "-P", "-F", "#{window_id}", "-t", `=${HOST_SESSION}:`, "-n", "stray", "--", bin], { encoding: "utf8" });
    const stray = made.stdout.trim();
    assert.match(stray, /^@\d+$/);
    assert.deepEqual(host.list().map((x) => x.key), [s.key]);
    const u = host.unregistered();
    assert.deepEqual(u.map((x) => [x.window, x.name, x.alive]), [[stray, "stray", true]]);
    assert.equal(u[0]!.end, `agent-nexus host end ${stray}`);
    if (!fs.existsSync(CLI)) return;
    const env = { ...process.env, AGENT_SWITCH_HOME: root, AGENT_SWITCH_HOST_SOCKET: socket };
    const json = JSON.parse(spawnSync(process.execPath, [CLI, "host", "list", "--json"], { env, encoding: "utf8" }).stdout);
    assert.deepEqual(Object.keys(json).sort(), ["hosted", "legacy", "mode", "unregistered"]);
    assert.deepEqual(json.hosted.map((h: { key: string }) => h.key), [s.key], "old readers see only the hosted sessions");
    assert.deepEqual(json.unregistered.map((x: { window: string; end: string }) => [x.window, x.end]), [[stray, `agent-nexus host end ${stray}`]]);
    const text = spawnSync(process.execPath, [CLI, "host", "list"], { env, encoding: "utf8" }).stdout;
    assert.match(text, new RegExp(`${stray}.*unregistered.*agent-nexus host end ${stray}`));
    // The way out: host end takes the window; it asks first like any end.
    assert.notEqual(spawnSync(process.execPath, [CLI, "host", "end", stray], { env, encoding: "utf8", input: "" }).status, 0);
    assert.equal(host.unregistered().length, 1);
    const ended = spawnSync(process.execPath, [CLI, "host", "end", stray, "--yes"], { env, encoding: "utf8" });
    assert.equal(ended.status, 0, ended.stderr);
    assert.deepEqual(host.unregistered(), []);
    assert.deepEqual(host.list().map((x) => [x.key, x.alive]), [[s.key, true]], "the registered session is untouched");
    // A registered session's window is not "unregistered": host end by window id refuses it.
    const refused = spawnSync(process.execPath, [CLI, "host", "end", s.window, "--yes"], { env, encoding: "utf8" });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, new RegExp(`host end ${s.key.replace(/\//g, "\\/")}`));
  } finally {
    host.killServer();
  }
});

test("rebuildRegistry: a Claude window names its account and id; one whose argv names none, or another id, is left out", async () => {
  const { rebuildRegistry } = await import("../src/host/tmux-host.js");
  const id = "0b6f1c2e-1111-4222-8333-944455556601";
  const at = new Date("2026-12-01T00:00:00Z");
  const reg = rebuildRegistry(
    [
      { window: "@1", name: "work:0b6f1c2e", cwd: "/w", command: `/bin/claude --session-id ${id} --settings "/a b/hooks.json"` },
      { window: "@2", name: "side:0b6f1c2e", cwd: "/w", command: `/bin/sh -c ". \\"$1\\"" sh /env.sh claude --settings /h.json --resume ${id}` },
      { window: "@3", name: "work:deadbeef", cwd: "/w", command: `/bin/claude --session-id ${id}` },
      { window: "@4", name: "work:0b6f1c2e", cwd: "/w", command: "codex" },
      { window: "@5", name: "stray", cwd: "/w", command: `claude --session-id ${id}` },
    ],
    at,
  );
  assert.deepEqual(Object.keys(reg).sort(), [`claude/side/${id}`, `claude/work/${id}`]);
  assert.deepEqual(reg[`claude/work/${id}`], { key: `claude/work/${id}`, provider: "claude", account: "work", sessionId: id, window: "@1", cwd: "/w", startedAt: at.toISOString() });
  assert.equal(reg[`claude/side/${id}`]!.window, "@2");
});

test("a takeover respawn renames the window after the new account, so a rebuilt registry names the right one", () => {
  if (!TmuxHost.available()) return;
  const root = tmp();
  const bin = waiter(root);
  const socket = `as-test-g4r-${process.pid}`;
  const host = new TmuxHost(root, { socket, notice: () => {} });
  try {
    const s = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: root, bin });
    assert.ok(waitForScreen(() => host.capture(s.key), (x) => x.includes(">")).includes(">"));
    const next = host.respawn(s.key, { provider: "claude", account: "side", configDir: "/cfg/side", cwd: root, bin });
    assert.equal(next.key, `claude/side/${s.sessionId}`);
    assert.equal(host.run(["display-message", "-p", "-t", s.window, "#{window_name}"]).out.trim(), `side:${s.sessionId.slice(0, 8)}`);
    fs.writeFileSync(regFile(root), "{ half a registry");
    assert.equal(host.record(next.key)?.window, s.window, "the window is found again under the account it runs on now");
    assert.equal(host.record(s.key), null, "never under the account it left");
  } finally {
    host.killServer();
  }
});

test("a tab in a window's folder does not shift its other fields", () => {
  if (!TmuxHost.available() || process.platform === "win32") return;
  const root = tmp();
  const bin = waiter(root);
  const dir = path.join(root, "a\tb");
  fs.mkdirSync(dir);
  const socket = `as-test-g4t-${process.pid}`;
  const host = new TmuxHost(root, { socket, notice: () => {} });
  try {
    const s = host.start({ provider: "claude", account: "work", configDir: "/cfg/work", cwd: dir, bin });
    assert.ok(waitForScreen(() => host.capture(s.key), (x) => x.includes(">")).includes(">"));
    const stray = spawnSync("tmux", ["-L", socket, "-f", "/dev/null", "new-window", "-d", "-P", "-F", "#{window_id}", "-t", `=${HOST_SESSION}:`, "-n", "stray", "-c", dir, "--", bin], { encoding: "utf8" }).stdout.trim();
    assert.match(stray, /^@\d+$/);
    fs.writeFileSync(regFile(root), "{ half a registry");
    const rec = host.record(s.key);
    assert.ok(rec, "the Claude window is found again");
    assert.equal(fs.realpathSync.native(rec.cwd), fs.realpathSync.native(dir));
    const u = host.unregistered();
    assert.deepEqual(u.map((w) => [w.window, w.name, fs.realpathSync.native(w.cwd), w.command.includes("waiter")]), [[stray, "stray", fs.realpathSync.native(dir), true]]);
  } finally {
    host.killServer();
  }
});

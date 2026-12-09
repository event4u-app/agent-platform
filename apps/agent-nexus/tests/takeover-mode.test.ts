import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { takeoverModeArgs } from "../src/commands/takeover.js";
import { codexModeArgs } from "../src/start-mode.js";

const fromDefault = { mode: "default" as const, why: "claude/w/aaaa-bbbb runs in default" };
const person = { mode: null, why: "the person" };

/** A source transcript recording `mode`, and a target account whose default is `targetDefault`. */
function fixture(mode: string | null, targetDefault: string | null): { transcript: string; target: string; done: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-takeover-mode-"));
  const transcript = path.join(root, "source", "projects", "p", "1111-2222.jsonl");
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const lines = [JSON.stringify({ type: "user", message: { role: "user", content: "hi" } })];
  if (mode) lines.push(JSON.stringify({ type: "permission-mode", permissionMode: mode, sessionId: "1111-2222" }));
  fs.writeFileSync(transcript, lines.join("\n") + "\n");
  const target = path.join(root, "target");
  fs.mkdirSync(target, { recursive: true });
  if (targetDefault) fs.writeFileSync(path.join(target, "settings.json"), JSON.stringify({ permissions: { defaultMode: targetDefault } }));
  return { transcript, target, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("4.8 takeover: an in-place move onto an account defaulting to bypassPermissions comes back no higher than what restarted it", () => {
  const f = fixture(null, "bypassPermissions");
  try {
    const r = takeoverModeArgs("claude", "claude/w/1111-2222", f.transcript, f.target, fromDefault);
    assert.deepEqual(r.args, ["--permission-mode", "default"]);
    assert.ok(r.held && /bypassPermissions/.test(r.held) && /claude\/w\/1111-2222/.test(r.held), String(r.held));
  } finally {
    f.done();
  }
});

test("4.8 takeover: the session's own recorded mode wins over the target account's default, at or below the ceiling", () => {
  const f = fixture("plan", "bypassPermissions");
  try {
    const r = takeoverModeArgs("claude", "claude/w/1111-2222", f.transcript, f.target, fromDefault);
    assert.deepEqual(r.args, ["--permission-mode", "plan"]);
    assert.equal(r.held, null);
  } finally {
    f.done();
  }
});

test("4.8 takeover: the person keeps the recorded mode; nothing recorded leaves the target account's own start", () => {
  const recorded = fixture("acceptEdits", "bypassPermissions");
  const none = fixture(null, "bypassPermissions");
  try {
    assert.deepEqual(takeoverModeArgs("claude", "claude/w/1111-2222", recorded.transcript, recorded.target, person), { args: ["--permission-mode", "acceptEdits"], held: null });
    assert.deepEqual(takeoverModeArgs("claude", "claude/w/1111-2222", none.transcript, none.target, person), { args: [], held: null });
  } finally {
    recorded.done();
    none.done();
  }
});

test("4.8 takeover: codex is pinned from the target account's config, held to the ceiling", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "nx-takeover-codex-"));
  try {
    fs.writeFileSync(path.join(root, "config.toml"), 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n');
    const r = takeoverModeArgs("codex", "codex/w/1111-2222", null, root, fromDefault);
    assert.deepEqual(r.args, codexModeArgs("default"));
    assert.deepEqual(takeoverModeArgs("codex", "codex/w/1111-2222", null, root, person).args, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("4.8 takeover: before its first turn a session comes back in the mode its hosted start pinned (review item 3)", () => {
  const f = fixture(null, "bypassPermissions");
  try {
    assert.deepEqual(takeoverModeArgs("claude", "claude/w/1111-2222", f.transcript, f.target, person, "plan"), { args: ["--permission-mode", "plan"], held: null });
    assert.deepEqual(takeoverModeArgs("codex", "codex/w/1111-2222", null, f.target, person, "plan").args, codexModeArgs("plan"));
  } finally {
    f.done();
  }
});

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const built = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

/** A home with a Claude starter `claude/boss/aaaa-1111` whose transcript says plan, and claude + codex accounts privat and work. */
function takeoverHome(): { home: string; env: NodeJS.ProcessEnv } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nx-takeover-cli-"));
  for (const p of ["claude", "codex"]) for (const a of ["privat", "work"]) {
    const dir = path.join(home, p, a, "config");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, p === "claude" ? ".claude.json" : "auth.json"), "{}");
  }
  const boss = path.join(home, "claude", "boss", "config", "projects", "-w");
  fs.mkdirSync(boss, { recursive: true });
  fs.writeFileSync(path.join(boss, "aaaa-1111.jsonl"), JSON.stringify({ type: "user", permissionMode: "plan" }) + "\n");
  fs.writeFileSync(path.join(home, "claude", "work", "config", "settings.json"), JSON.stringify({ permissions: { defaultMode: "bypassPermissions" } }));
  fs.writeFileSync(path.join(home, "codex", "work", "config", "config.toml"), 'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n');
  return { home, env: { ...process.env, AGENT_SWITCH_HOME: home, AGENT_SWITCH_HOST_PANE: "claude/boss/aaaa-1111" } };
}

test("4.8 takeover (not in place): a plan starter's move launches no higher than plan, held on the printed command and said on stderr (review item 2)", built, () => {
  const { home, env } = takeoverHome();
  try {
    const transcript = path.join(home, "claude", "privat", "config", "projects", "-tmp-proj", "0000-move-mode.jsonl");
    fs.mkdirSync(path.dirname(transcript), { recursive: true });
    fs.writeFileSync(transcript, `${JSON.stringify({ cwd: "/tmp/proj" })}\n{"type":"user","opaque":1}\n`);
    const r = spawnSync("node", [CLI, "takeover", "0000-move-mode", "--to", "work", "--json"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout) as { resumeCommand: string };
    assert.match(out.resumeCommand, /--permission-mode plan/);
    assert.doesNotMatch(out.resumeCommand, /bypassPermissions/);
    assert.match(r.stderr, /bypassPermissions/);
    assert.match(r.stderr, /claude\/boss\/aaaa-1111/);

    const id = "00000000-0000-4000-8000-000000000abd";
    const dir = path.join(home, "codex", "privat", "config", "sessions", "2026", "07", "14");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `rollout-2026-07-14T02-00-00-${id}.jsonl`), `${JSON.stringify({ type: "session_meta", id })}\n{"opaque":1}\n`);
    const c = spawnSync("node", [CLI, "takeover", id, "--to", "work", "--provider", "codex", "--json"], { env, encoding: "utf8" });
    assert.equal(c.status, 0, c.stderr);
    const cmd = (JSON.parse(c.stdout) as { resumeCommand: string }).resumeCommand;
    assert.match(cmd, new RegExp(codexModeArgs("plan").join(" ")));
    assert.doesNotMatch(cmd, /dangerously/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

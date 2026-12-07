import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { checkLine } from "../src/contract/session-line.js";

// road-to-one-session-behind-every-door Phase 4 over the BUILT CLI: `run -p` on
// fake `claude` and `codex` binaries put first on PATH. Each fake writes what it
// was started with (argv, stdin, cwd, config folder) to $FAKE_LOG and answers
// in its tool's own headless stream format.

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
// The fakes are node scripts with a shebang; Windows starts only an .exe without a
// shell, and the product spawns the tool without one (as every launch does). The
// turn logic itself runs on every OS in headless.test.ts.
const gate = {
  skip: !fs.existsSync(CLI) ? "run `npm run build` first (dist/index.js missing)" : process.platform === "win32" ? "fake tool binaries are shebang scripts, which Windows cannot start without a shell" : false,
};

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (argv[0] === "--version") { console.log("2.1.316 (Claude Code)"); process.exit(0); }
let stdin = ""; try { stdin = fs.readFileSync(0, "utf8"); } catch {}
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ bin: "claude", argv, stdin, cwd: process.cwd(), home: process.env.CLAUDE_CONFIG_DIR }) + "\\n");
if (!argv.includes("--output-format")) process.exit(0);
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
const sid = at("--session-id") || at("--resume") || "00000000-0000-4000-8000-000000000000";
const mode = process.env.FAKE_MODE || "ok";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "system", subtype: "init", session_id: sid, model: "claude-test", permissionMode: "default", cwd: process.cwd() });
if (mode === "fail") { out({ type: "result", subtype: "error_during_execution", is_error: true, result: "it broke", session_id: sid, duration_ms: 3, total_cost_usd: 0 }); process.exit(1); }
const denials = [];
if (mode === "deny") {
  out({ type: "assistant", message: { id: "m0", role: "assistant", content: [{ type: "tool_use", id: "toolu_1", name: "Bash", input: { command: "rm -rf build" } }] }, session_id: sid });
  out({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", is_error: true, content: "Claude requested permissions to use Bash, but you haven't granted it yet." }] }, session_id: sid });
  denials.push({ tool_name: "Bash", tool_use_id: "toolu_1", tool_input: { command: "rm -rf build" } });
}
out({ type: "assistant", message: { id: "m1", role: "assistant", content: [{ type: "text", text: "Hello from Claude" }], usage: { input_tokens: 5, output_tokens: 3 } }, session_id: sid });
out({ type: "result", subtype: "success", is_error: false, result: "Hello from Claude", session_id: sid, duration_ms: 12, total_cost_usd: 0.01, permission_denials: denials });
`;

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const argv = process.argv.slice(2);
if (argv[0] === "--version") { console.log("codex-cli 0.172.0"); process.exit(0); }
let stdin = ""; try { stdin = fs.readFileSync(0, "utf8"); } catch {}
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify({ bin: "codex", argv, stdin, cwd: process.cwd(), home: process.env.CODEX_HOME }) + "\\n");
const r = argv.indexOf("resume");
const thread = r >= 0 ? argv[r + 1] : "11111111-2222-4333-8444-555555555555";
const out = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
out({ type: "thread.started", thread_id: thread });
out({ type: "turn.started" });
if (process.env.FAKE_MODE === "fail") { out({ type: "turn.failed", error: { message: "it broke" } }); process.exit(1); }
out({ type: "item.completed", item: { id: "item_0", type: "reasoning", text: "**Thinking**" } });
out({ type: "item.completed", item: { id: "item_1", type: "agent_message", text: "Hello from Codex" } });
out({ type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 4 } });
`;

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-print-"));
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-print-repo-")));
  const bin = path.join(home, "fake-bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "claude"), FAKE_CLAUDE, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, "codex"), FAKE_CODEX, { mode: 0o755 });
  const cfg: Record<string, string> = {};
  for (const provider of ["claude", "codex"]) {
    const dir = path.join(home, provider, "work", "config");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, provider === "claude" ? ".claude.json" : "auth.json"), "{}");
    cfg[provider] = dir;
  }
  const log = path.join(home, "fake.log");
  const cli = (args: string[], o: { input?: string; mode?: string; cwd?: string } = {}) => {
    const r = spawnSync("node", [CLI, ...args], {
      cwd: o.cwd ?? repo,
      input: o.input ?? "",
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`, AGENT_SWITCH_HOME: home, HOME: home, USERPROFILE: home, AGENT_SWITCH_HOST_SOCKET: `as-test-${process.pid}`, NO_COLOR: "1", FAKE_LOG: log, FAKE_MODE: o.mode ?? "ok" },
      encoding: "utf8",
    });
    return { out: r.stdout, err: r.stderr, status: r.status };
  };
  const calls = (): { bin: string; argv: string[]; stdin: string; cwd: string; home: string }[] =>
    fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.argv[0] !== "--version") : [];
  const done = () => {
    for (const d of [home, repo]) fs.rmSync(d, { recursive: true, force: true });
  };
  return { home, repo, cfg, cli, calls, done };
}

const RESULT_KEYS = ["account", "answer", "code", "costUsd", "denied", "durationMs", "input", "key", "op", "provider", "reason", "status", "v"];

test("run -p: Claude and Codex give the same JSON shape, naming provider, account and session key", gate, () => {
  const s = setup();
  try {
    const c = s.cli(["run", "-p", "hi there", "work", "--output-format", "json"]);
    assert.equal(c.status, 0, c.err);
    const claude = JSON.parse(c.out);
    assert.deepEqual(Object.keys(claude).sort(), RESULT_KEYS);
    assert.equal(claude.provider, "claude");
    assert.equal(claude.account, "work");
    assert.match(claude.key, /^claude\/work\/[0-9a-f-]{36}$/);
    assert.deepEqual([claude.status, claude.answer, claude.code], ["done", "Hello from Claude", null]);
    const [call] = s.calls();
    assert.equal(call!.home, s.cfg.claude, "on the named account's config folder");
    assert.equal(call!.stdin, "hi there", "the prompt goes in on stdin, not on the command line");
    for (const a of ["-p", "--output-format", "stream-json", "--verbose", "--session-id"]) assert.ok(call!.argv.includes(a), `${a} in ${call!.argv.join(" ")}`);
    assert.equal(claude.key.split("/")[2], call!.argv[call!.argv.indexOf("--session-id") + 1]);

    const x = s.cli(["run", "-p", "-", "work", "--provider", "codex", "--output-format", "json"], { input: "from stdin" });
    assert.equal(x.status, 0, x.err);
    const codex = JSON.parse(x.out);
    assert.deepEqual(Object.keys(codex).sort(), RESULT_KEYS, "the same shape as Claude's");
    assert.deepEqual([codex.provider, codex.account, codex.key, codex.status, codex.answer], ["codex", "work", "codex/work/11111111-2222-4333-8444-555555555555", "done", "Hello from Codex"]);
    const cx = s.calls()[1]!;
    assert.deepEqual([cx.argv[0], cx.home, cx.stdin], ["exec", s.cfg.codex, "from stdin"]);
    assert.ok(cx.argv.includes("--json") && cx.argv.at(-1) === "-", cx.argv.join(" "));
  } finally {
    s.done();
  }
});

test("run -p: text is the final answer only; stream-json is contract lines", gate, () => {
  const s = setup();
  try {
    const t = s.cli(["run", "-p", "hi", "work"]);
    assert.equal(t.status, 0, t.err);
    assert.equal(t.out, "Hello from Claude\n");
    for (const provider of ["claude", "codex"]) {
      const r = s.cli(["run", "-p", "hi", "work", "--provider", provider, "--output-format", "stream-json"]);
      assert.equal(r.status, 0, r.err);
      const lines = r.out.split("\n").filter(Boolean);
      for (const l of lines) assert.deepEqual(checkLine(l), [], l);
      const parsed = lines.map((l) => JSON.parse(l));
      assert.equal(parsed[0].bridge, "ready", provider);
      assert.ok(parsed.every((l) => l.v === 1), "every line carries v");
      assert.ok(parsed.some((l) => l.event?.t === "message" && l.event.role === "assistant"), provider);
      assert.deepEqual(parsed.at(-1), { v: 1, bridge: "exit", code: 0 });
    }
  } finally {
    s.done();
  }
});

test("run -p: a denied approval exits 4 and names the tool; a failed turn exits 1", gate, () => {
  const s = setup();
  try {
    const d = s.cli(["run", "-p", "clean up", "work", "--output-format", "json"], { mode: "deny" });
    assert.equal(d.status, 4, d.err);
    const r = JSON.parse(d.out);
    assert.deepEqual([r.status, r.code, r.answer], ["denied", "approval_denied", "Hello from Claude"]);
    assert.deepEqual(r.denied, [{ tool: "Bash", summary: "rm -rf build" }]);
    const st = s.cli(["run", "-p", "clean up", "work", "--output-format", "stream-json"], { mode: "deny" });
    assert.equal(st.status, 4);
    assert.ok(st.out.split("\n").filter(Boolean).some((l) => /"approval.resolved".*"deny"/.test(l)));

    const f = s.cli(["run", "-p", "x", "work", "--output-format", "json"], { mode: "fail" });
    assert.equal(f.status, 1);
    assert.deepEqual([JSON.parse(f.out).status, JSON.parse(f.out).reason], ["failed", "it broke"]);
    const fc = s.cli(["run", "-p", "x", "work", "--provider", "codex"], { mode: "fail" });
    assert.equal(fc.status, 1);
    assert.match(fc.err, /it broke/);
  } finally {
    s.done();
  }
});

test("run -p: `run work -p …` still reaches Claude untouched", gate, () => {
  const s = setup();
  try {
    const r = s.cli(["run", "work", "-p", "hi"]);
    assert.equal(r.status, 0, r.err);
    const [call] = s.calls();
    assert.ok(call!.argv.includes("-p") && call!.argv.includes("hi"), call!.argv.join(" "));
    assert.ok(!call!.argv.includes("--output-format"), "no headless flags were added");
  } finally {
    s.done();
  }
});

function transcript(cfg: string, id: string, cwd: string) {
  const dir = path.join(cfg, "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), JSON.stringify({ type: "user", cwd, timestamp: new Date().toISOString(), message: { role: "user", content: "hi" } }) + "\n");
}

test("run -p -r <ref> resumes headless in the session's folder; -r without a ref and -c off the keyboard are refused", gate, () => {
  const s = setup();
  const elsewhere = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-print-else-")));
  try {
    const id = "aaaa1111-1111-4111-8111-111111111111";
    transcript(s.cfg.claude!, id, s.repo);
    const r = s.cli(["run", "-p", "go on", "-r", "aaaa1111", "--output-format", "json"], { cwd: elsewhere });
    assert.equal(r.status, 0, r.err);
    assert.equal(JSON.parse(r.out).key, `claude/work/${id}`);
    const [call] = s.calls();
    assert.deepEqual(call!.argv.slice(call!.argv.indexOf("--resume"), call!.argv.indexOf("--resume") + 2), ["--resume", id]);
    assert.equal(call!.cwd, s.repo, "where the session ran");
    assert.ok(!call!.argv.includes("--session-id"), "a resume mints no new id");

    // A full key passes straight through.
    const k = s.cli(["run", "-p", "more", "-r", `claude/work/${id}`, "--output-format", "json"]);
    assert.equal(k.status, 0, k.err);
    assert.equal(JSON.parse(k.out).key, `claude/work/${id}`);

    const noRef = s.cli(["run", "-p", "go on", "-r"]);
    assert.equal(noRef.status, 1);
    assert.match(noRef.err, /-r needs a session/);
    const c = s.cli(["run", "-p", "go on", "-c"]);
    assert.equal(c.status, 1);
    assert.match(c.err, /only at the keyboard/);
    assert.equal(s.calls().length, 2, "nothing started for a refusal");
  } finally {
    fs.rmSync(elsewhere, { recursive: true, force: true });
    s.done();
  }
});

test("run -p --idempotency-key: a second start with the same key is refused with the first session's key", gate, () => {
  const s = setup();
  try {
    const first = s.cli(["run", "-p", "secret plan", "work", "--idempotency-key", "job-7", "--output-format", "json"]);
    assert.equal(first.status, 0, first.err);
    const key = JSON.parse(first.out).key;
    const again = s.cli(["run", "-p", "secret plan", "work", "--idempotency-key", "job-7", "--output-format", "json"]);
    assert.equal(again.status, 86, again.err);
    const r = JSON.parse(again.out);
    assert.deepEqual([r.status, r.code, r.key], ["refused", "duplicate_start", key]);
    assert.equal(s.calls().length, 1, "the tool ran once");
    const other = s.cli(["run", "-p", "secret plan", "work", "--idempotency-key", "job-8"]);
    assert.equal(other.status, 0, other.err);
    const store = fs.readFileSync(path.join(s.home, "headless", "starts.json"), "utf8");
    assert.doesNotMatch(store, /secret plan|job-7|job-8/, "neither prompt text nor the key itself is stored");
    assert.match(store, new RegExp(key));
  } finally {
    s.done();
  }
});

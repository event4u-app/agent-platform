/**
 * Hook envelopes recorded on real hosts (crowd 0.6, browser 0.6; probe
 * 2026-12-16, claude 2.1.332 and codex-cli 0.172.0, ids replaced by
 * placeholders): what a PreToolUse hook receives for a load-runner command
 * line and for a browser-style MCP call. The crowd seam was built on Claude's
 * documented envelope; these tests run it on the recorded ones, Claude's and
 * Codex's, through the decision and through the installed shell command.
 */

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { crowdSeam, crowdSeamCommand } from "../src/crowd-seam.js";

const WIN = process.platform === "win32";

/** Walk up from the compiled test to the repo's tests/fixtures (the suite runs from dist-test/). */
function fixtureDir(): string {
  let dir = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "tests", "fixtures", "hook-envelopes"))) return path.join(dir, "tests", "fixtures", "hook-envelopes");
    dir = path.dirname(dir);
  }
  throw new Error("tests/fixtures/hook-envelopes not found");
}

const envelope = (name: string): Record<string, any> => JSON.parse(fs.readFileSync(path.join(fixtureDir(), `${name}.json`), "utf8")).envelope;

const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "hook-envelopes-")));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const ROOT = path.join(TMP, "root");
fs.mkdirSync(path.join(ROOT, "crowd-confirm"), { recursive: true });

/** Allow is an empty answer and nothing else; a refusal is the full PreToolUse deny shape. */
const answer = (payload: unknown): { deny: false } | { deny: true; reason: string } => {
  const out = crowdSeam(payload, { root: ROOT }).stdout;
  if (out === "") return { deny: false };
  const a = JSON.parse(out);
  assert.deepEqual(Object.keys(a), ["hookSpecificOutput"]);
  const h = a.hookSpecificOutput;
  assert.equal(h.hookEventName, "PreToolUse");
  assert.equal(h.permissionDecision, "deny");
  assert.equal(typeof h.permissionDecisionReason, "string");
  return { deny: true, reason: h.permissionDecisionReason };
};

for (const host of ["claude", "codex"]) {
  test(`${host}: the recorded runner line reaches the hook verbatim and the seam refuses it`, () => {
    const e = envelope(`${host}-bash-runner`);
    assert.equal(e.hook_event_name, "PreToolUse");
    assert.equal(e.tool_name, "Bash");
    // The bare line the model wrote, not the shell wrapper Codex runs it in (`/bin/zsh -lc '…'`).
    assert.equal(e.tool_input.command, "k6 run --vus 20 --duration 30s http://127.0.0.1:9/load.js");
    const a = answer(e);
    assert.ok(a.deny);
    assert.match(a.reason, /^Refused by Agent Nexus: a load runner \(k6 run --vus 20/);
  });

  test(`${host}: an ordinary recorded Bash call passes the seam`, () => {
    const e = envelope(`${host}-bash-echo`);
    assert.equal(e.tool_input.command, "echo probe-ok");
    assert.deepEqual(answer(e), { deny: false });
  });

  test(`${host}: the installed shell command hands the recorded runner line to agent-nexus and lets echo through`, { skip: WIN ? "the shell branch is POSIX sh" : false }, () => {
    const d = fs.mkdtempSync(path.join(TMP, `sh-${host}-`));
    const got = path.join(d, "stdin");
    const argv = path.join(d, "argv");
    const stub = path.join(d, "agent-nexus");
    // The stub keeps what it was given; its paths come in through the environment, never through the script text.
    fs.writeFileSync(stub, `#!/bin/sh\ncat > "$STUB_STDIN"\nprintf '%s\\n' "$@" > "$STUB_ARGV"\necho ANSWER\n`, { mode: 0o755 });
    const run = (e: unknown) => {
      fs.rmSync(got, { force: true });
      fs.rmSync(argv, { force: true });
      // Compact JSON, as both hosts write the payload to the hook's stdin.
      const input = JSON.stringify(e);
      const r = spawnSync("sh", ["-c", crowdSeamCommand(stub)], { input, encoding: "utf8", env: { ...process.env, STUB_STDIN: got, STUB_ARGV: argv } });
      const called = fs.existsSync(got);
      return {
        status: r.status,
        stdout: r.stdout.trim(),
        called,
        sameEnvelope: called ? fs.readFileSync(got, "utf8") === input : null,
        argv: called ? fs.readFileSync(argv, "utf8").split("\n").filter(Boolean) : null,
      };
    };
    assert.deepEqual(run(envelope(`${host}-bash-runner`)), { status: 0, stdout: "ANSWER", called: true, sameEnvelope: true, argv: ["__crowd-seam"] });
    assert.deepEqual(run(envelope(`${host}-bash-echo`)), { status: 0, stdout: "", called: false, sameEnvelope: null, argv: null });
  });
}

test("a browser-style MCP call: both hosts name it mcp__<server>__<tool> with the arguments as tool_input; only Claude adds mcp_server", () => {
  const claude = envelope("claude-mcp-browser");
  const codex = envelope("codex-mcp-browser");
  for (const e of [claude, codex]) {
    assert.equal(e.hook_event_name, "PreToolUse");
    assert.equal(e.tool_name, "mcp__stubbrowser__browser_navigate");
    assert.deepEqual(e.tool_input, { url: "http://127.0.0.1:9/fixture.html" });
  }
  assert.deepEqual(claude.mcp_server, { name: "stubbrowser", source: "dynamic" });
  // A hook-side mapping (browser 6.1) has to read the server from tool_name on Codex.
  assert.equal("mcp_server" in codex, false);
  // Not the crowd seam's business: it lets the call through.
  assert.deepEqual(answer(claude), { deny: false });
  assert.deepEqual(answer(codex), { deny: false });
});

test("codex: a file write reaches the hook as apply_patch with the patch text, not as Claude's Write", () => {
  const e = envelope("codex-apply-patch");
  assert.equal(e.hook_event_name, "PreToolUse");
  assert.equal(e.tool_name, "apply_patch");
  assert.equal(typeof e.tool_input.command, "string");
  // The path is relative to cwd and sits inside the patch: a Codex seam (crowd 3.8) has to read these lines.
  assert.match(e.tool_input.command, /^\*\*\* Begin Patch\n\*\*\* Add File: crowd-confirm\/probe\.txt\n/);
  assert.equal("file_path" in e.tool_input, false);
});

test("the hosts differ in the fields around the call", () => {
  const claude = envelope("claude-bash-runner");
  const codex = envelope("codex-bash-runner");
  assert.equal(typeof claude.transcript_path, "string");
  assert.equal(codex.transcript_path, null, "codex exec --ephemeral keeps no transcript");
  assert.equal("turn_id" in codex, true);
  assert.equal("model" in codex, true);
  assert.equal("prompt_id" in claude, true);
});

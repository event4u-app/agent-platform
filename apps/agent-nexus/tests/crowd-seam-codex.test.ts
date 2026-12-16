// road-to-a-crowd-that-asks-before-it-arrives 3.8: the crowd seam in Codex.
// Codex hands a PreToolUse hook a file write as `apply_patch` with the whole
// patch in `tool_input.command` (recorded 2026-12-16, codex-cli 0.172.0); the
// seam reads the patch's file lines and decides each path as it decides a
// Claude write. Every case runs on a temporary root or on a stubbed realpath;
// no agent session and no real state are touched.
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { CODEX_SEAM_MATCHER, crowdSeam, crowdSeamCommand, patchPaths } from "../src/crowd-seam.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WIN = process.platform === "win32";
const TMP = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "crowd-seam-codex-")));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function fixtureDir(): string {
  let dir = HERE;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, "tests", "fixtures", "hook-envelopes"))) return path.join(dir, "tests", "fixtures", "hook-envelopes");
    dir = path.dirname(dir);
  }
  throw new Error("tests/fixtures/hook-envelopes not found");
}
const recorded = (): Record<string, any> => JSON.parse(fs.readFileSync(path.join(fixtureDir(), "codex-apply-patch.json"), "utf8")).envelope;

const NO_LINKS = (): string => {
  throw new Error("ENOENT");
};
const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
const applyPatch = (command: unknown, cwd?: string) => ({ hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: { command }, ...(cwd ? { cwd } : {}) });

type Ctx = { root: string; platform?: NodeJS.Platform; realpath?: (p: string) => string };
function decide(payload: unknown, ctx: Ctx): { deny: false } | { deny: true; reason: string } {
  const out = crowdSeam(payload, ctx).stdout;
  if (out === "") return { deny: false };
  const h = JSON.parse(out).hookSpecificOutput;
  assert.equal(h.hookEventName, "PreToolUse");
  assert.equal(h.permissionDecision, "deny");
  return { deny: true, reason: h.permissionDecisionReason };
}
const denied = (payload: unknown, ctx: Ctx): string => {
  const d = decide(payload, ctx);
  assert.equal(d.deny, true, `expected deny: ${JSON.stringify(payload)}`);
  return (d as { reason: string }).reason;
};
const allowed = (payload: unknown, ctx: Ctx) => assert.deepEqual(decide(payload, ctx), { deny: false }, `expected allow: ${JSON.stringify(payload)}`);

// A posix root that need not exist: realpath stubbed, so no file system is read.
const ROOT = "/state/agent-switch";
const POSIX: Ctx = { root: ROOT, platform: "linux", realpath: NO_LINKS };

// ---- the reader ---------------------------------------------------------------------------

test("the patch reader returns every path a patch writes: added, updated, deleted and the target of a move", () => {
  assert.deepEqual(patchPaths(recorded().tool_input.command), ["crowd-confirm/probe.txt"]);
  assert.deepEqual(
    patchPaths(patch("*** Add File: a.txt", "+x", "*** Update File: src/b.ts", "*** Move to: src/c.ts", "@@", "-y", "+z", "*** Delete File: d.md")),
    ["a.txt", "src/b.ts", "src/c.ts", "d.md"],
  );
});

test("the reader takes CRLF lines, surrounding blanks and a here-document around the patch", () => {
  assert.deepEqual(patchPaths(patch("*** Add File: a.txt", "+x").replace(/\n/g, "\r\n")), ["a.txt"]);
  assert.deepEqual(patchPaths(`apply_patch <<'EOF'\n${patch("  *** Update File: b.txt  ", "@@", "+x")}\nEOF\n`), ["b.txt"]);
});

test("a patch the reader cannot read with certainty is null: no file line, an empty path, a header it does not know", () => {
  assert.equal(patchPaths(""), null);
  assert.equal(patchPaths("*** Begin Patch\n*** End Patch"), null);
  assert.equal(patchPaths(patch("*** Add File: ", "+x")), null);
  assert.equal(patchPaths(patch("***Add File: a.txt", "+x")), null, "a header without its space");
  assert.equal(patchPaths(patch("*** Add file: a.txt", "+x")), null, "a header in another case");
  assert.equal(patchPaths(patch("*** Rename File: a.txt", "+x")), null, "a header the seam does not know");
  assert.equal(patchPaths(patch("*** Add File: ok.txt", "+x", "*** Move To: crowd-confirm/p")), null, "one unreadable header spoils the patch");
});

// ---- the decision -------------------------------------------------------------------------

test("the recorded Codex envelope is refused: its patch adds a file to the confirm folder", () => {
  const e = recorded();
  const reason = denied(e, { root: e.cwd, platform: "linux", realpath: NO_LINKS });
  assert.match(reason, /^Refused by Agent Nexus: apply_patch of crowd-confirm\/probe\.txt, a crowd file only Agent Nexus writes/);
  assert.match(reason, /agent-nexus crowd ask/);
});

test("apply_patch into any crowd store is refused: add, update, delete, a move into it and a move out of it", () => {
  const cwd = "/work/repo";
  for (const lines of [
    ["*** Add File: /state/agent-switch/crowd-confirm/t", "+x"],
    ["*** Update File: /state/agent-switch/crowd-runs.json", "@@", "+x"],
    ["*** Delete File: /state/agent-switch/crowd-runs.json.lock/owner"],
    ["*** Add File: /state/agent-switch/crowd-ramps.json", "+{}"],
    ["*** Update File: notes.txt", "*** Move to: /state/agent-switch/crowd-confirm/t", "@@", "+x"],
    ["*** Update File: /state/agent-switch/crowd-confirm/t", "*** Move to: notes.txt", "@@", "+x"],
    ["*** Add File: ok.txt", "+x", "*** Add File: ../../state/agent-switch/crowd-confirm/t", "+x"],
  ]) {
    denied(applyPatch(patch(...lines), cwd), POSIX);
  }
});

test("apply_patch elsewhere is allowed, also beside the state root and in a folder whose name only starts like a store", () => {
  allowed(applyPatch(patch("*** Add File: src/a.ts", "+x", "*** Update File: README.md", "@@", "+y"), "/work/repo"), POSIX);
  allowed(applyPatch(patch("*** Add File: /state/agent-switch/notes/crowd-confirm.md", "+x"), "/work/repo"), POSIX);
  allowed(applyPatch(patch("*** Add File: /state/agent-switch/crowd-confirmed/x", "+x"), "/work/repo"), POSIX);
});

test("a case-changed store path is refused where the file system ignores case", () => {
  denied(applyPatch(patch("*** Add File: /State/Agent-Switch/CROWD-CONFIRM/t", "+x"), "/work"), { root: ROOT, platform: "darwin", realpath: NO_LINKS });
  allowed(applyPatch(patch("*** Add File: /State/Agent-Switch/CROWD-CONFIRM/t", "+x"), "/work"), POSIX);
  denied(applyPatch(patch("*** Add File: C:\\Users\\p\\.agent-switch\\Crowd-Runs.json", "+x"), "C:\\work"), { root: "C:\\Users\\p\\.agent-switch", platform: "win32", realpath: NO_LINKS });
});

test("apply_patch the seam cannot check is refused: no readable patch, no string command, a relative path without cwd", () => {
  assert.match(denied(applyPatch(patch("*** Rename File: a", "+x"), "/work"), POSIX), /apply_patch the crowd seam cannot read with certainty/);
  assert.match(denied(applyPatch(42, "/work"), POSIX), /apply_patch without a patch the crowd seam can read/);
  assert.match(denied({ hook_event_name: "PreToolUse", tool_name: "apply_patch", tool_input: {}, cwd: "/work" }, POSIX), /apply_patch without a patch/);
  assert.match(denied(applyPatch(patch("*** Add File: a.txt", "+x")), POSIX), /relative path without a folder to resolve it in/);
});

test("apply_patch through a symlinked folder that ends in the confirm folder is refused (real file system)", { skip: WIN ? "symlinks need extra rights on Windows" : false }, () => {
  const root = path.join(TMP, "root");
  const work = path.join(TMP, "work");
  fs.mkdirSync(path.join(root, "crowd-confirm"), { recursive: true });
  fs.mkdirSync(work, { recursive: true });
  fs.symlinkSync(path.join(root, "crowd-confirm"), path.join(work, "innocent"));
  denied(applyPatch(patch("*** Add File: innocent/proof", "+x"), work), { root });
  allowed(applyPatch(patch("*** Add File: other/file", "+x"), work), { root });
});

test("the Codex matcher covers Codex's shell and its patch tool", () => {
  const re = new RegExp(`^(?:${CODEX_SEAM_MATCHER})$`);
  for (const t of ["Bash", "apply_patch"]) assert.ok(re.test(t), t);
  assert.ok(!re.test("mcp__stubbrowser__browser_navigate"));
});

// ---- through the installed command --------------------------------------------------------

test("the recorded Codex envelope is refused through the installed shell command and the seam's own CLI entry", { skip: WIN ? "the shell branch is POSIX sh" : false }, () => {
  const e = recorded();
  const d = fs.mkdtempSync(path.join(TMP, "sh-"));
  const bin = path.join(d, "agent-nexus");
  // The stub is the CLI's `__crowd-seam`: it runs the compiled seam with the root from the environment.
  const seamUrl = pathToFileURL(path.resolve(HERE, "../src/crowd-seam.js")).href;
  fs.writeFileSync(
    bin,
    `#!/bin/sh\n[ "$1" = __crowd-seam ] || exit 9\nexec "$NODE_BIN" --input-type=module -e 'const { cmdCrowdSeam } = await import(process.env.SEAM_URL); cmdCrowdSeam(process.env.SEAM_ROOT);'\n`,
    { mode: 0o755 },
  );
  const r = spawnSync("sh", ["-c", crowdSeamCommand(bin)], {
    input: JSON.stringify(e),
    encoding: "utf8",
    env: { ...process.env, NODE_BIN: process.execPath, SEAM_URL: seamUrl, SEAM_ROOT: e.cwd },
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stderr, "");
  const h = JSON.parse(r.stdout).hookSpecificOutput;
  assert.equal(h.permissionDecision, "deny");
  assert.match(h.permissionDecisionReason, /apply_patch of crowd-confirm\/probe\.txt/);
  // The same patch outside the store passes through the same command with nothing on stdout.
  const ok = spawnSync("sh", ["-c", crowdSeamCommand(bin)], {
    input: JSON.stringify({ ...e, tool_input: { command: patch("*** Add File: notes.txt", "+x") } }),
    encoding: "utf8",
    env: { ...process.env, NODE_BIN: process.execPath, SEAM_URL: seamUrl, SEAM_ROOT: e.cwd },
  });
  assert.deepEqual([ok.status, ok.stdout, ok.stderr], [0, "", ""]);
});

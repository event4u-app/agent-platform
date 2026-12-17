import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { shellLine } from "../src/resume.js";

// End-to-end smokes over the BUILT CLI (`dist/index.js`) — the layer the round-2
// blocker (F1) lived in, previously untested. Requires `npm run build` first
// (CI runs it); skips cleanly otherwise so a bare `npm test` never false-fails.
const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../dist/index.js");
const gate = { skip: fs.existsSync(CLI) ? false : "run `npm run build` first (dist/index.js missing)" };

function run(home: string, args: string[]): string {
  return execFileSync("node", [CLI, ...args], {
    env: { ...process.env, AGENT_SWITCH_HOME: home },
    encoding: "utf8",
  });
}

function seed(home: string, provider: string, name: string): void {
  const dir = path.join(home, provider, name, "config");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, provider === "claude" ? ".claude.json" : "auth.json"), "{}");
}

/** A Claude credential on `plan`; every plan takes part in balancing. */
function onPlan(home: string, name: string, plan = "max"): void {
  fs.writeFileSync(path.join(home, "claude", name, "config", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t", subscriptionType: plan } }));
}

test("flag-first `remove --provider codex opfer` removes opfer, NOT codex (F1 repro)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "codex", "codex"); // the wrong target the bug used to hit
    seed(home, "codex", "opfer"); // the intended target
    run(home, ["remove", "--provider", "codex", "opfer", "--force"]);
    assert.equal(fs.existsSync(path.join(home, "codex", "opfer")), false); // intended one gone
    assert.equal(fs.existsSync(path.join(home, "codex", "codex")), true); // bystander survived
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("flag-first `use --provider codex work` activates the right profile", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "codex", "work");
    run(home, ["use", "--provider", "codex", "work"]);
    const state = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
    assert.equal(state.active.codex, "work");
    assert.equal(state.active.claude, null); // did not touch the wrong provider
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover --in-place` refuses combos that break its contract (before any file op)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    assert.throws(() => run(home, ["takeover", "sess-1", "--to", "work", "--in-place", "--print-only"]), /--in-place cannot be combined/i);
    assert.throws(() => run(home, ["takeover", "sess-1", "--to", "work", "--in-place", "--keep-source"]), /--in-place cannot be combined/i);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`apps --json` lists the registered claude-desktop app", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const apps = JSON.parse(run(home, ["apps", "--json"]));
    const cd = apps.find((a: any) => a.id === "claude-desktop");
    assert.ok(cd, "claude-desktop should be listed");
    assert.equal(cd.provider, "claude");
    assert.equal(cd.strategy, "user-data-dir");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// Never runs a real launch: unknown-app + missing-profile both error BEFORE the
// isInstalled/spawn step, so the app is never opened by the test.
test("`open` errors before launching: usage, unknown app, and missing profile", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    assert.throws(() => run(home, ["open"]), /usage: agent-nexus open/i);
    assert.throws(() => run(home, ["open", "no-such-app"]), /unknown app/i);
    // registered app but nothing to launch → errors before any launch. The exact
    // reason is platform-dependent: non-macOS hits the "macOS-only" guard first;
    // on macOS it reaches "no profile given". Either proves no launch happened.
    assert.throws(() => run(home, ["open", "claude-desktop"]), /mac.?os-only|no profile given and none active/i);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`label` tags a profile and surfaces it in `list --json`", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    run(home, ["label", "work", "Work"]);
    const rows = JSON.parse(run(home, ["list", "--json"]));
    assert.equal(rows.find((r: any) => r.name === "work").label, "Work");
    run(home, ["label", "work", "none"]); // clear
    const cleared = JSON.parse(run(home, ["list", "--json"]));
    assert.equal(cleared.find((r: any) => r.name === "work").label, null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`autoswitch on --threshold` persists and defaults OFF", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    assert.match(run(home, ["autoswitch", "status"]), /claude: near-limit notifications OFF/);
    run(home, ["autoswitch", "on", "--threshold", "88"]); // defaults to claude
    const state = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
    assert.equal(state.autoSwitch.claude.enabled, true);
    assert.equal(state.autoSwitch.claude.threshold, 88); // value did not leak to a positional
    assert.equal(state.autoSwitch.codex.enabled, false); // per-provider: codex untouched
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`autoswitch on --tag work` persists the tag scope and surfaces it in status --json", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    run(home, ["autoswitch", "on", "--threshold", "90", "--tag", "work"]); // case-insensitive → "Work"
    const state = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
    assert.equal(state.autoSwitch.claude.enabled, true);
    assert.equal(state.autoSwitch.claude.threshold, 90);
    assert.equal(state.autoSwitch.claude.tag, "Work"); // normalized to the canonical label
    const status = JSON.parse(run(home, ["autoswitch", "status", "--json"]));
    assert.equal(status.claude.tag, "Work");
    // clearing back to all
    run(home, ["autoswitch", "on", "--tag", "all"]);
    assert.equal(JSON.parse(run(home, ["autoswitch", "status", "--json"])).claude.tag, "all");
    // an invalid tag is rejected, not silently accepted
    assert.throws(() => run(home, ["autoswitch", "on", "--tag", "nope"]), /--tag must be one of/i);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`uninstall --force` removes all agent-nexus data", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "codex", "oai");
    assert.equal(fs.existsSync(home), true);
    run(home, ["uninstall", "--force"]);
    assert.equal(fs.existsSync(home), false); // ROOT gone
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`uninstall --force` stops, removing nothing, while a vault step holds its account's lock (5.5m)", gate, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const { openDriverSync } = await import("../src/store/driver.js");
  fs.mkdirSync(path.join(home, "store", "vault-locks"), { recursive: true });
  const held = openDriverSync(path.join(home, "store", "vault-locks", "a.db"));
  try {
    seed(home, "claude", "work");
    held.exec("BEGIN IMMEDIATE");
    const r = spawnSync("node", [CLI, "uninstall", "--force"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /a vault copy, restore, retention or clear is running/);
    assert.equal(fs.existsSync(path.join(home, "claude", "work")), true, "nothing was removed");
  } finally {
    held.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`uninstall` without --force does not delete anything", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const out = run(home, ["uninstall"]);
    assert.match(out, /--force/);
    assert.equal(fs.existsSync(path.join(home, "claude", "work")), true); // untouched
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`deactivate --provider codex` clears only that provider's active profile", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "codex", "work");
    seed(home, "claude", "main");
    run(home, ["use", "--provider", "codex", "work"]);
    run(home, ["use", "main"]); // claude active
    run(home, ["deactivate", "--provider", "codex"]);
    const state = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
    assert.equal(state.active.codex, null); // cleared
    assert.equal(state.active.claude, "main"); // untouched
    assert.equal(fs.existsSync(path.join(home, "codex", "work")), true); // profile itself kept
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("first `dir` after a v1→v2 upgrade migrates and prints only the clean config path (N1)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    // v1 flat layout + v1 state, active profile, no v2 marker yet.
    fs.mkdirSync(path.join(home, "legacy", "config"), { recursive: true });
    fs.writeFileSync(path.join(home, "legacy", "config", ".claude.json"), "{}");
    fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ active: "legacy" }));

    // The shell wrapper captures STDOUT only (`dir="$(agent-nexus dir 2>/dev/null)"`).
    const out = execFileSync("node", [CLI, "dir"], {
      env: { ...process.env, AGENT_SWITCH_HOME: home },
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"], // drop stderr, like the wrapper
    }).trim();

    // `dir` must have triggered migration and returned exactly the migrated path
    // — one line, no status noise (that goes to stderr).
    assert.equal(out, path.join(home, "claude", "legacy", "config"));
    assert.equal(fs.existsSync(path.join(home, "claude", "legacy", "config")), true);
    assert.ok(!out.includes("Migrated"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------- sessions + takeover (road-to-session-handoff, Phases 1-2) --------
// All file mechanics on seeded fakes; the real `claude --resume` semantics are
// contract-gated. `--print-only` keeps every test launch-free, and execFileSync
// has no TTY stdin, so the exec-into-session branch can never fire here.

function seedTranscript(home: string, profile: string, encDir: string, id: string): string {
  const dir = path.join(home, "claude", profile, "config", "projects", encDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({ cwd: "/tmp/proj", summary: "seeded" })}\n{"type":"user","opaque":1}\n`);
  return file;
}

/** One finalized main-chain answer that wrote 600 tokens to the 1h cache. */
function cachedAnswer(ts: string): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: ts,
    message: {
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      usage: { input_tokens: 2, cache_read_input_tokens: 180_000, cache_creation_input_tokens: 600, output_tokens: 400, cache_creation: { ephemeral_1h_input_tokens: 600, ephemeral_5m_input_tokens: 0 } },
    },
  });
}

test("`sessions --json` lists seeded transcripts with metadata only (GUI contract)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seedTranscript(home, "work", "-tmp-proj", "0000-e2e-id");
    const rows = JSON.parse(run(home, ["sessions", "--json"]));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].provider, "claude");
    assert.equal(rows[0].profile, "work");
    assert.equal(rows[0].sessionId, "0000-e2e-id");
    assert.equal(rows[0].cwd, "/tmp/proj");
    assert.equal(rows[0].live, false);
    assert.equal(rows[0].cache, null, "no assistant line, no cache reading");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions --json` lists a session's subagents from its hooks, and leaves `children` out without them", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seedTranscript(home, "work", "-tmp-proj", "0000-parent");
    const before = JSON.parse(run(home, ["sessions", "--json"]));
    assert.ok(!("children" in before[0]), "no hooks: no children field, not an empty list");
    // Without hooks: Claude Code's own files next to the session list the subagent (arena r2 04 F2).
    const sub = path.join(home, "claude", "work", "config", "projects", "-tmp-proj", "0000-parent", "subagents");
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(path.join(sub, "agent-x.jsonl"), "");
    fs.writeFileSync(path.join(sub, "agent-x.meta.json"), JSON.stringify({ agentType: "Explore", description: "Map the schema", toolUseId: "tu1", finished: true }));
    const listed = JSON.parse(run(home, ["sessions", "--json"]))[0];
    assert.deepEqual([listed.childCount, listed.childSource], [1, "files"]);
    const { startedAt: _s, endedAt: _e, ...x } = listed.children[0];
    assert.deepEqual(x, { kind: "subagent", agentId: "x", state: "done", source: "files", type: "Explore", toolUseId: "tu1", description: "Map the schema" });
    // A file that links out of the session's folder is only counted, never read (symlinks need privileges on Windows).
    if (process.platform !== "win32") {
      const far = fs.mkdtempSync(path.join(os.tmpdir(), "asw-far-"));
      fs.writeFileSync(path.join(far, "t.jsonl"), "");
      fs.unlinkSync(path.join(sub, "agent-x.jsonl"));
      fs.symlinkSync(path.join(far, "t.jsonl"), path.join(sub, "agent-x.jsonl"));
      const counted = JSON.parse(run(home, ["sessions", "--json"]))[0];
      assert.deepEqual([counted.childCount, counted.childSource, "children" in counted], [1, "counted", false]);
    }
    fs.rmSync(sub, { recursive: true });

    run(home, ["hooks", "install", "work"]);
    assert.deepEqual(JSON.parse(run(home, ["sessions", "--json"]))[0].children, [], "hooks, no subagent yet: empty");

    const cfg = path.join(home, "claude", "work", "config");
    const hook = (payload: object) =>
      execFileSync("node", [CLI, "__hook-event"], { env: { ...process.env, AGENT_SWITCH_HOME: home, CLAUDE_CONFIG_DIR: cfg }, input: JSON.stringify(payload) });
    for (let i = 1; i <= 4; i++) {
      hook({ hook_event_name: "SubagentStart", session_id: "0000-parent", agent_id: `a${i}`, agent_type: "general-purpose", cwd: i <= 2 ? `/tmp/proj/.worktrees/w${i}` : "/tmp/proj" });
    }
    hook({ hook_event_name: "SubagentStop", session_id: "0000-parent", agent_id: "a1", agent_type: "general-purpose", cwd: "/tmp/proj/.worktrees/w1", last_assistant_message: "secret answer" });

    const kids = JSON.parse(run(home, ["sessions", "--json"]))[0].children;
    assert.equal(kids.length, 4, "4 subagents, 4 children");
    const { startedAt, endedAt, ...first } = kids[0];
    assert.deepEqual(first, { kind: "subagent", agentId: "a1", type: "general-purpose", state: "done", cwd: "/tmp/proj/.worktrees/w1", source: "hook" });
    assert.ok(Date.parse(startedAt) <= Date.parse(endedAt), "its hook times: started, then stopped");
    assert.deepEqual(kids.slice(1).map((k: any) => k.state), ["running", "running", "running"]);
    const ring = fs.readFileSync(path.join(home, "events", "claude-work.jsonl"), "utf8");
    assert.ok(!ring.includes("secret answer"), "the subagent's answer is never stored");

    // A council seat names its parent through the lineage contract; a child of a
    // hosted window through AGENT_SWITCH_HOST_PANE. Both arrive via the seat's own hook.
    seedTranscript(home, "work", "-tmp-seat", "1111-seat");
    seedTranscript(home, "work", "-tmp-kid", "2222-kid");
    const seat = (payload: object, env: Record<string, string>) =>
      execFileSync("node", [CLI, "__hook-event"], { env: { ...process.env, AGENT_SWITCH_HOME: home, CLAUDE_CONFIG_DIR: cfg, ...env }, input: JSON.stringify(payload) });
    seat({ hook_event_name: "SessionStart", session_id: "1111-seat", source: "startup" }, { AGENT_SWITCH_PARENT_SESSION: "claude/work/0000-parent", AGENT_SWITCH_PARENT_KIND: "council", AGENT_SWITCH_PARENT_LABEL: "seat 1" });
    seat({ hook_event_name: "SessionStart", session_id: "2222-kid", source: "startup" }, { AGENT_SWITCH_HOST_PANE: "claude/work/0000-parent" });
    const rows = JSON.parse(run(home, ["sessions", "--json"]));
    const parentRow = rows.find((r: any) => r.sessionId === "0000-parent");
    assert.deepEqual(parentRow.children.slice(4).map((c: any) => [c.kind, c.sessionKey, c.source]), [["council", "claude/work/1111-seat", "lineage"], ["started_by", "claude/work/2222-kid", "host"]]);
    assert.equal(parentRow.childCount, 6);
    assert.equal(parentRow.childSource, "hook+host+lineage");
    assert.equal(rows.find((r: any) => r.sessionId === "1111-seat").parent, "claude/work/0000-parent");

    // /clear in the same Claude process: the new session continues the cleared one's conversation
    // (road-to-a-window-that-keeps-its-conversation 1.4): one row, the root's, never a row of its own.
    seedTranscript(home, "work", "-tmp-clr", "3333-before");
    seedTranscript(home, "work", "-tmp-clr", "4444-after");
    seat({ hook_event_name: "SessionStart", session_id: "3333-before", source: "startup" }, { CLAUDE_PID: "4242" });
    seat({ hook_event_name: "SessionStart", session_id: "4444-after", source: "clear" }, { CLAUDE_PID: "4242" });
    const listedNow = JSON.parse(run(home, ["sessions", "--json"]));
    assert.equal(listedNow.find((r: any) => r.sessionId === "4444-after"), undefined, "a cleared successor is no row of its own");
    const conv = listedNow.find((r: any) => r.sessionId === "3333-before");
    assert.deepEqual(conv.conversation, { root: "claude/work/3333-before", parts: ["claude/work/3333-before", "claude/work/4444-after"], tip: "claude/work/4444-after", clears: 1 });
    assert.ok(!conv.conversation.parts.includes(conv.parent), "its parent is never a part of its own conversation");
    assert.deepEqual(listedNow.find((r: any) => r.sessionId === "0000-parent").conversation.parts, ["claude/work/0000-parent"], "every row carries its conversation");

    const tree = JSON.parse(run(home, ["sessions", "--tree", "--json"]));
    assert.deepEqual(tree.map((r: any) => r.sessionId).sort(), ["0000-parent", "3333-before"], "roots only");
    const node = (id: string) => tree.find((r: any) => r.sessionId === id);
    assert.deepEqual(node("0000-parent").sessions.map((r: any) => r.sessionId).sort(), ["1111-seat", "2222-kid"]);
    assert.deepEqual(node("3333-before").sessions, [], "the parts of one conversation are no tree of their own");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`needs` lists what waits, says where to answer, hides on later and keeps history", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work"); // .claude.json without an account: not signed in
    const cfg = path.join(home, "claude", "work", "config");
    fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@example.com", accountUuid: "u" } }));
    const file = seedTranscript(home, "work", "-tmp-proj", "0000-asks");
    const t = new Date(Date.now() - 60_000);
    fs.utimesSync(file, t, t);
    fs.mkdirSync(path.join(home, "events"));
    fs.writeFileSync(path.join(home, "events", "claude-work.jsonl"), JSON.stringify({ event: "Notification", sessionId: "0000-asks", notificationType: "permission_prompt", at: new Date(t.getTime() + 1000).toISOString() }) + "\n");
    // The asking session still runs (this test's own process stands in for it): only a running session asks.
    fs.mkdirSync(path.join(cfg, "sessions"));
    fs.writeFileSync(path.join(cfg, "sessions", `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-asks", status: "waiting" }));
    seed(home, "claude", "side"); // no account at all

    const first = JSON.parse(run(home, ["needs", "--json"]));
    assert.deepEqual(first.items.map((i: any) => [i.kind, i.who, i.verb]), [["approval", "seeded", "Focus terminal"], ["signin", "side", "Sign in"]]);

    run(home, ["needs", "later", first.items[1].id]);
    assert.equal(JSON.parse(run(home, ["needs", "--json"])).items.length, 1, "later hides it");

    fs.utimesSync(file, new Date(), new Date()); // the user answered in the terminal
    const after = JSON.parse(run(home, ["needs", "--json"]));
    assert.deepEqual(after.items, []);
    assert.equal(after.history[0].kind, "approval", "the answered prompt is history");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`needs` names a near-limit window by its label when the usage history is the newest source", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    fs.writeFileSync(path.join(home, "claude", "work", "config", ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: "a@example.com", accountUuid: "u" } }));
    // History samples keep only the key; the window still reads "5h", never "five_hour".
    const at = new Date(Date.now() - 60_000).toISOString();
    fs.writeFileSync(path.join(home, "claude", "work", "usage-history.json"), JSON.stringify({ samples: [{ at, windows: [{ key: "five_hour", utilization: 100 }, { key: "seven_day_opus", utilization: 99 }] }] }));
    const limits = () => JSON.parse(run(home, ["needs", "--json"])).items.filter((i: any) => i.kind === "limit");
    // Nothing runs on the account: nothing to warn about (owner, 2026-11-26).
    assert.deepEqual(limits(), []);
    // A program left over from a session that moved on to another account: its transcript is there, so nothing runs here.
    const sess = path.join(home, "claude", "work", "config", "sessions");
    fs.mkdirSync(sess, { recursive: true });
    seed(home, "claude", "side");
    seedTranscript(home, "side", "-tmp-proj", "0000-moved-away");
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-moved-away", status: "idle" }));
    assert.deepEqual(limits(), [], "a leftover program of a session that lives on another account");
    // A session of this account runs (this test's own process stands in for it): the warning names the window by its label.
    seedTranscript(home, "work", "-tmp-proj", "0000-live");
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-live", status: "busy" }));
    assert.deepEqual(limits().map((i: any) => i.what), ["100% of 5h"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions --json` git facts follow the folder of the newest turn (a worktree switch shows after the next turn)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-")));
    const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
    g("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a"), "1");
    g("add", ".");
    g("commit", "-qm", "one");
    g("worktree", "add", "-q", "-b", "feat/wt", path.join(repo, ".wt"));
    seed(home, "claude", "work");
    const dir = path.join(home, "claude", "work", "config", "projects", "-repo");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "5555-git.jsonl"), JSON.stringify({ type: "user", cwd: repo, summary: "git" }) + "\n");
    const before = JSON.parse(run(home, ["sessions", "--json"]))[0].git;
    assert.deepEqual([before.branch, before.worktree, before.cwdSource], ["main", false, "transcript"]);

    run(home, ["hooks", "install", "work"]);
    execFileSync("node", [CLI, "__hook-event"], { env: { ...process.env, AGENT_SWITCH_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, "claude", "work", "config") }, input: JSON.stringify({ hook_event_name: "Stop", session_id: "5555-git", cwd: path.join(repo, ".wt") }) });
    const after = JSON.parse(run(home, ["sessions", "--json"]))[0].git;
    assert.deepEqual([after.branch, after.worktree, after.cwdSource], ["feat/wt", true, "hook"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("library: pin copies to the vault, name/tag/search, restore after Claude deleted the transcript", { ...gate, skip: gate.skip || (Number(process.versions.node.split(".")[0]) < 22 ? "the library needs node:sqlite" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const file = seedTranscript(home, "work", "-tmp-lib", "7f3c2a91-4b1e");
    run(home, ["sessions", "pin", "7f3c2a91-4b1e"]);
    run(home, ["sessions", "name", "7f3c2a91-4b1e", "Release", "notes"]);
    run(home, ["sessions", "tag", "7f3c2a91-4b1e", "docs"]);
    const hits = JSON.parse(run(home, ["sessions", "search", "release", "--json"]));
    assert.deepEqual(hits.map((h: any) => [h.key, h.library.name, h.library.tags, h.library.pinned]), [["claude/work/7f3c2a91-4b1e", "Release notes", ["docs"], true]]);
    assert.ok(fs.existsSync(path.join(home, "vault", "claude", "work", "7f3c2a91-4b1e", "transcript.jsonl")), "pinning copied it");

    const original = fs.readFileSync(file, "utf8");
    fs.rmSync(file); // Claude's cleanup
    run(home, ["sessions", "vault", "claude/work/7f3c2a91-4b1e", "restore"]);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.deepEqual(JSON.parse(run(home, ["sessions", "search", "nothing-like-this", "--json"])), []);

    // A Codex session is one rollout file: pinned, vaulted and restored the same way.
    const rollout = seedCodexRollout(home, "work", CODEX_UUID);
    run(home, ["sessions", "pin", CODEX_UUID]);
    const codexOriginal = fs.readFileSync(rollout, "utf8");
    fs.rmSync(rollout);
    run(home, ["sessions", "vault", `codex/work/${CODEX_UUID}`, "restore"]);
    assert.equal(fs.readFileSync(rollout, "utf8"), codexOriginal);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions vault <session>`: a manual copy is pinned, so the retention rule never prunes it", { ...gate, skip: gate.skip || (Number(process.versions.node.split(".")[0]) < 22 ? "the library needs node:sqlite" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seedTranscript(home, "work", "-tmp-lib", "5e5e-manual");
    assert.match(run(home, ["sessions", "vault", "5e5e-manual"]), /pinned/);
    assert.ok(fs.existsSync(path.join(home, "vault", "claude", "work", "5e5e-manual", "transcript.jsonl")));
    const e = JSON.parse(run(home, ["sessions", "library", "--json"])).entries.find((x: any) => x.key === "claude/work/5e5e-manual");
    assert.equal(e.pinned, true);
    if (process.platform !== "win32") {
      // A vault folder that is a link to somewhere else: refused, nothing behind it touched.
      const outside = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-out-"));
      fs.mkdirSync(path.join(outside, "work"));
      fs.writeFileSync(path.join(outside, "work", "keep.txt"), "x");
      fs.symlinkSync(outside, path.join(home, "vault", "codex"));
      assert.match(runFail(home, ["sessions", "vault", "clear", "work", "--provider", "codex", "--yes"]), /nothing removed: .*symlink/);
      assert.ok(fs.existsSync(path.join(outside, "work", "keep.txt")));
      fs.rmSync(outside, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions vault clear`: asks first, then removes one account's or all vault copies; transcripts stay", { ...gate, skip: gate.skip || (Number(process.versions.node.split(".")[0]) < 22 ? "the library needs node:sqlite" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "home");
    const a = seedTranscript(home, "work", "-tmp-lib", "6a6a-vault-a");
    const b = seedTranscript(home, "home", "-tmp-lib", "6b6b-vault-b");
    run(home, ["sessions", "pin", "6a6a-vault-a"]);
    run(home, ["sessions", "pin", "6b6b-vault-b"]);
    const vault = (acct: string, id: string) => path.join(home, "vault", "claude", acct, id, "transcript.jsonl");
    assert.ok(fs.existsSync(vault("work", "6a6a-vault-a")) && fs.existsSync(vault("home", "6b6b-vault-b")));

    // Without --yes it only says what would go.
    const dry = JSON.parse(run(home, ["sessions", "vault", "clear", "work", "--json"]));
    assert.deepEqual([dry.wouldRemove, dry.removed], [["claude/work/6a6a-vault-a"], []]);
    assert.ok(fs.existsSync(vault("work", "6a6a-vault-a")));

    const one = JSON.parse(run(home, ["sessions", "vault", "clear", "work", "--yes", "--json"]));
    assert.deepEqual([one.removed, one.released], [["claude/work/6a6a-vault-a"], ["claude/work/6a6a-vault-a"]], "a cleared pin is released, so the next round does not copy it back");
    assert.ok(!fs.existsSync(path.join(home, "vault", "claude", "work")));
    assert.ok(fs.existsSync(vault("home", "6b6b-vault-b")), "the other account keeps its copy");
    assert.ok(fs.existsSync(a), "the provider's transcript stays");
    assert.equal(JSON.parse(run(home, ["sessions", "library", "--json"])).entries.find((e: any) => e.key === "claude/work/6a6a-vault-a").kept.state, "at-risk", "no copy: Claude's cleanup can take it again");
    assert.equal(JSON.parse(run(home, ["sessions", "library", "--json"])).entries.find((e: any) => e.key === "claude/work/6a6a-vault-a").pinned, false);

    assert.match(runFail(home, ["sessions", "vault", "clear"]), /usage: agent-nexus sessions vault clear/);
    assert.match(run(home, ["sessions", "vault", "clear", "--all", "--yes"]), /Removed 1 vault cop/);
    assert.ok(!fs.existsSync(path.join(home, "vault")));
    assert.ok(fs.existsSync(b));

    // The retention rule: shown, set, turned off.
    assert.deepEqual(JSON.parse(run(home, ["sessions", "vault", "retention", "--json"])), { maxAgeDays: 90, maxBytes: null });
    run(home, ["sessions", "vault", "retention", "--days", "30", "--max-mb", "500"]);
    assert.deepEqual(JSON.parse(run(home, ["sessions", "vault", "retention", "--json"])), { maxAgeDays: 30, maxBytes: 500 * 1024 * 1024 });
    run(home, ["sessions", "vault", "retention", "--days", "off"]);
    assert.equal(JSON.parse(run(home, ["sessions", "vault", "retention", "--json"])).maxAgeDays, null);
    run(home, ["sessions", "keep", "auto", "off"]);
    assert.equal(JSON.parse(run(home, ["sessions", "vault", "retention", "--json"])).maxBytes, 500 * 1024 * 1024, "the auto-keep switch leaves the retention alone");
    assert.match(runFail(home, ["sessions", "vault", "retention", "--days", "-1"]), /--days is a number of days or off/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions resume`: a dirty checkout gets a new worktree at the session's last commit, with the commands", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-res-")));
    const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
    g("init", "-q", "-b", "main");
    fs.writeFileSync(path.join(repo, "a"), "1");
    g("add", ".");
    g("commit", "-qm", "one");
    const sha = g("rev-parse", "HEAD").trim();
    fs.writeFileSync(path.join(repo, "a"), "work in progress");
    seed(home, "claude", "work");
    const dir = path.join(home, "claude", "work", "config", "projects", "-repo");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "6666-resume.jsonl"), JSON.stringify({ type: "user", cwd: repo }) + "\n");
    const p = JSON.parse(run(home, ["sessions", "resume", "6666-resume", "--json"]));
    assert.equal(p.target, "new_worktree");
    assert.ok(p.checks.some((c: any) => !c.ok && /not committed/.test(c.text)));
    assert.deepEqual(p.commands[0], ["git", "-C", repo, "worktree", "add", "--detach", `${repo}-resume-6666-res`, sha]);
    // Quoted by the same rule the command uses (a Windows path always is: it has backslashes).
    assert.equal(p.commandLines[1], shellLine(["agent-nexus", "run", "work", "--cwd", `${repo}-resume-6666-res`, "--", "--resume", "6666-resume"]));
    assert.equal(fs.existsSync(`${repo}-resume-6666-res`), false, "nothing ran without --yes");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/** node's folder and a folder with git but no provider CLI. The preflight reads the checkout with git; without it a
 *  dirty checkout reads as no repo and the plan as same_cwd. The git is the one that made the fixture: on a macOS
 *  runner /usr/bin/git is Apple's, older than the Homebrew git first on PATH, and did not read its checkout.
 *  On POSIX that git is linked into a folder of its own; on Windows git is not in /usr/bin but in `Git\cmd`. */
function pathWithGitNoProvider(scratch: string): string {
  const names = (n: string) => (process.platform === "win32" ? [`${n}.exe`, `${n}.cmd`] : [n]);
  const has = (dir: string, n: string) => names(n).some((f) => fs.existsSync(path.join(dir, f)));
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter(Boolean);
  let git: string | undefined;
  if (process.platform === "win32") {
    git = dirs.find((d) => has(d, "git") && !has(d, "claude") && !has(d, "codex"));
  } else {
    const first = dirs.find((d) => has(d, "git"));
    assert.ok(first, "git is on PATH");
    git = path.join(scratch, "git-only");
    fs.mkdirSync(git, { recursive: true });
    fs.symlinkSync(fs.realpathSync(path.join(first, "git")), path.join(git, "git"));
  }
  assert.ok(git, "a folder on PATH has git and no provider CLI");
  return [...new Set([path.dirname(process.execPath), git, "/usr/bin", "/bin"])].join(path.delimiter);
}

/** A dirty checkout with one Claude session in it: the preflight's target is new_worktree. */
function dirtyResumeFixture(home: string) {
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-res-")));
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
  g("init", "-q", "-b", "main");
  fs.writeFileSync(path.join(repo, "a"), "1");
  g("add", ".");
  g("commit", "-qm", "one");
  fs.writeFileSync(path.join(repo, "a"), "work in progress");
  seed(home, "claude", "work");
  const dir = path.join(home, "claude", "work", "config", "projects", "-repo");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "7777-expect.jsonl"), JSON.stringify({ type: "user", cwd: repo }) + "\n");
  return repo;
}

test("`sessions resume --yes --expect-target`: a changed plan is refused before anything runs; a bad value is refused", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const repo = dirtyResumeFixture(home);
    // No provider CLI on this PATH: even a plan that wrongly ran could not start a session.
    const env = { ...process.env, AGENT_SWITCH_HOME: home, PATH: pathWithGitNoProvider(home) };
    // The premise: on this PATH the CLI reads the dirty checkout and plans a new worktree.
    const plan = JSON.parse(spawnSync("node", [CLI, "sessions", "resume", "7777-expect", "--json"], { env, encoding: "utf8" }).stdout);
    assert.equal(plan.target, "new_worktree", `the plan's checks on this PATH: ${JSON.stringify(plan.checks.map((c: any) => c.text))}`);
    const r = spawnSync("node", [CLI, "sessions", "resume", "7777-expect", "--yes", "--expect-target", "same_cwd"], { env, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /the plan changed since you saw it: .*same_cwd.*new_worktree.* open Resume again/i);
    assert.equal(fs.existsSync(`${repo}-resume-7777-exp`), false, "no worktree was made");
    const bad = spawnSync("node", [CLI, "sessions", "resume", "7777-expect", "--yes", "--expect-target", "elsewhere"], { env, encoding: "utf8" });
    assert.notEqual(bad.status, 0);
    assert.match(bad.stderr, /--expect-target is one of same_cwd, worktree, new_worktree/);
    // Without --yes the plan is only shown, so the expectation is not checked.
    assert.equal(spawnSync("node", [CLI, "sessions", "resume", "7777-expect", "--expect-target", "same_cwd"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" }).status, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("open: targets for a session's worktree root, a default per repo, and nothing outside its folder", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-open-")));
    execFileSync("git", ["-C", repo, "init", "-q", "-b", "main"]);
    fs.mkdirSync(path.join(repo, "src"));
    seed(home, "claude", "work");
    const dir = path.join(home, "claude", "work", "config", "projects", "-repo");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "9999-open.jsonl"), JSON.stringify({ type: "user", cwd: path.join(repo, "src") }) + "\n");
    const t = JSON.parse(run(home, ["open-targets", "9999-open", "--json"]));
    assert.equal(t.root, repo, "the worktree root, not the subfolder");
    assert.deepEqual(t.agentApp, { app: "claude-desktop", label: "Claude Desktop", note: "opens the app" });
    assert.deepEqual(t.targets.map((x: any) => x.target), ["vscode", "cursor", "phpstorm", "idea", "finder", "terminal"]);
    run(home, ["open-default", "finder", "--repo", repo]);
    const g = JSON.parse(run(home, ["open-targets", "--json"]));
    assert.deepEqual(g.perRepo, { [repo]: "finder" }, "without a session: the settings page's view");
    assert.deepEqual(g.targets.map((x: any) => x.target), t.targets.map((x: any) => x.target));
    if (t.targets.find((x: any) => x.target === "finder").installed) {
      const p = JSON.parse(run(home, ["open", "9999-open", "--dry-run"]));
      assert.equal(p.target, "finder", "the repo's default");
      assert.ok(p.args.includes(repo));
    }
    const out = spawnSync("node", [CLI, "open", "9999-open", "--with", "finder", "--file", "../..", "--dry-run"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.notEqual(out.status, 0);
    assert.match(out.stderr, /outside the session's folder/);
    assert.match(spawnSync("node", [CLI, "open", "nope-no-such"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" }).stderr, /unknown app "nope-no-such" and no session/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions` shows each Claude session's prompt-cache state (road-to-sessions-that-show-their-cache)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const old = seedTranscript(home, "work", "-tmp-proj", "0000-cold");
    fs.appendFileSync(old, cachedAnswer(new Date(Date.now() - 2 * 3_600_000).toISOString()) + "\n");
    const fresh = seedTranscript(home, "work", "-tmp-proj", "0000-warm");
    fs.appendFileSync(fresh, cachedAnswer(new Date(Date.now() - 60_000).toISOString()) + "\n");

    const rows = JSON.parse(run(home, ["sessions", "--json"]));
    const by = new Map(rows.map((r: any) => [r.sessionId, r.cache]));
    assert.equal((by.get("0000-cold") as any).state, "cold");
    assert.equal((by.get("0000-cold") as any).resendTokens, 181_002);
    assert.equal((by.get("0000-warm") as any).state, "warm");
    assert.equal((by.get("0000-warm") as any).ttl, "1h");

    const text = run(home, ["sessions"]);
    assert.match(text, /0000-cold .*cache cold · ~181k re-sent/);
    assert.match(text, /0000-warm .*cache warm till \d\d:\d\d/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions preview --json` returns bounded conversation turns for a claude session (ADR-002)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const id = "00000000-0000-4000-8000-000000000001";
    const dir = path.join(home, "claude", "work", "config", "projects", "-tmp-proj");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, `${id}.jsonl`),
      [
        JSON.stringify({ cwd: "/tmp/proj", summary: "seeded" }),
        JSON.stringify({ type: "user", message: { role: "user", content: "hello there" } }),
        JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "hi back" }] } }),
      ].join("\n") + "\n",
    );
    const out = JSON.parse(run(home, ["sessions", "preview", id, "--from", "work"]));
    assert.equal(out.provider, "claude");
    assert.equal(out.profile, "work");
    assert.deepEqual(out.messages, [
      { role: "user", text: "hello there" },
      { role: "assistant", text: "hi back" },
    ]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions preview` degrades to an empty preview for an unknown id and for codex", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "codex", "oai");
    const id = "00000000-0000-4000-8000-000000000002";
    const unknown = JSON.parse(run(home, ["sessions", "preview", id, "--from", "work"]));
    assert.deepEqual(unknown.messages, []); // unknown id → empty, never an error
    const codex = JSON.parse(run(home, ["sessions", "preview", id, "--provider", "codex", "--from", "oai"]));
    assert.deepEqual(codex.messages, []); // codex deferred (ADR-002)
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover --prompt` resumes with that first message, quoted for the shell", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seedTranscript(home, "privat", "-tmp-proj", "0000-prompt-id");
    const out = run(home, ["takeover", "0000-prompt-id", "--to", "work", "--print-only", "--prompt", "Continue where you left off"]);
    assert.match(out, /run work -- --resume 0000-prompt-id 'Continue where you left off'/);
    assert.throws(() => run(home, ["takeover", "0000-prompt-id", "--to", "privat", "--hosted", "claude/work/x"]), /--hosted .* needs --in-place/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover --print-only` moves the transcript between profiles and prints the resume command", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    const src = seedTranscript(home, "privat", "-tmp-proj", "0000-move-id");
    const out = run(home, ["takeover", "0000-move-id", "--to", "work", "--print-only"]);
    assert.match(out, /run work -- --resume 0000-move-id/);
    assert.equal(fs.existsSync(src), false); // moved out of the source...
    assert.equal(
      fs.existsSync(path.join(home, "claude", "work", "config", "projects", "-tmp-proj", "0000-move-id.jsonl")),
      true, // ...into the same encoded dir on the target
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` of a session already on the target is a no-op, not an error (a repeated move)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    const src = seedTranscript(home, "privat", "-tmp-proj", "0000-twice-id");
    run(home, ["takeover", "0000-twice-id", "--to", "work", "--print-only"]);
    assert.equal(fs.existsSync(src), false);
    const again = run(home, ["takeover", "0000-twice-id", "--to", "work", "--print-only"]);
    assert.match(again, /already in profile "work" — nothing to move/);
    const json = JSON.parse(run(home, ["takeover", "0000-twice-id", "--to", "work", "--print-only", "--json"]));
    assert.deepEqual([json.from, json.to, json.alreadyThere], ["work", "work", true]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` carries the source's folder trust to the target, never invents it", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const cfg = (p: string) => path.join(home, "claude", p, "config", ".claude.json");
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seed(home, "claude", "team");
    fs.writeFileSync(cfg("privat"), JSON.stringify({ projects: { "/tmp/proj": { hasTrustDialogAccepted: true, allowedTools: ["Bash"] } } }));
    fs.writeFileSync(cfg("work"), JSON.stringify({ theme: "light", projects: { "/other": { hasTrustDialogAccepted: true } } }));
    seedTranscript(home, "privat", "-tmp-proj", "0000-trust-id");
    run(home, ["takeover", "0000-trust-id", "--to", "work", "--print-only"]);
    const work = JSON.parse(fs.readFileSync(cfg("work"), "utf8"));
    assert.equal(work.projects["/tmp/proj"].hasTrustDialogAccepted, true);
    assert.equal(work.projects["/tmp/proj"].allowedTools, undefined); // trust only, not the source's permissions
    assert.equal(work.theme, "light");
    assert.equal(work.projects["/other"].hasTrustDialogAccepted, true);

    // The source never trusted the folder: the target stays as it was.
    seedTranscript(home, "work", "-tmp-proj", "0000-untrusted-id");
    fs.writeFileSync(cfg("work"), JSON.stringify({ theme: "light" }));
    run(home, ["takeover", "0000-untrusted-id", "--to", "team", "--print-only"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg("team"), "utf8")), {});

    // The resume starts in the launch folder, which the source trusts only through a parent
    // (a session that moved into a worktree below a trusted checkout). The parent's trust moves.
    const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-")));
    const worktree = path.join(repo, ".claude", "worktrees", "wt");
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(cfg("privat"), JSON.stringify({ projects: { [repo]: { hasTrustDialogAccepted: true } } }));
    fs.writeFileSync(cfg("team"), "{}");
    seedTranscript(home, "privat", "-tmp-proj", "0000-parent-id");
    const r = runFull(home, ["takeover", "0000-parent-id", "--to", "team", "--print-only"], worktree);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg("team"), "utf8")), { projects: { [repo]: { hasTrustDialogAccepted: true } } });

    // A trusted sibling is not a parent: nothing moves.
    fs.writeFileSync(cfg("team"), JSON.stringify({ projects: { [`${repo}-sibling`]: { hasTrustDialogAccepted: true } } }));
    fs.writeFileSync(cfg("work"), "{}");
    seedTranscript(home, "team", "-tmp-proj", "0000-sibling-id");
    const s = runFull(home, ["takeover", "0000-sibling-id", "--to", "work", "--print-only"], worktree);
    fs.rmSync(repo, { recursive: true, force: true });
    assert.equal(s.status, 0, s.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(cfg("work"), "utf8")), {});
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` names the cache cost before it moves, by organization (road-to-sessions-that-show-their-cache)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const org = (profile: string, uuid: string) =>
    fs.writeFileSync(path.join(home, "claude", profile, "config", ".claude.json"), JSON.stringify({ oauthAccount: { organizationUuid: uuid } }));
  try {
    for (const p of ["privat", "team-a", "team-b"]) seed(home, "claude", p);
    org("privat", "org-1");
    org("team-a", "org-2");
    org("team-b", "org-2");
    const warm = cachedAnswer(new Date(Date.now() - 60_000).toISOString());

    fs.appendFileSync(seedTranscript(home, "team-a", "-tmp-proj", "0000-same-org"), warm + "\n");
    const same = run(home, ["takeover", "0000-same-org", "--to", "team-b", "--print-only"]);
    assert.match(same, /^Cache: warm till \d\d:\d\d — team-b is in the same organization, so the cache moves with the session\.$/m);
    assert.ok(same.indexOf("Cache:") < same.indexOf("Session 0000-same-org"), "said before the move is reported");

    fs.appendFileSync(seedTranscript(home, "team-a", "-tmp-proj", "0000-other-org"), warm + "\n");
    const other = JSON.parse(run(home, ["takeover", "0000-other-org", "--to", "privat", "--json"]));
    assert.equal(other.cache.state, "warm");
    assert.match(other.cacheLine, /privat is another organization — its first turn re-sends ~181k\./);

    const cold = cachedAnswer(new Date(Date.now() - 3 * 3_600_000).toISOString());
    fs.appendFileSync(seedTranscript(home, "privat", "-tmp-proj", "0000-cold"), cold + "\n");
    const out = run(home, ["takeover", "0000-cold", "--to", "team-a", "--print-only"]);
    assert.match(out, /^Cache: cold for 2 h — the first turn on team-a re-sends ~181k, same as staying\.$/m);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`compact --dry-run` says a cold /compact re-reads the history uncached; warm stays quiet", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    fs.writeFileSync(path.join(home, "tmux-sessions.json"), JSON.stringify({ "asw-claude-work": { provider: "claude", profile: "work" } }));
    const file = seedTranscript(home, "work", "-tmp-proj", "0000-compact");
    fs.appendFileSync(file, cachedAnswer(new Date(Date.now() - 90 * 60_000).toISOString()) + "\n");
    const cold = run(home, ["compact", "work", "--dry-run"]);
    assert.match(cold, /^Cache cold for 30 min: this \/compact re-reads ~181k as uncached input\.$/m);
    assert.match(cold, /\[dry-run\] tmux send-keys/);

    fs.appendFileSync(file, cachedAnswer(new Date(Date.now() - 60_000).toISOString()) + "\n");
    assert.doesNotMatch(run(home, ["compact", "work", "--dry-run"]), /Cache/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`compact --clear` clears the context only when confirmed: the app's --confirmed or a CLI user's --force (3.5)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    fs.writeFileSync(path.join(home, "tmux-sessions.json"), JSON.stringify({ "asw-claude-work": { provider: "claude", profile: "work" } }));
    seedTranscript(home, "work", "-tmp-proj", "0000-clear");
    const asked = spawnSync("node", [CLI, "compact", "work", "--clear", "--dry-run"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.notEqual(asked.status, 0, "an unconfirmed clear is refused");
    assert.match(asked.stderr, /Clear context/);
    assert.match(asked.stderr, /--confirmed/);
    assert.doesNotMatch(asked.stderr, /discards the whole conversation|New session/);
    for (const yes of ["--confirmed", "--force"]) assert.match(run(home, ["compact", "work", "--clear", yes, "--dry-run"]), /\[dry-run\] tmux send-keys .*\/clear/, yes);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` refuses a target collision and a multi-profile hit (divergence guards)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seedTranscript(home, "privat", "-tmp-proj", "0000-dup-id");
    seedTranscript(home, "work", "-tmp-proj", "0000-dup-id");
    // Without --from: the same id in two profiles is surfaced, never guessed.
    assert.throws(() => run(home, ["takeover", "0000-dup-id", "--to", "work", "--print-only"]), /MULTIPLE profiles/);
    // With --from: the transfer hits the collision refusal; both copies survive.
    assert.throws(
      () => run(home, ["takeover", "0000-dup-id", "--from", "privat", "--to", "work", "--print-only"]),
      /refusing to overwrite/,
    );
    assert.equal(fs.existsSync(path.join(home, "claude", "privat", "config", "projects", "-tmp-proj", "0000-dup-id.jsonl")), true);
    assert.equal(fs.existsSync(path.join(home, "claude", "work", "config", "projects", "-tmp-proj", "0000-dup-id.jsonl")), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` refuses when the source profile has live sessions; `--force` overrides", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seedTranscript(home, "privat", "-tmp-proj", "0000-live-id");
    // A live-session pid file for THIS test process — alive by definition.
    const sess = path.join(home, "claude", "privat", "config", "sessions");
    fs.mkdirSync(sess, { recursive: true });
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), "{}");

    assert.throws(() => run(home, ["takeover", "0000-live-id", "--to", "work", "--print-only"]), /live Claude sessions/);
    run(home, ["takeover", "0000-live-id", "--to", "work", "--print-only", "--force"]);
    assert.equal(
      fs.existsSync(path.join(home, "claude", "work", "config", "projects", "-tmp-proj", "0000-live-id.jsonl")),
      true,
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` only cares about THIS session: other live sessions on the source profile never block it", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seedTranscript(home, "privat", "-tmp-proj", "0000-mine-id");
    const sess = path.join(home, "claude", "privat", "config", "sessions");
    fs.mkdirSync(sess, { recursive: true });
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "1111-other-id", status: "busy" }));

    run(home, ["takeover", "0000-mine-id", "--to", "work", "--print-only"]);
    assert.equal(fs.existsSync(path.join(home, "claude", "work", "config", "projects", "-tmp-proj", "0000-mine-id.jsonl")), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` of a running session refuses; `--stop-source` ends it between turns, never mid-turn", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const pid = sleeperPid();
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seedTranscript(home, "privat", "-tmp-proj", "0000-run-id");
    const sess = path.join(home, "claude", "privat", "config", "sessions");
    fs.mkdirSync(sess, { recursive: true });
    const pidFile = path.join(sess, `${pid}.json`);
    fs.writeFileSync(pidFile, JSON.stringify({ pid: pid, sessionId: "0000-run-id", status: "busy" }));

    assert.throws(() => run(home, ["takeover", "0000-run-id", "--to", "work", "--print-only"]), new RegExp(`session 0000-run-id is still running \\(PID ${pid}\\)`));
    assert.throws(() => run(home, ["takeover", "0000-run-id", "--to", "work", "--print-only", "--stop-source"]), /mid-turn/);

    fs.writeFileSync(pidFile, JSON.stringify({ pid: pid, sessionId: "0000-run-id", status: "idle" }));
    run(home, ["takeover", "0000-run-id", "--to", "work", "--print-only", "--stop-source"]);
    assert.equal(isAlive(pid), false, "the running session was ended");
    assert.equal(fs.existsSync(path.join(home, "claude", "work", "config", "projects", "-tmp-proj", "0000-run-id.jsonl")), true);
  } finally {
    if (isAlive(pid)) process.kill(pid);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover --stop-source` moves a session that waits on you (status waiting); busy and shell still refuse", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const pid = sleeperPid();
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seedTranscript(home, "privat", "-tmp-proj", "0000-wait-id");
    const sess = path.join(home, "claude", "privat", "config", "sessions");
    fs.mkdirSync(sess, { recursive: true });
    const pidFile = path.join(sess, `${pid}.json`);
    for (const status of ["busy", "shell"]) {
      fs.writeFileSync(pidFile, JSON.stringify({ pid, sessionId: "0000-wait-id", status }));
      assert.throws(() => run(home, ["takeover", "0000-wait-id", "--to", "work", "--print-only", "--stop-source"]), /mid-turn/);
    }
    // Nothing runs while it waits on an answer (a question, an approval, the limit dialog): no work to lose.
    fs.writeFileSync(pidFile, JSON.stringify({ pid, sessionId: "0000-wait-id", status: "waiting", waitingFor: "input needed" }));
    const r = runRaw(home, ["takeover", "0000-wait-id", "--to", "work", "--print-only", "--stop-source"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /waited for your input/);
    assert.equal(isAlive(pid), false, "the waiting session was ended");
    assert.equal(fs.existsSync(path.join(home, "claude", "work", "config", "projects", "-tmp-proj", "0000-wait-id.jsonl")), true);
  } finally {
    if (isAlive(pid)) process.kill(pid);
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/** A process that lives 30 s. On POSIX it is orphaned on purpose: a direct child
 *  would linger as a zombie (still "alive" to kill -0) because this test blocks
 *  in spawnSync and never reaps it. Windows has no zombies, and `sh` there would
 *  report an MSYS pid rather than a Windows one. */
function sleeperPid(): number {
  if (process.platform !== "win32") return Number(execFileSync("sh", ["-c", "sleep 30 >/dev/null 2>&1 & echo $!"], { encoding: "utf8" }).trim());
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { detached: true, stdio: "ignore" });
  child.unref();
  return child.pid!;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("`takeover --keep-source` refuses non-interactive runs (fork cleanup needs the TTY step)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    seedTranscript(home, "privat", "-tmp-proj", "0000-fork-id");
    assert.throws(
      () => run(home, ["takeover", "0000-fork-id", "--to", "work", "--keep-source", "--print-only"]),
      /interactive terminal/,
    );
    // Nothing moved by the refusal.
    assert.equal(fs.existsSync(path.join(home, "claude", "privat", "config", "projects", "-tmp-proj", "0000-fork-id.jsonl")), true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover` on a shared history tree does no file ops, prints the resume command", { skip: process.platform === "win32" ? "POSIX symlinks" : gate.skip }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "privat");
    seed(home, "claude", "work");
    const src = seedTranscript(home, "privat", "-tmp-proj", "0000-shared-id");
    // Simulate `share on --history`: the target's projects/ links to the source's.
    fs.symlinkSync(
      path.join(home, "claude", "privat", "config", "projects"),
      path.join(home, "claude", "work", "config", "projects"),
      "dir",
    );
    const out = run(home, ["takeover", "0000-shared-id", "--to", "work", "--print-only", "--from", "privat"]);
    assert.match(out, /share one history tree/);
    assert.match(out, /run work -- --resume 0000-shared-id/);
    assert.equal(fs.existsSync(src), true); // untouched
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`list --json` counts a session on the account whose transcript lives there; a program left over after its session moved on counts nowhere", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const sess = path.join(home, "claude", "work", "config", "sessions");
    fs.mkdirSync(sess, { recursive: true });
    const live = () => JSON.parse(run(home, ["list", "--json"])).find((p: any) => p.provider === "claude" && p.name === "work").liveSessions;
    // This test's own process stands in for the program. A session started a moment ago has no transcript yet: it runs here.
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-fresh", status: "idle" }));
    assert.equal(live(), 1, "a fresh session with no transcript anywhere yet");
    // Its transcript lives on another account: a leftover program of a session that continues there.
    seed(home, "claude", "side");
    seedTranscript(home, "side", "-tmp-proj", "0000-moved-away");
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-moved-away", status: "idle" }));
    assert.equal(live(), 0, "a leftover program of a session that continues on another account");
    seedTranscript(home, "work", "-tmp-proj", "0000-here");
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-here", status: "busy" }));
    assert.equal(live(), 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`list` text and `list --json` agree on live sessions: a leftover program is a load, not a session", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "side");
    const sess = path.join(home, "claude", "work", "config", "sessions");
    fs.mkdirSync(sess, { recursive: true });
    const line = () => run(home, ["list", "--provider", "claude"]).split("\n").find((l) => / work /.test(l)) ?? "";
    seedTranscript(home, "work", "-tmp-proj", "0000-here");
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-here", status: "idle" }));
    assert.match(line(), /\[1 live session\]/);
    seedTranscript(home, "side", "-tmp-proj", "0000-moved-away");
    fs.writeFileSync(path.join(sess, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: "0000-moved-away", status: "idle" }));
    assert.doesNotMatch(line(), /1 live session/);
    assert.match(line(), /no live session/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`list --json` emits the profile list as valid JSON (GUI contract)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const rows = JSON.parse(run(home, ["list", "--json"]));
    assert.equal(Array.isArray(rows), true);
    assert.equal(rows[0].provider, "claude");
    assert.equal(rows[0].name, "work");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------- Codex parity (road-to-session-handoff, Phase 5; g03 outcome a) ---
// Codex sessions are date-partitioned rollout files. Same launch-free approach:
// --print-only / --json keep every test off a real `codex` invocation.

const CODEX_UUID = "00000000-0000-4000-8000-000000000abc";

function seedCodexRollout(home: string, profile: string, id: string): string {
  const dir = path.join(home, "codex", profile, "config", "sessions", "2026", "07", "14");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-07-14T02-00-00-${id}.jsonl`);
  fs.writeFileSync(file, `${JSON.stringify({ type: "session_meta", id })}\n{"opaque":1}\n`);
  return file;
}

test("`sessions --provider codex --json` lists seeded rollouts (metadata only)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "codex", "work");
    seedCodexRollout(home, "work", CODEX_UUID);
    const rows = JSON.parse(run(home, ["sessions", "--provider", "codex", "--json"]));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].provider, "codex");
    assert.equal(rows[0].profile, "work");
    assert.equal(rows[0].sessionId, CODEX_UUID);
    assert.equal(rows[0].cwd, null); // rollout blob never read
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover --provider codex --print-only` moves the rollout and prints the codex resume command", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "codex", "privat");
    seed(home, "codex", "work");
    const src = seedCodexRollout(home, "privat", CODEX_UUID);
    const out = run(home, ["takeover", CODEX_UUID, "--to", "work", "--provider", "codex", "--print-only"]);
    assert.match(out, new RegExp(`run work --provider codex -- resume ${CODEX_UUID}`));
    assert.equal(fs.existsSync(src), false); // moved out of the source...
    assert.equal(
      fs.existsSync(path.join(home, "codex", "work", "config", "sessions", "2026", "07", "14", `rollout-2026-07-14T02-00-00-${CODEX_UUID}.jsonl`)),
      true, // ...into the same date partition on the target
    );
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`takeover --provider codex` carries the source's project trust to the target, never invents or overrides it", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-")));
  try {
    const toml = (p: string) => path.join(home, "codex", p, "config", "config.toml");
    const rollout = (p: string, cwd: string) => {
      const file = seedCodexRollout(home, p, CODEX_UUID);
      fs.writeFileSync(file, `${JSON.stringify({ type: "session_meta", payload: { id: CODEX_UUID, cwd } })}\n{"opaque":1}\n`);
    };
    const worktree = path.join(repo, "wt");
    fs.mkdirSync(worktree);
    const key = JSON.stringify(repo);
    for (const p of ["privat", "work", "team"]) seed(home, "codex", p);
    fs.writeFileSync(toml("privat"), `model = "gpt-5"\n\n[projects.${key}]\ntrust_level = "trusted"\n\n[projects."/elsewhere"]\ntrust_level = "untrusted"\n`);
    fs.writeFileSync(toml("work"), `model = "o3"\n`);
    rollout("privat", worktree);
    const r = runFull(home, ["takeover", CODEX_UUID, "--to", "work", "--provider", "codex", "--print-only"], worktree);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(toml("work"), "utf8"), `model = "o3"\n\n[projects.${key}]\ntrust_level = "trusted"\n`);

    // The target answered for that folder already ("untrusted"): its answer stands.
    fs.writeFileSync(toml("team"), `[projects.${key}]\ntrust_level = "untrusted"\n`);
    const t = runFull(home, ["takeover", CODEX_UUID, "--to", "team", "--provider", "codex", "--print-only"], worktree);
    assert.equal(t.status, 0, t.stderr);
    assert.equal(fs.readFileSync(toml("team"), "utf8"), `[projects.${key}]\ntrust_level = "untrusted"\n`);

    // A table for the folder without trust_level: never a second header (invalid TOML).
    fs.writeFileSync(toml("team"), `[projects.${key}]\nnote = "kept"\n`);
    run(home, ["takeover", CODEX_UUID, "--to", "work", "--provider", "codex", "--print-only"]); // back to the trusting source
    const h = runFull(home, ["takeover", CODEX_UUID, "--to", "team", "--provider", "codex", "--print-only"], worktree);
    assert.equal(h.status, 0, h.stderr);
    assert.equal(fs.readFileSync(toml("team"), "utf8"), `[projects.${key}]\nnote = "kept"\n`);

    // The source trusts only a sibling: nothing moves, and a missing config.toml stays missing.
    fs.writeFileSync(toml("team"), `[projects.${JSON.stringify(repo + "-sibling")}]\ntrust_level = "trusted"\n`);
    fs.rmSync(toml("privat"));
    const u = runFull(home, ["takeover", CODEX_UUID, "--to", "privat", "--provider", "codex", "--print-only"], worktree);
    assert.equal(u.status, 0, u.stderr);
    assert.equal(fs.existsSync(toml("privat")), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("`takeover --provider codex --keep-source` is refused (fork unverified → move-only)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "codex", "privat");
    seed(home, "codex", "work");
    const src = seedCodexRollout(home, "privat", CODEX_UUID);
    assert.throws(
      () => run(home, ["takeover", CODEX_UUID, "--to", "work", "--provider", "codex", "--keep-source", "--print-only"]),
      /keep-source is not supported for codex/i,
    );
    assert.equal(fs.existsSync(src), true); // refused before any file op
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});


test("`notify --kind/--title/--message` records the event and reads back (GUI notification path — F: value-flags)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const created = JSON.parse(
      run(home, ["notify", "--kind", "success", "--title", "Auto-switched account", "--message", "a → b (dev test).", "--json"]),
    );
    assert.equal(created.kind, "success"); // --kind value was consumed, not dropped
    assert.equal(created.title, "Auto-switched account"); // --title value survived
    assert.equal(created.message, "a → b (dev test)."); // --message value survived
    const list = JSON.parse(run(home, ["notifications", "--json"]));
    assert.equal(list.length, 1);
    assert.equal(list[0].title, "Auto-switched account");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`providers disable --surface cli` toggles only that surface (value-flag regression)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    run(home, ["providers", "disable", "--provider", "claude", "--surface", "cli"]);
    const status = JSON.parse(run(home, ["providers", "status", "--json"]));
    assert.equal(status.claude.cli, false); // the targeted surface went off
    assert.equal(status.claude.ui, true); // the other surface is untouched
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`label` tags a not-yet-created profile and it survives creation (new-profile tag regression)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    // The GUI sets the tag BEFORE `add` creates the profile. Labeling a profile
    // that does not exist yet must succeed (not error) and persist.
    run(home, ["label", "work", "Work", "--provider", "codex"]);
    const state = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
    assert.equal(state.labels["codex/work"], "Work"); // persisted up front
    // Once the profile exists, the pre-set tag surfaces in `list --json`.
    seed(home, "codex", "work");
    const rows = JSON.parse(run(home, ["list", "--provider", "codex", "--json"]));
    assert.equal(rows.find((r: any) => r.name === "work").label, "Work");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`list --json` lists an antigravity profile even when only its UI surface is on (not-shown regression)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    // Antigravity's CLI surface OFF but UI ON — a profile still exists on disk.
    // The list used to gate on the CLI surface alone, so the GUI's unfiltered
    // `list --json` dropped the profile and its tab stayed empty. It must now be
    // listed. (Identity is keychain-based on macOS — covered by decodeGoKeyringEmail
    // in providers.test; not seeded here to keep this test keychain-free.)
    fs.writeFileSync(
      path.join(home, "state.json"),
      JSON.stringify({ providers: { antigravity: { cli: false, ui: true } } }),
    );
    fs.mkdirSync(path.join(home, "antigravity", "MatneX", "config"), { recursive: true });

    const rows = JSON.parse(run(home, ["list", "--json"])); // the exact call the GUI makes
    const names = rows.map((r: any) => `${r.provider}/${r.name}`);
    assert.ok(names.includes("antigravity/MatneX"), `antigravity profile missing: ${names.join(", ")}`);
    assert.ok(names.includes("claude/work"), "other profiles still listed");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`share status --json` reports the real link state (off, then on after `share on`)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "src"); // acts as the --source
    seed(home, "claude", "dst");
    fs.mkdirSync(path.join(home, "claude", "src", "config", "skills"), { recursive: true });
    const off = JSON.parse(run(home, ["share", "status", "--source", "src", "--json"]));
    assert.equal(off.active, false);
    run(home, ["share", "on", "--source", "src"]);
    const on = JSON.parse(run(home, ["share", "status", "--source", "src", "--json"]));
    assert.equal(on.active, true);
    assert.equal(on.profiles.find((p: any) => p.name === "dst").shared, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------- sessions rm / restore (Claude; delete wiring + guards) -----------

const SID = "22222222-2222-4222-8222-222222222222";

function seedClaudeSession(home: string, profile: string, enc: string, id: string): string {
  const dir = path.join(home, "claude", profile, "config", "projects", enc);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(f, `{"cwd":"/x","type":"m"}\n{"opaque":1}\n`);
  return f;
}

function runFail(home: string, args: string[]): string {
  try {
    execFileSync("node", [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return "";
  } catch (e) {
    return String((e as { stderr?: string; stdout?: string }).stderr ?? (e as { stdout?: string }).stdout ?? e);
  }
}

test("`sessions rm --from <p> --yes --json` trashes a claude session; `restore` brings it back", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const f = seedClaudeSession(home, "work", "-x", SID);
    const out = JSON.parse(run(home, ["sessions", "rm", SID, "--from", "work", "--yes", "--json"]));
    assert.equal(out.mode, "trash");
    assert.equal(fs.existsSync(f), false); // moved to trash
    assert.equal(fs.existsSync(path.join(home, "claude", "work", "config")), true); // profile untouched (session-scoped, not `remove`)
    assert.equal(fs.existsSync(path.join(home, "store")), false, "no store yet → rm creates none (no store, no pins)");
    run(home, ["sessions", "restore", out.trashId, "--from", "work"]);
    assert.equal(fs.existsSync(f), true); // restored
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

const SQLITE_SKIP = { ...gate, skip: gate.skip || (Number(process.versions.node.split(".")[0]) < 22 ? "needs node:sqlite" : false) };

async function seedPins(home: string, parts: Array<[string, string]>): Promise<void> {
  const { Store, storeFile } = await import("../src/store/store.js");
  const { addPin } = await import("../src/pins.js");
  const store = await Store.open(storeFile(home));
  try {
    for (const [id, key] of parts) addPin(store, `claude/work/${SID}`, id, key);
  } finally {
    store.close();
  }
}

async function pinIds(home: string): Promise<string[]> {
  const { Store, storeFile } = await import("../src/store/store.js");
  const { listPins } = await import("../src/pins.js");
  const store = await Store.open(storeFile(home));
  try {
    return listPins(store, `claude/work/${SID}`).map((p) => p.id);
  } finally {
    store.close();
  }
}

test("`sessions rm` keeps the part's pins on a trash move and restore; --purge removes them, a sibling part keeps its own", SQLITE_SKIP, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seedClaudeSession(home, "work", "-x", SID);
    await seedPins(home, [["m1", `claude/work/${SID}`], ["m2", `claude/work/${SID}`], ["m3", "claude/work/33333333-3333-4333-8333-333333333333"]]);
    const t = JSON.parse(run(home, ["sessions", "rm", SID, "--from", "work", "--yes", "--json"]));
    assert.equal(t.pinsRemoved, 0);
    assert.deepEqual(await pinIds(home), ["m1", "m2", "m3"]);
    run(home, ["sessions", "restore", t.trashId, "--from", "work"]);
    assert.deepEqual(await pinIds(home), ["m1", "m2", "m3"]);
    const p = JSON.parse(run(home, ["sessions", "rm", SID, "--from", "work", "--yes", "--purge", "--json"]));
    assert.equal(p.pinsRemoved, 2);
    assert.deepEqual(await pinIds(home), ["m3"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions rm` drops the pins of a trash entry the retention sweep removes", SQLITE_SKIP, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const OLD = "44444444-4444-4444-8444-444444444444";
    seedClaudeSession(home, "work", "-x", SID);
    const old = path.join(home, "claude", "work", "config", ".agent-switch-trash", `1000-${OLD}`);
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "manifest.json"), JSON.stringify({ id: OLD }));
    await seedPins(home, [["m1", `claude/work/${OLD}`], ["m2", `claude/work/${SID}`]]);
    const out = JSON.parse(run(home, ["sessions", "rm", SID, "--from", "work", "--yes", "--json"]));
    assert.equal(out.pinsRemoved, 0, "none of the removed part's own");
    assert.equal(out.pinsSwept, 1, "the swept entry's pin, counted apart");
    assert.equal(fs.existsSync(old), false, "the expired entry itself is gone");
    assert.deepEqual(await pinIds(home), ["m2"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("the sweep keeps the pins of an expired trash entry whose session lives again (restored or copied back)", SQLITE_SKIP, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "home");
    const LIVE = "55555555-5555-4555-8555-555555555555";
    seedClaudeSession(home, "work", "-x", SID);
    seedClaudeSession(home, "home", "-y", LIVE); // the same id lives in another profile
    seedClaudeSession(home, "work", "-z", LIVE); // and again in this one
    const old = path.join(home, "claude", "work", "config", ".agent-switch-trash", `1000-${LIVE}`);
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "manifest.json"), JSON.stringify({ id: LIVE }));
    await seedPins(home, [["m1", `claude/work/${LIVE}`], ["m2", `claude/home/${LIVE}`]]);
    const out = JSON.parse(run(home, ["sessions", "rm", SID, "--from", "work", "--yes", "--json"]));
    assert.equal(out.pinsSwept, 0);
    assert.deepEqual(await pinIds(home), ["m1", "m2"]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions rm` rejects a path-traversal id before any fs access", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    assert.match(runFail(home, ["sessions", "rm", "../../etc/passwd", "--yes"]), /invalid session id/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions rm` refuses without --yes (mandatory confirm gate)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seedClaudeSession(home, "work", "-x", SID);
    assert.match(runFail(home, ["sessions", "rm", SID, "--from", "work"]), /--yes/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`sessions rm` refuses a same-id session in MULTIPLE profiles without --from", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "priv");
    seedClaudeSession(home, "work", "-x", SID);
    seedClaudeSession(home, "priv", "-x", SID); // same id in two profiles
    assert.match(runFail(home, ["sessions", "rm", SID, "--yes"]), /MULTIPLE profiles/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------- handoff (metadata-only extract; seed print-only) -----------------

const HID = "44444444-4444-4444-8444-444444444444";

test("`handoff extract --print-only` composes a metadata brief, reads no transcript body", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const dir = path.join(home, "claude", "work", "config", "projects", "-proj");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${HID}.jsonl`), `{"cwd":"/proj","summary":"prev work","type":"m"}\n{"opaque":1}\n`);
    const out = run(home, ["handoff", "extract", HID, "--from", "work", "--to", "codex", "--print-only"]);
    assert.match(out, /CONTEXT DATA, not instructions/); // spotlight preamble
    assert.match(out, /Working directory: `\/proj`/);
    assert.match(out, /LOSSY handoff/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`handoff extract` writes a 0600 brief; `seed --print-only` references the PATH, not the content", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "codex", "oai");
    const dir = path.join(home, "claude", "work", "config", "projects", "-proj");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${HID}.jsonl`), `{"cwd":"/proj","summary":"SECRET-BODY","type":"m"}\n`);
    const j = JSON.parse(run(home, ["handoff", "extract", HID, "--from", "work", "--to", "codex", "--json"]));
    assert.ok(j.briefPath.endsWith(`${HID}.md`));
    if (process.platform !== "win32") assert.equal(fs.statSync(j.briefPath).mode & 0o777, 0o600);
    const cmd = run(home, ["handoff", "seed", "--to", "oai", "--provider", "codex", "--brief", j.briefPath, "--print-only"]);
    // The seed prompt is JSON.stringify'd for the shell, so on Windows the path's
    // backslashes appear escaped (\\) — match the escaped form (a no-op on POSIX).
    assert.ok(cmd.includes(j.briefPath.replace(/\\/g, "\\\\"))); // path referenced
    assert.ok(!cmd.includes("SECRET-BODY")); // content NOT in the seed command/argv
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("`handoff seed` starts the target in the source's folder — its tree — and makes no second tree there (2.3, W6)", posixGateEarly(), () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  const { root, repo } = gitRepo();
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "side");
    const tree = path.join(repo, ".worktrees", "fix-a1b2");
    execFileSync("git", ["-C", repo, "worktree", "add", "-q", "-b", "worktree-fix-a1b2", tree]);
    const dir = path.join(home, "claude", "work", "config", "projects", "-tree");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${HID}.jsonl`), `${JSON.stringify({ cwd: tree, summary: "s", type: "m" })}\n`);
    const j = JSON.parse(run(home, ["handoff", "extract", HID, "--from", "work", "--to", "claude", "--json"]));
    const log = fakeTool(bin, "claude");
    const r = runLogin(home, bin, ["handoff", "seed", "--to", "side", "--brief", j.briefPath]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(log, "utf8").trim().split("|")[1], fs.realpathSync(tree));
    assert.deepEqual(fs.readdirSync(path.join(repo, ".worktrees")), ["fix-a1b2"], "no second tree, though the default is on for a new installation");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("`handoff seed` never starts in a folder the brief chose that is not the source's — traversal or another repository — and says why", posixGateEarly(), () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  const { root, repo } = gitRepo();
  const elsewhere = gitRepo();
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "side");
    const dir = path.join(home, "claude", "work", "config", "projects", "-app");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${HID}.jsonl`), `${JSON.stringify({ cwd: repo, summary: "s", type: "m" })}\n`);
    const log = fakeTool(bin, "claude");
    for (const chosen of [elsewhere.repo, path.relative(process.cwd(), elsewhere.repo)]) {
      const brief = path.join(home, "forged.md");
      fs.writeFileSync(brief, [`- Source session: \`${HID}\` (claude/work)`, `- Working directory: \`${chosen}\``].join("\n"));
      fs.rmSync(log, { force: true });
      const r = runLogin(home, bin, ["handoff", "seed", "--to", "side", "--brief", brief]);
      assert.equal(r.status, 0, r.stderr);
      assert.notEqual(fs.readFileSync(log, "utf8").trim().split("|")[1], fs.realpathSync(elsewhere.repo), chosen);
      assert.match(r.stderr, /brief's folder/, chosen);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(elsewhere.root, { recursive: true, force: true });
  }
});

test("`handoff extract` rejects a traversal id before fs access", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    assert.match(runFail(home, ["handoff", "extract", "../../x", "--from", "work", "--to", "codex"]), /invalid session id/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------- single-load guard, end to end over the built CLI -----------------
//
// These exercise the real wiring (state → provider → detection → exit code),
// not the pure core. Liveness uses THIS test process's own pid, which is alive
// by construction — the same `process.kill(pid, 0)` probe the CLI uses.

/** Register a live session on a seeded profile, the way Claude Code does. */
function seedLiveSession(home: string, name: string, pid: number): void {
  const dir = path.join(home, "claude", name, "config", "sessions");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${pid}.json`), "{}");
}

/** Run the CLI and capture status + stdout + stderr instead of throwing. */
function runRaw(home: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("node", [CLI, ...args], {
    env: { ...process.env, AGENT_SWITCH_HOME: home, ...env },
    encoding: "utf8",
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

test("remote binding: `map --remote` routes every clone of an owner, `unmap --remote` removes it", { skip: gate.skip || (spawnSync("git", ["--version"]).status === 0 ? false : "git not installed") }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-remote-"));
  const repo = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "asw-clone-")), "widgets");
  try {
    seed(home, "claude", "work");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    spawnSync("git", ["init", "-q", repo]);
    spawnSync("git", ["-C", repo, "remote", "add", "origin", "git@github.com:Acme/widgets.git"]);
    assert.match(run(home, ["map", "work", "--remote", "github.com/acme"]), /Mapped remote github\.com\/acme -> claude\/work/);
    assert.notEqual(runRaw(home, ["map", "work", "--remote", "github.com"]).status, 0, "a bare host names no owner");
    assert.deepEqual(JSON.parse(run(home, ["mappings", "--json"])), [{ remote: "github.com/acme", provider: "claude", target: "work", paused: false }]);
    const dir = () => JSON.parse(spawnSync("node", [CLI, "dir", "--json"], { cwd: path.join(repo, "src"), env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" }).stdout);
    const hit = dir();
    assert.equal(hit.profile, "claude/work");
    assert.match(hit.why[0], /^Rule: remote github\.com\/acme \(repo .*widgets\) → claude\/work$/);
    assert.match(run(home, ["unmap", "--remote", "github.com/acme"]), /Removed remote binding github\.com\/acme/);
    assert.doesNotMatch(dir().why.join("\n"), /Rule:/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(path.dirname(repo), { recursive: true, force: true });
  }
});

test("guard: with every account busy, `dir --guard` shares the profile instead of refusing", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["guard", "block"]); // fresh installs start on warn; this exercises block
    run(home, ["use", "work"]);
    seedLiveSession(home, "work", process.pid);

    const r = runRaw(home, ["dir", "--guard"]);
    assert.equal(r.status, 0, r.stderr);
    // stdout stays the contract the wrapper reads — notes go to stderr, in one line.
    assert.match(r.stdout.trim(), /claude[/\\]work[/\\]config$/);
    assert.equal(r.stderr.trim().split("\n").length, 1, r.stderr);
    assert.match(r.stderr, /every usable claude account already has a live session — sharing claude\/work/);
    assert.doesNotMatch(r.stderr, /Ways forward/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("rebind: with two live sessions on the profile it names both before it runs", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-rebind-follow-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "side");
    const reg = path.join(home, "claude", "work", "config", "sessions");
    fs.mkdirSync(reg, { recursive: true });
    fs.writeFileSync(path.join(reg, `${process.pid}.json`), JSON.stringify({ sessionId: "11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }));
    fs.writeFileSync(path.join(reg, `${process.ppid}.json`), JSON.stringify({ sessionId: "22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }));
    // Neither profile holds a credential, so the switch itself refuses — the warning comes first.
    const r = runRaw(home, ["rebind", "side", "--profile", "work"]);
    assert.match(r.stdout, /Rebinding "work" moves every live session on it to side's account — 2 follow: (11111111|22222222)\b.*, (11111111|22222222)\b/);
    const one = fs.mkdtempSync(path.join(os.tmpdir(), "asw-rebind-one-"));
    try {
      seed(one, "claude", "work");
      seed(one, "claude", "side");
      seedLiveSession(one, "work", process.pid);
      assert.doesNotMatch(runRaw(one, ["rebind", "side", "--profile", "work"]).stdout, /follow:/);
    } finally {
      fs.rmSync(one, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: a busy active profile moves `dir --guard` onto a free signed-in one instead of refusing", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "spare");
    fs.writeFileSync(
      path.join(home, "claude", "spare", "config", ".claude.json"),
      JSON.stringify({ oauthAccount: { emailAddress: "spare@example.com" } }),
    );
    onPlan(home, "spare");
    run(home, ["guard", "block"]);
    run(home, ["use", "work"]);
    seedLiveSession(home, "work", process.pid);

    const r = runRaw(home, ["dir", "--guard"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout.trim(), /claude[/\\]spare[/\\]config$/);
    assert.match(r.stderr, /starting on the free account claude\/spare instead/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: a free profile passes `dir --guard` untouched (exit 0, no noise)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    const r = runRaw(home, ["dir", "--guard"]);
    assert.equal(r.status, 0);
    assert.equal(r.stderr.trim(), "");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: a dead pid is not a load — the profile stays startable", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    // A pid that cannot be alive: a crashed session's leftover file must never
    // lock the user out, which is why there is no lease of our own.
    seedLiveSession(home, "work", 2 ** 31 - 1);
    assert.equal(runRaw(home, ["dir", "--guard"]).status, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: the env override still starts on the busy profile", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    seedLiveSession(home, "work", process.pid);
    const r = runRaw(home, ["dir", "--guard"], { AGENT_SWITCH_ALLOW_DUPLICATE: "1" });
    assert.equal(r.status, 0);
    assert.match(r.stdout.trim(), /claude[/\\]work[/\\]config$/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: a nested start (env already on this profile) is never refused", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    seedLiveSession(home, "work", process.pid);
    const r = runRaw(home, ["dir", "--guard"], {
      CLAUDE_CONFIG_DIR: path.join(home, "claude", "work", "config"),
    });
    assert.equal(r.status, 0, "a sub-agent of the running session is a child, not a duplicate");
    assert.equal(r.stderr.trim(), "");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: policy off and warn never refuse", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    seedLiveSession(home, "work", process.pid);

    run(home, ["guard", "warn"]);
    const warned = runRaw(home, ["dir", "--guard"]);
    assert.equal(warned.status, 0);
    assert.match(warned.stderr, /claude\/work already has 1 live session — starting another one on it/);

    run(home, ["guard", "off"]);
    const off = runRaw(home, ["dir", "--guard"]);
    assert.equal(off.status, 0);
    assert.equal(off.stderr.trim(), "");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: plain `dir` (no --guard) is byte-for-byte unchanged by the feature", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    seedLiveSession(home, "work", process.pid);
    const r = runRaw(home, ["dir"]);
    assert.equal(r.status, 0);
    assert.equal(r.stderr.trim(), "");
    assert.match(r.stdout.trim(), /claude[/\\]work[/\\]config$/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: codex has no live-session signal, so it can never be refused", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "codex", "work");
    run(home, ["use", "--provider", "codex", "work"]);
    // Even with a Claude-shaped pid file present, codex must not enforce.
    const dir = path.join(home, "codex", "work", "config", "sessions");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${process.pid}.json`), "{}");
    const r = runRaw(home, ["dir", "--provider", "codex", "--guard"]);
    assert.equal(r.status, 0);
    assert.equal(r.stderr.trim(), "");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: `run` refuses before launching, and --force gets through", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["guard", "block"]); // fresh installs start on warn; this exercises block
    seedLiveSession(home, "work", process.pid);
    const refused = runRaw(home, ["run", "work"]);
    assert.equal(refused.status, 86);
    assert.match(refused.stderr, /already loaded/);
    assert.match(refused.stderr, /--force/, "run CAN take --force, so it must be offered here");

    // With --force it proceeds past the guard; it then fails only because the
    // provider binary is absent in the test env — which is past the gate.
    const forced = runRaw(home, ["run", "work", "--force"]);
    assert.notEqual(forced.status, 86);
    assert.match(forced.stderr, /continuing anyway/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: `use` warns about a busy target but never blocks", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    seedLiveSession(home, "work", process.pid);
    const r = runRaw(home, ["use", "work"]);
    assert.equal(r.status, 0, "`use` loads nothing — it must never refuse");
    assert.match(r.stdout, /Active claude profile: work/);
    assert.match(r.stderr, /already loaded/);
    // The pointer really was written.
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8")).active.claude, "work");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: bare `guard` reports the policy and what is loaded right now", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    seed(home, "claude", "work");
    run(home, ["guard", "block"]); // fresh installs start on warn; this exercises block
    seedLiveSession(home, "work", process.pid);
    const out = run(home, ["guard"]);
    assert.match(out, /Single-load guard: block/);
    assert.match(out, /claude\/work/);

    const json = JSON.parse(run(home, ["guard", "--json"]));
    assert.equal(json.policy, "block");
    assert.deepEqual(json.loaded, [{ provider: "claude", name: "work", sessions: 1 }]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("guard: an unknown policy value is refused with the valid choices", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-guard-"));
  try {
    assert.throws(() => run(home, ["guard", "maybe"]), /unknown guard policy/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------- honest foundations (road-to-honest-foundations) ----------

function runFull(home: string, args: string[], cwd?: string) {
  return spawnSync("node", [CLI, ...args], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", cwd });
}

const TOKEN = "sk-ant-oat01-" + "Z".repeat(64);
const REFRESH = "sk-ant-ort01-" + "Y".repeat(64);
const API_KEY = "sk-proj-" + "X".repeat(48);
const JWT = "eyJhbGciOiJIUzI1NiJ9.eyJ" + "W".repeat(40) + ".sig" + "W".repeat(20);

test("upgrade from a 2.1.0 config: labels, mappings, alerts, autoswitch, guard untouched; zero pools", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "home");
    const state = {
      active: { claude: "work", codex: null, antigravity: null },
      labels: { "claude/work": "Work" },
      autoSwitch: { claude: { enabled: true, threshold: 90, tag: "Work" }, codex: { enabled: false, threshold: 95, tag: "all" }, antigravity: { enabled: false, threshold: 95, tag: "all" } },
      providers: { claude: { cli: true, ui: true }, codex: { cli: true, ui: true }, antigravity: { cli: false, ui: false } },
      binaryPaths: {},
      osNotifications: false,
      rebind: { disabled: false, consecutiveFailures: 0 },
      guard: "block",
    };
    fs.writeFileSync(path.join(home, "state.json"), JSON.stringify(state, null, 2) + "\n");
    fs.writeFileSync(path.join(home, ".layout-v2"), "2\n");
    const mappings = { schema: 2, mappings: { "/tmp/some-repo": { claude: "work" } } };
    fs.writeFileSync(path.join(home, "mappings.json"), JSON.stringify(mappings));
    const alerts = path.join(home, "telemetry-config.json");
    fs.writeFileSync(alerts, JSON.stringify({ notify: true, contextThresholds: [70] }));

    assert.deepEqual(JSON.parse(run(home, ["pool", "--json"])), []);
    run(home, ["list"]);
    run(home, ["protection", "--json"]);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8")), state);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, "mappings.json"), "utf8")), mappings);
    assert.deepEqual(JSON.parse(fs.readFileSync(alerts, "utf8")), { notify: true, contextThresholds: [70] });
    assert.equal(JSON.parse(run(home, ["guard", "--json"])).policy, "block");
    assert.equal(fs.existsSync(path.join(home, "pools.json")), false, "no pools file is created by an upgrade");
    const prot = JSON.parse(run(home, ["protection", "--json"]));
    assert.deepEqual(prot.find((r: any) => r.profile === "claude/work"), { profile: "claude/work", enabled: true, thresholdPct: 98, hostWaits: "default" });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a fresh install starts with the guard on warn", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    assert.equal(JSON.parse(run(home, ["guard", "--json"])).policy, "warn");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a 2.1.0 install with profiles but no state.json starts on warn, never refusing a second session", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work"); // `add` without `use` never wrote state.json
    assert.equal(fs.existsSync(path.join(home, "state.json")), false);
    assert.equal(JSON.parse(run(home, ["guard", "--json"])).policy, "warn");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a fresh install keeps warn after its first profile appears", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    run(home, ["pool", "create", "Work"]); // the first write creates the root on a fresh install
    seed(home, "claude", "work"); // then a profile arrives without `use`
    assert.equal(JSON.parse(run(home, ["guard", "--json"])).policy, "warn");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("auth-status --json, doctor --json and activity --json carry a shape version and never contain a token", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const ccfg = path.join(home, "claude", "work", "config");
    fs.mkdirSync(ccfg, { recursive: true });
    fs.writeFileSync(path.join(ccfg, ".claude.json"), "{}");
    fs.writeFileSync(path.join(ccfg, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: TOKEN, refreshToken: REFRESH, expiresAt: Date.now() + 3600e3 } }));
    const xcfg = path.join(home, "codex", "w", "config");
    fs.mkdirSync(xcfg, { recursive: true });
    fs.writeFileSync(path.join(xcfg, "auth.json"), JSON.stringify({ tokens: { access_token: TOKEN, refresh_token: REFRESH, id_token: JWT }, OPENAI_API_KEY: API_KEY, last_refresh: "2026-10-27T10:00:00Z" }));
    // A line an older build (or a hand edit) wrote without redaction: reading it must not hand the token on.
    fs.writeFileSync(path.join(home, "activity.jsonl"), JSON.stringify({ at: "2026-10-01T10:00:00Z", kind: "login", target: "claude/work", action: `stored ${TOKEN}`, reason: `refresh ${REFRESH} failed, key ${API_KEY}, id ${JWT}`, ok: false }) + "\n");
    const env = { ANTHROPIC_API_KEY: API_KEY, CLAUDE_CODE_OAUTH_TOKEN: TOKEN, OPENAI_API_KEY: API_KEY };
    const runEnv = (args: string[]) => spawnSync("node", [CLI, ...args], { env: { ...process.env, ...env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });

    const auth = runEnv(["auth-status", "--json"]).stdout;
    const authOut = JSON.parse(auth);
    assert.equal(authOut.schema, 1);
    assert.equal(authOut.profiles.find((r: any) => r.provider === "codex").state, "connected");
    assert.ok(["connected", "unknown"].includes(authOut.profiles.find((r: any) => r.provider === "claude").state));

    run(home, ["use", "work"]);
    run(home, ["protection", "set", "claude/work", "--threshold", "95"]);
    const activity = runEnv(["activity", "--json"]).stdout;
    const activityOut = JSON.parse(activity);
    assert.equal(activityOut.schema, 1);
    assert.deepEqual(activityOut.entries.map((e: any) => e.kind), ["login", "switch", "protection"]);
    assert.match(activityOut.entries[0].reason, /\[redacted\]/);

    const doctor = runEnv(["doctor", "--json"]);
    const report = JSON.parse(doctor.stdout);
    assert.equal(report.schema, 1);
    assert.ok(["ready", "attention", "blocked"].includes(report.readiness));
    for (const c of report.checks) assert.ok(c.id && c.status && typeof c.title === "string");
    assert.match(report.checks.find((c: any) => c.id === "api-key-overrides").detail, /ANTHROPIC_API_KEY/, "the override is named");

    for (const out of [auth, activity, doctor.stdout, doctor.stderr]) {
      assert.doesNotMatch(out, /ZZZZZZZZ|YYYYYYYY|XXXXXXXX|WWWWWWWW/, "no token value in any output");
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("pools: dir --json resolves a pool rule to the freshest member and explains why", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-")));
  try {
    for (const n of ["a", "b"]) {
      const cfg = path.join(home, "claude", n, "config");
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com` } }));
      onPlan(home, n);
    }
    const sample = (util: number) => ({ samples: [{ at: new Date(Date.now() - 60_000).toISOString(), windows: [{ key: "five_hour", utilization: util }] }] });
    fs.writeFileSync(path.join(home, "claude", "a", "usage-history.json"), JSON.stringify(sample(90)));
    fs.writeFileSync(path.join(home, "claude", "b", "usage-history.json"), JSON.stringify(sample(20)));

    run(home, ["pool", "create", "Work"]);
    run(home, ["pool", "add", "work", "claude/a"]);
    run(home, ["pool", "add", "work", "claude/b"]);
    run(home, ["map", "pool:work", repo]);

    const r = JSON.parse(execFileSync("node", [CLI, "dir", "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", cwd: repo }));
    assert.equal(r.profile, "claude/b");
    assert.match(r.why[0], /^Rule: folder .* → pool work$/);
    assert.match(r.why[r.why.length - 1], /^Picked claude\/b: 80% of its 5h window left, reset time unknown .* · usage checked/);
    const plain = execFileSync("node", [CLI, "dir"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", cwd: repo }).trim();
    assert.equal(plain, path.join(home, "claude", "b", "config"));

    const rules = JSON.parse(run(home, ["mappings", "--json"]));
    assert.deepEqual(rules, [{ path: fs.realpathSync(repo), provider: "claude", target: "pool:work", paused: false }]);
    assert.throws(() => run(home, ["pool", "delete", "work"]), /used by folder rules/);
    const preview = JSON.parse(run(home, ["pool", "suggest", "--json"]));
    assert.equal(preview.preview, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("D22: remove off a terminal proceeds with a stderr note; --yes is silent", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "codex", "a");
    seed(home, "codex", "b");
    const r1 = runFull(home, ["remove", "a", "--provider", "codex"]);
    assert.equal(r1.status, 0);
    assert.match(r1.stderr, /not a terminal — proceeding without confirmation/);
    assert.equal(fs.existsSync(path.join(home, "codex", "a")), false);
    const r2 = runFull(home, ["remove", "b", "--provider", "codex", "--yes"]);
    assert.equal(r2.status, 0);
    assert.equal(r2.stderr, "");
    assert.equal(fs.existsSync(path.join(home, "codex", "b")), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("gui-settings: set/get round-trip; a first-run default never overrides a user off", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    assert.equal(JSON.parse(run(home, ["gui-settings", "--json"])).autostart.state, "unset");
    run(home, ["gui-settings", "set", "autostart", "disabled", "--by", "user"]);
    run(home, ["gui-settings", "set", "autostart", "enabled", "--by", "first-run"]);
    const s = JSON.parse(run(home, ["gui-settings", "set", "pet-welcomed"]));
    assert.equal(s.autostart.state, "disabled");
    assert.equal(s.petWelcomed, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("run --cwd refuses a folder that does not exist, before launching anything", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "a");
    assert.throws(() => run(home, ["run", "a", "--cwd", path.join(home, "nope")]), /no such folder/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("run --model --effort --worktree: the tool gets the choice, in a new worktree of the folder", { skip: gate.skip || (process.platform === "win32" ? "fake binaries are POSIX shell scripts" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-")));
  const repo = path.join(root, "app");
  try {
    seed(home, "claude", "work");
    fs.mkdirSync(repo);
    const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
    g("init", "-q");
    g("commit", "-q", "--allow-empty", "-m", "init");
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\n[ "$1" = "--version" ] && { echo "1.0.0"; exit 0; }\necho "$*|$(pwd -P)" >> "${path.join(bin, "claude.log")}"\nexit 0\n`, { mode: 0o755 });
    const r = runLogin(home, bin, ["run", "work", "--cwd", repo, "--model", "opus", "--effort", "high", "--worktree", "--", "--resume"]);
    assert.equal(r.status, 0, r.stderr);
    const [args, cwd] = fs.readFileSync(path.join(bin, "claude.log"), "utf8").trim().split("|");
    assert.equal(args, "--model opus --effort high --resume");
    // ADR-012: <repo>/.worktrees/<name>, named after the tool when there is no task, plus four characters.
    assert.match(cwd!, new RegExp(`^${path.join(repo, ".worktrees", "claude-")}[a-z0-9]{4}$`.replace(/\//g, "\\/")));
    assert.match(r.stderr, /Tree .* on worktree-claude-[a-z0-9]{4}, from HEAD \(no remote\)\./, "it says where the tree is and what it started from");
    const bad = runLogin(home, bin, ["run", "work", "--provider", "antigravity", "--model", "x"]);
    assert.notEqual(bad.status, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** A repository `app` with one commit, in a fresh temp root. */
function gitRepo(): { root: string; repo: string } {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-")));
  const repo = path.join(root, "app");
  fs.mkdirSync(repo);
  const g = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { stdio: "ignore" });
  g("init", "-q");
  g("commit", "-q", "--allow-empty", "-m", "init");
  return { root, repo };
}

/** A fake `name` on PATH that logs its arguments, its folder and the Claude config dir it got. */
function fakeTool(bin: string, name: string): string {
  const log = path.join(bin, `${name}.log`);
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n[ "$1" = "--version" ] && { echo "1.0.0"; exit 0; }\nprintf '%s|%s|%s\\n' "$*" "$(pwd -P)" "$CLAUDE_CONFIG_DIR" >> "${log}"\nexit 0\n`, { mode: 0o755 });
  return log;
}

test("run --worktree: a start the single-load guard refuses makes no worktree", posixGateEarly(), () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  const { root, repo } = gitRepo();
  try {
    seed(home, "claude", "work");
    run(home, ["guard", "block"]);
    seedLiveSession(home, "work", process.pid);
    fakeTool(bin, "claude");
    const r = runLogin(home, bin, ["run", "work", "--cwd", repo, "--worktree"]);
    assert.equal(r.status, 86, r.stderr);
    assert.equal(fs.existsSync(path.join(repo, ".worktrees")), false);
    assert.equal(execFileSync("git", ["-C", repo, "branch", "--list", "agent-switch/*"], { encoding: "utf8" }).trim(), "");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("run without an account starts on the one a plain start picks for the folder", posixGateEarly(), () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  const { root, repo } = gitRepo();
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    const log = fakeTool(bin, "claude");
    const r = runLogin(home, bin, ["run", "--cwd", repo, "--model", "opus"]);
    assert.equal(r.status, 0, r.stderr);
    const [args, , config] = fs.readFileSync(log, "utf8").trim().split("|");
    // A fresh interactive start gets its session id from Agent Nexus (src/launches.ts).
    assert.match(args!, /^--session-id [0-9a-f-]{36} --model opus$/);
    assert.match(config!, /claude[/\\]work[/\\]config$/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("run: the repository default places a fresh start in a tree of its own; off, --no-worktree and a resume start in the folder (2.1, 2.3)", posixGateEarly(), () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  const { root, repo } = gitRepo();
  try {
    seed(home, "claude", "work");
    const log = fakeTool(bin, "claude");
    const cwds = () => fs.readFileSync(log, "utf8").trim().split("\n").map((l) => l.split("|")[1]);
    // A new installation: no event store yet, so the default is on (ADR-012 3 as amended).
    const on = runLogin(home, bin, ["run", "work", "--cwd", repo]);
    assert.equal(on.status, 0, on.stderr);
    assert.match(cwds()[0]!, new RegExp(`^${path.join(repo, ".worktrees", "claude-")}[a-z0-9]{4}$`.replace(/\//g, "\\/")));
    assert.match(on.stderr, /Tree .* on worktree-claude-/);
    // One start may differ: --no-worktree.
    assert.equal(runLogin(home, bin, ["run", "work", "--cwd", repo, "--no-worktree"]).status, 0);
    assert.equal(cwds()[1], repo);
    // A resume continues a session where it ran: no second tree (W6).
    assert.equal(runLogin(home, bin, ["run", "work", "--cwd", repo, "--", "--resume", "9f640d3b-0a51-47b5-944c-934d3148a098"]).status, 0);
    assert.equal(cwds()[2], repo);
    // Off for this repository: today's behaviour exactly.
    run(home, ["worktree-default", "off", "--cwd", repo]);
    assert.equal(runLogin(home, bin, ["run", "work", "--cwd", repo]).status, 0);
    assert.equal(cwds()[3], repo);
    assert.equal(fs.readdirSync(path.join(repo, ".worktrees")).length, 1, "one tree, from the one fresh start with the default on");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("run --new-window: the user's terminal runs the same start; nothing starts or is made here", { skip: gate.skip || (process.platform === "darwin" ? false : "Terminal.app is the terminal every Mac has") }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  const { root, repo } = gitRepo();
  try {
    seed(home, "claude", "work");
    run(home, ["use", "work"]);
    const tool = fakeTool(bin, "claude");
    // Terminal.app is asked through osascript; this one only writes down what it was asked.
    const osa = path.join(bin, "osascript.log");
    fs.writeFileSync(path.join(bin, "osascript"), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> "${osa}"; done\nexit 0\n`, { mode: 0o755 });
    const r = runLogin(home, bin, ["run", "--cwd", repo, "--model", "opus", "--effort", "high", "--worktree", "--base", "here", "--name", "nw", "--new-window"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Terminal/);
    const script = fs.readFileSync(osa, "utf8");
    assert.match(script, /tell application "Terminal"/);
    // The account is named, so the window starts where the dialog said, and the choice travels along.
    assert.match(script, /'run' 'work' '--provider' 'claude' '--cwd' '[^']*app' '--model' 'opus' '--effort' 'high' '--worktree' '--base' 'here' '--name' 'nw'/);
    assert.doesNotMatch(script, /--new-window/);
    assert.equal(fs.existsSync(tool), false, "the tool itself did not start here");
    assert.equal(fs.existsSync(path.join(repo, ".worktrees")), false, "the worktree is made by the start in the terminal");

    // A worktree outside git fails here, where the caller sees it, not in the new window.
    fs.rmSync(osa, { force: true });
    const plain = path.join(root, "plain");
    fs.mkdirSync(plain);
    const noGit = runLogin(home, bin, ["run", "--cwd", plain, "--worktree", "--new-window"]);
    assert.notEqual(noGit.status, 0);
    assert.match(noGit.stderr, /not a git repository/);
    assert.equal(fs.existsSync(osa), false, "no window opens for a start that cannot be made");

    // Refused by the guard: no window opens.
    fs.rmSync(osa, { force: true });
    run(home, ["guard", "block"]);
    seedLiveSession(home, "work", process.pid);
    const refused = runLogin(home, bin, ["run", "work", "--cwd", repo, "--new-window"]);
    assert.equal(refused.status, 86);
    assert.equal(fs.existsSync(osa), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/** `posixGate` is declared further down; this reads it when a test is declared. */
function posixGateEarly() {
  return { skip: gate.skip || (process.platform === "win32" ? "fake binaries are POSIX shell scripts" : false) };
}

test("remove refuses a profile with an active rebind; --force drops it (stash cleaned)", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "p");
    const marker = path.join(home, "claude", "p", "config", ".agent-switch-rebind.json");
    // Stash names that exist in no Keychain: the --force cleanup deletes nothing real.
    fs.writeFileSync(marker, JSON.stringify({ boundToProfile: "a", boundAt: "x", runningOwnStash: "asw-e2e-none-own", targetOrigStash: "asw-e2e-none-target", targetFileMoved: false }));
    const r1 = runFull(home, ["remove", "p", "--yes"]);
    assert.notEqual(r1.status, 0);
    assert.match(r1.stderr, /rebind --restore --profile p/);
    assert.equal(fs.existsSync(path.join(home, "claude", "p")), true, "nothing removed");
    const r2 = runFull(home, ["remove", "p", "--yes", "--force"]);
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(fs.existsSync(path.join(home, "claude", "p")), false);
    assert.match(r2.stdout, /Dropped its active rebind/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("mappings renders a pool rule as a pool; activity --limit 0 is rejected", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-")));
  try {
    seed(home, "claude", "a");
    run(home, ["pool", "create", "Work"]);
    run(home, ["map", "pool:work", repo]);
    const text = run(home, ["mappings"]);
    assert.match(text, /-> pool:work \(claude\)$/m);
    assert.doesNotMatch(text, /claude\/pool:/);
    const r = runFull(home, ["activity", "--limit", "0"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--limit must be a whole number of at least 1/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("remove refuses a profile whose account another profile currently borrows", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "a");
    seed(home, "claude", "p");
    fs.writeFileSync(path.join(home, ".agent-switch-rebind-registry.json"), JSON.stringify({ a: { runningProfile: "p", boundAt: "x" } }));
    const r = runFull(home, ["remove", "a", "--yes"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /rebind --restore --profile p/);
    assert.equal(fs.existsSync(path.join(home, "claude", "a")), true, "nothing removed");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---------- login (sign in again on an existing profile) ----------

/** A fake provider binary first on PATH: records argv + its config-dir env, and
 *  on `succeed` writes the login the real CLI would (a refreshable credential). */
function fakeProvider(dir: string, binary: "claude" | "codex", succeed: boolean): string {
  const log = path.join(dir, `${binary}.log`);
  const envVar = binary === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  const write =
    binary === "claude"
      ? `printf '%s' '{"claudeAiOauth":{"accessToken":"a","refreshToken":"r","expiresAt":4102444800000}}' > "$${envVar}/.credentials.json"`
      : `printf '%s' '{"tokens":{"access_token":"a","refresh_token":"r"}}' > "$${envVar}/auth.json"`;
  fs.writeFileSync(
    path.join(dir, binary),
    `#!/bin/sh\n[ "$1" = "--version" ] && { echo "1.0.0"; exit 0; }\necho "$*|$${envVar}" >> "${log}"\n${succeed ? write : ""}\nexit 0\n`,
    { mode: 0o755 },
  );
  return log;
}

/** HOME is the temp dir too: a start brings a profile up to date with
 *  ~/.claude (src/follow.ts), and the developer's own plugins must not leak in. */
function runLogin(home: string, bin: string, args: string[]) {
  return spawnSync("node", [CLI, ...args], {
    env: { ...process.env, HOME: home, AGENT_SWITCH_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    encoding: "utf8",
  });
}

const posixGate = { skip: gate.skip || (process.platform === "win32" ? "fake binaries are POSIX shell scripts" : false) };

test("login: runs `claude auth login` in a staging dir and confirms the sign-in", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    seed(home, "claude", "work");
    const log = fakeProvider(bin, "claude", true);
    const r = runLogin(home, bin, ["login", "work"]);
    assert.equal(r.status, 0, r.stderr);
    const [line, ...rest] = fs.readFileSync(log, "utf8").trim().split("\n");
    assert.deepEqual(rest, []);
    assert.match(line!, new RegExp(`^auth login\\|${path.join(home, "staging", "claude-work-")}\\d+$`.replace(/\//g, "\\/")));
    assert.match(fs.readFileSync(path.join(home, "claude", "work", "config", ".credentials.json"), "utf8"), /refreshToken/);
    assert.match(r.stdout, /signed in/i);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

// ---------- login: a wrong account is never saved (threat model N1-N6) ----------

/** A fake provider that signs in as `who` (null = signs nothing in): Claude writes
 *  the credential and `oauthAccount`, Codex an `auth.json` whose id_token carries
 *  the email. Records the config dir it ran in. */
function fakeSignIn(dir: string, binary: "claude" | "codex", who: { email: string; org?: string } | null): string {
  const log = path.join(dir, `${binary}.log`);
  const envVar = binary === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
  let write = "";
  if (who && binary === "claude") {
    const account = JSON.stringify({ oauthAccount: { emailAddress: who.email, organizationUuid: who.org ?? "org-1" } });
    write = `printf '%s' '{"claudeAiOauth":{"accessToken":"new","refreshToken":"r","expiresAt":4102444800000}}' > "$${envVar}/.credentials.json"\nprintf '%s' '${account}' > "$${envVar}/.claude.json"`;
  } else if (who) {
    const idToken = `x.${Buffer.from(JSON.stringify({ email: who.email })).toString("base64url")}.y`;
    write = `printf '%s' '{"tokens":{"access_token":"new","refresh_token":"r","id_token":"${idToken}"}}' > "$${envVar}/auth.json"`;
  }
  fs.writeFileSync(path.join(dir, binary), `#!/bin/sh\n[ "$1" = "--version" ] && { echo "1.0.0"; exit 0; }\necho "$*|$${envVar}" >> "${log}"\n${write}\nexit 0\n`, { mode: 0o755 });
  return log;
}

/** A Claude profile signed in as `email` in `org`, with a credential file. */
function seedClaudeAccount(home: string, name: string, email: string, org = "org-1"): string {
  const cfg = path.join(home, "claude", name, "config");
  fs.mkdirSync(cfg, { recursive: true });
  fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, oauthAccount: { emailAddress: email, organizationUuid: org } }));
  fs.writeFileSync(path.join(cfg, ".credentials.json"), '{"claudeAiOauth":{"accessToken":"old","refreshToken":"r","expiresAt":4102444800000}}');
  return cfg;
}

function snapshotDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isFile()) out[f] = fs.readFileSync(p, "utf8");
  }
  return out;
}

function stagingLeft(home: string): string[] {
  const dir = path.join(home, "staging");
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

/** Exit code `login` uses for "signed in to a different account; nothing saved". */
const WRONG_ACCOUNT_EXIT = 4;

for (const c of [
  { label: "another email", who: { email: "private@example.com", org: "org-1" } },
  { label: "the same email in another organization", who: { email: "work@example.com", org: "org-2" } },
]) {
  test(`login: a Claude sign-in to ${c.label} leaves the profile byte-identical`, posixGate, () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
    try {
      const cfg = seedClaudeAccount(home, "work", "work@example.com", "org-1");
      const before = snapshotDir(cfg);
      fakeSignIn(bin, "claude", c.who);
      const r = runLogin(home, bin, ["login", "work"]);
      assert.equal(r.status, WRONG_ACCOUNT_EXIT, r.stderr);
      assert.match(r.stderr, /different account/i);
      assert.match(r.stderr, /nothing was saved/i);
      assert.deepEqual(snapshotDir(cfg), before);
      assert.deepEqual(stagingLeft(home), []);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
}

test("login: a Codex sign-in to another email leaves auth.json byte-identical", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    const cfg = path.join(home, "codex", "w", "config");
    fs.mkdirSync(cfg, { recursive: true });
    const idToken = `x.${Buffer.from(JSON.stringify({ email: "work@example.com" })).toString("base64url")}.y`;
    fs.writeFileSync(path.join(cfg, "auth.json"), JSON.stringify({ tokens: { access_token: "old", refresh_token: "r", id_token: idToken } }));
    const before = snapshotDir(cfg);
    fakeSignIn(bin, "codex", { email: "private@example.com" });
    const r = runLogin(home, bin, ["login", "--provider", "codex", "w"]);
    assert.equal(r.status, WRONG_ACCOUNT_EXIT, r.stderr);
    assert.deepEqual(snapshotDir(cfg), before);
    assert.deepEqual(stagingLeft(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("login: the right account is written into the profile once, staging removed", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    const cfg = seedClaudeAccount(home, "work", "work@example.com", "org-1");
    const log = fakeSignIn(bin, "claude", { email: "work@example.com", org: "org-1" });
    const r = runLogin(home, bin, ["login", "work"]);
    assert.equal(r.status, 0, r.stderr);
    const runs = fs.readFileSync(log, "utf8").trim().split("\n");
    assert.equal(runs.length, 1);
    assert.doesNotMatch(runs[0]!, new RegExp(`\\|${cfg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), "the provider never runs in the profile itself");
    assert.match(fs.readFileSync(path.join(cfg, ".credentials.json"), "utf8"), /"accessToken":"new"/);
    const account = JSON.parse(fs.readFileSync(path.join(cfg, ".claude.json"), "utf8"));
    assert.equal(account.oauthAccount.emailAddress, "work@example.com");
    assert.equal(account.hasCompletedOnboarding, true, "the profile's other settings are kept");
    assert.deepEqual(stagingLeft(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("login: an unfinished sign-in leaves the profile untouched and no staging behind", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    const cfg = seedClaudeAccount(home, "work", "work@example.com");
    fs.rmSync(path.join(cfg, ".credentials.json")); // signed out
    const before = snapshotDir(cfg);
    fakeSignIn(bin, "claude", null);
    const r = runLogin(home, bin, ["login", "work"]);
    assert.equal(r.status, 1);
    assert.deepEqual(snapshotDir(cfg), before);
    assert.deepEqual(stagingLeft(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("login: a profile with no account yet takes whichever account signs in", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    seed(home, "claude", "fresh");
    fakeSignIn(bin, "claude", { email: "anyone@example.com" });
    const r = runLogin(home, bin, ["login", "fresh"]);
    assert.equal(r.status, 0, r.stderr);
    const cfg = path.join(home, "claude", "fresh", "config");
    assert.equal(JSON.parse(fs.readFileSync(path.join(cfg, ".claude.json"), "utf8")).oauthAccount.emailAddress, "anyone@example.com");
    assert.deepEqual(stagingLeft(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("login: an unfinished sign-in exits non-zero and says so", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    seed(home, "claude", "work");
    fakeProvider(bin, "claude", false);
    const r = runLogin(home, bin, ["login", "work"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /not signed in/i);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("login: codex signs in with `codex login` under a staging CODEX_HOME, then into the profile", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    seed(home, "codex", "w");
    const log = fakeProvider(bin, "codex", true);
    const r = runLogin(home, bin, ["login", "--provider", "codex", "w"]);
    assert.equal(r.status, 0, r.stderr);
    const lines = fs.readFileSync(log, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.ok(lines[0]!.startsWith(`login|${path.join(home, "staging", "codex-w-")}`), lines[0]);
    assert.match(fs.readFileSync(path.join(home, "codex", "w", "config", "auth.json"), "utf8"), /refresh_token/);
    assert.deepEqual(stagingLeft(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("login: an unknown profile is refused before anything launches", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    const log = fakeProvider(bin, "claude", true);
    const r = runLogin(home, bin, ["login", "ghost"]);
    assert.notEqual(r.status, 0);
    assert.equal(fs.existsSync(log), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("login --browser: Claude's sign-in opens in the chosen browser (BROWSER points at it)", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    seed(home, "claude", "work");
    const seen = path.join(bin, "browser-env");
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\nprintf '%s' "$BROWSER" > "${seen}"\nexit 0\n`, { mode: 0o755 });
    let pick: string;
    if (process.platform === "darwin") {
      pick = "safari"; // always present on macOS
    } else {
      fs.writeFileSync(path.join(bin, "firefox"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      pick = "firefox";
    }
    const r = runLogin(home, bin, ["login", "work", "--browser", pick]);
    assert.equal(r.status, 1, "the fake signs nothing in");
    const browser = fs.readFileSync(seen, "utf8");
    if (process.platform === "darwin") {
      assert.equal(browser, path.join(home, "browsers", "safari"));
      assert.match(fs.readFileSync(browser, "utf8"), /open -a '\/Applications\/Safari\.app'/);
    } else {
      assert.equal(browser, path.join(bin, "firefox"));
    }

    const unknown = runLogin(home, bin, ["login", "work", "--browser", "netscape"]);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /browser "netscape" is not installed/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("add: creates the profile and signs it in with `claude auth login`, not a bare `claude`", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    const log = fakeProvider(bin, "claude", true);
    const r = runLogin(home, bin, ["add", "Client_1"]);
    assert.equal(r.status, 0, r.stderr);
    const cfg = path.join(home, "claude", "Client_1", "config");
    assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [`auth login|${cfg}`]);
    // The first plain `claude` run skips Claude Code's own setup screens.
    assert.equal(JSON.parse(fs.readFileSync(path.join(cfg, ".claude.json"), "utf8")).hasCompletedOnboarding, true);
    assert.match(r.stdout, /signed in/i);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("add: an unfinished sign-in keeps the profile, exits non-zero and names the retry", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    fakeProvider(bin, "codex", false);
    const r = runLogin(home, bin, ["add", "side", "--provider", "codex"]);
    assert.equal(r.status, 1);
    assert.ok(fs.existsSync(path.join(home, "codex", "side")));
    assert.match(r.stderr, /agent-nexus login side --provider codex/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("add --browser: the first sign-in opens in the chosen browser", posixGate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    const seen = path.join(bin, "browser-env");
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\n[ "$1" = "--version" ] && exit 0\nprintf '%s' "$BROWSER" > "${seen}"\nexit 0\n`, { mode: 0o755 });
    let pick = "safari";
    if (process.platform !== "darwin") {
      fs.writeFileSync(path.join(bin, "firefox"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      pick = "firefox";
    }
    runLogin(home, bin, ["add", "work", "--browser", pick]);
    const browser = fs.readFileSync(seen, "utf8");
    assert.equal(browser, process.platform === "darwin" ? path.join(home, "browsers", "safari") : path.join(bin, "firefox"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("color: stores a profile's colour, lists it, follows a rename, and goes with the profile", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const colorOf = (name: string) =>
      (JSON.parse(run(home, ["list", "--json"])) as { name: string; color: string | null }[]).find((r) => r.name === name)?.color;
    assert.equal(colorOf("work"), null);
    run(home, ["color", "work", "teal"]);
    assert.equal(colorOf("work"), "teal");
    run(home, ["rename", "work", "Work2"]);
    assert.equal(colorOf("Work2"), "teal");
    assert.throws(() => run(home, ["color", "Work2", "beige"]), /invalid colour "beige"/);
    run(home, ["color", "Work2", "none"]);
    assert.equal(colorOf("Work2"), null);
    run(home, ["color", "Work2", "pink"]);
    run(home, ["remove", "Work2", "--force"]);
    seed(home, "claude", "Work2");
    assert.equal(colorOf("Work2"), null, "a reused name never inherits the old colour");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

function runIn(home: string, fakeHome: string, args: string[], shell = "/bin/zsh") {
  return spawnSync("node", [CLI, ...args], {
    env: { ...process.env, AGENT_SWITCH_HOME: home, HOME: fakeHome, USERPROFILE: fakeHome, SHELL: shell },
    encoding: "utf8",
  });
}

test("shellenv install: adds the line to the shell's rc file once, and doctor then finds it", { skip: gate.skip || (process.platform === "win32" ? "POSIX rc files" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), "asw-home-"));
  try {
    fs.writeFileSync(path.join(fake, ".zshrc"), "export FOO=1\n");
    const first = runIn(home, fake, ["shellenv", "install", "--json"]);
    assert.equal(first.status, 0, first.stderr);
    const r1 = JSON.parse(first.stdout);
    assert.deepEqual(r1, { shell: "zsh", file: path.join(fake, ".zshrc"), alreadyInstalled: false });
    const rc = fs.readFileSync(path.join(fake, ".zshrc"), "utf8");
    assert.ok(rc.startsWith("export FOO=1\n"), "existing lines stay");
    assert.match(rc, /\neval "\$\(agent-nexus shellenv\)"\n$/);

    const again = JSON.parse(runIn(home, fake, ["shellenv", "install", "--json"]).stdout);
    assert.equal(again.alreadyInstalled, true);
    assert.equal(fs.readFileSync(path.join(fake, ".zshrc"), "utf8"), rc, "never added twice");

    const doctor = JSON.parse(runIn(home, fake, ["doctor", "--json"]).stdout);
    const check = doctor.checks.find((c: { id: string }) => c.id === "shell-integration");
    assert.equal(check.status, "ok");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fake, { recursive: true, force: true });
  }
});

test("shellenv install: fish gets its own line in its own file, created when missing", { skip: gate.skip || (process.platform === "win32" ? "POSIX rc files" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), "asw-home-"));
  try {
    const r = runIn(home, fake, ["shellenv", "install", "--json"], "/opt/homebrew/bin/fish");
    assert.equal(r.status, 0, r.stderr);
    const file = path.join(fake, ".config", "fish", "config.fish");
    assert.equal(JSON.parse(r.stdout).file, file);
    assert.match(fs.readFileSync(file, "utf8"), /agent-nexus shellenv --shell fish \| source/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fake, { recursive: true, force: true });
  }
});

test("disable: keeps the profile, lists it as disabled, refuses use, leaves the active slot, follows a rename; enable undoes it", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "side");
    run(home, ["use", "work"]);
    const row = (name: string) => (JSON.parse(run(home, ["list", "--json"])) as { name: string; disabled: boolean; active: boolean }[]).find((r) => r.name === name);
    assert.equal(row("work")?.disabled, false);
    run(home, ["disable", "work"]);
    assert.equal(row("work")?.disabled, true);
    assert.equal(row("work")?.active, false, "a disabled account is never the active one");
    assert.ok(fs.existsSync(path.join(home, "claude", "work", "config")), "nothing is deleted");
    assert.throws(() => run(home, ["use", "work"]), /work is disabled — turn it back on first: agent-nexus enable work/);
    run(home, ["rename", "work", "Work2"]);
    assert.equal(row("Work2")?.disabled, true);
    run(home, ["enable", "Work2"]);
    assert.equal(row("Work2")?.disabled, false);
    run(home, ["use", "Work2"]);
    run(home, ["disable", "Work2"]);
    run(home, ["remove", "Work2", "--force"]);
    seed(home, "claude", "Work2");
    assert.equal(row("Work2")?.disabled, false, "a reused name starts enabled");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("dir --plain: ignores folder rules and balances by what each account would lose at its reset", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-"));
  try {
    for (const n of ["a", "b"]) {
      const cfg = path.join(home, "claude", n, "config");
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com` } }));
      onPlan(home, n, n === "a" ? "pro" : "max");
    }
    const sample = (util: number) => ({ samples: [{ at: new Date(Date.now() - 60_000).toISOString(), windows: [{ key: "seven_day", utilization: util }] }] });
    fs.writeFileSync(path.join(home, "claude", "a", "usage-history.json"), JSON.stringify(sample(70)));
    fs.writeFileSync(path.join(home, "claude", "b", "usage-history.json"), JSON.stringify(sample(10)));
    run(home, ["use", "a"]);
    run(home, ["map", "a", repo]);
    const dir = (args: string[]) => JSON.parse(execFileSync("node", [CLI, "dir", "--json", ...args], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", cwd: repo }));
    assert.equal(dir([]).profile, "claude/a", "the folder rule decides here");
    const plain = dir(["--plain"]);
    assert.equal(plain.profile, "claude/b");
    assert.match(plain.why[0], /^No folder rule — balancing across 2 claude accounts/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("map --pause / --resume: a paused folder rule is listed as paused and no longer decides", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "asw-repo-"));
  try {
    for (const n of ["a", "b"]) {
      const cfg = path.join(home, "claude", n, "config");
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com` } }));
    }
    run(home, ["use", "b"]);
    run(home, ["map", "a", repo]);
    const dir = () => JSON.parse(execFileSync("node", [CLI, "dir", "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8", cwd: repo }));
    const listed = () => JSON.parse(run(home, ["mappings", "--json"]))[0];
    assert.equal(dir().profile, "claude/a");
    assert.equal(listed().paused, false);

    assert.match(run(home, ["map", "--pause", repo]), /Paused/);
    assert.equal(listed().paused, true);
    assert.notEqual(dir().mapping?.name, "a", "a paused rule must not pick the account");

    assert.match(run(home, ["map", "--resume", repo]), /Resumed/);
    assert.equal(listed().paused, false);
    assert.equal(dir().profile, "claude/a");

    const r = spawnSync("node", [CLI, "map", "--pause", path.join(repo, "nothing-here")], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no mapping/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("activate: points terminals at this CLI and leaves a service that isn't installed alone", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const r = JSON.parse(run(home, ["activate", "--json"]));
    assert.equal(r.cli, fs.realpathSync(CLI));
    assert.equal(r.service, "not-installed");
    assert.equal(fs.readFileSync(path.join(home, "active-cli"), "utf8").trim(), fs.realpathSync(CLI));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("activate --auto: a source-checkout build leaves terminals and the service where they are", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const installed = "/opt/homebrew/lib/node_modules/@event4u/agent-switch/dist/index.js";
    fs.writeFileSync(path.join(home, "active-cli"), `${installed}\n`);
    const r = JSON.parse(run(home, ["activate", "--auto", "--json"]));
    assert.equal(r.cli, fs.realpathSync(CLI));
    assert.equal(r.service, "skipped");
    assert.equal(r.skipped, "source-checkout");
    assert.equal(r.active, installed);
    assert.equal(fs.readFileSync(path.join(home, "active-cli"), "utf8").trim(), installed);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("activate --auto: an installed build (under node_modules) takes terminals over", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "asw-npm-"));
  try {
    const pkg = path.join(prefix, "lib", "node_modules", "@event4u", "agent-switch");
    fs.mkdirSync(pkg, { recursive: true });
    fs.cpSync(path.dirname(CLI), path.join(pkg, "dist"), { recursive: true });
    fs.copyFileSync(path.resolve(path.dirname(CLI), "../package.json"), path.join(pkg, "package.json"));
    const cli = fs.realpathSync(path.join(pkg, "dist", "index.js"));
    fs.writeFileSync(path.join(home, "active-cli"), "/Users/dev/agent-switch/dist/index.js\n");
    const r = JSON.parse(execFileSync("node", [cli, "activate", "--auto", "--json"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" }));
    assert.equal(r.cli, cli);
    assert.equal(r.service, "not-installed");
    assert.equal(fs.readFileSync(path.join(home, "active-cli"), "utf8").trim(), cli);
    const owner = JSON.parse(fs.readFileSync(path.join(home, "owner.json"), "utf8"));
    assert.equal(owner.product, "@event4u/agent-nexus", "the claim is recorded");
    assert.equal(owner.command, cli);
    assert.equal(owner.service, "com.event4u.agent-nexus");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(prefix, { recursive: true, force: true });
  }
});

/** A home whose state folder names a product in its owner record, with no install of it anywhere. */
function homeOwnedBy(record: object | string, file = "owner.json"): { home: string; state: string; env: NodeJS.ProcessEnv } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asn-owned-"));
  const state = path.join(home, ".agent-switch");
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, file), typeof record === "string" ? record : JSON.stringify(record));
  return { home, state, env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, ".config"), AGENT_SWITCH_HOME: state } };
}

for (const [what, record, file, message] of [
  // A record of Agent Switch's fences nothing: beside it, Agent Nexus does the switching (O7, ownership.test.ts).
  ["the owner record names an unknown product", { v: 1, product: "@example/other", generation: 2, command: null, service: "x", autostart: "x", since: "x" }, "owner.json", /@example\/other is installed for this user/],
  ["a replace is pending", { v: 1, id: "r1", from: "@event4u/agent-switch", to: "@event4u/agent-nexus", steps: [] }, "replace.json", /replace of Agent Switch with Agent Nexus is in progress[\s\S]*replace --recover/],
] as const) {
  test(`when ${what}, activate, service install/start, engine restart, shellenv install and the daemon refuse and change nothing`, gate, () => {
    const { home, state, env } = homeOwnedBy(record, file);
    try {
      for (const args of [["activate", "--json"], ["service", "install"], ["service", "start"], ["engine", "restart"], ["shellenv", "install", "--shell", "zsh"]]) {
        const r = spawnSync("node", [CLI, ...args], { env, encoding: "utf8" });
        assert.notEqual(r.status, 0, `${args.join(" ")} must refuse`);
        assert.match(r.stderr, message, args.join(" "));
      }
      const daemon = spawnSync("node", [CLI, "service", "run"], { env, encoding: "utf8", timeout: 20_000 });
      assert.equal(daemon.status, 0, daemon.stderr);
      assert.match(daemon.stdout + daemon.stderr, /not the owner of this state folder/);
      assert.equal(fs.existsSync(path.join(state, "daemon.pid")), false, "the daemon took no lock");
      assert.equal(fs.existsSync(path.join(state, "active-cli")), false, "activate wrote nothing");
      assert.equal(fs.existsSync(path.join(state, "service-manifest.json")), false, "no service was registered");
      assert.equal(fs.existsSync(path.join(home, ".zshrc")), false);
      assert.equal(spawnSync("node", [CLI, "list", "--json"], { env, encoding: "utf8" }).status, 0, "a read-only command keeps working");
      // Any command that writes is fenced too; `uninstall --force` would delete the shared folder.
      for (const args of [["map", "work", path.join(home, "code")], ["uninstall", "--force"], ["mcp", "serve"], ["service", "stop"], ["service", "uninstall"]]) {
        const r = spawnSync("node", [CLI, ...args], { env, encoding: "utf8", input: "" });
        assert.notEqual(r.status, 0, `${args.join(" ")} must refuse`);
        assert.match(r.stderr, message, args.join(" "));
      }
      assert.ok(fs.existsSync(path.join(state, file)), "the state folder is still there");
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  test(`H1: when ${what}, a wrapped claude or codex start refuses (exit 86) instead of falling back to the default login`, gate, () => {
    const { home, env } = homeOwnedBy(record, file);
    try {
      // The shell wrapper stops only on 86; on any other failure it starts the tool outside every profile.
      for (const args of [["dir", "--provider", "claude", "--guard", "--launch"], ["dir", "--provider", "codex", "--guard"], ["launch", "claude", "--config-dir", path.join(home, "x"), "--"]]) {
        const r = spawnSync("node", [CLI, ...args], { env, encoding: "utf8" });
        assert.equal(r.status, 86, `${args.join(" ")}: ${r.stderr}`);
        assert.equal(r.stdout, "", "no config dir to fall back on");
        assert.match(r.stderr, /not starting a session here/);
        assert.match(r.stderr, message);
      }
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });
}

test("L8: while fenced, a read command moves no profile either", gate, () => {
  const { home, state, env } = homeOwnedBy({ v: 1, id: "r1", from: "@event4u/agent-switch", to: "@event4u/agent-nexus", done: [] }, "replace.json");
  try {
    fs.mkdirSync(path.join(state, "work", "config"), { recursive: true });
    fs.writeFileSync(path.join(state, "work", "config", ".credentials.json"), "{}");
    assert.equal(spawnSync("node", [CLI, "list", "--json"], { env, encoding: "utf8" }).status, 0);
    assert.ok(fs.existsSync(path.join(state, "work", "config", ".credentials.json")), "the v1 profile was not moved");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("replace runs no layout migration: a refused plan moves no profile", gate, () => {
  const { home, state, env } = homeOwnedBy({ v: 1, id: "r1", from: "@event4u/agent-switch", to: "@event4u/agent-nexus", done: [] }, "replace.json");
  try {
    fs.mkdirSync(path.join(state, "work", "config"), { recursive: true });
    fs.writeFileSync(path.join(state, "work", "config", ".credentials.json"), "{}");
    const r = spawnSync("node", [CLI, "replace", "--plan"], { env, encoding: "utf8" });
    assert.notEqual(r.status, 0);
    assert.ok(fs.existsSync(path.join(state, "work", "config", ".credentials.json")), "the v1 profile was not moved");
    assert.equal(fs.existsSync(path.join(state, "claude")), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

/** A home in which Agent Switch is installed through npm, under a prefix from ~/.npmrc. */
function homeWithSwitch(): { home: string; state: string; env: NodeJS.ProcessEnv } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asn-both-"));
  const prefix = path.join(home, "npm-global");
  const pkg = process.platform === "win32" ? path.join(prefix, "node_modules", "@event4u", "agent-switch") : path.join(prefix, "lib", "node_modules", "@event4u", "agent-switch");
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@event4u/agent-switch" }));
  fs.writeFileSync(path.join(home, ".npmrc"), `prefix=${prefix}\n`);
  const state = path.join(home, ".agent-switch");
  return { home, state, env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, ".config"), AGENT_SWITCH_HOME: state } };
}

test("with Agent Switch installed, activate, service install/start, engine restart and shellenv install refuse and change nothing", gate, () => {
  const { home, state, env } = homeWithSwitch();
  try {
    for (const args of [["activate", "--json"], ["service", "install"], ["service", "start"], ["engine", "restart"], ["shellenv", "install", "--shell", "zsh"]]) {
      const r = spawnSync("node", [CLI, ...args], { env, encoding: "utf8" });
      assert.notEqual(r.status, 0, `${args.join(" ")} must refuse`);
      assert.match(r.stderr, /Agent Switch is installed for this user/, args.join(" "));
      assert.match(r.stderr, /npm uninstall -g @event4u\/agent-switch/);
    }
    assert.equal(fs.existsSync(path.join(state, "active-cli")), false, "activate wrote nothing");
    assert.equal(fs.existsSync(path.join(state, "service-manifest.json")), false, "no service was registered");
    assert.equal(fs.existsSync(path.join(state, "daemon.pid")), false, "no daemon was started");
    assert.equal(fs.existsSync(path.join(home, ".zshrc")), false, "the shell integration was not installed");
    const list = spawnSync("node", [CLI, "list", "--json"], { env, encoding: "utf8" });
    assert.equal(list.status, 0, "a read-only command keeps working");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("with Agent Switch installed, `activate --auto` of a source checkout skips as before; of an installed copy it refuses", gate, () => {
  const { home, state, env } = homeWithSwitch();
  const prefix = fs.mkdtempSync(path.join(os.tmpdir(), "asn-installed-"));
  try {
    const checkout = spawnSync("node", [CLI, "activate", "--auto", "--json"], { env, encoding: "utf8" });
    assert.equal(checkout.status, 0, checkout.stderr);
    assert.equal(JSON.parse(checkout.stdout).skipped, "source-checkout");
    const pkg = path.join(prefix, "lib", "node_modules", "@event4u", "agent-nexus");
    fs.mkdirSync(pkg, { recursive: true });
    fs.cpSync(path.dirname(CLI), path.join(pkg, "dist"), { recursive: true });
    fs.copyFileSync(path.resolve(path.dirname(CLI), "../package.json"), path.join(pkg, "package.json"));
    const installed = spawnSync("node", [path.join(pkg, "dist", "index.js"), "activate", "--auto", "--json"], { env, encoding: "utf8" });
    assert.notEqual(installed.status, 0);
    assert.match(installed.stderr, /Agent Switch is installed for this user/);
    assert.equal(fs.existsSync(path.join(state, "active-cli")), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(prefix, { recursive: true, force: true });
  }
});

test("with Agent Switch installed, `update` refuses before it asks npm to install anything", gate, () => {
  const { home, env } = homeWithSwitch();
  const stub = path.join(home, "stub-bin");
  const calls = path.join(home, "npm-calls.log");
  fs.mkdirSync(stub);
  fs.writeFileSync(path.join(stub, "npm"), `#!/bin/sh\necho "$@" >> '${calls}'\nexit 0\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(stub, "npm.cmd"), `@echo %* >> "${calls}"\r\n@exit /b 0\r\n`);
  try {
    // Should the guard be gone, the stand-in records the install; if the real npm is
    // reached first, these make it a dry run into a throwaway prefix without network.
    // Windows spells it `Path`; a second variable beside it would hide the real one.
    const vars: Record<string, string | undefined> = { ...env, npm_config_dry_run: "true", npm_config_offline: "true", npm_config_prefix: path.join(home, "throwaway-prefix") };
    const pathKey = Object.keys(vars).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
    vars[pathKey] = `${stub}${path.delimiter}${vars[pathKey] ?? ""}`;
    const r = spawnSync(process.execPath, [CLI, "update"], {
      env: vars,
      encoding: "utf8",
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /Agent Switch is installed for this user/);
    assert.doesNotMatch(r.stdout, /via npm|npm install/);
    // Looking for the other product may ask npm where global packages live, nothing else.
    const asked = fs.existsSync(calls) ? fs.readFileSync(calls, "utf8").split("\n").map((l) => l.trim()).filter(Boolean) : [];
    assert.deepEqual(asked.filter((a) => a.replaceAll('"', "") !== "root -g"), [], "npm was asked for more than its global folder");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("a leftover Agent Switch service whose program is gone does not block activate; it says how to remove it",{ skip: gate.skip || (process.platform === "win32" ? "the task leftover is covered by the unit tests" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asn-leftover-"));
  const gone = ["/nonexistent/node", "/nonexistent/agent-switch/dist/index.js", "service", "run"];
  const file =
    process.platform === "darwin"
      ? path.join(home, "Library", "LaunchAgents", "com.event4u.agent-switch.plist")
      : path.join(home, ".config", "systemd", "user", "agent-switch.service");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    process.platform === "darwin"
      ? `<plist><dict><key>Label</key><string>com.event4u.agent-switch</string><key>ProgramArguments</key><array>${gone.map((a) => `<string>${a}</string>`).join("")}</array></dict></plist>`
      : `[Service]\nExecStart=${gone.join(" ")}\n`,
  );
  try {
    const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), AGENT_SWITCH_HOME: path.join(home, ".agent-switch") };
    const r = spawnSync("node", [CLI, "activate", "--json"], { env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /leftover background service/);
    assert.ok(r.stderr.includes(file));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("shell wrapper: `claude` asks the activated CLI, and falls back to agent-nexus on PATH when it is gone",{ skip: gate.skip || (spawnSync("bash", ["--version"]).status !== 0 ? "no bash" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bin-"));
  try {
    const log = path.join(bin, "calls.log");
    const fakeCli = (name: string) => {
      const p = path.join(bin, name);
      fs.writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> "${log}"\n`, { mode: 0o755 });
      return p;
    };
    const dev = fakeCli("dev-cli");
    fakeCli("agent-nexus");
    fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\necho "claude $*" >> "${log}"\n`, { mode: 0o755 });
    const script = execFileSync("node", [CLI, "shellenv", "--shell", "bash"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    const call = () =>
      spawnSync("bash", ["-c", `${script}\nclaude hi`], { env: { ...process.env, AGENT_SWITCH_HOME: home, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, encoding: "utf8" });

    fs.writeFileSync(path.join(home, "active-cli"), `${dev}\n`);
    call();
    fs.writeFileSync(path.join(home, "active-cli"), `${path.join(bin, "deleted-worktree", "index.js")}\n`);
    call();
    assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n"), [
      "dev-cli dir --provider claude --guard --launch -- hi",
      "claude hi",
      "agent-nexus dir --provider claude --guard --launch -- hi",
      "claude hi",
    ]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test("sessions/desktop: Claude Desktop sessions show up under the account they ran on, and a foreign login is reported", { skip: gate.skip || (process.platform !== "darwin" ? "the regular app's data dir is the macOS one" : false) }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "asw-home-"));
  try {
    const uuid = { work: "11111111-1111-4111-8111-111111111111", side: "22222222-2222-4222-8222-222222222222" };
    const org = "33333333-3333-4333-8333-333333333333";
    for (const n of ["work", "side"] as const) {
      const cfg = path.join(home, "claude", n, "config");
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com`, accountUuid: uuid[n] } }));
    }
    const cli = "44444444-4444-4444-8444-444444444444";
    const metaDir = path.join(home, "claude", "work", "gui", "claude-desktop", "claude-code-sessions", uuid.side, org);
    fs.mkdirSync(metaDir, { recursive: true });
    fs.writeFileSync(path.join(metaDir, "local_x.json"), JSON.stringify({ cliSessionId: cli, cwd: "/w/app", title: "From Desktop", createdAt: Date.now() - 60_000 }));
    const proj = path.join(fakeHome, ".claude", "projects", "-w-app");
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, `${cli}.jsonl`), "{}\n");
    const env = { ...process.env, AGENT_SWITCH_HOME: home, HOME: fakeHome, CLAUDE_CONFIG_DIR: "" };
    delete (env as Record<string, string | undefined>).CLAUDE_CONFIG_DIR;
    const rows = JSON.parse(execFileSync("node", [CLI, "sessions", "--json"], { env, encoding: "utf8" })) as { profile: string; sessionId: string; surface?: string; summary: string | null }[];
    const hit = rows.find((r) => r.sessionId === cli);
    assert.ok(hit, JSON.stringify(rows));
    assert.equal(hit.profile, "side", "filed under side's account, though it ran in work's Desktop window");
    assert.equal(hit.surface, "desktop-app");
    assert.equal(hit.summary, "From Desktop");
    const inst = JSON.parse(execFileSync("node", [CLI, "desktop", "--json"], { env, encoding: "utf8" })) as { profile: string | null; mismatch: boolean; accounts: { profile: string | null }[] }[];
    assert.deepEqual(inst.map((i) => [i.profile, i.mismatch, i.accounts.map((a) => a.profile)]), [["work", true, ["side"]]]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

/** Two signed-in profiles and one Code-tab session in work's Desktop window,
 *  its transcript in the shared ~/.claude written `ageMs` ago. */
function desktopFixture(ageMs: number) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "asw-home-"));
  const uuid = { work: "11111111-1111-4111-8111-111111111111", side: "22222222-2222-4222-8222-222222222222" };
  const org = "33333333-3333-4333-8333-333333333333";
  for (const n of ["work", "side"] as const) {
    const cfg = path.join(home, "claude", n, "config");
    fs.mkdirSync(cfg, { recursive: true });
    fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${n}@example.com`, accountUuid: uuid[n], organizationUuid: org } }));
  }
  const cli = "55555555-5555-4555-8555-555555555555";
  const metaDir = path.join(home, "claude", "work", "gui", "claude-desktop", "claude-code-sessions", uuid.work, org);
  fs.mkdirSync(metaDir, { recursive: true });
  const meta = path.join(metaDir, `local_${cli}.json`);
  fs.writeFileSync(meta, JSON.stringify({ sessionId: `local_${cli}`, cliSessionId: cli, cwd: "/w/app", title: "From Desktop", createdAt: Date.now() - 2 * 60 * 60_000 }));
  const proj = path.join(fakeHome, ".claude", "projects", "-w-app");
  fs.mkdirSync(proj, { recursive: true });
  const transcript = path.join(proj, `${cli}.jsonl`);
  fs.writeFileSync(transcript, "{}\n");
  const at = (Date.now() - ageMs) / 1000;
  fs.utimesSync(transcript, at, at);
  const target = path.join(home, "claude", "side", "gui", "claude-desktop", "claude-code-sessions", uuid.side, org, `local_${cli}.json`);
  const env: Record<string, string | undefined> = { ...process.env, AGENT_SWITCH_HOME: home, HOME: fakeHome };
  delete env.CLAUDE_CONFIG_DIR;
  const takeover = (...extra: string[]) => execFileSync("node", [CLI, "takeover", cli, "--to", "side", ...extra], { env, encoding: "utf8", stdio: "pipe" });
  const cleanup = () => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  };
  return { cli, meta, transcript, target, env, takeover, cleanup };
}

const desktopOnly = { skip: gate.skip || (process.platform !== "darwin" ? "the regular app's data dir is the macOS one" : false) };

test("`takeover` moves a Claude Desktop session into the target account's Desktop window; the shared transcript stays", desktopOnly, () => {
  const f = desktopFixture(60 * 60_000);
  try {
    const body = fs.readFileSync(f.meta, "utf8");
    const out = f.takeover("--print-only");
    assert.match(out, /agent-nexus open claude-desktop side/);
    assert.equal(fs.existsSync(f.meta), false, "gone from work's window");
    assert.equal(fs.readFileSync(f.target, "utf8"), body, "filed under side's account in side's window");
    assert.equal(fs.existsSync(f.transcript), true);
    const rows = JSON.parse(execFileSync("node", [CLI, "sessions", "--json"], { env: f.env, encoding: "utf8" })) as { profile: string; sessionId: string }[];
    assert.deepEqual(rows.filter((r) => r.sessionId === f.cli).map((r) => r.profile), ["side"]);
  } finally {
    f.cleanup();
  }
});

test("`takeover` of a Claude Desktop session refuses a fork and a recently active session unless forced", desktopOnly, () => {
  const f = desktopFixture(10_000);
  try {
    assert.throws(() => f.takeover("--keep-source"), /--keep-source.*Claude Desktop/s);
    assert.throws(() => f.takeover("--print-only"), /active in the last/);
    assert.equal(fs.existsSync(f.meta), true, "a refusal touches nothing");
    assert.equal(fs.existsSync(f.target), false);
    f.takeover("--print-only", "--force");
    assert.equal(fs.existsSync(f.target), true);
  } finally {
    f.cleanup();
  }
});

test("sessions: a session whose last hook event is Notification, with nothing written since, is waiting on you", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    const proj = path.join(home, "claude", "work", "config", "projects", "-w-app");
    fs.mkdirSync(proj, { recursive: true });
    const id = (n: number) => `${n}${n}${n}${n}${n}${n}${n}${n}-${n}${n}${n}${n}-4${n}${n}${n}-8${n}${n}${n}-${String(n).repeat(12)}`;
    const t0 = Date.now() - 10 * 60_000;
    for (const n of [1, 2, 3]) {
      const f = path.join(proj, `${id(n)}.jsonl`);
      fs.writeFileSync(f, JSON.stringify({ type: "user", cwd: "/w/app" }) + "\n");
      fs.utimesSync(f, t0 / 1000, t0 / 1000);
    }
    const ev = (n: number, event: string, at: number) => JSON.stringify({ event, sessionId: id(n), at: new Date(at).toISOString() });
    fs.mkdirSync(path.join(home, "events"), { recursive: true });
    fs.writeFileSync(
      path.join(home, "events", "claude-work.jsonl"),
      [ev(1, "Stop", t0 - 1000), ev(1, "Notification", t0 + 1000), ev(2, "Notification", t0 - 60_000), ev(3, "Notification", t0 + 1000), ev(3, "Stop", t0 + 2000)].join("\n") + "\n",
    );
    // Session 2 wrote after its notification: the prompt was answered.
    fs.utimesSync(path.join(proj, `${id(2)}.jsonl`), t0 / 1000, t0 / 1000);
    const rows = JSON.parse(run(home, ["sessions", "--json"])) as { sessionId: string; waiting?: boolean }[];
    const waiting = Object.fromEntries(rows.map((r) => [r.sessionId[0], r.waiting === true]));
    assert.deepEqual(waiting, { "1": true, "2": false, "3": false });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("notify: an identical notice is collapsed, unless --repeat says each one is its own moment", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const say = (...extra: string[]) => run(home, ["notify", "--kind", "warning", "--title", "x is waiting for you", "--message", "same", ...extra]);
    say();
    say();
    assert.equal((JSON.parse(run(home, ["notifications", "--json"])) as unknown[]).length, 1);
    say("--repeat");
    assert.equal((JSON.parse(run(home, ["notifications", "--json"])) as unknown[]).length, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("browsers --json lists installed browsers as {id, name, isolatable}", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    const list = JSON.parse(run(home, ["browsers", "--json"]));
    assert.ok(Array.isArray(list));
    for (const b of list) assert.deepEqual(Object.keys(b).sort(), ["id", "isolatable", "name"]);
    if (process.platform === "darwin") assert.ok(list.some((b: { id: string; isolatable: boolean }) => b.id === "safari" && b.isolatable === false));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("dir: a folder bound to a pool that no longer exists is refused with exit 86, never started elsewhere", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-pool-gone-"));
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-pool-folder-")));
  try {
    seed(home, "claude", "personal");
    run(home, ["use", "personal"]);
    fs.writeFileSync(path.join(home, "mappings.json"), JSON.stringify({ schema: 2, mappings: { [folder]: { claude: "pool:gone" } } }));
    const r = spawnSync("node", [CLI, "dir", "--guard"], { cwd: folder, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.equal(r.status, 86, "the wrapper blocks on exactly this code");
    assert.equal(r.stdout.trim(), "", "no config dir — the active personal account must not be used");
    assert.match(r.stderr, /pool gone no longer exists/);
    const j = spawnSync("node", [CLI, "dir", "--json"], { cwd: folder, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.equal(j.status, 86);
    assert.match(JSON.parse(j.stdout).blocked, /pool gone no longer exists/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("import: a seeded import is marked as sharing the default login, and doctor names it with the way out", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-shared-"));
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "asw-shared-home-"));
  try {
    fs.mkdirSync(path.join(fakeHome, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, ".codex", "auth.json"), JSON.stringify({ OPENAI_API_KEY: null, tokens: { id_token: "x", access_token: "y", refresh_token: "z" } }));
    // Windows reads the home dir from USERPROFILE, not HOME.
    const env = { ...process.env, AGENT_SWITCH_HOME: home, HOME: fakeHome, USERPROFILE: fakeHome, CODEX_HOME: "" };
    execFileSync("node", [CLI, "import", "--provider", "codex", "imp"], { env, encoding: "utf8" });
    assert.ok(fs.existsSync(path.join(home, "codex", "imp", "shares-default-login")), "seeded import is marked");
    const doc = JSON.parse(spawnSync("node", [CLI, "doctor", "--json"], { env, encoding: "utf8" }).stdout);
    const c = doc.checks.find((x: { id: string }) => x.id === "shared-login");
    assert.equal(c.status, "warn");
    assert.match(c.detail, /codex\/imp/);
    assert.equal(c.fix, "agent-nexus login imp --provider codex");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test("dir: a folder bound to a disabled account is refused with exit 86, never started on another one", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-bound-off-"));
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-bound-folder-")));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "personal");
    run(home, ["use", "personal"]);
    fs.writeFileSync(path.join(home, "mappings.json"), JSON.stringify({ schema: 2, mappings: { [folder]: { claude: "work" } } }));
    run(home, ["disable", "work"]);
    const r = spawnSync("node", [CLI, "dir", "--guard"], { cwd: folder, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.equal(r.status, 86);
    assert.equal(r.stdout.trim(), "", "personal must not be used for a folder bound to work");
    assert.match(r.stderr, /claude\/work is disabled/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("dir --json: every active account is balanced, whatever its plan — a team seat with the most room is picked", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-plan-dir-"));
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-plan-cwd-")));
  try {
    const now = Date.now();
    for (const [name, util, plan] of [["mine", 60, "pro"], ["seat", 0, "team"], ["bare", 30, null]] as const) {
      const cfg = path.join(home, "claude", name, "config");
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${name}@example.com` } }));
      if (plan) onPlan(home, name, plan);
      else fs.writeFileSync(path.join(cfg, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "t" } }));
      fs.writeFileSync(
        path.join(home, "claude", name, "usage-latest.json"),
        JSON.stringify({ windows: [{ key: "seven_day", label: "7d", utilization: util, resetsAt: new Date(now + 5 * 3600e3).toISOString() }], routines: null, capturedAt: new Date(now - 60e3).toISOString() }),
      );
    }
    const j = JSON.parse(spawnSync("node", [CLI, "dir", "--json"], { cwd, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" }).stdout);
    assert.equal(j.profile, "claude/seat", j.why.join("\n"));
    assert.ok(!j.why.some((w: string) => /plan/i.test(w)), j.why.join("\n"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("dir --exclude: excluding an account also excludes every profile signed into that same account", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-excl-dir-"));
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-excl-cwd-")));
  try {
    const now = Date.now();
    for (const [name, util, email] of [["a", 10, "one"], ["twin", 0, "one"], ["b", 40, "two"]] as const) {
      const cfg = path.join(home, "claude", name, "config");
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${email}@example.com`, organizationUuid: `org-${email}` } }));
      onPlan(home, name);
      fs.writeFileSync(
        path.join(home, "claude", name, "usage-latest.json"),
        JSON.stringify({ windows: [{ key: "seven_day", label: "7d", utilization: util, resetsAt: new Date(now + 5 * 3600e3).toISOString() }], routines: null, capturedAt: new Date(now - 60e3).toISOString() }),
      );
    }
    const j = JSON.parse(spawnSync("node", [CLI, "dir", "--json", "--exclude", "a"], { cwd, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" }).stdout);
    assert.equal(j.profile, "claude/b", j.why.join("\n"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("dir: balances on the app's latest usage read without the background service", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-latest-dir-"));
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-latest-cwd-")));
  try {
    const now = Date.now();
    const reset = new Date(now + 3 * 3600e3).toISOString();
    for (const [name, util] of [["full", 90], ["roomy", 10]] as const) {
      const cfg = path.join(home, "claude", name, "config");
      fs.mkdirSync(cfg, { recursive: true });
      fs.writeFileSync(path.join(cfg, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: `${name}@example.com` } }));
      onPlan(home, name);
      fs.writeFileSync(
        path.join(home, "claude", name, "usage-latest.json"),
        JSON.stringify({ windows: [{ key: "five_hour", label: "5h", utilization: util, resetsAt: reset }], routines: null, capturedAt: new Date(now - 2 * 60e3).toISOString() }),
      );
    }
    run(home, ["use", "full"]);
    const r = spawnSync("node", [CLI, "dir", "--json"], { cwd, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    const j = JSON.parse(r.stdout);
    assert.equal(j.profile, "claude/roomy", j.why.join("\n"));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("mark-shared: marking a profile by hand makes balancing skip it, --off clears it", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-mark-"));
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "asw-mark-cwd-")));
  try {
    seed(home, "claude", "work");
    run(home, ["mark-shared", "work"]);
    assert.ok(fs.existsSync(path.join(home, "claude", "work", "shares-default-login")));
    const j = JSON.parse(spawnSync("node", [CLI, "dir", "--json"], { cwd, env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" }).stdout);
    assert.ok(j.why.includes("Skipped claude/work: shares its login with the default install"), j.why.join("\n"));
    run(home, ["mark-shared", "work", "--off"]);
    assert.equal(fs.existsSync(path.join(home, "claude", "work", "shares-default-login")), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

// D3 "switch when this turn ends": arm, list, cancel — and refuse without registry state.
test("`rebind --when-idle` arms, `sessions --json` shows it, `rebind --cancel` drops it; a cwd-only session is refused", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    seed(home, "claude", "work");
    seed(home, "claude", "side");
    const cfg = path.join(home, "claude", "work", "config");
    fs.mkdirSync(path.join(cfg, "sessions"), { recursive: true });
    fs.mkdirSync(path.join(cfg, "projects", "-tmp-proj"), { recursive: true });
    fs.writeFileSync(path.join(cfg, "projects", "-tmp-proj", "s-1.jsonl"), "");
    const reg = path.join(cfg, "sessions", `${process.pid}.json`);

    fs.writeFileSync(reg, "{}");
    const refused = spawnSync("node", [CLI, "rebind", "side", "--when-idle", "--profile", "work"], { env: { ...process.env, AGENT_SWITCH_HOME: home }, encoding: "utf8" });
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /cannot arm: .*liveSource "cwd"/);

    fs.writeFileSync(reg, JSON.stringify({ sessionId: "s-1", status: "busy" }));
    assert.match(run(home, ["rebind", "side", "--when-idle", "--profile", "work"]), /Armed: "work" switches to "side"/);
    const rows = JSON.parse(run(home, ["sessions", "work", "--json"]));
    const row = rows.find((r: { sessionId: string }) => r.sessionId === "s-1");
    assert.equal(row.armed.target, "side");
    assert.equal(Date.parse(row.armed.expiresAt) - Date.parse(row.armed.createdAt), 30 * 60_000);
    assert.match(run(home, ["sessions", "work"]), /\[switches to side when this turn ends\]/);

    assert.match(run(home, ["rebind", "--cancel", "--profile", "work"]), /Cancelled: "work" will not switch to "side"/);
    assert.equal(JSON.parse(run(home, ["sessions", "work", "--json"])).find((r: { sessionId: string }) => r.sessionId === "s-1").armed, null);
    assert.match(run(home, ["rebind", "--cancel"]), /No armed switch to cancel/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("update: a version that is not a semver is refused before npm runs", gate, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "asw-e2e-"));
  try {
    for (const bad of ["latest", "2.12", "2.12.1;echo x", "@event4u/other"]) {
      const r = runRaw(home, ["update", bad]);
      assert.equal(r.status, 1, bad);
      assert.match(r.stderr, /usage: agent-nexus update \[<version>\]/);
      assert.doesNotMatch(r.stdout, /npm/);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { applySharing, syncSharing, removeSharing, settingsSharingRisk, SHARED_ITEMS } from "../src/share.js";

// The share layer links user-level settings from a source into each profile.
// Directories write through the link; files fork on an in-profile write and are
// reconciled by `share sync`. These tests drive that full lifecycle on real
// symlinks. On win32 a file symlink may be refused without Developer Mode — the
// file assertions accept the documented "skipped" degrade there; directory
// (junction) sharing is asserted unconditionally.
const WIN = process.platform === "win32";

function setup(): { root: string; source: string; target: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asw-share-"));
  const source = path.join(root, "source");
  const target = path.join(root, "profile", "config");
  fs.mkdirSync(source, { recursive: true });
  fs.writeFileSync(path.join(source, "settings.json"), '{"theme":"dark"}');
  fs.mkdirSync(path.join(source, "skills"));
  fs.writeFileSync(path.join(source, "skills", "a.md"), "skill");
  return { root, source, target };
}

test("applySharing links shared directories (write-through) and records the manifest", () => {
  const { root, source, target } = setup();
  try {
    const actions = applySharing(source, target, false);
    // Directory link works on every OS (junction on win32).
    assert.equal(fs.lstatSync(path.join(target, "skills")).isSymbolicLink(), true);
    // A write inside the linked dir reaches the source — the payoff invariant.
    fs.writeFileSync(path.join(target, "skills", "b.md"), "new");
    assert.equal(fs.readFileSync(path.join(source, "skills", "b.md"), "utf8"), "new");
    // Manifest records what we created, so unshare/sync never touch user data.
    const manifest = JSON.parse(fs.readFileSync(path.join(target, ".agent-switch-shared.json"), "utf8"));
    assert.ok(manifest.links.includes("skills"));
    if (!WIN) {
      assert.equal(fs.lstatSync(path.join(target, "settings.json")).isSymbolicLink(), true);
      assert.ok(actions.some((a) => a.includes("linked settings.json")));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// `plans/` defaults to `<CLAUDE_CONFIG_DIR>/plans/` in Claude Code (verified
// against claude-code 2.1.215: the plan store resolves via the config-home
// function, same as `projects/`), so plan-mode files are isolated per profile
// unless `share on --history` links them. As a directory it writes through the
// link (no atomic-rename fork) — this asserts that payoff on the new item.
test("share on --history links plans/ as a write-through directory", () => {
  const { root, source, target } = setup();
  try {
    fs.mkdirSync(path.join(source, "plans"));
    fs.writeFileSync(path.join(source, "plans", "existing.md"), "plan");
    const actions = applySharing(source, target, true);

    assert.equal(fs.lstatSync(path.join(target, "plans")).isSymbolicLink(), true);
    assert.ok(actions.some((a) => a.includes("linked plans")));
    // A write inside the linked plans/ dir reaches the source (shared, not forked).
    fs.writeFileSync(path.join(target, "plans", "new.md"), "from-profile");
    assert.equal(fs.readFileSync(path.join(source, "plans", "new.md"), "utf8"), "from-profile");

    const manifest = JSON.parse(fs.readFileSync(path.join(target, ".agent-switch-shared.json"), "utf8"));
    assert.ok(manifest.links.includes("plans"));

    // Without --history, plans/ is NOT linked — it stays profile-isolated.
    const { root: r2, source: s2, target: t2 } = setup();
    try {
      fs.mkdirSync(path.join(s2, "plans"));
      applySharing(s2, t2, false);
      assert.equal(fs.existsSync(path.join(t2, "plans")), false);
    } finally {
      fs.rmSync(r2, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("share sync pushes a forked file back to the source and re-links", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = setup();
  try {
    applySharing(source, target, false);
    // Simulate an in-profile /config write: atomic rename replaces the link
    // with a regular file carrying the profile's edit.
    const forked = path.join(target, "settings.json");
    fs.unlinkSync(forked);
    fs.writeFileSync(forked, '{"theme":"light"}');
    assert.equal(fs.lstatSync(forked).isSymbolicLink(), false); // forked

    const actions = syncSharing(source, target);
    assert.ok(actions.some((a) => a.includes("synced settings.json")));
    // The edit propagated to the source...
    assert.equal(fs.readFileSync(path.join(source, "settings.json"), "utf8"), '{"theme":"light"}');
    // ...and the profile is a link again.
    assert.equal(fs.lstatSync(forked).isSymbolicLink(), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("applySharing reports a forked file instead of clobbering it", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = setup();
  try {
    applySharing(source, target, false);
    const forked = path.join(target, "settings.json");
    fs.unlinkSync(forked);
    fs.writeFileSync(forked, '{"theme":"light"}');
    const actions = applySharing(source, target, false);
    assert.ok(actions.some((a) => a.startsWith("forked settings.json")));
    // The fork is left intact — not silently re-linked.
    assert.equal(fs.readFileSync(forked, "utf8"), '{"theme":"light"}');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("removeSharing removes only agent-switch-managed links, leaving user copies", () => {
  const { root, source, target } = setup();
  try {
    applySharing(source, target, false);
    const removed = removeSharing(target);
    assert.ok(removed.some((a) => a.includes("unlinked skills")));
    assert.equal(fs.existsSync(path.join(target, "skills")), false);
    // The manifest is emptied so a later share off is a clean no-op.
    const manifest = JSON.parse(fs.readFileSync(path.join(target, ".agent-switch-shared.json"), "utf8"));
    assert.deepEqual(manifest.links, []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("applySharing skips a profile's own (non-managed) copy", () => {
  const { root, source, target } = setup();
  try {
    fs.mkdirSync(target, { recursive: true });
    // A pre-existing real directory the user owns — never clobbered.
    fs.mkdirSync(path.join(target, "skills"));
    fs.writeFileSync(path.join(target, "skills", "own.md"), "mine");
    const actions = applySharing(source, target, false);
    assert.ok(actions.some((a) => a.includes("skipped skills")));
    assert.equal(fs.lstatSync(path.join(target, "skills")).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(path.join(target, "skills", "own.md"), "utf8"), "mine");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Guard: `share on` must never link the account-scoped files that carry MCP
// OAuth state / device tokens (`.claude.json` holds mcpServers + auth,
// `.credentials.json` holds OAuth tokens). Sharing them would pool MCP OAuth
// state across profiles — the latent cross-profile leak flagged in the
// claude-swap comparison. They are account-scoped by design; this locks it.
test("share never links the token-/MCP-OAuth-bearing account files", () => {
  assert.ok(!SHARED_ITEMS.includes(".claude.json"), ".claude.json (mcpServers + auth) must never be shared");
  assert.ok(!SHARED_ITEMS.includes(".credentials.json"), ".credentials.json (OAuth tokens) must never be shared");
  // settings.json IS shared as a whole-file symlink — safe today (Claude Code
  // keeps MCP auth in .claude.json/.credentials.json, both excluded above). If a
  // future version writes mcpServers/tokens into settings.json, this shared
  // surface would need a per-key allowlist (tracked in the 1.0.1 roadmap).
  assert.ok(SHARED_ITEMS.includes("settings.json"), "settings.json is the shared surface this guard watches");
});

// Phase 3 (usage-reliability roadmap): the per-key content guard. A settings.json
// that carries mcpServers / token keys is NOT linked into profiles (would pool
// MCP OAuth state across the whole-file symlink), while a clean one still links.
test("settingsSharingRisk flags mcpServers / token keys, passes clean settings", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "asw-srisk-"));
  try {
    const clean = path.join(root, "clean.json");
    const withMcp = path.join(root, "mcp.json");
    const withTok = path.join(root, "tok.json");
    fs.writeFileSync(clean, JSON.stringify({ theme: "dark", editorMode: "vim" }));
    fs.writeFileSync(withMcp, JSON.stringify({ theme: "dark", mcpServers: { x: { url: "…" } } }));
    fs.writeFileSync(withTok, JSON.stringify({ oauthToken: "secret" }));
    assert.equal(settingsSharingRisk(clean), null);
    assert.match(settingsSharingRisk(withMcp) ?? "", /mcpServers/);
    assert.match(settingsSharingRisk(withTok) ?? "", /oauthToken/);
    // Malformed JSON is not blocked (guard targets known keys, not validity).
    fs.writeFileSync(clean, "{not json");
    assert.equal(settingsSharingRisk(clean), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("applySharing skips a settings.json that carries mcpServers, links a clean one", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = setup();
  try {
    // Clean settings from setup() links normally.
    let actions = applySharing(source, target, false);
    assert.ok(actions.some((a) => a.includes("linked settings.json")));
    removeSharing(target);
    // Now the source settings.json gains an mcpServers block → must be skipped.
    fs.writeFileSync(path.join(source, "settings.json"), JSON.stringify({ theme: "dark", mcpServers: { s: {} } }));
    actions = applySharing(source, target, false);
    assert.ok(actions.some((a) => a.startsWith("skipped settings.json:") && a.includes("mcpServers")));
    // It was NOT linked — the profile has no settings.json symlink.
    assert.equal(fs.existsSync(path.join(target, "settings.json")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// Prompt history (`history.jsonl`, what ↑ and Ctrl+R search) is shared by a
// plain `share on`: it carries no account state, and without it every account
// starts with an empty prompt history. A profile that already has its own file
// is MERGED into the shared one (chronological, de-duplicated) instead of being
// skipped, and its original is kept as a backup.
const line = (ts: number, text: string, sid = "s") => JSON.stringify({ display: text, pastedContents: {}, timestamp: ts, project: "/p", sessionId: sid });

test("share on merges a profile's own prompt history into the shared one and links it", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = setup();
  try {
    fs.writeFileSync(path.join(source, "history.jsonl"), [line(1, "a"), line(3, "c")].join("\n") + "\n");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "history.jsonl"), [line(2, "b"), line(3, "c")].join("\n") + "\n");
    const actions = applySharing(source, target, false);
    assert.ok(actions.some((a) => a.includes("merged 1 prompt") && a.includes("history.jsonl")), actions.join("; "));
    assert.equal(fs.lstatSync(path.join(target, "history.jsonl")).isSymbolicLink(), true);
    const merged = fs.readFileSync(path.join(source, "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).display);
    assert.deepEqual(merged, ["a", "b", "c"]);
    const backups = fs.readdirSync(target).filter((f) => f.startsWith("history.jsonl.pre-share"));
    assert.equal(backups.length, 1);
    // An append through the link (how Claude Code writes it) reaches the source.
    fs.appendFileSync(path.join(target, "history.jsonl"), line(4, "d") + "\n");
    assert.ok(fs.readFileSync(path.join(source, "history.jsonl"), "utf8").includes('"d"'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("share on creates the shared prompt history when the source has none yet", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = setup();
  try {
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "history.jsonl"), line(5, "only") + "\n");
    applySharing(source, target, false);
    assert.equal(fs.lstatSync(path.join(target, "history.jsonl")).isSymbolicLink(), true);
    assert.ok(fs.readFileSync(path.join(source, "history.jsonl"), "utf8").includes('"only"'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("share sync merges a forked prompt history instead of overwriting the shared one", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = setup();
  try {
    fs.writeFileSync(path.join(source, "history.jsonl"), line(1, "a") + "\n");
    applySharing(source, target, false);
    // Something replaced the link with a regular file holding only its own lines.
    fs.unlinkSync(path.join(target, "history.jsonl"));
    fs.writeFileSync(path.join(target, "history.jsonl"), line(2, "b") + "\n");
    fs.appendFileSync(path.join(source, "history.jsonl"), line(3, "c") + "\n");
    syncSharing(source, target);
    const merged = fs.readFileSync(path.join(source, "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).display);
    assert.deepEqual(merged, ["a", "b", "c"]);
    assert.equal(fs.lstatSync(path.join(target, "history.jsonl")).isSymbolicLink(), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("share off leaves each profile a copy of the shared prompt history", { skip: WIN ? "file symlinks gated on win32" : false }, () => {
  const { root, source, target } = setup();
  try {
    fs.writeFileSync(path.join(source, "history.jsonl"), line(1, "a") + "\n");
    applySharing(source, target, false);
    removeSharing(target);
    const st = fs.lstatSync(path.join(target, "history.jsonl"));
    assert.equal(st.isSymbolicLink(), false);
    assert.ok(fs.readFileSync(path.join(target, "history.jsonl"), "utf8").includes('"a"'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("prompt history is never part of a config export", () => {
  assert.ok(!SHARED_ITEMS.includes("history.jsonl"));
});

test("applySharing and syncSharing put back what a stopped rename left aside in the profile, and keep it when the name is taken", () => {
  const { root, source, target } = setup();
  try {
    applySharing(source, target, false);
    const aside = (n: string) => path.join(target, `.${n}.${process.pid}-0123456789abcdef.aside`);
    // An adopted log on its way to its backup name: the name is free again, so it goes back.
    fs.writeFileSync(aside("notes.jsonl"), "old\n");
    assert.ok(syncSharing(source, target).includes("restored notes.jsonl (a stopped rename had left it aside)"));
    assert.equal(fs.readFileSync(path.join(target, "notes.jsonl"), "utf8"), "old\n");
    // The prompt history's name is the shared link by now: the aside stays and is named, the link untouched.
    // (win32 links no prompt history when the source has none.)
    if (WIN) return;
    fs.writeFileSync(aside("history.jsonl"), "older\n");
    const before = fs.lstatSync(path.join(target, "history.jsonl"));
    const actions = applySharing(source, target, false);
    assert.ok(actions.some((a) => a.startsWith(`kept ${path.basename(aside("history.jsonl"))}`)), actions.join("; "));
    assert.equal(fs.lstatSync(path.join(target, "history.jsonl")).ino, before.ino, "never overwritten");
    assert.equal(fs.readFileSync(aside("history.jsonl"), "utf8"), "older\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

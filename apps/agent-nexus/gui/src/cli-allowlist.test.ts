// Every CLI call the GUI makes, in each branch its builders have, matches a
// shape in src-tauri/cli-allowlist.json for the window that makes it, and every
// shape there has a call that needs it. src-tauri/src/cli.rs enforces the same
// file; both matchers answer the cases in cli-allowlist.cases.json alike.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import casesJson from "../src-tauri/cli-allowlist.cases.json?raw";
import { allowlist as list, shapeFor } from "./cli-allowlist-match.js";

interface Call {
  window: string;
  program: string;
  args: string[];
  spawn: boolean;
  cwd?: string;
}

const { calls, current, create } = vi.hoisted(() => {
  const calls: Call[] = [];
  const current = { window: "main", stdout: "{}" };
  const create = (program: string, args: readonly string[], options?: { cwd?: string }) => {
    const record = (spawn: boolean) => calls.push({ window: current.window, program, args: [...args], spawn, ...(options?.cwd ? { cwd: options.cwd } : {}) });
    const stream = { on: () => stream };
    const cmd = {
      stdout: stream,
      stderr: stream,
      on: (event: string, cb: (e: { code: number }) => void) => {
        if (event === "close") setTimeout(() => cb({ code: 0 }), 0);
        return cmd;
      },
      execute: async () => (record(false), { code: 0, signal: null, stdout: current.stdout, stderr: "" }),
      spawn: async () => (record(true), { id: 1, write: async () => {}, kill: async () => {} }),
    };
    return cmd;
  };
  return { calls, current, create };
});

vi.mock("./cli-command.js", () => ({ Command: { create } }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null), Channel: class {} }));
vi.mock("@tauri-apps/api/event", () => ({ emitTo: vi.fn(async () => {}), emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({ getCurrentWebviewWindow: () => ({ label: current.window }) }));
vi.mock("@tauri-apps/plugin-autostart", () => ({ enable: vi.fn(async () => {}), disable: vi.fn(async () => {}), isEnabled: vi.fn(async () => false) }));

import * as ipc from "./ipc.js";
import { realDeps as debugLogDeps } from "./debug-log.js";
import { ENV_FLAGS, MODES, MODELS, RULE_GROUPS, validRule } from "./claude-settings.js";

const KEY = "claude/work/0b6f1c2e-1111-4222-8333-944455556666";
const CODEX_KEY = "codex/home/019a-77aa";

/** Every CLI call in the main window, each optional part both ways. */
const MAIN: (() => unknown)[] = [
  () => ipc.listNeeds(),
  () => ipc.engineStatus(),
  () => ipc.engineRestart(),
  () => ipc.watchEngineNotices(() => {}, () => {}),
  () => ipc.watchEngineNotices(() => {}, () => {}, ["runs"]),
  () => ipc.hostList(),
  () => ipc.prStatus(),
  () => ipc.agentsList(),
  () => ipc.remoteStatus(),
  () => ipc.setRemoteControl("work", true),
  () => ipc.setRemoteControl("work", false),
  () => ipc.getTerminalSync(),
  () => ipc.setTerminalSync(true),
  () => ipc.setTerminalSync(false),
  () => ipc.setRemoteSsh(true),
  () => ipc.setClipDrafts(true),
  () => ipc.setClipDrafts(false),
  () => ipc.removeRemoteDoor("siri"),
  () => ipc.setRemoteDoorTitles("home-assistant", true),
  () => ipc.setRemoteDoorTitles("siri", false),
  () => ipc.setRemoteStartProject("p-0123abcd", true),
  () => ipc.setRemoteStartProject("p-0123abcd", false),
  () => ipc.setRemoteStartSwitch("production", true),
  () => ipc.setRemoteStartSwitch("unknown", false),
  () => ipc.setRemoteStartSwitch("elevated", true),
  () => ipc.clearRemoteNotes(),
  () => ipc.clipSettings(),
  () => ipc.setClipSetting("on", "true"),
  () => ipc.setClipSetting("ignoreApps", ""),
  () => ipc.setClipSetting("limits.textBytes", "524288"),
  () => ipc.clipMarks(7),
  () => ipc.saveClipMarks(7, { marks: [], crop: null }),
  () => ipc.clipDevices(),
  () => ipc.setClipDevice("add", "me@laptop.local"),
  () => ipc.setClipDevice("rm", "build-01"),
  () => ipc.showClipDevice("me@laptop.local"),
  () => ipc.showClipDevice("fe80::1", 200),
  () => ipc.syncClipDevice("me@laptop.local"),
  () => ipc.setAgentEnabled("gemini", false),
  () => ipc.openTargetsGlobal(),
  () => ipc.setOpenDefault("vscode"),
  () => ipc.setOpenDefault("cursor", "/Users/me/repo a"),
  () => ipc.setOpenTerminal("ghostty"),
  () => ipc.claudeSettings(),
  // What the Claude settings screen sends (redesign/screens/settings/claude.tsx).
  () => ipc.setClaudeSetting(["model"], "opus"),
  () => ipc.setClaudeSetting(["model"], "claude-opus-4-1[1m]"),
  () => ipc.setClaudeSetting(["model"], undefined),
  () => ipc.setClaudeSetting(["permissions", "defaultMode"], "plan"),
  () => ipc.setClaudeSetting(["permissions", "defaultMode"], undefined),
  ...ENV_FLAGS.flatMap((f) => [() => ipc.setClaudeSetting(["env", f.name], "1"), () => ipc.setClaudeSetting(["env", f.name], undefined)]),
  () => ipc.setClaudeSetting(["enabledPlugins", "github@claude-plugins-official"], true),
  () => ipc.setClaudeSetting(["enabledPlugins", "x@y.z"], false),
  () => ipc.setClaudeRules("allow", ["Bash(npm test:*)"], true),
  () => ipc.setClaudeRules("allow", ["Read(./.env)", "WebFetch"], false),
  () => ipc.setClaudeRules("allow", [], true),
  () => ipc.syncClaudeSettings(),
  () => ipc.followStatus(),
  () => ipc.followSyncNow(),
  () => ipc.setFollowConfirm(true),
  () => ipc.followApprove(),
  () => ipc.openSessionIn(KEY),
  () => ipc.openSessionIn(KEY, "vscode"),
  () => ipc.hostAttachInTerminal(KEY),
  () => ipc.focusSessionTerminal(KEY),
  () => ipc.sessionTerminal(KEY),
  () => ipc.hostAdopt(KEY, { stopSource: false, force: false }),
  () => ipc.hostAdopt(KEY, { stopSource: true, force: true }),
  () => ipc.libraryList(),
  () => ipc.setLibraryFlag(KEY, "pin", true),
  () => ipc.setLibraryFlag(KEY, "archive", false),
  () => ipc.dismissLaunch("lnch-1234"),
  () => ipc.vaultRestore(KEY),
  () => ipc.resumePreflight(KEY),
  () => ipc.resumePreflight(KEY, "fork"),
  () => ipc.resumePreflight(KEY, "account", "home"),
  () => ipc.sessionTimeline(KEY),
  () => ipc.sessionTimeline(KEY, { limit: 80, before: 400, from: 0 }),
  () => ipc.sessionTimeline(KEY, { before: 12 }),
  () => ipc.sessionTimeline(KEY, { ifRev: "33395-1796612345123456789" }),
  () => ipc.sessionTimeline(KEY, { from: 40, ifRev: "33395-1796612345123456789" }),
  () => ipc.timelineImage(KEY, "msg_01", 0),
  () => ipc.carryPlan(KEY),
  () => ipc.carryPrepare(KEY, "handoff"),
  () => ipc.carryPrepare(KEY, "note"),
  () => ipc.carryPrepare(KEY, "none"),
  () => ipc.pinMessage(KEY, "msg_01", true),
  () => ipc.pinMessage(KEY, "msg_01", false),
  () => ipc.listPins(KEY),
  () => ipc.subagentTimeline(KEY, "agent-a1"),
  () => ipc.sessionBoard(KEY, false),
  () => ipc.sessionBoard(KEY, true),
  () => ipc.councilSay(KEY, "run-1", { type: "say", text: "Look at the tests first.\nThen the docs." }),
  () => ipc.councilSay(KEY, "run-1", { type: "pause" }),
  () => ipc.councilSay(KEY, "run-1", { type: "resume" }),
  () => ipc.councilSay(KEY, "run-1", { type: "stop" }),
  () => ipc.councilHistory(KEY, "run-1"),
  () => ipc.deliberationGet(),
  () => ipc.deliberationGet(KEY),
  () => ipc.deliberationSet("offer"),
  () => ipc.deliberationSet("inherit", KEY),
  () => ipc.arenaRename(KEY, "run-1", "name", "Faster parser"),
  () => ipc.arenaRename(KEY, "run-1", "decision", ""),
  () => ipc.bracketLineOutput(KEY, "run-1", "line-2"),
  () => ipc.openBridge({ key: KEY, mode: "inherit" }, () => {}, () => {}),
  () => ipc.openBridge({ key: CODEX_KEY, mode: "plan", model: "gpt-5.1" }, () => {}, () => {}),
  () => ipc.openBridge({ new: { profile: "work", provider: "claude", cwd: "/Users/me/a b" }, mode: "default" }, () => {}, () => {}),
  () => ipc.openBridge({ new: { profile: "work", provider: "codex", cwd: "/x" }, mode: "auto", model: "o3" }, () => {}, () => {}),
  () => ipc.openBridge({ new: { profile: "work", provider: "claude", cwd: "/x", worktree: true, base: "here", name: "chat-x" }, mode: "inherit" }, () => {}, () => {}),
  () => ipc.openBridge({ new: { profile: "work", provider: "claude", cwd: "/x", worktree: true }, mode: "inherit" }, () => {}, () => {}),
  () => ipc.openBridge({ new: { profile: "work", provider: "codex", cwd: "/x", worktree: false }, mode: "default" }, () => {}, () => {}),
  () => ipc.sessionFiles(KEY, "src/ma"),
  () => ipc.sessionFiles(KEY, ""),
  () => ipc.sessionReview(KEY, "uncommitted"),
  () => ipc.sessionReview(KEY, "turn", "fp-1"),
  () => ipc.reviewAct(KEY, "stage", "src/a b.ts"),
  () => ipc.reviewAct(KEY, "unstage", "src/a.ts", "h-1"),
  () => ipc.reviewAct(KEY, "discard", "src/a.ts", undefined, "fh-1"),
  () => ipc.reviewUndo(KEY),
  () => ipc.mcpList(),
  () => ipc.setDebugLogFile(true),
  () => ipc.revealDebugLog(),
  () => ipc.mcpOpen("claude/work"),
  () => ipc.viewSwitch(KEY, "chat"),
  () => ipc.viewSwitch(KEY, "terminal"),
  () => ipc.reviewCommit(KEY, "Fix the parser\n\nLonger body."),
  () => ipc.renameSession(KEY, "Parser work"),
  () => ipc.setAutoKeep(true),
  () => ipc.sessionChanges(KEY),
  () => ipc.changesOp(KEY, { op: "rollback", files: ["src/a.ts", "docs/b c.md"] }),
  () => ipc.changesOp(KEY, { op: "shelve", files: ["src/a.ts"], message: "wip" }),
  () => ipc.changesOp(KEY, { op: "stash", files: ["src/a.ts"], message: "" }),
  () => ipc.changesOp(KEY, { op: "snapshot", message: "before refactor" }),
  () => ipc.changesOp(KEY, { op: "snapshot", message: "" }),
  () => ipc.changesOp(KEY, { op: "stash-apply", ref: "stash@{0}" }),
  () => ipc.changesOp(KEY, { op: "stash-pop", ref: "stash@{1}" }),
  () => ipc.changesOp(KEY, { op: "stash-drop", ref: "stash@{2}" }),
  () => ipc.changesOp(KEY, { op: "unshelve", id: "shelf-1" }),
  () => ipc.changesOp(KEY, { op: "shelf-drop", id: "shelf-1" }),
  // A session reaching several checkouts: every read and op names its checkout (road-to-projects-that-know-their-repositories 4.2).
  () => ipc.sessionChanges(KEY, "/Users/me/p/api"),
  () => ipc.changesOp(KEY, { op: "rollback", files: ["src/a.ts"] }, "/Users/me/p/api"),
  () => ipc.changesOp(KEY, { op: "shelve", files: ["src/a.ts"], message: "wip" }, "/Users/me/p/api"),
  () => ipc.changesOp(KEY, { op: "snapshot", message: "" }, "/Users/me/p/api"),
  () => ipc.changesOp(KEY, { op: "stash-drop", ref: "stash@{2}" }, "C:\\Users\\me\\p\\api"),
  () => ipc.sessionReview(KEY, "uncommitted", undefined, "/Users/me/p/api"),
  () => ipc.sessionReview(KEY, "turn", "fp-1", "/Users/me/p/api"),
  () => ipc.reviewAct(KEY, "unstage", "src/a.ts", "h-1", undefined, "/Users/me/p/api"),
  () => ipc.reviewAct(KEY, "discard", "src/a.ts", undefined, "fh-1", "/Users/me/p/api"),
  () => ipc.reviewUndo(KEY, "/Users/me/p/api"),
  () => ipc.reviewCommit(KEY, "Fix it", "/Users/me/p/api"),
  () => ipc.shipPlan(KEY, "/Users/me/p/api"),
  () =>
    ipc.ship(KEY, { branch: "worktree-fix", head: "abc123", remote: "origin", ref: "refs/heads/worktree-fix", pushUrl: "https://github.com/o/r.git", repo: "o/r", content: "0123456789abcdef", base: "main", stages: "commit,push,pr", message: "", title: "t", body: "", effects: "" }, "/Users/me/p/api"),
  () => ipc.hostStart("claude", "/Users/me/a b"),
  () => ipc.hostStart("codex", "/x", "work", { model: "gpt-5.1", effort: "high", worktree: true }),
  () => ipc.hostStart("claude", "/x", "work", { model: "sonnet", effort: "high", advisor: "opus" }),
  () => ipc.startInTerminal("claude", "/x", "work", { effort: "high", advisor: "opus", worktree: true }),
  () => ipc.setProjectDefault("p-1a2b3c4d", 4, { tool: "claude", model: "sonnet", effort: "high", advisor: "opus" }),
  () => ipc.startInTerminal("claude", "/x"),
  () => ipc.startInTerminal("claude", "/x", "work", { model: "opus", worktree: true }),
  () => ipc.hostStart("claude", "/x", undefined, { noWorktree: true }),
  () => ipc.startInTerminal("claude", "/x", "work", { noWorktree: true }),
  () => ipc.hostEnd(KEY),
  () => ipc.hostInterrupt(KEY),
  () => ipc.hostRespawn(KEY, { model: "sonnet" }),
  () => ipc.hostRespawn(KEY, { effort: "low" }),
  () => ipc.cleanupMerged(),
  () => ipc.cleanupMerged([KEY, CODEX_KEY]),
  () => ipc.prCreatePlan(KEY),
  () => ipc.prCreatePlan(KEY, "main"),
  () =>
    ipc.prCreate(KEY, { base: "main", title: "Fix: the parser", branch: "fix/parser", head: "abc123", remote: "origin", ref: "refs/heads/fix/parser", pushUrl: "git@github.com:o/r.git", repo: "o/r" }),
  () => ipc.shipPlan(KEY),
  () =>
    ipc.ship(KEY, { branch: "worktree-fix", head: "abc123", remote: "origin", ref: "refs/heads/worktree-fix", pushUrl: "https://github.com/o/r.git", repo: "o/r", content: "0123456789abcdef", base: "main", stages: "commit,push,pr", message: "Fix the login", title: "Fix the login", body: "", effects: "" }),
  () =>
    ipc.ship(KEY, { branch: "worktree-fix", head: "abc123", remote: "origin", ref: "refs/heads/worktree-fix", pushUrl: "https://github.com/o/r.git", repo: "o/r", content: "0123456789abcdef", base: "main", stages: "commit,push,pr", message: "", title: "", body: "Why it changed", effects: "" }),
  () =>
    ipc.ship(KEY, { branch: "worktree-fix", head: "abc123", remote: "origin", ref: "refs/heads/worktree-fix", pushUrl: "https://github.com/o/r.git", repo: "o/r", content: "0123456789abcdef", base: "main", stages: "commit,push,pr", message: "Drop it", title: "Drop it", body: "", effects: "fedcba9876543210" }),
  // Ship over several repositories (projects 4.3): the list in either platform's separator, with and without a message.
  () => ipc.shipSetPlan(KEY, ["/Users/me/p/app", "/Users/me/p/api"], { platform: "other" }),
  () => ipc.shipSetPlan(KEY, ["C:\\p\\app", "C:\\p\\api"], { message: "Fix the login", platform: "windows" }),
  () => ipc.shipSet(KEY, ["/Users/me/p/app", "/Users/me/p/api"], "0123456789abcdef", { message: "Fix the login", platform: "other" }),
  () => ipc.shipSet(KEY, ["/Users/me/p/app"], "0123456789abcdef", { platform: "other" }),
  () => ipc.needsLater("need-1"),
  () => ipc.needsAnswer(KEY, "appr-1", "allow"),
  () => ipc.needsAnswer(KEY, "appr-1", "deny"),
  () => ipc.needsDecide("0123456789abcdef", "accept"),
  () => ipc.needsDecide("0123456789abcdef", "decline"),
  () => ipc.needsShot("0123456789abcdef", "answered"),
  () => ipc.needsShot("0123456789abcdef", "dismiss"),
  () => ipc.spaceStatus(),
  () => ipc.spaceList(),
  () => ipc.spaceShow("mj3k2p1qa-4f09c2"),
  () => ipc.spaceAct("mj3k2p1qa-4f09c2", "done"),
  () => ipc.spaceAct("mj3k2p1qa-4f09c2", "drop"),
  () => ipc.spaceHand("mj3k2p1qa-4f09c2", "/Users/me/p/app", "note"),
  () => ipc.spaceHand("mj3k2p1qa-4f09c2", "/Users/me/p/app", "todo", { ifHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef" }),
  () => ipc.spaceAdd({ kind: "note", title: "An idea", body: "text" }),
  () => ipc.spaceAdd({ kind: "todo", title: "Call back", body: "", taint: "session" }),
  () => ipc.listOwnerQuestions(),
  () => ipc.openOwnerQuestion("/Users/me/p/app", "OQ-54"),
  () => ipc.openOwnerQuestion("/Users/me/p/app", "OQ-54", 2),
  () => ipc.needsSeen(),
  () => ipc.reportVisibility(true),
  () => ipc.reportVisibility(false),
  () => ipc.agentConfigVersion(),
  () => ipc.shareStatus(),
  () => ipc.shareOn(),
  () => ipc.shareOff(),
  () => ipc.shareSync("work"),
  () => ipc.toolingStatus(),
  () => ipc.runToolingAction("install", "claude"),
  () => ipc.runToolingAction("upgrade", "agent-config"),
  () => ipc.listProfiles(),
  () => ipc.activeStatus("codex"),
  () => ipc.switchProfile("claude", "work"),
  () => ipc.rebindTo("work", "home"),
  () => ipc.armRebind("work", "home", "0b6f1c2e-1111"),
  () => ipc.cancelArm("home"),
  () => ipc.deactivateProfile("codex"),
  () => ipc.installSessionHooks(),
  () => ipc.uninstallSessionHooks(),
  () => ipc.removeProfile("claude", "old"),
  () => ipc.renameProfile("claude", "old", "new"),
  () => ipc.listBrowsers(),
  () => ipc.openWeb("work"),
  () => ipc.storedUsage(),
  () => ipc.profileUsage("claude", "work"),
  () => ipc.usageHistory(),
  () => ipc.setProfileLabel("claude", "work", "Work"),
  () => ipc.setProfileLabel("claude", "work", null),
  () => ipc.activateCli(),
  () => ipc.activateCli({ auto: true }),
  () => ipc.installShellIntegration(),
  () => ipc.setProfileDisabled("claude", "work", true),
  () => ipc.setProfileDisabled("claude", "work", false),
  () => ipc.setAgentConfigRoot("work", true),
  () => ipc.setAgentConfigRoot("work", false),
  () => ipc.setProfileColor("claude", "work", "#ff8800"),
  () => ipc.setProfileColor("claude", "work", null),
  () => ipc.getAutoSwitch(),
  () => ipc.setAutoSwitch("claude", true),
  () => ipc.setAutoSwitch("codex", false, 90, "all"),
  () => ipc.continueSession(KEY),
  () => ipc.continueSession(KEY, "Go on with the tests."),
  () => ipc.voiceSend(KEY, "Erst die Tests"),
  () => ipc.voiceSend(KEY, "-dash first, then the build"),
  () => ipc.voiceStart({ project: "Billing API", prompt: "fix the failing test" }),
  () => ipc.voiceStart({ project: "billing api", agent: "codex", prompt: "--fix it", confirm: "vs1.miz3k0a8.0123456789abcdef.0123456789abcdef0123456789abcdef" }),
  () => ipc.voiceSettings(),
  () => ipc.setVoiceSetting("approvals", "key-held"),
  () => ipc.setVoiceSetting("approvals", "allowed"),
  () => ipc.setVoiceSetting("hint", "on"),
  () => ipc.setVoiceSetting("selfOpen", "off"),
  () => ipc.setVoiceSetting("sendOthers", "on"),
  () => ipc.resetVoiceSettings(),
  () => ipc.takeoverHosted(KEY, "home"),
  () => ipc.browserList(),
  () => ipc.browserOpen("claude", "work"),
  () => ipc.browserOpen("claude", "work", { url: "https://claude.ai/settings/usage", usage: true, newWindow: true }),
  () => ipc.browserLink("claude", "work", "chrome", "Profile 2"),
  () => ipc.browserNewFolder("claude", "work", null, false),
  () => ipc.browserNewFolder("codex", "work", "chrome", true),
  () => ipc.agentSeatShow("claude", "work"),
  () => ipc.agentSeatNew("claude", "work"),
  () => ipc.agentSeatOpen("claude", "work"),
  () => ipc.agentSeatOpen("codex", "work", "https://example.com/login"),
  () => ipc.agentSeatOriginAdd("claude", "work", "https://*.example.com"),
  () => ipc.agentSeatOriginRm("claude", "work", "http://localhost:3000"),
  () => ipc.agentSeatRemove("claude", "work"),
  () => ipc.endLease("home"),
  () => ipc.redeemReset("codex", "work"),
  () => ipc.getProviders(),
  () => ipc.linkProviderBinary("codex", "/opt/homebrew/bin/codex"),
  () => ipc.unlinkProviderBinary("codex"),
  () => ipc.setProvider("codex", "cli" as never, true),
  () => ipc.setProvider("codex", "cli" as never, false),
  () => ipc.uninstall(),
  () => ipc.getAutostart(),
  () => ipc.setAutostart(true),
  () => ipc.setAutostart(false),
  () => ipc.applyAutostartDefault(),
  async () => {
    vi.stubEnv("DEV", false);
    try {
      return await ipc.applyAutostartDefault();
    } finally {
      vi.unstubAllEnvs();
    }
  },
  () => ipc.claimPetWelcome(),
  () => ipc.getAutostartPreference(),
  () => ipc.listApps(),
  () => ipc.openApp("claude-desktop", "work"),
  () => ipc.listLaunchers(),
  () => ipc.setLauncher("claude-desktop", "work", true),
  () => ipc.setLauncher("claude-desktop", "work", false),
  () => ipc.copyAppSettings("claude-desktop", "work", "home"),
  () => ipc.listSessions(),
  () => ipc.listSessions("work", 50, "codex"),
  () => ipc.sessionPreview("claude", "0b6f1c2e-1111", "work"),
  () => ipc.deleteSession("claude", "0b6f1c2e-1111", "work"),
  () => ipc.deleteSession("codex", "019a-77aa", "home", { purge: true }),
  () => ipc.restoreSession("claude", "trash-1", "work"),
  () => ipc.extractHandoffBrief("claude", "work", "0b6f1c2e-1111", "codex"),
  () => ipc.getNotifyConfig(),
  () => ipc.setNotify(true),
  () => ipc.setNotify(false, [70, 90]),
  () => ipc.selfUpdate("v2.13.0"),
  () => ipc.selfUpdate("2.13.0-beta.1"),
  () => ipc.listNotifications(),
  () => ipc.recordNotification("info" as never, "Usage", "Work is at 90%\nconsider switching"),
  () => ipc.recordNotification("info" as never, "Usage", "x", true, "usage" as never),
  () => ipc.getNoticeMutes(),
  () => ipc.setNoticeMutes([]),
  () => ipc.setNoticeMutes(["usage", "updates"] as never),
  () => ipc.clearNotifications(),
  () => ipc.getOsNotify(),
  () => ipc.setOsNotify(true),
  () => ipc.capacityStatus(),
  // Agent Environment (road-to-environments-started-from-nexus 1.3): every shape, each optional part both ways.
  () => ipc.environmentVersion(),
  () => ipc.environmentStatus(),
  () => ipc.environmentStatus({ project: "p-0123abcd", tree: "feature-x", surface: "nexus" }),
  () => ipc.environmentStatusOne("shop.main"),
  () => ipc.environmentStatusOne("shop.main", "nexus"),
  () => ipc.environmentStatusOne("shop.main", undefined, true),
  () => ipc.environmentStatusOne("shop.main", "nexus", true),
  // road-to-environments-wherever-they-run: every machine's reading, the acts on another machine, the machines page.
  () => ipc.environmentStatusAll(),
  () => ipc.environmentStatusAll({ surface: "nexus" }),
  () => ipc.environmentStop("shop.main", "s1"),
  () => ipc.environmentExtend("shop.main", "1h", "s1"),
  () => ipc.environmentUp({ dir: "/Users/me/shop" }, "4h", {}, "box"),
  () => ipc.environmentMachines(),
  () => ipc.environmentMachines(true),
  () => ipc.environmentMachineAdd({ kind: "ssh", name: "office", tier: "own-site", ssh: "office-host" }),
  () => ipc.environmentMachineAdd({ kind: "simulated", name: "s1", tier: "rented", on: "big", memory: "2g", cpus: "1.5" }),
  () => ipc.environmentMachineAdd({ kind: "simulated", name: "s2", tier: "rented", on: "big", memory: null, cpus: null }),
  () => ipc.environmentMachineInstall("office"),
  () => ipc.environmentMachineUninstall("office"),
  () => ipc.environmentMachineRemove("office"),
  () => ipc.environmentSetDefaultMachine("office"),
  () => ipc.environmentSetDefaultMachine("local"),
  () => ipc.environmentWhoami(),
  () => ipc.environmentPlan({ dir: "/Users/me/shop" }),
  // road-to-environments-that-leave-the-project-untouched 3.3: the session card's collision check.
  () => ipc.environmentCollisions("/Users/me/shop"),
  () => ipc.environmentCollisions("C:\\Users\\me\\shop"),
  () => ipc.environmentPlan({ dir: "C:\\Users\\me\\shop", tree: "feature-x" }),
  () => ipc.environmentPlan({ project: "p-0123abcd", tree: "feature-x" }),
  // A tree in a layout Agent Environment does not infer (a sibling <main>.worktrees/<name>): its main repository there.
  () => ipc.environmentPlan({ dir: "/Users/me/shop", tree: "feature-x", treeDir: { repo: "shop", dir: "/Users/me/shop.worktrees/feature-x" } }),
  () => ipc.environmentUp({ dir: "C:\\Users\\me\\shop", tree: "feature-x", treeDir: { repo: "shop", dir: "C:\\Users\\me\\shop.worktrees\\feature-x" } }, "4h", { gps: "on" }),
  () => ipc.environmentUp({ dir: "/Users/me/shop" }, "4h"),
  () => ipc.environmentUp({ project: "p-0123abcd", tree: "feature-x" }, "2026-12-24T18:00:00Z"),
  () => ipc.environmentUp({ project: "p-0123abcd" }, "8h", { gps: "on", search_v2: "off" }),
  () => ipc.getEnvironmentNotices(),
  () => ipc.setEnvironmentNotices(true),
  () => ipc.setEnvironmentNotices(false),
  () => ipc.getEnvironmentSession(),
  () => ipc.setEnvironmentSession(true),
  () => ipc.setEnvironmentSession(false),
  () => ipc.environmentAutosweep(),
  () => ipc.setEnvironmentAutosweep(true),
  () => ipc.setEnvironmentAutosweep(false),
  () => ipc.environmentStart("shop.main"),
  () => ipc.environmentStop("shop.main"),
  () => ipc.environmentExtend("shop.main", "1h"),
  () => ipc.environmentSetLifetime("shop.main", "for", "2026-12-24T18:00:00Z"),
  () => ipc.environmentSetLifetime("shop.main", "keep", "7d"),
  () => ipc.environmentUrl("shop.main"),
  () => ipc.environmentLogs("shop.main", 200),
  () => ipc.environmentLogs("shop.main", 200, "web"),
  () => ipc.environmentActions("shop.main"),
  () => ipc.environmentActions("shop.main", "box"),
  () => ipc.environmentRun("shop.main", "test"),
  () => ipc.environmentRun("shop.main", "migrate", "box"),
  () => ipc.environmentRepair("shop.main", "web"),
  () => ipc.environmentRepair("shop.main", "api_v2", "box"),
  () => ipc.environmentPark("shop.main"),
  () => ipc.environmentUnshare("shop.main"),
  () => ipc.environmentSwitch("shop.main", "search", "on"),
  () => ipc.environmentSwitch("shop.main", "frontend", "watch"),
  () => ipc.environmentSettings(),
  () => ipc.environmentSetSetting("clock.lifetime", "8h"),
  () => ipc.environmentUnsetSetting("clock.warning"),
  () => ipc.setCapacityHold(true),
  () => ipc.setCapacityHold(false),
  () => ipc.getQuietHours(),
  () => ipc.setQuietHours("22:00-07:00"),
  () => ipc.setQuietHours(null),
  () => ipc.getKeepSignedIn(),
  () => ipc.setKeepSignedIn(false),
  () => ipc.listMailboxes(),
  () => ipc.addMailbox({ kind: "imap", preset: null, host: "imap.example.org", port: 993, tls: true, user: "me", password: "secret" }, () => {}),
  () => ipc.testMailbox("mb-1"),
  () => ipc.removeMailbox("mb-1"),
  () => ipc.listSwitchRequests(),
  () => ipc.takeSignInRequests(),
  () => ipc.logoutProfile("claude", "work"),
  () => ipc.finishSignInRequest("0123456789abcdef", "wrong-account"),
  () => ipc.decideSwitchRequest("req-1", "decline"),
  () => ipc.decideSwitchRequest("req-1", "approve", { to: "claude/home", how: "now", executed: "" }),
  () => ipc.decideSwitchRequest("req-1", "snooze", { how: "after-turn" }),
  () => ipc.decideSwitchRequest("req-1", "approve", { to: "claude/home", how: "handoff", executed: "moved to home" }),
  () => ipc.getLinkAutoConnect(),
  () => ipc.setLinkAutoConnect(true),
  () => ipc.getLinkExecutor(),
  () => ipc.setLinkExecutor("agent-nexus" as never),
  () => ipc.getPaceSuggest(),
  () => ipc.setPaceSuggest(false),
  () => ipc.privacyStatus(),
  () => ipc.privacyRearm(),
  () => ipc.getStrategy("claude"),
  () => ipc.setStrategy("codex", "fill"),
  () => ipc.getCodexAutoReset(),
  () => ipc.setCodexAutoReset(true),
  () => ipc.getPromptSuggestions(),
  () => ipc.setPromptSuggestions(true),
  () => ipc.getProtectionDefault(),
  () => ipc.setProtectionDefault({ enabled: true }),
  () => ipc.setProtectionDefault({ enabled: false, thresholdPct: 90 }),
  () => ipc.setProtectionDefault({ thresholdPct: 80 }),
  () => ipc.setProtectionWaitAll(true),
  () => ipc.listProtection(),
  () => ipc.setProtection("claude", "work", { enabled: true }),
  () => ipc.setProtection("claude", "work", { enabled: false, thresholdPct: 95 }),
  () => ipc.setProtection("codex", "work", { thresholdPct: 50 }),
  () => ipc.listSwarms(),
  () => ipc.startSwarm({ folder: "/repo", prompt: "Analyse the cache\nand plan", worktree: true, members: [{ tool: "claude", model: "opus", effort: "max" }, { tool: "codex", model: "", effort: "" }] }),
  () => ipc.startSwarm({ folder: "/repo", prompt: "-starts like a flag", worktree: false, members: [{ tool: "codex", model: "gpt-5", effort: "high" }] }),
  () => ipc.startSwarm({ folder: "/repo", prompt: "plan", worktree: false, members: [{ tool: "claude", model: "", effort: "" }] }),
  () => ipc.evaluateSwarm("sw-20261202-abc123", "arena", "cheapest first"),
  () => ipc.evaluateSwarm("sw-20261202-abc123", "council", ""),
  () => ipc.removeSwarm("sw-20261202-abc123"),
  () => ipc.evaluateSwarm("sw-20261202-abc123", "panel", "", true),
  () => ipc.placeSwarm({ folder: "/repo", members: [{ tool: "claude", model: "opus", effort: "high" }, { tool: "codex", model: "", effort: "" }] }),
  () => ipc.swarmStatus("sw-20261202-abc123"),
  () => ipc.swarmResults("sw-20261202-abc123"),
  () => ipc.bundleSwarm("sw-20261202-abc123"),
  () => ipc.endSwarm("sw-20261202-abc123", false),
  () => ipc.endSwarm("sw-20261202-abc123", true),
  () => ipc.endSwarm("sw-20261202-abc123", false, 2),
  () => ipc.endSwarm("sw-20261202-abc123", true, 2),
  () => ipc.startSwarm({ folder: "/repo", prompt: "plan", worktree: true, compare: "arena", members: [{ tool: "claude", model: "", effort: "" }] }),
  () => ipc.takeSwarm("sw-20261202-abc123", 2),
  () => ipc.startSwarmMember("sw-20261202-abc123", 2),
  () => ipc.listLineups(),
  () => ipc.saveLineup({ name: "Cheap trio", members: [{ tool: "claude", model: "opus", effort: "max" }, { tool: "codex", model: "", effort: "" }], mode: "arena" }),
  () => ipc.removeLineup("Cheap trio"),
  () => ipc.listCrowds(),
  () => ipc.showCrowd("cr-20261207-a1b2c3"),
  () => ipc.answerCrowd("cr-20261207-a1b2c3", "decline"),
  () => ipc.stopCrowd("cr-20261207-a1b2c3"),
  () => ipc.crowdOff(),
  () => ipc.crowdOn(),
  () => ipc.listCrowdRamps(),
  () => ipc.crowdRampOff(),
  () => ipc.declineCrowdRamp("rp-20261212-a1b2c3"),
  () => ipc.askCrowdRamp({ folder: "/Users/me/code/app", url: "http://127.0.0.1:5173/", steps: "1,5,10", seconds: 60, visit: "visits/home.js", allowHosts: ["127.0.0.1:8080"] }),
  () => ipc.askCrowdRamp({ folder: "C:\\code\\app", url: "https://staging.example.test/", steps: "", seconds: 30, visit: "C:\\code\\app\\visit.js", allowHosts: [] }),
  () => ipc.askCrowd({ folder: "/Users/me/code/app", url: "http://127.0.0.1:5173/", visitors: 20, seconds: 60, visit: "visits/home.js", allowHosts: [] }),
  () => ipc.askCrowd({ folder: "C:\\code\\app", url: "https://staging.example.test/", visitors: 1, seconds: 30, visit: "C:\\code\\app\\visit.js", allowHosts: ["127.0.0.1:8080", "[::1]:9000"] }),
  () => ipc.listWorktrees(),
  () => ipc.treeDefault("/code/my app"),
  () => ipc.setTreeDefaultAll(true),
  () => ipc.setTreeDefaultAll(false),
  () => ipc.taskFolders(),
  () => ipc.setTaskFolders(true),
  () => ipc.setTaskFolders(false),
  () => ipc.relinkProject("p-1a2b3c4d", "0123456789abcdef"),
  () => ipc.importProjectIde("p-1a2b3c4d", "fedcba9876543210"),
  () => ipc.importProjectEnvironment("p-1a2b3c4d", "00ff00ff00ff00ff"),
  () => ipc.listProjects(),
  () => ipc.showProject("p-1a2b3c4d"),
  () => ipc.resolveProjectStart("p-1a2b3c4d"),
  () => ipc.resolveProjectStart("p-1a2b3c4d", "/Users/me/code/web"),
  () => ipc.projectGit("p-1a2b3c4d"),
  () => ipc.projectGit("p-1a2b3c4d", "/Users/me/code/api"),
  () => ipc.setProjectDefault("p-1a2b3c4d", 4, { repo: "/code/web", tool: "codex", model: "gpt-5", effort: "high", account: "work", tree: false, where: "hosted" }),
  () => ipc.setProjectDefault("p-1a2b3c4d", 4, { tool: "claude", tree: true }),
  () => ipc.setProjectDefault("p-1a2b3c4d", 4, { clear: true }),
  () => ipc.setProjectDefault("p-1a2b3c4d", 4, { tool: "claude", clear: true }),
  () => ipc.removeWorktree("/code/app/.worktrees/event-store-k3x9"),
  () => ipc.deleteMergedBranch("/code/app", "worktree-event-store-k3x9", "0123456789abcdef0123456789abcdef01234567"),
  () => ipc.getBranchOffer(),
  () => ipc.setBranchOffer(true),
  () => ipc.setBranchOffer(false),
  () => ipc.getActiveCliRepair(),
  () => ipc.setActiveCliRepair(true),
  () => ipc.setActiveCliRepair(false),
  () => ipc.filesList("/code/app"),
  () => ipc.filesList("/code/app", "src/a b", 500),
  () => ipc.filesRead("/code/app", "README.md"),
  () => ipc.filesRead("/code/app", "logo.png", 16 * 1024 * 1024),
  () => ipc.filesSearch("/code/app", "needle", "text"),
  () => ipc.filesSearch("/code/app", "-dash", "regex", { path: "src", includeIgnored: true, caseSensitive: true, limit: 200 }),
  () => ipc.filesNew("new-file", "/code/app", "src/a.ts"),
  () => ipc.filesNew("new-folder", "/code/app", "src/b", true),
  () => ipc.filesDuplicate("/code/app", "src/a.ts"),
  () => ipc.filesDuplicate("/code/app", "src/a.ts", true),
  () => ipc.filesRename("/code/app", "src/a.ts", "b.ts"),
  () => ipc.filesRename("/code/app", "src/a.ts", "b.ts", true),
  () => ipc.filesMove("/code/app", "src/a.ts", ""),
  () => ipc.filesMove("/code/app", "src/a.ts", "lib", "/code/lib", true),
  () => ipc.filesDelete("/code/app", "src/a.ts"),
  () => ipc.filesDelete("/code/app", "src/a.ts", true),
  () => ipc.filesUndo(),
  () => ipc.filesUndo("20261207-abc", true),
  () => ipc.filesUsages("/code/app", "src/a.ts"),
  () => ipc.filesUsages("/code/app", "src/a.ts", { members: true }),
  () => ipc.filesMovePlan("/code/app", "src/a.ts", "lib/a.ts"),
  () => ipc.filesMovePlan("/code/app", "src/a b", "lib/a b", { toRoot: "/code/lib", binding: "0123abcd.a1b2c3" }),
  () => ipc.filesMoveApply("/code/app", "src/a.ts", "lib/a.ts", { binding: "0123abcd.a1b2c3" }),
  () => ipc.filesMoveApply("/code/app", "src/a b", "lib/a b", { toRoot: "/code/lib", binding: "0123abcd.a1b2c3", select: [2, 7], unselect: [0], anyway: true }),
  () => ipc.filesChecks("/code/app"),
  () => ipc.filesChecks("/code/a b"),
  () => ipc.filesOpen("/code/app", "", "finder"),
  () => ipc.filesOpen("/code/app", "src/a.ts", "vscode"),
  () => ipc.listPools(),
  () => ipc.createPool("Team A"),
  () => ipc.renamePool("pool-1", "Team B"),
  () => ipc.deletePool("pool-1"),
  () => ipc.addPoolMember("pool-1", "claude", "work"),
  () => ipc.removePoolMember("pool-1", "codex", "home"),
  () => ipc.suggestPools(),
  () => ipc.confirmPoolSuggestions(),
  () => ipc.listMappings(),
  () => ipc.mapFolder("claude", { profile: "work" }, "/Users/me/repo a"),
  () => ipc.mapFolder("codex", { pool: "pool-1" }, "/x"),
  () => ipc.setMappingPaused("claude", "/x", true),
  () => ipc.setMappingPaused("claude", "/x", false),
  () => ipc.unmapFolder("/x"),
  () => ipc.unmapFolder("/x", "codex"),
  () => ipc.desktopInstances(),
  () => ipc.resolvePlainStart("claude"),
  () => ipc.resolveDir("codex", "/Users/me/repo"),
  () => ipc.authStatus(),
  () => ipc.authStatus("claude"),
  () => ipc.doctor(),
  () => ipc.besideSwitch(),
  () => ipc.listActivity(),
  () => ipc.listActivity(200),
  () => ipc.getGuard(),
  () => ipc.setGuard("ask" as never),
  () => debugLogDeps.write([{ at: "2026-11-30T10:00:00Z", src: "main", kind: "error", what: "x" } as never]),
  () => debugLogDeps.readEnabled?.(),
];

/** The calls the tray popover makes (its view model, usage and cards). */
const TRAY: (() => unknown)[] = [
  () => ipc.listProfiles(),
  () => ipc.listSessions(undefined, 50),
  () => ipc.listSessions(undefined, 20, "codex"),
  () => ipc.toolingStatus(),
  () => ipc.listNotifications(),
  () => ipc.getProviders(),
  () => ipc.listApps(),
  () => ipc.listProtection(),
  () => ipc.authStatus(),
  () => ipc.listPools(),
  () => ipc.listMappings(),
  () => ipc.doctor(),
  () => ipc.listActivity(200),
  () => ipc.getGuard(),
  () => ipc.profileUsage("codex", "work"),
  () => ipc.desktopInstances(),
  () => ipc.listLaunchers(),
  () => ipc.listNeeds(),
  () => ipc.hostList(),
  () => ipc.engineStatus(),
  () => ipc.listSwitchRequests(),
  () => ipc.storedUsage(),
  () => ipc.resolvePlainStart("claude"),
  () => ipc.resolvePlainStart("codex"),
  () => ipc.browserList(),
  () => ipc.capacityStatus(),
  // Agent Environment in the tray: reads, copy address, extend, stop, unshare (roadmap 3.1).
  () => ipc.environmentVersion(),
  () => ipc.environmentStatus({ surface: "nexus-tray" }),
  () => ipc.environmentStatusOne("shop.main", "nexus-tray"),
  () => ipc.environmentStop("shop.main"),
  () => ipc.environmentExtend("shop.main", "30m"),
  () => ipc.environmentUrl("shop.main"),
  () => ipc.environmentUnshare("shop.main"),
];

// The last answer is an install whose launch-at-login is unset; the OS then does not confirm it (isEnabled: false).
async function record(window: string, thunks: (() => unknown)[], stdouts = ["{}", "[]", "{\"ok\":true,\"url\":\"https://x\",\"status\":\"applied\",\"key\":\"k\"}", "{\"autostart\":{\"state\":\"unset\"}}"]): Promise<Call[]> {
  calls.length = 0;
  current.window = window;
  for (const out of stdouts) {
    current.stdout = out;
    for (const f of thunks) {
      try {
        await f();
      } catch {
        /* a wrapper that throws on fake output still made its call */
      }
    }
  }
  return [...calls];
}

beforeEach(() => {
  calls.length = 0;
});
afterEach(() => {
  current.window = "main";
});

describe("the CLI allowlist", () => {
  it("parses: every class compiles, every id is unique, windows are main or tray", () => {
    const ids = list.commands.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of list.commands) for (const w of s.windows) expect(["main", "tray"]).toContain(w);
  });

  it("answers the shared conformance cases the way cli.rs does", () => {
    const { cases } = JSON.parse(casesJson) as { cases: { window: string; cmd?: string; spawn?: boolean; args: string[]; allowed: boolean }[] };
    for (const c of cases) expect(!!shapeFor({ ...c, program: c.cmd }), `${c.window} ${c.cmd ?? ""} ${c.args.join(" ")}`).toBe(c.allowed);
  });

  it("every call the main window makes is allowed, and every main shape has a call", async () => {
    const made = await record("main", MAIN);
    expect(made.length).toBeGreaterThan(MAIN.length);
    const used = new Set<string>();
    for (const c of made) {
      const s = shapeFor(c);
      expect(s, `refused: ${c.program} ${c.args.join(" ")}${c.spawn ? " (spawn)" : ""}`).toBeDefined();
      expect(!!c.cwd, `${c.args.join(" ")}: working directory`).toBe(!!s!.cwd);
      used.add(s!.id);
    }
    const unused = list.commands.filter((s) => s.windows.includes("main") && !used.has(s.id)).map((s) => s.id);
    expect(unused).toEqual([]);
  });

  it("every call the tray makes is allowed in the tray, and every tray shape has a call", async () => {
    const made = await record("tray", TRAY);
    const used = new Set<string>();
    for (const c of made) {
      const s = shapeFor(c);
      expect(s, `refused in the tray: ${c.args.join(" ")}`).toBeDefined();
      used.add(s!.id);
    }
    expect(list.commands.filter((s) => s.windows.includes("tray") && !used.has(s.id)).map((s) => s.id)).toEqual([]);
  });

  it("the Claude settings calls are exactly what the settings screen can send", () => {
    const set = (path: string[], value: unknown) => !!shapeFor({ window: "main", args: ["claude-settings", "set", JSON.stringify(path), JSON.stringify(value)] });
    const unset = (path: string[]) => !!shapeFor({ window: "main", args: ["claude-settings", "unset", JSON.stringify(path)] });
    const rule = (r: string) => !!shapeFor({ window: "main", args: ["claude-settings", "rule", "allow", r, "on"] });
    for (const f of ENV_FLAGS) expect(set(["env", f.name], "1") && unset(["env", f.name]) && !set(["env", f.name], "0"), f.name).toBe(true);
    for (const m of MODES) expect(set(["permissions", "defaultMode"], m), m).toBe(m !== "default");
    for (const m of MODELS) expect(set(["model"], m), m).toBe(true);
    for (const r of RULE_GROUPS.flatMap((g) => g.rules)) expect(validRule(r) && rule(r), r).toBe(true);
    // The settings file keys that make Claude Code run a program are not reachable.
    for (const path of [["hooks"], ["statusLine"], ["env"], ["env", "NODE_OPTIONS"], ["env", "PATH"], ["apiKeyHelper"], ["awsAuthRefresh"], ["awsCredentialExport"], ["otelHeadersHelper"], ["permissions"], ["permissions", "allow"]])
      expect(set(path, "x") || set(path, {}) || unset(path), path.join(".")).toBe(false);
    for (const r of ["1abc", "Bash(x)\nRead", "Read()", " Read"]) expect(rule(r), JSON.stringify(r)).toBe(false);
    for (const list of ["deny", "ask"]) expect(!!shapeFor({ window: "main", args: ["claude-settings", "rule", list, "Read", "on"] }), list).toBe(false);
  });

  it("no shape lets a window act on a site or take the signed-in leg (owner decision BQ2 is open)", () => {
    const words = (a: unknown): string[] =>
      typeof a === "string" ? [a] : Array.isArray(a) ? a.flatMap(words) : a && typeof a === "object" ? Object.values(a).flatMap(words) : [];
    for (const s of list.commands) {
      const w = words(s.args);
      expect(w.includes("--act") || w.includes("--leg") || w.includes("signed-in") || w.includes("--public-leg"), s.id).toBe(false);
    }
    for (const value of ["--act", "-a", "--leg"])
      expect(!!shapeFor({ window: "main", args: ["browser", "agent-seat", "origins", "add", "work", value, "--provider", "claude", "--json"] }), value).toBe(false);
  });

  it("Give to repo confirms only with the previewed entry's sha256: --confirm and --if-hash travel together", () => {
    const hand = list.commands.find((s) => s.id === "space-hand")!;
    expect(hand.args).toEqual(["space", "hand", { v: "SPACE_ID" }, "--repo", { v: "PATH" }, "--as", { one: ["note", "knowledge", "todo"] }, { opt: ["--confirm", "--if-hash", { v: "SHA256" }] }, "--json"]);
    expect(list.classes.SHA256).toBe("[0-9a-f]{64}");
    const base = ["space", "hand", "mj3k2p1qa-4f09c2", "--repo", "/r/app", "--as", "note"];
    const h = "0123456789abcdef".repeat(4);
    expect(!!shapeFor({ window: "main", args: [...base, "--confirm", "--if-hash", h, "--json"] })).toBe(true);
    for (const tail of [["--confirm"], ["--if-hash", h], ["--confirm", "--if-hash", h.toUpperCase()], ["--confirm", "--if-hash", h.slice(1)], ["--confirm", "--if-hash", `${h}0`]])
      expect(!!shapeFor({ window: "main", args: [...base, ...tail, "--json"] }), tail.join(" ")).toBe(false);
  });

  it("the pet window makes no CLI call", () => {
    expect(list.commands.filter((s) => s.windows.includes("pet"))).toEqual([]);
  });

  it("only the bridge, the login-mail add, the clip-marks save, the Space capture, the account's web page and the engine watch start a process with stdin; the tray starts none", () => {
    const spawned = list.commands.filter((s) => s.spawn);
    expect(spawned.map((s) => s.id).sort()).toEqual(["bridge", "bridge-new", "clip-marks-set", "engine-watch", "mail-add", "space-add", "web"]);
    // The Space capture takes its body on stdin, never on argv: kind, a one-line title and the session taint only.
    expect(spawned.find((s) => s.id === "space-add")!.args).toEqual(["space", "add", "--kind", { one: ["note", "todo"] }, "--title", { v: "SPACE_TITLE" }, { opt: ["--taint", "session"] }, "--body-file", "-", "--json"]);
    // The engine watch takes no value from the window: the default topics, or the one opt-in topic `runs` (an open board).
    expect(spawned.find((s) => s.id === "engine-watch")!.args).toEqual(["engine", "watch", { opt: ["--topics", "runs"] }]);
    expect(spawned.every((s) => s.windows.join() === "main")).toBe(true);
    // The login-mail add takes everything on stdin: one fixed command line.
    expect(spawned.find((s) => s.id === "mail-add")!.args).toEqual(["mail", "add", "--spec-stdin", "--json"]);
    // The clip-marks save takes the marks on stdin (they can be larger than one argument may be): a clip id only.
    expect(spawned.find((s) => s.id === "clip-marks-set")!.args).toEqual(["clip", "marks", "set", { v: "NUM" }, "--stdin", "--json"]);
  });

  it("the tray reads only: every tray shape ends in --json and none names agent-config", () => {
    for (const s of list.commands.filter((x) => x.windows.includes("tray"))) {
      expect(s.args[s.args.length - 1], s.id).toBe("--json");
      expect(s.cmd ?? "agent-nexus", s.id).toBe("agent-nexus");
    }
  });
});

const sources = import.meta.glob<string>(["./**/*.ts", "./**/*.tsx", "!./**/*.test.ts", "!./**/*.test.tsx"], { query: "?raw", import: "default", eager: true });

describe("crowd ask calls (crowd 2.4)", () => {
  const argsOf = async (f: () => unknown) => (await record("main", [f], ["{}"]))[0]!.args;
  const base = { url: "http://127.0.0.1:5173/", visitors: 20, seconds: 60, allowHosts: [] as string[] };

  it("asks only: it names the project, ends in --json and never carries --start", async () => {
    const a = await argsOf(() => ipc.askCrowd({ ...base, folder: "/Users/me/code/app", visit: "visits/home.js", allowHosts: ["127.0.0.1:8080"] }));
    expect(a).toEqual(["crowd", "ask", "--url", "http://127.0.0.1:5173/", "--visitors", "20", "--seconds", "60", "--visit", "/Users/me/code/app/visits/home.js", "--allow-host", "127.0.0.1:8080", "--project", "/Users/me/code/app", "--json"]);
    expect(a).not.toContain("--start");
    expect(a).not.toContain("--from-window");
  });

  it("a visit file is read against the project folder, not the CLI's own working folder", async () => {
    expect((await argsOf(() => ipc.askCrowd({ ...base, folder: "/code/app/", visit: "./visits/a.js" }))).slice(8, 10)).toEqual(["--visit", "/code/app/visits/a.js"]);
    expect((await argsOf(() => ipc.askCrowd({ ...base, folder: "/code/app", visit: "/elsewhere/v.js" }))).slice(8, 10)).toEqual(["--visit", "/elsewhere/v.js"]);
    expect((await argsOf(() => ipc.askCrowd({ ...base, folder: "C:\\code\\app", visit: "visits\\a.js" }))).slice(8, 10)).toEqual(["--visit", "C:\\code\\app\\visits\\a.js"]);
    expect((await argsOf(() => ipc.askCrowd({ ...base, folder: "C:\\code\\app", visit: "D:\\v.js" }))).slice(8, 10)).toEqual(["--visit", "D:\\v.js"]);
  });
});

describe("swarm calls (swarm review 1, 2, 6)", () => {
  const argsOf = async (f: () => unknown) => (await record("main", [f], ["{}"]))[0]!.args;

  it("a swarm start always names where its members work, also when the box shows the repository default", async () => {
    expect(await argsOf(() => ipc.startSwarm({ folder: "/repo", prompt: "go", worktree: true, members: [{ tool: "claude", model: "", effort: "" }] }))).toContain("--worktree");
    expect(await argsOf(() => ipc.startSwarm({ folder: "/repo", prompt: "go", worktree: false, members: [{ tool: "claude", model: "", effort: "" }] }))).toContain("--no-worktree");
  });

  it("a swarm start carries the comparison mode when one was set, and nothing when not", async () => {
    const withMode = await argsOf(() => ipc.startSwarm({ folder: "/repo", prompt: "go", worktree: true, compare: "panel", members: [{ tool: "claude", model: "", effort: "" }] }));
    expect(withMode.slice(withMode.indexOf("--compare"), withMode.indexOf("--compare") + 2)).toEqual(["--compare", "panel"]);
    expect(await argsOf(() => ipc.startSwarm({ folder: "/repo", prompt: "go", worktree: true, members: [{ tool: "claude", model: "", effort: "" }] }))).not.toContain("--compare");
  });

  it("ending the others names the member to keep, the one the window shows", async () => {
    expect(await argsOf(() => ipc.endSwarm("sw-20261202-abc123", true, 2))).toEqual(["swarm", "end", "sw-20261202-abc123", "--yes", "--keep", "2", "--json"]);
    expect(await argsOf(() => ipc.endSwarm("sw-20261202-abc123", false))).toEqual(["swarm", "end", "sw-20261202-abc123", "--json"]);
  });
});

describe("one way to the CLI", () => {
  it("no source starts a process through the shell plugin; links are its only use", () => {
    for (const [file, text] of Object.entries(sources)) {
      for (const m of text.matchAll(/import\s*\{([^}]*)\}\s*from\s*"@tauri-apps\/plugin-shell"/g))
        expect(m[1]!.split(",").map((s) => s.trim().split(/\s+as\s+/)[0]), file).toEqual(["open"]);
      expect(/plugin-shell"\)?\s*\.\s*Command|import\s*\*\s*as\s+\w+\s+from\s*"@tauri-apps\/plugin-shell"/.test(text), file).toBe(false);
    }
  });

  it("only cli-command.ts calls the native CLI commands, and only terminal.ts opens a terminal", () => {
    for (const [file, text] of Object.entries(sources)) {
      if (file !== "./cli-command.ts") expect(/invoke(?:<[^>]*>)?\(\s*"cli_/.test(text), file).toBe(false);
      if (file !== "./terminal.ts") expect(/invoke(?:<[^>]*>)?\(\s*"term_open"/.test(text), file).toBe(false);
    }
  });
});

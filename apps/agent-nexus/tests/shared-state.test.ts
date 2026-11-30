import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// Agent Switch writes the same files under the state folder, and a later one of
// either product may store members this one does not know. Each case feeds such
// a file to the real Nexus writer and checks that what Nexus does not know
// survives, while a delete of what it does know still deletes.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asn-shared-"));
process.env.AGENT_SWITCH_HOME = HOME;
const P = await import("../src/profiles.js");
const M = await import("../src/mappings.js");
const Pools = await import("../src/pools.js");
const Prot = await import("../src/protection.js");
const Gui = await import("../src/gui-settings.js");
const Notify = await import("../src/notify.js");
const Arms = await import("../src/rebind-arm.js");
const H = await import("../src/history.js");
const F = await import("../src/follow.js");
const L = await import("../src/launchers.js");
const Share = await import("../src/share.js");

const put = (file: string, v: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(v, null, 2) + "\n");
};
const get = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));
const tmpDir = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

test("mappings.json keeps unknown members across a Nexus save; known rules and remotes still delete", () => {
  const a = M.normalizePath(tmpDir("asn-ma-"));
  const b = tmpDir("asn-mb-");
  const file = path.join(HOME, "mappings.json");
  put(file, {
    schema: 2,
    mappings: { [a]: { claude: "work", gemini: "g1" }, "/gone/v1": "legacy" },
    remotes: { "github.com/acme": { claude: "work", gemini: "g1" }, "github.com/old": { claude: "x" } },
    routingNote: { by: "future" },
  });

  M.setMapping(b, "codex", "oai");
  let raw = get(file);
  assert.deepEqual(raw.remotes["github.com/acme"], { claude: "work", gemini: "g1" });
  assert.deepEqual(raw.routingNote, { by: "future" });
  assert.deepEqual(raw.mappings[a], { claude: "work", gemini: "g1" });
  assert.equal(raw.mappings["/gone/v1"], "legacy", "an untouched v1 rule keeps its stored form");
  assert.equal(raw.mappings[M.normalizePath(b)].codex, "oai");

  assert.equal(M.removeMapping(a), true);
  assert.equal(M.removeRemoteMapping("github.com/old"), true);
  raw = get(file);
  assert.equal(raw.mappings[a], undefined, "a known rule is still deleted");
  assert.equal(raw.remotes["github.com/old"], undefined, "a known remote is still deleted");
  assert.deepEqual(raw.routingNote, { by: "future" });
});

test("mappings.json with a null mappings member reads as empty instead of throwing", () => {
  put(path.join(HOME, "mappings.json"), { schema: 2, mappings: null });
  assert.deepEqual(M.loadMappings(), {});
});

test("pools.json keeps unknown pool members, kinds and envelope members", () => {
  const file = path.join(tmpDir("asw-pools-"), "pools.json");
  put(file, {
    schema: 1,
    pools: [
      { id: "work", name: "Work", members: ["claude/a", "gemini/x"], createdAt: "t", order: 2 },
      { id: "old", name: "Old", members: [], createdAt: "t" },
      { kind: "smart", query: "label:Work" },
    ],
    poolDefaults: { strategy: "drain" },
  });

  Pools.addPoolMember("work", "codex/b", file);
  let raw = get(file);
  assert.deepEqual(raw.poolDefaults, { strategy: "drain" });
  const work = raw.pools.find((p: any) => p.id === "work");
  assert.equal(work.order, 2);
  assert.deepEqual(work.members, ["claude/a", "codex/b", "gemini/x"]);
  assert.ok(raw.pools.some((p: any) => p.kind === "smart"), "a pool kind Nexus does not know stays");

  Pools.deletePool("old", file);
  Pools.removePoolMember("work", "claude/a", file);
  raw = get(file);
  assert.equal(raw.pools.find((p: any) => p.id === "old"), undefined, "a known pool is still deleted");
  assert.deepEqual(raw.pools.find((p: any) => p.id === "work").members, ["codex/b", "gemini/x"]);
});

test("protection.json keeps defaults and unknown policy members", () => {
  const file = path.join(tmpDir("asw-prot-"), "protection.json");
  put(file, {
    schema: 1,
    defaults: { enabled: false, thresholdPct: 90 },
    profiles: { "claude/a": { enabled: true, thresholdPct: 95, pauseAt: "limit" }, "claude/old": { enabled: false } },
  });

  Prot.setProtection("claude", "a", { thresholdPct: 80 }, file);
  Prot.setProtection("claude", "b", { enabled: false }, file);
  let raw = get(file);
  assert.deepEqual(raw.defaults, { enabled: false, thresholdPct: 90 });
  assert.deepEqual(raw.profiles["claude/a"], { enabled: true, thresholdPct: 80, pauseAt: "limit" });

  Prot.forgetProtection("claude", "old", file);
  Prot.renameProtection("claude", "a", "c", file);
  raw = get(file);
  assert.equal(raw.profiles["claude/old"], undefined, "a known entry is still deleted");
  assert.equal(raw.profiles["claude/a"], undefined, "a rename does not leave the old key");
  assert.deepEqual(raw.profiles["claude/c"], { enabled: true, thresholdPct: 80, pauseAt: "limit" });
  assert.deepEqual(raw.defaults, { enabled: false, thresholdPct: 90 });
});

test("state.json keeps unknown nested settings, providers and values across a Nexus write", () => {
  const file = path.join(HOME, "state.json");
  put(file, {
    active: { claude: "a", codex: null, antigravity: null, gemini: "g" },
    labels: { "claude/a": "Work", "claude/b": "Client" },
    colors: {},
    disabled: [],
    autoSwitch: {
      claude: { enabled: true, threshold: 90, tag: "all", cooldownMin: 5 },
      codex: { enabled: false, threshold: 95, tag: "all" },
      antigravity: { enabled: false, threshold: 95, tag: "all" },
      gemini: { enabled: true },
    },
    providers: { claude: { cli: true, ui: true, hosted: true }, codex: { cli: true, ui: true }, antigravity: { cli: false, ui: false } },
    strategy: { claude: "balance", codex: "drain-first" },
    rebind: { disabled: false, consecutiveFailures: 0, lastTrip: "t" },
    guard: "ask",
    terminalSync: false,
    quietHours: "22:00-07:00",
  });

  P.setOsNotifications(true);
  let raw = get(file);
  assert.equal(raw.osNotifications, true);
  assert.equal(raw.terminalSync, false);
  assert.equal(raw.quietHours, "22:00-07:00");
  assert.equal(raw.active.gemini, "g");
  assert.equal(raw.labels["claude/b"], "Client");
  assert.equal(raw.autoSwitch.claude.cooldownMin, 5);
  assert.deepEqual(raw.autoSwitch.gemini, { enabled: true });
  assert.equal(raw.providers.claude.hosted, true);
  assert.equal(raw.strategy.codex, "drain-first");
  assert.equal(raw.rebind.lastTrip, "t");
  assert.equal(raw.guard, "ask", "a guard value Nexus does not know is not replaced by its fallback");

  P.setAutoSwitch("claude", { threshold: 80 });
  P.setLabel("claude", "a", null);
  raw = get(file);
  assert.deepEqual(raw.autoSwitch.claude, { enabled: true, threshold: 80, tag: "all", cooldownMin: 5 });
  assert.equal(raw.labels["claude/a"], undefined, "a known label is still cleared");
  assert.equal(raw.labels["claude/b"], "Client");
});

test("state.json keeps unknown members named like built-in object properties", () => {
  put(path.join(HOME, "state.json"), { active: {}, constructor: { owner: "switch" }, toString: "x" });
  P.setOsNotifications(false);
  const raw = get(path.join(HOME, "state.json"));
  assert.deepEqual(raw.constructor, { owner: "switch" });
  assert.equal(raw.toString, "x");
});

test("state.json: an explicit set writes its value even when it equals what the reader fell back to", () => {
  const file = path.join(HOME, "state.json");
  put(file, { active: {}, guard: "ask", osNotifications: "yes", labels: { "claude/b": "Client" } });
  P.setGuard("warn");
  P.setOsNotifications(false);
  P.setLabel("claude", "b", null);
  const raw = get(file);
  assert.equal(raw.guard, "warn");
  assert.equal(raw.osNotifications, false);
  assert.equal(raw.labels["claude/b"], undefined, "clearing a label clears a value the reader did not take");
});

test("state.json keeps a stored member named __proto__", () => {
  const file = path.join(HOME, "state.json");
  fs.writeFileSync(file, '{"active":{},"__proto__":{"x":1},"osNotifications":false}');
  P.setOsNotifications(true);
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /"__proto__": \{\s*"x": 1\s*\}/);
  assert.equal(JSON.parse(text).osNotifications, true);
});

test("follow.json with a schema the reader rejects is rewritten as schema 1, so a save is not lost", () => {
  const root = tmpDir("asn-follow0-");
  put(path.join(root, "follow.json"), { schema: 0, confirmNew: false, relations: {}, targets: {}, approved: {}, extra: 1 });
  const f = F.readFollow(root);
  f.confirmNew = true;
  F.writeFollow(f, root);
  assert.equal(F.readFollow(root).confirmNew, true);
  assert.equal(get(path.join(root, "follow.json")).extra, 1);
});

test("protection.json and telemetry-config.json: an explicit set equal to the fallback is written", () => {
  const file = path.join(tmpDir("asn-prot1-"), "protection.json");
  put(file, { schema: 1, defaults: { enabled: true, thresholdPct: "x" }, profiles: { "claude/a": { enabled: true, thresholdPct: "high" } } });
  Prot.setProtection("claude", "a", { thresholdPct: 98 }, file);
  assert.equal(get(file).profiles["claude/a"].thresholdPct, 98);
  Prot.setProtectionDefault({ thresholdPct: 98 }, [], file);
  assert.equal(get(file).defaults.thresholdPct, 98);
  const root = tmpDir("asn-tel1-");
  put(path.join(root, "telemetry-config.json"), { notify: "yes", contextThresholds: [80, 95] });
  Notify.writeTelemetryConfig(root, { ...Notify.readTelemetryConfig(root), notify: false }, [["notify"]]);
  assert.equal(get(path.join(root, "telemetry-config.json")).notify, false);
});

test("state.json: a legacy single auto-switch setting is replaced once a provider changes it", () => {
  put(path.join(HOME, "state.json"), { active: {}, autoSwitch: { enabled: true, threshold: 90 } });
  P.setAutoSwitch("codex", { enabled: false });
  assert.equal(P.readAutoSwitch("codex").enabled, false);
  assert.equal(P.readAutoSwitch("claude").enabled, true);
});

test("gui-settings.json keeps unknown members", () => {
  const file = path.join(tmpDir("asw-gui-"), "gui-settings.json");
  put(file, { petWelcomed: false, autostart: { state: "enabled", by: "user", at: "t", scope: "login-item" }, windowLayout: { split: 0.4 } });
  Gui.writeGuiSettings(Gui.applyGuiSetting(Gui.readGuiSettings(file), { key: "pet-welcomed" }), file);
  const raw = get(file);
  assert.equal(raw.petWelcomed, true);
  assert.deepEqual(raw.windowLayout, { split: 0.4 });
  assert.equal(raw.autostart.scope, "login-item");
});

test("telemetry-config.json keeps unknown members", () => {
  const root = tmpDir("asw-tel-");
  put(path.join(root, "telemetry-config.json"), { notify: false, contextThresholds: [95, 80], perProject: { x: 1 } });
  Notify.writeTelemetryConfig(root, { ...Notify.readTelemetryConfig(root), notify: true });
  const raw = get(path.join(root, "telemetry-config.json"));
  assert.equal(raw.notify, true);
  assert.deepEqual(raw.perProject, { x: 1 });
});

test("rebind-arms.json keeps unknown arm members, kinds and envelope members; a cancel still deletes", () => {
  const file = path.join(tmpDir("asw-arms-"), "rebind-arms.json");
  const now = Date.parse("2026-11-30T10:00:00Z");
  const arm = (profile: string) => ({ profile, target: "t", sessionId: "s", createdAt: "c", expiresAt: "2026-11-30T10:20:00.000Z", lastStatus: "busy" });
  put(file, { schema: 1, arms: { p1: { ...arm("p1"), lease: "l" }, p2: arm("p2"), hosted: { kind: "host-move" } }, watcher: "nexus" });
  Arms.cancelArms("p2", file, now);
  const raw = get(file);
  assert.equal(raw.arms.p2, undefined);
  assert.equal(raw.arms.p1.lease, "l");
  assert.deepEqual(raw.arms.hosted, { kind: "host-move" });
  assert.equal(raw.watcher, "nexus");
});

test("usage-history.json keeps unknown envelope and sample members on append", () => {
  const file = path.join(tmpDir("asw-hist-"), "usage-history.json");
  put(file, { schema: 1, source: "statusline", samples: [{ at: "2026-11-01T00:00:00Z", windows: [], cost: 1 }] });
  H.appendSample(file, { capturedAt: "2026-11-02T00:00:00Z", windows: [] } as any);
  const raw = get(file);
  assert.equal(raw.source, "statusline");
  assert.equal(raw.samples[0].cost, 1);
  assert.equal(raw.samples.length, 2);
});

test("follow.json keeps unknown envelope members", () => {
  const root = tmpDir("asw-follow-");
  put(path.join(root, "follow.json"), { schema: 1, confirmNew: false, relations: {}, targets: {}, approved: {}, agentConfig: { scoped: true } });
  const f = F.readFollow(root);
  f.confirmNew = true;
  F.writeFollow(f, root);
  const raw = get(path.join(root, "follow.json"));
  assert.equal(raw.confirmNew, true);
  assert.deepEqual(raw.agentConfig, { scoped: true });
});

test("launchers.json keeps entries of a kind Nexus does not know; a removal still deletes", () => {
  const app = tmpDir("asw-launch-");
  const file = path.join(HOME, "launchers.json");
  put(file, [
    { app: "claude-desktop", provider: "claude", profile: "a", path: path.join(app, "A.app"), icon: "x" },
    { app: "claude-desktop", provider: "claude", profile: "b", path: path.join(app, "B.app") },
    { kind: "browser-seat", browserId: "chrome-1" },
  ]);
  assert.equal(L.removeLauncher("claude-desktop", "b"), true);
  const raw = get(file);
  assert.equal(raw.length, 2);
  assert.equal(raw[0].icon, "x");
  assert.deepEqual(raw[1], { kind: "browser-seat", browserId: "chrome-1" });
});

test("launchers.json: renaming a profile keeps its launcher's unknown members", () => {
  const app = tmpDir("asn-launchren-");
  const file = path.join(HOME, "launchers.json");
  put(file, [{ app: "claude-desktop", provider: "claude", profile: "a", path: path.join(app, "A.app"), icon: "custom" }]);
  const create = (d: { id: string; provider: string }, profile: string) => {
    const entry = { app: d.id, provider: d.provider as "claude", profile, path: path.join(app, `${profile}.app`) };
    L.writeLaunchers(L.upsertEntry(L.readLaunchers(), entry));
    return entry;
  };
  L.renameLaunchersFor("claude", "a", "b", create as never);
  assert.deepEqual(get(file), [{ app: "claude-desktop", provider: "claude", profile: "b", path: path.join(app, "b.app"), icon: "custom" }]);
});

test("launchers.json: replacing a known launcher's record keeps its unknown members", () => {
  const file = path.join(HOME, "launchers.json");
  put(file, [{ app: "claude-desktop", provider: "claude", profile: "a", path: "/old/A.app", icon: "custom" }]);
  L.writeLaunchers(L.upsertEntry(L.readLaunchers(), { app: "claude-desktop", provider: "claude", profile: "a", path: "/new/A.app" }));
  assert.deepEqual(get(file), [{ app: "claude-desktop", provider: "claude", profile: "a", path: "/new/A.app", icon: "custom" }]);
});

test("the sharing manifest keeps unknown members", () => {
  const dir = tmpDir("asw-share-");
  put(path.join(dir, ".agent-switch-shared.json"), { links: [], tool: "agent-switch", source: "claude/main" });
  Share.removeSharing(dir);
  const raw = get(path.join(dir, ".agent-switch-shared.json"));
  assert.deepEqual(raw.links, []);
  assert.equal(raw.source, "claude/main");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

// profiles.ts reads AGENT_SWITCH_HOME once at module load to compute ROOT, so set
// it BEFORE importing (node's test runner isolates each file in its own process).
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "asw-profiles-"));
process.env.AGENT_SWITCH_HOME = HOME;
const P = await import("../src/profiles.js");

test("ROOT honors AGENT_SWITCH_HOME", () => {
  assert.equal(P.ROOT, HOME);
});

test("paths are provider-scoped: <root>/<provider>/<name>/config", () => {
  assert.equal(P.profileDir("codex", "work"), path.join(HOME, "codex", "work"));
  assert.equal(P.configDir("antigravity", "work"), path.join(HOME, "antigravity", "work", "config"));
  assert.equal(P.browserDir("claude", "work"), path.join(HOME, "claude", "work", "browser"));
});

test("listProfiles is per-provider; listAllProfiles spans providers", () => {
  for (const [prov, name] of [["claude", "a"], ["claude", "b"], ["codex", "c"], ["antigravity", "d"]] as const) {
    fs.mkdirSync(P.configDir(prov, name), { recursive: true });
  }
  assert.deepEqual(P.listProfiles("claude"), ["a", "b"]);
  assert.deepEqual(P.listProfiles("codex"), ["c"]);
  assert.deepEqual(
    P.listAllProfiles().map((r) => `${r.provider}/${r.name}`).sort(),
    ["antigravity/d", "claude/a", "claude/b", "codex/c"],
  );
  assert.equal(P.profileExists("antigravity", "d"), true);
  assert.equal(P.profileExists("antigravity", "x"), false);
});

test("state migrates v1 { active: string } to the per-provider map", () => {
  // v1 shape: a single active name meant the Claude profile.
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: "legacy" }));
  assert.deepEqual(P.readState().active, { claude: "legacy", codex: null, antigravity: null });
});

test("activeFor / setActive are per-provider", () => {
  P.writeState({
    active: { claude: null, codex: null, antigravity: null },
    labels: {},
    colors: {},
    disabled: [],
    autoSwitch: {
      claude: { enabled: false, threshold: 95, tag: "all" },
      codex: { enabled: false, threshold: 95, tag: "all" },
      antigravity: { enabled: false, threshold: 95, tag: "all" },
    },
    providers: {
      claude: { cli: true, ui: true },
      codex: { cli: true, ui: true },
      antigravity: { cli: false, ui: false },
    },
    binaryPaths: {},
    osNotifications: false,
    keepSignedIn: true,
    terminalSync: true,
    codexAutoReset: false,
    promptSuggestions: true,
    offerBranchDelete: false,
    environmentNotices: true,
    activeCliRepair: false,
    linkAutoConnect: false,
    linkAutoConnectChosen: false,
    linkExecutor: "app",
    paceSuggest: true,
    quietHours: null,
    strategy: {},
    rebind: { disabled: false, consecutiveFailures: 0 },
    guard: "block",
  }); // clean baseline (shared STATE_FILE)
  P.setActive("codex", "work");
  P.setActive("antigravity", "priv");
  assert.equal(P.activeFor("codex"), "work");
  assert.equal(P.activeFor("antigravity"), "priv");
  assert.equal(P.activeFor("claude"), null);
  P.setActive("codex", null);
  assert.equal(P.activeFor("codex"), null);
});

test("identity reads the provider's account (claude → .claude.json email)", () => {
  fs.mkdirSync(P.configDir("claude", "id"), { recursive: true });
  fs.writeFileSync(
    path.join(P.configDir("claude", "id"), ".claude.json"),
    JSON.stringify({ oauthAccount: { emailAddress: "x@y.com" } }),
  );
  assert.equal(P.identity("claude", "id"), "x@y.com");
  fs.mkdirSync(P.configDir("claude", "noid"), { recursive: true });
  assert.equal(P.identity("claude", "noid"), null);
});

test("labels round-trip per profile and clear cleanly", () => {
  assert.equal(P.labelFor("claude", "lw"), null);
  P.setLabel("claude", "lw", "Work");
  assert.equal(P.labelFor("claude", "lw"), "Work");
  // provider-scoped: same name under a different provider is independent
  assert.equal(P.labelFor("codex", "lw"), null);
  P.clearLabel("claude", "lw");
  assert.equal(P.labelFor("claude", "lw"), null);
});

test("setActive/setLabel do not clobber each other in state.json", () => {
  P.setLabel("claude", "coexist", "Personal");
  P.setActive("claude", "coexist");
  assert.equal(P.labelFor("claude", "coexist"), "Personal");
  assert.equal(P.activeFor("claude"), "coexist");
});

test("auto-switch is per provider — defaults OFF, round-trips, independent, clamps", () => {
  P.setAutoSwitch("claude", { enabled: false });
  P.setAutoSwitch("codex", { enabled: false });
  assert.deepEqual(P.readAutoSwitch("claude"), { enabled: false, threshold: 95, tag: "all" });

  const cfg = P.setAutoSwitch("claude", { enabled: true, threshold: 80 });
  assert.deepEqual(cfg, { enabled: true, threshold: 80, tag: "all" });
  assert.deepEqual(P.readAutoSwitch("claude"), { enabled: true, threshold: 80, tag: "all" });
  // per-provider: enabling claude does not touch codex
  assert.equal(P.readAutoSwitch("codex").enabled, false);

  // readAutoSwitchAll returns every provider's config
  assert.equal(P.readAutoSwitchAll().claude.enabled, true);
  assert.equal(P.readAutoSwitchAll().antigravity.enabled, false);

  // an out-of-range threshold falls back to the default (safety net)
  P.setAutoSwitch("claude", { threshold: 999 });
  assert.equal(P.readAutoSwitch("claude").threshold, 95);

  // tag filter persists; an invalid tag falls back to "all"
  P.setAutoSwitch("claude", { tag: "Work" });
  assert.equal(P.readAutoSwitch("claude").tag, "Work");
  P.setAutoSwitch("claude", { tag: "bogus" as unknown as "all" });
  assert.equal(P.readAutoSwitch("claude").tag, "all");
  P.setAutoSwitch("claude", { enabled: false });
});

test("legacy global auto-switch migrates onto every provider", () => {
  // old shape: a single { enabled, threshold } (pre per-provider)
  P.writeState({
    active: { claude: null, codex: null, antigravity: null },
    labels: {},
    colors: {},
    disabled: [],
    // deliberately the OLD global shape, cast through unknown for the test
    autoSwitch: { enabled: true, threshold: 70 } as unknown as ReturnType<typeof P.readAutoSwitchAll>,
    providers: {
      claude: { cli: true, ui: true },
      codex: { cli: true, ui: true },
      antigravity: { cli: false, ui: false },
    },
    binaryPaths: {},
    osNotifications: false,
    keepSignedIn: true,
    terminalSync: true,
    codexAutoReset: false,
    promptSuggestions: true,
    offerBranchDelete: false,
    environmentNotices: true,
    activeCliRepair: false,
    linkAutoConnect: false,
    linkAutoConnectChosen: false,
    linkExecutor: "app",
    paceSuggest: true,
    quietHours: null,
    strategy: {},
    rebind: { disabled: false, consecutiveFailures: 0 },
    guard: "block",
  });
  const all = P.readAutoSwitchAll();
  for (const p of ["claude", "codex", "antigravity"] as const) {
    assert.deepEqual(all[p], { enabled: true, threshold: 70, tag: "all" });
  }
});

test("providers: default enabled = claude + codex; antigravity off; toggles persist", () => {
  // Clean slate with NO antigravity profiles → antigravity is off purely by default.
  fs.rmSync(path.join(HOME, "antigravity"), { recursive: true, force: true });
  fs.rmSync(P.STATE_FILE, { force: true });
  const def = P.readProviders();
  assert.deepEqual(def.claude, { cli: true, ui: true });
  assert.deepEqual(def.codex, { cli: true, ui: true });
  assert.deepEqual(def.antigravity, { cli: false, ui: false });
  assert.deepEqual(P.enabledProviders("cli"), ["claude", "codex"]);

  // Enabling one surface persists and widens enabledProviders.
  P.setProviderSurface("antigravity", "cli", true);
  assert.equal(P.providerEnabled("antigravity", "cli"), true);
  assert.equal(P.providerEnabled("antigravity", "ui"), false);
  assert.deepEqual(P.enabledProviders("cli"), ["claude", "codex", "antigravity"]);

  // Disabling a surface hides it again.
  P.setProviderSurface("codex", "cli", false);
  assert.deepEqual(P.enabledProviders("cli"), ["claude", "antigravity"]);
});

test("providers: a provider with existing profiles is not hidden by default", () => {
  // No `providers` key + antigravity has a profile → default treats antigravity enabled,
  // so an upgrade never hides an account the user already set up.
  fs.rmSync(P.STATE_FILE, { force: true });
  fs.mkdirSync(P.configDir("antigravity", "kept"), { recursive: true });
  assert.equal(P.readProviders().antigravity.cli, true);
});

test("osNotifications defaults OFF and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readOsNotifications(), false); // no state file → default off
  P.setOsNotifications(true);
  assert.equal(P.readOsNotifications(), true);
  // survives an unrelated state write
  P.setActive("codex", null);
  assert.equal(P.readOsNotifications(), true);
  P.setOsNotifications(false);
  assert.equal(P.readOsNotifications(), false);
});

test("keepSignedIn defaults ON, also for a state file that predates it, and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readKeepSignedIn(), true); // no state file → on
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, osNotifications: false }));
  assert.equal(P.readKeepSignedIn(), true); // upgraded install without the key → on
  P.setKeepSignedIn(false);
  assert.equal(P.readKeepSignedIn(), false);
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readKeepSignedIn(), false);
  P.setKeepSignedIn(true);
  assert.equal(P.readKeepSignedIn(), true);
});

test("codexAutoReset defaults OFF — redeeming a scarce credit is opt-in — and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readCodexAutoReset(), false);
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, keepSignedIn: true }));
  assert.equal(P.readCodexAutoReset(), false); // upgraded install without the key → off
  P.setCodexAutoReset(true);
  assert.equal(P.readCodexAutoReset(), true);
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readCodexAutoReset(), true);
  P.setCodexAutoReset(false);
  assert.equal(P.readCodexAutoReset(), false);
});

test("linkExecutor defaults to the app — also for an unknown value — and persists service", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readLinkExecutor(), "app");
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, linkExecutor: "daemon" }));
  assert.equal(P.readLinkExecutor(), "app"); // unknown value → the safe default
  P.setLinkExecutor("service");
  assert.equal(P.readLinkExecutor(), "service");
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readLinkExecutor(), "service");
  P.setLinkExecutor("app");
  assert.equal(P.readLinkExecutor(), "app");
});

test("linkAutoConnect ships OFF; only a choice made with this version is kept", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readLinkAutoConnect(), false); // no file
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, keepSignedIn: true }));
  assert.equal(P.readLinkAutoConnect(), false); // file without the key
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, linkAutoConnect: true }));
  assert.equal(P.readLinkAutoConnect(), false); // old default true, no marker
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, linkAutoConnect: false }));
  assert.equal(P.readLinkAutoConnect(), false); // an earlier explicit off is kept
  fs.rmSync(P.STATE_FILE, { force: true });
  P.setOsNotifications(true); // an unrelated save on a fresh state does not turn it on
  assert.equal(P.readLinkAutoConnect(), false);
  P.setLinkAutoConnect(true);
  assert.equal(P.readLinkAutoConnect(), true);
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readLinkAutoConnect(), true);
  P.setOsNotifications(false);
  assert.equal(P.readLinkAutoConnect(), true);
  P.setLinkAutoConnect(false);
  assert.equal(P.readLinkAutoConnect(), false);
  P.setActive("codex", null);
  assert.equal(P.readLinkAutoConnect(), false);
});

test("paceSuggest defaults ON — also for a state file written before the key — and persists off", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readPaceSuggest(), true);
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, linkAutoConnect: true }));
  assert.equal(P.readPaceSuggest(), true);
  P.setPaceSuggest(false);
  assert.equal(P.readPaceSuggest(), false);
  P.setActive("codex", null);
  assert.equal(P.readPaceSuggest(), false);
  P.setPaceSuggest(true);
  assert.equal(P.readPaceSuggest(), true);
});

test("start strategy defaults to balance per provider, ignores junk, and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readStrategy("codex"), "balance");
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, strategy: { codex: "fill", claude: "nonsense" } }));
  assert.equal(P.readStrategy("codex"), "fill");
  assert.equal(P.readStrategy("claude"), "balance", "an unknown value reads as the default");
  P.setStrategy("claude", "fill");
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readStrategy("claude"), "fill");
  assert.equal(P.readStrategy("codex"), "fill");
  P.setStrategy("codex", "balance");
  assert.equal(P.readStrategy("codex"), "balance");
});

test("renameProfile moves the config dir and carries active + label", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  fs.mkdirSync(P.configDir("codex", "old"), { recursive: true });
  fs.writeFileSync(path.join(P.configDir("codex", "old"), "auth.json"), "{}");
  P.setActive("codex", "old");
  P.setLabel("codex", "old", "Work");

  P.renameProfile("codex", "old", "new");
  assert.equal(fs.existsSync(P.configDir("codex", "new")), true); // moved…
  assert.equal(fs.existsSync(P.configDir("codex", "old")), false); // …source gone
  assert.equal(P.activeFor("codex"), "new"); // active pointer followed
  assert.equal(P.labelFor("codex", "new"), "Work"); // label carried
  assert.equal(P.labelFor("codex", "old"), null);

  // refuses a target that already exists, and a missing source
  fs.mkdirSync(P.configDir("codex", "taken"), { recursive: true });
  assert.throws(() => P.renameProfile("codex", "new", "taken"), /already exists/);
  assert.throws(() => P.renameProfile("codex", "ghost", "x"), /does not exist/);
});

test("renameProfile puts back a profile folder a rename stopped between its two steps left aside", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  fs.mkdirSync(P.configDir("codex", "stuck"), { recursive: true });
  fs.writeFileSync(path.join(P.configDir("codex", "stuck"), "auth.json"), "{}");
  // What renameConfined leaves when its process stops after the first of its two renames.
  fs.renameSync(path.join(HOME, "codex", "stuck"), path.join(HOME, "codex", `.stuck.${process.pid}-0123456789abcdef.aside`));
  P.renameProfile("codex", "stuck", "freed");
  assert.equal(fs.readFileSync(path.join(P.configDir("codex", "freed"), "auth.json"), "utf8"), "{}");
  assert.deepEqual(fs.readdirSync(path.join(HOME, "codex")).filter((n) => n.endsWith(".aside")), []);
});

test("listProfiles puts back a profile folder a stopped rename left aside, and never lists one whose name is taken", () => {
  fs.mkdirSync(P.configDir("antigravity", "back"), { recursive: true });
  fs.mkdirSync(P.configDir("antigravity", "twice"), { recursive: true });
  const prov = path.join(HOME, "antigravity");
  fs.renameSync(path.join(prov, "back"), path.join(prov, `.back.${process.pid}-0123456789abcdef.aside`));
  fs.mkdirSync(path.join(prov, `.twice.${process.pid}-0123456789abcdef.aside`, "config"), { recursive: true });
  assert.deepEqual(P.listProfiles("antigravity").filter((n) => n === "back" || n.includes("twice")), ["back", "twice"]);
  assert.ok(fs.existsSync(path.join(prov, `.twice.${process.pid}-0123456789abcdef.aside`)), "kept, not overwritten");
});

test("renameProfile carries the Claude credential across the config-path (keychain-hash) change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  const from = P.configDir("claude", "src");
  fs.mkdirSync(from, { recursive: true });

  // Recording store: read() returns the live (keychain-first) credential from the
  // OLD path; clearStale/removeEntry record the paths they were asked to clear.
  const cleared: string[] = [];
  const removed: string[] = [];
  const store = {
    read: (dir: string) => (dir === from ? "TOKEN" : null),
    readDefault: () => null,
    removeEntry: (dir: string) => (removed.push(dir), true),
    clearStale: (dir: string) => void cleared.push(dir),
  };

  P.renameProfile("claude", "src", "dst", store);

  const dst = P.configDir("claude", "dst");
  assert.equal(fs.existsSync(dst), true); // moved…
  assert.equal(fs.existsSync(from), false); // …source gone
  // credential re-seeded as a plaintext file at the NEW path so a token is readable there
  assert.equal(fs.readFileSync(path.join(dst, ".credentials.json"), "utf8"), "TOKEN");
  assert.deepEqual(cleared, [dst]); // cleared any stale entry at the new path before seeding
  assert.deepEqual(removed, [from]); // dropped the orphaned old-path keychain entry
});

test("binary paths: link round-trips, readBinaryPaths reflects it, unlink clears", () => {
  P.setBinaryPath("claude", "/opt/tools/claude");
  assert.equal(P.readBinaryPath("claude"), "/opt/tools/claude");
  assert.equal(P.readBinaryPaths().claude, "/opt/tools/claude");
  assert.equal(P.readBinaryPath("codex"), null); // untouched providers stay null

  P.setBinaryPath("claude", null);
  assert.equal(P.readBinaryPath("claude"), null);
  assert.equal(P.readBinaryPaths().claude, undefined);
});

// ---------- single-load guard policy ----------------------------------------

test("guard defaults to warn when the key is absent (upgrade from an older state)", () => {
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: { claude: "work" } }));
  assert.equal(P.readGuard(), "warn");
});

test("an unknown guard value degrades to the default instead of throwing", () => {
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ guard: "sometimes" }));
  assert.equal(P.readGuard(), "warn");
});

test("setGuard round-trips every policy and leaves the rest of the state alone", () => {
  P.setActive("claude", "work");
  P.setLabel("claude", "work", "Work");
  for (const policy of ["warn", "off", "block"] as const) {
    P.setGuard(policy);
    assert.equal(P.readGuard(), policy);
  }
  assert.equal(P.activeFor("claude"), "work");
  assert.equal(P.labelFor("claude", "work"), "Work");
});

/** A fresh install: no state file AND no profile of any provider. */
function wipeToFresh(): void {
  fs.rmSync(P.STATE_FILE, { force: true });
  for (const p of ["claude", "codex", "antigravity"]) fs.rmSync(path.join(HOME, p), { recursive: true, force: true });
}

test("a fresh install (no state file, no profiles) resolves the guard to warn", () => {
  wipeToFresh();
  assert.equal(P.readGuard(), "warn");
});

test("profiles without a state file are an upgraded install (2.1.0 `add` without `use`), not a fresh one", () => {
  wipeToFresh();
  fs.mkdirSync(P.configDir("claude", "old"), { recursive: true });
  assert.equal(P.readGuard(), "warn");
  wipeToFresh();
});

test("the fresh-install warn default is persisted on the first state write", () => {
  wipeToFresh();
  P.setActive("claude", "work");
  assert.equal(JSON.parse(fs.readFileSync(P.STATE_FILE, "utf8")).guard, "warn");
});

test("an explicitly stored guard mode survives (upgrade keeps block)", () => {
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: { claude: "work" }, guard: "block" }));
  assert.equal(P.readGuard(), "block");
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: { claude: "work" }, guard: "off" }));
  assert.equal(P.readGuard(), "off");
});

test("writeState keeps keys this version does not know, so an older CLI cannot drop a newer one's settings", () => {
  const file = path.join(HOME, "state.json");
  fs.writeFileSync(file, JSON.stringify({ active: { claude: null }, laterSetting: { kept: true } }));
  P.setActive("claude", "work");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.deepEqual(raw.laterSetting, { kept: true });
  assert.equal(raw.active.claude, "work");
  fs.rmSync(file);
});

test("terminal sync: on by default, also for a state file written before it existed; off and on again stick", () => {
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: { claude: null, codex: null, antigravity: null } }));
  assert.equal(P.readTerminalSync(), true);
  P.setTerminalSync(false);
  assert.equal(P.readTerminalSync(), false);
  assert.equal(JSON.parse(fs.readFileSync(P.STATE_FILE, "utf8")).terminalSync, false);
  P.setTerminalSync(true);
  assert.equal(P.readTerminalSync(), true);
});

test("activeCliRepair defaults OFF — the shell wrapper's record stays as it is unless asked — and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readActiveCliRepair(), false);
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, activeCliRepair: "true" }));
  assert.equal(P.readActiveCliRepair(), false, "only a literal true turns it on");
  P.setActiveCliRepair(true);
  assert.equal(P.readActiveCliRepair(), true);
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readActiveCliRepair(), true);
  P.setActiveCliRepair(false);
  assert.equal(P.readActiveCliRepair(), false);
});

test("offerBranchDelete defaults OFF — removal never deletes a branch unless asked — and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readOfferBranchDelete(), false);
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, offerBranchDelete: "yes" }));
  assert.equal(P.readOfferBranchDelete(), false, "only a literal true turns it on");
  P.setOfferBranchDelete(true);
  assert.equal(P.readOfferBranchDelete(), true);
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readOfferBranchDelete(), true);
  P.setOfferBranchDelete(false);
  assert.equal(P.readOfferBranchDelete(), false);
});

test("promptSuggestions defaults ON — the chat suggests the next prompt like the terminal — and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readPromptSuggestions(), true);
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, keepSignedIn: true }));
  assert.equal(P.readPromptSuggestions(), true); // upgraded install without the key → on
  P.setPromptSuggestions(false);
  assert.equal(P.readPromptSuggestions(), false);
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readPromptSuggestions(), false);
  P.setPromptSuggestions(true);
  assert.equal(P.readPromptSuggestions(), true);
});

test("environmentNotices defaults ON — only a literal false turns it off — and persists a change", () => {
  fs.rmSync(P.STATE_FILE, { force: true });
  assert.equal(P.readEnvironmentNotices(), true);
  fs.writeFileSync(P.STATE_FILE, JSON.stringify({ active: {}, environmentNotices: "no" }));
  assert.equal(P.readEnvironmentNotices(), true, "only a literal false turns it off");
  P.setEnvironmentNotices(false);
  assert.equal(P.readEnvironmentNotices(), false);
  P.setActive("codex", null); // survives an unrelated state write
  assert.equal(P.readEnvironmentNotices(), false);
  P.setEnvironmentNotices(true);
  assert.equal(P.readEnvironmentNotices(), true);
});

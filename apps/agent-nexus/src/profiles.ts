/** Profile roots, per-provider state, layout migration, and shared helpers. */

import { withFileLockSync } from "./locks.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ProviderId, PROVIDER_IDS, provider, isProviderId } from "./providers.js";
import { CredentialStore, credentialStore } from "./credentials.js";
import { forget, keepUnknown, readStored } from "./keep-unknown.js";
import { DEFAULT_GUARD_POLICY, FRESH_INSTALL_GUARD_POLICY, GuardPolicy, isGuardPolicy } from "./single-load.js";
import { START_STRATEGIES, type StartStrategy } from "./start-strategy.js";
import { parseQuietHours } from "./quiet-hours.js";
import { readPinAt } from "./account-pin.js";
import { refuseSecrets } from "./store-guard.js";
import { confineBelow, confineDir, copyTreeConfined, isAside, recoverAsides, RemovedInPart, removeConfined, renameConfined, stillConfined, writeConfined, type ConfinedDir } from "./plain-dir.js";
import { existingConfined, removeConfined as removeHeldFile, withConfinedLock } from "./plain-read.js";

export const HOME = os.homedir();
export const ROOT = process.env.AGENT_SWITCH_HOME ?? path.join(HOME, ".agent-switch");
export const STATE_FILE = path.join(ROOT, "state.json");

/** The active profile name per provider. */
export type ActiveMap = Record<ProviderId, string | null>;

/** Optional profile type/tag, to tell work vs personal accounts apart. */
export const PROFILE_LABELS = ["Work", "Personal", "Other"] as const;
export type ProfileLabel = (typeof PROFILE_LABELS)[number];
export function isProfileLabel(v: unknown): v is ProfileLabel {
  return typeof v === "string" && (PROFILE_LABELS as readonly string[]).includes(v);
}

/** `"claude/work"` → label. Flat keys keep the shape trivially serialisable. */
export type LabelMap = Record<string, ProfileLabel>;

/** The account colours the GUI offers (its swatches use the same names). */
export const PROFILE_COLORS = ["orange", "red", "yellow", "green", "teal", "blue", "purple", "pink"] as const;
export type ProfileColor = (typeof PROFILE_COLORS)[number];
export function isProfileColor(v: unknown): v is ProfileColor {
  return typeof v === "string" && (PROFILE_COLORS as readonly string[]).includes(v);
}

/** `"claude/work"` → chosen colour. Unset = the GUI derives one from the id. */
export type ColorMap = Record<string, ProfileColor>;

/**
 * Opt-in auto-switch (default OFF). When enabled, the daemon switches the active
 * profile to the same-provider account with the most headroom once the active
 * one crosses `threshold`% on any window. This pools accounts to route around
 * rate limits — off by default because it may conflict with a provider's usage
 * policy; the operator turns it on deliberately.
 */
/** Which accounts (by label) auto-switch may switch TO. `"all"` = no filter;
 *  otherwise only profiles carrying that label are eligible targets. Lets the
 *  operator pool e.g. only their Work accounts and never fall over onto a
 *  Personal one. */
export type AutoSwitchTag = "all" | ProfileLabel;

export interface AutoSwitchConfig {
  enabled: boolean;
  threshold: number; // percent (1-100)
  tag: AutoSwitchTag; // eligible switch targets by label ("all" = every account)
}
export const DEFAULT_AUTOSWITCH: AutoSwitchConfig = { enabled: false, threshold: 95, tag: "all" };

/** Auto-switch is configured PER PROVIDER (claude/codex/antigravity each on/off). */
export type AutoSwitchMap = Record<ProviderId, AutoSwitchConfig>;

/**
 * Which surfaces of a provider are enabled (offered in the GUI / allowed by the
 * CLI). `cli` = the terminal tool; `ui` = the provider's desktop/GUI app, if any.
 * Disabling a provider hides it without deleting its profiles — re-enabling
 * restores everything.
 */
export interface ProviderSurfaces {
  cli: boolean;
  ui: boolean;
}
export type ProviderSurface = keyof ProviderSurfaces;
export type ProvidersConfig = Record<ProviderId, ProviderSurfaces>;

/**
 * Optional per-provider absolute path to the CLI binary. Set when the CLI is not
 * on PATH — the user "links" their install from the GUI (or `providers link`) so
 * agent-nexus can drive it without a PATH entry. Absent → resolve via PATH,
 * then ~/.local/bin (see {@link resolveBinary}).
 */
export type BinaryPaths = Partial<Record<ProviderId, string>>;

/**
 * Providers enabled out of the box. Everything else is available but off by
 * default — the user opts it in from the Providers settings tab. A provider that
 * already has profiles is also treated as enabled on first migration, so
 * upgrading never hides an account the user already set up.
 */
export const PROVIDERS_ON_BY_DEFAULT: readonly ProviderId[] = ["claude", "codex"];

/**
 * Rollback / kill-switch for the `rebind` credential-write path (ADR-003).
 * `disabled` hard-refuses `rebind` (a manual off-switch, or a circuit-breaker
 * that trips after {@link REBIND_FAILURE_LIMIT} consecutive failures);
 * `consecutiveFailures` is the breaker's counter. `rebind --restore` is exempt —
 * it is the recovery path and must work even while disabled. Cleared with
 * `agent-nexus rebind --reset` ({@link resetRebindKillSwitch}).
 */
export interface RebindKillSwitch {
  disabled: boolean;
  consecutiveFailures: number;
}
export const DEFAULT_REBIND_STATE: RebindKillSwitch = { disabled: false, consecutiveFailures: 0 };

export interface State {
  active: ActiveMap;
  labels: LabelMap;
  colors: ColorMap;
  /** `provider/name` keys of disabled profiles: kept, but never picked or polled. */
  disabled: string[];
  autoSwitch: AutoSwitchMap;
  providers: ProvidersConfig;
  /** Per-provider linked binary paths (empty unless the user linked one). */
  binaryPaths: BinaryPaths;
  /** Whether the background daemon fires OS desktop notifications itself (for
   *  timeliness when the GUI is closed). Default false — opt-in. */
  osNotifications: boolean;
  /** "Keep accounts signed in": the service lets Claude Code refresh a lapsed
   *  login (token-freshen.ts). Default true — also for a state file written
   *  before the key existed, because that is what the service already did. */
  keepSignedIn: boolean;
  /** "Terminal starts run in Agent Nexus": a `claude` or `codex` typed in the
   *  user's own terminal runs hosted, the terminal one view of it, so the app can
   *  type into it too (road-to-terminal-sessions-in-sync). Default true — also for
   *  a state file written before the key existed. */
  terminalSync: boolean;
  /** "Redeem Codex resets automatically": the service redeems one banked reset
   *  credit when a Codex account reaches its limit (at most once per reset
   *  cycle). Default false — a credit is scarce and cannot be returned. */
  codexAutoReset: boolean;
  /** "Suggest the next prompt" in the chat (claude's `--prompt-suggestions`): one small extra model
   *  call per turn on the session's account. Default true, like the terminal; off saves that call. */
  promptSuggestions: boolean;
  /** "Offer to delete the branch too": after Remove or Clean up took a tree, the app asks a second,
   *  separate question about its merged Nexus-made branch (second pass 3.4). Default false — removal
   *  alone never deletes a branch (W9); only a literal true turns the offer on. */
  offerBranchDelete: boolean;
  /** "Show Agent Environment's clock warnings as notices": the window turns `status --json` warnings
   *  into Nexus notices with Extend. Default true; only a literal false turns it off. */
  environmentNotices: boolean;
  /** "Point the shell at Agent Nexus": a command Agent Switch's CLI passed on (AGENT_NEXUS_VIA_BRIDGE)
   *  rewrites `active-cli` from Switch's installed CLI to Nexus's own, so a prompt no longer starts
   *  two Node processes (road-to-nexus-beside-switch 5.1 D). Default false; only a literal true is on. */
  activeCliRepair: boolean;
  /** "Let agent-config connect": `mcp serve` offers its tools and agent-config
   *  wires itself to it (road-to-the-agent-config-link). Ships off; a person turns it on
   *  (`link on`). Off is the safety switch. */
  linkAutoConnect: boolean;
  /** True once a person set "Let agent-config connect" with this version. A stored `linkAutoConnect: true` without it is
   *  only the old default written by an unrelated save, so it reads as off. */
  linkAutoConnectChosen: boolean;
  /** Who carries out a move answered in the app's near-limit sheet.
   *  `app` (default): the app moves what it hosts and records the answer as executed. `service`: the app only records
   *  the answer and the background service carries it out. */
  linkExecutor: LinkExecutor;
  /** "Suggest a switch when accounts run at different paces": the service asks
   *  when one account runs out well before its reset while another would let
   *  room expire (road-to-limits-that-last-the-whole-run). Default true; it only
   *  asks, never moves. */
  paceSuggest: boolean;
  /** Daily `HH:MM-HH:MM` window in which no notice reaches the OS; null = none. */
  quietHours: string | null;
  /** How a plain start picks per provider (`dir-resolve.ts`); absent = `balance`. */
  strategy: Partial<Record<ProviderId, StartStrategy>>;
  /** Rollback / circuit-breaker for the `rebind` write path (ADR-003). */
  rebind: RebindKillSwitch;
  /**
   * Single-load guard: how to react when a profile that already carries a live
   * session is about to be loaded again. No state file yet (fresh install) →
   * {@link FRESH_INSTALL_GUARD_POLICY} (`warn`), persisted on the first write.
   * A state file without the key, or with an unknown value → {@link DEFAULT_GUARD_POLICY}
   * (`warn`): several sessions on one profile are legitimate.
   */
  guard: GuardPolicy;
  /** Machine-capacity settings that differ from their defaults (src/capacity/settings.ts reads and writes them);
   *  absent from what {@link readState} returns, carried through every other save like any unknown key. */
  capacity?: Record<string, unknown>;
  /** Whether a session Nexus starts gets its environment in its variables (src/environment-session.ts); absent: off. */
  environmentSession?: boolean;
  /** The Agent Nexus service runs `agent-environment sweep` on an interval (src/environment-autosweep.ts); absent = off, carried through saves like any unknown key. */
  environmentAutosweep?: boolean;
}

function emptyActive(): ActiveMap {
  return { claude: null, codex: null, antigravity: null };
}

function labelKey(providerId: ProviderId, name: string): string {
  return `${providerId}/${name}`;
}

export function die(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

export function ensureRoot(): void {
  // A fresh install pins its fresh-install defaults (guard: warn) on the first
  // write, so the first profile it gets cannot flip it into looking like an
  // upgraded 2.1.0 install (profiles, no state.json → block).
  const fresh = !fs.existsSync(STATE_FILE) && listAllProfiles().length === 0;
  fs.mkdirSync(ROOT, { recursive: true, mode: 0o700 });
  if (fresh) fs.writeFileSync(STATE_FILE, JSON.stringify(readState(), null, 2) + "\n", { mode: 0o600 });
}

function validateName(name: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(name)) die(`invalid profile name "${name}" (use a-z, 0-9, -, _)`);
}

export function profileDir(providerId: ProviderId, name: string): string {
  validateName(name);
  return path.join(ROOT, providerId, name);
}

/**
 * The value exported as the provider's isolation env var
 * (`<root>/<provider>/<name>/config`).
 *
 * IMPORTANT (macOS/claude): Claude Code derives its Keychain service name by
 * hashing the *exact, unresolved* CLAUDE_CONFIG_DIR string. This function is
 * the single source of that string — never pass a resolved/realpath variant.
 * Changing this path for an existing profile changes the hash (see
 * `migrateLegacyLayout`, which re-seeds the credential across the move).
 */
export function configDir(providerId: ProviderId, name: string): string {
  return path.join(profileDir(providerId, name), "config");
}

export function browserDir(providerId: ProviderId, name: string): string {
  return path.join(profileDir(providerId, name), "browser");
}

/** Present in a profile dir when `import` seeded it with the default install's
 *  credential: both now share one OAuth lineage, and whichever side refreshes
 *  first signs the other out. Holds a date only, never a credential. */
export const SHARED_LOGIN_MARKER = "shares-default-login";

export function sharesDefaultLogin(providerId: ProviderId, name: string): boolean {
  return fs.existsSync(path.join(profileDir(providerId, name), SHARED_LOGIN_MARKER));
}

export function setSharesDefaultLogin(providerId: ProviderId, name: string, on: boolean): void {
  profileDir(providerId, name); // validates the name
  // The profile folder as it stands below the root: a link there is never written or emptied through.
  if (!on) return void removeHeldFile(existingConfined(ROOT, [providerId, name], keptBelowRoot), SHARED_LOGIN_MARKER);
  writeConfined(confineDir(ROOT, [providerId, name], keptBelowRoot), SHARED_LOGIN_MARKER, `imported ${new Date().toISOString()}\n`);
}

export function profileExists(providerId: ProviderId, name: string): boolean {
  return fs.existsSync(configDir(providerId, name));
}

/**
 * Profile names for one provider (dirs with a `config/` subdir), sorted. A
 * link to a directory counts, as {@link profileExists} accepts it: the
 * removal guards walk this list.
 */
export function listProfiles(providerId: ProviderId): string[] {
  const dir = path.join(ROOT, providerId);
  if (!fs.existsSync(dir)) return [];
  // A rename stopped between its two steps left a profile folder aside: it goes back under its name. One whose
  // name was taken meanwhile stays aside, never listed (a dot name is no profile name).
  const here = existingConfined(ROOT, [providerId], keptBelowRoot);
  if (here) recoverAsides(here);
  const isDir = (e: fs.Dirent) => {
    if (e.isDirectory()) return true;
    if (!e.isSymbolicLink()) return false;
    try {
      return fs.statSync(path.join(dir, e.name)).isDirectory();
    } catch {
      return false;
    }
  };
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith(".") && isDir(e) && fs.existsSync(path.join(dir, e.name, "config")))
    .map((e) => e.name)
    .sort();
}

/** Every profile across all providers. */
export function listAllProfiles(): { provider: ProviderId; name: string }[] {
  return PROVIDER_IDS.flatMap((p) => listProfiles(p).map((name) => ({ provider: p, name })));
}

export function requireProfile(providerId: ProviderId, name: string | undefined, cmd: string): string {
  if (!name) die(`usage: agent-nexus ${cmd} <profile>`);
  if (!profileExists(providerId, name)) {
    const existing = listProfiles(providerId).join(", ") || "(none)";
    die(`profile "${name}" not found for ${providerId}. Existing: ${existing}`);
  }
  return name;
}

/** The account a profile belongs to: its pin (`account.json`), else the
 *  provider's stamp. A stamp that differs from the pin is a borrowed or foreign
 *  account, never the profile's own. */
export function identity(providerId: ProviderId, name: string): string | null {
  return readPinAt(profileDir(providerId, name))?.email ?? stampedIdentity(providerId, name);
}

/** Best-effort account identity the provider last stamped into the profile. */
export function stampedIdentity(providerId: ProviderId, name: string): string | null {
  const p = provider(providerId);
  return p.readIdentity(p.configDirFor(configDir(providerId, name)));
}

// ---------- state (per-provider active), with v1 → v2 migration ----------

function normalizeLabels(raw: unknown): LabelMap {
  const out: LabelMap = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (isProfileLabel(v)) out[k] = v;
    }
  }
  return out;
}

function normalizeColors(raw: unknown): ColorMap {
  const out: ColorMap = {};
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (isProfileColor(v)) out[k] = v;
    }
  }
  return out;
}

function normalizeAutoSwitch(raw: unknown): AutoSwitchConfig {
  const r = (raw ?? {}) as Partial<AutoSwitchConfig>;
  const threshold = typeof r.threshold === "number" && r.threshold >= 1 && r.threshold <= 100 ? Math.round(r.threshold) : DEFAULT_AUTOSWITCH.threshold;
  const tag: AutoSwitchTag = r.tag === "all" || isProfileLabel(r.tag) ? r.tag : DEFAULT_AUTOSWITCH.tag;
  return { enabled: r.enabled === true, threshold, tag };
}

function emptyAutoSwitch(): AutoSwitchMap {
  return { claude: { ...DEFAULT_AUTOSWITCH }, codex: { ...DEFAULT_AUTOSWITCH }, antigravity: { ...DEFAULT_AUTOSWITCH } };
}

function normalizeAutoSwitchMap(raw: unknown): AutoSwitchMap {
  const r = (raw ?? {}) as Record<string, unknown>;
  // Migration: a single global `{ enabled, threshold }` (the old shape) applies
  // to every provider, so turning per-provider on doesn't silently disable it.
  if ("enabled" in r || "threshold" in r) {
    const one = normalizeAutoSwitch(r);
    return { claude: { ...one }, codex: { ...one }, antigravity: { ...one } };
  }
  const out = emptyAutoSwitch();
  for (const p of PROVIDER_IDS) out[p] = normalizeAutoSwitch(r[p]);
  return out;
}

/** Default enabled-state for a provider when its config key is absent: on when
 *  in the default set OR when it already has profiles (never hide existing). */
function defaultSurfaces(id: ProviderId): ProviderSurfaces {
  const on = PROVIDERS_ON_BY_DEFAULT.includes(id) || listProfiles(id).length > 0;
  return { cli: on, ui: on };
}

function normalizeSurfaces(raw: unknown, id: ProviderId): ProviderSurfaces {
  const r = (raw ?? {}) as Partial<ProviderSurfaces>;
  const d = defaultSurfaces(id);
  return {
    cli: typeof r.cli === "boolean" ? r.cli : d.cli,
    ui: typeof r.ui === "boolean" ? r.ui : d.ui,
  };
}

function emptyProviders(): ProvidersConfig {
  return Object.fromEntries(PROVIDER_IDS.map((p) => [p, defaultSurfaces(p)])) as ProvidersConfig;
}

function normalizeProvidersMap(raw: unknown): ProvidersConfig {
  const r = (raw ?? {}) as Record<string, unknown>;
  const out = emptyProviders();
  for (const p of PROVIDER_IDS) out[p] = normalizeSurfaces(r[p], p);
  return out;
}

function normalizeBinaryPaths(raw: unknown): BinaryPaths {
  const r = (raw ?? {}) as Record<string, unknown>;
  const out: BinaryPaths = {};
  for (const p of PROVIDER_IDS) if (typeof r[p] === "string" && r[p]) out[p] = r[p] as string;
  return out;
}

function normalizeRebindState(raw: unknown): RebindKillSwitch {
  const r = (raw ?? {}) as Partial<RebindKillSwitch>;
  const consecutiveFailures = typeof r.consecutiveFailures === "number" && r.consecutiveFailures >= 0 ? Math.floor(r.consecutiveFailures) : 0;
  return { disabled: r.disabled === true, consecutiveFailures };
}

function normalizeGuard(raw: unknown): GuardPolicy {
  return isGuardPolicy(raw) ? raw : DEFAULT_GUARD_POLICY;
}

export function readState(): State {
  try {
    return stateOf(JSON.parse(fs.readFileSync(STATE_FILE, "utf8")));
  } catch {
    /* absent / unparsable → default */
  }
  // Fresh = nothing at all yet. `add` without `use` writes no state.json, so a
  // 2.1.0 install can have profiles and no state file — that user must keep the
  // pre-2.2 default (block), not be treated as new.
  const fresh = !fs.existsSync(STATE_FILE) && listAllProfiles().length === 0;
  return { active: emptyActive(), labels: {}, colors: {}, disabled: [], autoSwitch: emptyAutoSwitch(), providers: emptyProviders(), binaryPaths: {}, osNotifications: false, keepSignedIn: true, terminalSync: true, codexAutoReset: false, promptSuggestions: true, offerBranchDelete: false, environmentNotices: true, activeCliRepair: false, linkAutoConnect: false, linkAutoConnectChosen: false, linkExecutor: "app", paceSuggest: true, quietHours: null, strategy: {}, rebind: { ...DEFAULT_REBIND_STATE }, guard: fresh ? FRESH_INSTALL_GUARD_POLICY : DEFAULT_GUARD_POLICY };
}

function stateOf(raw: any): State {
  const labels = normalizeLabels(raw?.labels);
  const colors = normalizeColors(raw?.colors);
  const disabled = Array.isArray(raw?.disabled) ? raw.disabled.filter((k: unknown): k is string => typeof k === "string") : [];
  const autoSwitch = normalizeAutoSwitchMap(raw?.autoSwitch);
  const providers = normalizeProvidersMap(raw?.providers);
  const binaryPaths = normalizeBinaryPaths(raw?.binaryPaths);
  const osNotifications = raw?.osNotifications === true;
  const keepSignedIn = raw?.keepSignedIn !== false;
  const terminalSync = raw?.terminalSync !== false;
  const codexAutoReset = raw?.codexAutoReset === true;
  const promptSuggestions = raw?.promptSuggestions !== false;
  const offerBranchDelete = raw?.offerBranchDelete === true;
  const environmentNotices = raw?.environmentNotices !== false;
  const activeCliRepair = raw?.activeCliRepair === true;
  const linkAutoConnectChosen = raw?.linkAutoConnectChosen === true;
  const linkAutoConnect = linkAutoConnectChosen ? raw?.linkAutoConnect === true : false;
  const linkExecutor: LinkExecutor = raw?.linkExecutor === "service" ? "service" : "app";
  const paceSuggest = raw?.paceSuggest !== false;
  const quietHours = parseQuietHours(raw?.quietHours) ? (raw.quietHours as string) : null;
  const strategy = normalizeStrategy(raw?.strategy);
  const rebind = normalizeRebindState(raw?.rebind);
  const guard = normalizeGuard(raw?.guard);
  // v1: { active: "<name>" } — a single Claude profile.
  if (typeof raw?.active === "string") {
    return { active: { ...emptyActive(), claude: raw.active }, labels, colors, disabled, autoSwitch, providers, binaryPaths, osNotifications, keepSignedIn, terminalSync, codexAutoReset, promptSuggestions, offerBranchDelete, environmentNotices, activeCliRepair, linkAutoConnect, linkAutoConnectChosen, linkExecutor, paceSuggest, quietHours, strategy, rebind, guard };
  }
  if (raw?.active && typeof raw.active === "object") {
    return { active: { ...emptyActive(), ...raw.active }, labels, colors, disabled, autoSwitch, providers, binaryPaths, osNotifications, keepSignedIn, terminalSync, codexAutoReset, promptSuggestions, offerBranchDelete, environmentNotices, activeCliRepair, linkAutoConnect, linkAutoConnectChosen, linkExecutor, paceSuggest, quietHours, strategy, rebind, guard };
  }
  return { active: emptyActive(), labels, colors, disabled, autoSwitch, providers, binaryPaths, osNotifications, keepSignedIn, terminalSync, codexAutoReset, promptSuggestions, offerBranchDelete, environmentNotices, activeCliRepair, linkAutoConnect, linkAutoConnectChosen, linkExecutor, paceSuggest, quietHours, strategy, rebind, guard };
}

export function readOsNotifications(): boolean {
  return readState().osNotifications;
}

export function setOsNotifications(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.osNotifications = on;
    writeState(state, [["osNotifications"]]);
  });
}

export function readQuietHours(): string | null {
  return readState().quietHours;
}

export function setQuietHours(window: string | null): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.quietHours = window;
    writeState(state, [["quietHours"]]);
  });
}

export function readKeepSignedIn(): boolean {
  return readState().keepSignedIn;
}

export function setKeepSignedIn(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.keepSignedIn = on;
    writeState(state, [["keepSignedIn"]]);
  });
}

export function readTerminalSync(): boolean {
  return readState().terminalSync;
}

export function setTerminalSync(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.terminalSync = on;
    writeState(state, [["terminalSync"]]);
  });
}

export function readLinkAutoConnect(): boolean {
  return readState().linkAutoConnect;
}

export function setLinkAutoConnect(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.linkAutoConnect = on;
    state.linkAutoConnectChosen = true;
    writeState(state, [["linkAutoConnect"], ["linkAutoConnectChosen"]]);
  });
}

export type LinkExecutor = "app" | "service";

export function readLinkExecutor(): LinkExecutor {
  return readState().linkExecutor;
}

export function setLinkExecutor(executor: LinkExecutor): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.linkExecutor = executor;
    writeState(state, [["linkExecutor"]]);
  });
}

export function readPaceSuggest(): boolean {
  return readState().paceSuggest;
}

export function setPaceSuggest(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.paceSuggest = on;
    writeState(state, [["paceSuggest"]]);
  });
}

function normalizeStrategy(raw: unknown): Partial<Record<ProviderId, StartStrategy>> {
  const out: Partial<Record<ProviderId, StartStrategy>> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (isProviderId(k) && (START_STRATEGIES as readonly unknown[]).includes(v)) out[k] = v as StartStrategy;
  }
  return out;
}

export function readStrategy(providerId: ProviderId): StartStrategy {
  return readState().strategy[providerId] ?? "balance";
}

export function setStrategy(providerId: ProviderId, strategy: StartStrategy): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.strategy = { ...state.strategy, [providerId]: strategy };
    writeState(state, [["strategy", providerId]]);
  });
}

export function readCodexAutoReset(): boolean {
  return readState().codexAutoReset;
}

export function setCodexAutoReset(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.codexAutoReset = on;
    writeState(state, [["codexAutoReset"]]);
  });
}

export function readPromptSuggestions(): boolean {
  return readState().promptSuggestions;
}

export function setPromptSuggestions(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.promptSuggestions = on;
    writeState(state, [["promptSuggestions"]]);
  });
}

export function readOfferBranchDelete(): boolean {
  return readState().offerBranchDelete;
}

export function setOfferBranchDelete(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.offerBranchDelete = on;
    writeState(state, [["offerBranchDelete"]]);
  });
}

export function readEnvironmentNotices(): boolean {
  return readState().environmentNotices;
}

export function setEnvironmentNotices(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.environmentNotices = on;
    writeState(state, [["environmentNotices"]]);
  });
}

export function readActiveCliRepair(): boolean {
  return readState().activeCliRepair;
}

export function setActiveCliRepair(on: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.activeCliRepair = on;
    writeState(state, [["activeCliRepair"]]);
  });
}

// ---------- single-load guard policy ----------

/** How the single-load guard reacts to a second load of one profile. */
export function readGuard(): GuardPolicy {
  return readState().guard;
}

/** Persist the guard policy. */
export function setGuard(policy: GuardPolicy): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.guard = policy;
    writeState(state, [["guard"]]);
  });
}

// ---------- rebind kill-switch / circuit-breaker (ADR-003) ----------

/** Current rollback/circuit-breaker state for the `rebind` write path. */
export function readRebindKillSwitch(): RebindKillSwitch {
  return readState().rebind;
}

/** Persist the rebind kill-switch state (breaker counter + disabled flag). */
export function writeRebindKillSwitch(next: RebindKillSwitch): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.rebind = normalizeRebindState(next);
    writeState(state, [["rebind", "disabled"], ["rebind", "consecutiveFailures"]]);
  });
}

/** Re-enable `rebind`: clear `disabled` + reset the failure counter (`--reset`). */
export function resetRebindKillSwitch(): void {
  writeRebindKillSwitch({ ...DEFAULT_REBIND_STATE });
}

/** What this version does not know is carried over, at any depth: an older CLI
 *  still on PATH, or Agent Switch beside Agent Nexus, must not drop the other's
 *  settings (2.1.0 dropped `disabled`, which silently re-enabled disabled
 *  accounts). `changed` names what the caller set on purpose: it is written even
 *  when it equals the value the reader fell back to. */
export function writeState(state: State, changed: readonly (readonly string[])[] = []): void {
  ensureRoot();
  let stored = readStored(STATE_FILE) as any;
  let seen: State | undefined;
  try {
    seen = stateOf(stored);
  } catch {
    seen = undefined;
  }
  // The single global auto-switch setting is migrated by the reader, not unknown:
  // carried as stored it would override the per-provider values on the next read.
  const legacy = stored?.autoSwitch;
  if (seen && legacy && typeof legacy === "object" && ("enabled" in legacy || "threshold" in legacy)) {
    stored = { ...stored, autoSwitch: seen.autoSwitch };
  }
  const tmp = `${STATE_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(keepUnknown(forget(stored, changed), seen, state), null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, STATE_FILE);
}

export function activeFor(providerId: ProviderId): string | null {
  return readState().active[providerId];
}

export function setActive(providerId: ProviderId, name: string | null): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.active[providerId] = name;
    writeState(state, [["active", providerId]]);
  });
}

export function labelFor(providerId: ProviderId, name: string): ProfileLabel | null {
  return readState().labels[labelKey(providerId, name)] ?? null;
}

/** Set (or clear, with null) a profile's label. */
export function setLabel(providerId: ProviderId, name: string, label: ProfileLabel | null): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    const key = labelKey(providerId, name);
    if (label) state.labels[key] = label;
    else delete state.labels[key];
    writeState(state, [["labels", key]]);
  });
}

/** Drop a removed profile's label, colour and disabled flag so they can't
 *  linger as orphans (a reused name starts clean). */
export function clearLabel(providerId: ProviderId, name: string): void {
  setLabel(providerId, name, null);
  setColor(providerId, name, null);
  setDisabled(providerId, name, false);
}

export function isDisabled(providerId: ProviderId, name: string): boolean {
  return readState().disabled.includes(labelKey(providerId, name));
}

/** Disable (or re-enable) a profile. Disabling the active one clears the slot. */
export function setDisabled(providerId: ProviderId, name: string, disabled: boolean): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    const key = labelKey(providerId, name);
    state.disabled = state.disabled.filter((k) => k !== key);
    if (disabled) {
      state.disabled.push(key);
      if (state.active[providerId] === name) state.active[providerId] = null;
    }
    writeState(state, [["disabled"]]);
  });
}

export function colorOf(providerId: ProviderId, name: string): ProfileColor | null {
  return readState().colors[labelKey(providerId, name)] ?? null;
}

/** Set (or clear, with null) a profile's colour. */
export function setColor(providerId: ProviderId, name: string, color: ProfileColor | null): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    const key = labelKey(providerId, name);
    if (color) state.colors[key] = color;
    else delete state.colors[key];
    writeState(state, [["colors", key]]);
  });
}

/**
 * Rename a profile: move its config dir, carry its Claude credential across the
 * path change, and carry its state (active pointer + label) to the new name.
 * Throws if the source is missing or the target already exists — the caller
 * validates the new name first.
 *
 * Credential carry-over (mirrors `migrateLegacyLayout`): Claude on darwin keys
 * its Keychain credential by a hash of the *exact* config-dir string, so the
 * rename would otherwise orphan it (keychain miss at the new path → no token →
 * usage/limits stop updating). Read it from the old path BEFORE the move, then
 * re-seed a plaintext `.credentials.json` at the new path (Claude Code migrates
 * it back into a hashed entry on first use) and drop the stale old-path entry.
 * On linux/win the credential is a file that moves with the dir and the store's
 * keychain ops are no-ops, so the re-seed is a harmless same-content rewrite.
 */
export function renameProfile(providerId: ProviderId, from: string, to: string, store: CredentialStore = credentialStore()): void {
  // The new name becomes a folder name and the keychain hash input: a credential in it refuses the rename.
  refuseSecrets("profile-dir", to);
  return withFileLockSync(STATE_FILE, () => {
    // A rename stopped between its two steps left a profile folder aside: it goes back under its name first.
    const here = existingConfined(ROOT, [providerId], keptBelowRoot);
    if (here) recoverAsides(here);
    if (!profileExists(providerId, from)) throw new Error(`profile "${from}" does not exist`);
    if (profileExists(providerId, to)) throw new Error(`profile "${to}" already exists`);

    // The provider folder, the profile and its config are plain folders below the root:
    // a link there is refused before anything moves, so no credential is seeded behind it.
    const prov = confineDir(ROOT, [providerId], keptBelowRoot);
    if (!existingConfined(ROOT, [providerId, from, "config"], keptBelowRoot)) throw new Error(keptBelowRoot(profileDir(providerId, from)));
    const fromConfig = configDir(providerId, from);
    const toConfig = configDir(providerId, to);
    // Capture the credential while the old path (and thus the darwin keychain hash)
    // still resolves. Only Claude uses this store; codex/antigravity keep auth inside
    // the config dir, which simply moves with the rename.
    const cred = providerId === "claude" ? store.read(fromConfig) : null;

    renameConfined(prov, from, to);

    if (cred) {
      store.clearStale(toConfig); // a stale hashed entry at the new path would shadow the seed (darwin)
      writeConfined(confineBelow(prov, [to, "config"], keptBelowRoot), ".credentials.json", cred);
      store.removeEntry(fromConfig); // drop the orphaned old-path keychain entry (darwin)
    }

    const state = readState();
    if (state.active[providerId] === from) state.active[providerId] = to;
    const fromKey = labelKey(providerId, from);
    const toKey = labelKey(providerId, to);
    if (state.labels[fromKey] !== undefined) {
      state.labels[toKey] = state.labels[fromKey];
      delete state.labels[fromKey];
    }
    if (state.colors[fromKey] !== undefined) {
      state.colors[toKey] = state.colors[fromKey];
      delete state.colors[fromKey];
    }
    state.disabled = state.disabled.map((k) => (k === fromKey ? toKey : k));
    writeState(state, [["active", providerId], ["labels", toKey], ["colors", toKey]]);
  });
}

export function readAutoSwitch(providerId: ProviderId): AutoSwitchConfig {
  return readState().autoSwitch[providerId];
}

/** All providers' auto-switch configs (for `status` / the GUI tab dots). */
export function readAutoSwitchAll(): AutoSwitchMap {
  return readState().autoSwitch;
}

export function setAutoSwitch(providerId: ProviderId, cfg: Partial<AutoSwitchConfig>): AutoSwitchConfig {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.autoSwitch[providerId] = normalizeAutoSwitch({ ...state.autoSwitch[providerId], ...cfg });
    writeState(state, Object.keys(cfg).map((k) => ["autoSwitch", providerId, k]));
    return state.autoSwitch[providerId];
  });
}

// ---------- provider enable/disable (per surface) ----------

/** Every provider's enabled surfaces (for `providers status` / the GUI tab). */
export function readProviders(): ProvidersConfig {
  return readState().providers;
}

/** Is a provider enabled? With a surface, that specific surface; without, either. */
export function providerEnabled(providerId: ProviderId, surface?: ProviderSurface): boolean {
  const s = readState().providers[providerId];
  return surface ? s[surface] : s.cli || s.ui;
}

/** Provider ids whose given surface is enabled (default `cli`), in canonical order. */
export function enabledProviders(surface: ProviderSurface = "cli"): ProviderId[] {
  const cfg = readState().providers;
  return PROVIDER_IDS.filter((p) => cfg[p][surface]);
}

/** Enable/disable one surface of a provider; returns its new surface state. */
export function setProviderSurface(providerId: ProviderId, surface: ProviderSurface, enabled: boolean): ProviderSurfaces {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    state.providers[providerId] = { ...state.providers[providerId], [surface]: enabled };
    writeState(state, [["providers", providerId, surface]]);
    return state.providers[providerId];
  });
}

// ---------- linked binary paths (provider CLI not on PATH) ----------

/** The user-linked absolute path to a provider's CLI binary, or null. */
export function readBinaryPath(providerId: ProviderId): string | null {
  return readState().binaryPaths[providerId] ?? null;
}

/** All linked binary paths (for `providers status` / the GUI tab). */
export function readBinaryPaths(): BinaryPaths {
  return readState().binaryPaths;
}

/** Link (set) or unlink (null) a provider's CLI binary path. */
export function setBinaryPath(providerId: ProviderId, binPath: string | null): void {
  return withFileLockSync(STATE_FILE, () => {
    const state = readState();
    if (binPath) state.binaryPaths[providerId] = binPath;
    else delete state.binaryPaths[providerId];
    writeState(state, [["binaryPaths", providerId]]);
  });
}

// ---------- layout migration: v1 <ROOT>/<name> → <ROOT>/claude/<name> ----------

/**
 * One-time migration of v1 Claude profiles (`<ROOT>/<name>/config`) into the
 * provider-scoped layout (`<ROOT>/claude/<name>/config`). Copy-then-verify;
 * aborts a single profile on verify failure and keeps the original.
 *
 * The config-dir path change alters the macOS Keychain service hash, so the
 * credential is read from the old location and re-seeded as a plaintext
 * `.credentials.json` (the supported path — Claude Code re-migrates it into the
 * new hashed entry on first use). On linux/win the credential file simply moves
 * with the dir. Idempotent: once every legacy dir is under `<provider>/`, a
 * re-run does nothing. Returns the names migrated.
 */
/**
 * One-time marker so migration is not re-scanned on every command launch.
 * Limitation (accepted, low-risk): a v1-layout profile that appears AFTER the
 * marker is written (e.g. a backup restored into ROOT) is not auto-migrated —
 * re-scanning on every launch to catch that is exactly the startup tax the
 * marker exists to avoid. Delete `.layout-v2` to force a re-scan.
 */
const LAYOUT_MARKER = path.join(ROOT, ".layout-v2");

/** The refusal for a profile folder on the way that is a link or junction. */
export const keptBelowRoot = (dir: string): string => `${dir} is a link or junction; profiles are kept below ${ROOT}, nothing is written through it`;

function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

export function migrateLegacyLayout(store: CredentialStore = credentialStore()): string[] {
  if (!fs.existsSync(ROOT)) return [];
  if (fs.existsSync(LAYOUT_MARKER)) return []; // already migrated — cheap early-out
  let root: ConfinedDir;
  try {
    root = confineDir(ROOT, [], keptBelowRoot);
  } catch {
    return [];
  }
  // Every launch runs this: one at a time, so two never both pass the destination check and
  // each take the other's copy for a failed one. A launch that cannot get the lock leaves the
  // move to the one holding it (or to the next launch).
  let entered = false;
  try {
    return withConfinedLock(root, ".layout-v2", () => {
      entered = true;
      return migrateLocked(root, store);
    });
  } catch (err) {
    if (entered) throw err;
    return [];
  }
}

function migrateLocked(root: ConfinedDir, store: CredentialStore): string[] {
  if (fs.existsSync(LAYOUT_MARKER)) return []; // the launch that held the lock finished it
  const moved: string[] = [];
  // An old folder whose removal stopped part-way on an earlier run is finished here (environment-repository 5.5i); one
  // that still cannot be keeps the marker unwritten, so the next launch tries again.
  let unfinished = recoverAsides(root).failed.some((n) => n.endsWith(".removing"));
  // A v1 profile is a plain folder with a plain config below the root; a link at either is not one, nor an aside entry.
  const legacy = (name: string) => !isProviderId(name) && !isAside(name) && existingConfined(ROOT, [name, "config"], keptBelowRoot) !== null;
  for (const entry of fs.readdirSync(ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory() || !legacy(entry.name)) continue; // provider-scoped, or not a v1 profile dir
    const oldProfile = path.join(ROOT, entry.name);
    const oldConfig = path.join(oldProfile, "config");
    const newProfile = path.join(ROOT, "claude", entry.name);
    if (fs.existsSync(newProfile) || isLink(newProfile)) continue; // name clash → leave for the user to resolve

    let claude: ConfinedDir;
    try {
      claude = confineDir(ROOT, ["claude"], keptBelowRoot);
    } catch {
      break; // claude/ is a link: nothing is copied behind it, every legacy profile stays
    }

    // Capture the credential BEFORE the path (and thus the hash) changes.
    const cred = store.read(oldConfig);

    // The destination is made here, exclusively: a folder at its name that this call did not
    // make (another process, the person) is a clash, never copied into and never removed.
    const dest = path.join(claude.dir, entry.name);
    let mine: fs.BigIntStats;
    try {
      if (!stillConfined(claude)) break;
      fs.mkdirSync(dest, { mode: 0o700 });
      mine = fs.lstatSync(dest, { bigint: true });
    } catch {
      continue;
    }
    const isMine = (): boolean => {
      try {
        const st = fs.lstatSync(dest, { bigint: true });
        return stillConfined(claude) && st.isDirectory() && st.dev === mine.dev && st.ino === mine.ino;
      } catch {
        return false;
      }
    };

    // Links inside the old profile are left out, never followed or carried along.
    let copied = false;
    try {
      const into = confineBelow(claude, [entry.name], keptBelowRoot);
      if (!isMine() || into.ino !== mine.ino) throw new Error(`${dest} changed while it was made`);
      for (const n of fs.readdirSync(oldProfile).sort()) {
        copyTreeConfined(into, n, path.join(oldProfile, n), { links: "skip", exclusive: true, keepExecutable: true });
      }
      copied = isMine() && existingConfined(ROOT, ["claude", entry.name, "config"], keptBelowRoot) !== null;
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        if (isMine()) removeConfined(claude, entry.name, { recursive: true }); // verify failed → abort this one, only our own copy
      } catch (e) {
        // The rest stays aside in claude/, where listProfiles finishes it.
        if (!(e instanceof RemovedInPart)) throw e;
      }
      continue;
    }
    const newConfig = path.join(newProfile, "config");

    // Re-seed the credential so the new-path hash resolves it (macOS); on
    // linux/win the file was copied already. Always OVERWRITE: `cred` was read
    // keychain-first, so it is the freshest known credential — a stale
    // `.credentials.json` relic that `cpSync` copied must not shadow it, or the
    // profile would migrate onto a dead token (round-2 review F2).
    if (cred) {
      store.clearStale(newConfig);
      writeConfined(confineBelow(claude, [entry.name, "config"], keptBelowRoot), ".credentials.json", cred);
    }

    store.removeEntry(oldConfig); // drop the stale old-path keychain entry (darwin)
    try {
      removeConfined(root, entry.name, { recursive: true });
    } catch (e) {
      // The profile is copied; the rest of its old folder stays aside until the next run finishes it.
      if (!(e instanceof RemovedInPart)) throw e;
      unfinished = true;
    }
    moved.push(entry.name);
  }

  // Drop the marker only when no legacy profile dir remains (a name clash may
  // have left one for the user to resolve — then re-scan next time).
  const stillLegacy = fs.readdirSync(ROOT, { withFileTypes: true }).some((e) => e.isDirectory() && legacy(e.name));
  if (!stillLegacy && !unfinished) {
    try {
      fs.writeFileSync(LAYOUT_MARKER, "2\n", { mode: 0o600 });
    } catch {
      /* best-effort — a missing marker only costs a re-scan */
    }
  }
  return moved;
}

export function readJson(p: string): any | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

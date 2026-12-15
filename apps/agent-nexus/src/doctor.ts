/**
 * `agent-nexus doctor [--json]` — a per-OS, per-provider self-check.
 *
 * Every finding is a {@link DoctorCheck} (`id, status, title, detail, fix?`);
 * the text output and `--json` render the same list. The exit code is 1 only
 * on a hard error (a provider with profiles but no binary). Read-only — it never
 * mutates a profile, and it never prints a credential or an env var's value.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { ROOT, activeFor, configDir, profileDir, identity, listProfiles, profileExists, readActiveCliRepair, readGuard, readLinkAutoConnect, sharesDefaultLogin } from "./profiles.js";
import { activeCliRecord } from "./active-cli-repair.js";
import { anxOnPathCheck } from "./anx-collision.js";
import { Provider, ProviderId, allProviders } from "./providers.js";
import { credentialStore } from "./credentials.js";
import { sharedLinkHealth } from "./share.js";
import { NEWEST_KNOWN_VERSION, readStatuslineCache, statuslineHealth, versionNewer, type StatuslineHealth } from "./statusline.js";
import { checkAuth, liveSessionPids, type AuthState } from "./api.js";
import { checkTooling, doctorToolingLine } from "./tooling.js";
import { readGuiSettings, type GuiSettings } from "./gui-settings.js";
import { agyKeychainState, type AgyKeychainState } from "./agy-keychain.js";
import { readAcpUnknown, type AcpUnknownCounts } from "./acp-unknown.js";
import { buildFreshness, buildFreshnessCheck, checkoutOf } from "./build-freshness.js";
import { readDaemonState } from "./daemon.js";
import { type AccountRow, checkAccounts, loginCommand } from "./accounts.js";
import { seatOf, seatProblems, sharedNativeProfiles, type SeatRefusal, type SeatRow } from "./browser-seat.js";
import { defaultBrowserDeps, type BrowserDeps } from "./browsers.js";
import { agentSeatProblems, agentSeatRefusalMessage, defaultAgentSeatDeps, inspectAgentSeatAt, type AgentSeatDeps, type AgentSeatInspection, type AgentSeatRefusal } from "./agent-seat.js";

export type CheckStatus = "ok" | "warn" | "error" | "info";

export interface DoctorCheck {
  id: string;
  status: CheckStatus;
  title: string;
  detail: string;
  fix?: string;
}

export interface DoctorReport {
  schema: 1;
  /** `ready` = nothing to do · `attention` = warnings · `blocked` = a hard error. */
  readiness: "ready" | "attention" | "blocked";
  platform: NodeJS.Platform;
  checks: DoctorCheck[];
}

/**
 * Env vars that make a provider CLI ignore the profile's login and use a key
 * or token from the environment instead (D5) — the same credential in every
 * profile, often billed per use. Only the NAMES are ever reported.
 */
export const AUTH_OVERRIDE_ENV: Record<string, ProviderId> = {
  ANTHROPIC_API_KEY: "claude",
  ANTHROPIC_AUTH_TOKEN: "claude",
  CLAUDE_CODE_OAUTH_TOKEN: "claude",
  OPENAI_API_KEY: "codex",
  CODEX_API_KEY: "codex",
  GEMINI_API_KEY: "antigravity",
  GOOGLE_API_KEY: "antigravity",
};

export function apiKeyOverrideCheck(env: NodeJS.ProcessEnv = process.env): DoctorCheck {
  const set = Object.keys(AUTH_OVERRIDE_ENV).filter((k) => typeof env[k] === "string" && env[k] !== "");
  if (set.length === 0) {
    return { id: "api-key-overrides", status: "ok", title: "No API-key overrides", detail: "No provider key or token is set in the environment, so each profile uses its own login." };
  }
  const which = set.map((k) => `${k} (${AUTH_OVERRIDE_ENV[k]})`).join(", ");
  return {
    id: "api-key-overrides",
    status: "warn",
    title: "API key overrides profile logins",
    detail: `${which} is set in the environment agent-nexus runs in. The provider uses it instead of the profile's login — the same credential in every profile, usually billed per use.`,
    fix: `Unset it in your shell profile (e.g. \`unset ${set[0]}\`) unless you mean to use a key.`,
  };
}

/** Is `agent-nexus` reachable on PATH (the shell wrapper and the GUI call it by name)? */
export function cliOnPathCheck(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (p: string) => boolean = fs.existsSync): DoctorCheck {
  const dirs = (env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : ":").filter(Boolean);
  const names = platform === "win32" ? ["agent-nexus.cmd", "agent-nexus.exe", "agent-nexus"] : ["agent-nexus"];
  const hit = dirs.flatMap((d) => names.map((n) => path.join(d, n))).find(exists);
  return hit
    ? { id: "cli-on-path", status: "ok", title: "agent-nexus is on PATH", detail: hit }
    : {
        id: "cli-on-path",
        status: "warn",
        title: "agent-nexus is not on PATH",
        detail: "The shell wrapper and the desktop app call `agent-nexus` by name.",
        fix: "npm install -g @event4u/agent-nexus",
      };
}

function rcCandidates(home: string): string[] {
  return [
    path.join(home, ".zshrc"),
    path.join(home, ".bashrc"),
    path.join(home, ".bash_profile"),
    path.join(home, ".profile"),
    path.join(home, ".config", "fish", "config.fish"),
    path.join(home, "Documents", "PowerShell", "Microsoft.PowerShell_profile.ps1"),
    path.join(home, "Documents", "WindowsPowerShell", "Microsoft.PowerShell_profile.ps1"),
  ];
}

export function shellIntegrationCheck(home: string = os.homedir(), read: (p: string) => string | null = readOrNull): DoctorCheck {
  const found = rcCandidates(home).find((f) => /agent-nexus\s+shellenv/.test(read(f) ?? ""));
  // A line Agent Switch wrote loads Nexus only while Switch is installed and passes it on.
  const viaSwitch = found ? undefined : rcCandidates(home).find((f) => /agent-switch\s+shellenv/.test(read(f) ?? ""));
  if (viaSwitch) {
    return {
      id: "shell-integration",
      status: "info",
      title: "Shell integration loads through Agent Switch",
      detail: `${viaSwitch} runs \`agent-switch shellenv\`, which reaches Agent Nexus only while Agent Switch is installed beside it.`,
      fix: "Run `agent-nexus shellenv install` to add Agent Nexus's own line.",
    };
  }
  return found
    ? { id: "shell-integration", status: "ok", title: "Shell integration installed", detail: `Loaded from ${found}.` }
    : {
        id: "shell-integration",
        status: "warn",
        title: "Shell integration not found",
        detail: "Without it, `claude`/`codex`/`agy` in a terminal ignore the active profile and folder rules. (Checked the usual zsh, bash, fish and PowerShell profile files.)",
        fix: 'Run `agent-nexus shellenv install` — it adds `eval "$(agent-nexus shellenv)"` (or your shell\'s equivalent) to your shell profile.',
      };
}

/** The agent-config link (road-to-the-agent-config-link): informational only —
 *  both tools are optional and either setting is a valid choice. */
/** What the shell wrapper calls on each prompt (`<root>/active-cli`). Naming Agent Switch's
 *  installed CLI while Nexus (the one running doctor) is installed costs a Node start per prompt. */
export function activeCliCheck(record: { cli: string | null; switchCli: boolean }, repairOn: boolean): DoctorCheck {
  const id = "active-cli";
  if (record.switchCli) {
    return {
      id,
      status: "warn",
      title: "Terminals call Agent Switch's CLI",
      detail: `active-cli names ${record.cli}, which passes every command on to Agent Nexus: each prompt starts one extra Node process. active-cli-repair is ${repairOn ? "on, so the next command passed on fixes it" : "off"}.`,
      fix: "agent-nexus activate (or agent-nexus active-cli-repair on, to fix it at the next prompt)",
    };
  }
  if (record.cli === null) return { id, status: "info", title: "No CLI recorded for terminals yet", detail: "The shell wrapper finds agent-nexus on PATH until a CLI is activated.", fix: "agent-nexus activate" };
  return { id, status: "ok", title: "Terminals call Agent Nexus directly", detail: record.cli };
}

export function agentConfigLinkCheck(enabled: boolean, agentConfigPresent: boolean): DoctorCheck {
  const id = "agent-config-link";
  if (!enabled) return { id, status: "info", title: "agent-config link off", detail: "agent-config does not connect; `mcp serve` offers no tools.", fix: "agent-nexus link on" };
  if (!agentConfigPresent) return { id, status: "info", title: "agent-config link on, agent-config not installed", detail: "Nothing connects until agent-config is installed." };
  return { id, status: "ok", title: "agent-config link on", detail: "agent-config can read limits and ask to switch through `agent-nexus mcp serve`; you decide every move." };
}

/** What the ACP bridge did not understand, per agent, with counts (road-to-parts-that-say-what-they-can-do 2.2).
 *  Informational: the chat still works; a kind seen often is a reason to teach the bridge. Null when nothing was seen. */
export function acpUnknownCheck(counts: AcpUnknownCounts): DoctorCheck | null {
  const rows = Object.entries(counts).map(([agent, kinds]) => `${agent}: ${Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ×${n}`).join(", ")}`);
  if (!rows.length) return null;
  return { id: "acp-unknown", status: "info", title: "ACP agents sent things the bridge does not understand", detail: rows.join("; ") };
}

export function autostartCheck(s: GuiSettings): DoctorCheck {
  const a = s.autostart;
  if (a.state === "enabled") {
    return { id: "autostart", status: "ok", title: "Starts at login", detail: a.by === "user" ? "Turned on by you." : "On by default since the first launch." };
  }
  if (a.state === "disabled") {
    return { id: "autostart", status: "info", title: "Does not start at login", detail: "Turned off by you; updates keep it off." };
  }
  if (s.autostartDegraded) {
    return {
      id: "autostart",
      status: "warn",
      title: "Start at login could not be confirmed",
      detail: `The desktop app tried to turn it on but the system did not confirm it (${s.autostartDegraded.reason}). It retries on the next launch.`,
      fix: "Open the desktop app → Settings → turn on start at login.",
    };
  }
  return { id: "autostart", status: "info", title: "Start at login not set up yet", detail: "The desktop app turns it on at its first launch (default on)." };
}

export function antigravityOsCheck(platform: NodeJS.Platform = process.platform): DoctorCheck {
  return platform === "darwin"
    ? { id: "antigravity-os", status: "ok", title: "Antigravity supported on this OS", detail: "Per-profile keychain and account readout work on macOS." }
    : {
        id: "antigravity-os",
        status: "warn",
        title: "Antigravity is only partly supported here",
        detail: `On ${platform} agent-nexus isolates agy's HOME per profile but cannot read which account is signed in or seed a per-profile keychain — both are macOS-only today.`,
      };
}

/** Antigravity profile keychains still on the empty password (D5). */
export function agyKeychainPasswordCheck(rows: { name: string; state: AgyKeychainState }[]): DoctorCheck {
  const empty = rows.filter((r) => r.state === "empty").map((r) => r.name);
  if (empty.length === 0) {
    return { id: "agy-keychain-password", status: "ok", title: "Antigravity keychains are password-protected", detail: "Each profile keychain's password is kept in your login keychain." };
  }
  return {
    id: "agy-keychain-password",
    status: "warn",
    title: "Antigravity keychain without a password",
    detail: `${empty.join(", ")}: the profile keychain still has an empty password, so anyone who can read the profile folder can open agy's login token.`,
    fix: `Run \`agent-nexus run ${empty[0]} --provider antigravity\` once — it moves the keychain to a random password kept in your login keychain.`,
  };
}

/** Two profiles of one provider signed into the same account defeat the isolation. */
export function signInIsolationCheck(rows: { provider: ProviderId; name: string; identity: string | null }[]): DoctorCheck {
  const seen = new Map<string, string[]>();
  for (const r of rows) {
    if (!r.identity) continue;
    const k = `${r.provider}\u0000${r.identity.toLowerCase()}`;
    seen.set(k, [...(seen.get(k) ?? []), `${r.provider}/${r.name}`]);
  }
  const dupes = [...seen.values()].filter((v) => v.length > 1);
  if (dupes.length === 0) {
    return { id: "sign-in-isolation", status: "ok", title: "Each profile has its own account", detail: "No two profiles of one provider are signed into the same account (where the account is readable)." };
  }
  return {
    id: "sign-in-isolation",
    status: "warn",
    title: "Profiles share an account",
    detail: `Signed into the same account: ${dupes.map((d) => d.join(" + ")).join("; ")}. They share one set of usage limits.`,
    fix: "Sign one of them into a different account, or remove the duplicate.",
  };
}

/** The non-`own` rows of `accounts check`, one finding each. Unpinned is only
 *  info: every profile from before the pin starts so, and its next sign-in pins it. */
export function accountChecks(rows: AccountRow[]): DoctorCheck[] {
  return rows
    .filter((r) => r.verdict !== "own")
    .map((r) => {
      const bound = r.verdict === "lent" || r.verdict === "lease" || r.verdict === "stash-ends";
      return {
        id: `account-${r.provider}-${r.name}`,
        status: r.verdict === "unpinned" ? "info" : "warn",
        title: `${r.provider}/${r.name}: ${r.label}`,
        detail: r.pinned && r.stamped && r.pinned.toLowerCase() !== r.stamped.toLowerCase() ? `Pinned to ${r.pinned}; the store names ${r.stamped}.` : "",
        fix: bound ? "agent-nexus accounts repair" : loginCommand(r.provider, r.name),
      };
    });
}

const SEAT_PROBLEM: Record<SeatRefusal["code"], (r: SeatRefusal) => string> = {
  "seat-none": () => "no browser seat",
  "agent-browser-unbuilt": () => "seat is an Agent Browser profile (not supported yet)",
  "no-chromium": () => "no Chromium-family browser installed",
  "browser-missing": (r) => `seat browser ${(r as { browser: string }).browser} is not installed`,
  "own-folder-missing": (r) => `own browser folder ${(r as { path: string }).path} is gone`,
  "linked-profile-missing": (r) => `linked browser profile ${(r as { path: string }).path} is gone`,
  "brand-mismatch": (r) => `own folder made by ${(r as { createdBy: string }).createdBy} is set to open in ${(r as { asked: string }).asked}`,
};

/**
 * Browser seats (road-to-a-browser-that-opens-as-the-account 1.4): one row per
 * problem of a recorded seat, one per native profile two accounts of one
 * provider are linked to (DP-d). Healthy seats and accounts without one add nothing.
 */
export function browserSeatChecks(rows: SeatRow[], dirOf: (p: ProviderId, name: string) => string, deps: BrowserDeps): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  for (const r of rows) {
    if (!r.seat) continue;
    const problems = seatProblems(r.seat, dirOf(r.provider, r.name), deps);
    if (problems.length === 0) continue;
    const flag = r.provider === "claude" ? "" : ` --provider ${r.provider}`;
    const fix = problems.some((x) => x.code === "linked-profile-missing") ? `agent-nexus browser unlink ${r.name}${flag}` : `agent-nexus browser new-folder ${r.name}${flag}`;
    checks.push({ id: `browser-seat-${r.provider}-${r.name}`, status: "warn", title: `${r.provider}/${r.name}: browser seat cannot open`, detail: problems.map((x) => SEAT_PROBLEM[x.code](x)).join("; "), fix });
  }
  for (const g of sharedNativeProfiles(rows)) {
    checks.push({
      id: `browser-seat-shared-${g.provider}-${g.browser}-${g.profileDirectory}`,
      status: "warn",
      title: `Two ${g.provider} accounts on one ${g.browser} profile`,
      detail: `${g.names.join(", ")} are linked to "${g.profileDirectory}"; one browser profile holds one sign-in.`,
      fix: `agent-nexus browser unlink ${g.names[1]}${g.provider === "claude" ? "" : ` --provider ${g.provider}`}`,
    });
  }
  return checks;
}

export interface AgentSeatRow {
  provider: ProviderId;
  name: string;
  /** The account's user seat, so the agent folder is checked against it. */
  seat: SeatRow["seat"];
  agent: AgentSeatInspection;
}

/**
 * Agent seats (road-to-a-browser-the-agent-enters-by-its-own-door 2.1): one warn
 * row per problem — a refused record field, then each guard — with the command
 * that fixes it. Accounts without an agent seat and healthy ones add nothing.
 */
export function agentSeatChecks(rows: AgentSeatRow[], dirOf: (p: ProviderId, name: string) => string, deps: AgentSeatDeps): DoctorCheck[] {
  const checks: DoctorCheck[] = [];
  // Every account's user seat, so an agent folder is never another account's either.
  const others = rows.map((r) => ({ account: `${r.provider}/${r.name}`, dir: dirOf(r.provider, r.name), seat: r.seat, unreadable: false }));
  for (const r of rows) {
    const problems: AgentSeatRefusal[] = [];
    if (r.agent.refused) problems.push(r.agent.refused);
    if (r.agent.seat) problems.push(...agentSeatProblems(r.agent.seat, dirOf(r.provider, r.name), r.seat, deps, others));
    const target = `${r.name}${r.provider === "claude" ? "" : ` --provider ${r.provider}`}`;
    for (const x of problems) {
      checks.push({
        id: `agent-seat-${r.provider}-${r.name}-${x.code}`,
        status: "warn",
        title: `${r.provider}/${r.name}: agent seat ${x.code === "act-refused" || x.code === "origin-refused" ? "origin refused" : "cannot be used"}`,
        detail: agentSeatRefusalMessage(x, `${r.provider}/${r.name}`, target),
        fix:
          x.code === "agent-folder-missing"
            ? `agent-nexus browser agent-seat open ${target}`
            : x.code === "act-refused" || x.code === "origin-refused"
              ? `agent-nexus browser agent-seat origins rm ${r.name} '${x.origin.replace(/'/g, "")}'${r.provider === "claude" ? "" : ` --provider ${r.provider}`}`
              : `agent-nexus browser agent-seat remove ${target}`,
      });
    }
  }
  return checks;
}

function readOrNull(p: string): string | null {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

function binaryOnPath(binary: string): "yes" | "no" | "error" {
  // Timeout so a hung binary can't hang the doctor.
  const probe = spawnSync(binary, ["--version"], { stdio: "ignore", timeout: 5000 });
  if ((probe.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") return "no";
  if (probe.error) return "error";
  return "yes";
}

function credentialReadable(p: Provider, name: string): boolean {
  const cfg = p.configDirFor(configDir(p.id, name));
  if (p.id === "claude") return credentialStore().read(cfg) !== null;
  try {
    fs.accessSync(p.credentialPath(cfg));
    return true;
  } catch {
    return false;
  }
}

async function providerChecks(checks: DoctorCheck[]): Promise<void> {
  for (const p of allProviders()) {
    const names = listProfiles(p.id);
    const onPath = binaryOnPath(p.binary);
    const addHint = `agent-nexus add <name>${p.id === "claude" ? "" : ` --provider ${p.id}`}`;

    if (onPath === "no") {
      checks.push(
        names.length > 0
          ? { id: `binary-${p.id}`, status: "error", title: `\`${p.binary}\` not on PATH`, detail: `${names.length} ${p.id} profile(s) exist but the CLI is missing.`, fix: `Install ${p.id}, or link it: agent-nexus providers link --provider ${p.id} --path <path>` }
          : { id: `binary-${p.id}`, status: "info", title: `\`${p.binary}\` not on PATH`, detail: `No ${p.id} profiles yet — fine unless you use ${p.id}.` },
      );
      continue;
    }
    checks.push(
      onPath === "error"
        ? { id: `binary-${p.id}`, status: "warn", title: `Could not probe \`${p.binary} --version\``, detail: "The binary exists but did not answer." }
        : { id: `binary-${p.id}`, status: "ok", title: `\`${p.binary}\` is on PATH`, detail: "" },
    );

    if (names.length === 0) {
      checks.push({ id: `profiles-${p.id}`, status: "info", title: `No ${p.id} profiles yet`, detail: "", fix: addHint });
      continue;
    }
    checks.push({ id: `profiles-${p.id}`, status: "ok", title: `${names.length} ${p.id} profile(s)`, detail: names.join(", ") });

    const active = activeFor(p.id);
    if (active && !profileExists(p.id, active)) {
      checks.push({ id: `active-${p.id}`, status: "warn", title: `Active ${p.id} profile "${active}" no longer exists`, detail: "", fix: `agent-nexus use <name>${p.id === "claude" ? "" : ` --provider ${p.id}`}` });
    }
    // Login validity (Claude only): probe readable credentials in parallel.
    // Read-only; offline / transient degrades to a neutral note, never a WARN.
    const authByName = new Map<string, AuthState>();
    if (p.id === "claude") {
      const readable = names.filter((n) => credentialReadable(p, n));
      const states = await Promise.all(readable.map((n) => checkAuth(p.configDirFor(configDir(p.id, n)))));
      readable.forEach((n, i) => authByName.set(n, states[i]));
    }
    for (const n of names) {
      const id = `login-${p.id}-${n}`;
      const run = `agent-nexus run ${n}${p.id === "claude" ? "" : ` --provider ${p.id}`}`;
      if (!credentialReadable(p, n)) {
        checks.push({ id, status: "warn", title: `${p.id}/${n}: no readable login`, detail: "", fix: `${run} and sign in` });
        continue;
      }
      const auth = authByName.get(n);
      if (auth === "expired") checks.push({ id, status: "warn", title: `${p.id}/${n}: login expired`, detail: "", fix: `${run} and /login again` });
      else if (auth === "ok") checks.push({ id, status: "ok", title: `${p.id}/${n}: login valid`, detail: "" });
      else checks.push({ id, status: "ok", title: `${p.id}/${n}: login stored`, detail: p.id === "claude" ? "Not verified — offline?" : "" });
    }
  }
}

/** Profiles that share their login with the default install: agent-nexus
 *  never refreshes or balances onto them; a separate sign-in ends that. */
/** The account the provider's own default install is signed into, where it can
 *  be read without touching a credential (Antigravity's needs the keychain). */
function defaultIdentity(p: Provider): string | null {
  if (p.id === "antigravity") return null;
  // Claude keeps .claude.json in the home dir, next to (not inside) ~/.claude.
  return p.readIdentity(p.id === "claude" ? os.homedir() : p.defaultConfigDir());
}

export function sharedLoginCheck(
  rows: { provider: ProviderId; name: string }[],
  likely: { provider: ProviderId; name: string }[] = [],
): DoctorCheck {
  if (!rows.length && !likely.length) return { id: "shared-login", status: "ok", title: "No profile shares its login with the default install", detail: "" };
  const key = (r: { provider: ProviderId; name: string }) => `${r.provider}/${r.name}`;
  const flag = (p: ProviderId) => (p === "claude" ? "" : ` --provider ${p}`);
  const parts: string[] = [];
  if (rows.length) {
    parts.push(
      `${rows.map(key).join(", ")} — imported with the default install's credential. agent-nexus never refreshes ${rows.length === 1 ? "it" : "them"} (that would sign the other side out) and never starts ${rows.length === 1 ? "it" : "them"} by balancing.`,
    );
  }
  // Imports from before the marker existed: same account as the default install.
  if (likely.length) {
    parts.push(
      `${likely.map(key).join(", ")} may share ${likely.length === 1 ? "its" : "their"} login with the default install (same account, no mark) — if imported, mark ${likely.length === 1 ? "it" : "them"}; if signed in on ${likely.length === 1 ? "its" : "their"} own, ignore this.`,
    );
  }
  const n = rows.length + likely.length;
  return {
    id: "shared-login",
    status: "warn",
    title: rows.length ? `${n === 1 ? "A profile shares" : `${n} profiles share`} the default install's login` : "A profile may share the default install's login",
    detail: parts.join(" "),
    fix: rows.length ? `agent-nexus login ${rows[0].name}${flag(rows[0].provider)}` : `agent-nexus mark-shared ${likely[0].name}${flag(likely[0].provider)}`,
  };
}

/** The statusline quota check for one profile, or null when it was never turned on. Pure. */
export function statuslineCheck(name: string, health: StatuslineHealth, version: string | null): DoctorCheck | null {
  const id = `statusline-${name}`;
  if (health === "off") return null;
  if (health === "displaced") {
    return { id, status: "warn", title: `claude/${name}: statusline displaced`, detail: "another statusLine replaced Agent Nexus's after it was turned on; it is kept, and this account's usage is polled again.", fix: `agent-nexus statusline off ${name}` };
  }
  if (health === "missing") {
    return { id, status: "warn", title: `claude/${name}: statusline missing`, detail: "the statusLine entry Agent Nexus added is gone; this account's usage is polled again.", fix: `agent-nexus statusline on ${name}` };
  }
  if (version && versionNewer(version, NEWEST_KNOWN_VERSION)) {
    return { id, status: "info", title: `claude/${name}: statusline present`, detail: `Claude Code ${version} is newer than ${NEWEST_KNOWN_VERSION}, the newest version whose statusLine payload was checked; the poll still covers any gap.` };
  }
  return { id, status: "ok", title: `claude/${name}: statusline present`, detail: "" };
}

export async function collectDoctorReport(): Promise<DoctorReport> {
  const checks: DoctorCheck[] = [];
  checks.push(cliOnPathCheck());
  checks.push(anxOnPathCheck());
  checks.push(shellIntegrationCheck());
  checks.push(activeCliCheck(activeCliRecord(ROOT), readActiveCliRepair()));
  checks.push(autostartCheck(readGuiSettings()));
  checks.push(apiKeyOverrideCheck());
  checks.push(antigravityOsCheck());
  if (process.platform === "darwin") {
    const agy = listProfiles("antigravity").map((n) => ({ name: n, state: agyKeychainState(configDir("antigravity", n)) }));
    if (agy.length > 0) checks.push(agyKeychainPasswordCheck(agy));
  }

  await providerChecks(checks);

  const identities = allProviders().flatMap((p) => listProfiles(p.id).map((n) => ({ provider: p.id, name: n, identity: identity(p.id, n) })));
  checks.push(signInIsolationCheck(identities));
  const defaults = new Map(allProviders().map((p) => [p.id, defaultIdentity(p)]));
  checks.push(
    sharedLoginCheck(
      identities.filter((r) => sharesDefaultLogin(r.provider, r.name)),
      identities.filter((r) => !sharesDefaultLogin(r.provider, r.name) && r.identity !== null && r.identity === defaults.get(r.provider)),
    ),
  );

  checks.push(...accountChecks(checkAccounts()));
  const seatRows = allProviders().flatMap((p) => listProfiles(p.id).map((n) => ({ provider: p.id, name: n, seat: seatOf(p.id, n) })));
  checks.push(...browserSeatChecks(seatRows, profileDir, defaultBrowserDeps(os.homedir())));
  checks.push(...agentSeatChecks(seatRows.map((r) => ({ ...r, agent: inspectAgentSeatAt(profileDir(r.provider, r.name)) })), profileDir, defaultAgentSeatDeps(os.homedir())));

  // Share-link health (Claude-config sharing).
  for (const n of listProfiles("claude")) {
    const health = sharedLinkHealth(configDir("claude", n));
    if (health.length === 0) continue;
    const forked = health.filter((h) => h.state === "forked").map((h) => h.name);
    const missing = health.filter((h) => h.state === "missing").map((h) => h.name);
    if (forked.length === 0 && missing.length === 0) {
      checks.push({ id: `share-${n}`, status: "ok", title: `claude/${n}: ${health.length} shared link(s) intact`, detail: "" });
    } else {
      const parts = [forked.length ? `forked: ${forked.join(", ")}` : "", missing.length ? `missing: ${missing.join(", ")}` : ""].filter(Boolean);
      checks.push({ id: `share-${n}`, status: "warn", title: `claude/${n}: shared links drifted`, detail: parts.join("; "), fix: "agent-nexus share sync" });
    }
  }

  // Statusline quota (ADR-011): only where it was turned on.
  for (const n of listProfiles("claude")) {
    const check = statuslineCheck(n, statuslineHealth(configDir("claude", n), profileDir("claude", n)), readStatuslineCache(profileDir("claude", n))?.version ?? null);
    if (check) checks.push(check);
  }

  // Single-load guard: the policy, and whether any profile is doubled RIGHT NOW.
  const policy = readGuard();
  checks.push({ id: "guard", status: policy === "off" ? "warn" : "ok", title: `Single-load guard: ${policy}`, detail: policy === "off" ? "A profile can be loaded twice." : "" });
  const doubled: string[] = [];
  for (const p of allProviders()) {
    if (!p.hasLiveSessionSignal) continue;
    for (const n of listProfiles(p.id)) {
      const count = liveSessionPids(configDir(p.id, n)).length;
      if (count > 1) doubled.push(`${p.id}/${n} (${count} sessions)`);
    }
  }
  if (doubled.length > 0) {
    checks.push({ id: "guard-doubled", status: "warn", title: "A profile is loaded more than once", detail: `${doubled.join(", ")} — they share one account's rate limits.` });
  }

  // Ecosystem tooling (agent-config + rtk) — both optional, so never an error.
  const tooling = checkTooling({ ids: ["agent-config", "rtk"] });
  for (const t of tooling) {
    checks.push({ id: `tooling-${t.id}`, status: t.healthy ? "ok" : "warn", title: doctorToolingLine(t), detail: "" });
  }
  checks.push(agentConfigLinkCheck(readLinkAutoConnect(), tooling.some((t) => t.id === "agent-config" && t.present)));
  const acpUnknown = acpUnknownCheck(readAcpUnknown());
  if (acpUnknown) checks.push(acpUnknown);

  // A dev checkout: does it, and the engine, run the code it holds?
  const checkout = process.argv[1] ? checkoutOf(process.argv[1]) : null;
  if (checkout) {
    const eb = readDaemonState()?.engineBuild;
    checks.push(buildFreshnessCheck(buildFreshness(checkout, eb && eb.checkout === checkout ? eb.builtAt : null)));
  }

  const readiness = checks.some((c) => c.status === "error") ? "blocked" : checks.some((c) => c.status === "warn") ? "attention" : "ready";
  return { schema: 1, readiness, platform: process.platform, checks };
}

const MARK: Record<CheckStatus, string> = { ok: "✅", warn: "⚠️", error: "❌", info: "ℹ️" };

export async function runDoctor(json = false): Promise<number> {
  const report = await collectDoctorReport();
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return report.readiness === "blocked" ? 1 : 0;
  }
  console.log(`agent-nexus doctor — platform ${process.platform}, node ${process.version}`);
  console.log(
    process.platform === "darwin"
      ? "  claude credential store: macOS Keychain (hashed per config dir), file fallback"
      : "  claude credential store: plaintext .credentials.json per profile",
  );
  console.log("");
  for (const c of report.checks) {
    console.log(`${MARK[c.status]}  ${c.title}${c.detail ? ` — ${c.detail}` : ""}`);
    if (c.fix) console.log(`     fix: ${c.fix}`);
  }
  console.log(`\n  profile root: ${ROOT}`);
  console.log("");
  const blocked = report.readiness === "blocked";
  console.log(`${blocked ? MARK.error : MARK.ok}  ${blocked ? "doctor found a blocking problem (see above)." : "no blocking problems."}`);
  return blocked ? 1 : 0;
}

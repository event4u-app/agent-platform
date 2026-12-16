/**
 * IPC layer: the GUI drives the `agent-nexus` binary through its `--json`
 * contract and never re-implements profile logic. Thin wrappers only — the
 * testable reshaping lives in transforms.ts.
 */

import { invoke } from "@tauri-apps/api/core";
import { Command } from "./cli-command.js";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { enable as autostartEnable, disable as autostartDisable, isEnabled as autostartIsEnabled } from "@tauri-apps/plugin-autostart";
import type { ProfileRow, StatusJson, ProviderId, ProfileLabel, AutoSwitchTag, UsageSnapshot, ProvidersStatus, ProviderSurface, SessionRow, SessionPreview } from "./transforms.js";
import type { AppNotification, NotificationKind } from "./notifications.js";
import { parseMutedNotices, type NoticeCategory } from "./notice-category.js";
import {
  parseAgents,
  parseRemote,
  parseChanges,
  parseChangesExtra,
  type ChangesExtra,
  parseEngine,
  parseHistory,
  parseHostList,
  parseLibrary,
  parseOpenTargets,
  parsePrStatus,
  type AgentsList,
  type RemoteState,
  type EngineHealth,
  type HistoryRow,
  type HostList,
  type LibraryList,
  type OpenTargetsGlobal,
  type PrStatus,
} from "./v3/adapter/feeds.js";
type ChangedFileRow = ReturnType<typeof parseChanges>[number];
import { getLang, t } from "./i18n/index.js";
import { parseAgentConfigVersion } from "./agent-config.js";
import { entryFromShown, parseHand, parseList, parseShown, parseStatus, spaceAddArgs, spaceFailure, spaceHandArgs, type SpaceAnswer, type SpaceCaptureKind, type SpaceEntry, type SpaceHand, type SpaceIntent, type SpaceList, type SpaceShown, type SpaceStatus, type SpaceTaint } from "./space-bridge.js";
import { describeCall, errorLine, recentAction, recordDebug } from "./debug-log.js";
import { parseClaudeSettings, type ClaudeSettingsStatus } from "./claude-settings.js";
import type { BubbleAction } from "./pet/model.js";
import { getPetPresence, getPetWelcomed, setPetWelcomedFlag } from "./settings-store.js";
import {
  LEGACY_AUTOSTART_KEY,
  reconcileAutostart,
  setAutostartPreference,
  type AutostartDeps,
  type AutostartPref,
  type AutostartStatus,
} from "./autostart.js";
import { claimPetWelcome as claimPetWelcomeWith } from "./pet/welcome.js";
import type { AcApiResponse, AcError, AcStatus, ActivityEntry, ActivityEntryKind, AutoSwitch, AutoSwitchMap, DesktopInstanceRow, DoctorCheckRow, FollowStatus, FollowTarget, GuardPolicy, GuardStatus, LauncherRow, NotifyConfig, PoolListRow, PoolProposal, PoolRow, SwitchRequestRow, ToolingEntry, ToolingId, ToolingIdentity, UsageHistoryProfile, UsageHistorySample } from "./vendor/protocol/index.js";
export type { AcApiResponse, AcError, AcStatus, ActivityEntry, ActivityEntryKind, AutoSwitch, AutoSwitchMap, DesktopInstanceRow, DoctorCheckRow, FollowStatus, FollowTarget, GuardPolicy, GuardStatus, LauncherRow, NotifyConfig, PoolListRow, PoolProposal, PoolRow, SwitchRequestRow, ToolingEntry, ToolingId, ToolingIdentity, UsageHistoryProfile, UsageHistorySample } from "./vendor/protocol/index.js";

function currentLabel(): string {
  try {
    return getCurrentWebviewWindow().label;
  } catch {
    return "main"; // not in Tauri (tests)
  }
}

/** `agent-nexus <args>`. Rust runs it only when src-tauri/cli-allowlist.json
 *  lists it for the calling window (the tray holds a read-only list); anything
 *  else fails closed. */
function cli(args: string[]) {
  const cmd = Command.create("agent-nexus", args);
  // Debug log: every failure, and every success that changed something (a read that polls is left out).
  // A proxy, so the command itself is never changed; its other methods run on it as before.
  const execute = async () => {
    const t0 = Date.now();
    const { what, key, read } = describeCall(args);
    try {
      const out = await cmd.execute();
      const refused = jsonRefusal(out.stdout);
      const failed = out.code !== 0 || refused !== null;
      // A failure always; a success only as the outcome of something the person just did (the rest is polling).
      // The owner-question calls carry another party's text (a title) in their output: none of it reaches the log.
      // Space calls carry the owner's own entry text: the log keeps the bridge's reason code, never a message.
      const error = OWNER_QUESTION_CALL(args) ? ownerQuestionError(refused) : SPACE_CALL(args) ? spaceLogError(out.stdout) : refused || errorLine(out.stderr) || lastLine(out.stdout);
      if (failed || (!read && recentAction())) recordDebug({ kind: "call", what, key, ok: !failed, ms: Date.now() - t0, ...(failed ? { error, detail: { code: out.code ?? -1 } } : {}) });
      return out;
    } catch (e) {
      recordDebug({ kind: "call", what, key, ok: false, ms: Date.now() - t0, error: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  };
  return new Proxy(cmd, {
    get(target, prop) {
      if (prop === "execute") return execute;
      const v: unknown = Reflect.get(target, prop, target);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

const OWNER_QUESTION_CALL = (args: string[]): boolean => args[0] === "needs" && (args[1] === "questions" || args[1] === "question-open");
/** What the log may keep of a failed owner-question call: one of the CLI's own short codes, never its text. */
function ownerQuestionError(refused: string | null): string {
  return refused !== null && /^(bad-args|unknown-tree|gone|not-installed|launch-failed|git-failed|missing)$/.test(refused) ? refused : "failed";
}

const SPACE_CALL = (args: string[]): boolean => args[0] === "space";
/** What the log may keep of a failed Space call: the bridge's short reason, never its message. */
function spaceLogError(stdout: string | undefined): string {
  try {
    const reason = (JSON.parse(stdout ?? "") as { error?: { reason?: unknown } }).error?.reason;
    return typeof reason === "string" && /^(usage|not-installed|timeout|failed|not-json|contract)$/.test(reason) ? reason : "failed";
  } catch {
    return "failed";
  }
}

/** A `--json` answer that says it did not work (`{"ok": false, "error": ...}`): its message, else null. */
function jsonRefusal(stdout: string | undefined): string | null {
  const line = lastLine(stdout);
  if (!line.startsWith("{") || !line.includes('"ok":false')) return null;
  try {
    const o = JSON.parse(line) as { ok?: boolean; error?: string };
    return o.ok === false ? String(o.error ?? "refused") : null;
  } catch {
    return null;
  }
}

/** The last non-empty line of a command's output: where its error message is. */
function lastLine(s: string | undefined): string {
  return (s ?? "").trim().split("\n").pop() ?? "";
}

/** The attention queue (`agent-nexus needs --json`), with the resolved items
 *  newest first. */
export async function listNeeds(): Promise<{ items: import("./v3/needs.js").NeedItem[]; away: import("./v3/needs.js").AwayDigest | null; history: HistoryRow[] }> {
  const o = JSON.parse(await runCli(["needs", "--json"]));
  return { items: Array.isArray(o.items) ? o.items : [], away: o.away ?? null, history: parseHistory(o.history) };
}

/** One owner question as `needs questions --json` gives it (condition 2: the title is untrusted plain text, kept in memory only). */
export interface OwnerQuestion { id: string; title: string; trees: { path: string; branch: string | null; nth?: number }[] }
export interface OwnerQuestionRepo {
  repo: string;
  name: string;
  questions: OwnerQuestion[];
  unreadable: { path: string; branch: string | null; reason: string }[];
  error?: string;
}
export interface OwnerQuestions { count: number; repos: OwnerQuestionRepo[] }

const str = (x: unknown): string => (typeof x === "string" ? x : "");
const branchOf = (x: unknown): string | null => (typeof x === "string" ? x : null);

/** `needs questions --json`: the open questions in the owner's repositories. A CLI without the command reads as no
 *  questions (older-cli.ts); any other failure throws, so the feed keeps what it last read. */
export async function listOwnerQuestions(): Promise<OwnerQuestions> {
  let raw: string;
  try {
    raw = await runCli(["needs", "questions", "--json"]);
  } catch (e) {
    if (e instanceof CliLacksCommand) return { count: 0, repos: [] };
    throw e;
  }
  const o = JSON.parse(raw) as { repos?: unknown };
  const repos: OwnerQuestionRepo[] = (Array.isArray(o.repos) ? o.repos : []).map((r: Record<string, unknown>) => ({
    repo: str(r.repo),
    name: str(r.name) || str(r.repo),
    questions: (Array.isArray(r.questions) ? r.questions : []).map((q: Record<string, unknown>) => ({
      id: str(q.id),
      title: str(q.title),
      trees: (Array.isArray(q.trees) ? q.trees : []).map((w: Record<string, unknown>) => ({ path: str(w.path), branch: branchOf(w.branch), ...(typeof w.nth === "number" && Number.isInteger(w.nth) && w.nth > 0 ? { nth: w.nth } : {}) })),
    })),
    unreadable: (Array.isArray(r.unreadable) ? r.unreadable : []).map((u: Record<string, unknown>) => ({ path: str(u.path), branch: branchOf(u.branch), reason: str(u.reason) })),
    ...(typeof r.error === "string" ? { error: r.error } : {}),
  }));
  return { count: repos.reduce((n, r) => n + r.questions.length, 0), repos };
}

/** `needs question-open --tree <path> --id <OQ-N> [--nth N] --json`: opens the entry in the editor. Only the path, the id
 *  and the occurrence leave here, never the title. `--nth` goes along only for a second or later occurrence of the id.
 *  A refusal throws with the CLI's error. */
export async function openOwnerQuestion(tree: string, id: string, nth?: number): Promise<void> {
  const out = await cli(["needs", "question-open", "--tree", tree, "--id", id, ...(nth !== undefined && Number.isInteger(nth) && nth > 1 ? ["--nth", String(nth)] : []), "--json"]).execute();
  const refused = jsonRefusal(out.stdout);
  if (out.code !== 0 || refused !== null) throw new Error(refused ?? (lastLine(out.stderr) || "agent-nexus needs question-open failed"));
}

// ---- Agent Space (road-to-a-memory-that-travels-with-its-owner 3.1–3.3; src/commands/space.ts) ----
// One `space … --json` call per read or action. The answers are entry text of the owner's own: returned to the page
// that asked, never kept here, never logged (spaceLogError).

/** The JSON object a Space call printed, whatever its exit (the bridge answers in JSON on failure too). */
function spaceJson(stdout: string | undefined): Record<string, unknown> | null {
  try {
    const o = JSON.parse((stdout ?? "").trim()) as unknown;
    return o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function spaceAnswer<T>(out: { code: number | null; stdout?: string; stderr?: string }, args: string[], parse: (json: unknown) => T): SpaceAnswer<T> {
  const json = spaceJson(out.stdout);
  if (!json) return { ok: false, error: lacksCommand(out, args) !== null ? { reason: "lacking", message: "" } : { reason: out.code === 0 ? "not-json" : "failed", message: "" } };
  if (out.code !== 0 || json.error !== undefined) return { ok: false, error: spaceFailure(json) };
  return { ok: true, value: parse(json) };
}

async function runSpace<T>(args: string[], parse: (json: unknown) => T): Promise<SpaceAnswer<T>> {
  try {
    return spaceAnswer(await cli(args).execute(), args, parse);
  } catch {
    return { ok: false, error: { reason: "failed", message: "" } };
  }
}

/** `space status --json`: whether Agent Space is installed (not installed is an answer, not a failure). */
export const spaceStatus = (): Promise<SpaceAnswer<SpaceStatus>> => runSpace(["space", "status", "--json"], parseStatus);
/** `space list --json`: every entry of the default vault, without bodies. */
export const spaceList = (): Promise<SpaceAnswer<SpaceList>> => runSpace(["space", "list", "--json"], parseList);
/** `space show <id> --json`: one entry with its body, taint and binding. */
export const spaceShow = (id: string): Promise<SpaceAnswer<SpaceShown>> => runSpace(["space", "show", id, "--json"], parseShown);
/** `space done|drop <id> --json`: the entry as it is now. */
export const spaceAct = (id: string, act: "done" | "drop"): Promise<SpaceAnswer<SpaceEntry>> => runSpace(["space", act, id, "--json"], (j) => entryFromShown(parseShown(j)));
/** `space hand <id> --repo <path> --as <intent> [--confirm --if-hash <sha256>] --json`: the preview without `confirm`;
 *  the copy with it, refused (exit 3) when the entry changed since the preview whose hash it carries. */
export const spaceHand = (id: string, repo: string, as: SpaceIntent, confirm?: { ifHash: string }): Promise<SpaceAnswer<SpaceHand>> => runSpace(spaceHandArgs(id, repo, as, confirm), parseHand);

/** `space add --kind k --title t [--taint session] --body-file - --json`: the body is written to the call's stdin,
 *  which then ends (the CLI reads it to its end); the body is never on argv. */
export async function spaceAdd(a: { kind: SpaceCaptureKind; title: string; body: string; taint?: SpaceTaint }): Promise<SpaceAnswer<SpaceEntry>> {
  const args = spaceAddArgs(a);
  const cmd = Command.create("agent-nexus", args);
  let out = "";
  let err = "";
  cmd.stdout.on("data", (d: string) => void (out += d));
  cmd.stderr.on("data", (d: string) => void (err += d));
  const closed = new Promise<number | null>((res) => cmd.on("close", (e) => res(e.code)));
  try {
    const child = await cmd.spawn();
    // A CLI without the command answers and exits without reading: a failed write leaves the answer to decide.
    try {
      await child.write(a.body);
      await child.end();
    } catch {
      /* the answer decides */
    }
  } catch {
    return { ok: false, error: { reason: "failed", message: "" } };
  }
  const code = await closed;
  // `close` can come before the last chunks of output: a moment for them, never longer.
  if (!spaceJson(out)) await new Promise((res) => setTimeout(res, LATE_OUTPUT_MS));
  return spaceAnswer({ code, stdout: out, stderr: err }, args, (j) => entryFromShown(parseShown(j)));
}

// ---- Agent Environment (road-to-environments-started-from-nexus 1.3; src/commands/environment.ts) ----
// One `environment … --json` call per read or action, each one shape of cli-allowlist.json. share and remove --data
// are not here: they come with roadmap 2.3, behind a native confirmation.

export type EnvironmentAnswer = { ok: true; value: Record<string, unknown> } | { ok: false; reason: string; message: string; code: number | null; detail?: Record<string, unknown> };
/** Where a folder-resolving call runs: a folder, or the start folder of a Nexus project. `treeDir` runs one manifest
 *  repository from a tree folder the product would not find itself (`--tree <repo>=<dir>`, only after a tree name). */
export type EnvironmentPlace = ({ dir: string } | { project: string }) & { tree?: string; treeDir?: { repo: string; dir: string } };
export type EnvironmentSurface = "nexus" | "nexus-tray";
export type EnvironmentSwitchState = "on" | "off" | "shared" | "own" | "built" | "watch";
export type EnvironmentSetting = "clock.lifetime" | "clock.retention" | "clock.share" | "clock.warning";

/** `actionResult`: an answer that carries its own `exit` (a named action) is a result, also when that exit is not 0. */
async function runEnvironment(args: string[], actionResult = false): Promise<EnvironmentAnswer> {
  let out: { code: number | null; stdout?: string; stderr?: string };
  try {
    out = await cli(args).execute();
  } catch (e) {
    return { ok: false, reason: "failed", message: e instanceof Error ? e.message : String(e), code: null };
  }
  const json = spaceJson(out.stdout);
  if (!json) return { ok: false, reason: lacksCommand(out, args) !== null ? "lacking" : out.code === 0 ? "not-json" : "failed", message: "", code: out.code };
  const error = json.error && typeof json.error === "object" ? (json.error as Record<string, unknown>) : null;
  if (actionResult && !error && typeof json.exit === "number") return { ok: true, value: json };
  if (out.code !== 0 || error) return { ok: false, reason: typeof error?.reason === "string" ? error.reason : "failed", message: typeof error?.message === "string" ? error.message : "", code: out.code, ...(error ? { detail: error } : {}) };
  return { ok: true, value: json };
}

const placeArgs = (p: EnvironmentPlace): string[] => [
  ...("dir" in p ? ["--dir", p.dir] : ["--project", p.project]),
  ...(p.tree ? ["--tree", p.tree, ...(p.treeDir && "dir" in p ? ["--tree", `${p.treeDir.repo}=${p.treeDir.dir}`] : [])] : []),
];
const surfaceArgs = (surface?: EnvironmentSurface): string[] => (surface ? ["--surface", surface] : []);
/**
 * Where an act runs (road-to-environments-wherever-they-run 3.2): every act on an environment names its machine,
 * `local` for this one, so the product's setting machine.default never redirects a window's act.
 */
const whereArgs = (machine?: string): string[] => ["--machine", machine ?? "local"];
/** What `environment machine add` takes: a machine over an SSH alias, or a simulated one on a real machine. */
export type EnvironmentMachineAdd =
  | { kind: "ssh"; name: string; tier: string; ssh: string }
  | { kind: "simulated"; name: string; tier: string; on: string; memory: string | null; cpus: string | null };

/** `environment version --json`: whether Agent Environment is installed (not installed is an answer). */
export const environmentVersion = (): Promise<EnvironmentAnswer> => runEnvironment(["environment", "version", "--json"]);
/** `environment status [--project p] [--tree t] [--surface s] --json`: every environment of the machine, or a project's. */
export const environmentStatus = (o: { project?: string; tree?: string; surface?: EnvironmentSurface } = {}): Promise<EnvironmentAnswer> =>
  runEnvironment(["environment", "status", ...(o.project ? ["--project", o.project] : []), ...(o.tree ? ["--tree", o.tree] : []), ...surfaceArgs(o.surface), "--json"]);
/** `environment status --all-machines [--surface s] --json`: every machine's environments, each with its machine (1.4). */
export const environmentStatusAll = (o: { surface?: EnvironmentSurface } = {}): Promise<EnvironmentAnswer> => runEnvironment(["environment", "status", "--all-machines", ...surfaceArgs(o.surface), "--json"]);
/** `environment status <env> [--services] [--surface s] --machine m --json`. `services`: the state per part and the values each
 *  switch takes (an engine reading per environment, so only on demand, never in the window's 30 s reading). */
export const environmentStatusOne = (env: string, surface?: EnvironmentSurface, services = false, machine?: string): Promise<EnvironmentAnswer> =>
  runEnvironment(["environment", "status", env, ...(services ? ["--services"] : []), ...surfaceArgs(surface), ...whereArgs(machine), "--json"]);
/** `environment whoami --json`: whether this window's calls count as a person's. */
export const environmentWhoami = (): Promise<EnvironmentAnswer> => runEnvironment(["environment", "whoami", "--json"]);
/** One service name that more than one project answers to on a shared network. */
export interface EnvironmentCollision {
  alias: string;
  network: string;
  projects: string[];
  services: string[];
}
/** `check`: off when the project switched the check off; null when the folder has no environment. */
export interface EnvironmentCollisions {
  environment: string | null;
  check: "on" | "off" | null;
  collisions: EnvironmentCollision[];
}
export type EnvironmentCollisionsAnswer = { ok: true; value: EnvironmentCollisions } | { ok: false; reason: string; message: string; code: number | null };
/** The answer when the reading itself threw. */
export const COLLISIONS_UNREAD: EnvironmentCollisionsAnswer = { ok: false, reason: "failed", message: "", code: null };

const texts = (v: unknown): string[] | null => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string" && s !== "") : null);

/** The answer of `environment collisions --json`, or null when it is not one; a malformed entry is dropped. */
export function parseCollisions(json: Record<string, unknown>): EnvironmentCollisions | null {
  const { environment, check } = json;
  if (environment !== null && typeof environment !== "string") return null;
  if (check !== null && check !== "on" && check !== "off") return null;
  const collisions: EnvironmentCollision[] = [];
  for (const c of Array.isArray(json.collisions) ? json.collisions : []) {
    if (!c || typeof c !== "object") continue;
    const r = c as Record<string, unknown>;
    const projects = texts(r.projects);
    const services = texts(r.services);
    if (typeof r.alias !== "string" || !r.alias || typeof r.network !== "string" || !r.network || !projects || !services) continue;
    collisions.push({ alias: r.alias, network: r.network, projects, services });
  }
  return { environment, check, collisions };
}

/** `environment collisions --dir d --json`: which service names of the folder's environment other projects also answer
 *  to on a shared network. Read-only; found collisions are still exit 0. */
export async function environmentCollisions(dir: string): Promise<EnvironmentCollisionsAnswer> {
  const a = await runEnvironment(["environment", "collisions", "--dir", dir, "--json"]);
  if (!a.ok) return { ok: false, reason: a.reason, message: a.message, code: a.code };
  const value = parseCollisions(a.value);
  return value ? { ok: true, value } : { ok: false, reason: "not-json", message: "", code: 0 };
}
/** `environment plan --dir d [--tree t [--tree repo=dir]] | --project p [--tree t] --json`. */
export const environmentPlan = (place: EnvironmentPlace): Promise<EnvironmentAnswer> => runEnvironment(["environment", "plan", ...placeArgs(place), "--json"]);
/** `environment up --dir d [--tree t [--tree repo=dir]] | --project p [--tree t] --for f [--switch=name=on|off …] --json`: the operation id at once,
 *  never the wait. Only the switches the person changed go along, sorted by name. */
export const environmentUp = (place: EnvironmentPlace, forValue: string, switches: Record<string, "on" | "off"> = {}, machine?: string): Promise<EnvironmentAnswer> =>
  runEnvironment([
    "environment",
    "up",
    ...placeArgs(place),
    "--for",
    forValue,
    ...Object.keys(switches)
      .sort()
      .map((name) => `--switch=${name}=${switches[name]}`),
    ...whereArgs(machine),
    "--json",
  ]);
export const environmentStart = (env: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "start", env, ...whereArgs(machine), "--json"]);
export const environmentStop = (env: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "stop", env, ...whereArgs(machine), "--json"]);
/** `environment lifetime <env> --extend <duration> --machine m --json`: one step longer. */
export const environmentExtend = (env: string, by: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "lifetime", env, "--extend", by, ...whereArgs(machine), "--json"]);
/** `environment lifetime <env> --for|--keep <value> --machine m --json`: a new end time, or the retention after stop. */
export const environmentSetLifetime = (env: string, which: "for" | "keep", value: string, machine?: string): Promise<EnvironmentAnswer> =>
  runEnvironment(["environment", "lifetime", env, `--${which}`, value, ...whereArgs(machine), "--json"]);
export const environmentUrl = (env: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "url", env, ...whereArgs(machine), "--json"]);
/** `environment logs <env> [<service>] --tail <n> --machine m --json`. */
export const environmentLogs = (env: string, tail: number, service?: string, machine?: string): Promise<EnvironmentAnswer> =>
  runEnvironment(["environment", "logs", env, ...(service ? [service] : []), "--tail", String(Math.max(0, Math.trunc(tail))), ...whereArgs(machine), "--json"]);
/** `environment actions <env> --machine m --json`: the named actions of an environment and its addresses (untouched 3.1). */
export const environmentActions = (env: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "actions", env, ...whereArgs(machine), "--json"]);
/** `environment run <env> <action> --machine m --json`: one named action, never shell; the answer carries its own `exit`. */
export const environmentRun = (env: string, action: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "run", env, action, ...whereArgs(machine), "--json"], true);
/** `environment repair <env> <service> --machine m --json`: recreates one part whose link is broken (two-environments
 *  1.3); exit 0 once recreated, whatever state it left, so the answer's `state` and `links` say how it went. */
export const environmentRepair = (env: string, service: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "repair", env, service, ...whereArgs(machine), "--json"]);
/** `environment remove <env> --machine m --json`: parks it; its data stays (remove --data is not the window's). */
export const environmentPark = (env: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "remove", env, ...whereArgs(machine), "--json"]);
export const environmentUnshare = (env: string, machine?: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "unshare", env, ...whereArgs(machine), "--json"]);
/** `environment machine list [--reach] --json`: the product's machines (wherever-they-run 3.3). */
export const environmentMachines = (reach = false): Promise<EnvironmentAnswer> => runEnvironment(["environment", "machine", "list", ...(reach ? ["--reach"] : []), "--json"]);
export const environmentMachineAdd = (r: EnvironmentMachineAdd): Promise<EnvironmentAnswer> =>
  runEnvironment(
    r.kind === "ssh"
      ? ["environment", "machine", "add", r.name, "--ssh", r.ssh, "--tier", r.tier, "--json"]
      : ["environment", "machine", "add", r.name, "--on", r.on, "--simulated", "--tier", r.tier, ...(r.memory ? ["--memory", r.memory] : []), ...(r.cpus ? ["--cpus", r.cpus] : []), "--json"],
  );
export const environmentMachineInstall = (name: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "machine", "install", name, "--json"]);
/** Never with --data: deleting environments' data is a person's act at a terminal. */
export const environmentMachineUninstall = (name: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "machine", "uninstall", name, "--json"]);
export const environmentMachineRemove = (name: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "machine", "remove", name, "--json"]);
export const environmentSetDefaultMachine = (machine: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "settings", "set", "machine.default", machine, "--json"]);
/** What a native-confirmed environment call gave back, as an answer: the person did not confirm (`reason: "cancelled"`),
 *  the app refused before anything ran (`reason: "refused"`, its text already in the window's language), or the
 *  CLI ran and answered like any other `environment` call. */
async function nativeEnvironment(command: string, args: Record<string, unknown>): Promise<EnvironmentAnswer> {
  let r: CrowdStartResult;
  try {
    r = await invoke<CrowdStartResult>(command, { ...args, lang: getLang() });
  } catch (e) {
    return { ok: false, reason: "refused", message: e instanceof Error ? e.message : String(e), code: null };
  }
  if (r.kind === "cancelled") return { ok: false, reason: "cancelled", message: "", code: null };
  const json = spaceJson(r.stdout);
  if (!json) return { ok: false, reason: r.code === 0 ? "not-json" : "failed", message: r.stderr?.trim() ?? "", code: r.code };
  const error = json.error && typeof json.error === "object" ? (json.error as Record<string, unknown>) : null;
  if (r.code !== 0 || error) return { ok: false, reason: typeof error?.reason === "string" ? error.reason : "failed", message: typeof error?.message === "string" ? error.message : "", code: r.code, ...(error ? { detail: error } : {}) };
  return { ok: true, value: json };
}
/** Shares an environment, or lengthens its share, for 15 or 30 minutes: the app shows its own dialog with the
 *  product's facts and runs the act itself (`environment_share`). The window sends no token and no proof. */
export const environmentShare = (id: string, operation: "share" | "share-for", minutes: 15 | 30, iface?: string): Promise<EnvironmentAnswer> =>
  nativeEnvironment("environment_share", { id, operation, minutes, iface: iface ?? null });
/** Keeps an environment running with no end, after the app's own dialog (`environment_keep_forever`). */
export const environmentKeepForever = (id: string): Promise<EnvironmentAnswer> => nativeEnvironment("environment_keep_forever", { id });
export const environmentSwitch = (env: string, name: string, state: EnvironmentSwitchState, machine?: string): Promise<EnvironmentAnswer> =>
  runEnvironment(["environment", "switch", env, name, state, ...whereArgs(machine), "--json"]);
export const environmentSettings = (): Promise<EnvironmentAnswer> => runEnvironment(["environment", "settings", "--json"]);
export const environmentSetSetting = (key: EnvironmentSetting, duration: string): Promise<EnvironmentAnswer> => runEnvironment(["environment", "settings", "set", key, duration, "--json"]);
export const environmentUnsetSetting = (key: EnvironmentSetting): Promise<EnvironmentAnswer> => runEnvironment(["environment", "settings", "unset", key, "--json"]);

/** `engine status --json`. A CLI that cannot answer reads as a stopped engine. */
export async function engineStatus(): Promise<EngineHealth> {
  try {
    return parseEngine(JSON.parse(await runCli(["engine", "status", "--json"])));
  } catch (e) {
    return { running: false, reason: e instanceof Error ? e.message : String(e), hostedRunning: 0 };
  }
}

/** `engine restart`. */
export async function engineRestart(): Promise<void> {
  await runCli(["engine", "restart"]);
}

/** `host list --json`: hosted sessions and whether hosting persists (tmux). */
export async function hostList(): Promise<HostList> {
  return parseHostList(JSON.parse(await runCli(["host", "list", "--json"])));
}

/** `pr status --json`: refreshes what is due through `gh`, then reads the cache. */
export async function prStatus(): Promise<PrStatus> {
  return parsePrStatus(JSON.parse(await runCli(["pr", "status", "--json"])));
}

/** `agents --json`: Settings › Agents (v3.2). */
export async function agentsList(): Promise<AgentsList> {
  return parseAgents(JSON.parse(await runCli(["agents", "--json"])));
}

/** `remote --json`: Settings › Remote (v3.2). */
export async function remoteStatus(): Promise<RemoteState> {
  return parseRemote(JSON.parse(await runCli(["remote", "--json"])));
}

/** `remote rc on|off <account>`. */
export async function setRemoteControl(account: string, on: boolean): Promise<void> {
  await runCli(["remote", "rc", on ? "on" : "off", account]);
}

/** `terminal-sync --json`: a terminal start runs in Agent Nexus's host. */
export async function getTerminalSync(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["terminal-sync", "status", "--json"]));
  return enabled !== false;
}

/** `terminal-sync on|off`. */
export async function setTerminalSync(on: boolean): Promise<void> {
  await runCli(["terminal-sync", on ? "on" : "off"]);
}

/** `clip settings --json`: Settings › Clips. */
export interface ClipSettings {
  on: boolean;
  retentionDays: number;
  ignoreApps: string[];
  limits: { textBytes: number; fileBytes: number };
}
export type ClipSettingsResult = { ok: true; settings: ClipSettings } | { ok: false; error: string };
export type ClipSettingKey = "on" | "retentionDays" | "ignoreApps" | "limits.textBytes" | "limits.fileBytes";

export function parseClipSettings(raw: unknown): ClipSettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  const l = (o.limits ?? {}) as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return {
    on: o.on === true,
    retentionDays: num(o.retentionDays),
    ignoreApps: Array.isArray(o.ignoreApps) ? o.ignoreApps.filter((x): x is string => typeof x === "string") : [],
    limits: { textBytes: num(l.textBytes), fileBytes: num(l.fileBytes) },
  };
}

export async function clipSettings(): Promise<ClipSettings> {
  return parseClipSettings(JSON.parse(await runCli(["clip", "settings", "--json"])));
}

/** `clip settings set <key> <value> --json`: a refused value comes back as `{ok:false}` on stdout (exit 2), not as a throw. */
export async function setClipSetting(key: ClipSettingKey, value: string): Promise<ClipSettingsResult> {
  const out = await cli(["clip", "settings", "set", key, value, "--json"]).execute();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(out.stdout ?? "");
  } catch {
    body = null;
  }
  if (out.code === 0 && body && body.ok !== false) return { ok: true, settings: parseClipSettings(body) };
  const error = typeof body?.error === "string" ? body.error : out.stderr?.trim() || `agent-nexus clip settings set ${key} failed`;
  return { ok: false, error };
}

/** A clip id as the CLI and the allowlist take it (`NUM`). */
function clipId(id: number): string {
  if (!Number.isInteger(id) || id < 1 || id > 999_999_999) throw new Error(`not a clip id: ${id}`);
  return String(id);
}

/** `clip marks get <id> --json`: the image editor's marks kept with an image clip, as saved; null when it has none. */
export async function clipMarks(id: number): Promise<unknown> {
  const body = JSON.parse(await runCli(["clip", "marks", "get", clipId(id), "--json"])) as { marks?: unknown } | null;
  return body?.marks ?? null;
}

export type ClipMarksSaved = { ok: true; bytes: number } | { ok: false; reason: string; message: string };

/** `clip marks set <id> --stdin --json`: the marks as one JSON line on stdin, never on argv (they can be larger than
 *  one argument may be). A refusal (`secret`, `off`, `not-image`, `too-large`, …) comes back as `{ok:false}`. */
export async function saveClipMarks(id: number, doc: unknown): Promise<ClipMarksSaved> {
  const args = ["clip", "marks", "set", clipId(id), "--stdin", "--json"];
  const cmd = Command.create("agent-nexus", args);
  let out = "";
  let err = "";
  let heard: (() => void) | null = null;
  cmd.stdout.on("data", (d: string) => {
    out += d;
    heard?.();
  });
  cmd.stderr.on("data", (d: string) => {
    err += d;
    heard?.();
  });
  const closed = new Promise<void>((res) => cmd.on("close", () => res()));
  const child = await cmd.spawn();
  // One line: the CLI reads up to the first line break (the pipe cannot be closed from here). A CLI without the
  // command answers and exits without reading it, so the write may fail: its answer still decides, never the write.
  let wrote = true;
  try {
    await child.write(`${JSON.stringify(doc)}\n`);
  } catch {
    wrote = false;
  }
  // A child that is gone closes; one whose write failed is waited for only as long as it takes to close.
  await (wrote ? closed : Promise.race([closed, new Promise<void>((res) => setTimeout(res, CLOSE_GRACE_MS))]));
  // `close` can come before the last chunks of output: wait until what arrived decides the call (a whole JSON answer
  // line, or the usage text of a CLI without the command), never longer than a moment. A warning on stderr decides nothing.
  const decided = () => clipMarksAnswer(out) !== null || lacksCommand({ stdout: out, stderr: err }, args) !== null;
  if (!decided()) await new Promise<void>((res) => {
    const t = setTimeout(res, LATE_OUTPUT_MS);
    heard = () => {
      if (!decided()) return;
      clearTimeout(t);
      res();
    };
  });
  heard = null;
  if (lacksCommand({ stdout: out, stderr: err }, args)) return { ok: false, reason: "lacking", message: "" };
  const body = clipMarksAnswer(out);
  if (body?.ok === true) return { ok: true, bytes: Number(body.bytes) || 0 };
  if (body?.ok === false) return { ok: false, reason: String(body.reason ?? "failed"), message: String(body.message ?? "") };
  return { ok: false, reason: "failed", message: "" };
}

// ---- clips on paired machines (docs/contracts/clips.md § "Devices and collection merge (C9)") ----

/** A host as `clip send` and the allowlist take it (`HOST`): no leading `-`, no shell or URL character. */
const CLIP_HOST = /^[A-Za-z0-9][A-Za-z0-9._@:-]{0,253}$/;
export const validClipHost = (host: string): boolean => CLIP_HOST.test(host);
function clipHost(host: string): string {
  if (!validClipHost(host)) throw new Error("not a host");
  return host;
}

export type ClipRefusal = { ok: false; reason: string; message: string };

/** A `clip …` call whose refusal comes back as `{ok:false}` on stdout (exit 2); an old CLI is {@link CliLacksCommand}. */
async function runClipJson(args: string[]): Promise<Record<string, unknown> | ClipRefusal> {
  const out = await cli(args).execute();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse((out.stdout ?? "").trim().split("\n").pop() ?? "");
  } catch {
    body = null;
  }
  if (body && body.ok === true && out.code === 0) return body;
  if (body && body.ok === false) return { ok: false, reason: String(body.reason ?? "failed"), message: String(body.message ?? "") };
  if (!out.stderr?.trim() && USAGE_TEXT.test((out.stdout ?? "").trimStart())) throw new CliLacksCommand(args.filter((a) => !a.startsWith("-")).slice(0, 3).join(" "));
  throw new Error(out.stderr?.trim() || `agent-nexus ${args.slice(0, 3).join(" ")} failed`);
}

const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : []);

/** `clip devices list --json`: the paired hosts. */
export async function clipDevices(): Promise<string[]> {
  const r = await runClipJson(["clip", "devices", "list", "--json"]);
  if (r.ok === false) throw new Error((r as ClipRefusal).message);
  return strings((r as Record<string, unknown>).devices);
}

/** `clip devices add|rm <host> --json`: the paired hosts afterwards, or the refusal. */
export async function setClipDevice(action: "add" | "rm", host: string): Promise<{ ok: true; devices: string[] } | ClipRefusal> {
  const r = await runClipJson(["clip", "devices", action, clipHost(host), "--json"]);
  return r.ok === false ? (r as ClipRefusal) : { ok: true, devices: strings((r as Record<string, unknown>).devices) };
}

export interface RemoteClipRow {
  id: number;
  kind: "text" | "file" | "image";
  name: string | null;
  bytes: number;
  starred: boolean;
  collections: string[];
  preview?: string;
}

/** `clip devices show <host> --limit N --json`: the host's newest clips, asked live; nothing is kept. */
export async function showClipDevice(host: string, limit = 20): Promise<{ ok: true; clips: RemoteClipRow[] } | ClipRefusal> {
  const n = Math.min(Math.max(1, Math.trunc(limit)), 200);
  const r = await runClipJson(["clip", "devices", "show", clipHost(host), "--limit", String(n), "--json"]);
  if (r.ok === false) return r as ClipRefusal;
  const rows = Array.isArray((r as Record<string, unknown>).clips) ? ((r as Record<string, unknown>).clips as Record<string, unknown>[]) : [];
  return {
    ok: true,
    clips: rows.flatMap((c): RemoteClipRow[] =>
      c && typeof c.id === "number" && (c.kind === "text" || c.kind === "file" || c.kind === "image")
        ? [{ id: c.id, kind: c.kind, name: typeof c.name === "string" ? c.name : null, bytes: typeof c.bytes === "number" ? c.bytes : 0, starred: c.starred === true, collections: strings(c.collections), ...(typeof c.preview === "string" ? { preview: c.preview } : {}) }]
        : [],
    ),
  };
}

export interface ClipDeviceSynced {
  ok: true;
  opsIn: number;
  clipsIn: number;
  clipsOut: number;
  refused: number;
  missing: number;
  /** This machine's pictures text recognition did not check, kept here (`unchecked-image`); `sync --yes` in a terminal sends them. */
  unchecked?: number;
}

/** `clip devices sync <host> --json`: collections merged both ways, member clips moved through the guard. */
export async function syncClipDevice(host: string): Promise<ClipDeviceSynced | ClipRefusal> {
  const r = await runClipJson(["clip", "devices", "sync", clipHost(host), "--json"]);
  if (r.ok === false) return r as ClipRefusal;
  const o = r as { received?: { ops?: unknown; clips?: unknown }; sent?: { clips?: unknown }; refused?: { here?: unknown; there?: unknown }; missing?: unknown };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const refused = (Array.isArray(o.refused?.here) ? o.refused.here.length : 0) + (Array.isArray(o.refused?.there) ? o.refused.there.length : 0);
  const unchecked = Array.isArray(o.refused?.here) ? o.refused.here.filter((r) => (r as { reason?: unknown } | null)?.reason === "unchecked-image").length : 0;
  return { ok: true, opsIn: num(o.received?.ops), clipsIn: num(o.received?.clips), clipsOut: num(o.sent?.clips), refused, missing: num(o.missing), unchecked };
}
/** The answer `clip marks set` printed: its last stdout line, once it is a whole JSON object; null before (or never). */
function clipMarksAnswer(out: string): { ok?: boolean; bytes?: number; reason?: string; message?: string } | null {
  try {
    const body = JSON.parse(lastLine(out)) as unknown;
    return body && typeof body === "object" && !Array.isArray(body) ? (body as { ok?: boolean }) : null;
  } catch {
    return null;
  }
}

/** How long a spawned call whose stdin write failed is given to close. */
const CLOSE_GRACE_MS = 2000;
/** How long output may trail a `close` that came first. */
const LATE_OUTPUT_MS = 200;

/** `remote ssh on|off`. */
export async function setRemoteSsh(on: boolean): Promise<void> {
  await runCli(["remote", "ssh", on ? "on" : "off"]);
}

/** `remote clip-drafts on|off`; turning it on is refused inside an agent session, and that refusal is thrown. */
export async function setClipDrafts(on: boolean): Promise<void> {
  await runCli(["remote", "clip-drafts", on ? "on" : "off"]);
}

/** `remote door rm <name>`: the door's key is refused from its next request. */
export async function removeRemoteDoor(name: string): Promise<void> {
  await runCli(["remote", "door", "rm", name]);
}

/** `remote door set <name> --titles|--no-titles`: whether session titles may leave through the door (OQ-V4). */
export async function setRemoteDoorTitles(name: string, on: boolean): Promise<void> {
  await runCli(["remote", "door", "set", name, on ? "--titles" : "--no-titles"]);
}

/** `remote start allow|deny <project>`: a project a door with the start scope may start in. */
export async function setRemoteStartProject(id: string, on: boolean): Promise<void> {
  await runCli(["remote", "start", on ? "allow" : "deny", id]);
}

/** `remote start production|unknown|elevated on|off`, each off until turned on (OQ-V1). */
export async function setRemoteStartSwitch(which: "production" | "unknown" | "elevated", on: boolean): Promise<void> {
  await runCli(["remote", "start", which, on ? "on" : "off"]);
}

/** `remote notes clear`: the way out of the refused-request notes. */
export async function clearRemoteNotes(): Promise<void> {
  await runCli(["remote", "notes", "clear"]);
}

/** `agents on|off <id>`. */
export async function setAgentEnabled(id: string, on: boolean): Promise<void> {
  await runCli(["agents", on ? "on" : "off", id]);
}

/** `open-targets --json` without a session: the Open-in settings page. */
export async function openTargetsGlobal(): Promise<OpenTargetsGlobal> {
  return parseOpenTargets(JSON.parse(await runCli(["open-targets", "--json"])));
}

/** `open-default <target> [--repo DIR]`. */
export async function setOpenDefault(target: string, repo?: string): Promise<void> {
  await runCli(["open-default", target, ...(repo ? ["--repo", repo] : [])]);
}

/** `open-terminal <id>`: the terminal app "Terminal" opens. */
export async function setOpenTerminal(id: string): Promise<void> {
  await runCli(["open-terminal", id]);
}

/** `claude-settings status --json`: ~/.claude/settings.json and each Claude account's state. */
export async function claudeSettings(): Promise<ClaudeSettingsStatus> {
  return parseClaudeSettings(JSON.parse(await runCli(["claude-settings", "status", "--json"])));
}

/** `claude-settings set <path> <json>`, or `unset` for undefined; applies to every Claude account.
 *  The path goes as a JSON array, so a key with a dot (a plugin id) stays one key. */
export async function setClaudeSetting(path: string[], value: unknown): Promise<void> {
  const at = JSON.stringify(path);
  await runCli(value === undefined ? ["claude-settings", "unset", at] : ["claude-settings", "set", at, JSON.stringify(value)]);
}

/** `claude-settings rule allow|deny|ask <rule>… on|off`: one call for a whole group. */
export async function setClaudeRules(list: "allow" | "deny" | "ask", rules: string[], on: boolean): Promise<void> {
  if (rules.length === 0) return;
  await runCli(["claude-settings", "rule", list, ...rules, on ? "on" : "off"]);
}

/** `claude-settings sync`: apply the file to every Claude account now. */
export async function syncClaudeSettings(): Promise<void> {
  await runCli(["claude-settings", "sync"]);
}

/** Every profile follows its source: settings, plugins, rules, Desktop extensions. */
export async function followStatus(): Promise<FollowStatus> {
  return JSON.parse(await runCli(["sync", "status", "--json"]));
}

export async function followSyncNow(): Promise<FollowStatus> {
  return JSON.parse(await runCli(["sync", "run", "--json"]));
}

/** On: new plugins and Desktop extensions wait for approval. Off (default): applied automatically. */
export async function setFollowConfirm(on: boolean): Promise<void> {
  await runCli(["sync", "confirm", on ? "on" : "off"]);
}

export async function followApprove(): Promise<void> {
  await runCli(["sync", "approve", "--json"]);
}

/** `open <session> [--with T]`: open the session's worktree with its default or `target`. */
export async function openSessionIn(key: string, target?: string): Promise<void> {
  await runCli(["open", key, ...(target ? ["--with", target] : [])]);
}

/** `host attach <session> --new-window`: the user's terminal app joins the hosted session; both can type. */
export async function hostAttachInTerminal(key: string): Promise<void> {
  await runCli(["host", "attach", key, "--new-window"]);
}

/** `focus <session>`: bring the session's terminal tab to the front (macOS). */
export async function focusSessionTerminal(key: string): Promise<void> {
  await runCli(["focus", key]);
}

/** `focus <session> --where --json`: the terminal a session in the user's own terminal runs in, and whether Focus reaches it. */
export async function sessionTerminal(key: string): Promise<{ running: boolean | null; terminal: string | null; focusable: boolean; why?: string }> {
  const o = JSON.parse(await runCli(["focus", key, "--where", "--json"]));
  return {
    running: typeof o.running === "boolean" ? o.running : null,
    terminal: typeof o.terminal === "string" && o.terminal ? o.terminal : null,
    focusable: o.focusable === true,
    ...(typeof o.why === "string" ? { why: o.why } : {}),
  };
}

/** `host adopt <session>`: a session from the user's own terminal continues hosted here, on the same account.
 *  `stopSource` ends a running Claude source between turns; `force` skips the running-program check. */
export async function hostAdopt(key: string, o: { stopSource: boolean; force: boolean }): Promise<void> {
  await runCli(["host", "adopt", key, ...(o.stopSource ? ["--stop-source"] : []), ...(o.force ? ["--force"] : []), "--json"]);
}

/** `sessions library --json`. */
export async function libraryList(): Promise<LibraryList> {
  return parseLibrary(JSON.parse(await runCli(["sessions", "library", "--json"])));
}

/** `sessions pin|unpin|archive|unarchive <session>`. */
export async function setLibraryFlag(key: string, flag: "pin" | "archive", on: boolean): Promise<void> {
  await runCli(["sessions", on ? flag : `un${flag}`, key]);
}

/** `launches dismiss <id>`: hides a paused session the app started; its transcript and library row stay. */
export async function dismissLaunch(id: string): Promise<void> {
  await runCli(["launches", "dismiss", id]);
}

/** `sessions vault <session> restore`: the vault copy back where the tool reads its transcript. */
export async function vaultRestore(key: string): Promise<void> {
  await runCli(["sessions", "vault", key, "restore"]);
}

/** One line of the resume preflight: a fact about the folder, branch, checkout or account. */
export interface ResumeCheck {
  ok: boolean;
  /** The CLI's own words (English): the fallback when `id` is not one the app knows. */
  text: string;
  /** Which check this is, stable across wording; with `params`, what the app translates from. */
  id?: string;
  params?: Record<string, string | number>;
}
/** `sessions resume <session> --json`: what resuming would do, without doing it (spec §8.4).
 *  A Codex session reports only `cwd` and the command; `target` is absent there. */
export interface ResumePreflight {
  key: string;
  checks: ResumeCheck[];
  target: "same_cwd" | "worktree" | "new_worktree" | null;
  suggestion: string;
  cwd: string | null;
  commandLines: string[];
}

/** `sessions resume <session> [--how H] [--to ACCOUNT] --json`: the read-only preflight. It never carries `--yes`;
 *  running the commands is the terminal's (`TermOp::SessionsResume`). A CLI refusal throws with its message. */
export async function resumePreflight(key: string, how: "continue" | "fork" | "account" | "brief" = "continue", to?: string): Promise<ResumePreflight> {
  const args = ["sessions", "resume", key];
  if (how !== "continue") args.push("--how", how);
  if (to !== undefined) args.push("--to", to);
  const raw: unknown = JSON.parse(await runCli([...args, "--json"]));
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const checks = Array.isArray(o.checks)
    ? o.checks.flatMap((c): ResumeCheck[] => {
        if (!c || typeof c !== "object" || typeof (c as ResumeCheck).text !== "string") return [];
        const { ok, text, id, params } = c as { ok?: unknown; text: string; id?: unknown; params?: unknown };
        const values =
          params && typeof params === "object" && !Array.isArray(params)
            ? Object.fromEntries(Object.entries(params).filter((e): e is [string, string | number] => typeof e[1] === "string" || typeof e[1] === "number"))
            : null;
        return [{ ok: ok === true, text, ...(typeof id === "string" ? { id, ...(values && Object.keys(values).length > 0 ? { params: values } : {}) } : {}) }];
      })
    : [];
  const target = o.target === "same_cwd" || o.target === "worktree" || o.target === "new_worktree" ? o.target : null;
  return { key: typeof o.key === "string" ? o.key : key, checks, target, suggestion: typeof o.suggestion === "string" ? o.suggestion : "", cwd: typeof o.cwd === "string" ? o.cwd : null, commandLines: strs(o.commandLines) };
}

/** `timeline <session> --json`: one page of the session's history as AS events — `limit` drawn
 *  rows before index `before`, or every event from index `from` on. `earlierPrompts`: prompts
 *  before the page; `hidden`: the bookkeeping lines left out, by kind. `rev` names the transcript
 *  read; with `ifRev` an untouched one is answered `unchanged`, with no events and nothing read. */
export async function sessionTimeline(
  key: string,
  at: { limit?: number; before?: number; from?: number; ifRev?: string } = {},
): Promise<{ events: import("./v3/timeline.js").AsEvent[]; from: number; total: number; earlierPrompts: number; hidden: Record<string, number>; version: string | null; newerThanFixtures: boolean; rev?: string; unchanged?: boolean }> {
  const n = (flag: string, v: number | undefined) => (v === undefined ? [] : [flag, String(v)]);
  const o = JSON.parse(await runCli(["timeline", key, "--json", ...n("--limit", at.limit), ...n("--before", at.before), ...n("--from", at.from), ...(at.ifRev ? ["--if-rev", at.ifRev] : [])]));
  const rev = typeof o.rev === "string" ? { rev: o.rev as string } : {};
  if (o.unchanged === true) return { events: [], from: 0, total: 0, earlierPrompts: 0, hidden: {}, version: null, newerThanFixtures: false, unchanged: true, ...rev };
  const hidden = o.hidden && typeof o.hidden === "object" ? Object.fromEntries(Object.entries(o.hidden as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === "number")) : {};
  return { events: Array.isArray(o.events) ? o.events : [], from: Number(o.from) || 0, total: Number(o.total) || 0, earlierPrompts: Number(o.earlierPrompts) || 0, hidden, version: typeof o.version === "string" ? o.version : null, newerThanFixtures: o.newerThanFixtures === true, ...rev };
}

/** `timeline <session> --image <message> --index <n> --json`: one image of a user message from the transcript,
 *  as a data URL; the timeline only counts them. The CLI checks the bytes and names their type. */
export async function timelineImage(key: string, messageId: string, index: number): Promise<string> {
  const o = JSON.parse(await runCli(["timeline", key, "--image", messageId, "--index", String(index), "--json"]));
  const type = typeof o.mediaType === "string" ? o.mediaType : "";
  if (!/^image\/(png|jpeg|gif|webp)$/.test(type) || typeof o.data !== "string" || !o.data) throw new Error(`image ${index} of ${messageId} could not be read`);
  return `data:${type};base64,${o.data}`;
}

/** `timeline <session> --subagent <id> --json`: one subagent's own transcript, read-only; the CLI reads only its newest part. */
export async function subagentTimeline(parent: string, agentId: string, limit = 400): Promise<{ events: import("./v3/timeline.js").AsEvent[]; from: number; total: number; version: string | null; newerThanFixtures: boolean; truncated: boolean }> {
  const o = JSON.parse(await runCli(["timeline", parent, "--subagent", agentId, "--json", "--limit", String(limit)]));
  return { events: Array.isArray(o.events) ? o.events : [], from: Number(o.from) || 0, total: Number(o.total) || 0, version: typeof o.version === "string" ? o.version : null, newerThanFixtures: o.newerThanFixtures === true, truncated: o.truncated === true };
}

/** `workflows <session> --json`: what a session orchestrates — Workflow runs, agent-config brackets, councils — for the board. `live`: the GUI's word that the session runs. */
export async function sessionBoard(key: string, live: boolean): Promise<import("./v3/board/types.js").Orchestration> {
  return JSON.parse(await runCli(["workflows", key, "--json", ...(live ? ["--live"] : [])]));
}

/** `workflows <session> --council RUN --say TEXT|--pause|--resume|--stop`: speak at a live council table (agent-config reads it before the next seat). */
export async function councilSay(key: string, run: string, msg: import("./v3/board/types.js").CouncilMessage): Promise<void> {
  const flag = msg.type === "say" ? ["--say", msg.text] : [`--${msg.type}`];
  await runCli(["workflows", key, "--council", run, ...flag, "--json"]);
}

/** `workflows <session> --council RUN --history --json`: every event of a live table's log, for the board's history (read once when it opens). */
export async function councilHistory(key: string, run: string): Promise<import("./v3/board/types.js").CouncilHistory> {
  const o = JSON.parse(await runCli(["workflows", key, "--council", run, "--history", "--json"]));
  return { council: typeof o.council === "string" ? o.council : run, total: Number(o.total) || 0, pruned: o.pruned === true, sessionLive: o.sessionLive === true, events: Array.isArray(o.events) ? o.events : [] };
}

/** `deliberation get [--session KEY] --json`: whether the agent offers a council, arena or panel — for one session, or globally. */
export async function deliberationGet(key?: string): Promise<import("./v3/deliberation.js").DeliberationState> {
  return JSON.parse(await runCli(["deliberation", "get", ...(key ? ["--session", key] : []), "--json"]));
}

/** `deliberation set MODE [--session KEY] --json`: set it globally, or for one session (`inherit` goes back to the global one). */
export async function deliberationSet(mode: import("./v3/deliberation.js").DeliberationMode | "inherit", key?: string): Promise<import("./v3/deliberation.js").DeliberationState> {
  return JSON.parse(await runCli(["deliberation", "set", mode, ...(key ? ["--session", key] : []), "--json"]));
}

/** `workflows <session> --arena RUN --name TEXT|--decision TEXT`: the user names an arena run or its decision; empty clears it. */
export async function arenaRename(key: string, run: string, field: "name" | "decision", text: string): Promise<void> {
  await runCli(["workflows", key, "--arena", run, `--${field}`, text, "--json"]);
}

/** `workflows <session> --line RUN/LINE --json`: one bracket line's full output (its rationale and diff). */
export async function bracketLineOutput(key: string, run: string, line: string): Promise<string> {
  const o = JSON.parse(await runCli(["workflows", key, "--line", `${run}/${line}`, "--json"]));
  return typeof o.text === "string" ? o.text : "";
}

/** One file of a match's exchange (boards-that-show-what-the-run-recorded 2.2), read by the main window's app command
 *  `read_exchange_file`, never through the CLI: confined to that match's own folder
 *  `<cwd>/agents/runtime/bracket/<run>/matches/<match>/` (checked again after the open), bounded, stores nothing.
 *  `cwd`: the folder the run was found in (the board's `BracketView.cwd`). null when the file does not exist.
 *  Rejects with a stable error code, never prose, for the window to translate: `too-large` (over 512 KB),
 *  `refused` (arguments outside the rules, or not a regular file of that match's folder), `io` (any other failure). */
export async function readExchangeFile(cwd: string, run: string, matchId: string, name: import("./v3/board/types.js").ExchangeFileName): Promise<string | null> {
  const text = await invoke<string | null>("read_exchange_file", { cwd, run, matchId, name });
  return typeof text === "string" ? text : null;
}

/** The permission modes a chat runs in (never one that skips approvals). */
export type ChatMode = "default" | "acceptEdits" | "plan" | "auto";
export const CHAT_MODES: readonly ChatMode[] = ["default", "acceptEdits", "plan", "auto"];
/** `inherit`: the mode the session last ran in, as the CLI reads it from its transcript (else the account's default). */
export type BridgeSpec =
  | { key: string; mode: ChatMode | "inherit"; model?: string }
  | { new: { profile: string; provider: "claude" | "codex"; cwd: string; worktree?: boolean; base?: "fresh" | "here"; name?: string }; mode: ChatMode | "inherit"; model?: string };

/** The arguments for a bridge (src-tauri/cli-allowlist.json `bridge`, `bridge-new`). Pure. */
export function bridgeArgs(spec: BridgeSpec): string[] {
  const model = spec.model ? ["--model", spec.model] : [];
  if ("key" in spec) return ["bridge", spec.key, "--mode", spec.mode, ...model];
  const n = spec.new;
  // A tree of its own (`--worktree`, with `--base` and `--name`), the folder itself (`--no-worktree`), or neither: the repository default.
  const tree = n.worktree === true ? ["--worktree", ...(n.base ? ["--base", n.base] : []), ...(n.name ? ["--name", n.name] : [])] : n.worktree === false ? ["--no-worktree"] : [];
  return ["bridge", "--new", n.profile, "--provider", n.provider, "--cwd", n.cwd, "--mode", spec.mode, ...model, ...tree];
}

export interface BridgeProcess {
  send(command: object): Promise<void>;
  kill(): Promise<void>;
}

/** Start `agent-nexus bridge`: every stdout line is handed to `onLine`. `onClose` gets the exit code and
 *  the last of stderr, where a bridge that ended before it could say anything on stdout says why. */
export async function openBridge(spec: BridgeSpec, onLine: (line: string) => void, onClose: (code: number | null, stderr?: string) => void): Promise<BridgeProcess> {
  const cmd = Command.create("agent-nexus", bridgeArgs(spec));
  let buf = "";
  cmd.stdout.on("data", (d: string) => {
    buf += d.endsWith("\n") ? d : `${d}\n`;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  });
  let err = "";
  cmd.stderr.on("data", (d: string) => void (err = (err + d).slice(-1000)));
  cmd.on("close", (e: { code: number | null }) => onClose(e.code, err));
  const child = await cmd.spawn();
  return {
    send: (command) => child.write(JSON.stringify(command) + "\n"),
    kill: () => child.kill(),
  };
}

/** Held `engine watch` (views-that-are-told 2.3): every stdout line to `onLine` (a status line, then
 *  `{"topic":…}` per notice); `onClose` when the process ends, which it does at once without an engine.
 *  `topics`: only these (`runs` for an open board, boards-that-show-what-the-run-recorded 1.5). */
export async function watchEngineNotices(onLine: (line: string) => void, onClose: () => void, topics?: readonly string[]): Promise<{ kill(): Promise<void> }> {
  const cmd = Command.create("agent-nexus", ["engine", "watch", ...(topics?.length ? ["--topics", topics.join(",")] : [])]);
  let buf = "";
  cmd.stdout.on("data", (d: string) => {
    // As in openBridge: the shell hands over whole lines, with or without the line break.
    buf += d.endsWith("\n") ? d : `${d}\n`;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) onLine(line);
    }
  });
  cmd.on("close", () => onClose());
  const child = await cmd.spawn();
  return { kill: () => child.kill() };
}

/** `files <session> --query Q --json`: repository files for `@` in the composer. */
export async function sessionFiles(key: string, query: string): Promise<string[]> {
  const o = JSON.parse(await runCli(["files", key, "--query", query, "--json"]));
  return Array.isArray(o.files) ? o.files.filter((f: unknown): f is string => typeof f === "string") : [];
}

export type ReviewScope = "uncommitted" | "turn" | "session" | "worktree" | "staged";
export interface ReviewHunkJson {
  oldStart: number;
  newStart: number;
  lines: string[];
  layer: "committed" | "staged" | "unstaged" | "turn";
  hash: string;
  header: string;
}
export interface ReviewFileJson {
  path: string;
  status: "A" | "M" | "D" | "R" | "?";
  added: number;
  removed: number;
  hunks: ReviewHunkJson[];
  /** Past the review's size budget: counted, its hunks left out. */
  omitted?: boolean;
  /** The layers the file has changes in, also those without lines (a binary file, a pure rename). */
  layers?: ReviewHunkJson["layer"][];
  /** The file's state when read; a whole-file action carries it and is refused when the file moved. */
  hash?: string;
  /** Why the file has no lines to show. */
  preview?: "binary" | "too large" | "link";
}
export type ReviewJson =
  | { unchanged: true; fingerprint: string }
  | { unchanged?: false; files: ReviewFileJson[]; shared: string[]; base: string | null; baseRef: string | null; note: string | null; omitted: number; more?: number; fingerprint: string | null; bases?: string[]; baseDefault?: string | null };

/** `--repo <toplevel>` right after the session: the one checkout of a session that reaches several
 *  (road-to-projects-that-know-their-repositories 4.2); nothing for a session with one checkout. */
const repoArgs = (repo?: string): string[] => (repo ? ["--repo", repo] : []);

/** `diff <session> [--repo R] --scope S --json [--since FP] [--base REF]`: the Review page's files, or `unchanged` when `since` still holds. `base` (one of the review's `bases`) only for Branch vs main. */
export async function sessionReview(key: string, scope: ReviewScope, since?: string, repo?: string, base?: string): Promise<ReviewJson> {
  const out = await cli(["diff", key, ...repoArgs(repo), "--scope", scope, "--json", ...(since ? ["--since", since] : []), ...(base && scope === "worktree" ? ["--base", base] : [])]).execute();
  let o: Record<string, unknown> = {};
  try {
    o = JSON.parse(out.stdout.trim().split("\n").pop() ?? "{}");
  } catch {
    /* not JSON: the exit code decides */
  }
  // A refused review (git failed or timed out) carries its reason; never read as "no changes".
  if (out.code !== 0 || o.ok === false) throw new Error((typeof o.error === "string" && o.error) || out.stderr || "agent-nexus diff failed");
  if (o.unchanged === true && typeof o.fingerprint === "string") return { unchanged: true, fingerprint: o.fingerprint };
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    files: Array.isArray(o.files) ? o.files : [],
    shared: Array.isArray(o.shared) ? o.shared : [],
    base: str(o.base),
    baseRef: str(o.baseRef),
    note: str(o.note),
    omitted: typeof o.omitted === "number" ? o.omitted : 0,
    more: typeof o.more === "number" ? o.more : 0,
    fingerprint: str(o.fingerprint),
    ...(Array.isArray(o.bases) && o.bases.every((b) => typeof b === "string") ? { bases: o.bases as string[] } : {}),
    ...(o.baseDefault === null || typeof o.baseDefault === "string" ? { baseDefault: o.baseDefault } : {}),
  };
}

/** A CLI action answering `--json` with ok/error; a refusal comes back as an Error with the CLI's reason. */
async function cliCall(args: string[]): Promise<string> {
  const out = await cli(args).execute();
  let o: { ok?: boolean; error?: string; done?: string; commit?: string } = {};
  try {
    o = JSON.parse(out.stdout.trim().split("\n").pop() ?? "{}");
  } catch {
    /* not JSON: fall through to the exit code */
  }
  if (out.code !== 0 || o.ok === false) throw new Error(o.error || out.stderr || `agent-nexus ${args.join(" ")} failed`);
  return o.done ?? o.commit ?? "";
}

/** One hunk (`hunk`) or the whole file; a whole-file action with `fileHash` is refused when the file changed since it was read. */
export const reviewAct = (key: string, action: "stage" | "unstage" | "discard", file: string, hunk?: string, fileHash?: string, repo?: string) =>
  cliCall(["diff", key, ...repoArgs(repo), action, "--file", file, ...(hunk ? ["--hunk", hunk] : fileHash ? ["--file-hash", fileHash] : []), "--json"]);
export const reviewUndo = (key: string, repo?: string) => cliCall(["diff", key, ...repoArgs(repo), "undo", "--json"]);
export interface McpAccountJson {
  key: string;
  provider: "claude" | "codex";
  account: string;
  configFile: string;
  servers: { name: string; transport: "stdio" | "http" | "sse" | "unknown"; scope: string }[];
  plugins: { name: string; enabled: boolean }[];
}

/** `mcp --json`: each account's MCP servers and plugins, names only. */
export async function mcpList(): Promise<McpAccountJson[]> {
  const o = JSON.parse(await runCli(["mcp", "--json"]));
  return Array.isArray(o) ? o : [];
}

/** `debug-log on|off`: whether the debug log is written (the CLI's marker; its own processes check it too). */
export async function setDebugLogFile(on: boolean): Promise<void> {
  await runCli(["debug-log", on ? "on" : "off", "--json"]);
}

/** `debug-log status --json`: whether the CLI writes the debug log. */
export async function debugLogStatus(): Promise<{ enabled: boolean }> {
  const { enabled } = JSON.parse(await runCli(["debug-log", "status", "--json"]));
  return { enabled: enabled === true };
}

/** `debug-log reveal`: show the debug log file in the file manager. */
export async function revealDebugLog(): Promise<void> {
  await runCli(["debug-log", "reveal", "--json"]);
}

/** `mcp open <provider/account>`: reveal the account's config file. */
export async function mcpOpen(key: string): Promise<void> {
  await runCli(["mcp", "open", key, "--json"]);
}

/** `view <session> chat|terminal`: the session bar's switch for a hosted session. */
export const viewSwitch = (key: string, to: "chat" | "terminal") => cliCall(["view", key, to, "--json"]);
export const reviewCommit = (key: string, message: string, repo?: string) => cliCall(["diff", key, ...repoArgs(repo), "commit", "--message", message, "--json"]);

/** `sessions name <session> <name>`: the library name. */
export async function renameSession(key: string, name: string): Promise<void> {
  await runCli(["sessions", "name", key, name]);
}

/** `sessions keep auto on|off`. */
export async function setAutoKeep(on: boolean): Promise<void> {
  await runCli(["sessions", "keep", "auto", on ? "on" : "off"]);
}

/** `changes <session> --json`: the session's changed files against HEAD, and how many more there are past the list's cap. */
export async function sessionChanges(key: string, repo?: string): Promise<{ files: ChangedFileRow[]; more: number } & ChangesExtra> {
  const o: unknown = JSON.parse(await runCli(["changes", key, ...repoArgs(repo), "--json"]));
  const more = (o as { more?: unknown } | null)?.more;
  return { files: parseChanges(o), more: typeof more === "number" && more > 0 ? more : 0, ...parseChangesExtra(o) };
}

/** The Changes window's toolbar, Shelf and Stash: `changes <session> <op> [--text MSG] <files|id|ref>…`. */
export type ChangesOpArgs =
  | { op: "rollback"; files: string[] }
  | { op: "shelve" | "stash"; files: string[]; message: string }
  | { op: "snapshot"; message: string }
  | { op: "stash-apply" | "stash-pop" | "stash-drop"; ref: string }
  | { op: "unshelve" | "shelf-drop"; id: string };

export async function changesOp(key: string, a: ChangesOpArgs, repo?: string): Promise<void> {
  const text = "message" in a && a.message ? ["--text", a.message] : [];
  const rest = "files" in a ? a.files : "ref" in a ? [a.ref] : "id" in a ? [a.id] : [];
  await runCli(["changes", key, ...repoArgs(repo), a.op, ...text, ...rest]);
}

/** What a new session starts with beyond its account (CLI `--model`, `--effort`, `--worktree`).
 *  Neither `worktree` nor `noWorktree`: the repository default decides (`worktree-default`). */
export interface StartChoice {
  model?: string;
  effort?: string;
  /** `--advisor`: a second model that advises the main one (a tool whose capability record has `advisor`). */
  advisor?: string;
  /** `--reach <member path>` once per member (the path, so two members sharing a folder name stay apart): the start reaches that member's checkout too (`--add-dir`; a tool whose capability record has `addDir`). */
  reach?: string[];
  worktree?: boolean;
  /** `--no-worktree`: the folder itself, where the repository default would give a tree. */
  noWorktree?: boolean;
}

export function choiceFlags(c: StartChoice | undefined): string[] {
  return [...(c?.model ? ["--model", c.model] : []), ...(c?.effort ? ["--effort", c.effort] : []), ...(c?.advisor ? ["--advisor", c.advisor] : []), ...(c?.reach ?? []).flatMap((m) => ["--reach", m]), ...(c?.worktree ? ["--worktree"] : c?.noWorktree ? ["--no-worktree"] : [])];
}

/** A live session already working in a folder's checkout (`worktree-default status --json`, `shared`). */
export interface SharedSessionJson {
  key: string;
  title: string | null;
  /** Agent Nexus hosts it: the person can join it instead of starting a second writer. */
  hosted: boolean;
}

/** `worktree-default status --cwd DIR --json`: whether a new session there gets a tree of its own, and who already works in its checkout. */
export interface TreeDefaultJson {
  on: boolean;
  source: "repo" | "install";
  repo: string | null;
  git: boolean;
  shared: SharedSessionJson[];
}

export async function treeDefault(cwd: string): Promise<TreeDefaultJson> {
  const o = JSON.parse(await runCli(["worktree-default", "status", "--cwd", cwd, "--json"]));
  return { on: o.on === true, source: o.source === "repo" ? "repo" : "install", repo: typeof o.repo === "string" ? o.repo : null, git: o.git === true, shared: Array.isArray(o.shared) ? o.shared : [] };
}

/** `worktree-default on|off --all --json`: the default for every repository (the one-time offer's Turn on). */
export async function setTreeDefaultAll(on: boolean): Promise<void> {
  await runCli(["worktree-default", on ? "on" : "off", "--all", "--json"]);
}

/** `project relink <id> --auto --expect V`: the Needs-you offer to re-link moved members, at the version shown (projects 1.4). */
export async function relinkProject(id: string, version: string): Promise<void> {
  await runCli(["project", "relink", id, "--auto", "--expect", version, "--json"]);
}

/** `project import-ide <id> --expect V`: the folders a project's IDE files link, added at the version shown (projects 1.5). */
export async function importProjectIde(id: string, version: string): Promise<void> {
  await runCli(["project", "import-ide", id, "--expect", version, "--json"]);
}

/** `project import-environment --project <id> --expect V`: the members of the environment repository the project lies in, added at the version shown (environment-repository 4.1). */
export async function importProjectEnvironment(id: string, version: string): Promise<void> {
  // The typed refusal (ProjectCliError), so the window can name a repository that is not the pinned folder (5.5a).
  await runProjectCli(["project", "import-environment", "--project", id, "--expect", version, "--json"]);
}

/** One member of a stored project as `project list|show --json` names it (docs/contracts/project.md). */
export interface ProjectMemberJson {
  kind: "repo" | "folder";
  path: string;
  remote: string | null;
  main: boolean;
  startFolder?: string;
  /** The folder is there now. */
  present: boolean;
}

/** What the New-session dialog preselects in a project (docs/contracts/project.md § startDefaults); written only by `project set-default`. */
export interface ProjectStartDefaults {
  repo?: string;
  tool?: ProviderId;
  where?: "terminal" | "hosted";
  tools: Partial<Record<ProviderId, { model?: string; effort?: string; advisor?: string; account?: string; tree?: boolean }>>;
}

/** A stored project (`projects.json`, road-to-projects-that-know-their-repositories J1). */
export interface ProjectJson {
  id: string;
  name: string;
  revision: number;
  members: ProjectMemberJson[];
  pinned: boolean;
  archived: boolean;
  order: number;
  startDefaults?: ProjectStartDefaults;
}

const TOOL_IDS: readonly string[] = ["claude", "codex", "antigravity"];

function startDefaultsOf(v: unknown): ProjectStartDefaults | undefined {
  if (!v || typeof v !== "object") return undefined;
  const d = v as Record<string, unknown>;
  const tools: ProjectStartDefaults["tools"] = {};
  if (d.tools && typeof d.tools === "object")
    for (const [k, x] of Object.entries(d.tools as Record<string, unknown>)) {
      if (!TOOL_IDS.includes(k) || !x || typeof x !== "object") continue;
      const c = x as Record<string, unknown>;
      tools[k as ProviderId] = { ...(typeof c.model === "string" ? { model: c.model } : {}), ...(typeof c.effort === "string" ? { effort: c.effort } : {}), ...(typeof c.advisor === "string" ? { advisor: c.advisor } : {}), ...(typeof c.account === "string" ? { account: c.account } : {}), ...(typeof c.tree === "boolean" ? { tree: c.tree } : {}) };
    }
  return {
    ...(typeof d.repo === "string" ? { repo: d.repo } : {}),
    ...(typeof d.tool === "string" && TOOL_IDS.includes(d.tool) ? { tool: d.tool as ProviderId } : {}),
    ...(d.where === "terminal" || d.where === "hosted" ? { where: d.where } : {}),
    tools,
  };
}

/** What "Set as default" writes: the dialog's choice for the project (`project set-default`). */
export interface ProjectDefaultChoice {
  repo?: string;
  tool?: ProviderId;
  model?: string;
  effort?: string;
  advisor?: string;
  account?: string;
  tree?: boolean;
  where?: "terminal" | "hosted";
  clear?: boolean;
}

/** `project set-default <id> --revision N [...] --json`: the project's start defaults, written explicitly (2.1). A stale revision refuses (`stale-revision`). */
export async function setProjectDefault(id: string, revision: number, c: ProjectDefaultChoice): Promise<ProjectJson | null> {
  const args = [
    "project",
    "set-default",
    id,
    "--revision",
    String(revision),
    ...(c.repo ? ["--repo", c.repo] : []),
    ...(c.tool ? ["--tool", c.tool] : []),
    ...(c.tool && c.model ? ["--model", c.model] : []),
    ...(c.tool && c.effort ? ["--effort", c.effort] : []),
    ...(c.tool && c.advisor ? ["--advisor", c.advisor] : []),
    ...(c.tool && c.account ? ["--account", c.account] : []),
    ...(c.tool && c.tree !== undefined ? ["--tree", c.tree ? "on" : "off"] : []),
    ...(c.where ? ["--where", c.where] : []),
    ...(c.clear ? ["--clear"] : []),
    "--json",
  ];
  return projectOf((await runProjectCli(args)).project);
}

/** A `project` command refused (`{ok:false,error,message}` with `--json`): `missing-main`, `ambiguous-project`, `root-unavailable`, `no-member`, `not-found`, … */
export class ProjectCliError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "ProjectCliError";
  }
}

/** Runs a `project … --json` command: its answer, or its typed refusal as a {@link ProjectCliError} (exit 1, JSON on stdout). */
async function runProjectCli(args: string[]): Promise<Record<string, unknown>> {
  const out = await cli(args).execute();
  let v: unknown = null;
  try {
    v = JSON.parse(out.stdout || "null");
  } catch {
    v = null;
  }
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (o && o.ok === false) throw new ProjectCliError(typeof o.error === "string" ? o.error : "failed", typeof o.message === "string" ? o.message : "");
  if (out.code !== 0 || !o) {
    const lacking = lacksCommand(out, args);
    if (lacking !== null) throw new CliLacksCommand(lacking);
    throw new Error(out.stderr || `agent-nexus ${args.join(" ")} failed`);
  }
  return o;
}

function projectOf(v: unknown): ProjectJson | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  if (typeof p.id !== "string" || typeof p.name !== "string" || !Array.isArray(p.members)) return null;
  const members = p.members.flatMap((m): ProjectMemberJson[] => {
    if (!m || typeof m !== "object") return [];
    const x = m as Record<string, unknown>;
    if (typeof x.path !== "string") return [];
    return [{ kind: x.kind === "folder" ? "folder" : "repo", path: x.path, remote: typeof x.remote === "string" ? x.remote : null, main: x.main === true, ...(typeof x.startFolder === "string" ? { startFolder: x.startFolder } : {}), present: x.present !== false }];
  });
  const startDefaults = startDefaultsOf(p.startDefaults);
  return { id: p.id, name: p.name, revision: typeof p.revision === "number" ? p.revision : 1, members, pinned: p.pinned === true, archived: p.archived === true, order: typeof p.order === "number" ? p.order : 0, ...(startDefaults ? { startDefaults } : {}) };
}

/** `project list --json`: the stored projects, pinned first, archived left out. An unreadable file reads as none. */
export async function listProjects(): Promise<ProjectJson[]> {
  const o = await runProjectCli(["project", "list", "--json"]);
  return Array.isArray(o.projects) ? o.projects.map(projectOf).filter((p): p is ProjectJson => !!p) : [];
}

/** `project show <id> --json`: one project, each member with `present`. */
export async function showProject(id: string): Promise<ProjectJson> {
  const p = projectOf((await runProjectCli(["project", "show", id, "--json"])).project);
  if (!p) throw new ProjectCliError("not-found", id);
  return p;
}

/** `project resolve [<dir>] --project <id> --json`: where a start in the project lands — its main member (or
 *  start folder), or the member `dir`. A main that is gone refuses (`missing-main`), never falls through (J4). */
export async function resolveProjectStart(id: string, dir?: string): Promise<{ cwd: string; project: { id: string; name: string; revision: number } | null }> {
  const o = await runProjectCli(["project", "resolve", ...(dir ? [dir] : []), "--project", id, "--json"]);
  if (typeof o.cwd !== "string" || !o.cwd) throw new ProjectCliError("root-unavailable", "");
  const p = o.project as { id?: unknown; name?: unknown; revision?: unknown } | null;
  return { cwd: o.cwd, project: p && typeof p.id === "string" ? { id: p.id, name: typeof p.name === "string" ? p.name : p.id, revision: typeof p.revision === "number" ? p.revision : 1 } : null };
}

/** One member in `project git --json` (docs/contracts/project.md § The project's Git). */
export interface ProjectGitMemberJson {
  path: string;
  name: string;
  kind: "repo" | "folder";
  main: boolean;
  /** `unknown`: git did not answer (see `reason`) — never shown as clean. */
  state: "ok" | "unknown" | "no-git";
  reason?: string;
  branch: string | null;
  headSha: string | null;
  upstream: string | null;
  ahead: number | null;
  behind: number | null;
  dirty: boolean | null;
  changed: number | null;
  lastCommit: { sha: string; subject: string; at: string } | null;
}

export interface ProjectGitJson {
  readAt: string | null;
  members: ProjectGitMemberJson[];
  fetched: { member: string; ok: boolean; error?: string } | null;
}

const numOrNull = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const strOrNull = (v: unknown) => (typeof v === "string" ? v : null);

/** `project git <id> [--fetch <member>] --json`: every member's Git, read now; `fetch` runs `git fetch` in that one member first. */
export async function projectGit(id: string, fetch?: string): Promise<ProjectGitJson> {
  const o = await runProjectCli(["project", "git", id, ...(fetch ? ["--fetch", fetch] : []), "--json"]);
  const members = (Array.isArray(o.members) ? o.members : []).flatMap((m): ProjectGitMemberJson[] => {
    if (!m || typeof m !== "object") return [];
    const x = m as Record<string, unknown>;
    if (typeof x.path !== "string") return [];
    const state = x.state === "ok" || x.state === "no-git" ? x.state : "unknown";
    const lc = x.lastCommit as Record<string, unknown> | null;
    return [
      {
        path: x.path,
        name: typeof x.name === "string" ? x.name : x.path,
        kind: x.kind === "folder" ? "folder" : "repo",
        main: x.main === true,
        state,
        ...(typeof x.reason === "string" ? { reason: x.reason } : {}),
        branch: strOrNull(x.branch),
        headSha: strOrNull(x.headSha),
        upstream: strOrNull(x.upstream),
        ahead: numOrNull(x.ahead),
        behind: numOrNull(x.behind),
        // Only git saying so makes a member clean: anything but a boolean from an `ok` row is unknown.
        dirty: state === "ok" && typeof x.dirty === "boolean" ? x.dirty : null,
        changed: state === "ok" ? numOrNull(x.changed) : null,
        lastCommit: lc && typeof lc.sha === "string" ? { sha: lc.sha, subject: typeof lc.subject === "string" ? lc.subject : "", at: typeof lc.at === "string" ? lc.at : "" } : null,
      },
    ];
  });
  const f = o.fetched as Record<string, unknown> | undefined;
  return { readAt: strOrNull(o.readAt), members, fetched: f && typeof f.member === "string" ? { member: f.member, ok: f.ok === true, ...(typeof f.error === "string" ? { error: f.error } : {}) } : null };
}

/** `host start [profile] --cwd DIR [--model M] [--effort E] [--worktree]`: a hosted session.
 *  Resolves to the new session's key, null when the CLI names none. */
export async function hostStart(provider: ProviderId, cwd: string, profile?: string, choice?: StartChoice): Promise<string | null> {
  const out = await runCli(["host", "start", ...(profile ? [profile] : []), "--provider", provider, "--cwd", cwd, ...choiceFlags(choice), "--json"]);
  try {
    const key = (JSON.parse(out) as { key?: unknown }).key;
    return typeof key === "string" && key ? key : null;
  } catch {
    return null;
  }
}

/** `run [profile] --provider P --cwd DIR [--model M] [--effort E] [--worktree] --new-window`:
 *  the user's terminal opens a new window and starts the session there. Without
 *  a profile the CLI routes as for a plain start. */
export async function startInTerminal(provider: ProviderId, cwd: string, profile?: string, choice?: StartChoice): Promise<void> {
  await runCli(["run", ...(profile ? [profile] : []), "--provider", provider, "--cwd", cwd, ...choiceFlags(choice), "--new-window"]);
}

/** `host end <session> --yes`. */
export async function hostEnd(key: string): Promise<void> {
  await runCli(["host", "end", key, "--yes"]);
}

/** `host interrupt <session> --json`: what pressing Esc in a hosted session's running turn did. */
export interface HostInterruptJson {
  v: 1;
  op: "interrupt";
  key: string;
  via: "host" | null;
  status: "interrupted" | "pressed" | "refused";
  /** The CLI's own sentence (English). */
  reason: string;
  code?: "not_offered" | "not_running" | "waiting" | "lease_held";
}

/** `host interrupt <session> --json`: stops the running turn, keeping the session. A refusal exits 1
 *  with its answer still on stdout, so the answer decides, never the exit code; no answer throws. */
export async function hostInterrupt(key: string): Promise<HostInterruptJson> {
  const args = ["host", "interrupt", key, "--json"];
  const out = await cli(args).execute();
  let o: Partial<HostInterruptJson> | null = null;
  try {
    o = JSON.parse(lastLine(out.stdout)) as Partial<HostInterruptJson>;
  } catch {
    o = null;
  }
  if (o && o.op === "interrupt" && (o.status === "interrupted" || o.status === "pressed" || o.status === "refused") && typeof o.reason === "string") return o as HostInterruptJson;
  const lacking = out.code !== 0 ? lacksCommand(out, args) : null;
  if (lacking !== null) throw new CliLacksCommand(lacking);
  throw new Error(out.stderr?.trim() || `agent-nexus ${args.join(" ")} failed`);
}

/** `host respawn <session> --model M | --effort E`: next-turn model or thinking. */
export async function hostRespawn(key: string, change: { model?: string; effort?: string }): Promise<void> {
  await runCli(["host", "respawn", key, ...(change.model ? ["--model", change.model] : []), ...(change.effort ? ["--effort", change.effort] : [])]);
}

/** `sessions cleanup [<session>…] --yes`: remove the worktrees of merged sessions (dirty ones skipped); only those of `keys` when given. */
/** What Clean up removed, and what it left with the reason. */
export interface CleanupJson {
  removed: string[];
  skipped: { path: string; reason: string }[];
  /** The removed trees Agent Nexus made, with their branch, the main checkout it lives in and the tree's head (the tip delete-branch must still find). */
  branches?: { path: string; branch: string; main: string; head: string }[];
}
export async function cleanupMerged(keys: string[] = []): Promise<CleanupJson> {
  const o = JSON.parse(await runCli(["sessions", "cleanup", ...keys, "--yes", "--json"])) as Partial<CleanupJson>;
  const branches = Array.isArray(o.branches) ? o.branches.filter((b) => typeof b?.branch === "string" && typeof b?.main === "string" && typeof b?.path === "string" && typeof b?.head === "string") : [];
  return { removed: Array.isArray(o.removed) ? o.removed : [], skipped: Array.isArray(o.skipped) ? o.skipped : [], branches };
}

/** `pr create <session> --json` without `--yes`: what Create PR would do, or why it cannot. */
export interface PrPlanJson {
  branch: string | null;
  /** The commit the push sends. */
  head: string | null;
  base: string | null;
  baseRemote: string;
  /** Branches on the base remote a PR could go into. */
  bases: string[];
  /** The remote the push goes to. */
  remote: string;
  /** The full ref the push writes there (`refs/heads/…`). */
  ref: string | null;
  /** The URL the push goes to, as git resolves it. */
  pushUrl: string | null;
  /** The GitHub repository the PR opens in (`owner/name`). */
  repo: string | null;
  upstream: string | null;
  setsUpstream: boolean;
  /** Commits ahead of the base: what the PR holds. */
  ahead: number | null;
  title: string;
  uncommitted: number;
  existing: { number: number; url: string } | null;
  problem: { message: string; fix: string } | null;
}
export async function prCreatePlan(key: string, base?: string): Promise<PrPlanJson> {
  return JSON.parse(await runCli(["pr", "create", key, ...(base ? ["--base", base] : []), "--json"])) as PrPlanJson;
}

/** What a Create PR confirm showed: the CLI refuses when the push part changed since. */
export interface PrConfirmJson {
  branch: string;
  head: string;
  remote: string;
  ref: string;
  pushUrl: string;
  repo: string;
  base: string;
  title: string;
}

/** `pr create <session> --yes --json` bound to what was confirmed: push and create the PR; the PR's URL. */
export async function prCreate(key: string, c: PrConfirmJson): Promise<string> {
  const args = ["pr", "create", key, "--base", c.base, "--title", c.title, "--expect-branch", c.branch, "--expect-head", c.head, "--expect-remote", c.remote, "--expect-ref", c.ref, "--expect-push-url", c.pushUrl, "--expect-repo", c.repo, "--yes", "--json"];
  const out = await cli(args).execute();
  let o: { ok?: boolean; error?: string; url?: string } = {};
  try {
    o = JSON.parse(out.stdout.trim().split("\n").pop() ?? "{}");
  } catch {
    /* not JSON: fall through to the exit code */
  }
  if (out.code !== 0 || o.ok === false || !o.url) throw new Error(o.error || out.stderr || "agent-nexus pr create failed");
  return o.url;
}

export type ShipStage = "done" | "not done" | "unknown" | "skipped";
export type ShipNext = "commit-push-pr" | "push-pr" | "pr" | "view" | "commit-push" | "push" | "nothing";

/** `ship <session> --json`: what one confirmation would commit, push and open, and where each stage stands. */
export interface ShipPlanJson {
  /** A tree the session owns: every change ships. */
  owned: boolean;
  /** Why only the staged set ships (null when owned). */
  shared: "checkout" | "started-elsewhere" | "others" | null;
  /** The other live sessions in the checkout, when that is why. */
  others: string[];
  files: { path: string; status: "A" | "M" | "D" }[];
  left: number;
  /** The change set's content, bound by the confirmation. */
  content: string;
  branch: string | null;
  rename: { from: string; to: string } | null;
  head: string | null;
  remote: string;
  ref: string | null;
  pushUrl: string | null;
  repo: string | null;
  base: string | null;
  title: string;
  stages: { commit: ShipStage; push: ShipStage; pr: ShipStage };
  next: ShipNext;
  existing: { number: number; url: string } | null;
  problem: { message: string; fix: string } | null;
  /** What the push carries that changes later in production (harness 2.7), each with the statements to show. */
  later: ShipLaterJson[];
  /** The push through the D4 floor: `run`, or what the owner must answer; `code` is what the app shows (translated), `reason` the CLI's English. */
  floor: ShipFloorJson;
  /** `later` and `floor` as the hash the confirmation binds; "" when nothing needs the owner. */
  effects: string;
}

export type ShipFloorCode = "none" | "run" | "unknown" | "production" | "protected" | "reserved" | "unclassified" | "other";
export type ShipTargetClass = "local" | "development" | "staging" | "production" | "unknown";

export interface ShipFloorJson {
  verdict: string;
  reason: string;
  code: ShipFloorCode;
  /** Where the push lands (D9); null host: a path on this machine. */
  target: { class: ShipTargetClass; host: string | null } | null;
}

export interface ShipLaterJson {
  kind: "migration" | "infra" | "deploy-tag" | "unreadable";
  file: string;
  show: string[];
  reason: string;
}

/** A plan from a CLI that predates a field reads as having none; the CLI itself still refuses an unacknowledged set. */
const shipPlanOf = (p: ShipPlanJson): ShipPlanJson => ({
  ...p,
  shared: p.shared ?? null,
  others: p.others ?? [],
  later: p.later ?? [],
  // A floor without a code is shown as the generic ask, never as the CLI's English.
  floor: { verdict: p.floor?.verdict ?? "run", reason: p.floor?.reason ?? "", code: p.floor?.code ?? (p.floor && p.floor.verdict !== "run" ? "other" : "run"), target: p.floor?.target ?? null },
  effects: p.effects ?? "",
});

export async function shipPlan(key: string, repo?: string): Promise<ShipPlanJson> {
  return shipPlanOf(JSON.parse(await runCli(["ship", key, ...repoArgs(repo), "--json"])) as ShipPlanJson);
}

/** What a Ship confirmation showed: the CLI refuses when any of it changed since. */
export interface ShipConfirmJson {
  branch: string;
  head: string;
  remote: string;
  ref: string;
  pushUrl: string;
  repo: string;
  content: string;
  /** The PR's base, and the stages the sheet agreed to run (`commit,push,pr`). */
  base: string;
  stages: string;
  message: string;
  title: string;
  body: string;
  /** The acknowledged `ShipPlanJson.effects`; "" when there was nothing to acknowledge. */
  effects: string;
}

/** A refused ship: the CLI's reason, and the plan to show again when a commit hook changed files. */
export class ShipRefusedError extends Error {
  constructor(
    message: string,
    readonly plan?: ShipPlanJson,
  ) {
    super(message);
  }
}

/** `ship <session> --yes --json` bound to what was confirmed: the stages it ran, and the PR's URL when there is one. */
export async function ship(key: string, c: ShipConfirmJson, repo?: string): Promise<{ ran: string[]; url: string | null }> {
  const args = [
    "ship",
    key,
    ...repoArgs(repo),
    ...(c.message.trim() ? ["--message", c.message] : []),
    "--title",
    c.title,
    ...(c.body.trim() ? ["--body", c.body] : []),
    "--expect-branch",
    c.branch,
    "--expect-head",
    c.head,
    "--expect-remote",
    c.remote,
    "--expect-ref",
    c.ref,
    "--expect-push-url",
    c.pushUrl,
    "--expect-repo",
    c.repo,
    "--expect-content",
    c.content,
    "--expect-base",
    c.base,
    "--expect-stages",
    c.stages,
    ...(c.effects ? ["--expect-effects", c.effects] : []),
    "--yes",
    "--json",
  ];
  const out = await cli(args).execute();
  let o: { ok?: boolean; error?: string; url?: string | null; ran?: string[]; plan?: ShipPlanJson } = {};
  try {
    o = JSON.parse(out.stdout.trim().split("\n").pop() ?? "{}");
  } catch {
    /* not JSON: fall through to the exit code */
  }
  if (out.code !== 0 || o.ok !== true) throw new ShipRefusedError(o.error || out.stderr || "agent-nexus ship failed", o.plan ? shipPlanOf(o.plan) : undefined);
  return { ran: Array.isArray(o.ran) ? o.ran : [], url: typeof o.url === "string" ? o.url : null };
}

/** The platform's list separator for `--repos` (the CLI splits on `path.delimiter`). */
export type ListPlatform = "windows" | "other";
const listPlatform = (): ListPlatform => (typeof navigator !== "undefined" && /\bWindows\b/.test(navigator.userAgent) ? "windows" : "other");
/** The character `--repos` splits on here. Pure. */
export const repoListSeparator = (platform: ListPlatform = listPlatform()): ";" | ":" => (platform === "windows" ? ";" : ":");
/** Several toplevels as one `--repos` value, in the order given. A toplevel holding the separator would be split
 *  into other paths, so it is never sent: the sheet leaves such a checkout out, and this refuses it. Pure. */
export const repoListArg = (list: readonly string[], platform: ListPlatform = listPlatform()): string => {
  const sep = repoListSeparator(platform);
  const bad = list.find((x) => x.includes(sep));
  if (bad !== undefined) throw new Error(`cannot pass ${bad} in a repository list: its path contains "${sep}"`);
  return list.join(sep);
};

/** `ship <session> --repos … --json` (road-to-projects-that-know-their-repositories 4.3, J11): one bound plan per
 *  checkout, in the order given, and the hash `--expect-set` binds. */
export interface ShipSetPlanJson {
  set: true;
  repositories: NonNullable<SessionRow["repositories"]>;
  items: { toplevel: string; name: string; plan: ShipPlanJson }[];
  expectSet: string;
}

export type ShipSetOutcome = "shipped" | "nothing" | "refused" | "failed" | "not attempted";

/** One repository's answer after a set ran; `plan` is its new preview when a commit hook changed files. */
export interface ShipSetResultJson {
  toplevel: string;
  name: string;
  outcome: ShipSetOutcome;
  stages?: Partial<Record<"commit" | "push" | "pr", ShipStage>>;
  ran?: string[];
  url?: string | null;
  commit?: string;
  error?: string;
  plan?: ShipPlanJson;
}

/** `ship <session> --repos … --yes --expect-set H --json`: per repository what happened. A set refused as a
 *  whole (the plans changed since the preview) has no results and carries the CLI's reason. */
export interface ShipSetAnswerJson {
  ok: boolean;
  results: ShipSetResultJson[];
  error?: string;
  /** Why the set was refused as a whole ("plan-changed", "problem", "owner", …); every item is then "not attempted". */
  code?: string;
}

export interface ShipSetOpts {
  message?: string;
  platform?: ListPlatform;
}

const setArgs = (key: string, toplevels: readonly string[], o: ShipSetOpts) => ["ship", key, "--repos", repoListArg(toplevels, o.platform), ...(o.message?.trim() ? ["--message", o.message] : [])];

export async function shipSetPlan(key: string, toplevels: readonly string[], opts: ShipSetOpts = {}): Promise<ShipSetPlanJson> {
  const o = JSON.parse(await runCli([...setArgs(key, toplevels, opts), "--json"])) as ShipSetPlanJson;
  return { ...o, repositories: o.repositories ?? [], items: (o.items ?? []).map((i) => ({ ...i, plan: shipPlanOf(i.plan) })) };
}

/** Runs the set bound to `expectSet`. A refused or failed repository is an answer, not an error: the results come back. */
export async function shipSet(key: string, toplevels: readonly string[], expectSet: string, opts: ShipSetOpts = {}): Promise<ShipSetAnswerJson> {
  const out = await cli([...setArgs(key, toplevels, opts), "--yes", "--expect-set", expectSet, "--json"]).execute();
  let o: { ok?: boolean; error?: string; code?: string; results?: ShipSetResultJson[] } | null = null;
  try {
    o = JSON.parse(out.stdout.trim().split("\n").pop() ?? "");
  } catch {
    /* not JSON: the exit code and stderr say what happened */
  }
  if (!o || typeof o !== "object") throw new Error(out.stderr || "agent-nexus ship failed");
  const results = Array.isArray(o.results) ? o.results.map((r) => (r.plan ? { ...r, plan: shipPlanOf(r.plan) } : r)) : [];
  return { ok: out.code === 0 && o.ok === true, results, ...(o.error ? { error: o.error } : {}), ...(typeof o.code === "string" && o.code ? { code: o.code } : {}) };
}

/** "Later": hide one item until it changes. */
export async function needsLater(id: string): Promise<void> {
  await runCli(["needs", "later", id]);
}

/** `needs allow|deny <session> <approval> --json`: answer an approval through
 *  its chat's inbox. Not applied (already answered, no chat holds it) throws
 *  with the CLI's reason. */
export async function needsAnswer(key: string, approvalId: string, decision: "allow" | "deny"): Promise<void> {
  const out = await cli(["needs", decision, key, approvalId, "--json"]).execute();
  let r: { status?: string; reason?: string } = {};
  try {
    r = JSON.parse(out.stdout) as typeof r;
  } catch {
    /* no JSON: the error is in stderr */
  }
  if (r.status !== "applied") throw new Error(r.reason || out.stderr || `agent-nexus needs ${decision} failed`);
}

/** A proposal's receipt as `needs accept|decline --json` prints it (src/link/proposals.ts `receipt`). */
export interface ProposalReceipt {
  state: "pending" | "accepted" | "declined" | "expired";
  outcome?: { ok: boolean; detail: string; session?: string };
}

/** `needs accept|decline <proposal> --json`: the person decides an MCP proposal
 *  (road-to-one-session-behind-every-door 7.5). No receipt throws with the CLI's error. */
export async function needsDecide(id: string, decision: "accept" | "decline"): Promise<ProposalReceipt> {
  const out = await cli(["needs", decision, id, "--json"]).execute();
  let r: Partial<ProposalReceipt> = {};
  try {
    r = JSON.parse(lastLine(out.stdout)) as typeof r;
  } catch {
    /* no JSON: the error is in stderr */
  }
  const states: readonly string[] = ["pending", "accepted", "declined", "expired"];
  if (typeof r.state !== "string" || !states.includes(r.state)) throw new Error(lastLine(out.stderr) || `agent-nexus needs ${decision} failed`);
  return { state: r.state, ...(r.outcome && typeof r.outcome.ok === "boolean" ? { outcome: { ok: r.outcome.ok, detail: String(r.outcome.detail ?? ""), ...(typeof r.outcome.session === "string" ? { session: r.outcome.session } : {}) } } : {}) };
}

/** `needs shot <id> answered|dismiss --json`: a screenshot request (road-to-one-bar 9.2) is closed, either by the
 *  send that answered it from its session's composer or by the person. A refusal throws with the CLI's error. */
export async function needsShot(id: string, op: "answered" | "dismiss"): Promise<void> {
  const out = await cli(["needs", "shot", id, op, "--json"]).execute();
  const refused = jsonRefusal(out.stdout);
  if (out.code !== 0 || refused !== null) throw new Error(refused ?? (lastLine(out.stderr) || `agent-nexus needs shot ${op} failed`));
}

/** `needs seen`: the "while you were away" summary was looked at; it stays until then. */
export async function needsSeen(): Promise<void> {
  await runCli(["needs", "seen"]);
}

/** Tell the background service whether the window is shown, so it can pause
 *  work only the window displays (the PR refresh). Best-effort. */
export async function reportVisibility(visible: boolean): Promise<void> {
  // Only the main window's visibility pauses the refresh; the tray and pet
  // capabilities hold no plain `agent-nexus` entry, so a call there is refused.
  if (currentLabel() !== "main") return;
  try {
    await cli(["app-visibility", visible ? "visible" : "hidden"]).execute();
  } catch {
    /* a CLI without the command (older-cli.ts): nothing pauses, nothing breaks */
  }
}

/** The CLI does not have the command: it printed its whole usage text instead (exit 1, nothing on
 *  stderr), or, having the parent but not the subcommand, its parent's usage line on stderr
 *  ({@link parentUsageLacks}). The CLI predates the command (older-cli.ts), and the caller shows its absent state. */
export class CliLacksCommand extends Error {
  constructor(readonly command: string) {
    super(`agent-nexus ${command}: not in this CLI`);
    this.name = "CliLacksCommand";
  }
}

/** The first line of the CLI's usage text, under either name it has shipped as. */
const USAGE_TEXT = /^agent-(nexus|switch) — /;

/** The head of a usage text on stderr: `usage: agent-nexus <command> …`, or `usage:` alone with the commands on the
 *  indented lines below it (`die` adds `error: `). */
const USAGE_HEAD = /^(?:error: )?usage:(?:\s+(.*))?$/;
/** One command in a usage text, the program name taken off. */
const USAGE_PROGRAM = /^agent-(?:nexus|switch) (.+)$/;
/** A subcommand word, and the head of an alternative naming one or several (`get|set|clear`). */
const SUB_WORD = /^[a-z][a-z0-9-]*$/;
const SUB_WORDS = /^[a-z][a-z0-9-]*(?:\|[a-z][a-z0-9-]*)*$/;

/** The commands of the first usage text on stderr, program name taken off: the head line's and every indented line's
 *  right below it. Null when there is none, or a line of it is not a command (wrapped prose, a placeholder). Pure. */
function usageBlock(stderr: string): string[] | null {
  const lines = (stderr ?? "").replace(/\r/g, "").split("\n");
  const at = lines.findIndex((l) => USAGE_HEAD.test(l.trim()));
  if (at < 0) return null;
  const parts: string[] = [];
  const head = USAGE_HEAD.exec(lines[at]!.trim())![1];
  if (head !== undefined) parts.push(head);
  for (const l of lines.slice(at + 1)) {
    if (!/^\s+\S/.test(l)) break;
    parts.push(l.trim());
  }
  const block: string[] = [];
  for (const part of parts) {
    const m = USAGE_PROGRAM.exec(part);
    if (!m) return null;
    block.push(m[1]!);
  }
  return block.length ? block : null;
}

/** `a | b (c | d) | e` → `a`, `b (c | d)`, `e`: a `|` inside brackets belongs to an option, not to the list. Pure. */
function topAlternatives(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === "[" || c === "(" || c === "<") depth++;
    else if ((c === "]" || c === ")" || c === ">") && depth > 0) depth--;
    else if (depth === 0 && line.startsWith(" | ", i)) {
      out.push(line.slice(from, i));
      from = i + 3;
      i += 2;
    }
  }
  out.push(line.slice(from));
  return out;
}

/**
 * The command a CLI lacks when it answered `words` (the call's words, flags left out) with the usage text of a
 * parent it has: a CLI that has `clip` but not `clip marks` prints `usage: agent-nexus clip add … | list … | paste …`,
 * whose alternatives name no `marks`. The whole usage text is read: alternatives on one line (` | `) and on the
 * indented lines below the head (`files`, `project`). Returns `clip marks`, or null when an alternative anywhere in
 * it has the subcommand (today's CLI refusing bad arguments), when it is not a parent's list of subcommands (an
 * alternative starts with a placeholder or `…`: the next word may be a value; a line is not a command), or when
 * there is no usage text at all. Pure.
 */
export function parentUsageLacks(stderr: string, words: readonly string[]): string | null {
  const block = usageBlock(stderr);
  if (!block) return null;
  for (let k = words.length - 1; k >= 1; k--) {
    const parent = words.slice(0, k).join(" ");
    const lines = block.filter((l) => l.startsWith(`${parent} `));
    if (!lines.length) continue;
    const sub = words[k]!;
    if (!SUB_WORD.test(sub)) return null;
    for (const line of lines) {
      for (const raw of topAlternatives(line.slice(parent.length + 1))) {
        // An alternative may repeat the parent (`protection set …`).
        const alt = raw.trim().startsWith(`${parent} `) ? raw.trim().slice(parent.length + 1) : raw.trim();
        const head = alt.split(" ")[0] ?? "";
        // Flags only (`protection [--json]`): the parent on its own, no subcommand.
        if (head.startsWith("[-")) continue;
        if (!SUB_WORDS.test(head)) return null;
        if (head.split("|").includes(sub)) return null;
      }
    }
    return words.slice(0, k + 1).join(" ");
  }
  return null;
}

/**
 * The command the CLI lacks, from its answer to `args`: its whole usage text (it lacks the top-level command; on
 * stdout with nothing on stderr, or on stderr alone), or a parent's usage line ({@link parentUsageLacks}). Null
 * when the answer is anything else. `top` keeps the name to that many words when the whole text answered.
 */
function lacksCommand(out: { stdout?: string; stderr?: string }, args: readonly string[], top = Infinity): string | null {
  const words = args.filter((a) => !a.startsWith("-"));
  const stdout = (out.stdout ?? "").trimStart();
  const stderr = (out.stderr ?? "").trimStart();
  if ((!stderr && USAGE_TEXT.test(stdout)) || (!stdout && USAGE_TEXT.test(stderr))) return words.slice(0, top).join(" ");
  return parentUsageLacks(stderr, words);
}

async function runCli(args: string[]): Promise<string> {
  const out = await cli(args).execute();
  if (out.code !== 0) {
    const lacking = lacksCommand(out, args);
    if (lacking !== null) throw new CliLacksCommand(lacking);
    throw new Error(out.stderr || `agent-nexus ${args.join(" ")} failed`);
  }
  return out.stdout;
}

// ---- agent-config companion CLI (separate binary; scoped shell entries) ----

/** Installed agent-config version via `agent-config --version`; null when the
 *  binary is absent (spawn fails / not on PATH) or prints nothing parseable. */
export async function agentConfigVersion(): Promise<string | null> {
  try {
    const out = await Command.create("agent-config", ["--version"]).execute();
    if (out.code !== 0) return null;
    return parseAgentConfigVersion(out.stdout);
  } catch {
    return null; // not installed / not on PATH
  }
}

// ---- agent-config local server (embedded settings — ac.rs Tauri commands) ----
// All AC API traffic goes through Rust: a Rust request sends no Origin header,
// so AC's browser-origin allow-list is skipped by design; a fetch() from this
// webview (Origin tauri://localhost) would be 403'd. The webview only renders.

/** Read-only discovery: discovery file + pid liveness + authed ping. */
export async function acDiscover(): Promise<AcStatus> {
  return invoke<AcStatus>("ac_discover");
}

/** Discover; when not live, spawn `agent-config ui:serve --no-open` and wait
 *  (bounded) for the discovery file + authed ping. Rejects with an AcError —
 *  a wedged server is never killed here (see acForceRestart). */
export async function acEnsure(): Promise<AcStatus> {
  return invoke<AcStatus>("ac_ensure");
}

/** Loopback AC API call via Rust. Non-2xx resolves with its status (the caller
 *  decides what a 404/422 means); a 401 that survives the built-in one-shot
 *  recovery (re-discover + token re-read + retry) rejects with tokenRotated. */
export async function acApi(method: string, path: string, body?: string): Promise<AcApiResponse> {
  return invoke<AcApiResponse>("ac_api", { method, path, body: body ?? null });
}

/** Wedged case ONLY (pid alive, ping dead): kill the recorded pid, respawn,
 *  take ownership. The UI must get explicit user consent before calling this. */
export async function acForceRestart(): Promise<AcStatus> {
  return invoke<AcStatus>("ac_force_restart");
}

/** Shut the server down if AS spawned it (POST /api/v1/shutdown, SIGTERM
 *  fallback); a server AS merely found is left running. Also runs
 *  automatically on app exit. */
export async function acRelease(): Promise<void> {
  return invoke("ac_release");
}

/** Open (or focus) the separate settings WebviewWindow. The URL — including
 *  the bearer token — is built entirely in Rust; the token never enters this
 *  webview's JS context. Emits `ac-settings-closed` to this window when the
 *  settings window is destroyed. Currently not UI-wired (owner decision
 *  2026-07-24: the browser flow is the Settings entry) — returns to the UI
 *  once agent-config ships its embed contract. `accent` names a brand colour
 *  of the shared token set; Rust drops any other value. */
export async function acOpenSettingsWindow(theme: "light" | "dark", profile?: string, accent?: string): Promise<AcStatus> {
  return invoke<AcStatus>("ac_open_settings_window", { theme, accent: accent ?? null, profile: profile ?? null });
}

/** The "Settings" entry: opens AC's own browser bootstrap URL, built and
 *  opened entirely in Rust (token stays out of this webview). Ensures a live
 *  server first and returns its status for the card's provenance line. */
export async function acOpenInBrowser(): Promise<AcStatus> {
  return invoke<AcStatus>("ac_open_in_browser");
}

// ---- share: link the global (default ~/.claude) skills/commands/agents/CLAUDE.md
// into every Claude profile, so a profile inherits the globally-installed
// agent-config content. Account files (.credentials.json/.claude.json) are never
// shared. Directory links auto-reflect global updates; file links are reconciled
// by `share sync`. ----

export interface ShareStatus {
  active: boolean;
  source: string;
  /** `prompts`: history.jsonl (↑ / Ctrl+R) is linked too (when absent: older-cli.ts). */
  profiles: { name: string; shared: boolean; prompts?: boolean }[];
}

/** Real share state (from each profile's link manifest, not a cached flag).
 *  No `--source` flag: the CLI's `share status` only ECHOES a passed source
 *  back (it never persists one), so the GUI owns the source selection
 *  (settings-store) and reads the plain link state here. */
export async function shareStatus(): Promise<ShareStatus> {
  return JSON.parse(await runCli(["share", "status", "--json"]));
}

/** Link a source tree's content into every profile. `source` is a Claude
 *  profile name or "default" (= the global ~/.claude), matching the CLI's
 *  `share on --source <profile|default>`. */
export async function shareOn(source = "default"): Promise<void> {
  await runCli(["share", "on", "--source", source]);
}

/** Remove agent-switch-managed links from every profile (profile-own files untouched). */
export async function shareOff(): Promise<void> {
  await runCli(["share", "off"]);
}

/** Reconcile forked file-links (e.g. CLAUDE.md after an atomic write) back to
 *  links — against the same source the links were created from. */
export async function shareSync(source = "default"): Promise<void> {
  await runCli(["share", "sync", "--source", source]);
}

// ---- tooling readout (`agent-nexus tooling --json`): the Tooling section's
// ONLY data channel. Detection lives in the CLI (src/tooling.ts) — the GUI
// renders the readout and never shells out to probe binaries on its own. ----

/** Full detection sweep, run by the CLI (measured ≈850 ms cold — the caller
 *  caches the result and shows its age rather than re-sweeping per render). */
export async function toolingStatus(): Promise<ToolingEntry[]> {
  return JSON.parse(await runCli(["tooling", "--json"]));
}

/** Run `agent-nexus tooling install|upgrade <id>` in the background (no
 *  terminal). Rejects with the CLI's stderr on a non-zero exit. The CLI runner
 *  augments PATH itself (npmSearchPath), so npm resolves even from the
 *  stripped GUI environment. */
export async function runToolingAction(action: "install" | "upgrade", id: ToolingId): Promise<void> {
  await runCli(["tooling", action, id]);
}

export async function listProfiles(): Promise<ProfileRow[]> {
  return JSON.parse(await runCli(["list", "--json"]));
}

export async function activeStatus(provider: ProviderId = "claude"): Promise<StatusJson | null> {
  // A non-zero exit here means "no active profile / no usage yet" — a normal
  // empty state, not an error. Only a spawn failure (binary not found) rejects,
  // which `execute()` surfaces by throwing. Never let a missing active profile
  // blank the whole panel.
  const out = await Command.create("agent-nexus", ["status", "--provider", provider, "--json"]).execute();
  if (out.code !== 0) return null;
  return JSON.parse(out.stdout);
}

export async function switchProfile(provider: ProviderId, name: string): Promise<void> {
  await runCli(["use", name, "--provider", provider]);
}

/** Args for `rebind <account> --profile <running>` — point the RUNNING claude
 *  profile's credential store at another account (macOS live rebind, ADR-003).
 *  Pure builder (testable); claude-only, matching the CLI default. */
export function rebindArgs(account: string, profile: string): string[] {
  return ["rebind", account, "--profile", profile];
}

/** Switch a RUNNING claude profile to another account via the CLI `rebind` path.
 *  User-interaction-gated: only ever called on an explicit click in the
 *  Switch-account dialog — there is NO automatic switch. The live session adopts
 *  the new account on its next message. Rejects with the CLI stderr on failure
 *  (e.g. the non-macOS refusal), which the caller surfaces. */
export async function rebindTo(account: string, profile: string): Promise<void> {
  await runCli(rebindArgs(account, profile));
}

/** Args for `rebind <account> --when-idle --profile <running> --session <id>` —
 *  ARM a live switch for the end of the session's current turn (D3). */
export function armRebindArgs(account: string, profile: string, sessionId: string): string[] {
  return ["rebind", account, "--when-idle", "--profile", profile, "--session", sessionId];
}

/** Arm a switch: only ever on an explicit confirmed click. The daemon runs the
 *  ordinary `rebind` (all guards) at the next busy → idle edge. */
export async function armRebind(account: string, profile: string, sessionId: string): Promise<void> {
  await runCli(armRebindArgs(account, profile, sessionId));
}

/** Args for `rebind --cancel --profile <p>` — drop an armed switch. */
export function cancelArmArgs(profile: string): string[] {
  return ["rebind", "--cancel", "--profile", profile];
}

export async function cancelArm(profile: string): Promise<void> {
  await runCli(cancelArmArgs(profile));
}

/** Clear the active profile for a provider (no profile active afterwards). */
export async function deactivateProfile(provider: ProviderId): Promise<void> {
  await runCli(["deactivate", "--provider", provider]);
}

/** Session monitoring: install / remove the agent-nexus lifecycle hooks in EVERY
 *  Claude profile's settings.json (additive, idempotent, reversible). No profile
 *  arg → the CLI applies it to all claude profiles. */
export async function installSessionHooks(): Promise<void> {
  await runCli(["hooks", "install"]);
}

export async function uninstallSessionHooks(): Promise<void> {
  await runCli(["hooks", "uninstall"]);
}

/**
 * Delete a profile. `--force` makes the CLI deactivate it first when it is the
 * active one (and skip the live-session guard), so an active profile is
 * deactivated-then-deleted in a single step. Destructive — the UI gates this
 * behind an explicit confirm.
 */
export async function removeProfile(provider: ProviderId, name: string): Promise<void> {
  await runCli(["remove", name, "--provider", provider, "--force"]);
}

/** Sign a profile out: its stored login goes; the account, settings, sessions and pinned account stay. */
export async function logoutProfile(provider: ProviderId, name: string): Promise<void> {
  await runCli(["logout", name, "--provider", provider, "--yes"]);
}

/** Rename a profile (name only; its tag is carried over). */
export async function renameProfile(provider: ProviderId, from: string, to: string): Promise<void> {
  assertValidName(to);
  await runCli(["rename", from, to, "--provider", provider]);
}

/** Profile names allowed in the create form. Restricted so it is safe to pass
 *  as a pty command argument and matches the CLI's own name rule. */
export const PROFILE_NAME_RE = /^[A-Za-z0-9._-]+$/;

export function assertValidName(name: string): void {
  if (!PROFILE_NAME_RE.test(name)) {
    throw new Error("Name may only contain letters, numbers, dot, dash, underscore.");
  }
}

/**
 * Args for the interactive flows that run in the EMBEDDED terminal (no external
 * window). `add` triggers the provider's first login; `run` opens a session.
 * Both are TTY-interactive, so they run in the in-app pty rather than a
 * headless spawn or a Terminal.app window.
 */
const BROWSER_ID_RE = /^[a-z0-9-]+$/;

/** Where the sign-in page opens: Agent Nexus's own sign-in window (`app`), the default browser, or a chosen one. */
export const APP_WINDOW = "agent-switch";
export const DEFAULT_BROWSER_ID = "default";

/** `browser`: APP_WINDOW (the CLI's default from the app), DEFAULT_BROWSER_ID, or a browser id. `isolated`: the account's own browser profile (only with a chosen browser). */
function signInTarget(browser: string | undefined, isolated: boolean): string[] {
  if (!browser || browser === APP_WINDOW) return [];
  if (browser === DEFAULT_BROWSER_ID || !BROWSER_ID_RE.test(browser)) return ["--window", "browser"];
  return ["--browser", browser, ...(isolated ? ["--isolated"] : [])];
}

export function loginArgs(provider: ProviderId, name: string, browser?: string, isolated = false): string[] {
  assertValidName(name);
  return ["add", name, "--provider", provider, ...signInTarget(browser, isolated)];
}

export function reloginArgs(provider: ProviderId, name: string, browser?: string, isolated = false): string[] {
  assertValidName(name);
  return ["login", name, "--provider", provider, ...signInTarget(browser, isolated)];
}

export interface BrowserInfo {
  id: string;
  name: string;
  /** Can keep one profile per account (`--isolated`). */
  isolatable?: boolean;
}

/** Browsers `login --browser` can open (macOS / Linux; empty elsewhere). */
export async function listBrowsers(): Promise<BrowserInfo[]> {
  const out = await cli(["browsers", "--json"]).execute();
  if (out.code !== 0) return [];
  try {
    const list = JSON.parse(out.stdout) as BrowserInfo[];
    return Array.isArray(list)
      ? list.filter((b) => typeof b?.id === "string" && BROWSER_ID_RE.test(b.id) && typeof b.name === "string").map((b) => ({ id: b.id, name: b.name, isolatable: b.isolatable === true }))
      : [];
  } catch {
    return [];
  }
}

export function sessionArgs(provider: ProviderId, name: string, cwd?: string, choice?: StartChoice): string[] {
  return ["run", name, "--provider", provider, ...(cwd ? ["--cwd", cwd] : []), ...choiceFlags(choice)];
}

/** claude.ai in the persistent per-profile browser — a browser window, not a
 *  terminal, so it stays a fire-and-forget spawn. */
export async function openWeb(name: string): Promise<void> {
  Command.create("agent-nexus", ["web", name]).spawn();
}

/** A single profile's own usage snapshot (Claude only; null for others or when
 *  no credential/usage is available). Per-profile — the GUI composes the view. */
/** `limits --json`: every account's stored usage readout (the daemon's poll, the
 *  app's last read or the history, whichever is newest). Local files only — no
 *  fetch — so it answers at once. Keyed `provider/name`. */
export async function storedUsage(): Promise<Map<string, UsageSnapshot>> {
  const o = JSON.parse(await runCli(["limits", "--json"]));
  const out = new Map<string, UsageSnapshot>();
  for (const a of Array.isArray(o?.accounts) ? o.accounts : []) {
    if (a && typeof a.id === "string" && a.snapshot && typeof a.snapshot.capturedAt === "string" && Array.isArray(a.snapshot.windows)) out.set(a.id, a.snapshot as UsageSnapshot);
  }
  return out;
}

export async function profileUsage(provider: ProviderId, name: string): Promise<UsageSnapshot | null> {
  const out = await cli(["status", "--provider", provider, name, "--json"]).execute();
  if (out.code !== 0) return null;
  try {
    return (JSON.parse(out.stdout) as StatusJson).usage;
  } catch {
    return null;
  }
}

/** Per-profile usage history for the Usage section's 30-day chart. Read-only —
 *  returns [] on any failure (including a CLI without the subcommand, older-cli.ts)
 *  so the chart degrades to its empty state instead of erroring. */
export async function usageHistory(provider: ProviderId = "claude"): Promise<UsageHistoryProfile[]> {
  try {
    return JSON.parse(await runCli(["usage", "history", "--provider", provider, "--json"]));
  } catch {
    return [];
  }
}

/** Set or clear a profile's label (Work / Personal / Other). */
export async function setProfileLabel(provider: ProviderId, name: string, label: ProfileLabel | null): Promise<void> {
  await runCli(["label", name, label ?? "none", "--provider", provider]);
}

/** Whether Agent Switch is installed too (`agent-nexus beside-switch`). A CLI
 *  without the command, or one that fails, answers that it is not. */
export async function besideSwitch(): Promise<{ installed: boolean; bridged: boolean; remove: string | null }> {
  try {
    const o = JSON.parse(await runCli(["beside-switch", "--json"]));
    return { installed: o.installed === true, bridged: o.bridged === true, remove: typeof o.remove === "string" ? o.remove : null };
  } catch {
    return { installed: false, bridged: false, remove: null };
  }
}

/** `activate`: terminals and the background service use the CLI this window
 *  runs. With `auto` (the start-up claim) a source-checkout CLI — the dev build
 *  under `task gui:dev` — claims nothing and reports `skipped`. */
export async function activateCli(opts: { auto?: boolean } = {}): Promise<
  | { cli: string; service: "repointed" | "unchanged" | "not-installed" }
  | { cli: string; service: "skipped"; skipped: "source-checkout"; active: string | null }
> {
  return JSON.parse(await runCli(opts.auto ? ["activate", "--auto", "--json"] : ["activate", "--json"]));
}

/** `shellenv install`: add the loader line to the user's shell startup file. */
export async function installShellIntegration(): Promise<{ shell: string; file: string; alreadyInstalled: boolean }> {
  return JSON.parse(await runCli(["shellenv", "install", "--json"]));
}

export async function setProfileDisabled(provider: ProviderId, name: string, disabled: boolean): Promise<void> {
  await runCli([disabled ? "disable" : "enable", name, "--provider", provider]);
}

/** `agent-config-root <name> own|global`: a Claude account's own agent-config
 *  root or the shared one; the settings server follows on its next call. */
export async function setAgentConfigRoot(name: string, own: boolean): Promise<void> {
  await runCli(["agent-config-root", name, own ? "own" : "global"]);
}

export async function setProfileColor(provider: ProviderId, name: string, color: string | null): Promise<void> {
  await runCli(["color", name, color ?? "none", "--provider", provider]);
}

export async function getAutoSwitch(): Promise<AutoSwitchMap> {
  return JSON.parse(await runCli(["autoswitch", "status", "--json"]));
}

export async function setAutoSwitch(
  provider: ProviderId,
  enabled: boolean,
  threshold?: number,
  tag?: AutoSwitchTag,
): Promise<void> {
  const args = ["autoswitch", enabled ? "on" : "off", "--provider", provider];
  if (threshold !== undefined) args.push("--threshold", String(threshold));
  if (tag !== undefined) args.push("--tag", tag);
  await runCli(args);
}

/** The message a session is sent after its account was switched at a limit
 *  (mirrors the CLI's `CONTINUE_TEXT`). */
export const CONTINUE_TEXT = "Continue where you left off.";

/** Type the continuation, or `text`, into a session Agent Nexus hosts (`continue [--text]`). */
export async function continueSession(key: string, text?: string): Promise<void> {
  await runCli(["continue", key, ...(text ? ["--text", text] : [])]);
}

/** `voice send --json`'s answer (the session core's door result). */
export interface VoiceSendResult {
  status: "delivered" | "queued" | "refused" | "expired";
  via: "chat" | "host" | null;
  reason: string;
  input?: { mode: "voice"; seen: boolean } | null;
}

/**
 * Spoken text into a running session (`voice send <key> <text> --json`), never
 * marked as seen; a refusal is an answer, not a throw. A turn the owner read and
 * sent goes through the window's own bridge input instead.
 */
export async function voiceSend(key: string, text: string): Promise<VoiceSendResult> {
  const out = await cli(["voice", "send", key, text, "--json"]).execute();
  try {
    return JSON.parse(out.stdout) as VoiceSendResult;
  } catch {
    if (lacksCommand(out, ["voice", "send"]) !== null) throw new CliLacksCommand("voice send");
    throw new Error(out.stderr || "agent-nexus voice send failed");
  }
}

/** `voice start --json`'s answer: an announcement, a question, a start's receipt, or why not. */
export interface VoiceStartResult {
  status: "announced" | "question" | "refused" | "started" | "failed" | "pending";
  reason?: string;
  project?: { id: string; name: string };
  folder?: string;
  agent?: string;
  account?: string;
  token?: string;
  expiresAt?: string;
  ask?: "project" | "agent" | "account";
  candidates?: { id: string; name: string }[];
  key?: string | null;
  replay?: boolean;
}

/** Announce a spoken start, or with `confirm` start it (`voice start --project P [--agent A] --prompt T [--confirm TOKEN] --json`). */
export async function voiceStart(o: { project: string; agent?: string; prompt: string; confirm?: string }): Promise<VoiceStartResult> {
  const out = await cli(["voice", "start", "--project", o.project, ...(o.agent ? ["--agent", o.agent] : []), "--prompt", o.prompt, ...(o.confirm ? ["--confirm", o.confirm] : []), "--json"]).execute();
  try {
    return JSON.parse(out.stdout) as VoiceStartResult;
  } catch {
    if (lacksCommand(out, ["voice", "start"]) !== null) throw new CliLacksCommand("voice start");
    throw new Error(out.stderr || "agent-nexus voice start failed");
  }
}

/** `voice settings --json`: Settings › Voice (OQ-V3, OQ-V5, OQ-V6). Every setting is off until the person turns it on. */
export interface VoiceSettings {
  approvals: "off" | "key-held" | "allowed";
  hint: boolean;
  selfOpen: boolean;
  /** Spoken "tell <session>: <text>" sends to a session other than the open chat, after its target was named and confirmed (2.6). */
  sendOthers: boolean;
}
export type VoiceSettingKey = "approvals" | "hint" | "selfOpen" | "sendOthers";
export type VoiceSettingsResult = { ok: true; settings: VoiceSettings } | { ok: false; error: string };

/** What the CLI answered, read strictly: anything that is not exactly a known value is off. */
export function parseVoiceSettings(raw: unknown): VoiceSettings {
  const o = (raw ?? {}) as Record<string, unknown>;
  return {
    approvals: o.approvals === "key-held" || o.approvals === "allowed" ? o.approvals : "off",
    hint: o.hint === true,
    selfOpen: o.selfOpen === true,
    sendOthers: o.sendOthers === true,
  };
}

async function voiceSettingsCall(args: string[]): Promise<VoiceSettingsResult> {
  const out = await cli(["voice", "settings", ...args, "--json"]).execute();
  let body: Record<string, unknown> | null = null;
  try {
    body = JSON.parse(out.stdout ?? "");
  } catch {
    body = null;
  }
  if (out.code === 0 && body && body.ok !== false) return { ok: true, settings: parseVoiceSettings(body) };
  if (!body && lacksCommand(out, ["voice", "settings"]) !== null) throw new CliLacksCommand("voice settings");
  return { ok: false, error: typeof body?.error === "string" ? body.error : out.stderr?.trim() || "agent-nexus voice settings failed" };
}

/** The voice settings; a CLI that cannot answer reads as all off. */
export async function voiceSettings(): Promise<VoiceSettings> {
  const r = await voiceSettingsCall([]);
  if (!r.ok) throw new Error(r.error);
  return r.settings;
}

/** `voice settings set <key> <value> --json`; a refusal comes back as `{ok:false}`, not as a throw. */
export function setVoiceSetting(key: "approvals", value: VoiceSettings["approvals"]): Promise<VoiceSettingsResult>;
export function setVoiceSetting(key: "hint" | "selfOpen" | "sendOthers", value: "on" | "off"): Promise<VoiceSettingsResult>;
export function setVoiceSetting(key: VoiceSettingKey, value: string): Promise<VoiceSettingsResult> {
  return voiceSettingsCall(["set", key, value]);
}

/** `voice settings reset --json`: the way out, every setting off again. */
export function resetVoiceSettings(): Promise<VoiceSettingsResult> {
  return voiceSettingsCall(["reset"]);
}

/** Move a hosted session (`provider/account/id`) to `target` in its own window
 *  and resume it there with the continuation (`takeover --in-place --hosted`). */
export async function takeoverHosted(key: string, target: string): Promise<void> {
  const [provider, , id] = key.split("/");
  await runCli(["takeover", id, "--to", target, "--provider", provider, "--in-place", "--hosted", key, "--prompt", CONTINUE_TEXT]);
}

// ---- Browser seats (road-to-a-browser-that-opens-as-the-account; docs/contracts/browser-seat.md) ----

/** An account's recorded browser seat, as `browser list --json` prints it. */
export interface BrowserSeatJson {
  kind: "own-folder" | "linked" | "agent-browser" | "none";
  browser: string | null;
  witness: { account: string; at: string } | null;
  profileDirectory?: string;
  profileName?: string | null;
  profileEmail?: string | null;
}

export interface BrowserListJson {
  seats: { provider: ProviderId; name: string; seat: BrowserSeatJson | null; problems: { code: string; browser?: string; path?: string }[] }[];
  browsers: { id: string; name: string; isolatable: boolean; opens: string; profiles: { directory: string; name: string; email: string | null }[] }[];
}

/** `browser list --json`: every account's seat and its problems, and the installed browsers with their native profiles. */
export async function browserList(): Promise<BrowserListJson> {
  const o = JSON.parse(await runCli(["browser", "list", "--json"])) as Partial<BrowserListJson>;
  return { seats: Array.isArray(o.seats) ? o.seats : [], browsers: Array.isArray(o.browsers) ? o.browsers : [] };
}

/** `browser open <name> [url] [--usage] [--new-window] --provider P`: the account's web home (or `url`) in its own seat. */
export function browserOpenArgs(provider: ProviderId, name: string, opts: { url?: string; usage?: boolean; newWindow?: boolean } = {}): string[] {
  assertValidName(name);
  if (opts.url !== undefined && !/^https?:\/\//.test(opts.url)) throw new Error(`not an http(s) URL: ${opts.url}`);
  return ["browser", "open", name, ...(opts.url ? [opts.url] : []), ...(opts.usage ? ["--usage"] : []), ...(opts.newWindow ? ["--new-window"] : []), "--provider", provider];
}

export async function browserOpen(provider: ProviderId, name: string, opts?: { url?: string; usage?: boolean; newWindow?: boolean }): Promise<void> {
  await runCli(browserOpenArgs(provider, name, opts));
}

/** `browser link <name> <browser> <profile-directory>`: the account opens in that native profile. */
export async function browserLink(provider: ProviderId, name: string, browser: string, profileDirectory: string): Promise<void> {
  assertValidName(name);
  await runCli(["browser", "link", name, browser, profileDirectory, "--provider", provider]);
}

/** `browser new-folder <name> [--browser B] [--yes]`: a fresh own folder; `replace` deletes the old one (asked first in the window). */
export async function browserNewFolder(provider: ProviderId, name: string, browser: string | null, replace: boolean): Promise<void> {
  assertValidName(name);
  await runCli(["browser", "new-folder", name, ...(browser ? ["--browser", browser] : []), ...(replace ? ["--yes"] : []), "--provider", provider]);
}

/** Ends a rebind lease: the borrowing profile goes back to its own account (`rebind --restore --profile <borrower>`). */
export async function endLease(borrower: string): Promise<void> {
  assertValidName(borrower);
  await runCli(["rebind", "--restore", "--profile", borrower]);
}

/** Manually redeem one banked Codex rate-limit reset. Consumes a real credit —
 *  the caller confirms first. */
export async function redeemReset(provider: ProviderId, name: string): Promise<void> {
  await runCli(["reset", name, "--provider", provider]);
}

/** Every provider's enabled surfaces + installed flag (the Providers settings
 *  tab). Thin wrapper over `providers status --json`; the GUI never
 *  re-implements the enabled-set. */
export async function getProviders(): Promise<ProvidersStatus> {
  return JSON.parse(await runCli(["providers", "status", "--json"]));
}

/** Link a provider's CLI binary (when it isn't on PATH) by absolute path, or
 *  unlink it (path=null) to go back to PATH resolution. */
export async function linkProviderBinary(provider: ProviderId, binPath: string): Promise<void> {
  await runCli(["providers", "link", "--provider", provider, "--path", binPath]);
}

export async function unlinkProviderBinary(provider: ProviderId): Promise<void> {
  await runCli(["providers", "unlink", "--provider", provider]);
}

export async function setProvider(provider: ProviderId, surface: ProviderSurface, enabled: boolean): Promise<void> {
  await runCli(["providers", enabled ? "enable" : "disable", "--provider", provider, "--surface", surface]);
}

/** Remove all agent-nexus data + the daemon (`uninstall --force`). Destructive
 *  — the UI gates this behind an explicit confirm, then quits. */
export async function uninstall(): Promise<void> {
  await runCli(["uninstall", "--force"]);
}

/** File-backed GUI preferences (`agent-nexus gui-settings`, see the CLI's
 *  gui-settings.ts) — the parts that must outlive the webview's localStorage. */
interface GuiSettingsJson {
  petWelcomed: boolean;
  autostart: { state: "unset" | "enabled" | "disabled"; by?: "first-run" | "user" };
}

async function readGuiSettings(): Promise<GuiSettingsJson> {
  return JSON.parse(await runCli(["gui-settings", "--json"]));
}

const autostartDeps: AutostartDeps = {
  readPref: async () => {
    const a = (await readGuiSettings()).autostart;
    return (a.state === "unset" ? { state: "unset" } : { state: a.state, by: a.by }) as AutostartPref;
  },
  writePref: async (state, by) => {
    await runCli(["gui-settings", "set", "autostart", state, "--by", by]);
  },
  markDegraded: async (reason) => {
    await runCli(["gui-settings", "set", "autostart-degraded", "--reason", reason]);
  },
  osEnable: () => autostartEnable(),
  osDisable: () => autostartDisable(),
  osIsEnabled: () => autostartIsEnabled(),
  devBuild: () => import.meta.env.DEV,
  legacyDefaulted: () => {
    try {
      return localStorage.getItem(LEGACY_AUTOSTART_KEY) === "1";
    } catch {
      return false;
    }
  },
};

/** Launch-at-login (Settings → General), backed by tauri-plugin-autostart. */
export async function getAutostart(): Promise<boolean> {
  return autostartIsEnabled();
}
/** The Settings toggle — recorded as the user's own choice, so the first-run
 *  default never overrides it later. */
export async function setAutostart(on: boolean): Promise<void> {
  await setAutostartPreference(on, autostartDeps);
}

/** Per-launch reconcile: default ON for a fresh install (confirmed with the OS
 *  before it is recorded), a stored user OFF is never overridden. Returns the
 *  state for display; `degraded` = could not be confirmed, retried next launch. */
export async function applyAutostartDefault(): Promise<AutostartStatus> {
  return reconcileAutostart(autostartDeps);
}

/** True exactly once per install: whether to show the Pet intro now (D36). */
export async function claimPetWelcome(): Promise<boolean> {
  return claimPetWelcomeWith({
    readFileFlag: async () => (await readGuiSettings()).petWelcomed,
    writeFileFlag: async () => {
      await runCli(["gui-settings", "set", "pet-welcomed"]);
    },
    legacyWelcomed: getPetWelcomed,
    markLegacy: setPetWelcomedFlag,
  });
}

export interface AppInfo {
  id: string;
  displayName: string;
  provider: ProviderId;
  strategy: "env" | "user-data-dir" | "env+user-data-dir";
  installed: boolean;
  /** Treated as false when absent (older-cli.ts). */
  copiesSettings?: boolean;
}

/** Launchable GUI apps registered in the CLI (empty until clients register). */
export async function listApps(): Promise<AppInfo[]> {
  try {
    return JSON.parse(await runCli(["apps", "--json"]));
  } catch {
    return [];
  }
}

/** Launch a GUI app on a profile, isolated (fire-and-forget; the CLI spawns it
 *  detached and returns immediately). */
export async function openApp(appId: string, name: string): Promise<void> {
  await runCli(["open", appId, name]);
}

/** Managed Dock/Spotlight launchers (`launcher list --json`); [] when unknown. */
export async function listLaunchers(): Promise<LauncherRow[]> {
  try {
    return JSON.parse(await runCli(["launcher", "list", "--json"]));
  } catch {
    return [];
  }
}

export async function setLauncher(appId: string, name: string, on: boolean): Promise<void> {
  await runCli(["launcher", on ? "add" : "remove", appId, name]);
}

/** Copy desktop settings (MCP, preferences, extensions) into a profile; `from`
 *  is a profile name or "default" (the plain, unprofiled install). */
export async function copyAppSettings(appId: string, from: string, to: string): Promise<void> {
  await runCli(["app-settings", "copy", appId, "--from", from, "--to", to]);
}

/** Claude sessions inventory (`sessions [profile] --recent N --json`). Read-only
 *  — returns [] on failure so the panel never blanks. */
export async function listSessions(profile?: string, recent = 20, provider?: ProviderId): Promise<SessionRow[]> {
  const args = [
    "sessions",
    ...(profile ? [profile] : []),
    "--recent",
    String(recent),
    ...(provider ? ["--provider", provider] : []),
    "--json",
  ];
  try {
    return JSON.parse(await runCli(args));
  } catch {
    return [];
  }
}

/** The first few conversation turns of one session, for the collapsible preview.
 *  Bounded, local-only read (ADR-002); degrades to an empty preview on any error
 *  so an expand never throws. Fetched lazily (on expand), gated by the caller on
 *  the "Hide session summaries" setting. */
export async function sessionPreview(
  provider: ProviderId,
  sessionId: string,
  profile: string,
): Promise<SessionPreview> {
  const empty: SessionPreview = { messages: [], truncated: false };
  try {
    const out = await runCli(["sessions", "preview", sessionId, "--provider", provider, "--from", profile]);
    const parsed = JSON.parse(out) as Partial<SessionPreview>;
    return { messages: parsed.messages ?? [], truncated: !!parsed.truncated };
  } catch {
    return empty;
  }
}

/** Args for `sessions rm` — carries ONLY id/provider/from(/`--purge`)/`--yes`,
 *  NEVER a `live` flag: the CLI re-resolves + re-checks liveness at exec (TOCTOU).
 *  Pure builder. */
export function deleteSessionArgs(
  provider: ProviderId,
  sessionId: string,
  from: string,
  opts: { purge?: boolean } = {},
): string[] {
  return ["sessions", "rm", sessionId, "--provider", provider, "--from", from, ...(opts.purge ? ["--purge"] : []), "--yes"];
}

/** Delete a session (default = recoverable trash). Returns the trash handle for
 *  Undo (Claude); codex archives natively (no trash handle). */
export async function deleteSession(
  provider: ProviderId,
  sessionId: string,
  from: string,
  opts: { purge?: boolean } = {},
): Promise<{ mode: string; trashId: string | null }> {
  const out = await runCli([...deleteSessionArgs(provider, sessionId, from, opts), "--json"]);
  try {
    const parsed = JSON.parse(out);
    return { mode: parsed.mode ?? (opts.purge ? "purge" : "trash"), trashId: parsed.trashId ?? null };
  } catch {
    return { mode: opts.purge ? "purge" : "trash", trashId: null };
  }
}

/** Undo a delete. Claude: `handle` is the trash-id. Codex: `handle` is the
 *  session id (native `codex unarchive`). Both need the owning profile. */
export async function restoreSession(provider: ProviderId, handle: string, from: string): Promise<void> {
  await runCli(["sessions", "restore", handle, "--provider", provider, "--from", from]);
}

/** Extract a metadata-only handoff brief from a source session. Writes the
 *  0600 brief file and returns its text (for the preview) + path (for seeding).
 *  Reads no transcript body. */
export async function extractHandoffBrief(
  provider: ProviderId,
  profile: string,
  sessionId: string,
  targetProvider: ProviderId,
): Promise<{ brief: string; briefPath: string }> {
  const printed = await runCli([
    "handoff", "extract", sessionId, "--provider", provider, "--from", profile, "--to", targetProvider, "--print-only",
  ]);
  const json = await runCli([
    "handoff", "extract", sessionId, "--provider", provider, "--from", profile, "--to", targetProvider, "--json",
  ]);
  let briefPath = "";
  try {
    briefPath = JSON.parse(json).briefPath ?? "";
  } catch {
    /* leave empty — seed will guard */
  }
  return { brief: printed, briefPath };
}

/** Args to seed the TARGET session in the embedded pty. References the brief BY
 *  PATH only — content never enters argv. Interactive (auth is interactive). Pure. */
export function handoffSeedArgs(targetProvider: ProviderId, targetProfile: string, briefPath: string): string[] {
  return ["handoff", "seed", "--to", targetProfile, "--provider", targetProvider, "--brief", briefPath];
}

/** Args for `takeover`, run in the embedded terminal so the interactive resume
 *  (and any fork-cleanup) happens in a real pty. Same-provider only; `--provider`
 *  is emitted for non-claude so a codex row takes over within codex. Pure builder. */
export function takeoverArgs(sessionId: string, to: string, keepSource = false, provider: ProviderId = "claude"): string[] {
  return [
    "takeover",
    sessionId,
    "--to",
    to,
    ...(provider !== "claude" ? ["--provider", provider] : []),
    ...(keepSource ? ["--keep-source"] : []),
  ];
}

/** Args for `compact <profile>`, run in the embedded terminal (same pattern as
 *  takeover) — types `/compact` into the profile's managed tmux pane and prints
 *  a line. With `clear` it is the clear dialog's confirmed `/clear`. Pure. */
export function compactArgs(profile: string, opts: { clear?: boolean } = {}): string[] {
  // The clear dialog is the confirmation: `--confirmed` replaces the CLI's own `--force` question.
  return opts.clear ? ["compact", profile, "--clear", "--confirmed"] : ["compact", profile];
}

// ---- clear context: carry-over and pins (road-to-a-window-that-keeps-its-conversation 3.3, 4.4) ----

export type CarryKind = "handoff" | "note" | "none";

/** One rung of the carry-over ladder, with why it is or is not available. The reason is the CLI's own English line. */
export interface CarryStep {
  kind: CarryKind;
  available: boolean;
  reason: string;
  /** What the rung costs the person, when it costs anything ("one more turn"). */
  cost?: string;
  /** The CLI's machine code for the reason (`handoff.no-agent-config`, ...); the window words it, an unknown one shows `reason`. */
  code?: string;
}

/** A pinned message: a reference into a transcript, counted in tokens; `fits` is false past the budget. */
export interface CarryPin {
  id: string;
  key: string;
  tokens: number;
  fits?: boolean;
  /** The transcript no longer has the message. */
  missing?: boolean;
  /** The first words of the message, for the dialog only (the CLI never stores them). */
  label?: string;
}

/** `carry <key> --json`: what a clear would carry, and why. Read-only. */
export interface CarryPlan {
  ladder: CarryStep[];
  chosen: CarryKind;
  pins: CarryPin[];
  budget: { tokens: number; used: number };
}

/** What the bridge is handed with `{cmd: "clear"}` (the CLI prepares it). */
export interface BridgeCarry {
  kind: CarryKind;
  notePrompt?: string;
  notePath?: string;
  maxNoteBytes?: number;
  firstPromptPrefix?: string;
  pins?: number;
  automatic?: boolean;
}

const CARRY_KINDS: readonly string[] = ["handoff", "note", "none"];

/** Reads a `carry --json` answer; a missing or malformed part falls back to "carry nothing", never throws. Pure. */
export function parseCarryPlan(raw: unknown): CarryPlan {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const ladder = (Array.isArray(o.ladder) ? o.ladder : []).flatMap((r): CarryStep[] => {
    const x = r as Record<string, unknown> | null;
    if (!x || typeof x.kind !== "string" || !CARRY_KINDS.includes(x.kind)) return [];
    return [{ kind: x.kind as CarryKind, available: x.available === true, reason: typeof x.reason === "string" ? x.reason : "", ...(typeof x.cost === "string" ? { cost: x.cost } : {}), ...(typeof x.code === "string" ? { code: x.code } : {}) }];
  });
  const pins = (Array.isArray(o.pins) ? o.pins : []).flatMap((r): CarryPin[] => {
    const x = r as Record<string, unknown> | null;
    if (!x || typeof x.id !== "string" || typeof x.key !== "string") return [];
    return [{ id: x.id, key: x.key, tokens: typeof x.tokens === "number" ? x.tokens : 0, ...(typeof x.fits === "boolean" ? { fits: x.fits } : {}), ...(x.missing === true ? { missing: true } : {}), ...(typeof x.label === "string" && x.label ? { label: x.label } : {}) }];
  });
  const b = (o.budget && typeof o.budget === "object" ? o.budget : {}) as Record<string, unknown>;
  const chosen = typeof o.chosen === "string" && CARRY_KINDS.includes(o.chosen) ? (o.chosen as CarryKind) : "none";
  return { ladder, chosen, pins, budget: { tokens: typeof b.tokens === "number" ? b.tokens : 0, used: typeof b.used === "number" ? b.used : 0 } };
}

/** `carry <key> --json`. */
export async function carryPlan(key: string): Promise<CarryPlan> {
  return parseCarryPlan(JSON.parse(await runCli(["carry", key, "--json"])));
}

/** `carry <key> --prepare --kind <kind> --json`: does the side effects the kind needs and returns what the bridge is handed. */
export async function carryPrepare(key: string, kind: CarryKind): Promise<BridgeCarry> {
  const o = JSON.parse(await runCli(["carry", key, "--prepare", "--kind", kind, "--json"])) as Partial<BridgeCarry> | null;
  return { ...(o ?? {}), kind: o && typeof o.kind === "string" && CARRY_KINDS.includes(o.kind) ? o.kind : kind };
}

/** `pin <key> <messageId> [--off]`: a reference to the message, never its text. */
export async function pinMessage(key: string, messageId: string, on: boolean): Promise<void> {
  await runCli(["pin", key, messageId, ...(on ? [] : ["--off"]), "--json"]);
}

/** `pins <key> --json`: the conversation's pins. */
export async function listPins(key: string): Promise<CarryPin[]> {
  return parseCarryPlan({ pins: (JSON.parse(await runCli(["pins", key, "--json"])) as { pins?: unknown }).pins }).pins;
}

export async function getNotifyConfig(): Promise<NotifyConfig> {
  return JSON.parse(await runCli(["alerts", "status", "--json"]));
}

export async function setNotify(on: boolean, thresholds?: number[]): Promise<void> {
  const args = ["alerts", on ? "on" : "off"];
  if (thresholds && thresholds.length) args.push("--threshold", thresholds.join(","));
  await runCli(args);
}

/** Update the tray tooltip (active profile's worst live-session context fill).
 *  Best-effort — the caller ignores failures so a tray hiccup never blanks the
 *  UI. Backed by the `set_tray_tooltip` Tauri command. */
export async function setTrayTooltip(text: string): Promise<void> {
  await invoke("set_tray_tooltip", { text });
}

/** Quit the whole app (the `quit` Tauri command → app.exit). Closing the
 *  window only hides it, so this is the explicit way out. */
export async function quitApp(): Promise<void> {
  await invoke("quit");
}

/** Quit and start again on the version the CLI is on (the `restart_app` Tauri
 *  command → `agent-nexus gui --after-pid`), so an update takes effect. */
export async function restartApp(): Promise<void> {
  await invoke("restart_app");
}

/** Show the window and give the app its Dock icon back (the `show_window` Tauri
 *  command → Regular activation policy + show + focus). Routed through Rust so
 *  every show path restores the Dock presence. */
export async function showWindow(): Promise<void> {
  await invoke("show_window");
}

/** Push the "minimize into Dock" preference to Rust (the `set_minimize_to_dock`
 *  command). Called on startup and on every toggle so the window-event handler
 *  reads a value in sync with the UI. */
export async function setMinimizeToDock(enabled: boolean): Promise<void> {
  await invoke("set_minimize_to_dock", { enabled });
}

export interface SelfUpdateResult {
  ok: boolean;
  output: string;
}

const SEMVER = /^v?((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/;

/** Update the installed CLI in place to exactly `version` (the release the GUI
 *  checked, never whatever npm calls latest by then) by running
 *  `agent-nexus update <version>`. The GUI itself is fetched per-version from
 *  the release, so applying the update needs a restart; the caller surfaces
 *  that. Returns ok=false with the captured output on failure (e.g. no write
 *  access to the global npm prefix) rather than throwing; a version that is not
 *  a semver never reaches the CLI. */
export async function selfUpdate(version: string): Promise<SelfUpdateResult> {
  const v = SEMVER.exec(version)?.[1];
  if (!v) return { ok: false, output: `not a version: "${version}"` };
  const out = await Command.create("agent-nexus", ["update", v]).execute();
  return { ok: out.code === 0, output: `${out.stdout}\n${out.stderr}`.trim() };
}

/** Recent notifications, newest first (`notifications --json`). Read-only —
 *  returns [] on failure so the bell never blanks. */
export async function listNotifications(): Promise<AppNotification[]> {
  try {
    return JSON.parse(await runCli(["notifications", "--json"]));
  } catch {
    return [];
  }
}

/** Record a notification event in the shared log (the daemon appends its own). */
export async function recordNotification(kind: NotificationKind, title: string, message: string, repeat = false, category?: NoticeCategory): Promise<void> {
  await runCli(["notify", "--kind", kind, "--title", title, "--message", message, ...(repeat ? ["--repeat"] : []), ...(category ? ["--category", category] : [])]);
}

/** The alert types muted in Settings, as the CLI (and so the daemon) holds
 *  them; `set` is false while nothing was stored there yet. */
export async function getNoticeMutes(): Promise<{ muted: NoticeCategory[]; set: boolean }> {
  const { muted, set } = JSON.parse(await runCli(["notify-mute", "status", "--json"]));
  return { muted: parseMutedNotices(muted) ?? [], set: set === true };
}

/** Store the muted alert types where the daemon reads them. A CLI without
 *  `notify-mute` keeps no copy: the app's own mute holds, and that is no failure. */
export async function setNoticeMutes(muted: readonly NoticeCategory[]): Promise<void> {
  try {
    await runCli(["notify-mute", muted.length ? muted.join(",") : "none"]);
  } catch (e) {
    if (!(e instanceof CliLacksCommand)) throw e;
  }
}

/** Empty the notification log. */
export async function clearNotifications(): Promise<void> {
  await runCli(["notifications", "clear"]);
}

/** Whether the background daemon fires OS notifications itself (default off). */
export async function getOsNotify(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["os-notify", "status", "--json"]));
  return !!enabled;
}

export async function setOsNotify(on: boolean): Promise<void> {
  await runCli(["os-notify", on ? "on" : "off"]);
}

/** Quiet hours (`HH:MM-HH:MM`, local time) — no desktop notification inside; null = off. */
export async function getQuietHours(): Promise<string | null> {
  const { window } = JSON.parse(await runCli(["quiet-hours", "status", "--json"]));
  return typeof window === "string" ? window : null;
}

export async function setQuietHours(window: string | null): Promise<void> {
  await runCli(["quiet-hours", window ?? "off"]);
}

/** "Keep accounts signed in" — the service keeps Claude logins from lapsing (default on). */
export async function getKeepSignedIn(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["keep-signed-in", "status", "--json"]));
  return !!enabled;
}

export async function setKeepSignedIn(on: boolean): Promise<void> {
  await runCli(["keep-signed-in", on ? "on" : "off"]);
}

// ---- login mailboxes (Settings › Login mail) ----

export type MailboxKind = "mail-app" | "microsoft" | "google" | "imap";
/** One mailbox as `mail status --json` reports it: no secret, only whether one is stored. */
export interface MailboxRow {
  id: string;
  kind: MailboxKind;
  address: string | null;
  signedIn: boolean;
  addedAt: string;
  host?: string;
  port?: number;
  user?: string;
}

/** Agent Nexus's own OAuth apps in this build: the one-click ways. */
export interface BuiltInApps {
  microsoft: boolean;
  google: boolean;
}

/** Apple Mail as `mail status` sees it, when Mail on this Mac is set up. */
export interface MailAppState {
  running: boolean;
  accounts: string[] | null;
  error: string | null;
}

export interface MailboxList {
  mailboxes: MailboxRow[];
  builtIn: BuiltInApps;
  mailApp: MailAppState | null;
}

export async function listMailboxes(): Promise<MailboxList> {
  const o = JSON.parse(await runCli(["mail", "status", "--json"])) as { mailboxes?: unknown; builtIn?: Partial<BuiltInApps>; mailApp?: MailAppState | null };
  return {
    mailboxes: Array.isArray(o.mailboxes) ? (o.mailboxes as MailboxRow[]) : [],
    builtIn: { microsoft: !!o.builtIn?.microsoft, google: !!o.builtIn?.google },
    mailApp: o.mailApp ?? null,
  };
}

export type MailboxSpec =
  | { kind: "mail-app" }
  | { kind: "microsoft" }
  | { kind: "google" }
  | { kind: "imap"; preset: string | null; host: string; port: number; tls: boolean; user: string; password: string };

/** The one command line the app starts for an add (src-tauri/cli-allowlist.json `mail-add`). */
export const MAIL_ADD_ARGS = ["mail", "add", "--spec-stdin", "--json"] as const;

/** The add as the one JSON line the CLI reads from stdin: kind, connection and secret — never on argv. */
export function mailAddLine(spec: MailboxSpec): string {
  if (spec.kind !== "imap") return JSON.stringify({ kind: spec.kind });
  return JSON.stringify({ kind: "imap", preset: spec.preset, host: spec.host.trim(), port: spec.port, tls: spec.tls, user: spec.user.trim(), password: spec.password });
}

export type MailAddEvent =
  | { event: "open-url"; url: string }
  | { event: "info"; text: string }
  | { event: "done"; mailbox: MailboxRow }
  | { event: "error"; message: string };

/** `mail add … --json`: each event as it comes; resolves with the last (done or error). */
export async function addMailbox(spec: MailboxSpec, onEvent: (e: MailAddEvent) => void): Promise<MailAddEvent> {
  // Spawned: a sign-in streams events and reads its input from stdin, which `execute` cannot.
  const cmd = Command.create("agent-nexus", [...MAIL_ADD_ARGS]);
  let buf = "";
  let last: MailAddEvent = { event: "error", message: "The sign-in ended without an answer." };
  cmd.stdout.on("data", (d: string) => {
    buf += d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const e = JSON.parse(line) as MailAddEvent;
        if (e.event === "done" || e.event === "error") last = e;
        onEvent(e);
      } catch {
        /* not an event line */
      }
    }
  });
  const closed = new Promise<void>((res) => cmd.on("close", () => res()));
  const child = await cmd.spawn();
  // One line: the CLI reads up to the first line break (the pipe cannot be closed from here).
  await child.write(`${mailAddLine(spec)}\n`);
  await closed;
  return last;
}

export async function testMailbox(id: string): Promise<{ ok: true; detail?: string } | { ok: false; message: string }> {
  const out = await cli(["mail", "test", id, "--json"]).execute();
  const lines = out.stdout.trim().split("\n").filter(Boolean);
  try {
    const e = JSON.parse(lines[lines.length - 1] ?? "{}") as { event?: string; message?: string; detail?: string };
    if (e.event === "done") return { ok: true, detail: e.detail };
    return { ok: false, message: e.message ?? "The sign-in did not work." };
  } catch {
    return { ok: false, message: out.stderr.trim() || "The sign-in did not work." };
  }
}

export async function removeMailbox(id: string): Promise<void> {
  await runCli(["mail", "remove", id]);
}

/** A switch request as `switch list --json` reports it (road-to-the-agent-config-link). */

/** A sign-in `login` in a plain terminal handed to the app (src/sign-in-requests.ts in the CLI). */
/** A stopped session to carry on after its account is free again (`resume-request take`). */
export interface ResumeRequestRow {
  id: string;
  key: string;
  text: string;
}

/** The open carry-on requests, each once (the CLI removes what it returns). */
export async function takeResumeRequests(): Promise<ResumeRequestRow[]> {
  const rows = JSON.parse(await runCli(["resume-request", "take", "--json"]));
  return Array.isArray(rows) ? rows : [];
}

export interface SignInRequestRow {
  id: string;
  provider: string;
  name: string;
}
export type SignInRequestOutcome = "verified" | "wrong-account" | "unfinished" | "cancelled" | "error";

/** Open sign-in requests, taken by this call (each is returned once). */
export async function takeSignInRequests(): Promise<SignInRequestRow[]> {
  const rows = JSON.parse(await runCli(["sign-in-request", "take", "--json"]));
  return Array.isArray(rows) ? rows : [];
}

/** The outcome of a taken sign-in request, for the waiting `login`. */
export async function finishSignInRequest(id: string, outcome: SignInRequestOutcome): Promise<void> {
  await runCli(["sign-in-request", "finish", id, outcome]);
}

/** Every switch request still on disk (open, decided and finished). */
export async function listSwitchRequests(): Promise<SwitchRequestRow[]> {
  const rows = JSON.parse(await runCli(["switch", "list", "--all", "--json"]));
  return Array.isArray(rows) ? rows : [];
}

/** Record the user's answer from the app. `executed`: the app already made the
 *  move itself, so the service must not run it again. Resolves true when the
 *  answer was applied — false when the request was no longer open (answered
 *  elsewhere first, expired), which the CLI reports without failing. */
export async function decideSwitchRequest(
  id: string,
  decision: "approve" | "decline" | "snooze",
  opts: { to?: string; how?: "after-turn" | "now" | "handoff"; executed?: string } = {},
): Promise<boolean> {
  const args = ["switch", "decide", id, decision, "--by", "as-gui", "--json"];
  if (opts.to) args.push("--to", opts.to);
  if (opts.how) args.push("--how", opts.how);
  if (opts.executed !== undefined) args.push("--executed", opts.executed || "moved in the app");
  const out = await runCli(args);
  try {
    return JSON.parse(out)?.applied === true;
  } catch {
    return false;
  }
}

/** "Let agent-config connect" — `agent-nexus link` (default off). */
export async function getLinkAutoConnect(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["link", "status", "--json"]));
  return !!enabled;
}

export async function setLinkAutoConnect(on: boolean): Promise<void> {
  await runCli(["link", on ? "on" : "off"]);
}

/** Who carries out a move answered in the app — `agent-nexus link executor` (default `app`). */
export type LinkExecutor = "app" | "service";

export async function getLinkExecutor(): Promise<LinkExecutor> {
  const { executor } = JSON.parse(await runCli(["link", "status", "--json"]));
  return executor === "service" ? "service" : "app";
}

export async function setLinkExecutor(executor: LinkExecutor): Promise<void> {
  await runCli(["link", "executor", executor]);
}

/** "Suggest a switch when accounts run at different paces" — `agent-nexus pace` (default on). */
export async function getPaceSuggest(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["pace", "status", "--json"]));
  return !!enabled;
}

export async function setPaceSuggest(on: boolean): Promise<void> {
  await runCli(["pace", on ? "on" : "off"]);
}

/** What `privacy status --json` says, cut to what Settings › General shows:
 *  store counts per class, the stores that keep text out of a session, the
 *  credential check's hit counts and what the quarantine holds. Store names
 *  and numbers only — the report has no content and no resolved path. */
export interface PrivacyStatus {
  byClass: Record<string, number>;
  sessionText: { name: string; privacy: string }[];
  hits: { store: string; count: number }[];
  quarantine: { total: number; stores: Record<string, number> };
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const counts = (v: unknown): Record<string, number> =>
  v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, n]) => [k, num(n)])) : {};

export function parsePrivacyStatus(o: unknown): PrivacyStatus {
  const r = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
  const stores = Array.isArray(r.stores) ? (r.stores as Record<string, unknown>[]) : [];
  const totals = (r.totals ?? {}) as Record<string, unknown>;
  const quarantine = (r.quarantine ?? {}) as Record<string, unknown>;
  return {
    byClass: counts(totals.by_privacy),
    sessionText: stores
      .filter((s) => s.session_text === true && typeof s.name === "string")
      .map((s) => ({ name: s.name as string, privacy: typeof s.privacy === "string" ? s.privacy : "" })),
    hits: (Array.isArray(r.hits) ? (r.hits as Record<string, unknown>[]) : [])
      .filter((h) => typeof h.store === "string")
      .map((h) => ({ store: h.store as string, count: num(h.count) })),
    quarantine: { total: num(quarantine.total), stores: counts(quarantine.stores) },
  };
}

export async function privacyStatus(): Promise<PrivacyStatus> {
  return parsePrivacyStatus(JSON.parse(await runCli(["privacy", "status", "--json"])));
}

/** `privacy rearm --json`: runs the credential check over what the quarantine
 *  holds. A check that still fails exits 1 with its answer on stdout, so the
 *  answer is read before the exit code. */
export async function privacyRearm(): Promise<{ working: boolean; replayed: number; refused: number; superseded: number; held: number }> {
  const out = await cli(["privacy", "rearm", "--json"]).execute();
  let o: Record<string, unknown> | null = null;
  try {
    o = JSON.parse(out.stdout.trim().split("\n").pop() ?? "");
  } catch {
    o = null;
  }
  if (!o || typeof o !== "object") throw new Error(out.stderr || "agent-nexus privacy rearm failed");
  return { working: o.working === true, replayed: num(o.replayed), refused: num(o.refused), superseded: num(o.superseded), held: num(o.held) };
}

/** How a start with no folder rule picks its account (`strategy`):
 *  `balance` spreads starts, `fill` uses the preferred account up first,
 *  `default` always takes it, `ask` lets the person choose. */
export type StartStrategy = "balance" | "fill" | "default" | "ask";
const START_STRATEGIES: readonly StartStrategy[] = ["balance", "fill", "default", "ask"];

export async function getStrategy(provider: ProviderId): Promise<StartStrategy> {
  const { strategy } = JSON.parse(await runCli(["strategy", "status", "--provider", provider, "--json"]));
  return START_STRATEGIES.includes(strategy) ? strategy : "balance";
}

export async function setStrategy(provider: ProviderId, strategy: StartStrategy): Promise<void> {
  await runCli(["strategy", strategy, "--provider", provider]);
}

/** "Redeem Codex resets automatically" (`auto-reset`): the service redeems one
 *  banked reset when a Codex account reaches 100 %, once per reset cycle. */
export async function getCodexAutoReset(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["auto-reset", "status", "--json"]));
  return enabled === true;
}

export async function setCodexAutoReset(on: boolean): Promise<void> {
  await runCli(["auto-reset", on ? "on" : "off"]);
}

/** "Suggest the next prompt in chats" (`prompt-suggestions`): a Claude chat asks for a predicted next prompt after each turn. */
export async function getPromptSuggestions(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["prompt-suggestions", "status", "--json"]));
  return enabled !== false;
}

export async function setPromptSuggestions(on: boolean): Promise<void> {
  await runCli(["prompt-suggestions", on ? "on" : "off"]);
}

// ---- desktop pet (road-to-desktop-pet) --------------------------------------

/** Show the pet overlay window. Resolves true when the window was freshly
 *  CREATED (its webview boots asynchronously — give it a beat before emitting
 *  events at it), false when an existing window was shown or nothing happened
 *  (non-Tauri env). */
export async function petShow(): Promise<boolean> {
  try {
    return await invoke<boolean>("pet_show");
  } catch {
    return false; // non-Tauri env / creation failed → the toggle has no effect
  }
}

export async function petHide(): Promise<void> {
  try {
    await invoke("pet_hide");
  } catch {
    /* non-Tauri env */
  }
}

/** Move the pet back to its default corner (Settings → Pet → Reset position).
 *  The caller clears the persisted drag position first (shared localStorage). */
export async function petResetPosition(): Promise<void> {
  try {
    await invoke("pet_reset_position");
  } catch {
    /* non-Tauri env */
  }
}

// Events are addressed to the exact WebviewWindow target (and the pet listens
// on its own window) — the unambiguous pairing in Tauri v2's event matching.
const PET_TARGET = { kind: "WebviewWindow", label: "pet" } as const;

/** Fan one notification event out to the pet window (fire-and-forget).
 *  `action` marks the bubble clickable (navigation target, see BubbleAction);
 *  `force` bypasses the pet-side reaction cooldown (dev bubble test). */
export async function petEmitNotification(
  kind: NotificationKind,
  title: string,
  action: BubbleAction | null,
  force = false,
): Promise<void> {
  try {
    await emitTo(PET_TARGET, "pet-notification", { kind, title, action, force });
  } catch {
    /* pet window closed / non-Tauri env */
  }
}

/** Push the ambient context fill (tray-tooltip number) to the pet's mood dot. */
export async function petEmitContext(pct: number | null, busy = false): Promise<void> {
  try {
    await emitTo(PET_TARGET, "pet-context", { pct, busy });
  } catch {
    /* pet window closed / non-Tauri env */
  }
}

/** An actionable pet bubble was clicked → the main window navigates to the
 *  matching surface (switch dialog / Settings-Updates / Ecosystem / Tooling).
 *  Returns an unregister function; no-op outside Tauri. */
export async function onPetAction(cb: (action: BubbleAction) => void): Promise<() => void> {
  try {
    const unlisten = await getCurrentWebviewWindow().listen<{ action: BubbleAction }>("pet-action", (e) =>
      cb(e.payload.action),
    );
    return () => unlisten();
  } catch {
    return () => {};
  }
}

/** Show the pet (creating it if needed) and wait for a FRESH webview to
 *  register its listeners before anything is emitted at it. */
async function petEnsureShown(): Promise<void> {
  const created = await petShow();
  if (created) await new Promise((r) => setTimeout(r, 900));
}

/** Deliver one event to the pet, presence-aware: in "message-only" the window
 *  is normally hidden — show it first (the pet hides itself again once the
 *  bubble and reaction settle). THE delivery path for notifications and the
 *  dev bubble tests; raw petEmitNotification skips the show. */
export async function petDeliver(
  kind: NotificationKind,
  title: string,
  action: BubbleAction | null,
  force = false,
): Promise<void> {
  try {
    if (getPetPresence() === "message-only") await petEnsureShown();
    await petEmitNotification(kind, title, action, force);
  } catch {
    /* non-Tauri env */
  }
}

/** Dev-mode pose picker: make the pet hold one spritesheet row for QA. Shows
 *  the window first — under "message-only" presence it is usually hidden. */
export async function petEmitPose(reaction: string): Promise<void> {
  try {
    await petEnsureShown();
    await emitTo(PET_TARGET, "pet-pose", { reaction });
  } catch {
    /* pet window closed / non-Tauri env */
  }
}

/** Move the pet window to an absolute physical position ("Reset to last
 *  position" in the Pet section). */
export async function petMoveTo(pos: { x: number; y: number }): Promise<void> {
  try {
    await emitTo(PET_TARGET, "pet-move", pos);
  } catch {
    /* pet window closed / non-Tauri env */
  }
}

// ---- honest foundations: protection, pools, folder rules, auth, health, activity, guard ----
// Each readout throws on a non-zero exit (a CLI without the command included,
// older-cli.ts) so the view model's allSettled degrades that one area to unknown.

/** `<provider>/<name>` — the member key the CLI uses for protection and pools. */
export function memberKey(provider: ProviderId, name: string): string {
  return `${provider}/${name}`;
}

/** One profile's limit warning (`protection --json`). Warn-only: nothing is paused. */
export interface ProtectionRow {
  /** `provider/name` */
  profile: string;
  enabled: boolean;
  thresholdPct: number;
  /** Claude Code's own wait at the limit (`autoContinueAtUsageLimit`); null for
   *  other providers (when absent: older-cli.ts). */
  hostWaits?: HostWaits | null;
}

/** `on`/`off` pinned, `default` = not set (Claude Code waits and continues), `unknown` = settings.json unreadable. */
export type HostWaits = "on" | "off" | "default" | "unknown";

/** What a new account gets (`protection default --json`). */
export async function getProtectionDefault(): Promise<{ enabled: boolean; thresholdPct: number }> {
  return JSON.parse(await runCli(["protection", "default", "--json"]));
}

/** `protection default [--on|--off] [--threshold N] --json`: changes only accounts
 *  added afterwards — the CLI pins the existing ones to what they had. */
export async function setProtectionDefault(patch: { enabled?: boolean; thresholdPct?: number }): Promise<{ enabled: boolean; thresholdPct: number }> {
  const args = ["protection", "default"];
  if (patch.enabled !== undefined) args.push(patch.enabled ? "--on" : "--off");
  if (patch.thresholdPct !== undefined) {
    if (!Number.isInteger(patch.thresholdPct) || patch.thresholdPct < 1 || patch.thresholdPct > 100) {
      throw new Error("Threshold must be a whole number between 1 and 100.");
    }
    args.push("--threshold", String(patch.thresholdPct));
  }
  if (args.length === 2) throw new Error("Nothing to change.");
  return JSON.parse(await runCli([...args, "--json"]));
}

/** One tree as `worktrees --json` lists it (src/worktrees.ts in the CLI). */
export interface WorktreeJson {
  path: string;
  head: string | null;
  branch: string | null;
  locked: boolean;
  main: boolean;
  maker: "nexus" | "nexus-earlier" | "claude" | "agent-config" | "task-folder" | "other";
  /** agent-config's answer; `unknown` without agent-config. */
  removable: boolean | "unknown";
  reasons: string[];
  sessions: string[];
  pr: { number: number; url: string; lifecycle: string; ci: string } | null;
  /** The environments that use this tree (`environments` empty: Agent Environment did not answer); null/absent: none does. */
  environment?: { reason: string; environments: { id: string; state: string }[] } | null;
  /** The task folder the tree sits in (environment-repository 5.3): environment repository, task, member path; null for every other tree (absent: gui/src/older-cli.ts). */
  taskFolder?: { root: string; task: string; member: string } | null;
}

export type WorktreesJson = { repository: string; verdicts: "agent-config" | "unknown"; worktrees: WorktreeJson[] }[];

/** `worktrees --json`: the trees of the repositories the sessions work in. */
export async function listWorktrees(): Promise<WorktreesJson> {
  return JSON.parse(await runCli(["worktrees", "--json"]));
}

export interface WorktreeRemoval {
  path: string;
  branch: string | null;
  removed: boolean;
  by: "git" | "agent-config";
  refused?: string;
  /** When refused because an environment uses the tree: which ones (absent when Agent Environment did not answer). */
  environments?: { id: string; state: string }[];
  /** When removed: the main checkout its branch lives in. */
  main?: string;
  /** When removed: whether Agent Nexus made the tree (by its location) and its branch, so it may be offered. */
  nexusBranch?: boolean;
  /** When removed: the tree's head, the tip `delete-branch --tip` binds the deletion to. */
  head?: string;
  /** When removed but its registration in the git directory stayed: why, in the CLI's words (environment-repository 5.5d). */
  registrationLeft?: string;
}

/** `worktrees remove <path> --yes --json`: one tree, never its branch, never with force; `refused` is git's or agent-config's own words. */
export async function removeWorktree(path: string): Promise<WorktreeRemoval> {
  return JSON.parse(await runCli(["worktrees", "remove", path, "--yes", "--json"]));
}

export interface BranchDeletion {
  main: string;
  branch: string;
  deleted: boolean;
  /** Agent Nexus's gate, or git's own words as they are (a squash-merged tip is "not fully merged"). */
  refused?: string;
  /** When deleted: the tip it pointed at; `git branch <branch> <tip>` makes it again (git branch -d deletes its reflog too). */
  tip?: string;
}

/** `worktrees delete-branch <main> <branch> --tip <sha> --yes --json`: one merged branch Agent Nexus made, by `git branch -d` only,
 *  and only while it still points at `tip` (the removed tree's head). */
export async function deleteMergedBranch(main: string, branch: string, tip: string): Promise<BranchDeletion> {
  return JSON.parse(await runCli(["worktrees", "delete-branch", main, branch, "--tip", tip, "--yes", "--json"]));
}

/** "Offer to delete the branch too" (`worktree-branch-offer`): after Remove or Clean up the app asks once more. Default off. */
export async function getBranchOffer(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["worktree-branch-offer", "status", "--json"]));
  return enabled === true;
}

export async function setBranchOffer(on: boolean): Promise<void> {
  await runCli(["worktree-branch-offer", on ? "on" : "off"]);
}

/** "Warning notices" (`environment-notices`): the window shows Agent Environment's clock warnings as notices and names
 *  itself as a surface; off leaves them to Agent Environment's own desktop notification. Default on. */
export async function getEnvironmentNotices(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["environment-notices", "status", "--json"]));
  return enabled === true;
}

export async function setEnvironmentNotices(on: boolean): Promise<void> {
  await runCli(["environment-notices", on ? "on" : "off"]);
}

/** Whether a session Agent Nexus starts gets its environment in its own variables (`environment session`, roadmap 5.1;
 *  off unless turned on). */
export async function getEnvironmentSession(): Promise<boolean> {
  const { session } = JSON.parse(await runCli(["environment", "session", "status", "--json"]));
  return session?.enabled === true;
}

export async function setEnvironmentSession(on: boolean): Promise<void> {
  await runCli(["environment", "session", on ? "on" : "off", "--json"]);
}

/** "Sweep from the Agent Nexus service" (`environment autosweep`): the service runs `agent-environment sweep` every five
 *  minutes, so a stopped environment is removed when its retention ends even with no window open. Default off. A CLI
 *  without the command answers null (older-cli.ts), anything but `enabled: true` is off. */
export async function environmentAutosweep(): Promise<boolean | null> {
  let out: string;
  try {
    out = await runCli(["environment", "autosweep", "status", "--json"]);
  } catch {
    return null;
  }
  try {
    const json = JSON.parse(out) as { autosweep?: { enabled?: unknown } };
    return json?.autosweep?.enabled === true;
  } catch {
    return false;
  }
}

export async function setEnvironmentAutosweep(on: boolean): Promise<void> {
  await runCli(["environment", "autosweep", on ? "on" : "off"]);
}

/** "Task folders" (`worktree-default task-folders`): a start reaching several members of one environment repository that
 *  point at each other gets their trees side by side under the environment repository. Default off. A CLI without the
 *  command answers null (older-cli.ts), anything but `"on"` is off. */
export async function taskFolders(): Promise<boolean | null> {
  let out: string;
  try {
    out = await runCli(["worktree-default", "task-folders", "--json"]);
  } catch {
    return null;
  }
  try {
    return (JSON.parse(out) as { taskFolders?: unknown })?.taskFolders === "on";
  } catch {
    return false;
  }
}

export async function setTaskFolders(on: boolean): Promise<void> {
  await runCli(["worktree-default", "task-folders", on ? "on" : "off", "--json"]);
}

/** "Point terminals at Agent Nexus" (`active-cli-repair`): a command Agent Switch's CLI passes on
 *  moves the shell wrapper's `active-cli` onto Nexus's CLI. Default off. */
export async function getActiveCliRepair(): Promise<boolean> {
  const { enabled } = JSON.parse(await runCli(["active-cli-repair", "status", "--json"]));
  return enabled === true;
}

export async function setActiveCliRepair(on: boolean): Promise<void> {
  await runCli(["active-cli-repair", on ? "on" : "off"]);
}

/** `protection wait on|off --all --yes`: Claude Code's auto-continue for every Claude profile. */
export async function setProtectionWaitAll(on: boolean): Promise<void> {
  await runCli(["protection", "wait", on ? "on" : "off", "--all", "--yes"]);
}

export async function listProtection(): Promise<ProtectionRow[]> {
  return JSON.parse(await runCli(["protection", "--json"]));
}

/** `protection set <provider/name> [--on|--off] [--threshold N] --json`. An empty
 *  patch is a caller bug — the CLI refuses it too. */
export async function setProtection(
  provider: ProviderId,
  name: string,
  patch: { enabled?: boolean; thresholdPct?: number },
): Promise<ProtectionRow> {
  const args = ["protection", "set", memberKey(provider, name)];
  if (patch.enabled !== undefined) args.push(patch.enabled ? "--on" : "--off");
  if (patch.thresholdPct !== undefined) {
    if (!Number.isInteger(patch.thresholdPct) || patch.thresholdPct < 1 || patch.thresholdPct > 100) {
      throw new Error("Threshold must be a whole number between 1 and 100.");
    }
    args.push("--threshold", String(patch.thresholdPct));
  }
  if (args.length === 3) throw new Error("Nothing to change.");
  return JSON.parse(await runCli([...args, "--json"]));
}

/** One member of a swarm as `swarm list --json` gives it. */
export interface SwarmMemberJson {
  tool: "claude" | "codex";
  model: string;
  effort: string;
  account: string | null;
  /** `waiting`: held by the machine (spawn roadmap 3.2); it starts later, once. */
  state: "planned" | "started" | "failed" | "waiting";
  key?: string;
  cwd?: string;
  error?: string;
  /** `waiting` only: the reason code, and since when (ISO). */
  waitReason?: string;
  waitingSince?: string;
  /** The area this explorer was given (`swarm start --roles`); absent when none was. */
  role?: string;
}

/** What an explorers swarm looks at (src/swarm-target.ts): `class` is how the CLI resolved the host; `confirmed` is set when the person typed the host back. */
export interface SwarmTargetJson {
  origin: string;
  path: string;
  host: string;
  class: "local" | "development" | "staging" | "production" | "unknown";
  confirmed?: true;
}

export type SwarmMode = "council" | "arena" | "panel";

export interface SwarmJson {
  id: string;
  createdAt: string;
  folder: string;
  /** Schema 1 only (before road-to-a-swarm-judged-by-its-work 1.1): the CLI no longer sends it; the task is read from a member's transcript. */
  prompt?: string;
  /** sha-256 of the task (schema 2). */
  taskSha?: string;
  worktree: boolean;
  /** Explorers only: the site they look at. Absent for other swarms, or when the CLI predates it (older-cli.ts). */
  target?: SwarmTargetJson;
  members: SwarmMemberJson[];
  /** `note`: schema 1 only, never sent since 1.1. `missing`: members (1-based) not done when a --partial comparison started. */
  evaluations: { mode: SwarmMode; note?: string; at: string; key?: string; missing?: number[]; error?: "start-failed"; judgeFamily?: "outside" | "competed" }[];
  /** 4.5: the started members cover both Claude and Codex, so no judge could come from outside. Absent when the CLI predates it. */
  everyFamilyCompeted?: boolean;
  /** Set by `swarm end --yes`. */
  endedAt?: string;
  /** The member the owner took (`swarm take`; 1-based). Absent when the CLI predates it (older-cli.ts). */
  taken?: SwarmTakenJson | null;
  /** The comparison mode picked at the start (`swarm start --compare`); the card opens on it. Absent: none was picked, or the CLI predates it. */
  compare?: SwarmMode;
  /** Where the bundle is (`swarm bundle`), when one was written. */
  bundle?: { dir: string; at: string };
}

/** `swarm take`'s record: the 1-based member and when. */
export interface SwarmTakenJson {
  member: number;
  at: string;
}

/** How each comparison mode stands for the profile that would run it, and why one is not offered. Absent when the CLI predates it (older-cli.ts). */
export type SwarmModeStates = Partial<Record<SwarmMode, "enforced" | "advisory" | "unavailable">>;

/** Why a mode is unavailable, as data (src/swarm-modes.ts `ModeMissing`): the window words it; `account` and `file` are shown as they are. */
export type SwarmModeMissing = { code: "no-account"; tool: "claude" | "codex" } | { code: "missing-file" | "not-findable"; tool: "claude" | "codex"; account: string; file: string };

/** What ending a swarm would do, as data (`swarm end` / `swarm take` `steps`): session keys, tree paths, the bundle's path. */
export interface SwarmEndSteps {
  end: string[];
  remove: string[];
  bundle: string | null;
}

/** `swarm list --json`: every remembered swarm, newest first, and whether this computer can host one. */
export async function listSwarms(): Promise<{ hostable: boolean; modes?: SwarmModeStates; modeReasons?: Partial<Record<SwarmMode, string>>; modeMissing?: Partial<Record<SwarmMode, SwarmModeMissing>>; swarms: SwarmJson[] }> {
  const o = JSON.parse(await runCli(["swarm", "list", "--json"])) as Partial<{ hostable: boolean; modes: SwarmModeStates; modeReasons: Partial<Record<SwarmMode, string>>; modeMissing: Partial<Record<SwarmMode, SwarmModeMissing>>; swarms: SwarmJson[] }>;
  return { hostable: o.hostable !== false, ...(o.modes ? { modes: o.modes } : {}), ...(o.modeReasons ? { modeReasons: o.modeReasons } : {}), ...(o.modeMissing ? { modeMissing: o.modeMissing } : {}), swarms: Array.isArray(o.swarms) ? o.swarms : [] };
}

/** A member as `--members` takes it: `tool[:model][@effort]`. Pure. */
export function swarmMemberArg(m: { tool: "claude" | "codex"; model: string; effort: string }): string {
  return `${m.tool}${m.model ? `:${m.model}` : ""}${m.effort ? `@${m.effort}` : ""}`;
}

/**
 * `swarm start …`: every member started hosted with the prompt; resolves to the swarm as stored.
 * Unlike a single start it always says where the members work (swarm review 2): with neither flag a
 * folder that is a tree already keeps every member in it (`in-tree`), so several would share one checkout.
 */
export async function startSwarm(o: { folder: string; prompt: string; worktree: boolean; compare?: SwarmMode; members: { tool: "claude" | "codex"; model: string; effort: string }[] }): Promise<SwarmJson> {
  return JSON.parse(await runCli(["swarm", "start", "--cwd", o.folder, "--members", o.members.map(swarmMemberArg).join(","), "--prompt", o.prompt, o.worktree ? "--worktree" : "--no-worktree", ...(o.compare ? ["--compare", o.compare] : []), "--json"]));
}

/** `swarm evaluate <id> --mode M [--message TEXT] [--partial]`: a new session compares the members' bundled results under labels; resolves to its key. Refused (an error) while a member is not done, unless `partial`. */
export async function evaluateSwarm(id: string, mode: SwarmMode, note: string, partial = false): Promise<string> {
  const o = JSON.parse(await runCli(["swarm", "evaluate", id, "--mode", mode, ...(note.trim() ? ["--message", note.trim()] : []), ...(partial ? ["--partial"] : []), "--json"])) as { key?: unknown };
  return typeof o.key === "string" ? o.key : "";
}

/** How a member's account was found (`swarm start --dry-run`): the routing's pick, shared again, or the first candidate where the routing would ask. */
export interface SwarmPlacementJson {
  tool: "claude" | "codex";
  model: string;
  effort: string;
  account: string | null;
  placed?: "best" | "shared" | "asked";
  candidates?: string[];
  error?: string;
}

/** `swarm start --dry-run`: where each member would start; starts nothing, needs no task (swarm roadmap 1.8). */
export async function placeSwarm(o: { folder: string; members: { tool: "claude" | "codex"; model: string; effort: string }[] }): Promise<SwarmPlacementJson[]> {
  const r = JSON.parse(await runCli(["swarm", "start", "--cwd", o.folder, "--members", o.members.map(swarmMemberArg).join(","), "--dry-run", "--json"])) as { members?: SwarmPlacementJson[] };
  return Array.isArray(r.members) ? r.members : [];
}

/** A member's state as read now (swarm roadmap 2.1); never stored. */
export type SwarmLiveState = "working" | "needs-you" | "done" | "turn-failed" | "gone" | "waiting";

/** `swarm status <id> --json` (src/commands/swarm.ts `SwarmStatus`). */
export interface SwarmStatusJson {
  id: string;
  createdAt: string;
  folder: string;
  worktree: boolean;
  taskSha: string;
  /** Several members in one folder: changes cannot be told apart (`change: unavailable`). */
  textOnly: boolean;
  endedAt: string | null;
  members: { n: number; tool: "claude" | "codex"; model: string; effort: string; account: string | null; key: string | null; cwd: string | null; state: SwarmLiveState; why: string; change: "patch" | "unavailable"; label: string | null;
    /** A Codex member only: `bound` when its hook named its conversation, `guessed` when it was matched by folder and start time. Absent for other members and for a CLI that predates it (older-cli.ts). */
    binding?: "bound" | "guessed";
    /** `waiting` only: why the machine holds this start (a stable code: memory-low, load-high, …) and since when. */
    waitReason?: string; waitingSince?: string }[];
  /** A comparison may start when `ready`; `waiting` names the members (1-based) that are not done or gone. */
  gate: { ready: boolean; waiting: { n: number; state: SwarmLiveState }[] };
  modes: Record<SwarmMode, "enforced" | "advisory" | "unavailable">;
  /** Why a mode is `unavailable`, in the CLI's English; absent when the CLI predates it (older-cli.ts). */
  modeReasons?: Partial<Record<SwarmMode, string>>;
  /** The same as data, worded by the window; absent when the CLI predates it (older-cli.ts): the English is shown. */
  modeMissing?: Partial<Record<SwarmMode, SwarmModeMissing>>;
  /** The member the owner took, or null; absent when the CLI predates it (older-cli.ts) (no Take button then). */
  taken?: SwarmTakenJson | null;
  bundle: { dir: string; at: string } | null;
}

export async function swarmStatus(id: string): Promise<SwarmStatusJson> {
  return JSON.parse(await runCli(["swarm", "status", id, "--json"]));
}

/** `swarm start-member <id> <n> --json` (n 1-based): "start anyway", lifts the machine hold for that member only. */
export async function startSwarmMember(id: string, n: number): Promise<void> {
  await runCli(["swarm", "start-member", id, String(n), "--json"]);
}

/** `capacity status --json` (the machine's verdict on starting more agents). */
export interface CapacityStatusJson {
  verdict: "go" | "hold" | "unknown";
  /** A stable code: memory-low, memory-pressure, mac-pressure-warn, load-high, cgroup-memory, stale, no-reading, or another. */
  reason: string;
  sampledAt: number | null; // epoch ms
  ageMs: number | null;
  stale: boolean;
  writer: { pid: number; product: string } | null;
  /** The setting: false = readout only (shadow). */
  hold: boolean;
  sample: Record<string, unknown>;
  candidates: { r10: string; r15: string; r20: string };
  active: "r10" | "r15" | "r20";
  waiting: number;
}

export async function capacityStatus(): Promise<CapacityStatusJson> {
  return JSON.parse(await runCli(["capacity", "status", "--json"]));
}

/** `capacity hold on|off --json`: holds starts while the machine is short, or back to readout only. */
export async function setCapacityHold(on: boolean): Promise<{ hold: boolean }> {
  return JSON.parse(await runCli(["capacity", "hold", on ? "on" : "off", "--json"]));
}

/** `swarm results <id> --json`, the owner's view of the bundle: each member with its label, change and claims. */
export interface SwarmResultsJson {
  id: string;
  task: string;
  bundle: { dir: string; at: string } | null;
  results: { n: number; label: string | null; tool: string; model: string; account: string | null; key: string | null; cwd: string | null; branch: string | null; answer: string | null; patch: string | null; facts: Record<string, unknown> | null; note?: string }[];
}

export async function swarmResults(id: string): Promise<SwarmResultsJson> {
  return JSON.parse(await runCli(["swarm", "results", id, "--json"]));
}

/** `swarm bundle <id> --json`: (re)writes the labelled bundle. */
export async function bundleSwarm(id: string): Promise<{ id: string; dir: string; labels: string[]; at: string | null }> {
  return JSON.parse(await runCli(["swarm", "bundle", id, "--json"]));
}

/** `swarm end <id> [--yes] --json`: without `yes` what it would do (`plan`); with it, ends the members, removes clean unused trees and the bundle, names the rest. */
export interface SwarmEndJson {
  ended: string[];
  removed: string[];
  kept: { path: string; reason: string }[];
  plan: string[];
  /** Without `--yes`: the plan as data. Absent when the CLI predates it (older-cli.ts): `plan` is shown as it is. */
  steps?: SwarmEndSteps;
  bundleRemoved?: boolean;
}

/**
 * `swarm end <id> [--yes] [--keep N]`. `keep` is the member the window shows as taken (1-based): the CLI
 * refuses, ending nothing, when that is no longer the stored taken member (taken again elsewhere).
 */
export async function endSwarm(id: string, yes: boolean, keep?: number): Promise<SwarmEndJson> {
  return JSON.parse(await runCli(["swarm", "end", id, ...(yes ? ["--yes"] : []), ...(keep ? ["--keep", String(keep)] : []), "--json"]));
}

/** `swarm take <id> <n> --json`: records member `n` (1-based) as the one taken; `rest` (and `steps`, as data) is what ending the others would do. Does nothing else. */
export async function takeSwarm(id: string, n: number): Promise<{ id: string; taken: SwarmTakenJson; rest: string[]; steps?: SwarmEndSteps }> {
  const o = JSON.parse(await runCli(["swarm", "take", id, String(n), "--json"])) as { id: string; taken: SwarmTakenJson; rest?: string[]; steps?: SwarmEndSteps };
  return { ...o, rest: Array.isArray(o.rest) ? o.rest : [] };
}

/** A saved line-up (`swarm-lineups.json`): agents and the comparison mode, never a message, account or folder. */
export interface SwarmLineupJson {
  name: string;
  shape: "compete";
  members: { tool: "claude" | "codex"; model: string; effort: string }[];
  mode: SwarmMode;
}

export async function listLineups(): Promise<SwarmLineupJson[]> {
  const o = JSON.parse(await runCli(["swarm", "lineup", "list", "--json"])) as { lineups?: SwarmLineupJson[] };
  return Array.isArray(o.lineups) ? o.lineups : [];
}

/** `swarm lineup save`: the same name replaces. Takes the agents and the mode only. */
export async function saveLineup(o: { name: string; members: { tool: "claude" | "codex"; model: string; effort: string }[]; mode: SwarmMode }): Promise<void> {
  await runCli(["swarm", "lineup", "save", "--name", o.name, "--members", o.members.map(swarmMemberArg).join(","), "--mode", o.mode, "--json"]);
}

export async function removeLineup(name: string): Promise<void> {
  await runCli(["swarm", "lineup", "remove", name]);
}

/** `swarm remove <id>`: off the list; its sessions and worktrees stay. */
export async function removeSwarm(id: string): Promise<void> {
  await runCli(["swarm", "remove", id]);
}

/** A crowd run's target class, as the CLI records it (the harness `TargetClass`). */
export type CrowdTargetClass = "local" | "development" | "staging" | "production" | "unknown";

/** What a run's card says the visit stops on. */
export type CrowdStop = "error-share" | "slow" | "too-many" | "planned-end" | "stop-button" | "crowd-off";

/** Where a target was declared: the project's environment file and when the person confirmed it (null: never). */
export interface CrowdEnvironmentJson {
  file: string;
  confirmedAt: string | null;
}

/** The question card of `crowd list --json` / `crowd show --json` (docs: the crowd contract, § Card). */
export interface CrowdCardJson {
  id: string;
  target: string;
  host: string;
  targetClass: CrowdTargetClass;
  entry?: string;
  /** null: not recorded (asked every run); []: recorded as sharing nothing. */
  shares: string[] | null;
  visitors: number;
  seconds: number;
  estimatedRequests: number;
  writes: false;
  /** false: writes and the per-request rate cannot be checked inside https. */
  writesChecked?: boolean;
  /** Why this system cannot start the run (Windows today); the window shows its own words for it. */
  answerBlocked?: string;
  /** Set when the run has extra hosts: they are reached over plain http only; the window shows its own words. */
  extraHostsHonesty?: string;
  stops: CrowdStop[];
  visit: { file: string; sha: string };
  hosts: string[];
  /** Always the person: no seat answers a crowd card. */
  answerableBy: "person";
  canAnswer: boolean;
  verdict: { verdict: "run" | "ask" | "refuse"; reason: string };
  /** Present only for a target declared in the project's environment file; absent for loopback. */
  environment?: CrowdEnvironmentJson;
  /** The machine that generates the visitors and what was read of its room; may be absent (no line is shown then; gui/src/older-cli.ts). */
  generator?: CrowdGeneratorJson;
  /** What was read of the target machine's room over the owner's SSH login; absent when the run did not read it (gui/src/older-cli.ts). */
  targetMachine?: CrowdTargetMachineJson;
  /** The run's visit timings; absent when the run recorded no visits. */
  timings?: CrowdTimingsJson;
  /** Set on a child run of a ramp: which ramp, which step, which of its two runs (gui/src/older-cli.ts). */
  ramp?: { id: string; step: number; rep: number; steps: number[] };
}

export interface CrowdGeneratorJson {
  machine: "this";
  room: "pending" | "seen" | "not-fully-seen" | "not-recorded";
  /** Readings that showed the generator short of room. */
  holds: number;
  samples: number;
  /** Readings the sending machine could not take during the run. */
  missed?: number;
}

export type CrowdTargetNotSeen = "local" | "bad-host" | "no-ssh" | "ssh-failed" | "timeout" | "too-large" | "no-nexus" | "off" | "not-answered" | "bad-reply";

export interface CrowdTargetMachineJson {
  room: "local" | "not-seen" | "seen" | "not-fully-seen";
  holds: number;
  samples: number;
  missed?: number;
  notSeen?: CrowdTargetNotSeen;
}

export type CrowdTimingsJson = { visits: number; held: boolean } & ({ shown: true; p50Ms: number; p95Ms: number } | { shown: false });

export type CrowdState = "asked" | "declined" | "starting" | "running" | "stopping" | "ended";

/** One crowd run as `crowd list --json` gives it (the crowd contract, § Record); only what the page reads is typed. */
export interface CrowdRunJson {
  id: string;
  host: string;
  origin: string;
  path: string;
  targetClass: CrowdTargetClass;
  entry?: string;
  shares: string[] | null;
  hosts: string[];
  visit: { file: string; sha: string };
  project: string;
  commit: string | null;
  runner: { name: string; version: string | null };
  load: { planned: { visitors: number; seconds: number }; asRun?: { visitors: number; seconds: number } };
  state: CrowdState;
  verdict: { verdict: "run" | "ask" | "refuse"; reason: string };
  askedAt: string;
  answeredAt?: string;
  answeredVia?: "terminal" | "window";
  startedAt?: string;
  endedAt?: string;
  environment?: CrowdEnvironmentJson;
  /** Start time of the run's process group leader, kept so a stop never signals a reused pgid. */
  pgidStart?: string;
  stopReason?: "planned-end" | "stopped" | "error-share" | "slow" | "too-many" | "ceiling" | "runner-failed" | "supervisor-lost" | "crowd-off";
}

/** `crowd list --json`: every remembered run, its card, and whether crowd runs are off. */
export async function listCrowds(): Promise<{ off: boolean; runs: CrowdRunJson[]; cards: CrowdCardJson[] }> {
  const o = JSON.parse(await runCli(["crowd", "list", "--json"])) as Partial<{ off: boolean; runs: CrowdRunJson[]; cards: CrowdCardJson[] }>;
  return { off: o.off === true, runs: Array.isArray(o.runs) ? o.runs : [], cards: Array.isArray(o.cards) ? o.cards : [] };
}

/** `crowd show <id> --json`: one run with its card. */
export async function showCrowd(id: string): Promise<{ run: CrowdRunJson; card: CrowdCardJson }> {
  return JSON.parse(await runCli(["crowd", "show", id, "--json"]));
}

/** What the native start gave back: the person did not confirm, or the CLI ran (its own exit code and text). */
export type CrowdStartResult = { kind: "cancelled" } | { kind: "ran"; code: number | null; stdout: string; stderr: string };

/**
 * Starts a crowd run through the native confirmation (`crowd_start`): the app shows its own dialog and
 * runs the CLI itself. The window sends only the id and its language, never facts or `--start`.
 * Cancelled → `{ kind: "cancelled" }`; a run that exits non-zero throws the CLI's first stderr line.
 */
export async function startCrowd(id: string): Promise<CrowdStartResult> {
  const r = await invoke<CrowdStartResult>("crowd_start", { id, lang: getLang() });
  if (r.kind === "ran" && r.code !== 0) throw new Error(r.stderr?.trim() || t("crowd.start.silent", { id }));
  return r;
}

/** Decline is `crowd answer <id> --decline --from-window`; start goes through `startCrowd` (resolves "cancelled" when the dialog was not confirmed). */
export async function answerCrowd(id: string, answer: "start" | "decline"): Promise<"cancelled" | void> {
  if (answer === "start") return (await startCrowd(id)).kind === "cancelled" ? "cancelled" : undefined;
  await runCli(["crowd", "answer", id, "--decline", "--from-window"]);
}

/** `crowd stop <id>`: signals the run's process group. */
export async function stopCrowd(id: string): Promise<void> {
  await runCli(["crowd", "stop", id]);
}

/** `crowd off`: stops every running crowd run and refuses new ones (the way out). */
export async function crowdOff(): Promise<void> {
  await runCli(["crowd", "off"]);
}

/** What New crowd run asks with (`crowd ask`); `visit` may be relative to `folder`. */
export interface CrowdAsk {
  folder: string;
  url: string;
  visitors: number;
  seconds: number;
  visit: string;
  allowHosts: string[];
}

/**
 * The visit path as the CLI should get it: absolute as given, else inside `folder`. A POSIX folder
 * reads only `/` as a separator (a backslash is part of a name). A Windows folder (drive or UNC)
 * reads both: a path from the root gets the folder's drive or `\\server\share`, and a
 * drive-relative path on the folder's own drive goes inside the folder. Pure.
 */
export function inFolder(folder: string, file: string): string {
  const root = /^[A-Za-z]:(?=[\\/])/.exec(folder)?.[0] ?? /^[\\/]{2}[^\\/]+[\\/][^\\/]+/.exec(folder)?.[0];
  const trimmed = folder.replace(root ? /[\\/]+$/ : /\/+$/, "");
  if (!root) return file.startsWith("/") ? file : `${trimmed}/${file.replace(/^\.\//, "")}`;
  if (/^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(file)) return file;
  if (/^[\\/]/.test(file)) return `${root}${file}`;
  const driveRel = /^([A-Za-z]:)(?![\\/])/.exec(file);
  if (driveRel && driveRel[1]!.toLowerCase() !== root.toLowerCase()) return file;
  const rel = driveRel ? file.slice(2) : file;
  const sep = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
  return `${trimmed}${sep}${rel.replace(/^\.[\\/]/, "")}`;
}

/**
 * `crowd ask … --project <folder> --json`: records the run as asked, with its
 * question card; starts nothing. The person answers the card on the Crowd runs
 * page (`answerCrowd`), never from here. The visit goes out absolute, because
 * the CLI reads a relative one against its own working folder.
 */
export async function askCrowd(o: CrowdAsk): Promise<{ run: CrowdRunJson; card: CrowdCardJson }> {
  return JSON.parse(
    await runCli(["crowd", "ask", "--url", o.url, "--visitors", String(o.visitors), "--seconds", String(o.seconds), "--visit", inFolder(o.folder, o.visit), ...o.allowHosts.flatMap((h) => ["--allow-host", h]), "--project", o.folder, "--json"]),
  );
}

/** `crowd on --from-window`: crowd runs may be asked again. */
export async function crowdOn(): Promise<void> {
  await runCli(["crowd", "on", "--from-window"]);
}

/** Why a ramp step or a ramp ended as it did (`RampReason` in src/crowd-ramp.ts); an unknown value reads as unknown. */
export type CrowdRampReason =
  | "error-share" | "slow" | "too-many" | "stopped" | "crowd-off" | "supervisor-lost" | "runner-failed" | "ceiling"
  | "generator-hold" | "declined" | "missing" | "ramps-off" | "ramp-declined" | "ask-refused" | "unknown";

/** One step of a ramp card with its result. */
export interface RampCardStepJson {
  step: number;
  result: "held" | "failed" | "unsettled" | "void" | "waiting" | "running" | "not-run";
  runs: { run: string; rep: number; hash: string; outcome?: "held" | "failed" | "void"; reason?: CrowdRampReason }[];
  reason?: CrowdRampReason;
}

/** The ramp's card of `crowd ramp list --json` / `crowd ramp ask --json` (src/crowd-ramp-card.ts); only what the page reads is typed. */
export interface RampCardJson {
  id: string;
  target: string;
  host: string;
  targetClass: CrowdTargetClass;
  entry?: string;
  visit: { file: string; sha: string };
  seconds: number;
  steps: number[];
  repetitions: number;
  runs: number;
  totalSeconds: number;
  ceiling: { maxVisitors: number; maxSeconds: number };
  hash: string;
  state: "open" | "ended";
  on: boolean;
  confirmedBy: "each-run";
  current?: { run: string; step: number; rep: number; state: CrowdState };
  /** Why the waiting child cannot start on this system (Windows today); the child's own card says it too. */
  answerBlocked?: string;
  stepResults: RampCardStepJson[];
  result?: { kind: "held" | "failed" | "unsettled" | "void"; step: number; reason?: CrowdRampReason; note?: string };
  separation: "same-machine" | "not-proven" | "apart";
  canDecline: boolean;
  honesty: string;
}

/** One ramp record; the page reads its card, so only the id is typed. */
export interface CrowdRampJson {
  id: string;
}

/** `crowd ramp list --json`: whether ramps are on, every remembered ramp, and its card. A CLI with `crowd` but no `ramp` gives {@link CliLacksCommand} (gui/src/older-cli.ts). */
export async function listCrowdRamps(): Promise<{ on: boolean; ramps: CrowdRampJson[]; cards: RampCardJson[] }> {
  const o = JSON.parse(await runCli(["crowd", "ramp", "list", "--json"])) as Partial<{ on: boolean; ramps: CrowdRampJson[]; cards: RampCardJson[] }>;
  return { on: o.on === true, ramps: Array.isArray(o.ramps) ? o.ramps : [], cards: Array.isArray(o.cards) ? o.cards : [] };
}

/** What a New ramp asks with (`crowd ramp ask`): like {@link CrowdAsk} with steps instead of visitors; no steps: the CLI's own setting. */
export interface CrowdRampAsk {
  folder: string;
  url: string;
  steps: string;
  seconds: number;
  visit: string;
  allowHosts: string[];
}

/**
 * `crowd ramp ask … --project <folder> --json`: records the ramp and asks its first child run; starts nothing. Each
 * child is answered by the person on its own card (`answerCrowd`), never on the ramp card. Ramps off: the CLI refuses.
 */
export async function askCrowdRamp(o: CrowdRampAsk): Promise<{ ramp: CrowdRampJson; card: RampCardJson }> {
  const steps = o.steps.trim() ? ["--steps", o.steps.trim()] : [];
  return JSON.parse(
    await runCli(["crowd", "ramp", "ask", "--url", o.url, "--seconds", String(o.seconds), "--visit", inFolder(o.folder, o.visit), ...steps, ...o.allowHosts.flatMap((h) => ["--allow-host", h]), "--project", o.folder, "--json"]),
  );
}

/** `crowd ramp decline <id> --from-window`: ends an open ramp and declines the child that waits. */
export async function declineCrowdRamp(id: string): Promise<void> {
  await runCli(["crowd", "ramp", "decline", id, "--from-window"]);
}

/** `crowd ramp off`: refuses new ramps and ends every open ramp. */
export async function crowdRampOff(): Promise<void> {
  await runCli(["crowd", "ramp", "off"]);
}

export async function listPools(): Promise<PoolListRow[]> {
  return JSON.parse(await runCli(["pool", "list", "--json"]));
}

export async function createPool(name: string): Promise<PoolRow> {
  return JSON.parse(await runCli(["pool", "create", name, "--json"]));
}

export async function renamePool(id: string, name: string): Promise<PoolRow> {
  return JSON.parse(await runCli(["pool", "rename", id, name, "--json"]));
}

/** Refused by the CLI while a folder rule still points at the pool. */
export async function deletePool(id: string): Promise<void> {
  await runCli(["pool", "delete", id, "--json"]);
}

export async function addPoolMember(id: string, provider: ProviderId, name: string): Promise<PoolRow> {
  return JSON.parse(await runCli(["pool", "add", id, memberKey(provider, name), "--json"]));
}

export async function removePoolMember(id: string, provider: ProviderId, name: string): Promise<PoolRow> {
  return JSON.parse(await runCli(["pool", "remove", id, memberKey(provider, name), "--json"]));
}

/** Preview of pools derived from profile labels — creates nothing. */
export async function suggestPools(): Promise<PoolProposal[]> {
  const out = JSON.parse(await runCli(["pool", "suggest", "--json"])) as { proposals?: PoolProposal[] };
  return out.proposals ?? [];
}

/** Create the suggested pools; returns the ids actually created. */
export async function confirmPoolSuggestions(): Promise<string[]> {
  const out = JSON.parse(await runCli(["pool", "suggest", "--confirm", "--json"])) as { created?: string[] };
  return out.created ?? [];
}

/** One directory mapping (folder rule). `target` is a profile name or `pool:<id>`. */
export interface MappingRow {
  path: string;
  provider: ProviderId;
  target: string;
  /** Kept but skipped when resolving (`map --pause`; when absent: older-cli.ts). */
  paused?: boolean;
}

const MAPPING_PROVIDERS: readonly string[] = ["claude", "codex", "antigravity"];

/** Parse the TEXT form of `agent-nexus mappings` — only for a CLI older than
 *  `mappings --json`, which ignores the flag and prints text: one
 *  `<path> -> <provider>/<target>` line per rule. Split on the LAST arrow so a
 *  path containing " -> " survives; unparseable lines are skipped. */
export function parseMappings(text: string): MappingRow[] {
  const rows: MappingRow[] = [];
  for (const line of text.split("\n")) {
    const i = line.lastIndexOf(" -> ");
    if (i < 0) continue;
    const right = line.slice(i + 4).trim();
    const slash = right.indexOf("/");
    if (slash < 0) continue;
    const provider = right.slice(0, slash);
    if (!MAPPING_PROVIDERS.includes(provider)) continue;
    rows.push({ path: line.slice(0, i), provider: provider as ProviderId, target: right.slice(slash + 1) });
  }
  return rows;
}

/** Folder rules via `mappings --json` → `[{path, provider, target}]`. A CLI
 *  without `--json` prints the text form instead, which {@link parseMappings} reads. */
export async function listMappings(): Promise<MappingRow[]> {
  const out = await runCli(["mappings", "--json"]);
  let rows: unknown;
  try {
    rows = JSON.parse(out);
  } catch {
    return parseMappings(out);
  }
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (r): r is MappingRow =>
      !!r &&
      typeof r.path === "string" &&
      typeof r.target === "string" &&
      MAPPING_PROVIDERS.includes(r.provider),
  );
}

/** Map a folder to a profile or a pool (`map <name|pool:<id>> <dir> --provider P`). */
export async function mapFolder(
  provider: ProviderId,
  target: { profile: string } | { pool: string },
  dir: string,
): Promise<void> {
  if ("profile" in target) assertValidName(target.profile);
  const ref = "pool" in target ? `pool:${target.pool}` : target.profile;
  await runCli(["map", ref, dir, "--provider", provider]);
}

/** Pause or resume a folder's rule (`map --pause|--resume <dir> --provider P`). */
export async function setMappingPaused(provider: ProviderId, dir: string, paused: boolean): Promise<void> {
  await runCli(["map", paused ? "--pause" : "--resume", dir, "--provider", provider]);
}

/** Remove a folder's rule; without a provider every provider's rule there goes. */
export async function unmapFolder(dir: string, provider?: ProviderId): Promise<void> {
  await runCli(["unmap", dir, ...(provider ? ["--provider", provider] : [])]);
}

/** `dir --json` — which profile a start in `cwd` would load, and why. */
export interface DirResolution {
  /** `provider/name`, or null when the default config dir is used. */
  profile: string | null;
  configDir: string | null;
  why: string[];
  /** A folder rule refused every start it could make (the CLI exits 86). */
  blocked?: string;
  /** Strategy `ask`: the accounts to choose from; nothing starts automatically. */
  ask?: string[];
}

export async function desktopInstances(): Promise<DesktopInstanceRow[]> {
  return JSON.parse(await runCli(["desktop", "--json"]));
}

/** `dir --plain`: where a start with no folder rule would go (balanced across accounts). */
export async function resolvePlainStart(provider: ProviderId): Promise<DirResolution> {
  return JSON.parse(await runCli(["dir", "--provider", provider, "--plain", "--json"]));
}

export async function resolveDir(provider: ProviderId, cwd: string): Promise<DirResolution> {
  const out = await Command.create("agent-nexus", ["dir", "--provider", provider, "--json"], { cwd }).execute();
  // 86 = a folder rule refused the start; the JSON still says why.
  if (out.code !== 0 && out.code !== 86) throw new Error(out.stderr || "agent-nexus dir failed");
  return JSON.parse(out.stdout);
}

/** Per-profile login state from the provider's own store (no tokens). */
export interface AuthStatusRow {
  provider: ProviderId;
  name: string;
  /** `lent`: another profile serves this account through a rebind lease. */
  state: "connected" | "expiring" | "sign-in-needed" | "unknown" | "lent";
  expiresAt: string | null;
  lastRefreshAt: string | null;
  keptFreshBy: string;
  detail: string;
  /** Why the login ended or cannot be kept (src/auth-status.ts `AuthEnding`). */
  ending?: "lent" | "refresh-window-ended" | "cleared-by-provider" | "shares-default-login" | "never-signed-in";
  /** The profile serving this account while it is lent. */
  lentTo?: string;
}

/** `{schema: 1, profiles}`; a CLI older than the shape version printed the bare list. */
export async function authStatus(provider?: ProviderId): Promise<AuthStatusRow[]> {
  const out = JSON.parse(await runCli(["auth-status", ...(provider ? ["--provider", provider] : []), "--json"])) as AuthStatusRow[] | { profiles?: AuthStatusRow[] };
  return Array.isArray(out) ? out : (out.profiles ?? []);
}

export interface DoctorReport {
  /** The shape version (when absent: older-cli.ts). */
  schema?: number;
  readiness: "ready" | "attention" | "blocked";
  platform: string;
  checks: DoctorCheckRow[];
}

/** `doctor --json`. Exit 1 means "blocked" and still carries the report, so a
 *  non-zero exit is only an error when stdout is not the report. */
export async function doctor(): Promise<DoctorReport> {
  const out = await cli(["doctor", "--json"]).execute();
  try {
    const report = JSON.parse(out.stdout) as DoctorReport;
    if (report && Array.isArray(report.checks)) return report;
  } catch {
    /* fall through */
  }
  throw new Error(out.stderr || "agent-nexus doctor failed");
}

export async function listActivity(limit?: number): Promise<ActivityEntry[]> {
  const args = ["activity", ...(limit !== undefined ? ["--limit", String(limit)] : []), "--json"];
  const out = JSON.parse(await runCli(args)) as { entries?: ActivityEntry[] };
  return out.entries ?? [];
}

export async function getGuard(): Promise<GuardStatus> {
  return JSON.parse(await runCli(["guard", "--json"]));
}

export async function setGuard(policy: GuardPolicy): Promise<GuardStatus> {
  return JSON.parse(await runCli(["guard", policy, "--json"]));
}

/** The stored start-at-login preference (what the user / first run wanted) and
 *  why the last attempt could not be confirmed — read-only, unlike
 *  {@link applyAutostartDefault}, which reconciles. */
export async function getAutostartPreference(): Promise<{ state: "unset" | "enabled" | "disabled"; degradedReason: string | null }> {
  const raw = (await readGuiSettings()) as GuiSettingsJson & { autostartDegraded?: { reason?: string } | null };
  return { state: raw.autostart.state, degradedReason: raw.autostartDegraded?.reason ?? null };
}

// ---- the project tree's file service (`files …`, docs/contracts/files.md) ----

/** A refusal of the file service (`{"ok": false, …}`, exit 2): `busy` names the live sessions in `sessions`. */
export interface FileRefusal {
  ok: false;
  error: string;
  message: string;
  sessions?: string[];
  path?: string;
  /** `stale-plan` (files move-plan --binding): what changed since the preview was made. */
  changed?: { root: string; path: string; what: "content" | "head" }[];
}

export type FileGit = "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflict";

/** One entry of `files list` (contract § Read half). */
export interface FileEntry {
  name: string;
  path: string;
  kind: "file" | "dir" | "link" | "other";
  size: number;
  mtimeMs: number;
  hidden: boolean;
  link?: { inside: boolean; target: string | null; to: "file" | "dir" | "missing" | "other" };
  checkout?: true;
  secret?: true;
  git?: FileGit;
  changes?: true;
  ignored?: true;
}

export interface FilesListJson {
  schema: 1;
  root: string;
  path: string;
  entries: FileEntry[];
  total: number;
  truncated: number;
  git: boolean;
}

export interface FileReadJson {
  schema: 1;
  root: string;
  path: string;
  size: number;
  mtimeMs: number;
  encoding: "utf8" | "base64" | null;
  content: string | null;
  truncated: boolean;
  binary: boolean;
  secret: boolean;
}

export type FileSearchMode = "name" | "text" | "regex";

export interface FileSearchJson {
  schema: 1;
  mode: FileSearchMode;
  query: string;
  hits: { root: string; path: string; line?: number; column?: number; preview?: string }[];
  truncated: number;
  complete: boolean;
  timedOut: boolean;
  scannedFiles: number;
  skipped: { secret: number; binary: number; large: number; dirs: number };
}

export type FileOp = "new-file" | "new-folder" | "duplicate" | "rename" | "move" | "delete";

export interface FileWriteJson {
  ok: true;
  op: FileOp;
  entry: string;
  /** `relinked`: relative links inside the item whose target changed with it; `hardLinks`: files a copy made separate from their other hard links. */
  items: { root: string; path: string; toRoot?: string; to?: string; crossVolume?: boolean; relinked?: string[]; hardLinks?: number }[];
}

export interface FileUndoJson {
  ok: boolean;
  entry: string;
  op: FileOp;
  state: "undone" | "conflict";
  restored: { root: string; path: string }[];
  conflicts: { item: number; root: string; path: string; reason: string; changed?: string[] }[];
}

export type RefClass = "exact" | "loose" | "persisted" | "unresolved";

export interface UsageRef {
  class: RefClass;
  kind: string;
  root: string;
  path: string;
  line?: number;
  column?: number;
  preview?: string;
  text?: string;
  target?: string;
  via?: string;
  needsEdit: boolean;
  reason?: string;
}

/** `files usages --json` (schema 1): what refers to a file or folder; a plain search, no model. */
export interface UsagesResult {
  schema: 1;
  target: { root: string; path: string; kind: "file" | "dir"; files: number; fqcns: string[] };
  roots: { root: string; state: "searched" | "partial" | "unreadable"; reason?: string }[];
  refs: UsageRef[];
  unresolved: UsageRef[];
  counts: { exact: number; loose: number; persisted: number; unresolved: number };
  truncated: number;
  complete: boolean;
  timedOut: boolean;
  scannedFiles: number;
}

/** One edit of `files move-plan --json` (contract § Move preview). */
export interface MoveEdit {
  /** 0-based, the order of `groups[].edits` flattened: what `move-apply --select/--unselect` names. */
  id?: number;
  class: Exclude<RefClass, "unresolved">;
  kind: string;
  root: string;
  path: string;
  newPath?: string;
  line: number;
  column: number;
  before: string;
  after: string | null;
  selected: boolean;
  locked: boolean;
  insert?: true;
  preview: string;
  target?: string;
  via?: string;
  reason?: string;
}

/** R9's gate on a plan (src/files/apply-gate.ts): whether `files move-apply` may apply it. `reason` is English tool text, never shown. */
export interface MoveGate {
  apply: boolean;
  reason: string;
  /** `typescript`, `php`, or `text` when no language covers the move. */
  languages?: string[];
  table?: Record<string, { passed: boolean; evidence: string; open: string }> | Record<string, never>;
}

/** `files move-plan --json` (schema 1): what a move would have to change; `gate.apply` says whether it may be applied. */
export interface MovePlan {
  schema: 1;
  from: { root: string; path: string; kind: "file" | "dir" };
  to: { root: string; path: string };
  fqcns: { from: string; to: string | null; reason?: string }[];
  groups: { root: string; head: string | null; edits: MoveEdit[] }[];
  unresolved: UsageRef[];
  counts: { exact: number; loose: number; persisted: number; unresolved: number };
  truncated: number;
  complete: boolean;
  timedOut: boolean;
  binding: { hash: string; token: string; files: { root: string; path: string; sha256: string }[]; heads: { root: string; head: string | null }[] };
  gate: MoveGate;
}

/** An approved check's outcome after a move (R10, src/files/checks.ts `compareChecks`). */
export type MoveCheckOutcome = "ok" | "broke" | "still-failing" | "fixed" | "after-only";

/**
 * `files move-apply --json`: the move and its edits as one journal entry (`entry`, for `files undo`). Every field past
 * `ok` and `entry` is read defensively: an older or newer CLI may leave one out.
 */
export interface MoveApplyJson {
  ok: true;
  entry: string;
  moved?: { root?: string; path?: string; toRoot?: string; to?: string };
  /** Edit ids written. */
  applied?: number[];
  /** Edits left as they are, e.g. in a member that is not attached for editing ("attach to edit"). */
  notApplied?: { id?: number; root?: string; path?: string; line?: number; reason?: string }[];
  unresolved?: UsageRef[];
  /** R10's built-in check (runs no project code): import specifiers that do not resolve to the moved file now. */
  builtinCheck?: { ok?: boolean; failures?: { root?: string; path?: string; line?: number; specifier?: string; reason?: string }[] };
  /** The project's approved checks (`--check`), run before and after: one outcome per command. */
  checks?: { root: string; command: string; outcome: MoveCheckOutcome; before?: unknown; after?: unknown }[];
  /** The move is applied, but the checks after it could not finish (English, never shown as is). */
  checksError?: string;
}

export type FileOpenTarget = "vscode" | "cursor" | "phpstorm" | "idea" | "finder" | "terminal";

export const isFileRefusal = (x: unknown): x is FileRefusal => !!x && typeof x === "object" && (x as { ok?: unknown }).ok === false && typeof (x as { error?: unknown }).error === "string";

/** `files …`: the one JSON line it prints, a refusal included (exit 2 still answers in JSON). */
async function filesCall<T>(args: string[]): Promise<T | FileRefusal> {
  const out = await cli(args).execute();
  const line = lastLine(out.stdout);
  if (line.startsWith("{")) {
    try {
      return JSON.parse(line) as T | FileRefusal;
    } catch {
      /* not JSON after all: reported below */
    }
  }
  const lacking = lacksCommand(out, args, 2);
  if (lacking !== null) throw new CliLacksCommand(lacking);
  throw new Error(errorLine(out.stderr) || `agent-nexus ${args.slice(0, 2).join(" ")} failed`);
}

/** `files list --root R [--path P] [--limit N] --git --json`: one folder, git marks included. */
export const filesList = (root: string, path = "", limit?: number) =>
  filesCall<FilesListJson>(["files", "list", "--root", root, ...(path ? ["--path", path] : []), ...(limit ? ["--limit", String(limit)] : []), "--git", "--json"]);

/** `files read --root R --path P [--max-bytes N] --json`. */
export const filesRead = (root: string, path: string, maxBytes?: number) => filesCall<FileReadJson>(["files", "read", "--root", root, "--path", path, ...(maxBytes ? ["--max-bytes", String(maxBytes)] : []), "--json"]);

/** `files search` over one root (the GUI sends one root per call and adds the answers up). */
export const filesSearch = (root: string, query: string, mode: FileSearchMode, o: { path?: string; includeIgnored?: boolean; caseSensitive?: boolean; limit?: number } = {}) =>
  filesCall<FileSearchJson>([
    "files",
    "search",
    "--root",
    root,
    "--query",
    query,
    "--mode",
    mode,
    ...(o.path ? ["--path", o.path] : []),
    ...(o.includeIgnored ? ["--include-ignored"] : []),
    ...(o.caseSensitive ? ["--case"] : []),
    ...(o.limit ? ["--limit", String(o.limit)] : []),
    "--json",
  ]);

const anywayFlag = (anyway?: boolean) => (anyway ? ["--anyway"] : []);

/** `files new-file|new-folder --root R --path P [--anyway] --json`. */
export const filesNew = (kind: "new-file" | "new-folder", root: string, path: string, anyway?: boolean) => filesCall<FileWriteJson>(["files", kind, "--root", root, "--path", path, ...anywayFlag(anyway), "--json"]);

/** `files duplicate --root R --path P [--anyway] --json`: a copy beside it. */
export const filesDuplicate = (root: string, path: string, anyway?: boolean) => filesCall<FileWriteJson>(["files", "duplicate", "--root", root, "--path", path, ...anywayFlag(anyway), "--json"]);

/** `files rename --root R --path P --name N [--anyway] --json`. */
export const filesRename = (root: string, path: string, name: string, anyway?: boolean) => filesCall<FileWriteJson>(["files", "rename", "--root", root, "--path", path, "--name", name, ...anywayFlag(anyway), "--json"]);

/** `files move --root R --path P [--to-root R2] --to FOLDER [--anyway] --json`: one item per call. */
export const filesMove = (root: string, path: string, to: string, toRoot?: string, anyway?: boolean) =>
  filesCall<FileWriteJson>(["files", "move", "--root", root, "--path", path, ...(toRoot && toRoot !== root ? ["--to-root", toRoot] : []), "--to", to, ...anywayFlag(anyway), "--json"]);

/** `files delete --root R --path P [--anyway] --json`: to the system trash, one item per call. */
export const filesDelete = (root: string, path: string, anyway?: boolean) => filesCall<FileWriteJson>(["files", "delete", "--root", root, "--path", path, ...anywayFlag(anyway), "--json"]);

/** `files undo [--entry ID] [--anyway] --json`. A conflict answers `ok: false` with the conflicts named. */
export const filesUndo = (entry?: string, anyway?: boolean) => filesCall<FileUndoJson>(["files", "undo", ...(entry ? ["--entry", entry] : []), ...anywayFlag(anyway), "--json"]);

/** `files open --root R [--path P] --with T --json`: Open in…, Reveal and Terminal here on a checked path. */
export const filesOpen = (root: string, path: string, target: FileOpenTarget) => filesCall<{ ok: true; target: string; path: string }>(["files", "open", "--root", root, ...(path ? ["--path", path] : []), "--with", target, "--json"]);

/** `files usages --root R --path P [--members] --json`: every reference to a file or folder, read-only. */
export const filesUsages = (root: string, path: string, o: { members?: boolean } = {}) =>
  filesCall<UsagesResult>(["files", "usages", "--root", root, "--path", path, ...(o.members ? ["--members"] : []), "--json"]);

/** `files move-plan --root R [--to-root R2] --members FROM TO [--binding TOKEN] --json`: the edits a move would need, read-only; nothing is written. */
/** `files move-apply`: applies a plan bound by its token; `select`/`unselect` are the ticks changed from the plan's own selection. */
export const filesMoveApply = (root: string, from: string, to: string, o: { toRoot?: string; binding: string; select?: number[]; unselect?: number[]; anyway?: boolean }) =>
  filesCall<MoveApplyJson>([
    "files",
    "move-apply",
    "--root",
    root,
    ...(o.toRoot && o.toRoot !== root ? ["--to-root", o.toRoot] : []),
    "--members",
    from,
    to,
    "--binding",
    o.binding,
    ...(o.select ?? []).flatMap((n) => ["--select", String(n)]),
    ...(o.unselect ?? []).flatMap((n) => ["--unselect", String(n)]),
    // Always: runs only the commands the person approved for that root (`files checks approve`); none approved, none run.
    "--check",
    ...anywayFlag(o.anyway),
    "--json",
  ]);

/** `files checks --root R --json` (src/commands/files-checks.ts): the commands approved for one root, read-only. */
export interface FileChecksJson {
  schema: 1;
  approved: { root: string; command: string; approvedAt: string }[];
}

/** `files checks --root R --json`: what `files move-apply --check` runs before and after a move in that root, word for word. */
export const filesChecks = (root: string) => filesCall<FileChecksJson>(["files", "checks", "--root", root, "--json"]);

export const filesMovePlan = (root: string, from: string, to: string, o: { toRoot?: string; binding?: string } = {}) =>
  filesCall<MovePlan>(["files", "move-plan", "--root", root, ...(o.toRoot && o.toRoot !== root ? ["--to-root", o.toRoot] : []), "--members", from, to, ...(o.binding ? ["--binding", o.binding] : []), "--json"]);

// ---- The agent's own browser (road-to-a-browser-the-agent-enters-by-its-own-door) ----

/** `browser agent-seat show <account> --json`. `actAllowed` is false until the owner decides acting on signed-in sites. */
export interface AgentSeatJson {
  provider: ProviderId;
  account: string;
  seat: {
    browser: string;
    path: string;
    createdBy: string;
    origins: { origin: string; mode: "read" | "act" }[];
    evaluate: boolean;
    openedByUser: string | null;
  } | null;
  /** The record file exists, even when it is invalid and `seat` is null. */
  recordExists?: boolean;
  folder: string;
  folderExists: boolean;
  problems: { code: string; message: string }[];
  lock: { pid: number; session: string; startedAt: string } | null;
  actAllowed: boolean;
}

export async function agentSeatShow(provider: ProviderId, name: string): Promise<AgentSeatJson> {
  return JSON.parse(await runCli(["browser", "agent-seat", "show", name, "--provider", provider, "--json"])) as AgentSeatJson;
}

export async function agentSeatNew(provider: ProviderId, name: string): Promise<void> {
  await runCli(["browser", "agent-seat", "new", name, "--provider", provider, "--json"]);
}

/** Opens the agent's browser for the person to sign in. */
export async function agentSeatOpen(provider: ProviderId, name: string, url?: string): Promise<void> {
  await runCli(["browser", "agent-seat", "open", name, ...(url ? [url] : []), "--provider", provider]);
}

/** Always a read origin from here: the window never sends `--act`. */
export async function agentSeatOriginAdd(provider: ProviderId, name: string, origin: string): Promise<void> {
  await runCli(["browser", "agent-seat", "origins", "add", name, origin, "--provider", provider, "--json"]);
}

export async function agentSeatOriginRm(provider: ProviderId, name: string, origin: string): Promise<void> {
  await runCli(["browser", "agent-seat", "origins", "rm", name, origin, "--provider", provider, "--json"]);
}

export async function agentSeatRemove(provider: ProviderId, name: string): Promise<void> {
  await runCli(["browser", "agent-seat", "remove", name, "--yes", "--provider", provider, "--json"]);
}

/**
 * `agent-nexus environment <sub> … [--json]`: the window's and the terminal's way to Agent
 * Environment (src/environment.ts). Each sub-command is one `agent-environment … --json` call; its
 * JSON is printed as it came. Without agent-environment, `version` and `status` say so and every
 * other sub-command exits 6 with the install line; nothing else in Nexus depends on it and nothing
 * about an environment is kept here.
 *
 * What only Nexus knows is the working folder: `--dir <folder>` or `--project <id|name>` (the
 * project's start folder) decide where agent-environment looks for the manifest and the tree.
 *
 * The arguments are read from the raw command line, not from Nexus's own flag parser: that one
 * keeps only the last of a repeated option, knows no `--name=value`, and reads `--for`, `--data`
 * or `--tree` by its own meaning of those names.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { canonical, pathKey } from "../git-facts.js";
import { findProject, loadProjects } from "../projects.js";
import { projectStart } from "../project-resolve.js";
import { AUTOSWEEP_MS, readAutosweepSetting, setAutosweepSetting } from "../environment-autosweep.js";
import { callEnvironment, ENVIRONMENT_CONTRACT, ENVIRONMENT_INSTALL, environmentArgs, environmentStatus, watchOperation, type Unavailable } from "../environment.js";
import { collisionsForFolder, readSessionEnvironmentSetting, SESSION_ENV_KEYS, setSessionEnvironmentSetting } from "../environment-session.js";

/** Exit codes of their own: 2 a usage error, 6 Agent Environment not installed or not available (0-5 are its own). */
const USAGE = 2;
const UNAVAILABLE = 6;
const ENV_ID = /^[a-z0-9][a-z0-9-]{0,39}\.[a-z0-9][a-z0-9-]{0,47}$/;
/** agent-environment's own tree-name rule (its src/trees.ts TREE_NAME): no slash, so no path. */
const TREE_SET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
/** A Compose service name (the window's ENV_SERVICE class): no leading dash, dot or underscore, no path. */
const SERVICE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;

const USAGE_LINE = "usage: agent-nexus environment version | session [on|off] | status [<env>] [--all-machines] | plan | up | start <env> | stop|unshare|reset|url <env> | remove <env> [--data] | share <env> [--preview | --from-window --for <time> --interface <address>] | logs <env> [<service>] | actions [<env>] | run [<env>] <action> [<service>] | repair [<env>] <service> | lifetime <env> [--share-for <time> [--preview | --from-window]] | switch <env> <name> <value> | doctor | collisions | settings [get <key> | set <key> <value> | unset <key>] | whoami | sweep | home | autosweep [on|off] | machine list [--reach] | machine add <name> (--ssh <alias> | --on <machine> --simulated [--memory <n>] [--cpus <n>]) [--tier own-site|own-remote|rented] | machine install|uninstall|remove <name>   [--dir <folder> | --project <id|name>] [--tree <set|repo=dir>]… [--manifest <file>] [--machine <name>] [--json]";

interface Spec {
  /** Words after the sub-command: [min, max], the first being an environment id where `env` is set. */
  words: [number, number];
  env: boolean;
  values: readonly string[];
  switches: readonly string[];
}

const FOLDER = ["dir", "project", "manifest", "tree"];
/** `--machine <name>` (road-to-environments-wherever-they-run): where the product runs the call; `local` is this machine. */
const WHERE = "machine";
const spec = (words: [number, number], values: readonly string[], switches: readonly string[] = [], env = true): Spec => ({ words, env, values, switches });

const SUBS: Readonly<Record<string, Spec>> = {
  version: spec([0, 0], [], [], false),
  /** Nexus's own: whether a session it starts gets its environment in its variables (roadmap 5.1). */
  session: spec([0, 1], [], [], false),
  status: spec([0, 1], ["tree", "project", "surface", WHERE], ["services", "read-only", "all-machines"]),
  plan: spec([0, 0], [...FOLDER, "for", "switch", WHERE], ["read-only"], false),
  up: spec([0, 1], [...FOLDER, "for", "switch", WHERE], ["wait"]),
  start: spec([0, 1], [...FOLDER, WHERE], ["wait"]),
  stop: spec([0, 1], [...FOLDER, WHERE]),
  unshare: spec([0, 1], [...FOLDER, WHERE]),
  reset: spec([0, 1], [...FOLDER, WHERE]),
  url: spec([0, 1], [...FOLDER, WHERE], ["read-only"]),
  remove: spec([0, 1], [...FOLDER, WHERE], ["data"]),
  // --preview (a read) and --from-window (the window's confirmed act, its token in AGENT_ENVIRONMENT_SHARE_CONFIRM,
  // which reaches agent-environment through the inherited environment and is never read here) pass through unchanged.
  share: spec([0, 1], [...FOLDER, "for", "interface", WHERE], ["preview", "from-window"]),
  logs: spec([0, 2], [...FOLDER, "tail", WHERE], ["read-only"]),
  /** Named actions (road-to-environments-that-leave-the-project-untouched 3.1): the list reads, run acts; never shell. */
  actions: spec([0, 1], [...FOLDER, WHERE], ["read-only"]),
  run: spec([1, 3], [...FOLDER, "tail", WHERE], [], false),
  /** Recreate one part whose link is broken (road-to-two-environments-side-by-side 1.3); the folder names the env otherwise. */
  repair: spec([1, 2], [...FOLDER, WHERE], [], false),
  lifetime: spec([0, 1], [...FOLDER, "for", "extend", "keep", "share-for", WHERE], ["preview", "from-window"]),
  switch: spec([2, 3], [...FOLDER, WHERE], [], false),
  doctor: spec([0, 0], ["dir", "project", "manifest"], [], false),
  /**
   * Nexus's own (road-to-environments-that-leave-the-project-untouched 3.3): the collision check for the environment of
   * a folder — one read-only status, then `doctor --collisions` in that folder; what a session's card shows.
   */
  collisions: spec([0, 0], ["dir"], [], false),
  settings: spec([0, 3], [], [], false),
  whoami: spec([0, 0], [], [], false),
  sweep: spec([0, 0], [], [], false),
  home: spec([0, 0], [], [], false),
  // Nexus's own: whether the service sweeps on an interval (src/environment-autosweep.ts); no agent-environment call.
  autosweep: spec([0, 1], [], [], false),
  /** The product's machines (wherever-they-run 1.1, 2.1, 3.3): list, add, install, uninstall, remove. */
  machine: spec([1, 2], ["ssh", "tier", "on", "memory", "cpus"], ["reach", "simulated", "data", "force"], false),
};
/** The machine sub-commands Nexus passes on; `connect` holds a forward until Ctrl-C, which a bounded call cannot. */
const MACHINE_SUBS = new Set(["list", "add", "install", "uninstall", "remove"]);
/** Sub-commands that resolve a manifest and a tree from a folder. */
const FOLDERED = new Set(Object.entries(SUBS).filter(([, s]) => s.values.includes("dir")).map(([k]) => k));

class Usage extends Error {}

function emit(json: boolean, data: Record<string, unknown>, human: string, toErr = false): void {
  if (json) process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
  else if (human) (toErr ? process.stderr : process.stdout).write(human);
}

const UNAVAILABLE_TEXT: Record<Unavailable, string> = {
  timeout: "it did not answer in time",
  failed: "it failed to run",
  "not-json": "it answered with something that is not its JSON",
  contract: "it speaks a different contract version; update Agent Nexus or Agent Environment",
};

function absent(json: boolean): void {
  emit(json, { contract: ENVIRONMENT_CONTRACT, installed: false, install: ENVIRONMENT_INSTALL, error: { reason: "not-installed", message: "Agent Environment is not installed" } }, `error: Agent Environment is not installed. Install it with: ${ENVIRONMENT_INSTALL}\n`, true);
  process.exitCode = UNAVAILABLE;
}

function unavailable(json: boolean, reason: Unavailable): void {
  const message = `Agent Environment is not available: ${UNAVAILABLE_TEXT[reason]}`;
  emit(json, { contract: ENVIRONMENT_CONTRACT, installed: true, error: { reason, message } }, `error: ${message}\n`, true);
  process.exitCode = UNAVAILABLE;
}

interface Parsed {
  sub: string;
  words: string[];
  values: Record<string, string[]>;
  switches: string[];
  json: boolean;
}

/** The raw command line after `environment`: words, `--name value` / `--name=value` options (repeats kept) and switches. */
function parse(argv: readonly string[]): Parsed {
  const sub = argv[0];
  const s = sub === undefined ? undefined : SUBS[sub];
  if (sub === undefined || sub.startsWith("-") || !s) throw new Usage(sub ? `unknown environment command "${sub}"` : "an environment command is needed");
  const words: string[] = [];
  const values: Record<string, string[]> = {};
  const switches: string[] = [];
  let json = false;
  const rest = argv.slice(1);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("-")) {
      words.push(a);
      continue;
    }
    if (!a.startsWith("--") || a === "--") throw new Usage(a === "--" ? "-- is not understood here" : `"${a}" is not an option`);
    const eq = a.indexOf("=");
    const name = eq < 0 ? a.slice(2) : a.slice(2, eq);
    if (name === "json") {
      if (eq >= 0) throw new Usage("--json takes no value");
      json = true;
    } else if (s.values.includes(name)) {
      const v = eq >= 0 ? a.slice(eq + 1) : rest[++i];
      // As agent-environment: an option is never another option's value.
      if (v === undefined || v === "" || v.startsWith("--")) throw new Usage(`--${name} needs a value`);
      (values[name] ??= []).push(v);
    } else if (s.switches.includes(name)) {
      if (eq >= 0) throw new Usage(`--${name} takes no value`);
      if (!switches.includes(name)) switches.push(name);
    } else {
      throw new Usage(`environment ${sub} takes no --${name}`);
    }
  }
  return { sub, words, values, switches, json };
}

/**
 * A repo=dir tree gets an absolute dir (a Windows path has no `=`, so it is never read as a repo name).
 * Relative, drive-less (`\work`) and UNC dirs resolve against the caller's folder, as --dir does.
 */
function treeValue(v: string, base: string): string {
  if (TREE_SET.test(v) && !v.includes("=")) return v;
  const eq = v.indexOf("=");
  if (eq <= 0 || eq === v.length - 1 || v.startsWith("-")) throw new Usage(`"${v}" is neither a tree-set name nor <repo>=<folder>`);
  return `${v.slice(0, eq)}=${path.resolve(base, v.slice(eq + 1))}`;
}

interface Plan {
  args: string[];
  cwd?: string;
  /** status --project: the member folders to keep. */
  keep?: string[];
  wait: boolean;
}

function one(p: Parsed, name: string): string | undefined {
  const v = p.values[name];
  if (!v) return undefined;
  if (v.length > 1 && name !== "tree" && name !== "switch") throw new Usage(`--${name} is given once`);
  return v[0];
}

/** The agent-environment arguments, the folder it runs in and what to filter; a Usage error before any call. */
function plan(argv: readonly string[], cwdOf: () => string = () => process.cwd()): { parsed: Parsed; plan: Plan } {
  const p = parse(argv);
  const s = SUBS[p.sub]!;
  const [min, max] = s.words;
  if (p.words.length < min || p.words.length > max) throw new Usage(min === max && max === 0 ? `environment ${p.sub} takes no ${JSON.stringify(p.words[0])}` : `environment ${p.sub} takes ${min === max ? min : `${min} to ${max}`} word${max === 1 ? "" : "s"}`);
  // The environment id: the first word, except `switch` ([env] name value) and `settings`.
  // `run [env] <action> [service]`: an environment id has a dot, an action name none.
  // `repair [env] <service>`: two words name the environment first.
  const envId = p.sub === "switch" ? (p.words.length === 3 ? p.words[0] : undefined) : p.sub === "repair" ? (p.words.length === 2 ? p.words[0] : undefined) : p.sub === "run" ? (p.words[0]?.includes(".") ? p.words[0] : undefined) : s.env ? p.words[0] : undefined;
  if (p.sub === "run") {
    const rest = envId === undefined ? p.words : p.words.slice(1);
    if (rest.length === 0 || rest.length > 2) throw new Usage("run takes [<env>] <action> [<service>]");
    if (rest[0] === "shell") throw new Usage("a shell needs a terminal: open one with agent-environment run <env> shell");
  }
  if (p.sub === "repair") {
    const service = p.words[p.words.length - 1]!;
    if (!SERVICE.test(service)) throw new Usage(`"${service.slice(0, 64)}" is no Compose service name`);
  }
  if (envId !== undefined && !ENV_ID.test(envId)) throw new Usage(`"${envId}" is no environment id (<project>.<name>)`);
  if (p.sub === "settings") {
    const what = p.words[0];
    const need = what === undefined ? 0 : what === "get" || what === "unset" ? 2 : what === "set" ? 3 : -1;
    if (need < 0 || (need > 0 && p.words.length !== need)) throw new Usage("settings takes nothing, get <key>, set <key> <value> or unset <key>");
    if (need === 0 && p.words.length > 0) throw new Usage("settings takes nothing, get <key>, set <key> <value> or unset <key>");
  }
  const dir = one(p, "dir");
  const project = one(p, "project");
  if (dir !== undefined && project !== undefined) throw new Usage("give --dir or --project, not both");
  if (p.sub === "status" && project !== undefined && p.words[0] !== undefined) throw new Usage("status takes an environment id or --project, not both");
  if (p.sub === "status" && p.values.tree && p.words[0] !== undefined) throw new Usage("status takes an environment id or --tree, not both");
  // As the product's own status: one tree name, never a repo=dir.
  if (p.sub === "status" && p.values.tree && (p.values.tree.length > 1 || p.values.tree.some((t) => t.includes("=")))) throw new Usage("status --tree takes one tree name");
  // --surface records that a surface is open, so it does not go with --read-only (as the product's own status).
  if (p.sub === "status" && p.values.surface && p.switches.includes("read-only")) throw new Usage("--surface does not go with --read-only");
  if (p.sub === "status" && p.switches.includes("all-machines") && (p.words[0] !== undefined || project !== undefined || p.values.tree || p.values.machine)) throw new Usage("status --all-machines takes no environment id, --project, --tree or --machine");
  if (p.sub === "machine") {
    const what = p.words[0] ?? "";
    if (what === "connect") throw new Usage("machine connect holds a forward until Ctrl-C; run it with agent-environment machine connect");
    if (!MACHINE_SUBS.has(what)) throw new Usage("machine takes list, add, install, uninstall or remove");
    if ((what === "list") !== (p.words.length === 1)) throw new Usage(what === "list" ? "machine list takes no name" : `machine ${what} takes a machine name`);
  }

  const values: Record<string, string | string[]> = {};
  for (const [name, list] of Object.entries(p.values)) {
    if (name === "dir" || name === "project") continue;
    if (name === "tree") values[name] = list.map((v) => treeValue(v, cwdOf()));
    else if (name === "manifest") values[name] = path.resolve(cwdOf(), list[0]!);
    else values[name] = list.length === 1 && name !== "switch" ? list[0]! : list;
  }

  let cwd: string | undefined;
  let keep: string[] | undefined;
  if (project !== undefined && p.sub === "status") {
    try {
      const found = findProject(loadProjects(), project);
      keep = found.members.map((m) => pathKey(canonical(m.path)));
    } catch (e) {
      throw new Usage(e instanceof Error ? e.message : String(e));
    }
  } else if (FOLDERED.has(p.sub)) {
    if (dir !== undefined) {
      const abs = path.resolve(cwdOf(), dir);
      let ok = false;
      try { ok = fs.statSync(abs).isDirectory(); } catch { /* not there */ }
      if (!ok) throw new Usage(`${dir} is not an existing folder`);
      cwd = canonical(abs);
    } else if (project !== undefined) {
      try {
        cwd = projectStart(findProject(loadProjects(), project)).cwd;
      } catch (e) {
        throw new Usage(e instanceof Error ? e.message : String(e));
      }
    } else if (envId === undefined) {
      cwd = cwdOf();
    }
  }
  const switches = s.switches.filter((x) => p.switches.includes(x) && x !== "wait");
  return { parsed: p, plan: { args: environmentArgs(p.sub, p.words, values, switches), cwd, keep, wait: p.switches.includes("wait") } };
}

function inside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** status --project: only the environments with a tree inside a member folder, and their warnings. */
function filtered(json: Record<string, unknown>, keep: readonly string[]): Record<string, unknown> {
  const envs = (Array.isArray(json.environments) ? json.environments : []) as Record<string, unknown>[];
  const kept = envs.filter((e) => {
    const trees = (e.trees ?? {}) as Record<string, { dir?: unknown }>;
    return Object.values(trees).some((t) => typeof t?.dir === "string" && keep.some((m) => inside(pathKey(canonical(t.dir as string)), m)));
  });
  const ids = new Set(kept.map((e) => e.id));
  const warnings = (Array.isArray(json.warnings) ? json.warnings : []) as Record<string, unknown>[];
  return { ...json, environments: kept, warnings: warnings.filter((w) => ids.has(w.env)) };
}

function human(sub: string, json: Record<string, unknown>): string {
  if (sub === "status" && Array.isArray(json.environments)) {
    const envs = json.environments as Record<string, unknown>[];
    if (envs.length === 0) return "No environments.\n";
    const warnings = (Array.isArray(json.warnings) ? json.warnings : []) as Record<string, unknown>[];
    // The deadline and the warnings are what a person must not miss (as the product's own status line).
    const deadline = (e: Record<string, unknown>): string => {
      const clocks = (e.clocks ?? {}) as Record<string, { deadline?: unknown } | undefined>;
      const life = clocks.lifetime?.deadline;
      const keep = clocks.retention?.deadline;
      return typeof life === "string" ? `stops ${life}` : typeof keep === "string" ? `removed after ${keep}` : "";
    };
    const lines = envs.map((e) => `${[String(e.id), String(e.state), e.url ? String(e.url) : "", deadline(e)].filter((x, i) => i < 2 || x).join("  ")}${e.share ? "  (shared)" : ""}\n`);
    return `${lines.join("")}${warnings.map((w) => `warning: ${String(w.message)}\n`).join("")}`;
  }
  const { contract: _contract, ...rest } = json;
  return `${JSON.stringify(rest, null, 2)}\n`;
}

function accepted(json: Record<string, unknown>): { text: string; hold: string } {
  const env = String(json.env ?? "");
  const cap = (json.capacity ?? {}) as { wouldHold?: unknown };
  const held = Array.isArray(cap.wouldHold) ? cap.wouldHold.map((h) => (typeof h === "string" ? h : typeof h === "object" && h !== null ? String((h as Record<string, unknown>).name ?? (h as Record<string, unknown>).kind ?? JSON.stringify(h)) : String(h))) : [];
  return {
    text: `Starting ${env} (operation ${String(json.op ?? "")}). Follow it with: agent-nexus environment status ${env}\n`,
    hold: held.length > 0 ? `note: this start would have been held by: ${held.join(", ")}\n` : "",
  };
}

function usage(json: boolean, e: unknown): void {
  if (!(e instanceof Usage)) throw e;
  emit(json, { contract: ENVIRONMENT_CONTRACT, error: { reason: "usage", message: e.message } }, `error: ${e.message}\n${USAGE_LINE}\n`, true);
  process.exitCode = USAGE;
}

/** `autosweep [on|off|status]`: whether the Agent Nexus service sweeps environments every five minutes. */
function autosweep(json: boolean, word: string | undefined): void {
  if (word !== undefined && word !== "on" && word !== "off" && word !== "status") return usage(json, new Usage(`autosweep takes on, off or status, not "${word}"`));
  if (word === "on" || word === "off") setAutosweepSetting(word === "on");
  const enabled = readAutosweepSetting();
  const human = enabled
    ? "The Agent Nexus service runs agent-environment sweep every 5 minutes (on). Turn it off: agent-nexus environment autosweep off\n"
    : "The Agent Nexus service does not sweep environments (off); Agent Environment's own supervisor sweeps while one runs. Turn it on: agent-nexus environment autosweep on\n";
  emit(json, { contract: ENVIRONMENT_CONTRACT, autosweep: { enabled, everyMs: AUTOSWEEP_MS } }, human);
}

/** `collisions [--dir <folder>]`: the collision check of the folder's environment; read-only, exit 0 with a finding. */
function collisions(json: boolean, cwd: string): void {
  const r = collisionsForFolder(cwd);
  if (r.kind === "absent") return absent(json);
  if (r.kind === "unavailable") return unavailable(json, r.reason);
  const { kind: _kind, ...data } = r;
  const id = r.environment;
  const human =
    id === null
      ? "No environment has a part in this folder.\n"
      : r.check === "off"
        ? `${id}: the collision check is off for this project (doctor: { collisions: false } in its manifest).\n`
        : r.collisions.length === 0
          ? `${id}: no service name is answered by another Compose project or container.\n`
          : r.collisions.map((c) => `${id}: ${c.alias} on network ${c.network} is answered by ${c.projects.join(", ")}; a client on that network may reach either.\n`).join("");
  emit(json, { contract: ENVIRONMENT_CONTRACT, ...data }, human);
}

export function cmdEnvironment(argv: readonly string[]): void {
  const json = argv.includes("--json");
  let call: { parsed: Parsed; plan: Plan };
  try {
    call = plan(argv);
  } catch (e) {
    return usage(json, e);
  }
  const { parsed, plan: pl } = call;
  const sub = parsed.sub;
  const neutral = os.tmpdir();

  if (sub === "session") {
    const word = parsed.words[0];
    if (word !== undefined && word !== "on" && word !== "off" && word !== "status") return usage(json, new Usage(`session takes on, off or status, not "${word.slice(0, 40)}"`));
    if (word === "on" || word === "off") setSessionEnvironmentSetting(word === "on");
    const enabled = readSessionEnvironmentSetting();
    return emit(
      json,
      { contract: ENVIRONMENT_CONTRACT, session: { enabled, variables: [...SESSION_ENV_KEYS] } },
      enabled
        ? `Sessions Agent Nexus starts get their environment in ${SESSION_ENV_KEYS.join(", ")} (on). Turn it off: agent-nexus environment session off\n`
        : "Sessions Agent Nexus starts get no environment variables (off). Turn it on: agent-nexus environment session on\n",
    );
  }
  if (sub === "autosweep") return autosweep(json, parsed.words[0]);
  if (sub === "collisions") return collisions(json, pl.cwd ?? process.cwd());

  if (sub === "version") {
    const s = environmentStatus();
    if (!s.installed) return emit(json, { contract: ENVIRONMENT_CONTRACT, installed: false, install: ENVIRONMENT_INSTALL }, `Agent Environment is not installed. Install it with: ${ENVIRONMENT_INSTALL}\n`);
    if ("unavailable" in s) return unavailable(json, s.unavailable);
    return emit(json, { contract: ENVIRONMENT_CONTRACT, installed: true, version: s.version }, `Agent Environment ${s.version ?? "(version unknown)"}\n`);
  }

  // A `real` share asks a person's terminal for the environment id; only a terminal gets that question.
  const r = callEnvironment(pl.args, { cwd: pl.cwd ?? neutral, terminal: process.stdin.isTTY === true });
  if (r.kind === "absent") {
    if (sub === "status" && parsed.words.length === 0) return emit(json, { contract: ENVIRONMENT_CONTRACT, installed: false, install: ENVIRONMENT_INSTALL, environments: [], warnings: [] }, `Agent Environment is not installed. Install it with: ${ENVIRONMENT_INSTALL}\n`);
    return absent(json);
  }
  if (r.kind === "unavailable") return unavailable(json, r.reason);
  if (r.exit !== 0) {
    const err = (r.json.error ?? {}) as { message?: unknown };
    emit(json, r.json, `error: agent-environment: ${typeof err.message === "string" ? err.message : `exit ${r.exit}`}\n`, true);
    process.exitCode = r.exit;
    return;
  }
  if ((sub === "up" || sub === "start") && !pl.wait) {
    const a = accepted(r.json);
    emit(json, r.json, a.text);
    if (a.hold) process.stderr.write(a.hold);
    return;
  }
  if (sub === "up" || sub === "start") return wait(json, r.json, pl.cwd ?? neutral);
  const out = sub === "status" && pl.keep ? filtered(r.json, pl.keep) : r.json;
  emit(json, out, human(sub, out));
}

/** up/start --wait: the accepted line, then the progress, then the end state decides the exit code. */
function wait(json: boolean, acceptedJson: Record<string, unknown>, cwd: string): void {
  const env = String(acceptedJson.env ?? "");
  const a = accepted(acceptedJson);
  if (!json) process.stdout.write(a.text);
  if (a.hold) process.stderr.write(a.hold);
  let last = "";
  const op = typeof acceptedJson.op === "string" ? acceptedJson.op : undefined;
  const end = watchOperation(env, { cwd, ...(op ? { op } : {}) }, (reading) => {
    if (json || reading.state === last) return;
    last = reading.state;
    process.stdout.write(`${env}  ${reading.state}${reading.reason ? `  (${reading.reason})` : ""}\n`);
  });
  if (end.kind === "absent") return absent(json);
  if (end.kind === "unavailable") return unavailable(json, end.reason);
  if (end.kind === "error") {
    const err = (end.json.error ?? {}) as { message?: unknown };
    emit(json, end.json, `error: agent-environment: ${typeof err.message === "string" ? err.message : `exit ${end.exit}`}\n`, true);
    process.exitCode = end.exit;
    return;
  }
  if (json) emit(true, end.json, "");
  if (end.kind === "superseded") {
    process.stderr.write(`note: another operation (${end.op}) took ${env} over; how ${op ?? "this start"} ended is not known. Follow it with: agent-nexus environment status ${env}\n`);
    process.exitCode = 1;
    return;
  }
  if (end.kind === "gave-up") {
    process.stderr.write(`note: ${env} is still ${end.state}; the start keeps running. Follow it with: agent-nexus environment status ${env}\n`);
    process.exitCode = 1;
    return;
  }
  // As the product's own up: only ready is a success (degraded means an edge did not answer).
  process.exitCode = end.state === "ready" ? 0 : 1;
}

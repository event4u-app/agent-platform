/**
 * What `agent-nexus mcp config --host <h>` prints (road-to-one-session-behind-
 * every-door 9.1, 9.3): the entry a host's own config takes to start
 * `agent-nexus mcp serve`, with the switches the person chose. Pure text — this
 * module and its command write no file; the person pastes the entry or runs the
 * command themselves.
 */

import { GROUPS, parseDoor, type Group, type Tier } from "./door.js";

export const HOSTS = ["claude", "codex", "cursor", "antigravity", "ssh"] as const;
export type Host = (typeof HOSTS)[number];

/** A private setup offers tiers 0 and 1 (docs/contracts/mcp.md § Tiers). */
export const CONFIG_DEFAULT_TIER: Tier = 1;
export const CONFIG_USAGE = `usage: agent-nexus mcp config --host ${HOSTS.join("|")} [--tier 0-3] [--groups ${GROUPS.join(",")}] [--scope <folder>] [--read-only] [--json]`;

export interface ConfigSwitches {
  tier: Tier;
  groups: Group[];
  readOnly: boolean;
  /** Printed as given: the folder may be on another machine (ssh). */
  scope: string | null;
}

export const SERVER_NAME = "agent-nexus";
const KEY_PLACEHOLDER = "<PUBLIC-KEY>";
const KEY_FILE_PLACEHOLDER = "<path-to-private-key>";
const TARGET_PLACEHOLDER = "<user@host>";

/** The switches from the command's flags; throws a sentence (or the usage line) on anything else. */
export function parseConfigFlags(flags: Record<string, string | boolean | undefined>): { host: Host; switches: ConfigSwitches } {
  const host = flags.host;
  if (typeof host !== "string" || !(HOSTS as readonly string[]).includes(host)) throw new Error(CONFIG_USAGE);
  const door = parseDoor({ tier: flags.tier === undefined ? String(CONFIG_DEFAULT_TIER) : flags.tier, groups: flags.groups, "read-only": flags["read-only"] });
  let scope: string | null = null;
  if (flags.scope !== undefined) {
    if (typeof flags.scope !== "string" || !flags.scope.trim()) throw new Error("--scope takes a folder");
    scope = flags.scope;
  }
  return { host: host as Host, switches: { tier: door.tier, groups: door.groups, readOnly: door.readOnly, scope } };
}

/** The arguments after the program name: `mcp serve --tier N --groups a,b [--scope D] [--read-only]`. */
export function serveArgs(s: ConfigSwitches): string[] {
  return ["mcp", "serve", "--tier", String(s.tier), "--groups", s.groups.join(","), ...(s.scope ? ["--scope", s.scope] : []), ...(s.readOnly ? ["--read-only"] : [])];
}

/** A drive path (`C:\x`, `C:/x`) or a UNC path (`\\server\share`); a POSIX path with a backslash in it is not one. */
const looksWindows = (v: string): boolean => /^[A-Za-z]:[\\/]/.test(v) || v.startsWith("\\\\");

/**
 * One shell word. Bare when plain; a Windows path in double quotes (cmd and PowerShell
 * both read them), a trailing run of backslashes doubled so the closing quote survives
 * native argument parsing; every other value in single quotes, where nothing expands.
 * A Windows path with `%` or `!` (cmd expands them even inside quotes; `!` under delayed expansion) or `"` has no faithful
 * shell form: throws a sentence. The JSON and TOML forms have no shell and stay exact.
 */
export function shellWord(v: string): string {
  if (/^[A-Za-z0-9_\/.:=@+,-]+$/.test(v)) return v;
  if (looksWindows(v)) {
    if (/[%!"]/.test(v)) throw new Error(`the path ${v} contains %, ! or " and cannot be written into a shell command faithfully; use the JSON or TOML entry, or a path without those characters`);
    return `"${v.replace(/\\+$/, (run) => run + run)}"`;
  }
  return `'${v.replaceAll("'", `'\\''`)}'`;
}

const shellJoin = (args: string[]): string => args.map(shellWord).join(" ");

/** A TOML basic string. */
export function tomlString(v: string): string {
  return `"${v.replace(/[\\"\u0000-\u001f\u007f]/g, (c) => ({ "\\": "\\\\", '"': '\\"', "\b": "\\b", "\t": "\\t", "\n": "\\n", "\f": "\\f", "\r": "\\r" })[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`)}"`;
}

const jsonEntry = (command: string, args: string[]): string => JSON.stringify({ mcpServers: { [SERVER_NAME]: { command, args } } }, null, 2);

/** The command inside an `authorized_keys` option: `\` and `"` are escaped. */
const authorizedOption = (v: string): string => v.replaceAll("\\", "\\\\").replaceAll('"', '\\"');

export interface HostConfig {
  host: Host;
  switches: ConfigSwitches;
  /** Each snippet with where it goes. */
  snippets: { label: string; where: string; text: string }[];
  /** The one line naming tier and groups, and that nothing was written. */
  summary: string;
}

export function hostConfig(host: Host, s: ConfigSwitches): HostConfig {
  const args = serveArgs(s);
  const snippets: HostConfig["snippets"] = [];
  /** The terminal command, or null when an argument has no faithful shell form; the entry beside it is printed either way. */
  let noShell: string | null = null;
  const shellOr = (make: () => string): string | null => {
    try {
      return make();
    } catch (e) {
      noShell = (e as Error).message;
      return null;
    }
  };
  if (host === "claude") {
    const command = shellOr(() => `claude mcp add ${SERVER_NAME} -- ${SERVER_NAME} ${shellJoin(args)}`);
    if (command) snippets.push({ label: "command", where: "run in a terminal", text: command });
    snippets.push({ label: "mcpServers entry", where: ".mcp.json in a project, or the mcpServers of ~/.claude.json", text: jsonEntry(SERVER_NAME, args) });
  } else if (host === "codex") {
    snippets.push({ label: "table", where: "~/.codex/config.toml", text: `[mcp_servers.${SERVER_NAME}]\ncommand = ${tomlString(SERVER_NAME)}\nargs = [${args.map(tomlString).join(", ")}]` });
  } else if (host === "cursor") {
    snippets.push({ label: "mcpServers entry", where: ".cursor/mcp.json in a project, or ~/.cursor/mcp.json", text: jsonEntry(SERVER_NAME, args) });
  } else if (host === "antigravity") {
    // Host matrix 2026-12-16 (docs/contracts/mcp.md § Host matrix): Antigravity CLI 1.5.31 loads a workspace
    // plugin's mcp_config.json, names its server `<plugin>_<server>`, and asks before every tool.
    const command = shellOr(() => `agy mcp add ${SERVER_NAME} -- ${SERVER_NAME} ${shellJoin(args)}`);
    if (command) snippets.push({ label: "command", where: `run in a terminal; it adds the server to your own Antigravity config, and agy mcp remove ${SERVER_NAME} takes it out`, text: command });
    snippets.push({
      label: "mcpServers entry",
      where: `.agents/plugins/${SERVER_NAME}/mcp_config.json in a project, for that project only; Antigravity asks before each tool unless an allow rule mcp(${SERVER_NAME}_${SERVER_NAME}/<tool>) says otherwise`,
      text: jsonEntry(SERVER_NAME, args),
    });
    snippets.push({ label: "plugin.json", where: `.agents/plugins/${SERVER_NAME}/plugin.json, beside it`, text: JSON.stringify({ name: SERVER_NAME }) });
  } else {
    const forced = `${SERVER_NAME} ${shellJoin(args)}`;
    snippets.push({
      label: "authorized_keys line",
      where: "~/.ssh/authorized_keys of the user on the machine that runs Agent Nexus; generate a dedicated key for it (ssh-keygen -t ed25519 -f <key> -C agent-nexus-mcp) and paste its public half in place of the placeholder",
      text: `command="${authorizedOption(forced)}",no-pty,no-port-forwarding,no-X11-forwarding,no-agent-forwarding,restrict ssh-ed25519 ${KEY_PLACEHOLDER} agent-nexus-mcp`,
    });
    snippets.push({
      label: "client entry",
      where: "the same shape in Claude's .mcp.json and Cursor's mcp.json; the forced command runs whatever the client asks for, so none is given",
      text: jsonEntry("ssh", ["-i", KEY_FILE_PLACEHOLDER, "-T", TARGET_PLACEHOLDER]),
    });
  }
  const skipped = noShell ? ` No terminal command: ${String(noShell).replace(/; use the JSON or TOML entry, or a path without those characters$/, "")}; use the entry above.` : "";
  const summary = `Tier ${s.tier}, groups ${s.groups.join(", ")}${s.readOnly ? ", read-only" : ""}${s.scope ? `, scope ${s.scope}` : ""}. Agent Nexus wrote nothing to any ${host === "ssh" ? "ssh or host" : "host"} config; the entry is yours to add.${skipped}`;
  return { host, switches: s, snippets, summary };
}

/** The text a terminal shows. */
export function configText(c: HostConfig): string {
  const parts = c.snippets.map((x) => `${x.label} (${x.where}):\n${x.text}`);
  return `${parts.join("\n\n")}\n\n${c.summary}`;
}

export function configJson(c: HostConfig): string {
  return JSON.stringify({ host: c.host, tier: c.switches.tier, groups: c.switches.groups, readOnly: c.switches.readOnly, scope: c.switches.scope, snippets: c.snippets, wrote: [] }, null, 2);
}

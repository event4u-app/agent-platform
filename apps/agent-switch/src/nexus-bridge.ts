/**
 * Agent Switch beside Agent Nexus. Each product runs alone; installed together,
 * Agent Nexus does the switching and is the one writer of the shared state
 * folder, and every `agent-switch` command is passed on to `agent-nexus`
 * unchanged, with its exit code. Agent Nexus looks for this file in an installed
 * Switch package (`dist/nexus-bridge.js`): a Switch without it would run its own
 * background service beside Nexus, so Nexus refuses to set up next to one.
 *
 * Kept here: what concerns this package itself (`version`, `update`,
 * `check-update`), `uninstall` (which would delete the shared folder), `nexus-bridge`
 * (the state of this hand-over), `replace` (run from this product to take over
 * from Nexus: passed on, Nexus would replace this product instead), and
 * `service run`, which steps down instead of starting a second daemon. `AGENT_SWITCH_BRIDGE=off` keeps every command here.
 *
 * Only an installed Switch (a package under `node_modules/@event4u`) hands
 * over. A checkout, such as this repository, where the workspace links
 * `agent-nexus` onto PATH for every test, never does unless
 * `AGENT_SWITCH_BRIDGE=on` asks for it.
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const NEXUS_PACKAGE = "@event4u/agent-nexus";
export const NEXUS_COMMAND = "agent-nexus";

const LOCAL = new Set(["version", "--version", "update", "upgrade", "check-update", "check-updates", "uninstall", "nexus-bridge", "replace"]);

/** Operating-system access, injected so tests never read the real machine. */
export interface BridgeEnv {
  platform: NodeJS.Platform;
  vars: Record<string, string | undefined>;
  /** This module's own file; the package root is the folder above `dist/`. */
  selfFile: string;
  exists(p: string): boolean;
  /** The resolved path, or null when it cannot be resolved. */
  realpath(p: string): string | null;
  /** Parsed JSON, or null when absent or unreadable. */
  readJson(p: string): any;
}

export function machineBridgeEnv(): BridgeEnv {
  return {
    platform: process.platform,
    vars: process.env,
    selfFile: fileURLToPath(import.meta.url),
    exists: (p) => fs.existsSync(p),
    realpath: (p) => {
      try {
        return fs.realpathSync(p);
      } catch {
        return null;
      }
    },
    readJson: (p) => {
      try {
        return JSON.parse(fs.readFileSync(p, "utf8"));
      } catch {
        return null;
      }
    },
  };
}

export function bridgeOff(vars: Record<string, string | undefined>): boolean {
  return vars.AGENT_SWITCH_BRIDGE === "off";
}

/** The entry of an installed Agent Nexus CLI (its `dist/index.js`), or null. */
export function findNexus(e: BridgeEnv): string | null {
  const p = e.platform === "win32" ? path.win32 : path.posix;
  const isNexus = (root: string) => e.readJson(p.join(root, "package.json"))?.name === NEXUS_PACKAGE;
  const self = e.realpath(e.selfFile) ?? e.selfFile;
  const scope = p.dirname(p.dirname(p.dirname(self)));
  const installed = p.basename(scope) === "@event4u" && p.basename(p.dirname(scope)) === "node_modules";
  if (!installed && e.vars.AGENT_SWITCH_BRIDGE !== "on") return null;
  const accept = (entry: string | null): string | null => {
    if (!entry || !e.exists(entry)) return null;
    const real = e.realpath(entry) ?? entry;
    // Never this package itself, whatever a link points at.
    if (p.dirname(p.dirname(real)) === p.dirname(p.dirname(self))) return null;
    return isNexus(p.dirname(p.dirname(real))) ? real : null;
  };

  // Beside this package in the same global node_modules: found also under a
  // background service, whose PATH holds no npm folder.
  if (installed) {
    const hit = accept(p.join(scope, "agent-nexus", "dist", "index.js"));
    if (hit) return hit;
  }
  // The command on PATH: a link to dist/index.js (npm link, another prefix).
  // On Windows npm writes a script shim beside `node_modules` instead.
  for (const dir of (e.vars.PATH ?? e.vars.Path ?? "").split(p.delimiter).filter(Boolean)) {
    const hit =
      e.platform === "win32"
        ? e.exists(p.join(dir, `${NEXUS_COMMAND}.cmd`)) ? accept(p.join(dir, "node_modules", "@event4u", "agent-nexus", "dist", "index.js")) : null
        : accept(e.exists(p.join(dir, NEXUS_COMMAND)) ? e.realpath(p.join(dir, NEXUS_COMMAND)) : null);
    if (hit) return hit;
  }
  return null;
}

/** Whether this command goes to Agent Nexus when one is found. Flags may stand
 *  between `service` and `run` (`service --json run`), as the parser allows. */
export function forwards(argv: string[], vars: Record<string, string | undefined>): boolean {
  if (bridgeOff(vars)) return false;
  const [cmd] = argv;
  if (cmd !== undefined && LOCAL.has(cmd)) return false;
  if (cmd === "service" && argv.slice(1).find((a) => !a.startsWith("-")) === "run") return false;
  return true;
}

/** The Nexus entry this command goes to, or null when it runs here. */
export function bridgeTarget(argv: string[], e: BridgeEnv): string | null {
  return forwards(argv, e.vars) ? findNexus(e) : null;
}

/** Whether Agent Nexus takes this machine's commands: the state `nexus-bridge` reports. */
export function nexusTakesOver(e: BridgeEnv = machineBridgeEnv()): string | null {
  return bridgeOff(e.vars) ? null : findNexus(e);
}

/** Signals a supervisor sends to this process alone; Ctrl-C reaches the whole
 *  terminal group, so Nexus gets SIGINT itself and this process only waits. */
const RELAYED: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];

/** What goes on to Nexus. A wrapped start's own arguments (`dir … -- <args>`) stay here:
 *  Nexus reads every `--flag` as its own, also after `--`, so `codex exec --json` would make
 *  its `dir` print JSON where the shell wrapper reads a path. Pure. */
export function forwardedArgv(argv: string[]): string[] {
  const end = argv[0] === "dir" ? argv.indexOf("--") : -1;
  return end === -1 ? argv : argv.slice(0, end);
}

/** Set on every command passed on, so Nexus knows it was reached through this CLI (and can, when
 *  its `active-cli-repair` setting is on, point the shell wrapper at itself). */
export const VIA_BRIDGE_VAR = "AGENT_NEXUS_VIA_BRIDGE";

/** The environment a forwarded command runs with: the caller's, plus the marker. Pure. */
export function bridgedEnv(vars: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...vars, [VIA_BRIDGE_VAR]: "agent-switch" };
}

/** Run the command in Agent Nexus with this terminal, and exit with its code
 *  or its signal. A signal sent to this process goes on to Nexus. */
export function passOn(entry: string, argv: string[]): Promise<never> {
  return new Promise<never>(() => {
    const child = spawn(process.execPath, [entry, ...forwardedArgv(argv)], { stdio: "inherit", env: bridgedEnv(process.env) });
    const relay = (sig: NodeJS.Signals) => child.kill(sig);
    for (const sig of RELAYED) process.on(sig, relay);
    process.on("SIGINT", () => {});
    child.on("error", (e) => {
      console.error(`agent-switch: could not pass the command on to Agent Nexus (${e.message})`);
      process.exit(1);
    });
    child.on("exit", (code, signal) => {
      for (const sig of RELAYED) process.off(sig, relay);
      if (signal) {
        process.removeAllListeners(signal);
        process.kill(process.pid, signal);
        return;
      }
      process.exit(code ?? 1);
    });
  });
}

/** `agent-switch nexus-bridge [status] [--json]`. */
export function cmdBridge(sub: string | undefined, json: boolean, e: BridgeEnv = machineBridgeEnv()): void {
  if (sub !== undefined && sub !== "status") {
    console.error("usage: agent-switch nexus-bridge [status] [--json]");
    process.exitCode = 1;
    return;
  }
  const nexus = findNexus(e);
  const off = bridgeOff(e.vars);
  const active = !!nexus && !off;
  if (json) {
    console.log(JSON.stringify({ active, nexus, off }));
    return;
  }
  if (active) console.log(`Agent Nexus is installed (${nexus}). It does the switching; every agent-switch command goes to it.`);
  else if (nexus) console.log(`Agent Nexus is installed (${nexus}), but AGENT_SWITCH_BRIDGE=off keeps commands in Agent Switch.`);
  else console.log("Agent Nexus is not installed. Agent Switch works on its own.");
}

/** `uninstall` beside Nexus would delete the folder Nexus keeps its accounts in. */
export const UNINSTALL_BESIDE_NEXUS =
  "Agent Nexus is installed and uses the same state folder, so `agent-switch uninstall` would delete its accounts too. " +
  "To remove only Agent Switch: npm uninstall -g @event4u/agent-switch, and its desktop app. Nothing was changed.";

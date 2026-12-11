/**
 * `<root>/active-cli` names the CLI file the shell wrapper calls on every prompt (`dir --guard`).
 * Left naming Agent Switch's installed CLI while Agent Nexus is installed, Switch's bridge passes
 * each call on, and every prompt starts one extra Node process. With the `active-cli-repair`
 * setting on (default off), a command that arrived through that bridge (Switch sets
 * {@link VIA_BRIDGE_VAR}) points the record at Nexus's own CLI.
 *
 * Narrow on purpose: only a record naming an existing file inside an installed Agent Switch
 * package is rewritten, never by a Nexus that runs from a source checkout, never while another
 * writer changed the record meanwhile. It claims no owner record and leaves the service alone.
 * Silent: the forwarded command's output and exit code are its own. The way out is the setting
 * off, or `agent-nexus activate` / `agent-switch activate`, which set the record on purpose.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { appendActivity } from "./activity.js";
import { SWITCH } from "./other-product.js";
import { readActiveCliRepair } from "./profiles.js";

export const VIA_BRIDGE_VAR = "AGENT_NEXUS_VIA_BRIDGE";
const SWITCH_PACKAGE = SWITCH.npm;

/** Every npm-style install (global, nvm, Windows) lives under a `node_modules`
 *  segment; a build anywhere else is a repo or worktree checkout. */
export function isSourceCheckoutCli(cli: string): boolean {
  return !cli.split(/[\\/]/).includes("node_modules");
}

export interface RepairFs {
  exists(p: string): boolean;
  /** The resolved path, or null when it cannot be resolved. */
  realpath(p: string): string | null;
  /** The file's text, or null when absent or unreadable. */
  read(p: string): string | null;
  writeFile(p: string, data: string): void;
  rename(from: string, to: string): void;
  remove(p: string): void;
}

export function machineRepairFs(): RepairFs {
  return {
    exists: (p) => fs.existsSync(p),
    realpath: (p) => {
      try {
        return fs.realpathSync.native(p);
      } catch {
        return null;
      }
    },
    read: (p) => {
      try {
        return fs.readFileSync(p, "utf8");
      } catch {
        return null;
      }
    },
    writeFile: (p, data) => fs.writeFileSync(p, data, { mode: 0o600 }),
    rename: (from, to) => fs.renameSync(from, to),
    remove: (p) => fs.rmSync(p, { force: true }),
  };
}

export interface RepairDeps {
  root: string;
  /** Nexus's own CLI entry, resolved (`dist/index.js`). */
  selfCli: string;
  /** The `active-cli-repair` setting. */
  enabled(): boolean;
  journal(action: string, reason: string): void;
  fs: RepairFs;
}

export type RepairOutcome = "rewrote" | "off" | "absent" | "not-switch" | "source-checkout" | "changed" | "failed";

/** Whether the file sits in an installed Agent Switch package: the nearest package.json above it
 *  names Agent Switch's package, and its path has a `node_modules` segment. */
function inInstalledSwitch(file: string, f: RepairFs): boolean {
  if (!f.exists(file)) return false;
  const real = f.realpath(file) ?? file;
  if (isSourceCheckoutCli(real)) return false;
  for (let dir = path.dirname(real); dir !== path.dirname(dir); dir = path.dirname(dir)) {
    const text = f.read(path.join(dir, "package.json"));
    if (text === null) continue;
    try {
      return JSON.parse(text)?.name === SWITCH_PACKAGE;
    } catch {
      return false;
    }
  }
  return false;
}

/** What `<root>/active-cli` names, and whether that is an installed Agent Switch CLI. */
export function activeCliRecord(root: string, f: RepairFs = machineRepairFs()): { cli: string | null; switchCli: boolean } {
  const cli = f.read(path.join(root, "active-cli"))?.trim() || null;
  return { cli, switchCli: cli !== null && inInstalledSwitch(cli, f) };
}

export function repairActiveCli(d: RepairDeps): RepairOutcome {
  if (!d.enabled()) return "off";
  const file = path.join(d.root, "active-cli");
  const before = d.fs.read(file);
  const cli = before?.trim() || null;
  if (cli === null) return "absent";
  if (!inInstalledSwitch(cli, d.fs)) return "not-switch";
  if (isSourceCheckoutCli(d.selfCli)) return "source-checkout";
  const tmp = path.join(d.root, `.active-cli.${process.pid}.tmp`);
  try {
    d.fs.writeFile(tmp, `${d.selfCli}\n`);
    // `activate` from either product may have written meanwhile: theirs stands.
    if (d.fs.read(file) !== before) {
      d.fs.remove(tmp);
      return "changed";
    }
    d.fs.rename(tmp, file);
  } catch (e) {
    try {
      d.fs.remove(tmp);
    } catch {
      /* nothing left to clean */
    }
    throw e;
  }
  d.journal("pointed the shell wrapper at Agent Nexus's CLI", `active-cli-repair is on; active-cli named Agent Switch's installed CLI (${cli})`);
  return "rewrote";
}

/** The bridge's entry: nothing at all without the marker (not even the setting is read), and
 *  never an exception — a failure is "failed", for the caller to ignore. */
export function repairFromBridge(vars: Record<string, string | undefined>, deps: () => RepairDeps): RepairOutcome | null {
  if (vars[VIA_BRIDGE_VAR] !== "agent-switch") return null;
  try {
    return repairActiveCli(deps());
  } catch {
    return "failed";
  }
}

/** The real machine: this CLI's own entry, the state setting and the activity log. */
export function machineRepairDeps(root: string): RepairDeps {
  return {
    root,
    selfCli: fs.realpathSync.native(fileURLToPath(new URL("./index.js", import.meta.url))),
    enabled: readActiveCliRepair,
    journal: (action, reason) => void appendActivity({ kind: "settings", target: null, action, reason, ok: true }),
    fs: machineRepairFs(),
  };
}

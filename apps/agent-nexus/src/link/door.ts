/**
 * The MCP door's switches and the cap (road-to-one-session-behind-every-door
 * 7.1, 7.2; docs/contracts/mcp.md § Tiers).
 *
 * The switches are chosen at registration (`mcp serve --tier N --groups a,b
 * --read-only --scope <path>`) and fixed for the server's life. The cap is the
 * person's setting in `<root>/mcp.json`, read on every request, so lowering it
 * acts on a running server without a restart. No MCP tool writes the cap: tier
 * settings are in the never class (OQ-S5) — `agent-nexus mcp cap` is its only
 * writer.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { withFileLockSync } from "../locks.js";
import { ROOT } from "../profiles.js";

export type Tier = 0 | 1 | 2 | 3;
export const GROUPS = ["link", "sessions", "catalog", "act", "clips", "shot"] as const;
export type Group = (typeof GROUPS)[number];

export interface Door {
  tier: Tier;
  groups: Group[];
  readOnly: boolean;
  /** An absolute folder: the read group sees only sessions whose folder is inside it. */
  scope: string | null;
}

/**
 * No switches: what `mcp serve` offered before the switches existed. agent-config's
 * link entry (`mcp serve`, link contract 1) counts as the per-setup choice of
 * tier 2 for `switch_decide` (mcp.md § switch_decide audit, recommendation 2).
 */
export const DEFAULT_DOOR: Door = Object.freeze({ tier: 2, groups: ["link"], readOnly: false, scope: null }) as Door;

const isTier = (n: unknown): n is Tier => n === 0 || n === 1 || n === 2 || n === 3;

/** The door from `mcp serve`'s flags; throws a sentence naming the bad switch. */
export function parseDoor(flags: Record<string, string | boolean | undefined>): Door {
  let tier = DEFAULT_DOOR.tier;
  if (flags.tier !== undefined) {
    const n = typeof flags.tier === "string" && /^\d$/.test(flags.tier) ? Number(flags.tier) : NaN;
    if (!isTier(n)) throw new Error("--tier takes 0, 1, 2 or 3");
    tier = n;
  }
  let groups = [...DEFAULT_DOOR.groups];
  if (flags.groups !== undefined) {
    const names = typeof flags.groups === "string" ? flags.groups.split(",").map((g) => g.trim()).filter(Boolean) : [];
    if (!names.length || names.some((g) => !(GROUPS as readonly string[]).includes(g))) throw new Error(`--groups takes a comma list of ${GROUPS.join(", ")}`);
    groups = GROUPS.filter((g) => names.includes(g));
    // tools/list stays inside its per-server byte budget (docs/contracts/mcp.md § Budgets): link,act is the widest door with act.
    if (groups.includes("act") && groups.length > 2) throw new Error("--groups: act is served beside at most one other group, so the tool list stays inside its budget (docs/contracts/mcp.md § Budgets); register a second server for the rest");
    if (groups.includes("clips") && groups.length > 3) throw new Error("--groups: clips is served beside at most two other groups, so the tool list stays inside its budget (docs/contracts/mcp.md § Budgets); register a second server for the rest");
    if (groups.includes("shot") && groups.length > 3) throw new Error("--groups: shot is served beside at most two other groups, so the tool list stays inside its budget (docs/contracts/mcp.md § Budgets); register a second server for the rest");
  }
  let scope: string | null = null;
  if (flags.scope !== undefined) {
    if (typeof flags.scope !== "string" || !flags.scope) throw new Error("--scope takes a folder");
    try {
      scope = fs.realpathSync.native(path.isAbsolute(flags.scope) ? flags.scope : `${process.cwd()}${path.sep}${flags.scope}`);
      if (!fs.statSync(scope).isDirectory()) throw new Error("not a folder");
    } catch {
      throw new Error(`--scope: ${flags.scope} is not a folder`);
    }
  }
  const door: Door = { tier, groups, readOnly: flags["read-only"] === true, scope };
  resolved.add(door);
  return door;
}

/** Doors whose scope parseDoor already resolved: the handler takes them as they are, so the scope is resolved exactly once. */
const resolved = new WeakSet<Door>();
export const scopeResolved = (door: Door): boolean => door.scope === null || resolved.has(door);

/** The highest tier a call may reach now: the door's tier, 0 when read-only, and the cap. */
export function effectiveTier(door: Door, cap: Tier | null): Tier {
  const t = Math.min(door.tier, door.readOnly ? 0 : 3, cap ?? 3);
  return t as Tier;
}

/** Windows paths compare without case (drive letters and names alike). */
const same = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);

const inside = (scope: string, dir: string): boolean => {
  const rel = path.relative(same(scope), same(dir));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

/**
 * The real path of `p`, every link and junction resolved: of the folder itself,
 * or — when it is gone — of its nearest existing parent with the rest appended,
 * so a missing folder under a link is judged where the link points. `..` is
 * never collapsed by name first: `link/..` is the parent of where the link
 * points, as the file system walks it.
 */
export function canonical(p: string): string {
  const abs = path.isAbsolute(p) ? p : `${process.cwd()}${path.sep}${p}`;
  const rest: string[] = [];
  let at = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest.reverse());
    } catch {
      const up = path.dirname(at);
      if (up === at) return path.resolve(abs);
      rest.push(path.basename(at));
      at = up;
    }
  }
}

/**
 * Whether `cwd` lies inside `scope`; without a scope everything does, without a
 * folder nothing scoped does. `scope` is taken as given — resolved once when it
 * was registered (parseDoor, createMcpHandler, ownFolder) and never again, so a
 * scope folder swapped for a link later does not move it. `cwd` is compared by
 * its real path, never by name first, so a folder that is inside by name but
 * links out is outside.
 */
export function inScope(scope: string | null, cwd: string | null): boolean {
  if (scope === null) return true;
  if (!cwd) return false;
  return inside(scope, canonical(cwd));
}

export const mcpSettingsFile = (root: string = ROOT): string => path.join(root, "mcp.json");

/** The cap: null when no file (no cap); 0 when the file cannot be read as a cap — it fails closed. */
export function readCap(root: string = ROOT): Tier | null {
  let text: string;
  try {
    text = fs.readFileSync(mcpSettingsFile(root), "utf8");
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? null : 0;
  }
  try {
    const o = JSON.parse(text) as { cap?: unknown };
    if (o && typeof o === "object" && o.cap === null) return null;
    return isTier(o?.cap) ? o.cap : 0;
  } catch {
    return 0;
  }
}

/** The person's setting, from the CLI or the app only; null removes the cap. */
export function writeCap(cap: Tier | null, root: string = ROOT): void {
  const file = mcpSettingsFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withFileLockSync(file, () => {
    if (cap === null) {
      fs.rmSync(file, { force: true });
      return;
    }
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ v: 1, cap }) + "\n", { mode: 0o600 });
    fs.renameSync(tmp, file);
  });
}

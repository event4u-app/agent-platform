/**
 * Explorers (road-to-a-crowd-that-asks-before-it-arrives Phase 4, CD12): a
 * swarm started with `--target URL`, whose members look at one area of the
 * owner's own site, each in a role. Never counted as load: a member is an
 * agent with tokens per head, at an agent's pace.
 *
 * 4.2: the target's class is resolved before anything is written or started.
 * Local, and development or staging hosts the project's confirmed
 * `.agent-harness/environments.json` declares, start. Production and unknown
 * are asked on every start: the person types the host back (`--confirm-host`)
 * in their own terminal, never below an agent, a Nexus pane or the app's
 * terminal (crowd-answerer.ts). No setting or flag skips that.
 *
 * 4.1: members per destination across every swarm that has not ended stay at
 * or under the explorer ceiling (council 2026-12-10 on CQ3: 5 for every class,
 * an editable default in `explorers.json`). Checked under the swarm store's lock.
 *
 * 4.4: roles from an editable list, cycled over the members; each member's
 * first message is a preamble naming its role and the area, then the task.
 *
 * The noun is a working name (CQ1 is listed for the owner): every CLI string
 * takes it from {@link EXPLORER_NOUN}.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import { terminalRefusal, type AnswererFacts } from "./crowd-answerer.js";
import { hostKeys } from "./crowd-runs.js";
import { classifyHost, MAX_TARGET_PATH, parseTargetUrl, readEnvironmentFile } from "./crowd-target.js";
import { ROOT, ensureRoot } from "./profiles.js";
import { cleanJson, refuseSecretsIn } from "./store-guard.js";
import type { Swarm } from "./swarms.js";

export const EXPLORER_NOUN = "explorers";
/** CQ3 (council 2026-12-10, one of two seats present): the same number for every target class. */
export const EXPLORER_CEILING_DEFAULT = 5;
/** A swarm has at most 12 members, so the ceiling cannot usefully be higher. */
export const EXPLORER_CEILING_MAX = 12;
export const EXPLORER_ROLES_MAX = 12;
export const EXPLORER_ROLE_CHARS = 60;
export const DEFAULT_ROLES: readonly string[] = Object.freeze(["first-time visitor", "returning visitor", "visitor comparing options"]);
export const EXPLORERS_FILE = path.join(ROOT, "explorers.json");
export const EXPLORERS_SCHEMA = 1;

export type TargetClassName = "local" | "development" | "staging" | "production" | "unknown";
const CLASSES: readonly TargetClassName[] = ["local", "development", "staging", "production", "unknown"];

export interface SwarmTarget {
  origin: string;
  path: string;
  /** `hostname:port`, the port always (crowd-target `hostPort`). */
  host: string;
  class: TargetClassName;
  /** Production or unknown: the person typed the host back for this start. */
  confirmed?: true;
}

export interface ExplorerSettings {
  maxPerHost: number;
  roles: string[];
}

const ROLE = /^[\p{L}\p{N}][\p{L}\p{N} '-]*$/u;

/** One role label, or why not. */
function roleOk(r: string): string | null {
  if (!r) return "a role is empty";
  if ([...r].length > EXPLORER_ROLE_CHARS) return `a role is at most ${EXPLORER_ROLE_CHARS} characters`;
  if (!ROLE.test(r)) return `a role holds letters, digits, spaces, apostrophes and hyphens only: ${JSON.stringify(r).slice(0, 80)}`;
  return null;
}

/** `--roles "a,b"`: trimmed labels, or an error. Pure. */
export function parseRoles(raw: string): string[] {
  const roles = raw.split(",").map((r) => r.trim()).filter((r) => r !== "");
  if (!roles.length) throw new Error("--roles needs at least one role");
  if (roles.length > EXPLORER_ROLES_MAX) throw new Error(`at most ${EXPLORER_ROLES_MAX} roles`);
  for (const r of roles) {
    const why = roleOk(r);
    if (why) throw new Error(why);
  }
  return roles;
}

const ceilingOk = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= EXPLORER_CEILING_MAX;

/** The settings; a missing or broken file, or a broken field, reads as its default. */
export function readExplorerSettings(file: string = EXPLORERS_FILE): ExplorerSettings {
  let raw: any = null;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // Missing or not JSON: defaults.
  }
  const roles = Array.isArray(raw?.roles) ? raw.roles.filter((r: unknown): r is string => typeof r === "string" && roleOk(r) === null).slice(0, EXPLORER_ROLES_MAX) : [];
  return { maxPerHost: ceilingOk(raw?.maxPerHost) ? raw.maxPerHost : EXPLORER_CEILING_DEFAULT, roles: roles.length ? roles : [...DEFAULT_ROLES] };
}

export function writeExplorerSettings(s: ExplorerSettings, file: string = EXPLORERS_FILE): ExplorerSettings {
  if (!ceilingOk(s.maxPerHost)) throw new Error(`--max-per-host is a whole number from 1 to ${EXPLORER_CEILING_MAX}`);
  const roles = parseRoles(s.roles.join(","));
  const clean = { maxPerHost: s.maxPerHost, roles };
  refuseSecretsIn("explorers", clean);
  const doc = cleanJson("explorers", { schema: EXPLORERS_SCHEMA, ...clean });
  if (doc === null) throw new Error("explorers: the credential check is not working, so nothing was saved");
  if (file === EXPLORERS_FILE) ensureRoot();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return clean;
}

/** The way out: the file is removed, the defaults apply again. True when there was one. */
export function resetExplorerSettings(file: string = EXPLORERS_FILE): boolean {
  if (!fs.existsSync(file)) return false;
  fs.rmSync(file, { force: true });
  return true;
}

/** A stored target, read back; anything else is dropped. Pure. */
export function targetOf(v: any): SwarmTarget | undefined {
  if (!v || typeof v !== "object" || typeof v.origin !== "string" || typeof v.path !== "string" || typeof v.host !== "string" || !CLASSES.includes(v.class)) return undefined;
  if (v.origin.length > 300 || v.path.length > MAX_TARGET_PATH || v.host.length > 300) return undefined;
  return { origin: v.origin, path: v.path, host: v.host, class: v.class, ...(v.confirmed === true ? { confirmed: true } : {}) };
}

/** A stored role, read back. Pure. */
export const roleOf = (v: unknown): string | undefined => (typeof v === "string" && roleOk(v) === null ? v : undefined);

/**
 * The target of an explorer start, or why not (4.2). `members` is named in a
 * refusal, so the person sees the size before typing the host back.
 */
export function resolveSwarmTarget(raw: unknown, project: string, o: { members: number; confirmHost?: string; facts: () => AnswererFacts }): { target: SwarmTarget } | { refused: string } {
  const parsed = parseTargetUrl(raw);
  if (!parsed.ok) return { refused: parsed.reason.replace(/--url/g, "--target") };
  const u = parsed.url;
  if (u.path.length > MAX_TARGET_PATH) return { refused: `the target path is longer than ${MAX_TARGET_PATH} characters` };
  const { targetClass } = classifyHost(u.hostname, u.hostPort, readEnvironmentFile(project));
  const cls = targetClass as TargetClassName;
  const target: SwarmTarget = { origin: u.origin, path: u.path, host: u.hostPort, class: cls };
  if (cls !== "production" && cls !== "unknown") return { target };
  const ask = `${u.hostPort} is ${cls}: ${o.members} ${EXPLORER_NOUN} on a production or unknown target are asked on every start. To start them, type the host back yourself in your own terminal: --confirm-host ${u.hostPort}`;
  if (o.confirmHost === undefined) return { refused: ask };
  if (o.confirmHost.trim().toLowerCase() !== u.hostPort) return { refused: `--confirm-host ${JSON.stringify(o.confirmHost).slice(0, 80)} does not match ${u.hostPort}; ${ask}` };
  const why = terminalRefusal(o.facts());
  if (why) return { refused: why };
  return { target: { ...target, confirmed: true } };
}

const LIVE = new Set(["planned", "started", "waiting"]);

/** Members of every swarm that has not ended aimed at the same destination as `host`. Pure. */
export function hostMembers(swarms: readonly Swarm[], host: string): number {
  const keys = new Set(hostKeys(host));
  return swarms.reduce((n, s) => {
    if (s.endedAt || !s.target || !hostKeys(s.target.host).some((k) => keys.has(k))) return n;
    return n + s.members.filter((m) => LIVE.has(m.state)).length;
  }, 0);
}

/** Why adding `adding` members on `host` would pass the ceiling, or null (4.1). Pure. */
export function ceilingRefusal(swarms: readonly Swarm[], host: string, adding: number, max: number): string | null {
  const total = hostMembers(swarms, host) + adding;
  if (total <= max) return null;
  return `this start would have ${total} members on ${host}; the ${EXPLORER_NOUN} ceiling per host is ${max}, so nothing was started (end a running swarm on it, start fewer, or change it: agent-nexus swarm explorers set --max-per-host N)`;
}

/** Roles for `n` members, cycling. Pure. */
export const assignRoles = (n: number, roles: readonly string[]): string[] => Array.from({ length: n }, (_, i) => roles[i % roles.length]!);

/** What a member reads before the task (4.4). Deterministic, so it can be taken off again. Pure. */
export function explorerPreamble(t: SwarmTarget, role: string, members: number): string {
  const lines = [`You are one of ${members} ${EXPLORER_NOUN} of this site. Role: ${role}. Area: ${t.origin}${t.path}. Visit only ${t.host}; no other address.`];
  if (t.class === "production" || t.class === "unknown") lines.push("Read only: do not sign in, submit forms, or create, change or delete anything.");
  return lines.join("\n");
}

/** The task without this member's preamble; text without it comes back as it is. Pure. */
export function stripPreamble(text: string, t: SwarmTarget, role: string, members: number): string {
  const head = `${explorerPreamble(t, role, members)}\n\n`;
  // A transcript may hand the message back with CRLF line endings.
  const lf = text.replace(/\r\n/g, "\n");
  return lf.startsWith(head) ? lf.slice(head.length) : text;
}

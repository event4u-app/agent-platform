/**
 * Whether a multi-repository task gets a task folder
 * (road-to-an-environment-repository-per-project 5.1 + 5.2; ADR-012 § Proposed amendment, option B).
 *
 * Only when task folders are on (`agent-nexus worktree-default task-folders on`; off unless the
 * person turns it on), the reached checkouts are members of one environment repository — read
 * through Agent Environment (`agent-environment project --json`, the bridge in src/environment.ts;
 * Nexus reads no `agent-environment.yml` itself) — and at least two of them point at each other by
 * a sibling-relative path (src/sibling-references.ts). Then the members' trees sit side by side at
 * `<environment repository>/.worktrees/<task>/<member path>` (src/tree-set.ts).
 *
 * Anything else keeps ADR-012 decision 1. While task folders are off the answer is silent and
 * nothing is read; while they are on, a start without a task folder gets one line saying why.
 *
 * Expansion for the build (AI council 2026-12-13, option A, both seats): a start in one member
 * also gets trees of the members its committed build files point at, transitively, so its
 * references resolve. Those trees are for the build only: the session's recorded reach stays
 * what the start asked for (projects roadmap J6), and the start names them.
 */

import { callEnvironment, type EnvironmentReply } from "./environment.js";
import { canonical, pathKey } from "./git-facts.js";
import { memberLinks, type MemberLink } from "./sibling-references.js";
import { gitToplevel, memberPathParts, type RootIdentity } from "./start-choice.js";
import { readTreeDefaults } from "./worktree-default.js";

export interface TaskFolder {
  /** The environment repository's folder; the task folder is `<root>/.worktrees/<name>`. */
  root: string;
  /** The members that get a tree: name, path below the root (forward slashes), checkout folder, and whether the start reaches it (false: for the build only). */
  members: { name: string; path: string; dir: string; reached: boolean }[];
  /** What made it a task folder: the references from member to member. */
  links: MemberLink[];
  /** The device and inode Agent Environment pinned for the root (environment-repository 5.5a); absent when it is not pinned. */
  pin?: RootIdentity;
}

/**
 * A task folder, or none and why (null: nothing to say, as while task folders are off), or `refused`: the start makes
 * no tree at all (the environment repository is not the folder Agent Environment pinned, or its pin is unreadable;
 * environment-repository 5.5a), since a plain tree in the checkout the swapped path reaches is the same substitution.
 */
export type TaskFolderAnswer = { folder: TaskFolder; why?: undefined; refused?: undefined } | { folder: null; why: string | null; refused?: undefined } | { folder: null; why: string; refused: true };

export type TaskFolderResolver = (checkouts: readonly string[]) => TaskFolderAnswer;

export interface TaskFolderDeps {
  on?: () => boolean;
  call?: (args: string[]) => EnvironmentReply;
}

const none = (why: string | null): TaskFolderAnswer => ({ folder: null, why });

function str(v: unknown): string | null {
  return typeof v === "string" && v !== "" ? v : null;
}

/** The pin in `agent-environment project --json` (environment-repository 5.5a): device and inode in digits, else none. */
export function pinOf(v: unknown): RootIdentity | undefined {
  if (v === null || typeof v !== "object") return undefined;
  const { dev, ino } = v as Record<string, unknown>;
  return typeof dev === "string" && /^[0-9]+$/.test(dev) && typeof ino === "string" && /^[0-9]+$/.test(ino) ? { dev, ino } : undefined;
}

/** The task folder for a start whose first checkout is where the session starts. */
export function resolveTaskFolder(checkouts: readonly string[], deps: TaskFolderDeps = {}): TaskFolderAnswer {
  const on = deps.on ?? (() => readTreeDefaults().taskFolders === "on");
  if (checkouts.length < 1 || !on()) return none(null);
  const call = deps.call ?? ((args: string[]) => callEnvironment(args));
  const reply = call(["project", `--dir=${checkouts[0]}`, "--json"]);
  if (reply.kind === "absent") return none("task folders are on, but agent-environment is not installed (npm install -g @event4u/agent-environment)");
  if (reply.kind === "unavailable") return none(`agent-environment could not be read (${reply.reason})`);
  if (reply.exit !== 0) {
    const err = reply.json.error as { message?: unknown; code?: unknown } | undefined;
    if (err?.code === "root-pin-mismatch") return { folder: null, why: `refused: ${str(err.message) ?? "the environment repository is not the folder agent-environment pinned"}`, refused: true };
    return none(str(err?.message) ?? "agent-environment found no environment repository");
  }
  const root = str(reply.json.repository);
  // A pin that is there but unreadable is no reason to act unchecked: absent or null is an unpinned repository, else a digit pair.
  const rawPin = reply.json.pin;
  const pin = pinOf(rawPin);
  if (rawPin !== undefined && rawPin !== null && pin === undefined) return { folder: null, why: `refused: agent-environment gave a pin for ${root ?? "the environment repository"} that is not a device and an inode`, refused: true };
  const listed = Array.isArray(reply.json.members) ? (reply.json.members as Record<string, unknown>[]) : [];
  if (!root) return none("agent-environment named no environment repository");
  const members = listed.flatMap((m) => {
    const name = str(m.name);
    const p = str(m.path);
    const dir = str(m.dir);
    if (!name || !p || !dir || m.state !== "present") return [];
    try {
      memberPathParts(p);
    } catch {
      return [];
    }
    return [{ name, path: p, dir, key: pathKey(canonical(dir)) }];
  });
  const reached: TaskFolder["members"] = [];
  for (const c of checkouts) {
    let top: string;
    try {
      top = pathKey(canonical(gitToplevel(c)));
    } catch {
      continue;
    }
    const m = members.find((x) => x.key === top);
    if (m && !reached.some((r) => r.name === m.name)) reached.push({ name: m.name, path: m.path, dir: m.dir, reached: true });
  }
  if (!reached.length) return none(`none of the reached repositories is a member of ${root}`);
  // Each member's own links once, then those of the members they bring in, until nothing new.
  const links: MemberLink[] = [];
  let frontier: TaskFolder["members"] = reached;
  while (frontier.length) {
    const found = memberLinks(frontier, members);
    links.push(...found);
    const next: TaskFolder["members"] = [];
    for (const l of found) {
      if (reached.some((r) => r.name === l.to) || next.some((r) => r.name === l.to)) continue;
      const m = members.find((x) => x.name === l.to)!;
      next.push({ name: m.name, path: m.path, dir: m.dir, reached: false });
    }
    reached.push(...next);
    frontier = next;
  }
  if (!links.length) return none(`the reached members of ${root} do not point at another member`);
  return { folder: { root, members: reached, links, ...(pin ? { pin } : {}) } };
}

/** The line for the person: where the task folder is, and which member points at which, once per pair. */
export function taskFolderLine(dir: string, links: readonly MemberLink[], buildOnly: readonly string[] = []): string {
  const seen = new Set<string>();
  const pairs = links.filter((l) => {
    const k = `${l.from}\0${l.to}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return `Task folder ${dir}: ${pairs.map((l) => `${l.from} points at ${l.to} (${l.file}: ${l.ref})`).join(", ")}; their trees sit side by side.${buildOnly.length ? ` For the build only, not reached by the session: ${buildOnly.join(", ")}.` : ""}`;
}

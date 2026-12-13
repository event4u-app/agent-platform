/**
 * `agent-nexus worktree-default on|off|status [--cwd DIR] [--all] [--json]` —
 * whether new sessions in a repository get a tree of their own
 * (src/worktree-default.ts; road-to-a-tree-of-its-own-and-one-step-to-ship
 * 2.1, ADR-012 3). `status` also names the live sessions already working in
 * the folder's checkout (2.4), which the start dialog shows.
 *
 * `agent-nexus worktree-default task-folders [on|off] [--json]` — whether a
 * multi-repository task whose members point at each other gets its trees side
 * by side below the environment repository (src/task-folder.ts; environment
 * repository 5.2). Off unless turned on; off is the way back.
 */

import * as path from "node:path";

import { die, ROOT } from "../profiles.js";
import { windowOfSession } from "../host/codex-window.js";
import { TmuxHost } from "../host/tmux-host.js";
import { readTreeDefaults, repoKey, setTaskFolders, setTreeDefault, treeDefaultFor } from "../worktree-default.js";
import { sharedCheckout } from "./diff.js";
import { sessionsWithGit } from "./pr.js";

const USAGE = "usage: agent-nexus worktree-default on|off|status [--cwd DIR] [--all] [--json] | task-folders [on|off] [--json]";

/** A live session in the same checkout: its key, its title, and whether Agent Nexus hosts it (then it can be joined). */
export interface SharedSession {
  key: string;
  title: string | null;
  hosted: boolean;
}

/** The live sessions working in the checkout `cwd` is in (src/commands/diff.ts `sharedCheckout`, as the Review page reads it). */
export function sessionsSharing(cwd: string): SharedSession[] {
  let rows: ReturnType<typeof sessionsWithGit> = [];
  try {
    rows = sessionsWithGit(20);
  } catch {
    return [];
  }
  const keys = sharedCheckout(cwd, rows.map((x) => ({ key: x.key, toplevel: x.git?.toplevel ?? null, live: x.row.live })));
  if (!keys.length) return [];
  const windows = TmuxHost.available() ? new TmuxHost(ROOT).list() : [];
  const hosted = new Set(windows.filter((s) => s.alive).map((s) => s.key));
  // A hosted Codex window is keyed by the host's id, its rollout by Codex's thread id.
  return keys.map((key) => ({ key, title: rows.find((r) => r.key === key)?.row.summary ?? null, hosted: hosted.has(key) || hosted.has(windowOfSession(key, windows) ?? "") }));
}

/** One line for a start in a checkout another live session works in (G7): it names them and offers a tree; it never refuses. */
export function sharedLine(shared: readonly SharedSession[]): string | null {
  if (!shared.length) return null;
  const names = shared.map((s) => (s.title ? `${s.key} (${s.title})` : s.key)).join(", ");
  const join = shared.find((s) => s.hosted);
  return `Also working in this checkout: ${names}. A tree of its own keeps them apart: start with --worktree.${join ? ` Or join it: agent-nexus host attach ${join.key}` : ""}`;
}

function cmdTaskFolders(positional: string[], flags: Record<string, string | boolean>): void {
  const value = positional[1];
  if (positional.length > 2 || (value !== undefined && value !== "on" && value !== "off")) die(USAGE);
  if (flags.all !== undefined || flags.cwd !== undefined) die("task-folders is one value for every start; it takes no --all or --cwd");
  const v = value === undefined ? readTreeDefaults().taskFolders : setTaskFolders(value).taskFolders;
  if (flags.json) return void console.log(JSON.stringify(value === undefined ? { taskFolders: v } : { ok: true, taskFolders: v }));
  if (value === undefined) return void console.log(`Task folders: ${v}.`);
  console.log(
    v === "on"
      ? "Task folders: on. A multi-repository task whose members point at each other gets its trees side by side below their environment repository (<repository>/.worktrees/<task>/<member path>). Off: agent-nexus worktree-default task-folders off"
      : "Task folders: off. Every tree goes to each repository's own .worktrees, as before.",
  );
}

export function cmdWorktreeDefault(positional: string[], flags: Record<string, string | boolean>): void {
  const sub = positional[0] ?? "status";
  if (sub === "task-folders") return cmdTaskFolders(positional, flags);
  if (sub !== "on" && sub !== "off" && sub !== "status") die(USAGE);
  const all = flags.all === true;
  if (all && typeof flags.cwd === "string") die("--all is every repository; it takes no --cwd");
  if (all && sub === "status") die("status reads one folder's value: --cwd DIR");
  const cwd = path.resolve(typeof flags.cwd === "string" ? flags.cwd : process.cwd());
  if (sub !== "status") {
    if (all) {
      setTreeDefault(sub, { all: true });
      if (flags.json) return void console.log(JSON.stringify({ ok: true, all: true, on: sub === "on" }));
      return void console.log(sub === "on" ? "New sessions get a tree of their own in every repository. Off for one: agent-nexus worktree-default off --cwd DIR" : "New sessions start in the folder itself again, in every repository.");
    }
    const repo = repoKey(cwd);
    if (!repo) die(`not a git repository: ${cwd}`);
    setTreeDefault(sub, { repo });
    if (flags.json) return void console.log(JSON.stringify({ ok: true, repo, on: sub === "on" }));
    return void console.log(sub === "on" ? `New sessions in ${repo} get a tree of their own.` : `New sessions in ${repo} start in the folder itself, as before.`);
  }
  const d = readTreeDefaults();
  const v = treeDefaultFor(cwd);
  const shared = v.git ? sessionsSharing(cwd) : [];
  if (flags.json) return void console.log(JSON.stringify({ ...v, install: d.install, installBy: d.installBy, offer: d.offer, taskFolders: d.taskFolders, shared }));
  if (!v.git) return void console.log(`${cwd} is not in a git repository: a session there starts in the folder.`);
  console.log(`New sessions: ${v.on ? "on" : "off"} for ${v.repo} (${v.source === "repo" ? "this repository's own setting" : `the default for every repository, set ${d.installBy === "person" ? "by you" : `at the first start (${d.installBy.replace("-", " ")})`}`}).`);
  console.log(`Task folders: ${d.taskFolders}.`);
  const line = sharedLine(shared);
  if (line) console.log(line);
}

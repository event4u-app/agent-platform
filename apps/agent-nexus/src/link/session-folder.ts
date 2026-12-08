/**
 * The folder the switch tools and the executor judge a session by under
 * `mcp serve --scope` (docs/contracts/mcp.md § --scope).
 */

import * as path from "node:path";

import { resolveSession } from "../commands/library.js";
import { eventFile, lastHookCwd, readEvents } from "../hooks.js";
import { ROOT } from "../profiles.js";
import { codexSessionMeta, readSessionHeader } from "../sessions.js";
import { canonical } from "./door.js";

type Resolved = NonNullable<ReturnType<typeof resolveSession>>;

/** Every folder a move of `s` reads: where its transcript started (the handoff brief's) and where its host last recorded it. Null: the start is unknown. */
function foldersOf(s: Resolved): string[] | null {
  const [provider, account, id] = s.key.split("/");
  // A Codex rollout carries its folder in `session_meta.payload.cwd`, a Claude transcript on its lines.
  const start = (provider === "codex" ? (codexSessionMeta(s.files.transcript)?.cwd ?? null) : null) ?? readSessionHeader(s.files.transcript).cwd;
  if (!start) return null;
  const latest = provider === "claude" ? lastHookCwd(readEvents(eventFile(ROOT, provider, account)), id) : null;
  return latest ? [start, latest] : [start];
}

/** Windows paths compare without case. */
const same = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);

/** The deepest folder holding all of `folders` (real paths), or null when they share none (another drive). */
export function commonFolder(folders: readonly string[]): string | null {
  if (!folders.length) return null;
  const split = (p: string) => {
    const root = path.parse(p).root;
    return { root, parts: p.slice(root.length).split(path.sep).filter(Boolean) };
  };
  const all = folders.map((f) => split(canonical(f)));
  const head = all[0];
  if (all.some((x) => same(x.root) !== same(head.root))) return null;
  let n = head.parts.length;
  for (const x of all) {
    let i = 0;
    while (i < n && i < x.parts.length && same(x.parts[i]) === same(head.parts[i])) i++;
    n = i;
  }
  return path.join(head.root, ...head.parts.slice(0, n));
}

/**
 * The folder to judge exactly the session named by: the deepest folder holding
 * every folder a move of it uses — its start and latest recorded folder, and
 * those of its conversation's newest part when a /clear followed it (a lookup by
 * its id lands there). Inside the scope only when all of them are. Null when the
 * session or any start folder is unknown.
 */
export function switchSessionFolder(session: string): string | null {
  const exact = resolveSession(session, { part: true });
  if (!exact || exact.key !== session) return null;
  const own = foldersOf(exact);
  if (!own) return null;
  const tip = resolveSession(session);
  if (!tip) return null;
  const more = tip.key === exact.key ? [] : foldersOf(tip);
  if (!more) return null;
  return commonFolder([...own, ...more]);
}

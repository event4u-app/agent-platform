/**
 * The checkouts a session reaches (road-to-projects-that-know-their-repositories J9, 4.2, 4.4). A session with
 * one checkout has none of this: `checkoutsOf` is null and every Git surface looks as it did. With two or more,
 * or a folder that holds repositories without being one, each surface gets one section per checkout, and
 * every key, ref and selection carries the checkout, so `src/a.ts` in two repositories never collides.
 */
import type { SessionRow } from "../transforms.js";

export interface Checkout {
  /** The checkout's toplevel: what `--repo` takes and every ref carries. */
  toplevel: string;
  /** The repository's name, as the CLI names it. */
  name: string;
  /** The checkout the session started in; none for a session started in a parent folder. */
  start: boolean;
  branch: string | null;
  /** False when git could not read the checkout (`git: null`). */
  read: boolean;
  worktree: boolean;
  /** Files changed; null when not read. */
  changed: number | null;
  ahead: number | null;
  behind: number | null;
}

const SEP = "\u0000";

/** A session's key with one of its checkouts: the Changes cache and refresh key of that checkout. Pure. */
export const checkoutKey = (sessionKey: string, toplevel: string): string => `${sessionKey}${SEP}${toplevel}`;

/** The session and, for a checkout key, its checkout. Pure. */
export function splitCheckoutKey(k: string): { key: string; repo?: string } {
  const i = k.indexOf(SEP);
  return i < 0 ? { key: k } : { key: k.slice(0, i), repo: k.slice(i + 1) };
}

/** A file in one checkout: the id its row, its React key and its selection use. Pure. */
export const fileRef = (toplevel: string, path: string): string => `${toplevel}${SEP}${path}`;

/** The row's checkouts, the start one first, then by name; null for a single-checkout session.
 *  `changedOf` gives a checkout's count once its Changes list was read, so the sections and the lists agree. Pure. */
export function checkoutsOf(r: Pick<SessionRow, "repositories">, changedOf?: (toplevel: string) => number | undefined): Checkout[] | null {
  const repos = r.repositories;
  if (!repos || repos.length === 0) return null;
  return repos
    .map((x): Checkout => {
      const g = x.git;
      return {
        toplevel: x.toplevel,
        name: x.name,
        start: x.start,
        branch: g?.branch ?? null,
        read: !!g,
        worktree: !!g?.worktree,
        changed: changedOf?.(x.toplevel) ?? g?.changed ?? null,
        ahead: g?.ahead ?? null,
        behind: g?.behind ?? null,
      };
    })
    .sort((a, b) => Number(b.start) - Number(a.start) || a.name.localeCompare(b.name));
}

/** The reached checkouts other than the start one that have changes: the bar's "+N". Pure. */
export function othersChanged(cs: readonly Checkout[]): number {
  return cs.filter((c) => !c.start && (c.changed ?? 0) > 0).length;
}

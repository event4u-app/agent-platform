/**
 * The attention queue (spec §5.1, §7.4; road-to-agent-switch-v3-central Phase 1):
 * one ordered list of everything that waits for the user, derived from live
 * state every time it is read. Because it is derived, an answer given anywhere —
 * the terminal, the app, the tray — clears the item everywhere on the next read.
 *
 * Kept on disk (`<root>/attention.json`, 0600) is only what the user decided and
 * what already happened: "Later" (snoozed until the item changes), the items
 * that left the queue (the 2.11 activity history), and when the queue was last
 * looked at (for the "while you were away" digest).
 */

import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import type { AuthEnding } from "./auth-status.js";
import { cleanJson } from "./store-guard.js";

/** `order`: a run's result departs from what the owner ordered (road-to-one-harness-under-every-product 5.8). */
/** `shot`: an MCP caller asks the person for a screenshot in its own chat (docs/contracts/mcp.md § Asking for a screenshot). */
export const KINDS = ["approval", "question", "order", "limit", "ci", "signin", "proposal", "shot", "pace", "update"] as const;
export type Kind = (typeof KINDS)[number];

const VERB: Record<Kind, string> = { approval: "Allow", question: "Reply", order: "Review", limit: "Decide", ci: "Fix", signin: "Sign in", proposal: "Decide", shot: "Open chat", pace: "Decide", update: "Update" };

export interface Candidate {
  kind: Kind;
  /** What it is about: a session key, an account, a tool. */
  subject: string;
  /** Who, for the row: a session title or an account name. */
  who: string;
  /** What, a short verb phrase: "wants to run a command", "94% of 5h". */
  what: string;
  /** One line of detail, e.g. the command waiting for approval. */
  detail?: string;
  /** Since when it waits (ISO). */
  since: string;
  /** Changes when the item changes, so a snoozed item comes back. */
  version: string;
  /** Overrides the kind's verb, e.g. "Focus terminal" where AS cannot answer (D-approve). */
  verb?: string;
  /** The session an item about something else (a PR) acts on: a fix is sent there, never elsewhere. */
  session?: string;
  /** A "ci" item's own kind: failing checks (by name) or a merge conflict — they ask for different fixes. */
  ci?: { state: "failing" | "conflict"; checks: string[] };
  /** A "signin" item from the login state: why it waits (auth-status's typed ending, or `expiring`). */
  ending?: AuthEnding | "expiring";
  /** Where a "proposal" item came from (road-to-one-session-behind-every-door 7.5): an MCP door. */
  origin?: "mcp";
  /** The caller's `clientInfo.name`, as it named itself: chosen by the client, never proof of who it is. */
  client?: string;
  /** The proposal a "proposal" item answers (`needs accept|decline <id>`) and what it proposes: a start's
   *  folder and account (null: the default), a message's session, and the caller's whole text. */
  proposal?: { id: string; kind: "start"; cwd: string; account: string | null; text: string } | { id: string; kind: "message"; session: string; text: string };
  /** The screenshot ask a "shot" item answers (`needs shot <id> answered|dismiss`) and the caller's reason, one plain line. */
  shot?: { id: string; reason: string };
  /** The "remote-refused" item's facts (voice roadmap 6.2): how many, the last refusal's code and door, for the window to word. */
  refused?: { count: number; code: string; door: string };
}

export interface Item extends Candidate {
  id: string;
  verb: string;
}

export interface HistoryEntry {
  id: string;
  kind: Kind;
  who: string;
  what: string;
  doneAt: string;
  /** The session it was about, so the app can show one session's own history; absent: not about a session. */
  session?: string;
}

export interface AttentionState {
  /** id → the version that was snoozed. */
  snoozed: Record<string, string>;
  /** The queue as last read, so a vanished item becomes history. */
  last: Record<string, { kind: Kind; who: string; what: string; session?: string }>;
  history: HistoryEntry[];
  lastSeenAt: string | null;
  /** Start of an absence whose digest nobody has acknowledged yet: the digest
   *  stays on every read until `needs seen`, so a background poll never
   *  consumes it. Absent in files written before it existed. */
  awaySince?: string | null;
}

export const HISTORY_CAP = 200;
/** Away at least this long → one "while you were away" row. */
export const AWAY_MS = 2 * 3600_000;

export const itemId = (kind: Kind, subject: string) => crypto.createHash("sha256").update(`${kind}\0${subject}`).digest("hex").slice(0, 12);

/** The session an item is about: the one it names, or — approvals, questions and CI — its subject. Pure. */
export function sessionOf(i: Pick<Candidate, "kind" | "subject" | "session">): string | undefined {
  return i.session ?? (i.kind === "approval" || i.kind === "question" || i.kind === "ci" ? i.subject : undefined);
}

/** Order and shape the candidates, leaving out what is snoozed at its current version. Pure. */
export function buildQueue(candidates: readonly Candidate[], state: AttentionState): Item[] {
  return candidates
    .map((c) => ({ ...c, id: itemId(c.kind, c.subject), verb: c.verb ?? VERB[c.kind] }))
    .filter((i) => state.snoozed[i.id] !== i.version)
    .sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.since.localeCompare(b.since) || a.id.localeCompare(b.id));
}

/**
 * Fold one read of the queue into the stored state: items that left the queue
 * become history, snoozes of items that are gone or changed are dropped, and
 * the read is remembered. Pure.
 */
export function afterRead(state: AttentionState, items: readonly Item[], allIds: ReadonlySet<string>, now: string): AttentionState {
  const history = [...state.history];
  for (const [id, prev] of Object.entries(state.last)) {
    if (!allIds.has(id)) history.push({ id, kind: prev.kind, who: prev.who, what: prev.what, doneAt: now, ...(prev.session ? { session: prev.session } : {}) });
  }
  const snoozed: Record<string, string> = {};
  for (const [id, v] of Object.entries(state.snoozed)) if (allIds.has(id)) snoozed[id] = v;
  return {
    snoozed,
    last: Object.fromEntries(items.map((i) => [i.id, { kind: i.kind, who: i.who, what: i.what, ...(sessionOf(i) ? { session: sessionOf(i) } : {}) }])),
    history: history.slice(-HISTORY_CAP),
    lastSeenAt: now,
  };
}

/** The digest was looked at: it goes, and the next one starts from now. Pure. */
export function seen(state: AttentionState, now: string): AttentionState {
  return { ...state, awaySince: null, lastSeenAt: now };
}

/** "Later": hide an item until it changes. */
export function snooze(state: AttentionState, item: Pick<Item, "id" | "version">): AttentionState {
  return { ...state, snoozed: { ...state.snoozed, [item.id]: item.version } };
}

export interface Digest {
  since: string;
  finishedTurns: number;
  stoppedOnError: number;
  resolved: number;
  mergedPrs: number;
  ciBreaks: number;
}

/** One digest row after a long absence, never several. Pure. */
export function digest(state: AttentionState, now: string, events: readonly { event: string; at: string }[], prs: readonly { lifecycle: string; ci: string; updatedAt: string }[] = []): Digest | null {
  const longGap = !!state.lastSeenAt && Date.parse(now) - Date.parse(state.lastSeenAt) >= AWAY_MS;
  const since = state.awaySince ?? (longGap ? state.lastSeenAt : null);
  if (!since) return null;
  const after = (at: string) => at > since;
  const d: Digest = {
    since,
    finishedTurns: events.filter((e) => e.event === "Stop" && after(e.at)).length,
    stoppedOnError: events.filter((e) => e.event === "StopFailure" && after(e.at)).length,
    resolved: state.history.filter((h) => after(h.doneAt)).length,
    mergedPrs: prs.filter((p) => p.lifecycle === "MERGED" && after(p.updatedAt)).length,
    ciBreaks: prs.filter((p) => p.lifecycle === "OPEN" && p.ci === "FAILURE" && after(p.updatedAt)).length,
  };
  return d.finishedTurns + d.stoppedOnError + d.resolved + d.mergedPrs + d.ciBreaks > 0 ? d : null;
}

export const emptyState = (): AttentionState => ({ snoozed: {}, last: {}, history: [], lastSeenAt: null, awaySince: null });

export function attentionFile(root: string): string {
  return path.join(root, "attention.json");
}

export function readAttention(file: string): AttentionState {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8"));
    return { ...emptyState(), ...o };
  } catch {
    return emptyState();
  }
}

/** Session titles in the queue history pass the store guard; while it does not work, nothing is written (held) and this returns false. */
export function writeAttention(file: string, next: AttentionState): boolean {
  const state = cleanJson("attention", next);
  if (state === null) return false;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
  return true;
}

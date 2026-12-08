/**
 * The Agent Nexus event model v1: one shape for a session's timeline, whatever
 * agent produced it (road-to-agent-switch-v3-client Phase 1). Claude transcripts,
 * Claude stream-json and Codex app-server items all map onto it; the chat view
 * renders only these events.
 *
 * Nothing is dropped: a line or item the mapper does not know becomes an
 * `unknown` event carrying its kind.
 */

import type { OwnerCard, TurnInput } from "../approvals.js";
import type { CarryMark } from "../vendor/agent-core/index.js";

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  /** Unified-diff lines, each starting with " ", "+" or "-". */
  lines: string[];
}

/**
 * How far an "always" answer reaches (road-to-parts-that-say-what-they-can-do
 * 3.1), narrowest first: the running session, this project for this person,
 * this project's shared settings, every project of this person.
 */
export const REACHES = ["session", "project", "shared-project", "user"] as const;
export type Reach = (typeof REACHES)[number];

/** One question of an AskUserQuestion call; `multiSelect`: several options may be picked. */
export interface Question {
  question: string;
  options: string[];
  multiSelect?: boolean;
}

/** `part`: the conversation part an event came from — set by `timeline` on every event of a read across
 *  clears (window roadmap R3), so a pin or an image names its source part; absent on a one-part read. */
export type AsEvent = { part?: string } & (
  /** A user prompt starts a turn. `input`: how it arrived when the owner did not type it (8.4); absent: typed. */
  | { t: "turn"; id: string; at: string | null; input?: TurnInput }
  | { t: "message"; id: string; role: "user" | "assistant"; text: string; images: number }
  /** Live only: text arriving for message `id` before it is complete. */
  | { t: "message.delta"; id: string; text: string }
  | { t: "thinking"; id: string }
  | { t: "tool.started"; id: string; name: string; summary: string; input: Record<string, unknown>; parentToolId: string | null }
  | { t: "tool.finished"; id: string; ok: boolean; summary: string }
  | { t: "diff"; toolId: string; path: string; added: number; removed: number; hunks: DiffHunk[] }
  | { t: "plan"; id: string; text: string }
  /** `rule`: what "Always allow" adds, in words, from the agent's own suggestion; absent when it offers none. */
  /** `reach`: how far that "always" reaches, from the same source as `rule`; absent when it cannot be read, and then no "always" is offered (3.1, 3.2). */
  /** `card`: the harness's owner card (harness roadmap 4.1, 4.6); absent where classifying failed or the request comes from a transcript. */
  | { t: "approval.requested"; id: string; tool: string; summary: string; input: Record<string, unknown>; rule?: string; reach?: Reach; card?: OwnerCard }
  /** Live only: the card of an open request changed (its loss was computed after it was shown). */
  | { t: "approval.card"; id: string; card: OwnerCard }
  | { t: "approval.resolved"; id: string; decision: "allow" | "deny" }
  /** `toolId`: the tool call a live request answers, so the question shows once. */
  | { t: "question.requested"; id: string; toolId?: string; questions: Question[] }
  /** `answers: null`: skipped rather than answered. */
  | { t: "question.resolved"; id: string; answers: Record<string, string> | null }
  | { t: "subagent.started"; id: string; type: string; description: string }
  /** `agentId` links the row to the subagent's hook record (its worktree). */
  | { t: "subagent.finished"; id: string; ok: boolean; agentId?: string }
  | { t: "limits"; status: string; resetsAt: string | null }
  | { t: "turn.end"; ok: boolean; durationMs: number | null; costUsd: number | null }
  /** The tokens one assistant message used, as the API reported them (once per message id). */
  | { t: "usage"; id: string; input: number; output: number; cacheRead: number; cacheWrite: number }
  | { t: "error"; message: string }
  /** A line the agent's program adds itself in the user role (a background task finished, the
   *  conversation was compacted): drawn as a small system row, never as a prompt. */
  | { t: "notice"; id: string; kind: "task" | "compacted"; text: string }
  /** A conversation across clears (window roadmap C3), written by the timeline reader, never stored:
   *  `cleared` stands between two parts (`carry`: what the clear carried, from its edge); `part-missing`
   *  stands in place of a part whose transcript is gone. */
  | { t: "notice"; id: string; kind: "cleared"; text: string; carry?: CarryMark }
  | { t: "notice"; id: string; kind: "part-missing"; text: string }
  | { t: "unknown"; kind: string }
);

export type AsEventType = AsEvent["t"];

/** Count added and removed lines of unified hunks. Pure. */
export function countHunks(hunks: readonly DiffHunk[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const h of hunks) for (const l of h.lines) l.startsWith("+") ? added++ : l.startsWith("-") && removed++;
  return { added, removed };
}

/** A unified diff text (`@@ -a,b +c,d @@` headers) → hunks. Pure. */
export function parseUnifiedDiff(text: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let cur: DiffHunk | null = null;
  for (const line of text.split("\n")) {
    const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (m) {
      cur = { oldStart: Number(m[1]), newStart: Number(m[2]), lines: [] };
      hunks.push(cur);
    } else if (cur && (line.startsWith(" ") || line.startsWith("+") || line.startsWith("-")) && !line.startsWith("+++") && !line.startsWith("---")) cur.lines.push(line);
  }
  return hunks;
}

const short = (s: string, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const str = (v: unknown) => (typeof v === "string" ? v : "");

/** One line saying what a tool call does, for the collapsed tool card. Pure. */
export function toolSummary(name: string, input: Record<string, unknown>): string {
  switch (name) {
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return str(input.file_path) || str(input.notebook_path);
    case "Bash":
      return short(str(input.command));
    case "Glob":
    case "Grep":
      return short(`${str(input.pattern)}${input.path ? ` in ${str(input.path)}` : ""}`);
    case "WebFetch":
      return short(str(input.url));
    case "WebSearch":
      return short(str(input.query));
    case "Agent":
    case "Task":
      return short(`${str(input.subagent_type) || "agent"} · ${str(input.description)}`);
    default: {
      const first = Object.values(input).find((v) => typeof v === "string");
      return short(typeof first === "string" ? first : "");
    }
  }
}

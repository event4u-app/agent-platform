/** AS events (the CLI's `timeline --json` / `bridge` output) → the rows the chat
 *  view draws (spec §10.8). Pure, so a whole session can be folded in a test. */

import type { OwnerCard, Reach } from "./owner-card.js";
import type { CarryMark } from "../transforms.js";

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}

export interface Question {
  question: string;
  options: string[];
  multiSelect?: boolean;
}

/** Mirrors `src/timeline/events.ts` (the CLI owns the model; the GUI reads it). */
export type AsEvent =
  | { t: "turn"; id: string; at: string | null; input?: { mode: "typed" | "voice" | "remote" | "mcp"; seen: boolean } }
  /** `part`: the conversation part (session key) the message came from, on a multi-part chain read. */
  | { t: "message"; id: string; role: "user" | "assistant"; text: string; images: number; part?: string }
  | { t: "message.delta"; id: string; text: string }
  | { t: "thinking"; id: string }
  | { t: "tool.started"; id: string; name: string; summary: string; input: Record<string, unknown>; parentToolId: string | null }
  | { t: "tool.finished"; id: string; ok: boolean; summary: string }
  | { t: "diff"; toolId: string; path: string; added: number; removed: number; hunks: DiffHunk[] }
  | { t: "plan"; id: string; text: string }
  /** `reach`: how far "always" reaches (3.1); absent: it cannot be read, so no "always" is offered (3.2). */
  | { t: "approval.requested"; id: string; tool: string; summary: string; input: Record<string, unknown>; rule?: string; reach?: Reach; card?: OwnerCard }
  | { t: "approval.card"; id: string; card: OwnerCard }
  | { t: "approval.resolved"; id: string; decision: "allow" | "deny" }
  | { t: "question.requested"; id: string; toolId?: string; questions: Question[] }
  | { t: "question.resolved"; id: string; answers: Record<string, string> | null }
  | { t: "subagent.started"; id: string; type: string; description: string }
  | { t: "subagent.finished"; id: string; ok: boolean; agentId?: string }
  | { t: "limits"; status: string; resetsAt: string | null }
  | { t: "turn.end"; ok: boolean; durationMs: number | null; costUsd: number | null }
  /** The tokens one assistant message used (once per message id). */
  | { t: "usage"; id: string; input: number; output: number; cacheRead: number; cacheWrite: number }
  | { t: "error"; message: string }
  | { t: "notice"; id: string; kind: "task" | "compacted"; text: string }
  /** A /clear: the agent has nothing above this line. `carry`: what went over (absent: nothing recorded). The text is worded by the GUI. */
  | { t: "notice"; id: string; kind: "cleared"; text: string; carry?: CarryMark }
  /** An earlier part of the conversation is gone from disk. */
  | { t: "notice"; id: string; kind: "part-missing"; text: string }
  | { t: "unknown"; kind: string };

export interface FileDiff {
  path: string;
  added: number;
  removed: number;
  hunks: DiffHunk[];
}

export type ChatRow =
  /** `via`: the text did not come from this window's keyboard (the turn's `input`; session contract, input provenance). */
  | { k: "user"; id: string; text: string; images: number; via?: "voice" | "remote" | "mcp"; part?: string }
  | { k: "assistant"; id: string; text: string; live: boolean; part?: string }
  | { k: "tool"; id: string; name: string; summary: string; state: "running" | "ok" | "failed"; result: string | null; diffs: FileDiff[] }
  | { k: "subagent"; id: string; type: string; description: string; state: "running" | "ok" | "failed"; agentId: string | null }
  /** `card`: the harness's owner card (4.6); absent where the request came without one. */
  | { k: "approval"; id: string; tool: string; summary: string; rule: string | null; reach?: Reach; resolved: "allow" | "deny" | null; card?: OwnerCard }
  /** `resolved`: null while open; `answers: null` when it was skipped or declined. */
  | { k: "question"; id: string; questions: Question[]; resolved: { answers: Record<string, string> | null } | null }
  | { k: "plan"; id: string; text: string }
  | { k: "error"; id: string; message: string }
  /** A line the agent's program adds itself (a background task finished, the conversation was compacted). */
  | { k: "notice"; id: string; kind: "task" | "compacted"; text: string }
  | { k: "notice"; id: string; kind: "cleared"; text: string; carry?: CarryMark }
  | { k: "notice"; id: string; kind: "part-missing"; text: string };

export interface Folded {
  rows: ChatRow[];
  /** The last turn has not ended in these events. A transcript never records a
   *  turn's end, so for history this is only true when the caller knows the
   *  session is live (a bridge reports `turn.end`). */
  running: boolean;
  /** Lines the view does not draw (bookkeeping, unknown kinds), by kind. */
  hidden: Record<string, number>;
  limits: { status: string; resetsAt: string | null } | null;
  lastTurn: { ok: boolean; durationMs: number | null; costUsd: number | null } | null;
}

const SUBAGENT = new Set(["Agent", "Task"]);
/** Tools drawn as their own card, not as a tool row. */
const OWN_CARD = new Set(["AskUserQuestion"]);

/** Fold events in order into rows. Pure. */
export function fold(events: readonly AsEvent[]): Folded {
  const rows: ChatRow[] = [];
  const at = new Map<string, number>();
  const hidden: Record<string, number> = {};
  let live: number | null = null;
  let running = false;
  let limits: Folded["limits"] = null;
  let lastTurn: Folded["lastTurn"] = null;
  let n = 0;
  let via: "voice" | "remote" | "mcp" | null = null;
  const push = (r: ChatRow) => {
    at.set(`${r.k}:${r.id}`, rows.length);
    rows.push(r);
  };
  const get = <K extends ChatRow["k"]>(k: K, id: string) => {
    const i = at.get(`${k}:${id}`);
    return i === undefined ? undefined : (rows[i] as Extract<ChatRow, { k: K }>);
  };
  for (const e of events) {
    switch (e.t) {
      case "turn":
        running = true;
        live = null;
        via = e.input && e.input.mode !== "typed" ? e.input.mode : null;
        break;
      case "message":
        if (e.role === "user") {
          push({ k: "user", id: e.id, text: e.text, images: e.images, ...(via ? { via } : {}), ...(e.part ? { part: e.part } : {}) });
          via = null;
        }
        else if (live !== null) {
          // The complete message replaces what streamed in for it.
          const r = rows[live] as Extract<ChatRow, { k: "assistant" }>;
          rows[live] = { ...r, text: e.text, live: false, ...(e.part ? { part: e.part } : {}) };
          live = null;
        } else push({ k: "assistant", id: e.id, text: e.text, live: false, ...(e.part ? { part: e.part } : {}) });
        break;
      case "message.delta":
        if (live !== null && rows[live].id === e.id) {
          const r = rows[live] as Extract<ChatRow, { k: "assistant" }>;
          rows[live] = { ...r, text: r.text + e.text };
        } else {
          push({ k: "assistant", id: e.id, text: e.text, live: true });
          live = rows.length - 1;
        }
        break;
      case "tool.started":
        live = null;
        if (SUBAGENT.has(e.name) || OWN_CARD.has(e.name)) break; // drawn as its subagent row / its question card
        push({ k: "tool", id: e.id, name: e.name, summary: e.summary, state: "running", result: null, diffs: [] });
        break;
      case "tool.finished": {
        const r = get("tool", e.id);
        if (r) rows[at.get(`tool:${e.id}`)!] = { ...r, state: e.ok ? "ok" : "failed", result: e.summary || null };
        break;
      }
      case "diff": {
        const r = get("tool", e.toolId);
        if (r) rows[at.get(`tool:${e.toolId}`)!] = { ...r, diffs: [...r.diffs, { path: e.path, added: e.added, removed: e.removed, hunks: e.hunks }] };
        break;
      }
      case "subagent.started":
        push({ k: "subagent", id: e.id, type: e.type, description: e.description, state: "running", agentId: null });
        break;
      case "subagent.finished": {
        const r = get("subagent", e.id);
        if (r) rows[at.get(`subagent:${e.id}`)!] = { ...r, state: e.ok ? "ok" : "failed", agentId: e.agentId ?? r.agentId };
        break;
      }
      case "approval.requested":
        push({ k: "approval", id: e.id, tool: e.tool, summary: e.summary, rule: e.rule ?? null, ...(e.reach ? { reach: e.reach } : {}), resolved: null, ...(e.card ? { card: e.card } : {}) });
        break;
      case "approval.card": {
        const r = get("approval", e.id);
        if (r) rows[at.get(`approval:${e.id}`)!] = { ...r, card: e.card };
        break;
      }
      case "approval.resolved": {
        const r = get("approval", e.id);
        if (r) rows[at.get(`approval:${e.id}`)!] = { ...r, resolved: e.decision };
        break;
      }
      case "question.requested": {
        // Live, the tool call shows the question first and the control request asks it again:
        // one card, under the request's id, which is the one the bridge answers.
        const i = e.toolId === undefined ? undefined : at.get(`question:${e.toolId}`);
        if (i === undefined) push({ k: "question", id: e.id, questions: e.questions, resolved: null });
        else {
          rows[i] = { ...(rows[i] as Extract<ChatRow, { k: "question" }>), id: e.id, questions: e.questions };
          at.set(`question:${e.id}`, i);
        }
        break;
      }
      case "question.resolved": {
        const i = at.get(`question:${e.id}`);
        if (i !== undefined) rows[i] = { ...(rows[i] as Extract<ChatRow, { k: "question" }>), resolved: { answers: e.answers } };
        break;
      }
      case "plan":
        push({ k: "plan", id: e.id, text: e.text });
        break;
      case "error":
        push({ k: "error", id: `e${n++}`, message: e.message });
        break;
      case "notice":
        live = null;
        push(e.kind === "cleared" ? { k: "notice", id: e.id, kind: "cleared", text: e.text, ...(e.carry ? { carry: e.carry } : {}) } : { k: "notice", id: e.id, kind: e.kind, text: e.text });
        break;
      case "turn.end":
        running = false;
        live = null;
        lastTurn = { ok: e.ok, durationMs: e.durationMs, costUsd: e.costUsd };
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if ((r.k === "tool" || r.k === "subagent") && r.state === "running") rows[i] = { ...r, state: e.ok ? "ok" : "failed" };
          if (r.k === "assistant" && r.live) rows[i] = { ...r, live: false };
        }
        break;
      case "limits":
        limits = { status: e.status, resetsAt: e.resetsAt };
        break;
      case "thinking":
        break;
      case "unknown":
        hidden[e.kind] = (hidden[e.kind] ?? 0) + 1;
        break;
    }
  }
  return { rows, running, hidden, limits, lastTurn };
}

/** The open approvals, newest last. Pure. */
export const openApprovals = (rows: readonly ChatRow[]) => rows.filter((r): r is Extract<ChatRow, { k: "approval" }> => r.k === "approval" && r.resolved === null);

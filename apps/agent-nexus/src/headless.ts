/**
 * Headless turns (road-to-one-session-behind-every-door Phase 4, S-D4, S-D8):
 * one turn of `claude -p --output-format stream-json --verbose` or
 * `codex exec --json` read into the session contract's lines
 * (docs/contracts/session.md) and one result whose shape is the same for both
 * tools. Pure: the command in src/commands/headless.ts feeds it the tool's lines.
 *
 * Approvals cannot be asked without a window: Claude denies every tool that
 * needs one and lists them in its result (`permission_denials`); they are
 * reported here as `approval.requested` + `approval.resolved` deny, and the run
 * ends `denied`. `codex exec` asks for none (its approval policy is never).
 */

import { createHash } from "node:crypto";

import type { TurnInput } from "./approvals.js";
import type { SessionEvent, SessionLine } from "./contract/session-line.js";
import { fromClaudeLine, claudeState } from "./timeline/claude.js";
import { fromCodexItem } from "./timeline/codex.js";
import { toolSummary, type AsEvent } from "./timeline/events.js";

export type PrintFormat = "text" | "json" | "stream-json";
export const PRINT_FORMATS: readonly PrintFormat[] = ["text", "json", "stream-json"];
export type PrintStatus = "done" | "failed" | "denied" | "refused";
export type PrintCode = "approval_denied" | "agent_failed" | "guard" | "duplicate_start" | "held_elsewhere" | "not_found" | null;

/** Exit codes of `run -p` (session.md § Headless): 86 is the single-load guard's refusal code, reused for every refusal before a start. */
export const PRINT_EXIT: Readonly<Record<PrintStatus, number>> = { done: 0, failed: 1, denied: 4, refused: 86 };
export const printExit = (s: PrintStatus): number => PRINT_EXIT[s];

/** The one result object of `--output-format json`; every field is always there, the same for Claude and Codex. */
export interface PrintResult {
  v: 1;
  op: "print";
  provider: "claude" | "codex";
  account: string | null;
  /** `provider/account/sessionId`; null when nothing named a session. */
  key: string | null;
  status: PrintStatus;
  /** The final answer; null when the turn gave none. */
  answer: string | null;
  /** Approvals the run denied because nobody could be asked. */
  denied: { tool: string; summary: string }[];
  reason: string | null;
  code: PrintCode;
  durationMs: number | null;
  costUsd: number | null;
  /** The turn's label (`remote`, or `mcp` when an MCP server started the run); null when refused before a turn. */
  input: TurnInput | null;
}

export function refusedResult(provider: PrintResult["provider"], account: string | null, key: string | null, code: Exclude<PrintCode, null | "approval_denied" | "agent_failed">, reason: string): PrintResult {
  return { v: 1, op: "print", provider, account, key, status: "refused", answer: null, denied: [], reason, code, durationMs: null, costUsd: null, input: null };
}

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const ev = (event: SessionEvent): SessionLine => ({ v: 1, event });

/** One headless turn: what to write first, per tool line, last, and the result. */
export interface HeadlessTurn {
  start(prompt?: string): SessionLine[];
  line(raw: unknown): SessionLine[];
  end(code: number | null): SessionLine[];
  result(code: number | null): PrintResult;
}

/** The prompt as the turn's first events: the tool does not echo it. Outside input, as `send` labels it: the CLI cannot show a person typed it; `mcp` when an MCP caller started the run (8.3). */
const REMOTE: TurnInput = { mode: "remote", seen: false };

function promptLines(prompt: string | undefined, input: TurnInput = REMOTE): SessionLine[] {
  if (prompt === undefined) return [];
  return [ev({ t: "turn", id: "prompt", at: new Date().toISOString(), input }), ev({ t: "message", id: "prompt", role: "user", text: prompt, images: 0 })];
}

function finish(provider: PrintResult["provider"], account: string, key: string, code: number | null, input: TurnInput, s: { answer: string | null; error: string | null; ended: boolean; ok: boolean; denied: PrintResult["denied"]; durationMs: number | null; costUsd: number | null }): PrintResult {
  const failed = code !== 0 || !s.ended || !s.ok;
  const status: PrintStatus = failed ? "failed" : s.denied.length > 0 ? "denied" : "done";
  const reason = status === "failed" ? s.error ?? (code === 0 ? "the turn ended without a result" : `${provider} exited with ${code ?? "a signal"}`) : status === "denied" ? `denied without a window to ask in: ${s.denied.map((d) => d.tool).join(", ")}` : null;
  return { v: 1, op: "print", provider, account, key, status, answer: s.answer, denied: s.denied, reason, code: status === "failed" ? "agent_failed" : status === "denied" ? "approval_denied" : null, durationMs: s.durationMs, costUsd: s.costUsd, input };
}

/** `claude -p --output-format stream-json --verbose`, started with `--session-id` or `--resume` `sessionId`. */
export function claudeTurn(o: { account: string; sessionId: string; resumed?: boolean; input?: TurnInput }): HeadlessTurn {
  const st = claudeState();
  let sessionId = o.sessionId;
  const key = () => `claude/${o.account}/${sessionId}`;
  const s = { answer: null as string | null, error: null as string | null, ended: false, ok: false, denied: [] as PrintResult["denied"], durationMs: null as number | null, costUsd: null as number | null };
  let named = false;
  return {
    start: (prompt) => [{ v: 1, bridge: "ready", key: key(), mode: "default" }, ...promptLines(prompt, o.input)],
    line(raw) {
      const e = obj(raw);
      const out: SessionLine[] = [];
      if (e.type === "system" && e.subtype === "init" && !named) {
        named = true;
        if (str(e.session_id)) sessionId = str(e.session_id);
        if (!o.resumed) out.push({ v: 1, bridge: "session", key: key(), model: str(e.model) || null, mode: str(e.permissionMode) || "default", commands: [] });
      }
      let events: AsEvent[] = fromClaudeLine(raw, st);
      if (e.type === "assistant") {
        const text = (Array.isArray(obj(e.message).content) ? (obj(e.message).content as unknown[]) : []).map(obj).filter((b) => b.type === "text").map((b) => str(b.text)).join("\n");
        if (text) s.answer = text;
      }
      if (e.type === "result") {
        s.ended = true;
        s.ok = e.is_error !== true && str(e.subtype) === "success";
        if (s.ok && typeof e.result === "string") s.answer = e.result;
        if (!s.ok) s.error = str(e.result) || str(e.subtype) || "the turn failed";
        s.durationMs = num(e.duration_ms);
        s.costUsd = num(e.total_cost_usd);
        const denials = (Array.isArray(e.permission_denials) ? e.permission_denials : []).map(obj);
        const asked: AsEvent[] = [];
        for (const d of denials) {
          const tool = str(d.tool_name) || "tool";
          const input = obj(d.tool_input);
          const summary = toolSummary(tool, input);
          s.denied.push({ tool, summary });
          const id = str(d.tool_use_id) || `denied-${s.denied.length}`;
          asked.push({ t: "approval.requested", id, tool, summary, input }, { t: "approval.resolved", id, decision: "deny" });
        }
        events = [...asked, ...events];
      }
      return [...out, ...events.map((x) => ev(x as SessionEvent))];
    },
    end: (code) => [{ v: 1, bridge: "exit", code }],
    result: (code) => finish("claude", o.account, key(), code, o.input ?? REMOTE, s),
  };
}

/** `codex exec --json` item → the app-server item shape the timeline mapper reads. */
function appItem(i: Json): Json {
  const status = (v: unknown) => (v === "in_progress" ? "inProgress" : str(v) || "completed");
  switch (str(i.type)) {
    case "agent_message":
      return { id: i.id, type: "agentMessage", text: i.text };
    case "reasoning":
      return { id: i.id, type: "reasoning" };
    case "command_execution":
      return { id: i.id, type: "commandExecution", command: i.command, aggregatedOutput: i.aggregated_output, exitCode: i.exit_code ?? undefined, status: status(i.status) };
    case "file_change":
      return { id: i.id, type: "fileChange", changes: (Array.isArray(i.changes) ? i.changes : []).map((c) => ({ path: str(obj(c).path), diff: "" })), status: status(i.status) };
    case "mcp_tool_call":
      return { id: i.id, type: "mcpToolCall", server: i.server, tool: i.tool, arguments: i.arguments, error: i.error, status: status(i.status) };
    case "web_search":
      return { id: i.id, type: "webSearch", query: i.query };
    case "todo_list":
      return { id: i.id, type: "plan", text: (Array.isArray(i.items) ? i.items : []).map((t) => `${obj(t).completed ? "[x]" : "[ ]"} ${str(obj(t).text)}`).join("\n") };
    default:
      return i;
  }
}

/** `codex exec --json [resume <thread>]`; a new thread is named by its `thread.started`. */
export function codexTurn(o: { account: string; threadId?: string; input?: TurnInput }): HeadlessTurn {
  let thread = o.threadId ?? "new";
  const key = () => `codex/${o.account}/${thread}`;
  const s = { answer: null as string | null, error: null as string | null, ended: false, ok: false, denied: [] as PrintResult["denied"], durationMs: null as number | null, costUsd: null as number | null };
  let t0 = Date.now();
  let turns = 0;
  return {
    start: (prompt) => {
      t0 = Date.now();
      return [{ v: 1, bridge: "ready", key: key(), mode: "default" }, ...promptLines(prompt, o.input)];
    },
    line(raw) {
      const e = obj(raw);
      switch (str(e.type)) {
        case "thread.started": {
          if (o.threadId !== undefined || !str(e.thread_id)) return [];
          thread = str(e.thread_id);
          return [{ v: 1, bridge: "session", key: key(), model: null, mode: null, commands: [] }];
        }
        case "turn.started":
          turns++;
          return [];
        case "item.completed": {
          const item = obj(e.item);
          if (item.type === "error") return [ev({ t: "error", message: str(item.message) })];
          if (item.type === "agent_message" && typeof item.text === "string") s.answer = item.text;
          return fromCodexItem(appItem(item)).map((x) => ev(x as SessionEvent));
        }
        case "turn.completed": {
          s.ended = true;
          s.ok = true;
          s.durationMs = Date.now() - t0;
          const u = obj(e.usage);
          return [ev({ t: "usage", id: `turn-${turns}`, input: num(u.input_tokens) ?? 0, output: num(u.output_tokens) ?? 0, cacheRead: num(u.cached_input_tokens) ?? 0, cacheWrite: num(u.cache_write_input_tokens) ?? 0 }), ev({ t: "turn.end", ok: true, durationMs: s.durationMs, costUsd: null })];
        }
        case "turn.failed": {
          s.ended = true;
          s.ok = false;
          s.error = str(obj(e.error).message) || "the turn failed";
          s.durationMs = Date.now() - t0;
          return [ev({ t: "error", message: s.error }), ev({ t: "turn.end", ok: false, durationMs: s.durationMs, costUsd: null })];
        }
        case "error":
          s.error = str(e.message) || "codex reported an error";
          return [ev({ t: "error", message: s.error })];
        case "item.started":
        case "item.updated":
          return [];
        default:
          return [ev({ t: "unknown", kind: `codex-exec:${str(e.type) || "line"}` })];
      }
    },
    end: (code) => [{ v: 1, bridge: "exit", code }],
    result: (code) => finish("codex", o.account, key(), code, o.input ?? REMOTE, s),
  };
}

/** Read by `run -p`: its turn's label. Only `mcp` is honoured (an MCP server started the run, 8.3). */
export const TURN_INPUT_ENV = "AGENT_NEXUS_TURN_INPUT";

/** How long a key keeps answering with its first start. */
export const START_KEY_WINDOW_MS = 24 * 3600_000;

/** The store under the state folder: the key's hash, the session it started, when. Never the key, never prompt text. */
export interface StartRecord {
  v: 1;
  /** `reg`: an MCP start's registration (a hash of the server's tier, scope and folder); a replay under another one is not answered. */
  starts: { hash: string; key: string | null; status: "accepted" | "started" | "failed"; at: string; reg?: string }[];
}

export const emptyStarts = (): StartRecord => ({ v: 1, starts: [] });

export function keyHash(k: string): string {
  return createHash("sha256").update(`agent-nexus start key\u0000${k}`).digest("hex");
}

/** The first start of this key inside the window, or null. */
export function findStart(rec: StartRecord, hash: string, now: number, windowMs = START_KEY_WINDOW_MS): StartRecord["starts"][number] | null {
  return rec.starts.find((x) => x.hash === hash && now - Date.parse(x.at) < windowMs) ?? null;
}

/** The record without the starts outside the window. */
export function pruneStarts(rec: StartRecord, now: number, windowMs = START_KEY_WINDOW_MS): StartRecord {
  return { v: 1, starts: rec.starts.filter((x) => now - Date.parse(x.at) < windowMs) };
}

/** A parsed store, or an empty one for anything that is not this shape. */
export function readStarts(text: string | null): StartRecord {
  if (!text) return emptyStarts();
  try {
    const o = JSON.parse(text) as Partial<StartRecord>;
    if (o.v !== 1 || !Array.isArray(o.starts)) return emptyStarts();
    return { v: 1, starts: o.starts.filter((x) => x && typeof x.hash === "string" && typeof x.at === "string") };
  } catch {
    return emptyStarts();
  }
}

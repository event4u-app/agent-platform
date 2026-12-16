/**
 * Claude → AS events (ADR-010). One mapper serves the transcript on disk (the
 * read-only timeline) and the live stream-json output of the bridge: both carry
 * the same `user` / `assistant` lines; the stream adds partial deltas, approval
 * requests over the control protocol and a `result` per turn.
 *
 * Local and read-only: nothing here writes a transcript or any host file.
 */

import * as fs from "node:fs";

import { REACHES, countHunks, toolSummary, type AsEvent, type DiffHunk, type Question, type Reach } from "./events.js";

/** The newest Claude Code version a recorded fixture covers (tests/fixtures/timeline). */
export const NEWEST_FIXTURE_VERSION = "2.1.316";

/** What the mapper remembers between lines: tool names by id, the open message. */
export interface ClaudeState {
  tools: Map<string, string>;
  /** Live: the message id `message_start` announced, for its deltas. */
  liveMessage: string | null;
  version: string | null;
  /** A subagent's own transcript: every line is its sidechain, and that is its conversation. */
  sidechain?: boolean;
  /** Message ids whose usage was told: the transcript repeats it on every content block's line. */
  usage?: Set<string>;
  /** Live: a `compact_boundary` came; the synthetic user line after it is the summary, not a prompt. */
  compacted?: boolean;
}

export const claudeState = (): ClaudeState => ({ tools: new Map(), liveMessage: null, version: null });

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const SUBAGENT_TOOLS = new Set(["Agent", "Task"]);

/** `structuredPatch` of an Edit / Write result → hunks. */
function patchHunks(patch: unknown): DiffHunk[] {
  return arr(patch).map((h) => {
    const o = obj(h);
    return { oldStart: Number(o.oldStart) || 0, newStart: Number(o.newStart) || 0, lines: arr(o.lines).filter((l): l is string => typeof l === "string") };
  });
}

/** The text of a tool result, flattened. */
function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  return arr(content)
    .map((b) => str(obj(b).text))
    .filter(Boolean)
    .join("\n");
}

function firstLine(s: string, n = 120): string {
  const l = s.trim().split("\n")[0] ?? "";
  return l.length > n ? `${l.slice(0, n - 1)}…` : l;
}

/** AskUserQuestion input → questions. */
function questionsOf(input: Json): Question[] {
  return arr(input.questions).map((q) => {
    const o = obj(q);
    return { question: str(o.question), options: arr(o.options).map((x) => str(obj(x).label) || str(x)), ...(o.multiSelect === true ? { multiSelect: true } : {}) };
  });
}

/** Claude's suggestion destinations: the words of the sentence and the typed reach, from one table (3.1). */
const TARGETS: Record<string, { words: string; reach: Reach }> = {
  session: { words: "for this session", reach: "session" },
  cliArg: { words: "for this session", reach: "session" },
  localSettings: { words: "in this project", reach: "project" },
  projectSettings: { words: "in this project's shared settings", reach: "shared-project" },
  userSettings: { words: "for all your projects", reach: "user" },
};
/** The suggestion types the sentence knows how to say; any other is a shape this mapper does not know. */
const KNOWN_TYPES = new Set(["addRules", "replaceRules", "setMode", "addDirectories"]);
const MODE_WORDS: Record<string, string> = { acceptEdits: "accept edits", plan: "stay in plan mode", default: "ask before edits" };

/** Claude's `permission_suggestions` → what "Always allow" adds, in words; null when it suggests nothing. Pure. */
export function suggestionRule(suggestions: unknown): string | null {
  const parts = arr(suggestions).map((x) => {
    const s = obj(x);
    const where = TARGETS[str(s.destination)]?.words ?? "";
    const tail = where ? ` ${where}` : "";
    if (s.type === "addRules" || s.type === "replaceRules") {
      const rules = arr(s.rules).map((r) => (str(obj(r).ruleContent) ? `${str(obj(r).toolName)}(${str(obj(r).ruleContent)})` : str(obj(r).toolName))).filter(Boolean);
      return rules.length ? `${str(s.behavior) === "deny" ? "deny" : "allow"} ${rules.join(", ")}${tail}` : "";
    }
    if (s.type === "setMode") return `${MODE_WORDS[str(s.mode)] ?? `switch to ${str(s.mode)} mode`}${tail}`;
    if (s.type === "addDirectories") {
      const dirs = arr(s.directories).map(str).filter(Boolean);
      return dirs.length ? `allow access to ${dirs.join(", ")}${tail}` : "";
    }
    return "";
  });
  const said = parts.filter(Boolean);
  if (said.length) return said.join("; ");
  // Suggested, but in a shape this mapper does not know: still the rule that is applied, unnamed.
  return parts.length ? "the rule Claude suggests" : null;
}

/**
 * Claude's `permission_suggestions` → the widest reach they would add, from the
 * same table as {@link suggestionRule}; null when none is suggested, or when any
 * suggestion has a target or a shape this mapper does not know (then no
 * "always" is offered: 3.2). Pure.
 */
export function claudeReach(suggestions: unknown): Reach | null {
  const list = arr(suggestions);
  if (!list.length) return null;
  let widest = -1;
  for (const x of list) {
    const s = obj(x);
    const target = TARGETS[str(s.destination)];
    if (!target || !KNOWN_TYPES.has(str(s.type))) return null;
    widest = Math.max(widest, REACHES.indexOf(target.reach));
  }
  return REACHES[widest] ?? null;
}

/** User-role lines Claude writes itself: slash-command output, the interrupt note. Not prompts. */
export function notAPrompt(text: string): string | null {
  const t = text.trim();
  if (/^<(local-command-stdout|local-command-stderr|command-name|command-message|command-args)>/.test(t)) return "local-command";
  if (/^\[Request interrupted by user/.test(t)) return "interrupted";
  return null;
}

const tag = (text: string, name: string): string => (new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1] ?? "").trim();

/** A user-role line Claude Code adds itself, by its own marks (not by its text): a background task's
 *  notification or the compaction summary. A prompt sent through the SDK (`promptSource: "sdk"`) is
 *  the user's own. Null for a real prompt. Pure. */
export function injectedNotice(e: Json, text: string): { kind: "task" | "compacted"; text: string } | null {
  if (e.isCompactSummary === true || e.isVisibleInTranscriptOnly === true) return { kind: "compacted", text: "Conversation compacted here" };
  if (str(obj(e.origin).kind) === "task-notification" || str(e.promptSource) === "system") {
    const status = tag(text, "status");
    return { kind: "task", text: tag(text, "summary") || `Background task ${status || "finished"}` };
  }
  return null;
}

function userLine(e: Json, st: ClaudeState): AsEvent[] {
  const msg = obj(e.message);
  const out: AsEvent[] = [];
  const id = str(e.uuid) || str(msg.id) || `u${st.tools.size}`;
  // The live stream marks the summary only as synthetic (the transcript says `isCompactSummary`).
  const afterBoundary = st.compacted === true;
  st.compacted = false;
  if (afterBoundary && e.isSynthetic === true) return [{ t: "notice", id, kind: "compacted", text: "Conversation compacted here" }];
  const hasResult = arr(msg.content).some((b) => obj(b).type === "tool_result");
  const injected = hasResult ? null : injectedNotice(e, typeof msg.content === "string" ? msg.content : arr(msg.content).map(obj).filter((b) => b.type === "text").map((b) => str(b.text)).join("\n"));
  // The agent answers a notification in a turn of its own; a compaction starts none.
  if (injected) return [...(injected.kind === "task" ? [{ t: "turn" as const, id, at: str(e.timestamp) || null }] : []), { t: "notice", id, ...injected }];
  const textOf = typeof msg.content === "string" ? msg.content : arr(msg.content).map(obj).filter((b) => b.type === "text").map((b) => str(b.text)).join("\n");
  const own = textOf ? notAPrompt(textOf) : null;
  if (own && (typeof msg.content === "string" || !arr(msg.content).some((b) => obj(b).type === "tool_result"))) return [{ t: "unknown", kind: own }];
  if (typeof msg.content === "string") {
    out.push({ t: "turn", id, at: str(e.timestamp) || null }, { t: "message", id, role: "user", text: msg.content, images: 0 });
    return out;
  }
  const blocks = arr(msg.content).map(obj);
  const text = blocks.filter((b) => b.type === "text").map((b) => str(b.text)).join("\n");
  const images = blocks.filter((b) => b.type === "image").length;
  if (text || images) out.push({ t: "turn", id, at: str(e.timestamp) || null }, { t: "message", id, role: "user", text, images });
  // The transcript calls it toolUseResult, the stream tool_use_result.
  const tur = obj(e.toolUseResult ?? e.tool_use_result);
  for (const b of blocks.filter((x) => x.type === "tool_result")) {
    const toolId = str(b.tool_use_id);
    const name = st.tools.get(toolId) ?? "";
    const ok = b.is_error !== true;
    const body = resultText(b.content);
    let summary = firstLine(str(tur.stdout) || body);
    const hunks = patchHunks(tur.structuredPatch);
    if (hunks.length) {
      const { added, removed } = countHunks(hunks);
      summary = `+${added} −${removed}`;
      out.push({ t: "diff", toolId, path: str(tur.filePath), added, removed, hunks });
    } else if (name === "Write" && typeof tur.content === "string") {
      const lines = tur.content.replace(/\n$/, "").split("\n").map((l) => `+${l}`);
      out.push({ t: "diff", toolId, path: str(tur.filePath), added: lines.length, removed: 0, hunks: [{ oldStart: 0, newStart: 1, lines }] });
      summary = `+${lines.length}`;
    }
    out.push({ t: "tool.finished", id: toolId, ok, summary });
    if (name === "AskUserQuestion") {
      const answers = Object.fromEntries(Object.entries(obj(tur.answers)).filter((kv): kv is [string, string] => typeof kv[1] === "string"));
      out.push({ t: "question.resolved", id: toolId, answers: ok ? answers : null });
    }
    if (SUBAGENT_TOOLS.has(name)) out.push({ t: "subagent.finished", id: toolId, ok: ok && str(tur.status) !== "failed", ...(str(tur.agentId) ? { agentId: str(tur.agentId) } : {}) });
  }
  return out;
}

function assistantLine(e: Json, st: ClaudeState): AsEvent[] {
  const msg = obj(e.message);
  const out: AsEvent[] = [];
  const mid = str(msg.id) || str(e.uuid);
  arr(msg.content)
    .map(obj)
    .forEach((b, i) => {
      if (b.type === "text") out.push({ t: "message", id: `${mid}:${i}:${str(e.uuid)}`, role: "assistant", text: str(b.text), images: 0 });
      else if (b.type === "thinking" || b.type === "redacted_thinking") out.push({ t: "thinking", id: `${mid}:${i}` });
      else if (b.type === "tool_use") {
        const id = str(b.id);
        const name = str(b.name);
        const input = obj(b.input);
        st.tools.set(id, name);
        out.push({ t: "tool.started", id, name, summary: toolSummary(name, input), input, parentToolId: str(e.parent_tool_use_id) || null });
        if (SUBAGENT_TOOLS.has(name)) out.push({ t: "subagent.started", id, type: str(input.subagent_type) || "general-purpose", description: str(input.description) });
        if (name === "AskUserQuestion") out.push({ t: "question.requested", id, questions: questionsOf(input) });
        if (name === "ExitPlanMode") out.push({ t: "plan", id, text: str(input.plan) });
      } else out.push({ t: "unknown", kind: `assistant:${str(b.type) || "block"}` });
    });
  // The tokens the message used, once per message (the session info sums them).
  const u = obj(msg.usage);
  if (mid && Object.keys(u).length && !(st.usage ??= new Set()).has(mid)) {
    st.usage.add(mid);
    out.push({ t: "usage", id: mid, input: num(u.input_tokens), output: num(u.output_tokens), cacheRead: num(u.cache_read_input_tokens), cacheWrite: num(u.cache_creation_input_tokens) });
  }
  return out;
}

/** One transcript or stream line → events. `st` carries tool names across lines. */
export function fromClaudeLine(line: unknown, st: ClaudeState): AsEvent[] {
  const e = obj(line);
  const type = str(e.type);
  if (typeof e.version === "string") st.version ??= e.version;
  const aside = e.isSidechain === true && !st.sidechain;
  if (type === "user") return aside || e.isMeta === true ? [] : userLine(e, st);
  if (type === "assistant") return aside ? [] : assistantLine(e, st);
  // Live stream only.
  if (type === "stream_event") {
    const ev = obj(e.event);
    if (ev.type === "message_start") st.liveMessage = str(obj(ev.message).id) || null;
    const delta = obj(ev.delta);
    if (ev.type === "content_block_delta" && delta.type === "text_delta" && st.liveMessage) return [{ t: "message.delta", id: `${st.liveMessage}:${Number(ev.index) || 0}`, text: str(delta.text) }];
    return [];
  }
  if (type === "control_request") {
    const r = obj(e.request);
    if (r.subtype === "can_use_tool") {
      const tool = str(r.tool_name);
      const input = obj(r.input);
      // A question is asked through the same channel; it is answered, not allowed.
      // The tool call it answers came first on the stream; the id lets the view show the question once.
      if (tool === "AskUserQuestion") return [{ t: "question.requested", id: str(e.request_id), ...(str(r.tool_use_id) ? { toolId: str(r.tool_use_id) } : {}), questions: questionsOf(input) }];
      const rule = suggestionRule(r.permission_suggestions);
      const reach = claudeReach(r.permission_suggestions);
      return [{ t: "approval.requested", id: str(e.request_id), tool, summary: toolSummary(tool, input), input, ...(rule ? { rule } : {}), ...(reach ? { reach } : {}) }];
    }
    return [{ t: "unknown", kind: `control_request:${str(r.subtype)}` }];
  }
  if (type === "rate_limit_event") {
    const info = obj(e.rate_limit_info);
    const resets = Number(info.resetsAt);
    return [{ t: "limits", status: str(info.status) || "unknown", resetsAt: Number.isFinite(resets) && resets > 0 ? new Date(resets * 1000).toISOString() : null }];
  }
  if (type === "result") {
    const ok = e.is_error !== true && str(e.subtype) === "success";
    const out: AsEvent[] = [{ t: "turn.end", ok, durationMs: typeof e.duration_ms === "number" ? e.duration_ms : null, costUsd: typeof e.total_cost_usd === "number" ? e.total_cost_usd : null }];
    if (!ok) out.unshift({ t: "error", message: str(e.result) || str(e.subtype) || "the turn failed" });
    return out;
  }
  if (type === "system" && e.subtype === "init") return [];
  // Live: the summary follows as a synthetic user line, which becomes the notice.
  if (type === "system" && e.subtype === "compact_boundary") return (st.compacted = true), [];
  // Live, after `/clear`: the successor's own `init` names the new session.
  if (type === "conversation_reset") return [];
  // The transcript's own record that a turn ended (a stream says it with `result`).
  if (type === "system" && e.subtype === "turn_duration") return [{ t: "turn.end", ok: true, durationMs: typeof e.durationMs === "number" ? e.durationMs : null, costUsd: null }];
  return [{ t: "unknown", kind: type ? `${type}${e.subtype ? `:${str(e.subtype)}` : ""}` : "line" }];
}

/** A whole transcript → events, plus the Claude Code version it was written by. */
export function readClaudeTranscript(file: string): { events: AsEvent[]; version: string | null; newerThanFixtures: boolean } {
  return fromClaudeText(fs.readFileSync(file, "utf8"));
}

/** Transcript text (whole lines) → events, plus the Claude Code version it was written by. `sidechain`: the text is a subagent's own transcript. Pure. */
export function fromClaudeText(text: string, opts: { sidechain?: boolean } = {}): { events: AsEvent[]; version: string | null; newerThanFixtures: boolean } {
  const st: ClaudeState = { ...claudeState(), sidechain: opts.sidechain === true };
  const events: AsEvent[] = [];
  for (const line of text.split("\n")) takeClaudeLine(line, st, events);
  return claudeResult(events, st);
}

/** One line of transcript text (without its newline) → events appended to `events`. The one place a
 *  whole read and a read in pieces (claude-incremental.ts) turn a line into events. */
export function takeClaudeLine(line: string, st: ClaudeState, events: AsEvent[]): void {
  if (!line.trim()) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    events.push({ t: "unknown", kind: "unparsable" });
    return;
  }
  events.push(...fromClaudeLine(parsed, st));
}

/** Events and the state they left → what a transcript read answers. Pure. */
export function claudeResult(events: AsEvent[], st: ClaudeState): { events: AsEvent[]; version: string | null; newerThanFixtures: boolean } {
  return { events, version: st.version, newerThanFixtures: !!st.version && compareVersions(st.version, NEWEST_FIXTURE_VERSION) > 0 };
}

/** Semver-ish compare of dotted numeric versions. Pure. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

/** What `findClaudeImage` hands back: the block's source as the transcript stores it, unchecked. */
export interface ClaudeImageSource {
  sourceType: string;
  mediaType: string;
  data: string;
}

/**
 * Image block `index` of the user message `messageId` (its line's `uuid` or `message.id`, as the
 * timeline names it) in transcript text; null when that message or block is not there. Only the
 * user's own lines: no subagent's, no tool result's. The caller checks what it got. Pure.
 */
export function findClaudeImage(text: string, messageId: string, index: number): ClaudeImageSource | null {
  if (!messageId || !Number.isInteger(index) || index < 0) return null;
  const needle = JSON.stringify(messageId);
  for (const line of text.split("\n")) {
    // A transcript holds megabytes of other lines; only one names this message.
    if (!line.includes(needle)) continue;
    let e: Json;
    try {
      e = obj(JSON.parse(line));
    } catch {
      continue;
    }
    if (str(e.type) !== "user" || e.isSidechain === true || e.isMeta === true) continue;
    const msg = obj(e.message);
    if (str(e.uuid) !== messageId && !(str(msg.id) === messageId && !str(e.uuid))) continue;
    const images = arr(msg.content).map(obj).filter((b) => b.type === "image");
    const src = images[index] ? obj(images[index].source) : null;
    return src ? { sourceType: str(src.type), mediaType: str(src.media_type), data: str(src.data) } : null;
  }
  return null;
}

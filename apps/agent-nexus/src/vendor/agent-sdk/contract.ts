// Generated from packages/agent-sdk by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The session contract's line format, version 1
 * (apps/agent-nexus/docs/contracts/session.md; road-to-one-session-behind-every-door
 * S-D7, 5.1, 5.2, 5.4). One JSON object per line: a `{bridge}` status line or an
 * `{event}` timeline line.
 *
 * The SDK owns these types and the line check. Agent Nexus' own
 * `src/contract/session-line.ts` is held to this copy by
 * `tests/agent-sdk-contract-parity.test.mjs`: both checks give the same answer
 * on the same lines, so a client and the bridge never disagree on what a
 * contract line is.
 *
 * The check is strict for writers (every field known, every type right, no
 * extra field) so CI catches drift; a reader follows the tolerance rules in the
 * contract document instead (`readLine` in reader.ts).
 */

export const SESSION_CONTRACT_VERSION = 1;

export const INPUT_MODES_V1 = ["typed", "voice", "remote", "mcp"] as const;

/** How far an "always" answer reaches (`approval.requested.reach`), narrowest first. */
export const REACHES_V1 = ["session", "project", "shared-project", "user"] as const;

export interface SessionTurnInput {
  mode: (typeof INPUT_MODES_V1)[number];
  seen: boolean;
}

export interface SessionDiffHunk {
  oldStart: number;
  newStart: number;
  lines: string[];
}

/** `part`: on any event, the conversation part it came from — `timeline` sets it on every event of a read
 *  across clears (window roadmap R3); absent on a one-part read and on every live line. */
export type SessionEvent = { part?: string } & (
  | { t: "turn"; id: string; at: string | null; input?: SessionTurnInput }
  | { t: "message"; id: string; role: "user" | "assistant"; text: string; images: number }
  | { t: "message.delta"; id: string; text: string }
  | { t: "thinking"; id: string }
  | { t: "tool.started"; id: string; name: string; summary: string; input: Record<string, unknown>; parentToolId: string | null }
  | { t: "tool.finished"; id: string; ok: boolean; summary: string }
  | { t: "diff"; toolId: string; path: string; added: number; removed: number; hunks: SessionDiffHunk[] }
  | { t: "plan"; id: string; text: string }
  | { t: "approval.requested"; id: string; tool: string; summary: string; input: Record<string, unknown>; rule?: string; reach?: (typeof REACHES_V1)[number]; card?: object }
  | { t: "approval.card"; id: string; card: object }
  | { t: "approval.resolved"; id: string; decision: "allow" | "deny" }
  | { t: "question.requested"; id: string; toolId?: string; questions: { question: string; options: string[]; multiSelect?: boolean }[] }
  | { t: "question.resolved"; id: string; answers: Record<string, string> | null }
  | { t: "subagent.started"; id: string; type: string; description: string }
  | { t: "subagent.finished"; id: string; ok: boolean; agentId?: string }
  | { t: "limits"; status: string; resetsAt: string | null }
  | { t: "turn.end"; ok: boolean; durationMs: number | null; costUsd: number | null }
  | { t: "usage"; id: string; input: number; output: number; cacheRead: number; cacheWrite: number }
  | { t: "error"; message: string }
  /** `cleared`: the context was cleared here (a conversation's next part starts below), `carry` what went along;
   *  `part-missing`: an earlier part's transcript is gone (window roadmap C3). */
  | { t: "notice"; id: string; kind: "task" | "compacted"; text: string }
  | { t: "notice"; id: string; kind: "cleared"; text: string; carry?: SessionCarryMark }
  | { t: "notice"; id: string; kind: "part-missing"; text: string }
  | { t: "unknown"; kind: string }
);

/** Why a clear is refused (window roadmap 3.1); a clear is never queued. */
export const CLEAR_REFUSALS_V1 = ["turn", "approval", "question", "queued", "subagents", "lease"] as const;

/** Why a compaction is refused: a clear's reasons, or an agent whose chat has none yet (window roadmap fix round R2). */
export const COMPACT_REFUSALS_V1 = [...CLEAR_REFUSALS_V1, "unsupported"] as const;

/** What a clear carried: a kind and a count, never text. */
export interface SessionCarryMark {
  kind: "handoff" | "note" | "none";
  pins?: number;
  automatic?: boolean;
}

/** `v`: absent on every line today, read as 1; a writer that sets it sets 1 (S-D7). */
export type SessionLine = { v?: 1 } & (
  | { bridge: "ready"; key: string; mode: string }
  | { bridge: "queued"; count: number }
  | { bridge: "session"; key: string; model: string | null; mode: string | null; commands: string[]; clearedFrom?: string; carry?: SessionCarryMark }
  | { bridge: "clear-refused"; reason: (typeof CLEAR_REFUSALS_V1)[number] }
  | { bridge: "clear-failed"; message: string }
  | { bridge: "clear-waiting" }
  | { bridge: "compact-refused"; reason: (typeof COMPACT_REFUSALS_V1)[number] }
  | { bridge: "exit"; code: number | null }
  | { bridge: "error"; message: string }
  | { bridge: "suggestion"; text: string }
  | { event: SessionEvent }
);

type Check = (v: unknown) => string | null;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str: Check = (v) => (typeof v === "string" ? null : "a string");
const num: Check = (v) => (typeof v === "number" && Number.isFinite(v) ? null : "a number");
const count: Check = (v) => (Number.isInteger(v) && (v as number) >= 0 ? null : "a whole number ≥ 0");
const int: Check = (v) => (Number.isInteger(v) ? null : "a whole number");
const bool: Check = (v) => (typeof v === "boolean" ? null : "true or false");
const object: Check = (v) => (isObj(v) ? null : "an object");
const nullable = (c: Check): Check => (v) => (v === null ? null : c(v) && `${c(v)} or null`);
const oneOf = (...xs: readonly string[]): Check => (v) => (typeof v === "string" && xs.includes(v) ? null : `one of ${xs.join(", ")}`);
const strings: Check = (v) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? null : "a list of strings");
const listOf = (c: Check): Check => (v) => {
  if (!Array.isArray(v)) return "a list";
  for (let i = 0; i < v.length; i++) {
    const e = c(v[i]);
    if (e) return `a list whose item ${i} is ${e}`;
  }
  return null;
};

/** A nested object with exactly these fields; `?` marks an optional one. */
function shape(fields: Record<string, Check>): Check {
  return (v) => {
    if (!isObj(v)) return "an object";
    const errs = fields_(v, fields);
    return errs.length ? `an object (${errs.join("; ")})` : null;
  };
}

function fields_(o: Record<string, unknown>, fields: Record<string, Check>, at = ""): string[] {
  const errs: string[] = [];
  const known = new Set<string>();
  for (const [spec, c] of Object.entries(fields)) {
    const optional = spec.endsWith("?");
    const k = optional ? spec.slice(0, -1) : spec;
    known.add(k);
    if (!(k in o)) {
      if (!optional) errs.push(`${at}${k} is missing`);
      continue;
    }
    const e = c(o[k]);
    if (e) errs.push(`${at}${k} must be ${e}`);
  }
  for (const k of Object.keys(o)) if (!known.has(k)) errs.push(`${at}${k} is an extra field`);
  return errs;
}

const hunk = shape({ oldStart: int, newStart: int, lines: (v) => (Array.isArray(v) && v.every((l) => typeof l === "string" && /^[ +-]/.test(l)) ? null : 'a list of lines each starting with " ", "+" or "-"') });
const question = shape({ question: str, options: strings, "multiSelect?": bool });
const answers: Check = (v) => (v === null || (isObj(v) && Object.values(v).every((x) => typeof x === "string")) ? null : "an object of strings or null");
/** `input` is written only when the owner did not type the turn: a typed turn stays byte-identical (harness 8.4). */
const turnInput: Check = (v) => {
  const e = shape({ mode: oneOf(...INPUT_MODES_V1), seen: bool })(v);
  if (e) return e.replace(/\bmode must/, "input.mode must");
  return (v as SessionTurnInput).mode === "typed" ? "absent for a typed turn (typed is never written)" : null;
};

/** The notice kinds; `carry` is on a `cleared` notice only. */
export const NOTICE_KINDS_V1 = ["task", "compacted", "cleared", "part-missing"] as const;
const carryMark = shape({ kind: oneOf("handoff", "note", "none"), "pins?": count, "automatic?": bool });

/** The fields any event may carry, beside its kind's own. */
const EVENT_COMMON: Record<string, Check> = { "part?": str };

const EVENTS: Record<SessionEvent["t"], Record<string, Check>> = {
  turn: { id: str, at: nullable(str), "input?": turnInput },
  message: { id: str, role: oneOf("user", "assistant"), text: str, images: count },
  "message.delta": { id: str, text: str },
  thinking: { id: str },
  "tool.started": { id: str, name: str, summary: str, input: object, parentToolId: nullable(str) },
  "tool.finished": { id: str, ok: bool, summary: str },
  diff: { toolId: str, path: str, added: count, removed: count, hunks: listOf(hunk) },
  plan: { id: str, text: str },
  "approval.requested": { id: str, tool: str, summary: str, input: object, "rule?": str, "reach?": oneOf(...REACHES_V1), "card?": object },
  "approval.card": { id: str, card: object },
  "approval.resolved": { id: str, decision: oneOf("allow", "deny") },
  "question.requested": { id: str, "toolId?": str, questions: listOf(question) },
  "question.resolved": { id: str, answers },
  "subagent.started": { id: str, type: str, description: str },
  "subagent.finished": { id: str, ok: bool, "agentId?": str },
  limits: { status: str, resetsAt: nullable(str) },
  "turn.end": { ok: bool, durationMs: nullable(num), costUsd: nullable(num) },
  usage: { id: str, input: num, output: num, cacheRead: num, cacheWrite: num },
  error: { message: str },
  notice: { id: str, kind: oneOf(...NOTICE_KINDS_V1), text: str, "carry?": carryMark },
  unknown: { kind: str },
};

const BRIDGE: Record<string, Record<string, Check>> = {
  ready: { key: str, mode: str },
  queued: { count },
  session: { key: str, model: nullable(str), mode: nullable(str), commands: strings, "clearedFrom?": str, "carry?": carryMark },
  "clear-refused": { reason: oneOf(...CLEAR_REFUSALS_V1) },
  "clear-failed": { message: str },
  "clear-waiting": {},
  "compact-refused": { reason: oneOf(...COMPACT_REFUSALS_V1) },
  exit: { code: nullable(int) },
  error: { message: str },
  suggestion: { text: str },
};

const names = (fields: Record<string, Check>) => Object.keys(fields).map((k) => k.replace(/\?$/, ""));

/** The fields each event kind may carry, beside `t`. A tolerant reader drops the others. */
export const EVENT_FIELDS: Readonly<Record<SessionEvent["t"], readonly string[]>> = Object.fromEntries(
  Object.entries(EVENTS).map(([t, f]) => [t, names({ ...f, ...EVENT_COMMON })]),
) as unknown as Record<SessionEvent["t"], readonly string[]>;

/** The fields each bridge kind may carry, beside `bridge`. */
export const BRIDGE_FIELDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(Object.entries(BRIDGE).map(([k, f]) => [k, names(f)]));

/** What is wrong with one timeline event; empty: it is a contract event. Pure. */
export function checkEvent(e: unknown): string[] {
  if (!isObj(e)) return ["event must be an object"];
  const t = e.t;
  if (typeof t !== "string" || !Object.hasOwn(EVENTS, t)) return [`unknown event "${String(t)}"`];
  const { t: _t, ...rest } = e;
  const errs = fields_(rest, { ...EVENTS[t as SessionEvent["t"]], ...EVENT_COMMON }, `${t}: `);
  if (t === "notice" && "carry" in rest && rest.kind !== "cleared") errs.push("notice: carry is only on a cleared notice");
  return errs;
}

/** What is wrong with one parsed line; empty: it is a contract line. Pure. */
export function checkValue(o: unknown): string[] {
  if (!isObj(o)) return ["the line is not an object"];
  const { v, ...rest } = o;
  if ("v" in o && v !== SESSION_CONTRACT_VERSION) return [`version ${JSON.stringify(v)} is not known to this reader (it reads version ${SESSION_CONTRACT_VERSION})`];
  if ("bridge" in rest && "event" in rest) return ["a line is a bridge line or an event line, not both"];
  if ("event" in rest) {
    const extra = Object.keys(rest).filter((k) => k !== "event");
    return [...extra.map((k) => `${k} is an extra field`), ...checkEvent(rest.event)];
  }
  if (!("bridge" in rest)) return ["the line has neither bridge nor event"];
  const kind = rest.bridge;
  if (typeof kind !== "string" || !Object.hasOwn(BRIDGE, kind)) return [`unknown bridge kind ${JSON.stringify(kind)}`];
  const { bridge: _b, ...fields } = rest;
  return fields_(fields, BRIDGE[kind]!, `${kind}: `);
}

/** What is wrong with one line of text; empty: it is a contract line. Pure. */
export function checkLine(text: string): string[] {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return ["the line is not JSON"];
  }
  return checkValue(o);
}

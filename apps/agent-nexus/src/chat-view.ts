/**
 * The plain line view's rules (`agent-nexus chat`, road-to-one-session-behind-every-door
 * 5.3, decision S-D3): what a contract line looks like as text, how a typed
 * answer to an approval or a question is read, and how a session ref turns
 * into a key. All pure. It reads the session only through the contract, on the
 * agent SDK copy (src/vendor/agent-sdk), never through bridge code
 * (tests/chat-view.test.ts holds the import list to that).
 *
 * "Always allow" stays in the app: this view never offers it, and an answer
 * that asks for it is refused and asked again.
 */

import { ambiguousText, isFullKey, resolveRef, type RefCandidate, type RefContext } from "./session-ref.js";
import type { PermissionMode, ReadResult, SessionRow } from "./vendor/agent-sdk/index.js";

export interface Shown {
  stream: "out" | "err";
  text: string;
}

type Question = { question: string; options: string[]; multiSelect?: boolean };

/** Something the session waits for the person to answer. */
export type Ask =
  | { kind: "approval"; id: string; tool: string; summary: string }
  /** `got`: the answers so far, by question text; the next question is the one after them. */
  | { kind: "question"; id: string; questions: Question[]; got: Record<string, string> };

export interface Rendered {
  show: Shown[];
  ask?: Ask;
  turnEnd?: true;
  /** The bridge ended; `code` is its own. */
  exit?: { code: number | null };
  /** An approval or question answered elsewhere (the app, `needs allow`): its prompt is moot. */
  resolved?: string;
}

const out = (text: string): Shown => ({ stream: "out", text });
const err = (text: string): Shown => ({ stream: "err", text });

function seconds(ms: number | null): string {
  return ms === null ? "" : ` in ${(ms / 1000).toFixed(1)} s`;
}

/** One contract line as text. A line the client could not read is shown with why. */
export function renderLine(r: ReadResult): Rendered {
  if (!r.ok) return { show: [err(`! unreadable line (${r.reason}): ${r.errors[0] ?? r.text}`)] };
  const line = r.line;
  if ("bridge" in line) {
    switch (line.bridge) {
      case "ready":
        return { show: [out(`session ${line.key} (${line.mode})`)] };
      case "queued":
        return { show: line.count > 0 ? [out(`(queued: ${line.count})`)] : [] };
      case "error":
        return { show: [err(`! ${line.message}`)] };
      case "suggestion":
        return { show: [out(`(suggestion: ${line.text})`)] };
      case "exit":
        return { show: [], exit: { code: line.code } };
      default:
        return { show: [] };
    }
  }
  const e = line.event;
  switch (e.t) {
    case "message":
      return { show: e.role === "assistant" && e.text ? [out(e.text)] : [] };
    case "tool.started":
      return { show: [out(`> ${e.name}${e.summary ? ` ${e.summary}` : ""}`)] };
    case "tool.finished":
      return { show: [out(`  ${e.ok ? "done" : "failed"}: ${e.summary}`)] };
    case "diff":
      return { show: [out(`  diff ${e.path} +${e.added} -${e.removed}`)] };
    case "plan":
      return { show: [out(`plan:\n${e.text}`)] };
    case "subagent.started":
      return { show: [out(`> subagent ${e.type}: ${e.description}`)] };
    case "notice":
      return { show: [out(`note: ${e.text}`)] };
    case "limits":
      return { show: [out(`limits: ${e.status}${e.resetsAt ? ` (resets ${e.resetsAt})` : ""}`)] };
    case "error":
      return { show: [err(`! ${e.message}`)] };
    case "approval.requested": {
      const ask: Ask = { kind: "approval", id: e.id, tool: e.tool, summary: e.summary };
      return { show: [], ask };
    }
    case "approval.resolved":
    case "question.resolved":
      return { show: [], resolved: e.id };
    case "question.requested": {
      if (e.questions.length === 0) return { show: [] };
      return { show: [], ask: { kind: "question", id: e.id, questions: e.questions, got: {} } };
    }
    case "turn.end":
      return { show: [out(e.ok ? `-- turn ended${seconds(e.durationMs)}` : `-- turn failed${seconds(e.durationMs)}`)], turnEnd: true };
    default:
      // turn, thinking, deltas, usage, cards, unknown kinds: not shown in a line view.
      return { show: [] };
  }
}

/** The lines that put an ask to the person. */
export function askText(ask: Ask): string[] {
  if (ask.kind === "approval") return [`? Allow ${ask.tool}${ask.summary ? ` ${ask.summary}` : ""}?`, "  [y] allow once   [n] deny"];
  const q = ask.questions[Object.keys(ask.got).length]!;
  return [`? ${q.question}`, ...q.options.map((o, i) => `  ${i + 1}. ${o}`), q.options.length ? (q.multiSelect ? "  (numbers, comma-separated, or your own words)" : "  (a number, or your own words)") : "  (your words)"];
}

export type AnswerStep =
  | { kind: "approve"; id: string }
  | { kind: "deny"; id: string }
  | { kind: "answer"; id: string; answers: Record<string, string> }
  /** Another question of the same ask is next. */
  | { kind: "next"; ask: Ask }
  /** Not an answer; say `hint` and wait again. */
  | { kind: "again"; hint: string };

const ALLOW = new Set(["y", "yes", "allow", "once"]);
const DENY = new Set(["n", "no", "deny"]);

/** What the person's line means for the ask they were shown. */
export function answerAsk(ask: Ask, line: string): AnswerStep {
  const said = line.trim();
  if (ask.kind === "approval") {
    const w = said.toLowerCase();
    if (ALLOW.has(w)) return { kind: "approve", id: ask.id };
    if (DENY.has(w)) return { kind: "deny", id: ask.id };
    if (w === "a" || w === "always") return { kind: "again", hint: "always allow stays in the app; answer y (allow once) or n (deny)" };
    return { kind: "again", hint: "answer y (allow once) or n (deny)" };
  }
  if (said === "") return { kind: "again", hint: "answer the question, or close the chat with /quit" };
  const q = ask.questions[Object.keys(ask.got).length]!;
  const pick = (n: string): string | null => (/^\d+$/.test(n) && Number(n) >= 1 && Number(n) <= q.options.length ? q.options[Number(n) - 1]! : null);
  let value = said;
  if (q.multiSelect) {
    const parts = said.split(",").map((s) => s.trim());
    const picked = parts.map(pick);
    if (picked.every((p): p is string => p !== null)) value = picked.join(", ");
  } else {
    value = pick(said) ?? said;
  }
  const got = { ...ask.got, [q.question]: value };
  if (Object.keys(got).length < ask.questions.length) return { kind: "next", ask: { ...ask, got } };
  return { kind: "answer", id: ask.id, answers: got };
}

export const CHAT_USAGE =
  "usage: agent-nexus chat <session> [--cwd DIR] [--mode default|acceptEdits|plan|auto] [--model M] · chat --new [account] [--cwd DIR] [--provider claude|codex] [--mode M] [--model M]";

export interface ChatArgs {
  /** A session ref (key, id or prefix, title, `last`). */
  ref?: string;
  new?: true;
  account?: string;
  cwd?: string;
  mode?: PermissionMode;
  model?: string;
  provider?: "claude" | "codex";
}

const MODES: readonly PermissionMode[] = ["default", "acceptEdits", "plan", "auto"];

/** The command's arguments, or why not. Only the four modes that still ask are taken. */
export function parseChatArgs(positional: readonly string[], flags: Readonly<Record<string, string | boolean>>): ChatArgs | { error: string } {
  const a: ChatArgs = {};
  if (flags.new === true) {
    if (positional.length > 1) return { error: CHAT_USAGE };
    a.new = true;
    if (positional[0] !== undefined) a.account = positional[0];
  } else {
    if (positional.length !== 1) return { error: CHAT_USAGE };
    a.ref = positional[0]!;
  }
  for (const f of ["cwd", "model"] as const) {
    const v = flags[f];
    if (v === undefined) continue;
    if (typeof v !== "string" || v === "") return { error: `--${f} needs a value` };
    a[f] = v;
  }
  if (flags.mode !== undefined) {
    if (typeof flags.mode !== "string" || !MODES.includes(flags.mode as PermissionMode)) return { error: `--mode takes ${MODES.join(", ")}: the chat view never takes a mode that skips approvals` };
    a.mode = flags.mode as PermissionMode;
  }
  if (flags.provider !== undefined) {
    if (flags.provider !== "claude" && flags.provider !== "codex") return { error: "--provider takes claude or codex" };
    a.provider = flags.provider;
  }
  return a;
}

/** The session list the SDK read, as the shared resolver's candidates. */
export function candidatesOf(rows: readonly SessionRow[]): RefCandidate[] {
  return rows.map((r) => ({ key: r.key, provider: r.provider, account: r.profile, sessionId: r.sessionId, cwd: r.cwd ?? null, title: r.summary ?? null, activeMs: r.mtimeMs ?? 0 }));
}

/** One ref → one session key, or the sentence that says why not (the resolver's own: `last` only at a keyboard, several matches listed, never a guess). */
export function planRef(ref: string, rows: readonly SessionRow[], ctx: RefContext): { key: string } | { error: string } {
  const res = resolveRef(ref, candidatesOf(rows), ctx);
  if (res.kind === "none" || res.kind === "refused") return { error: res.reason };
  if (res.kind === "ambiguous") return { error: ambiguousText(ref, res.matches) };
  if (res.kind === "pass") return isFullKey(ref) ? { key: ref } : { error: `no session matches "${ref}" by id or title (agent-nexus sessions lists them)` };
  // One id in several accounts: a key names the account too.
  if (res.matches.length > 1) return { error: ambiguousText(ref, res.matches) };
  return { key: res.matches[0]!.key };
}

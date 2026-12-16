/**
 * The Claude side of `agent-nexus bridge` (ADR-009): one `claude -p` stream-json
 * process per chat session. It maps the agent's output onto AS events, answers
 * approval requests only when the user does, and queues messages typed during a
 * turn until the turn ends (spec §13.4).
 *
 * Approvals stay real: no `bypassPermissions`, no `--bare`. The permission mode
 * is passed on every start because `-p` resume does not restore it.
 */

import type { ChildProcess, SpawnOptions } from "node:child_process";
import { spawn as nodeSpawn } from "node:child_process";
import * as crypto from "node:crypto";
import * as fs from "node:fs";

import { claudeReach, type OwnerCard, type TurnInput } from "../approvals.js";
import { ApprovalInterposer } from "../approvals-record.js";
import { AttachmentRefused, resolveAttachment, type Incoming } from "./attachments.js";
import { claudeState, fromClaudeLine } from "../timeline/claude.js";
import { toolSummary } from "../timeline/events.js";
import type { AsEvent } from "../timeline/events.js";
import type { CarryMark } from "../hooks.js";
import { CHAT_SESSION_ENV } from "../chat-session-env.js";

export type { CarryMark } from "../hooks.js";
export { CHAT_SESSION_ENV } from "../chat-session-env.js";

/** The modes a chat runs in; never one that skips approvals (see permission-mode.ts). */
export const PERMISSION_MODES = ["default", "acceptEdits", "plan", "auto"] as const;
export type PermissionMode = (typeof PERMISSION_MODES)[number];

export type { Incoming as Attachment } from "./attachments.js";

/** What the window sends; one JSON object per stdin line. */
export type BridgeCommand =
  /** `input`: how the text reached the window when the owner did not type it (voice, remote, MCP; harness 8.4). */
  | { cmd: "send"; text: string; attachments?: Incoming[]; input?: TurnInput }
  /** Add to the running turn where the agent supports it (Codex); queued otherwise. */
  | { cmd: "steer"; text: string; input?: TurnInput }
  | { cmd: "approve"; id: string; always?: boolean }
  | { cmd: "deny"; id: string; message?: string }
  /** Answers to an open question, by question text. */
  | { cmd: "answer"; id: string; answers: Record<string, string> }
  | { cmd: "interrupt" }
  /** Ask the agent for a code review (Codex `review/start`); Claude has none. */
  | { cmd: "review"; target: "uncommitted" | { baseBranch: string } }
  | { cmd: "set-model"; model: string }
  | { cmd: "set-mode"; mode: PermissionMode }
  /** `reason: "user"`: the person closed the chat on purpose (it then reads as done, not paused). */
  | { cmd: "close"; reason?: "user" }
  /** Clear the context: the conversation goes on in a successor session, started here (window roadmap 3.1, C2). */
  | { cmd: "clear"; carry?: BridgeCarry }
  /** The provider's own compaction: same session, a smaller context. */
  | { cmd: "compact" };

/** What a clear carries to the successor (contract C2); text only in memory, never stored. */
export interface BridgeCarry {
  kind: "handoff" | "note" | "none";
  /** Note path: this one turn runs first; the clear follows its end. */
  notePrompt?: string;
  /** The file the note turn writes; read after the turn for its size only. */
  notePath?: string;
  /** A note larger than this is not used: the carry falls back to `none` (said in the edge). */
  maxNoteBytes?: number;
  /** Held in memory, prepended to the first send to the successor. */
  firstPromptPrefix?: string;
  /** How many pins went into the carry, for the divider. */
  pins?: number;
  /** Cleared by the global setting, not by a click (5.2). */
  automatic?: boolean;
}

/** Why a clear is refused; it is never queued. */
export type ClearRefusal = "turn" | "approval" | "question" | "queued" | "subagents" | "lease";

/** Why a compaction is refused: a clear's reasons, or an agent whose chat has none (contract R2). */
export type CompactRefusal = ClearRefusal | "unsupported";

/** A session that follows the one the bridge ran: a clear it started (`started`), or a new id the same agent announced. */
export interface Successor {
  sessionId: string;
  key: string;
  previousKey: string;
  /** What was carried; null when the bridge did not start it. */
  carry: CarryMark | null;
  started: boolean;
  /** The folder the successor works in. */
  cwd: string;
}

/** What the bridge writes; one JSON object per stdout line. */
export type BridgeOutput =
  | { bridge: "ready"; key: string; mode: PermissionMode }
  | { bridge: "queued"; count: number }
  /** What the agent reported at the start of a turn: the real session id (for a new one), model, mode, slash commands.
   *  A successor (a clear) adds the session it follows and what was carried. */
  | { bridge: "session"; key: string; model: string | null; mode: string | null; commands: string[]; clearedFrom?: string; carry?: CarryMark }
  | { bridge: "clear-refused"; reason: ClearRefusal }
  | { bridge: "compact-refused"; reason: CompactRefusal }
  /** The successor did not start: the window stays on the old session. */
  | { bridge: "clear-failed"; message: string }
  /** The successor stands up and nothing was typed: the clear waits for the first message (ends with `session` or `clear-failed`). */
  | { bridge: "clear-waiting" }
  | { bridge: "exit"; code: number | null }
  | { bridge: "error"; message: string }
  /** The agent's guess at the next prompt after a turn (`--prompt-suggestions`): shown greyed in the input, never stored. */
  | { bridge: "suggestion"; text: string }
  /** Text and clip images for the composer, from `clip paste --into` through the inbox (clips C7): appended to what is typed, never sent. */
  | { bridge: "draft"; text: string; attachments: { path: string; name: string }[] }
  | { event: AsEvent };

export interface ClaudeBridgeOptions {
  key: string;
  bin: string;
  configDir: string;
  /** Extra env for the agent (the profile's agent-config root when it has its own). */
  /** A value of `undefined` removes an inherited variable (spawn leaves it out). */
  env?: Record<string, string | undefined>;
  cwd: string;
  /** Resume this session; null starts a new one. */
  sessionId: string | null;
  /** The session id is reserved but has no conversation yet (a hosted session before its first turn): start it under that id instead of resuming. */
  fresh?: boolean;
  /**
   * `--add-dir` pairs for the folders the session's start reached (projects 2.3): on every agent this
   * bridge starts — the first, a resume and a clear's successor — since Claude drops them on resume.
   */
  addDirArgs?: string[];
  mode: PermissionMode;
  model?: string;
  /** Ask for a predicted next prompt after each turn (`--prompt-suggestions`, Settings › Chat). */
  suggestions?: boolean;
  /**
   * A hosted session's own MCP file (src/agent-seat-session.ts, browser roadmap 3.2): passed on
   * every start, a clear's successor too, so the tool the terminal had stays in the chat, where
   * its calls pass the interposer. Absent: no flag (a session without one gets none).
   */
  mcpConfig?: string;
  /** Where dropped files outside the session's folder are copied. */
  staging?: string;
  /** Told the session id once the agent names it (a new session has none before). */
  onSession?: (sessionId: string) => void;
  /** Told whenever the open approvals change, so the Needs-you queue can show them. */
  onApprovals?: (open: OpenApproval[]) => void;
  /** The approvals interposer (harness 4.1); default: one that writes the approvals record. null: none (latency tests only). */
  approvals?: ApprovalInterposer | null;
  /** The other checkouts the session reaches (projects 2.4): the approval card counts them as inside. */
  roots?: readonly string[];
  /** Told the agent's pid right after each spawn (undefined: the spawn failed). */
  onSpawn?: (pid: number | undefined) => void;
  /**
   * The session id was minted here: should the agent reject `--session-id` (it exits non-zero
   * within 3 s, before `init` and before any message), it is started once more without one.
   * Returns the key to go on under.
   */
  onMintRejected?: () => string;
  /**
   * A session follows the current one (window roadmap D3): called before the window is told, so the
   * caller moves the lease, the queue and the launch record and records the edge first. For a clear
   * the bridge started, a throw means the hand-over did not happen: the clear fails and the chat stays.
   */
  onSuccessor?: (s: Successor) => void;
  /** The id a clear's successor starts under (default: a fresh UUID). */
  mint?: () => string;
  /** Refusals the bridge cannot see itself: running subagents, the input lease held elsewhere. */
  clearGuard?: () => "subagents" | "lease" | null;
  /** The folder the session works in now (a worktree it moved into); default the folder it started in. */
  clearCwd?: () => string;
  /**
   * How long a successor must stay up, without exiting, before it is given its first turn: `claude -p`
   * says `init` only with a turn, and that `init` is what confirms it (a minted id it refuses ends it sooner).
   */
  clearGraceMs?: number;
  out: (o: BridgeOutput) => void;
  spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess;
}

type Json = Record<string, unknown>;

/** One open approval as the Needs-you queue gets it; `card`: the harness's owner card (4.6). */
export interface OpenApproval {
  id: string;
  tool: string;
  summary: string;
  card?: OwnerCard;
}

/** A turn's input field, only when the owner did not type it: a typed turn stays byte-identical (8.4). */
export const inputField = (input: TurnInput | undefined): { input?: TurnInput } => (input && input.mode !== "typed" ? { input } : {});

export function claudeArgs(o: Pick<ClaudeBridgeOptions, "sessionId" | "fresh" | "mode" | "model" | "suggestions" | "mcpConfig" | "addDirArgs">): string[] {
  if (!PERMISSION_MODES.includes(o.mode)) throw new Error(`permission mode ${String(o.mode)} is not offered in the client`);
  return [
    "-p",
    "--input-format", "stream-json",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--permission-prompt-tool", "stdio",
    "--permission-mode", o.mode,
    ...(o.sessionId ? [o.fresh ? "--session-id" : "--resume", o.sessionId] : []),
    ...(o.model ? ["--model", o.model] : []),
    ...(o.suggestions ? ["--prompt-suggestions"] : []),
    // The `=` form: `--mcp-config` takes several values.
    ...(o.mcpConfig ? [`--mcp-config=${o.mcpConfig}`] : []),
    ...(o.addDirArgs ?? []),
  ];
}

/** How long a clear's successor must stay up before its first turn: the same window in which an agent refuses a minted id. */
export const CLEAR_GRACE_MS = 3000;

/** What the bridge holds while a clear runs (window roadmap D3: write before repoint). */
interface Clearing {
  carry: BridgeCarry | undefined;
  /**
   * `note`: the note turn runs on the old session; `spawn`: the successor is starting; `confirm`: it
   * outlived the grace and gets the first message as its first turn — its `init` confirms it. The old
   * agent runs on, untouched, until then.
   */
  stage: "note" | "spawn" | "confirm";
  /** Typed during the clear: only in memory, for the successor (or the old session if it fails), until confirmed. */
  held: Json[];
  /** The note file as it was before the note turn (size, time, inode); null when there was none. */
  noteBefore?: string | null;
  /** The held message the successor got as its first turn (still in `held`, unprefixed, for a fallback). */
  first?: Json;
  /** The note turn was interrupted: the clear ends with it. */
  cancelled?: boolean;
  succ?: ChildProcess;
  timer?: NodeJS.Timeout;
  id?: string;
  cwd?: string;
  mark?: CarryMark;
  prefix?: string;
}

/** The first send's content with the carry's prefix in front. Pure. */
export function withPrefix(content: unknown, prefix: string): unknown {
  if (typeof content === "string") return content ? `${prefix}\n\n${content}` : prefix;
  if (!Array.isArray(content)) return content;
  const blocks = content as Json[];
  const i = blocks.findIndex((b) => b.type === "text");
  if (i < 0) return [{ type: "text", text: prefix }, ...blocks];
  return blocks.map((b, j) => (j === i ? { ...b, text: `${prefix}\n\n${String(b.text ?? "")}` } : b));
}

/** What a clear actually carried: a note that is missing, empty or over its limit falls back to `none`. */
export function carriedMark(carry: BridgeCarry | undefined, noteSize: (p: string) => number | null): CarryMark {
  let kind: CarryMark["kind"] = carry?.kind === "handoff" || carry?.kind === "note" ? carry.kind : "none";
  if (kind === "note") {
    const size = carry?.notePath ? noteSize(carry.notePath) : null;
    if (!size || (carry?.maxNoteBytes !== undefined && size > carry.maxNoteBytes)) kind = "none";
  }
  const pins = typeof carry?.pins === "number" && Number.isInteger(carry.pins) && carry.pins >= 0 ? carry.pins : undefined;
  return { kind, ...(pins !== undefined ? { pins } : {}), ...(carry?.automatic ? { automatic: true } : {}) };
}

/** A file's identity for "did this turn write it": size, modification time, inode. Null when there is none. */
export const fileSig = (p: string | undefined): string | null => {
  if (!p) return null;
  try {
    const st = fs.statSync(p, { bigint: true });
    return st.isFile() ? `${st.size}-${st.mtimeNs}-${st.ino}` : null;
  } catch {
    return null;
  }
};

export const fileSize = (p: string): number | null => {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
};

export class ClaudeBridge {
  private child: ChildProcess | null = null;
  /** Agents this bridge ran before a clear, and successors that did not start: their output and end are not the chat's. */
  private readonly retired = new WeakSet<ChildProcess>();
  private readonly bufs = new WeakMap<ChildProcess, string>();
  private readonly errs = new WeakMap<ChildProcess, string>();
  private st = claudeState();
  private running = false;
  private readonly queue: Json[] = [];
  /** Open approval requests: id → the agent's request, for "always allow". */
  private readonly pending = new Map<string, Json>();
  private mode: PermissionMode;
  /** The session id the agent announced last; null before its first `init`. */
  private sessionId: string | null = null;
  /** Every session id this bridge ran under: one named again (a late `init` of an earlier part) is nothing. */
  private readonly seen = new Set<string>();
  /** What the last `init` reported, for a successor's announcement before its own. */
  private lastInit: { model: string | null; mode: string | null; commands: string[] } = { model: null, mode: null, commands: [] };
  /** Written to an agent that has not said `init` yet: replayed if that agent turns out to have refused the id. */
  private unacked: Json[] = [];
  private closing = false;
  private stderrEnded: Promise<void> = Promise.resolve();
  private readonly ix: ApprovalInterposer | null;
  /** The input of each queued message, by message. */
  private readonly inputs = new WeakMap<Json, TurnInput>();
  private clearing: Clearing | null = null;
  /** The carry's prefix, for the first send to a successor. */
  private prefix: string | null = null;

  constructor(private o: ClaudeBridgeOptions) {
    this.mode = o.mode;
    this.ix = o.approvals === undefined ? new ApprovalInterposer({ agent: "claude", key: () => this.o.key, cwd: o.cwd, ...(o.roots?.length ? { roots: o.roots } : {}) }) : o.approvals;
  }

  /** The chat's agent ended: a browser call it left unanswered is uncertain now (4.4), then the exit is said. */
  private exited(code: number | null): void {
    this.ix?.end();
    this.o.out({ bridge: "exit", code });
  }

  /** Every event goes out through here, so the interposer sees the timeline. */
  private emit(ev: AsEvent): void {
    this.ix?.observe(ev);
    this.o.out({ event: ev });
  }

  /** One agent process; its output is read by `onData`, its end decided by the caller. */
  private spawnAgent(sessionId: string | null, fresh: boolean | undefined, cwd: string): ChildProcess {
    const spawn = this.o.spawn ?? nodeSpawn;
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.o.env, CLAUDE_CONFIG_DIR: this.o.configDir };
    // Only this agent's own session; an unnamed start (a refused mint) gets none, never one inherited.
    delete env[CHAT_SESSION_ENV];
    const [provider, account] = this.o.key.split("/");
    if (sessionId) env[CHAT_SESSION_ENV] = `${provider}/${account}/${sessionId}`;
    const child = spawn(this.o.bin, claudeArgs({ sessionId, fresh, mode: this.mode, model: this.o.model, suggestions: this.o.suggestions, mcpConfig: this.o.mcpConfig, ...(this.o.addDirArgs ? { addDirArgs: this.o.addDirArgs } : {}) }), {
      cwd,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    // An agent that ended before reading makes the write fail; its exit reports the end.
    child.stdin?.on("error", () => {});
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => this.onChildData(child, d));
    // The agent's own diagnostics: the events carry what the window needs; the tail is kept for a failed start.
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (d: string) => {
      this.errs.set(child, ((this.errs.get(child) ?? "") + d).slice(-1000));
    });
    return child;
  }

  start(): void {
    const startedAt = Date.now();
    const child = this.spawnAgent(this.o.sessionId, this.o.fresh, this.o.cwd);
    this.child = child;
    this.o.onSpawn?.(child.pid);
    this.stderrEnded = new Promise((res) => {
      if (!child.stderr) return res();
      child.stderr.on("close", () => res());
      child.stderr.on("end", () => res());
    });
    // A start that fails (binary missing) emits no exit: end the bridge here, or it waits forever.
    child.on("error", (err) => {
      if (this.retired.has(child)) return;
      this.o.out({ bridge: "error", message: err.message });
      this.exited(null);
    });
    child.on("exit", (code) => {
      // An agent left behind by a clear ends quietly; the successor is the chat now.
      if (this.retired.has(child)) return;
      const rejected = this.o.fresh && this.o.onMintRejected && code !== 0 && code !== null && this.sessionId === null && Date.now() - startedAt < 3000;
      if (!rejected) {
        this.abandonClear();
        return this.exited(code);
      }
      const key = this.o.onMintRejected!();
      this.o = { ...this.o, key, sessionId: null, fresh: false, onMintRejected: undefined };
      this.errs.delete(child);
      const replay = this.unacked;
      this.unacked = [];
      this.start();
      // The refused agent never read it; the window already shows it as sent.
      for (const m of replay) this.write(m);
      if (this.closing) this.child?.stdin?.end();
    });
    this.o.out({ bridge: "ready", key: this.o.key, mode: this.mode });
  }

  private write(o: Json): void {
    this.child?.stdin?.write(JSON.stringify(o) + "\n");
  }

  /** Output of the agent the chat runs on now. */
  private onData(d: string): void {
    if (this.child) this.onChildData(this.child, d);
  }

  private onChildData(from: ChildProcess, d: string): void {
    let buf = (this.bufs.get(from) ?? "") + d;
    let i: number;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      this.bufs.set(from, buf);
      if (!line.trim()) continue;
      if (this.retired.has(from)) continue;
      const starting = this.clearing?.succ === from;
      let e: Json;
      try {
        e = JSON.parse(line) as Json;
      } catch {
        if (!starting) this.o.out({ event: { t: "unknown", kind: "unparsable" } });
        continue;
      }
      if (starting) {
        // The successor's init confirms it, under the id it names; a turn that ends before one was refused.
        if (e.type === "system" && e.subtype === "init") this.commit(e);
        else if (e.type === "result") {
          const why = typeof e.result === "string" && e.result.trim() ? `: ${e.result.trim().slice(0, 300)}` : "";
          this.failClear(`the new session refused its first turn${why}`);
        }
        if (this.clearing?.succ === from) continue;
      }
      if (from !== this.child) continue;
      this.line(e);
    }
    this.bufs.set(from, buf);
  }

  private line(e: Json): void {
    const ask = e.type === "control_request" && (e.request as Json | undefined)?.subtype === "can_use_tool";
    if (ask) {
      const r = e.request as Json;
      const tool = String(r.tool_name ?? "");
      // The card is computed before the request is shown anywhere (4.1); a question gets none.
      if (tool !== "AskUserQuestion" && this.ix) {
        const input = (r.input ?? {}) as Record<string, unknown>;
        this.ix.request(String(e.request_id), tool, toolSummary(tool, input), input, claudeReach(r.permission_suggestions));
      }
      this.pending.set(String(e.request_id), e);
      this.approvalsChanged();
    }
    if (e.type === "prompt_suggestion") {
      if (typeof e.suggestion === "string" && e.suggestion.trim()) this.o.out({ bridge: "suggestion", text: e.suggestion });
      return;
    }
    if (e.type === "system" && e.subtype === "init") this.announce(e);
    for (const ev of fromClaudeLine(e, this.st)) {
      // Live, the question is asked by the control request that follows; the tool call's copy cannot be answered.
      if (e.type === "assistant" && ev.t === "question.requested") continue;
      const card = ask && ev.t === "approval.requested" ? this.ix?.cardOf(ev.id) : undefined;
      this.emit(card && ev.t === "approval.requested" ? { ...ev, card } : ev);
      if (ev.t === "turn.end") this.turnEnded(ev.ok);
    }
    if (ask) {
      const id = String(e.request_id);
      this.ix?.settle(id, (card) => this.pending.has(id) && (this.emit({ t: "approval.card", id, card }), this.approvalsChanged()));
    }
  }

  /**
   * Every `init` is read (window roadmap 1.5). The id it names again (a resume, a reconnect, after a
   * compaction) changes nothing. The first id names the session. Another id from the same agent is a
   * successor: the caller moves first, then the window is told.
   */
  private announce(e: Json): void {
    const id = String(e.session_id);
    const commands = Array.isArray(e.slash_commands) ? (e.slash_commands as unknown[]).filter((c): c is string => typeof c === "string") : [];
    this.lastInit = { model: typeof e.model === "string" ? e.model : null, mode: typeof e.permissionMode === "string" ? e.permissionMode : null, commands };
    if (id === this.sessionId || this.seen.has(id)) return;
    this.seen.add(id);
    const [provider, account] = this.o.key.split("/");
    const key = `${provider}/${account}/${id}`;
    const line = { bridge: "session" as const, key, model: this.lastInit.model, mode: this.lastInit.mode, commands };
    if (this.sessionId === null) {
      this.sessionId = id;
      this.unacked = [];
      this.o = { ...this.o, key };
      this.o.out(line);
      this.o.onSession?.(id);
      return;
    }
    const previousKey = this.o.key;
    // The agent moved on its own: the window follows it even when the move around it fell short.
    try {
      this.o.onSuccessor?.({ sessionId: id, key, previousKey, carry: null, started: false, cwd: this.o.cwd });
    } catch (err) {
      this.o.out({ bridge: "error", message: `the session went on as ${key}, but its hand-over fell short: ${(err as Error).message}` });
    }
    this.sessionId = id;
    this.o = { ...this.o, key, sessionId: id };
    this.o.out({ ...line, clearedFrom: previousKey });
  }

  private approvalsChanged(): void {
    this.o.onApprovals?.(
      [...this.pending.entries()].map(([id, e]) => {
        const r = (e.request ?? {}) as Json;
        const tool = String(r.tool_name ?? "");
        const card = this.ix?.cardOf(id);
        return { id, tool, summary: toolSummary(tool, (r.input ?? {}) as Record<string, unknown>), ...(card ? { card } : {}) };
      }),
    );
  }

  private turnEnded(ok: boolean): void {
    this.running = false;
    const c = this.clearing;
    if (c?.stage === "note") {
      if (c.cancelled) return this.failClear("the note turn was interrupted; the context was not cleared");
      if (!ok) return this.failClear("the note turn failed; the context was not cleared");
      // A note left from an earlier clear is not this one: carried only when this turn wrote it.
      if (fileSig(c.carry?.notePath) === c.noteBefore) return this.failClear("the note was not written in this turn; the context was not cleared");
      return this.respawn();
    }
    const next = this.queue.shift();
    if (next) this.dispatch(next);
    this.o.out({ bridge: "queued", count: this.queue.length });
  }

  private dispatch(msg: Json): void {
    this.running = true;
    if (this.prefix) {
      // The successor's first message: the carry's pointer goes in front, once.
      (msg.message as Json).content = withPrefix((msg.message as Json).content, this.prefix);
      this.prefix = null;
    }
    if (this.sessionId === null && this.o.onMintRejected) this.unacked.push(msg);
    this.write(msg);
    this.show(msg);
  }

  /** The stream does not echo the user's message; the timeline shows it when it is sent. */
  private show(msg: Json, input: TurnInput | undefined = this.inputs.get(msg)): void {
    const content = (msg.message as Json).content;
    const blocks = Array.isArray(content) ? (content as Json[]) : [];
    const id = `local-${crypto.randomUUID()}`;
    const text = typeof content === "string" ? content : blocks.filter((b) => b.type === "text").map((b) => String(b.text)).join("\n");
    this.emit({ t: "turn", id, at: new Date().toISOString(), ...inputField(input) });
    this.emit({ t: "message", id, role: "user", text, images: blocks.filter((b) => b.type === "image").length });
  }

  /** A message as the successor gets it first: the carry's pointer in front; the held original stays as it was. */
  private firstFor(c: Clearing, msg: Json): Json {
    const content = (msg.message as Json).content;
    return { ...msg, message: { ...(msg.message as Json), content: c.prefix ? withPrefix(content, c.prefix) : content } };
  }

  /** Why a clear or a compaction cannot run now; null when it can. Never queued. */
  private refusal(): ClearRefusal | null {
    if (this.running || this.clearing) return "turn";
    const asks = [...this.pending.values()].map((e) => ((e.request ?? {}) as Json).tool_name);
    if (asks.some((t) => t !== "AskUserQuestion")) return "approval";
    if (asks.length) return "question";
    if (this.queue.length) return "queued";
    return this.o.clearGuard?.() ?? null;
  }

  private clear(carry: BridgeCarry | undefined): void {
    const why = this.refusal();
    if (why) return this.o.out({ bridge: "clear-refused", reason: why });
    if (this.sessionId === null) return this.o.out({ bridge: "error", message: "nothing to clear yet: the session has not started" });
    this.clearing = { carry, stage: "spawn", held: [] };
    if (carry?.kind === "note" && carry.notePrompt) {
      // The note is written by the old session, in one turn the window shows; the clear follows its end.
      this.clearing.stage = "note";
      this.clearing.noteBefore = fileSig(carry.notePath);
      return this.dispatch({ type: "user", message: { role: "user", content: carry.notePrompt } });
    }
    this.respawn();
  }

  /** The successor: a fresh session under a minted id, in the folder the old one works in (1.7). The old agent runs on until it stood up. */
  private respawn(): void {
    const c = this.clearing!;
    c.stage = "spawn";
    c.mark = carriedMark(c.carry, fileSize);
    // A note that was not used is not pointed to.
    c.prefix = c.carry?.firstPromptPrefix && c.mark.kind === (c.carry.kind ?? "none") ? c.carry.firstPromptPrefix : undefined;
    c.id = (this.o.mint ?? crypto.randomUUID)();
    c.cwd = this.o.clearCwd?.() ?? this.o.cwd;
    let succ: ChildProcess;
    try {
      succ = this.spawnAgent(c.id, true, c.cwd);
    } catch (err) {
      return this.failClear((err as Error).message);
    }
    c.succ = succ;
    succ.on("error", (err) => {
      if (this.clearing === c) this.failClear(err.message);
    });
    succ.on("exit", (code) => {
      if (this.clearing === c) this.failClear(`the new session did not start (exit code ${code ?? "signal"})${this.errs.get(succ)?.trim() ? `: ${this.errs.get(succ)!.trim()}` : ""}`);
      else if (!this.retired.has(succ) && succ === this.child) {
        this.abandonClear();
        this.exited(code);
      }
    });
    c.timer = setTimeout(() => this.clearing === c && c.stage === "spawn" && this.awaitConfirm(c), this.o.clearGraceMs ?? CLEAR_GRACE_MS);
  }

  /** The successor outlived the grace: the first held message (now, or the next one typed) is its first turn. */
  private awaitConfirm(c: Clearing): void {
    c.stage = "confirm";
    if (c.held.length) this.sendFirst(c, c.held[0]);
    else this.o.out({ bridge: "clear-waiting" });
  }

  private sendFirst(c: Clearing, msg: Json): void {
    c.first = msg;
    c.succ?.stdin?.write(JSON.stringify(this.firstFor(c, msg)) + "\n");
  }

  /**
   * The successor confirmed itself with its `init`, under the id it names (normally the minted one):
   * the caller moves lease, launch and edge — a throw is a failed clear; then the window is told; then
   * the old agent ends and the held input goes on.
   */
  private commit(init: Json): void {
    const c = this.clearing!;
    clearTimeout(c.timer);
    const id = typeof init.session_id === "string" && init.session_id ? init.session_id : c.id!;
    const old = this.child;
    const previousKey = this.o.key;
    const [provider, account] = previousKey.split("/");
    const key = `${provider}/${account}/${id}`;
    try {
      this.o.onSuccessor?.({ sessionId: id, key, previousKey, carry: c.mark!, started: true, cwd: c.cwd! });
    } catch (err) {
      return this.failClear(`the context was not cleared: ${(err as Error).message}`);
    }
    this.clearing = null;
    if (old) this.retired.add(old);
    this.child = c.succ!;
    this.o = { ...this.o, key, sessionId: id, fresh: false, cwd: c.cwd!, onMintRejected: undefined };
    this.sessionId = id;
    this.seen.add(id);
    this.seen.add(c.id!);
    const commands = Array.isArray(init.slash_commands) ? (init.slash_commands as unknown[]).filter((x): x is string => typeof x === "string") : this.lastInit.commands;
    this.lastInit = { model: typeof init.model === "string" ? init.model : this.lastInit.model, mode: typeof init.permissionMode === "string" ? init.permissionMode : this.lastInit.mode, commands };
    this.st = claudeState();
    // The first turn already runs on the successor; its prefix went with it.
    this.running = !!c.first;
    this.prefix = c.first ? null : (c.prefix ?? null);
    const succ = c.succ!;
    this.stderrEnded = new Promise((res) => {
      if (!succ.stderr) return res();
      succ.stderr.on("close", () => res());
      succ.stderr.on("end", () => res());
    });
    old?.stdin?.end();
    this.o.onSpawn?.(succ.pid);
    this.o.out({ bridge: "session", key, model: this.lastInit.model, mode: this.mode, commands: this.lastInit.commands, clearedFrom: previousKey, carry: c.mark! });
    if (c.first) this.show(this.firstFor(c, c.first), this.inputs.get(c.first));
    this.release(c.first ? c.held.slice(1) : c.held);
  }

  /** The clear did not happen: the window stays on the old session, and what was typed goes there. */
  private failClear(message: string): void {
    const c = this.clearing;
    if (!c) return;
    clearTimeout(c.timer);
    this.clearing = null;
    if (c.succ) {
      this.retired.add(c.succ);
      c.succ.stdin?.end();
    }
    this.o.out({ bridge: "clear-failed", message });
    if (!this.closing) this.release(c.held);
  }

  /** The chat ends while a clear runs: the successor is let go with it. */
  private abandonClear(): void {
    const c = this.clearing;
    if (!c) return;
    clearTimeout(c.timer);
    this.clearing = null;
    if (c.succ) {
      this.retired.add(c.succ);
      c.succ.stdin?.end();
    }
  }

  private release(held: Json[]): void {
    if (!held.length) return;
    for (const m of held) {
      if (this.running) this.queue.push(m);
      else this.dispatch(m);
    }
    this.o.out({ bridge: "queued", count: this.queue.length });
  }

  /** Content for a user message: images as blocks, files as `@` references in the text. */
  static content(text: string, attachments: Incoming[] = [], opts: { cwd: string; staging: string } = { cwd: "/", staging: "/" }): unknown[] | string {
    const resolved = attachments.map((a) => resolveAttachment(a, opts));
    const refs = resolved.flatMap((r) => (r.kind === "ref" ? [r.ref] : []));
    const full = [text, ...refs].filter(Boolean).join(" ");
    const images = resolved.flatMap((r) => (r.kind === "image" ? [{ type: "image", source: { type: "base64", media_type: r.mediaType, data: r.data } }] : []));
    return images.length ? [...(full ? [{ type: "text", text: full }] : []), ...images] : full;
  }

  command(c: BridgeCommand): void {
    switch (c.cmd) {
      case "steer":
      case "send": {
        let content: unknown;
        try {
          content = ClaudeBridge.content(c.text, c.cmd === "send" ? c.attachments : undefined, { cwd: this.o.cwd, staging: this.o.staging ?? this.o.cwd });
        } catch (err) {
          if (err instanceof AttachmentRefused || (err as NodeJS.ErrnoException).code) return this.o.out({ bridge: "error", message: (err as Error).message });
          throw err;
        }
        const msg = { type: "user", message: { role: "user", content } };
        if (c.input) this.inputs.set(msg, c.input);
        // Typed during a clear: kept in memory for the successor (D3), never written to the old agent.
        if (this.clearing) {
          const c = this.clearing;
          c.held.push(msg);
          if (c.stage === "confirm" && !c.first) this.sendFirst(c, msg);
          this.o.out({ bridge: "queued", count: c.held.length });
        } else if (this.running) {
          this.queue.push(msg);
          this.o.out({ bridge: "queued", count: this.queue.length });
        } else this.dispatch(msg);
        return;
      }
      case "approve":
      case "deny": {
        const req = this.pending.get(c.id);
        if (!req) return this.o.out({ bridge: "error", message: `no open approval ${c.id}` });
        this.pending.delete(c.id);
        this.approvalsChanged();
        const r = (req.request ?? {}) as Json;
        // "Always allow" adds the very rule the terminal prompt would have offered — only when its reach can be read;
        // a suggestion of unknown target or shape is answered once (3.2).
        const always = c.cmd === "approve" && !!c.always && Array.isArray(r.permission_suggestions) && claudeReach(r.permission_suggestions) !== null;
        const response =
          c.cmd === "approve"
            ? {
                behavior: "allow",
                updatedInput: r.input ?? {},
                ...(always ? { updatedPermissions: r.permission_suggestions } : {}),
              }
            : { behavior: "deny", message: c.message || "Denied in Agent Nexus" };
        this.write({ type: "control_response", response: { subtype: "success", request_id: c.id, response } });
        // Denying a question skips it: the agent goes on without an answer.
        if (r.tool_name === "AskUserQuestion") this.emit({ t: "question.resolved", id: c.id, answers: null });
        else {
          this.emit({ t: "approval.resolved", id: c.id, decision: c.cmd === "approve" ? "allow" : "deny" });
          this.ix?.resolved(c.id, c.cmd === "approve" ? "allow" : "deny", c.cmd === "approve" && always);
        }
        return;
      }
      case "answer": {
        const req = this.pending.get(c.id);
        if (!req) return this.o.out({ bridge: "error", message: `no open question ${c.id}` });
        this.pending.delete(c.id);
        this.approvalsChanged();
        const input = ((req.request ?? {}) as Json).input ?? {};
        this.write({ type: "control_response", response: { subtype: "success", request_id: c.id, response: { behavior: "allow", updatedInput: { ...(input as Json), answers: c.answers } } } });
        this.emit({ t: "question.resolved", id: c.id, answers: c.answers });
        return;
      }
      case "interrupt":
        this.queue.length = 0;
        // An interrupted note turn ends the clear with it; what was typed meanwhile goes as a queue would.
        if (this.clearing?.stage === "note") {
          this.clearing.cancelled = true;
          this.clearing.held.length = 0;
        }
        this.write({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } });
        if (this.pending.size) {
          for (const [id, e] of this.pending) if (((e.request ?? {}) as Json).tool_name !== "AskUserQuestion") this.ix?.resolved(id, "cancelled");
          this.pending.clear();
          this.approvalsChanged();
        }
        return;
      case "set-model":
        // A clear's successor starts on the model the chat runs now.
        this.o = { ...this.o, model: c.model };
        this.write({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "set_model", model: c.model } });
        return;
      case "set-mode":
        if (!PERMISSION_MODES.includes(c.mode)) return this.o.out({ bridge: "error", message: `permission mode ${String(c.mode)} is not offered in the client` });
        this.mode = c.mode;
        this.write({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "set_permission_mode", mode: c.mode } });
        return;
      case "review":
        return this.o.out({ bridge: "error", message: "Claude has no review command here; ask for a review in the chat" });
      case "close":
        this.closing = true;
        this.abandonClear();
        this.child?.stdin?.end();
        return;
      case "clear":
        return this.clear(c.carry);
      case "compact": {
        const why = this.refusal();
        if (why) return this.o.out({ bridge: "compact-refused", reason: why });
        // The provider's own command, as a command: the agent runs it as a turn, the timeline gets no user message.
        this.running = true;
        this.write({ type: "user", message: { role: "user", content: "/compact" } });
        return;
      }
    }
  }

  /** Open approvals, for tests and the lease check. */
  get openApprovals(): string[] {
    return [...this.pending.keys()];
  }
  get isRunning(): boolean {
    return this.running;
  }
  get queued(): number {
    return this.queue.length;
  }
  /** A clear is under way (its note turn, or its successor starting). */
  get isClearing(): boolean {
    return this.clearing !== null;
  }
  get pid(): number | null {
    return this.child?.pid ?? null;
  }
  /** The last of what the agent wrote on stderr, once its stream has ended (bounded wait). */
  async stderrTail(waitMs = 500): Promise<string> {
    await Promise.race([this.stderrEnded, new Promise((r) => setTimeout(r, waitMs).unref())]);
    return this.child ? (this.errs.get(this.child) ?? "").trim() : "";
  }
}

/**
 * The ACP side of `agent-nexus bridge` (v3.2 M15): any agent that speaks the
 * Agent Client Protocol (JSON-RPC over stdio) — Gemini CLI, OpenCode, Goose,
 * Qwen Code — drives the chat view through the same AS event model as Claude
 * and Codex.
 *
 * The bridge advertises no file system and no terminal: the agent uses its own
 * tools, and every permission it asks for becomes an `approval.requested` the
 * user answers. Nothing is approved without the user, and the bridge never sets
 * an agent mode (no remote loosening of what the agent may do).
 */

import type { ChildProcess, SpawnOptions } from "node:child_process";
import { spawn as nodeSpawn } from "node:child_process";

import type { TurnInput } from "../approvals.js";
import { ApprovalInterposer } from "../approvals-record.js";
import { countHunks, toolSummary, type AsEvent, type DiffHunk } from "../timeline/events.js";
import { carriedMark, fileSig, fileSize, inputField, withPrefix, type BridgeCarry, type BridgeCommand, type BridgeOutput, type ClearRefusal, type OpenApproval, type Successor } from "./claude-bridge.js";
import type { CarryMark } from "../hooks.js";
import { AppServer } from "./codex-bridge.js";
import { capabilitiesFromAcpInitialize, type ProviderCapabilities } from "../protocol/provider-capabilities.js";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export const ACP_PROTOCOL_VERSION = 1;

/** Spawn an ACP agent: argv only, inherited env plus `extraEnv` (an `undefined` value removes one) and the search PATH. */
export function spawnAcp(bin: string, args: readonly string[], cwd: string, searchPath: string, spawn: (c: string, a: string[], o: SpawnOptions) => ChildProcess = nodeSpawn, extraEnv: Record<string, string | undefined> = {}): AppServer {
  return new AppServer(spawn(bin, [...args], { cwd, env: { ...process.env, ...extraEnv, PATH: searchPath }, stdio: ["pipe", "pipe", "pipe"] }));
}

/** Text of an ACP content block; images count separately. Pure. */
function blockText(c: unknown): string {
  const b = obj(c);
  if (b.type === "text") return str(b.text);
  if (b.type === "resource_link") return str(b.uri);
  if (b.type === "resource") return str(obj(b.resource).text);
  return "";
}

/** Old and new text of one file → one unified hunk (common head and tail trimmed). Pure. */
export function textDiff(oldText: string, newText: string): DiffHunk[] {
  const a = oldText === "" ? [] : oldText.split("\n");
  const b = newText === "" ? [] : newText.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const del = a.slice(head, a.length - tail).map((l) => `-${l}`);
  const add = b.slice(head, b.length - tail).map((l) => `+${l}`);
  if (!del.length && !add.length) return [];
  return [{ oldStart: head + 1, newStart: head + 1, lines: [...del, ...add] }];
}

/** ACP tool kinds → the tool names the chat view already draws. Pure. */
export function toolName(kind: string, title: string): string {
  switch (kind) {
    case "read":
      return "Read";
    case "edit":
      return "Edit";
    case "delete":
    case "move":
      return "Bash";
    case "search":
      return "Grep";
    case "execute":
      return "Bash";
    case "fetch":
      return "WebFetch";
    case "think":
      return "Think";
    default:
      return title || "Tool";
  }
}

/** Collects message chunks into one message per role run. */
export class Messages {
  private cur: { id: string; role: "user" | "assistant"; text: string; images: number } | null = null;
  private n = 0;
  constructor(private readonly emit: (e: AsEvent) => void, private readonly live: () => boolean) {}

  chunk(role: "user" | "assistant", content: unknown): void {
    if (this.cur && this.cur.role !== role) this.flush();
    if (!this.cur) {
      this.cur = { id: `acp-${role}-${++this.n}`, role, text: "", images: 0 };
      if (role === "user" && !this.live()) this.emit({ t: "turn", id: this.cur.id, at: null });
    }
    const t = blockText(content);
    if (obj(content).type === "image") this.cur.images++;
    this.cur.text += t;
    if (role === "assistant" && this.live() && t) this.emit({ t: "message.delta", id: this.cur.id, text: t });
  }

  flush(): void {
    if (!this.cur) return;
    const c = this.cur;
    this.cur = null;
    if (c.text || c.images) this.emit({ t: "message", id: c.id, role: c.role, text: c.text, images: c.images });
  }
}

/** A cost an ACP host stated in USD (`usage_update.cost`), else null. Another currency is not converted. Pure. */
export function statedUsd(cost: unknown): number | null {
  const c = obj(cost);
  return str(c.currency).toUpperCase() === "USD" && typeof c.amount === "number" && Number.isFinite(c.amount) && c.amount >= 0 ? c.amount : null;
}

/** `PromptResponse.usage` → the `usage` event, only when the host reported its token counts; never estimated. Pure. */
export function promptUsage(id: string, usage: unknown): AsEvent | null {
  const u = obj(usage);
  const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const input = n(u.inputTokens);
  const output = n(u.outputTokens);
  if (input === null || output === null) return null;
  return { t: "usage", id, input, output, cacheRead: n(u.cachedReadTokens) ?? 0, cacheWrite: n(u.cachedWriteTokens) ?? 0 };
}

/** One `session/update` → events. Message chunks go through `messages`; `onCost` gets a `usage_update`'s stated USD cost. */
export function mapUpdate(u: Json, messages: Messages, emit: (e: AsEvent) => void, tools: Map<string, string>, onCost: (usd: number | null) => void = () => {}): void {
  const kind = str(u.sessionUpdate);
  if (kind === "user_message_chunk") return messages.chunk("user", u.content);
  if (kind === "agent_message_chunk") return messages.chunk("assistant", u.content);
  messages.flush();
  switch (kind) {
    case "agent_thought_chunk":
      return emit({ t: "thinking", id: `acp-thought-${tools.size}` });
    case "tool_call": {
      const id = str(u.toolCallId);
      const name = toolName(str(u.kind), str(u.title));
      tools.set(id, name);
      const input = { ...obj(u.rawInput), ...(arr(u.locations).length ? { file_path: str(obj(arr(u.locations)[0]).path) } : {}) };
      emit({ t: "tool.started", id, name, summary: str(u.title) || toolSummary(name, input), input, parentToolId: null });
      return toolContent(id, u, emit);
    }
    case "tool_call_update": {
      const id = str(u.toolCallId);
      toolContent(id, u, emit);
      const status = str(u.status);
      if (status === "completed" || status === "failed") emit({ t: "tool.finished", id, ok: status === "completed", summary: str(u.title) });
      return;
    }
    case "plan":
      return emit({ t: "plan", id: `acp-plan`, text: arr(u.entries).map((e) => `${obj(e).status === "completed" ? "[x]" : "[ ]"} ${str(obj(e).content)}`).join("\n") });
    case "usage_update":
      // `used`/`size` say how full the context window is; only a stated cost is taken (2.1).
      return onCost(statedUsd(u.cost));
    case "available_commands_update":
    case "current_mode_update":
      return;
    default:
      return emit({ t: "unknown", kind: `acp:${kind || "update"}` });
  }
}

function toolContent(id: string, u: Json, emit: (e: AsEvent) => void): void {
  for (const c of arr(u.content)) {
    const b = obj(c);
    if (b.type !== "diff") continue;
    const hunks = textDiff(str(b.oldText), str(b.newText));
    emit({ t: "diff", toolId: id, path: str(b.path), ...countHunks(hunks), hunks });
  }
}

const STOP_OK = new Set(["end_turn", "max_tokens", "max_turn_requests"]);

export interface AcpBridgeOptions {
  /** `acp/<agent>/<session>`; the session part is empty for a new session. */
  key: string;
  sessionId: string | null;
  cwd: string;
  out: (o: BridgeOutput) => void;
  server: AppServer;
  onSession?: (sessionId: string) => void;
  onApprovals?: (open: OpenApproval[]) => void;
  /** The approvals interposer (harness 4.1); default: one that writes the approvals record. null: none (latency tests only). */
  approvals?: ApprovalInterposer | null;
  /** The other checkouts the session reaches (projects 2.4): the approval card counts them as inside. */
  roots?: readonly string[];
  /** The `acp*` unknown kinds seen since the last call, with counts; called when a turn ends or a history load finishes (2.2). */
  onUnknown?: (counts: Record<string, number>) => void;
  /** What the agent's `initialize` answer says it can do, read from the answer alone. */
  onCapabilities?: (caps: ProviderCapabilities) => void;
  /**
   * A clear started a successor session: the caller moves what belongs to the session key (lease, launch record,
   * the conversation edge) before the window is told. A throw means the hand-over did not happen: the clear
   * fails and the chat stays on the old session (window roadmap D3).
   */
  onSuccessor?: (s: Successor) => void;
  /** What refuses a clear the bridge cannot see itself (subagents, the input held elsewhere). */
  clearGuard?: () => "subagents" | "lease" | null;
}

/** What the bridge holds while a clear runs (window roadmap D3: write before repoint). */
interface Clearing {
  carry: BridgeCarry | undefined;
  /** `note`: the note turn runs on the old session; `new`: the successor's `session/new` is under way. */
  stage: "note" | "new";
  /** Typed during the clear: only in memory, for the successor (or the old session if it fails). */
  held: { text: string; input?: TurnInput }[];
  noteBefore?: string | null;
  cancelled?: boolean;
}

interface OpenPermission {
  rpcId: number | string;
  tool: string;
  summary: string;
  options: { optionId: string; kind: string }[];
}

export class AcpBridge {
  private sessionId: string | null;
  private running = false;
  private loaded = false;
  private readonly queue: { text: string; input?: TurnInput }[] = [];
  private readonly pending = new Map<string, OpenPermission>();
  private readonly ix: ApprovalInterposer | null;
  private readonly tools = new Map<string, string>();
  private readonly messages: Messages;
  /** The USD cost the host stated during the running turn; null: none stated. */
  private cost: number | null = null;
  private readonly unknown = new Map<string, number>();
  private clearing: Clearing | null = null;
  /** The carry's prefix, for the first message to a successor. */
  private prefix: string | null = null;
  canLoad = false;

  constructor(private o: AcpBridgeOptions) {
    this.sessionId = o.sessionId;
    this.ix = o.approvals === undefined ? new ApprovalInterposer({ agent: "acp", key: () => (this.sessionId ? `acp/${o.key.split("/")[1] ?? ""}/${this.sessionId}` : o.key), cwd: o.cwd, ...(o.roots?.length ? { roots: o.roots } : {}), echoes: true }) : o.approvals;
    this.messages = new Messages((e) => this.emit(e), () => this.loaded);
    o.server.onNotification = (m, p) => this.notify(m, p);
    o.server.onRequest = (id, m, p) => this.request(id, m, p);
    o.server.onExit = (code) => (this.ix?.end(), o.out({ bridge: "exit", code }));
  }

  private emit(e: AsEvent): void {
    if (e.t === "unknown" && e.kind.startsWith("acp")) this.unknown.set(e.kind, (this.unknown.get(e.kind) ?? 0) + 1);
    this.ix?.observe(e);
    this.o.out({ event: e });
  }

  async start(): Promise<void> {
    const init = await this.o.server.call("initialize", {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: (await import("../client-info.js")).clientInfo(),
    });
    this.canLoad = obj(init.agentCapabilities).loadSession === true;
    const caps = capabilitiesFromAcpInitialize(init);
    if (caps) this.o.onCapabilities?.(caps);
    const [, agent] = this.o.key.split("/");
    if (this.sessionId) {
      if (!this.canLoad) throw new Error(`${agent} cannot load a session over ACP — open it in the terminal`);
      await this.o.server.call("session/load", { sessionId: this.sessionId, cwd: this.o.cwd, mcpServers: [] });
      this.messages.flush();
    } else {
      const r = await this.o.server.call("session/new", { cwd: this.o.cwd, mcpServers: [] });
      this.sessionId = str(r.sessionId) || null;
      if (!this.sessionId) throw new Error(`${agent} answered session/new without a session id`);
      this.o.out({ bridge: "session", key: `acp/${agent}/${this.sessionId}`, model: null, mode: str(obj(r.modes).currentModeId) || null, commands: [] });
      this.o.onSession?.(this.sessionId);
    }
    this.loaded = true;
    this.tellUnknown();
    this.o.out({ bridge: "ready", key: this.o.key, mode: "default" });
  }

  private tellUnknown(): void {
    if (!this.unknown.size) return;
    const counts = Object.fromEntries(this.unknown);
    this.unknown.clear();
    this.o.onUnknown?.(counts);
  }

  private notify(method: string, p: Json): void {
    if (method !== "session/update" || (this.sessionId && str(p.sessionId) && str(p.sessionId) !== this.sessionId)) return;
    mapUpdate(obj(p.update), this.messages, (e) => this.emit(e), this.tools, (usd) => (this.cost = usd));
  }

  private request(id: number | string, method: string, p: Json): void {
    if (method !== "session/request_permission") {
      // fs/* and terminal/* were not advertised; anything else is refused, never guessed at.
      this.o.server.send({ id, error: { code: -32601, message: `agent-nexus does not offer ${method}` } });
      this.emit({ t: "unknown", kind: `acp-request:${method}` });
      return;
    }
    const call = obj(p.toolCall);
    const approvalId = str(call.toolCallId) || String(id);
    const tool = this.tools.get(approvalId) ?? toolName(str(call.kind), str(call.title));
    const input = obj(call.rawInput);
    const summary = str(call.title) || toolSummary(tool, input);
    const options = arr(p.options).map((x) => ({ optionId: str(obj(x).optionId), kind: str(obj(x).kind) }));
    // The card is computed before the request is shown anywhere (4.1). ACP names no reach for allow_always: none is said,
    // so the event carries no `reach` and no "always" is offered (3.1, 3.2).
    const card = this.ix?.request(approvalId, tool, summary, input, null);
    this.pending.set(approvalId, { rpcId: id, tool, summary, options });
    this.approvalsChanged();
    this.emit({ t: "approval.requested", id: approvalId, tool, summary, input, ...(card ? { card } : {}) });
    this.ix?.settle(approvalId, (c) => this.pending.has(approvalId) && (this.emit({ t: "approval.card", id: approvalId, card: c }), this.approvalsChanged()));
  }

  private approvalsChanged(): void {
    this.o.onApprovals?.(
      [...this.pending.entries()].map(([id, p]) => {
        const card = this.ix?.cardOf(id);
        return { id, tool: p.tool, summary: p.summary, ...(card ? { card } : {}) };
      }),
    );
  }

  private async turn(text: string, input?: TurnInput): Promise<void> {
    this.running = true;
    // The successor's first message: the carry's pointer goes in front, once.
    if (this.prefix) {
      text = withPrefix(text, this.prefix) as string;
      this.prefix = null;
    }
    let ok = false;
    const id = `local-${Date.now()}`;
    // Recorded at send time: only this turn counts as the owner's; the provider's echo or a replay does not (8.4).
    this.ix?.sent(id, input);
    this.emit({ t: "turn", id, at: new Date().toISOString(), ...inputField(input) });
    this.emit({ t: "message", id, role: "user", text, images: 0 });
    const started = Date.now();
    this.cost = null;
    try {
      const r = await this.o.server.call("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text }] });
      this.messages.flush();
      const stop = str(r.stopReason);
      if (stop === "refusal") this.emit({ t: "error", message: "the agent refused the turn" });
      const usage = promptUsage(id, r.usage);
      if (usage) this.emit(usage);
      // The cost as the host stated it (ACP: the session's cumulative cost); none stated → null, nothing estimated (2.1).
      ok = STOP_OK.has(stop);
      this.emit({ t: "turn.end", ok, durationMs: Date.now() - started, costUsd: this.cost });
    } catch (e) {
      this.messages.flush();
      this.emit({ t: "error", message: e instanceof Error ? e.message : String(e) });
      this.emit({ t: "turn.end", ok: false, durationMs: Date.now() - started, costUsd: this.cost });
    }
    this.cost = null;
    this.tellUnknown();
    this.cancelOpen();
    this.running = false;
    if (this.clearing?.stage === "note") return this.noteEnded(ok);
    const next = this.queue.shift();
    this.o.out({ bridge: "queued", count: this.queue.length });
    if (next !== undefined) void this.turn(next.text, next.input);
  }

  /** A turn that ended leaves no permission open. */
  private cancelOpen(): void {
    for (const [id, p] of this.pending) {
      this.o.server.respond(p.rpcId, { outcome: { outcome: "cancelled" } });
      this.emit({ t: "approval.resolved", id, decision: "deny" });
      this.ix?.resolved(id, "cancelled");
    }
    if (this.pending.size) (this.pending.clear(), this.approvalsChanged());
  }

  /** Why a clear cannot run now; null when it can. Never queued. */
  private refusal(): ClearRefusal | null {
    if (this.clearing) return "turn";
    // Both mean a turn runs; the one the person can act on is named.
    if (this.pending.size) return "approval";
    if (this.running) return "turn";
    if (this.queue.length) return "queued";
    return this.o.clearGuard?.() ?? null;
  }

  private clear(carry: BridgeCarry | undefined): void {
    const why = this.refusal();
    if (why) return this.o.out({ bridge: "clear-refused", reason: why });
    if (!this.sessionId) return this.o.out({ bridge: "error", message: "nothing to clear yet: the session has not started" });
    this.clearing = { carry, stage: "new", held: [] };
    if (carry?.kind === "note" && carry.notePrompt) {
      // The note is written by the old session, in one turn the window shows; the clear follows its end.
      this.clearing.stage = "note";
      this.clearing.noteBefore = fileSig(carry.notePath);
      void this.turn(carry.notePrompt);
      return;
    }
    void this.successor();
  }

  private noteEnded(ok: boolean): void {
    const c = this.clearing!;
    if (c.cancelled) return this.failClear("the note turn was interrupted; the context was not cleared");
    if (!ok) return this.failClear("the note turn failed; the context was not cleared");
    // A note left from an earlier clear is not this one: carried only when this turn wrote it.
    if (fileSig(c.carry?.notePath) === c.noteBefore) return this.failClear("the note was not written in this turn; the context was not cleared");
    void this.successor();
  }

  /** The successor: `session/new` on the same connection. The old session is untouched until it answered. */
  private async successor(): Promise<void> {
    const c = this.clearing!;
    c.stage = "new";
    const mark: CarryMark = carriedMark(c.carry, fileSize);
    // A note that was not used is not pointed to.
    const prefix = c.carry?.firstPromptPrefix && mark.kind === (c.carry.kind ?? "none") ? c.carry.firstPromptPrefix : null;
    let r: Json;
    try {
      r = await this.o.server.call("session/new", { cwd: this.o.cwd, mcpServers: [] });
    } catch (e) {
      return this.failClear(e instanceof Error ? e.message : String(e));
    }
    if (this.clearing !== c) return;
    const id = str(r.sessionId);
    if (!id) return this.failClear("the agent answered session/new without a session id");
    const [, agent] = this.o.key.split("/");
    const previousKey = `acp/${agent}/${this.sessionId}`;
    const key = `acp/${agent}/${id}`;
    try {
      this.o.onSuccessor?.({ sessionId: id, key, previousKey, carry: mark, started: true, cwd: this.o.cwd });
    } catch (err) {
      return this.failClear(`the context was not cleared: ${(err as Error).message}`);
    }
    this.clearing = null;
    this.o = { ...this.o, key, sessionId: id };
    this.sessionId = id;
    this.tools.clear();
    this.prefix = prefix;
    this.o.out({ bridge: "session", key, model: null, mode: str(obj(r.modes).currentModeId) || null, commands: [], clearedFrom: previousKey, carry: mark });
    this.release(c.held);
  }

  /** The clear did not happen: the window stays on the old session, and what was typed goes there. */
  private failClear(message: string): void {
    const c = this.clearing;
    if (!c) return;
    this.clearing = null;
    this.o.out({ bridge: "clear-failed", message });
    this.release(c.held);
  }

  /** What was typed during a clear goes on in order: the first as a turn, the rest as a queue would. */
  private release(held: Clearing["held"]): void {
    if (!held.length) return;
    this.queue.push(...held);
    const first = this.queue.shift()!;
    void this.turn(first.text, first.input);
    this.o.out({ bridge: "queued", count: this.queue.length });
  }

  command(c: BridgeCommand): void {
    switch (c.cmd) {
      case "clear":
        return this.clear(c.carry);
      case "compact":
        // ACP has no compaction method; the answer is the same in every state.
        return this.o.out({ bridge: "compact-refused", reason: "unsupported" });
      case "send":
      case "steer":
        if (this.clearing) {
          // Held in memory for the successor (or the old session if the clear fails), never sent meanwhile.
          this.clearing.held.push({ text: c.text, ...(c.input ? { input: c.input } : {}) });
          this.o.out({ bridge: "queued", count: this.clearing.held.length });
        } else if (this.running) {
          this.queue.push({ text: c.text, ...(c.input ? { input: c.input } : {}) });
          this.o.out({ bridge: "queued", count: this.queue.length });
        } else void this.turn(c.text, c.input);
        return;
      case "approve":
      case "deny": {
        const p = this.pending.get(c.id);
        if (!p) return this.o.out({ bridge: "error", message: `no open approval ${c.id}` });
        // "Always" is never answered as allow_once in its place: the person asked for something the agent did not offer (3.2).
        const want = c.cmd === "deny" ? ["reject_once", "reject_always"] : c.always ? ["allow_always"] : ["allow_once"];
        const opt = want.map((k) => p.options.find((x) => x.kind === k)).find(Boolean);
        if (!opt && c.cmd === "approve" && c.always) return this.o.out({ bridge: "error", message: "the agent offered no allow_always option for this request — allow once or deny it" });
        if (!opt) return this.o.out({ bridge: "error", message: `the agent offered no ${want[0]} option` });
        this.pending.delete(c.id);
        this.approvalsChanged();
        this.o.server.respond(p.rpcId, { outcome: { outcome: "selected", optionId: opt.optionId } });
        this.emit({ t: "approval.resolved", id: c.id, decision: c.cmd === "approve" ? "allow" : "deny" });
        this.ix?.resolved(c.id, c.cmd === "approve" ? "allow" : "deny", c.cmd === "approve" && opt.kind === "allow_always");
        return;
      }
      case "interrupt":
        this.queue.length = 0;
        // An interrupted note turn ends the clear with it.
        if (this.clearing?.stage === "note") (this.clearing.cancelled = true), (this.clearing.held.length = 0);
        if (this.sessionId && this.running) this.o.server.send({ method: "session/cancel", params: { sessionId: this.sessionId } });
        this.cancelOpen();
        return;
      case "answer":
        return this.command({ cmd: "send", text: Object.entries(c.answers).map(([q, a]) => `${q} → ${a}`).join("\n") });
      case "review":
      case "set-model":
      case "set-mode":
        return this.o.out({ bridge: "error", message: `${c.cmd} is not offered for ACP agents — set it in the agent itself` });
      case "close":
        this.o.server.close();
        return;
    }
  }

  get openApprovals(): string[] {
    return [...this.pending.keys()];
  }
  /** A turn runs or waits in the queue: outside input waits for it (OQ-S4). */
  get isRunning(): boolean {
    return this.running || this.queue.length > 0 || this.clearing !== null;
  }
}

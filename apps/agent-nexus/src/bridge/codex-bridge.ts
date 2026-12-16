/**
 * The Codex side of `agent-nexus bridge` (ADR-009): one `codex app-server`
 * (JSON-RPC over stdio) per chat session. History comes from `thread/read`,
 * live items from `item/*` notifications, approvals from the server's
 * `item/*\/requestApproval` requests, answered only when the user does.
 *
 * Steering (`turn/steer`) is Codex's own way to add to a running turn; the
 * bridge uses it for "interrupt now" style follow-ups only when asked.
 */

import type { ChildProcess, SpawnOptions } from "node:child_process";
import { spawn as nodeSpawn } from "node:child_process";

import type { TurnInput } from "../approvals.js";
import { ApprovalInterposer } from "../approvals-record.js";
import { fromCodexItem, fromCodexThread } from "../timeline/codex.js";
import type { AsEvent } from "../timeline/events.js";
import { carriedMark, fileSig, fileSize, inputField, withPrefix, type BridgeCarry, type BridgeCommand, type BridgeOutput, type ClearRefusal, type OpenApproval, type Successor } from "./claude-bridge.js";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

export class AppServer {
  private id = 0;
  private buf = "";
  private readonly waiting = new Map<number, { res: (v: Json) => void; rej: (e: Error) => void }>();
  onNotification: (method: string, params: Json) => void = () => {};
  onRequest: (id: number | string, method: string, params: Json) => void = () => {};
  onExit: (code: number | null) => void = () => {};

  constructor(private readonly child: ChildProcess) {
    // An agent that ended before reading makes the write fail; its exit reports the end.
    child.stdin?.on("error", () => {});
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => this.onData(d));
    child.on("exit", (code) => {
      for (const w of this.waiting.values()) w.rej(new Error("codex app-server exited"));
      this.waiting.clear();
      this.onExit(code);
    });
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  /** `extraEnv`: a value of `undefined` removes an inherited variable (spawn leaves it out). */
  static spawn(bin: string, codexHome: string, spawn: (c: string, a: string[], o: SpawnOptions) => ChildProcess = nodeSpawn, extraEnv: Record<string, string | undefined> = {}): AppServer {
    return new AppServer(spawn(bin, ["app-server"], { env: { ...process.env, ...extraEnv, CODEX_HOME: codexHome }, stdio: ["pipe", "pipe", "pipe"] }));
  }

  private onData(d: string): void {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let m: Json;
      try {
        m = JSON.parse(line) as Json;
      } catch {
        continue;
      }
      if (m.id !== undefined && m.method === undefined) {
        const w = this.waiting.get(Number(m.id));
        if (!w) continue;
        this.waiting.delete(Number(m.id));
        if (m.error) w.rej(new Error(str(obj(m.error).message) || "codex app-server error"));
        else w.res(obj(m.result));
      } else if (m.id !== undefined) this.onRequest(m.id as number | string, str(m.method), obj(m.params));
      else this.onNotification(str(m.method), obj(m.params));
    }
  }

  send(o: Json): void {
    this.child.stdin?.write(JSON.stringify({ jsonrpc: "2.0", ...o }) + "\n");
  }

  call(method: string, params: Json = {}): Promise<Json> {
    const id = ++this.id;
    return new Promise((res, rej) => {
      this.waiting.set(id, { res, rej });
      this.send({ id, method, params });
    });
  }

  respond(id: number | string, result: Json): void {
    this.send({ id, result });
  }

  async initialize(): Promise<void> {
    await this.call("initialize", { clientInfo: (await import("../client-info.js")).clientInfo() });
    this.send({ method: "initialized" });
  }

  close(): void {
    this.child.stdin?.end();
  }
}

export interface CodexBridgeOptions {
  key: string;
  threadId: string | null;
  cwd: string;
  out: (o: BridgeOutput) => void;
  server: AppServer;
  onSession?: (threadId: string) => void;
  onApprovals?: (open: OpenApproval[]) => void;
  /** The approvals interposer (harness 4.1); default: one that writes the approvals record. null: none (latency tests only). */
  approvals?: ApprovalInterposer | null;
  /** The other checkouts the session reaches (projects 2.4): the approval card counts them as inside. */
  roots?: readonly string[];
  /**
   * A clear's successor thread, before the window is told (D3): the caller moves the lease, the launch
   * and records the edge. A throw means the hand-over did not happen: the clear fails and the chat stays.
   */
  onSuccessor?: (s: Successor) => void;
  /** Refusals the bridge cannot see itself: running subagents, the input lease held elsewhere. */
  clearGuard?: () => "subagents" | "lease" | null;
  /** How long an accepted compaction may take to start its turn before the chat is free again (default COMPACT_START_MS). */
  compactStartMs?: number;
}

/** The server started the compaction's turn at once in probe 0.2; a turn that never starts must not hold the chat for good. */
export const COMPACT_START_MS = 30_000;

/** Approval decisions per request method. */
const ACCEPT: Record<string, { once: string; always: string; deny: string }> = {
  "item/commandExecution/requestApproval": { once: "accept", always: "acceptForSession", deny: "decline" },
  "item/fileChange/requestApproval": { once: "accept", always: "acceptForSession", deny: "decline" },
};

type Queued = { text: string; input?: TurnInput };

/** What the bridge holds while a clear runs (window roadmap D3: write before repoint). */
interface Clearing {
  carry: BridgeCarry | undefined;
  /** `note`: the note turn runs on the old thread; `start`: the successor thread is being started. */
  stage: "note" | "start";
  /** Typed during the clear: only in memory, for the successor (or the old thread if it fails). */
  held: Queued[];
  /** The note file as it was before the note turn; null when there was none. */
  noteBefore?: string | null;
  /** The note turn was interrupted: the clear ends with it. */
  cancelled?: boolean;
}

export class CodexBridge {
  private threadId: string | null;
  /** The running turn's id; `starting` before the server named it, `compacting` before a compaction's turn started. */
  private turnId: string | null = null;
  private compactTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly queue: Queued[] = [];
  private readonly pending = new Map<string, { rpcId: number | string; method: string; tool: string; summary: string }>();
  private readonly ix: ApprovalInterposer | null;
  private clearing: Clearing | null = null;
  /** The carry's prefix, for the first send to a successor. */
  private prefix: string | null = null;
  private closing = false;

  private approvalsChanged(): void {
    this.o.onApprovals?.(
      [...this.pending.entries()].map(([id, p]) => {
        const card = this.ix?.cardOf(id);
        return { id, tool: p.tool, summary: p.summary, ...(card ? { card } : {}) };
      }),
    );
  }

  constructor(private readonly o: CodexBridgeOptions) {
    this.threadId = o.threadId;
    this.ix = o.approvals === undefined ? new ApprovalInterposer({ agent: "codex", key: () => (this.threadId ? `${o.key.split("/").slice(0, 2).join("/")}/${this.threadId}` : o.key), cwd: o.cwd, ...(o.roots?.length ? { roots: o.roots } : {}), echoes: true }) : o.approvals;
    o.server.onNotification = (m, p) => this.notify(m, p);
    o.server.onRequest = (id, m, p) => this.request(id, m, p);
    o.server.onExit = (code) => (this.ix?.end(), o.out({ bridge: "exit", code }));
  }

  private emit(e: AsEvent): void {
    this.ix?.observe(e);
    this.o.out({ event: e });
  }

  async start(): Promise<void> {
    await this.o.server.initialize();
    if (this.threadId) {
      const r = await this.o.server.call("thread/read", { threadId: this.threadId, includeTurns: true });
      for (const e of fromCodexThread(r)) this.emit(e);
      await this.o.server.call("thread/resume", { threadId: this.threadId, excludeTurns: true, cwd: this.o.cwd });
    } else {
      const r = await this.o.server.call("thread/start", { cwd: this.o.cwd });
      this.threadId = str(obj(r.thread).id) || null;
      if (this.threadId) {
        const [provider, account] = this.o.key.split("/");
        this.o.out({ bridge: "session", key: `${provider}/${account}/${this.threadId}`, model: str(r.model) || null, mode: null, commands: [] });
        this.o.onSession?.(this.threadId);
      }
    }
    this.o.out({ bridge: "ready", key: this.o.key, mode: "default" });
  }

  private notify(method: string, p: Json): void {
    if (method === "turn/started") {
      if (this.compactTimer) clearTimeout(this.compactTimer);
      this.compactTimer = null;
      this.turnId = str(obj(p.turn).id) || this.turnId;
    }
    else if (method === "item/completed") for (const e of fromCodexItem(p.item)) this.emit(e);
    else if (method === "item/agentMessage/delta") this.emit({ t: "message.delta", id: str(p.itemId), text: str(p.delta) });
    else if (method === "turn/completed") {
      const turn = obj(p.turn);
      const status = str(turn.status);
      if (turn.error) this.emit({ t: "error", message: str(obj(turn.error).message) || "the turn failed" });
      this.emit({ t: "turn.end", ok: status === "completed", durationMs: null, costUsd: null });
      this.turnId = null;
      const c = this.clearing;
      if (c?.stage === "note") return this.noteEnded(c, status === "completed");
      this.next();
      this.o.out({ bridge: "queued", count: this.queue.length });
    } else if (method === "error") this.emit({ t: "error", message: str(obj(p.error).message) || "codex error" });
  }

  private request(id: number | string, method: string, p: Json): void {
    if (!ACCEPT[method]) {
      // A request the client cannot answer (tool calls, elicitation): refuse it rather than hang the turn.
      this.o.server.respond(id, {});
      this.emit({ t: "unknown", kind: `codex-request:${method}` });
      return;
    }
    const approvalId = str(p.approvalId) || str(p.itemId) || String(id);
    const command = str(p.command);
    const tool = method.includes("fileChange") ? "Edit" : "Bash";
    const input = command ? { command } : {};
    // The card is computed before the request is shown anywhere (4.1). "Always" is acceptForSession: its reach is the session.
    const card = this.ix?.request(approvalId, tool, command || str(p.reason), input, "session");
    this.pending.set(approvalId, { rpcId: id, method, tool, summary: command || str(p.reason) });
    this.approvalsChanged();
    // "Always" answers acceptForSession: this command (or file changes) without asking again until the session ends.
    const rule = method.includes("fileChange") ? "allow file changes for this session" : command ? `allow “${command}” for this session` : "allow this command for this session";
    this.emit({ t: "approval.requested", id: approvalId, tool, summary: command || str(p.reason), input, rule, reach: "session", ...(card ? { card } : {}) });
    this.ix?.settle(approvalId, (c) => this.pending.has(approvalId) && (this.emit({ t: "approval.card", id: approvalId, card: c }), this.approvalsChanged()));
  }

  /** The next queued message, if any, becomes the running turn. */
  private next(): void {
    const next = this.queue.shift();
    if (next === undefined) return;
    this.turnId = "starting";
    void this.startTurn(next.text, next.input);
  }

  private async startTurn(text: string, input?: TurnInput): Promise<void> {
    if (this.prefix) {
      // The successor's first message: the carry's pointer goes in front, once.
      text = withPrefix(text, this.prefix) as string;
      this.prefix = null;
    }
    const id = `local-${Date.now()}`;
    // Recorded at send time: only this turn counts as the owner's; the provider's echo or a replay does not (8.4).
    this.ix?.sent(id, input);
    this.emit({ t: "turn", id, at: new Date().toISOString(), ...inputField(input) });
    this.emit({ t: "message", id, role: "user", text, images: 0 });
    try {
      const r = await this.o.server.call("turn/start", { threadId: this.threadId, input: [{ type: "text", text }] });
      this.turnId = str(obj(r.turn).id) || this.turnId;
    } catch (e) {
      this.o.out({ bridge: "error", message: e instanceof Error ? e.message : String(e) });
      // No turn started: the bridge is not running, and a note turn that never ran ends its clear.
      if (this.turnId !== "starting") return;
      this.turnId = null;
      if (this.clearing?.stage === "note") return this.failClear("the note turn failed; the context was not cleared");
      this.next();
    }
  }

  /** Why a clear or a compaction cannot run now; null when it can. Never queued. */
  private refusal(): ClearRefusal | null {
    if (this.turnId !== null || this.clearing) return "turn";
    if (this.pending.size) return "approval";
    if (this.queue.length) return "queued";
    return this.o.clearGuard?.() ?? null;
  }

  private clear(carry: BridgeCarry | undefined): void {
    const why = this.refusal();
    if (why) return this.o.out({ bridge: "clear-refused", reason: why });
    if (!this.threadId) return this.o.out({ bridge: "error", message: "nothing to clear yet: the thread has not started" });
    const c: Clearing = { carry, stage: "start", held: [] };
    this.clearing = c;
    if (carry?.kind === "note" && carry.notePrompt) {
      // The note is written on the old thread, in one turn the window shows; the clear follows its end.
      c.stage = "note";
      c.noteBefore = fileSig(carry.notePath);
      this.turnId = "starting";
      void this.startTurn(carry.notePrompt);
      return;
    }
    void this.startSuccessor(c);
  }

  private noteEnded(c: Clearing, ok: boolean): void {
    if (c.cancelled) return this.failClear("the note turn was interrupted; the context was not cleared");
    if (!ok) return this.failClear("the note turn failed; the context was not cleared");
    // A note left from an earlier clear is not this one: carried only when this turn wrote it.
    if (fileSig(c.carry?.notePath) === c.noteBefore) return this.failClear("the note was not written in this turn; the context was not cleared");
    void this.startSuccessor(c);
  }

  /**
   * The successor: a new thread on the same app-server, beside the old one (probe 0.2). The caller
   * moves lease, launch and edge first — a throw is a failed clear; then the window is told; then the
   * held input goes on. A new thread a failed clear leaves behind has no turns and is simply left: it
   * is recorded nowhere in Nexus and goes with this app-server.
   */
  private async startSuccessor(c: Clearing): Promise<void> {
    c.stage = "start";
    const mark = carriedMark(c.carry, fileSize);
    // A note that was not used is not pointed to.
    const prefix = c.carry?.firstPromptPrefix && mark.kind === (c.carry.kind ?? "none") ? c.carry.firstPromptPrefix : null;
    let r: Json;
    try {
      r = await this.o.server.call("thread/start", { cwd: this.o.cwd });
    } catch (e) {
      if (this.clearing === c) this.failClear(`the new thread did not start: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (this.clearing !== c) return;
    const id = str(obj(r.thread).id);
    if (!id) return this.failClear("the new thread did not start: it has no id");
    const [provider, account] = this.o.key.split("/");
    const previousKey = `${provider}/${account}/${this.threadId}`;
    const key = `${provider}/${account}/${id}`;
    try {
      this.o.onSuccessor?.({ sessionId: id, key, previousKey, carry: mark, started: true, cwd: this.o.cwd });
    } catch (err) {
      return this.failClear(`the context was not cleared: ${(err as Error).message}`);
    }
    this.clearing = null;
    this.threadId = id;
    this.prefix = prefix;
    this.o.out({ bridge: "session", key, model: str(r.model) || null, mode: null, commands: [], clearedFrom: previousKey, carry: mark });
    this.release(c.held);
  }

  /** The clear did not happen: the chat stays on the old thread, and what was typed goes there. */
  private failClear(message: string): void {
    const c = this.clearing;
    if (!c) return;
    this.clearing = null;
    this.o.out({ bridge: "clear-failed", message });
    if (!this.closing) this.release(c.held);
  }

  private release(held: Queued[]): void {
    if (!held.length) return;
    for (const m of held) {
      if (this.turnId) this.queue.push(m);
      else {
        this.turnId = "starting";
        void this.startTurn(m.text, m.input);
      }
    }
    this.o.out({ bridge: "queued", count: this.queue.length });
  }

  private compact(): void {
    const why = this.refusal();
    if (why) return this.o.out({ bridge: "compact-refused", reason: why });
    if (!this.threadId) return this.o.out({ bridge: "error", message: "nothing to compact yet: the thread has not started" });
    // The server runs the compaction as a turn of its own (turn/started … contextCompaction … turn/completed).
    this.turnId = "compacting";
    this.compactTimer = setTimeout(() => {
      this.compactTimer = null;
      if (this.turnId !== "compacting") return;
      this.o.out({ bridge: "error", message: "the compaction did not start" });
      this.turnId = null;
      this.next();
    }, this.o.compactStartMs ?? COMPACT_START_MS);
    this.compactTimer.unref?.();
    this.o.server.call("thread/compact/start", { threadId: this.threadId }).catch((e: unknown) => {
      this.o.out({ bridge: "error", message: e instanceof Error ? e.message : String(e) });
      if (this.turnId !== "compacting") return;
      this.turnId = null;
      this.next();
    });
  }

  command(c: BridgeCommand): void {
    switch (c.cmd) {
      case "send":
        // Typed during a clear: kept in memory for the successor (D3), never sent to the old thread.
        if (this.clearing) {
          this.clearing.held.push({ text: c.text, ...(c.input ? { input: c.input } : {}) });
          this.o.out({ bridge: "queued", count: this.clearing.held.length });
        } else if (this.turnId) {
          this.queue.push({ text: c.text, ...(c.input ? { input: c.input } : {}) });
          this.o.out({ bridge: "queued", count: this.queue.length });
        } else {
          this.turnId = "starting";
          void this.startTurn(c.text, c.input);
        }
        return;
      case "approve":
      case "deny": {
        const p = this.pending.get(c.id);
        if (!p) return this.o.out({ bridge: "error", message: `no open approval ${c.id}` });
        this.pending.delete(c.id);
        this.approvalsChanged();
        const d = ACCEPT[p.method];
        this.o.server.respond(p.rpcId, { decision: c.cmd === "deny" ? d.deny : c.always ? d.always : d.once });
        this.emit({ t: "approval.resolved", id: c.id, decision: c.cmd === "approve" ? "allow" : "deny" });
        this.ix?.resolved(c.id, c.cmd === "approve" ? "allow" : "deny", c.cmd === "approve" && !!c.always);
        return;
      }
      case "steer":
        return this.steer(c.text, c.input);
      case "review": {
        if (!this.threadId) return this.o.out({ bridge: "error", message: "the thread has not started yet" });
        const target = c.target === "uncommitted" ? { type: "uncommittedChanges" } : { type: "baseBranch", branch: c.target.baseBranch };
        void this.o.server.call("review/start", { threadId: this.threadId, target }).catch((e: unknown) => this.o.out({ bridge: "error", message: e instanceof Error ? e.message : String(e) }));
        return;
      }
      case "interrupt":
        this.queue.length = 0;
        // An interrupted note turn ends the clear with it; what was typed meanwhile goes as a queue would.
        if (this.clearing?.stage === "note") {
          this.clearing.cancelled = true;
          this.clearing.held.length = 0;
        }
        if (this.threadId && this.turnId && this.turnId !== "starting" && this.turnId !== "compacting") void this.o.server.call("turn/interrupt", { threadId: this.threadId, turnId: this.turnId }).catch(() => {});
        return;
      case "answer":
        // Codex asks no structured questions over this protocol; the answer goes as the next message.
        return this.command({ cmd: "send", text: Object.entries(c.answers).map(([q, a]) => `${q} → ${a}`).join("\n") });
      case "set-model":
      case "set-mode":
        // Codex takes model and approval policy per turn (turn/start); the next turn uses them.
        return;
      case "close":
        // A clear under way is let go with the chat; its new thread (if any) goes with the app-server.
        this.closing = true;
        this.clearing = null;
        this.o.server.close();
        return;
      case "clear":
        return this.clear(c.carry);
      case "compact":
        return this.compact();
    }
  }

  /** Codex steering: add `text` to the running turn instead of queueing it. */
  steer(text: string, input?: TurnInput): void {
    if (this.clearing || !this.threadId || !this.turnId || this.turnId === "starting" || this.turnId === "compacting") return this.command({ cmd: "send", text, ...(input ? { input } : {}) });
    void this.o.server.call("turn/steer", { threadId: this.threadId, expectedTurnId: this.turnId, input: [{ type: "text", text }] }).catch((e: unknown) =>
      this.o.out({ bridge: "error", message: e instanceof Error ? e.message : String(e) }),
    );
  }

  get openApprovals(): string[] {
    return [...this.pending.keys()];
  }
  /** A turn is starting or running. */
  get isRunning(): boolean {
    return this.turnId !== null;
  }
  /** A clear is under way (its note turn, or its successor thread starting). */
  get isClearing(): boolean {
    return this.clearing !== null;
  }
}

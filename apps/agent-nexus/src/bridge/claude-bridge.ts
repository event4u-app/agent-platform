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

import { claudeReach, type OwnerCard, type TurnInput } from "../approvals.js";
import { ApprovalInterposer } from "../approvals-record.js";
import { AttachmentRefused, resolveAttachment, type Incoming } from "./attachments.js";
import { claudeState, fromClaudeLine } from "../timeline/claude.js";
import { toolSummary } from "../timeline/events.js";
import type { AsEvent } from "../timeline/events.js";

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
  | { cmd: "close"; reason?: "user" };

/** What the bridge writes; one JSON object per stdout line. */
export type BridgeOutput =
  | { bridge: "ready"; key: string; mode: PermissionMode }
  | { bridge: "queued"; count: number }
  /** What the agent reported at the start of a turn: the real session id (for a new one), model, mode, slash commands. */
  | { bridge: "session"; key: string; model: string | null; mode: string | null; commands: string[] }
  | { bridge: "exit"; code: number | null }
  | { bridge: "error"; message: string }
  /** The agent's guess at the next prompt after a turn (`--prompt-suggestions`): shown greyed in the input, never stored. */
  | { bridge: "suggestion"; text: string }
  | { event: AsEvent };

export interface ClaudeBridgeOptions {
  key: string;
  bin: string;
  configDir: string;
  /** Extra env for the agent (the profile's agent-config root when it has its own). */
  env?: Record<string, string>;
  cwd: string;
  /** Resume this session; null starts a new one. */
  sessionId: string | null;
  /** The session id is reserved but has no conversation yet (a hosted session before its first turn): start it under that id instead of resuming. */
  fresh?: boolean;
  mode: PermissionMode;
  model?: string;
  /** Ask for a predicted next prompt after each turn (`--prompt-suggestions`, Settings › Chat). */
  suggestions?: boolean;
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

export function claudeArgs(o: Pick<ClaudeBridgeOptions, "sessionId" | "fresh" | "mode" | "model" | "suggestions">): string[] {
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
  ];
}

export class ClaudeBridge {
  private child: ChildProcess | null = null;
  private buf = "";
  private readonly st = claudeState();
  private running = false;
  private readonly queue: Json[] = [];
  /** Open approval requests: id → the agent's request, for "always allow". */
  private readonly pending = new Map<string, Json>();
  private mode: PermissionMode;
  private announced = false;
  /** Written to an agent that has not said `init` yet: replayed if that agent turns out to have refused the id. */
  private unacked: Json[] = [];
  private closing = false;
  private errTail = "";
  private stderrEnded: Promise<void> = Promise.resolve();
  private readonly ix: ApprovalInterposer | null;
  /** The input of each queued message, by message. */
  private readonly inputs = new WeakMap<Json, TurnInput>();

  constructor(private o: ClaudeBridgeOptions) {
    this.mode = o.mode;
    this.ix = o.approvals === undefined ? new ApprovalInterposer({ agent: "claude", key: () => this.o.key, cwd: o.cwd, ...(o.roots?.length ? { roots: o.roots } : {}) }) : o.approvals;
  }

  /** Every event goes out through here, so the interposer sees the timeline. */
  private emit(ev: AsEvent): void {
    this.ix?.observe(ev);
    this.o.out({ event: ev });
  }

  start(): void {
    const spawn = this.o.spawn ?? nodeSpawn;
    const startedAt = Date.now();
    const child = spawn(this.o.bin, claudeArgs({ sessionId: this.o.sessionId, fresh: this.o.fresh, mode: this.mode, model: this.o.model, suggestions: this.o.suggestions }), {
      cwd: this.o.cwd,
      env: { ...process.env, ...this.o.env, CLAUDE_CONFIG_DIR: this.o.configDir },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    // An agent that ended before reading makes the write fail; its exit reports the end.
    child.stdin?.on("error", () => {});
    this.o.onSpawn?.(child.pid);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => this.onData(d));
    // The agent's own diagnostics: the events carry what the window needs; the tail is kept for a failed resume.
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (d: string) => {
      this.errTail = (this.errTail + d).slice(-1000);
    });
    this.stderrEnded = new Promise((res) => {
      if (!child.stderr) return res();
      child.stderr.on("close", () => res());
      child.stderr.on("end", () => res());
    });
    // A start that fails (binary missing) emits no exit: end the bridge here, or it waits forever.
    child.on("error", (err) => {
      this.o.out({ bridge: "error", message: err.message });
      this.o.out({ bridge: "exit", code: null });
    });
    child.on("exit", (code) => {
      const rejected = this.o.fresh && this.o.onMintRejected && code !== 0 && code !== null && !this.announced && Date.now() - startedAt < 3000;
      if (!rejected) return this.o.out({ bridge: "exit", code });
      const key = this.o.onMintRejected!();
      this.o = { ...this.o, key, sessionId: null, fresh: false, onMintRejected: undefined };
      this.errTail = "";
      this.buf = "";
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

  private onData(d: string): void {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i);
      this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let e: Json;
      try {
        e = JSON.parse(line) as Json;
      } catch {
        this.o.out({ event: { t: "unknown", kind: "unparsable" } });
        continue;
      }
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
        continue;
      }
      if (e.type === "system" && e.subtype === "init" && !this.announced) {
        this.announced = true;
        this.unacked = [];
        const [provider, account] = this.o.key.split("/");
        const commands = Array.isArray(e.slash_commands) ? (e.slash_commands as unknown[]).filter((c): c is string => typeof c === "string") : [];
        this.o.out({ bridge: "session", key: `${provider}/${account}/${String(e.session_id)}`, model: typeof e.model === "string" ? e.model : null, mode: typeof e.permissionMode === "string" ? e.permissionMode : null, commands });
        this.o.onSession?.(String(e.session_id));
      }
      for (const ev of fromClaudeLine(e, this.st)) {
        // Live, the question is asked by the control request that follows; the tool call's copy cannot be answered.
        if (e.type === "assistant" && ev.t === "question.requested") continue;
        const card = ask && ev.t === "approval.requested" ? this.ix?.cardOf(ev.id) : undefined;
        this.emit(card && ev.t === "approval.requested" ? { ...ev, card } : ev);
        if (ev.t === "turn.end") this.turnEnded();
      }
      if (ask) {
        const id = String(e.request_id);
        this.ix?.settle(id, (card) => this.pending.has(id) && (this.emit({ t: "approval.card", id, card }), this.approvalsChanged()));
      }
    }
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

  private turnEnded(): void {
    this.running = false;
    const next = this.queue.shift();
    if (next) this.dispatch(next);
    this.o.out({ bridge: "queued", count: this.queue.length });
  }

  private dispatch(msg: Json): void {
    this.running = true;
    if (!this.announced && this.o.onMintRejected) this.unacked.push(msg);
    this.write(msg);
    // The stream does not echo the user's message; the timeline shows it when it is sent.
    const content = (msg.message as Json).content;
    const blocks = Array.isArray(content) ? (content as Json[]) : [];
    const id = `local-${crypto.randomUUID()}`;
    const text = typeof content === "string" ? content : blocks.filter((b) => b.type === "text").map((b) => String(b.text)).join("\n");
    this.emit({ t: "turn", id, at: new Date().toISOString(), ...inputField(this.inputs.get(msg)) });
    this.emit({ t: "message", id, role: "user", text, images: blocks.filter((b) => b.type === "image").length });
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
        if (this.running) {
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
        this.write({ type: "control_request", request_id: crypto.randomUUID(), request: { subtype: "interrupt" } });
        if (this.pending.size) {
          for (const [id, e] of this.pending) if (((e.request ?? {}) as Json).tool_name !== "AskUserQuestion") this.ix?.resolved(id, "cancelled");
          this.pending.clear();
          this.approvalsChanged();
        }
        return;
      case "set-model":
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
        this.child?.stdin?.end();
        return;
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
  get pid(): number | null {
    return this.child?.pid ?? null;
  }
  /** The last of what the agent wrote on stderr, once its stream has ended (bounded wait). */
  async stderrTail(waitMs = 500): Promise<string> {
    await Promise.race([this.stderrEnded, new Promise((r) => setTimeout(r, waitMs).unref())]);
    return this.errTail.trim();
  }
}

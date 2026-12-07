// Generated from packages/agent-sdk by its bin/vendor.mjs. Do not edit; change the package and re-run.
/**
 * The typed client over the session contract (apps/agent-nexus/docs/contracts/session.md;
 * road-to-one-session-behind-every-door 5.4). Every operation is a call to
 * `agent-nexus … --json` or a held `agent-nexus bridge` process; the client adds
 * types and reading, never a session behaviour of its own.
 *
 * An operation Nexus does not offer yet answers `unsupported` with the roadmap
 * step that builds it. It never pretends: nothing is queued, retried or faked.
 */

import type { SessionLine } from "./contract.js";
import { readLine, readValue, type ReadResult } from "./reader.js";
import type { Channel, Runner } from "./runner.js";
import { spawnRunner } from "./spawn.js";

/** The roadmap that names the steps in `unsupported` answers. */
export const ROADMAP = "agents/roadmaps/road-to-one-session-behind-every-door.md";

export type SdkError =
  /** Nexus does not offer this yet; `step` builds it. */
  | { kind: "unsupported"; operation: string; step: string; message: string }
  /** Nexus ran and refused or failed: its exit code and what it said. */
  | { kind: "failed"; operation: string; code: number | null; message: string; stderr: string }
  /** Nexus answered something that is not the shape this client reads. */
  | { kind: "malformed"; operation: string; message: string; text: string };

export type Result<T> = { ok: true; value: T } | { ok: false; error: SdkError };

export type Provider = "claude" | "codex";
export type PermissionMode = "default" | "acceptEdits" | "plan" | "auto";
/** How a turn's text arrived when the owner did not type it. A typed turn carries none (session.md, "Input provenance"). */
export type TurnInput = { mode: "voice" | "remote" | "mcp"; seen: boolean };

/**
 * The label every message from this client carries unless the caller declares
 * another: the SDK cannot show that a person typed the text, so it is outside
 * input and never the owner's words for a consequential action. The same label
 * `agent-nexus send` puts on a message.
 */
export const OUTSIDE_INPUT: Readonly<TurnInput> = Object.freeze({ mode: "remote", seen: false });

/**
 * The label a message is sent with: the caller's mode when it is a valid outside
 * mode (`voice`, `remote`, `mcp`), else `OUTSIDE_INPUT`; `seen` is always false.
 * Never absent and never `typed`: an absent label is read as typed by the owner,
 * and `voice` with `seen: true` counts as the owner's words — any process using
 * the SDK could claim either. Pure.
 */
export function inputLabel(input: unknown): TurnInput {
  if (isObj(input) && (input.mode === "voice" || input.mode === "remote" || input.mode === "mcp") && typeof input.seen === "boolean") {
    return { mode: input.mode, seen: false };
  }
  return { ...OUTSIDE_INPUT };
}

/** One row of `sessions --json`. The named fields are the ones every row carries; the rest is passed through as Nexus wrote it. */
export interface SessionRow {
  provider: string;
  profile: string;
  sessionId: string;
  /** `provider/profile/sessionId`, the session's key. */
  key: string;
  cwd?: string | null;
  summary?: string | null;
  live?: boolean;
  mtimeMs?: number;
  status?: string;
  origin?: string;
  [field: string]: unknown;
}

export interface SessionList {
  sessions: SessionRow[];
  /** Rows Nexus wrote that lack a field every row has, with why; never dropped silently. */
  skipped: { index: number; reason: string }[];
}

export interface StartOptions {
  /** The folder to work in. */
  cwd: string;
  /** The account; default: the one Nexus routes the folder to. */
  profile?: string;
  provider?: Provider;
  /** An ACP agent by id, instead of a Claude or Codex account. */
  agent?: string;
  mode?: PermissionMode;
  model?: string;
  /** true: a worktree; false: never one; absent: the repository default. */
  worktree?: boolean;
  /** S-D8. Not offered yet: answers `unsupported` (step 4.4). */
  idempotencyKey?: string;
}

export interface ResumeOptions {
  mode?: PermissionMode | "inherit";
  model?: string;
}

/** An answer from outside the chat window: an approval allowed once or denied, or a question's answers. */
export type OutsideAnswer = { approval: string; decision: "allow" | "deny" } | { question: string; answers: Record<string, string> };

export interface AnswerAck {
  /** `applied`: it was still open and is answered now; `rejected`: see `reason`; `no-bridge`: no chat holds the session. */
  status: "applied" | "rejected" | "no-bridge";
  reason: string;
}

/** `agent-nexus send --json`'s one line (session.md, "From outside the window"). */
export interface SendAck {
  v: 1;
  op: "send";
  key: string;
  /** `chat`: through its bridge inbox; `host`: typed through the input lease; null: refused before a route. */
  via: "chat" | "host" | null;
  /** Exit 0: `delivered` or `queued` (`wait: false`); exit 1: `refused`; exit 2: `expired`. */
  status: "delivered" | "queued" | "refused" | "expired";
  reason: string;
  code?: "not_offered" | "not_open" | "lease_held" | "bad_command";
  /** The label on the delivered turn; null through a hosted terminal, which carries none. */
  input?: TurnInput | null;
  [field: string]: unknown;
}

export interface HistoryPage {
  key: string;
  provider: string;
  /** Each event as a reader takes it; a malformed one is a rejected result, kept in place. */
  events: ReadResult[];
  [field: string]: unknown;
}

/**
 * A session this client holds: the one `agent-nexus bridge` process for it. The
 * holder is the chat (session.md, "A chat belongs to its window"), so the
 * commands below go to the bridge's stdin; the bridge decides alone and answers
 * a refusal with a `{bridge:"error"}` line on the stream.
 */
export interface Session {
  /** The session's key: as asked, then the one `ready` and `session` lines name. */
  readonly key: string | null;
  /** The bridge's lines, each read as a client reads it (malformed lines included, with why). One reader only. */
  lines(): AsyncIterable<ReadResult>;
  /** Labelled `OUTSIDE_INPUT` unless `input` declares another outside label; never as typed (see `inputLabel`). */
  send(text: string, options?: { input?: TurnInput }): void;
  steer(text: string, options?: { input?: TurnInput }): void;
  /** Allows once. "Always allow" stays in the app (session.md, "One session, many doors"). */
  approve(id: string): void;
  deny(id: string, message?: string): void;
  /** Answers by question text. */
  answer(id: string, answers: Record<string, string>): void;
  interrupt(): void;
  setMode(mode: PermissionMode): void;
  setModel(model: string): void;
  /** Ends the chat on purpose and waits for the bridge to exit. */
  close(): Promise<{ code: number | null; stderr: string }>;
}

export interface Client {
  /** `limit`: rows per account (`sessions --recent N`); without it Nexus's own default of 10 applies. */
  list(options?: { provider?: Provider; limit?: number }): Promise<Result<SessionList>>;
  start(options: StartOptions): Result<Session>;
  resume(key: string, options?: ResumeOptions): Result<Session>;
  /** History pages of a session, the same events as the stream (`timeline <key> --json`). */
  history(key: string, options?: { limit?: number; before?: number }): Promise<Result<HistoryPage>>;
  /**
   * Send to a session this client does not hold (`send <key> - --json`, the text on stdin): a chat
   * through its bridge inbox, labelled `OUTSIDE_INPUT`; a hosted session typed through the input lease.
   * Refused and expired are answers (`status`), not errors. `wait: false` returns once queued.
   * Another label than `OUTSIDE_INPUT` is not offered yet (Phases 7, 8).
   */
  send(key: string, text: string, options?: { input?: TurnInput; wait?: boolean }): Promise<Result<SendAck>>;
  /** Answer from outside the chat window: approvals today (`needs allow|deny`), questions not yet (step 3.2). */
  answer(key: string, answer: OutsideAnswer): Promise<Result<AnswerAck>>;
}

export interface ClientOptions {
  /** How Nexus is reached; default `spawnRunner()` (`agent-nexus` on PATH). */
  runner?: Runner;
}

const unsupported = (operation: string, step: string, message: string): { ok: false; error: SdkError } => ({
  ok: false,
  error: { kind: "unsupported", operation, step, message: `${message} (${ROADMAP}, step ${step})` },
});

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function holdSession(channel: Channel, askedKey: string | null): Session {
  let key = askedKey;
  let reading: AsyncIterable<ReadResult> | null = null;
  const send = (cmd: Record<string, unknown>) => channel.write(JSON.stringify(cmd));
  const keyFrom = (line: SessionLine) => {
    if ("bridge" in line && (line.bridge === "ready" || line.bridge === "session") && line.key) key = line.key;
  };
  return {
    get key() {
      return key;
    },
    lines() {
      if (reading) throw new Error("a session's lines have one reader; keep the first iterator");
      reading = (async function* () {
        for await (const text of channel.lines) {
          const r = readLine(text);
          if (r.ok) keyFrom(r.line);
          yield r;
        }
      })();
      return reading;
    },
    send: (text, o) => send({ cmd: "send", text, input: inputLabel(o?.input) }),
    steer: (text, o) => send({ cmd: "steer", text, input: inputLabel(o?.input) }),
    approve: (id) => send({ cmd: "approve", id }),
    deny: (id, message) => send({ cmd: "deny", id, ...(message !== undefined ? { message } : {}) }),
    answer: (id, answers) => send({ cmd: "answer", id, answers }),
    interrupt: () => send({ cmd: "interrupt" }),
    setMode: (mode) => send({ cmd: "set-mode", mode }),
    setModel: (model) => send({ cmd: "set-model", model }),
    async close() {
      send({ cmd: "close", reason: "user" });
      channel.end();
      return channel.exited;
    },
  };
}

export function createClient(options: ClientOptions = {}): Client {
  const runner = options.runner ?? spawnRunner();

  /** Runs one `--json` call and parses its stdout, or says why it could not. */
  async function json(operation: string, args: string[]): Promise<Result<unknown>> {
    const r = await runner.run(args);
    if (r.code !== 0) {
      const said = (r.stderr || r.stdout).trim();
      return { ok: false, error: { kind: "failed", operation, code: r.code, message: said || `agent-nexus ${args[0]} exited with ${r.code}`, stderr: r.stderr } };
    }
    try {
      return { ok: true, value: JSON.parse(r.stdout) };
    } catch {
      return { ok: false, error: { kind: "malformed", operation, message: "agent-nexus did not answer JSON", text: r.stdout } };
    }
  }

  return {
    async list(o = {}) {
      const r = await json("list", ["sessions", ...(o.provider ? ["--provider", o.provider] : []), ...(o.limit !== undefined ? ["--recent", String(o.limit)] : []), "--json"]);
      if (!r.ok) return r;
      if (!Array.isArray(r.value)) return { ok: false, error: { kind: "malformed", operation: "list", message: "sessions --json is not a list", text: JSON.stringify(r.value) } };
      const sessions: SessionRow[] = [];
      const skipped: SessionList["skipped"] = [];
      r.value.forEach((row, index) => {
        const missing = isObj(row) ? ["provider", "profile", "sessionId"].filter((k) => typeof row[k] !== "string") : ["the row is not an object"];
        if (missing.length) return void skipped.push({ index, reason: isObj(row) ? `missing ${missing.join(", ")}` : missing[0]! });
        const o2 = row as Record<string, unknown>;
        sessions.push({ ...o2, key: `${o2.provider}/${o2.profile}/${o2.sessionId}` } as SessionRow);
      });
      return { ok: true, value: { sessions, skipped } };
    },

    start(o) {
      if (o.idempotencyKey !== undefined) return unsupported("start", "4.4", "start with an idempotency key is not offered yet; start without one, or wait for the key");
      const args = ["bridge", "--new", ...(o.profile ? [o.profile] : []), "--cwd", o.cwd];
      if (o.provider) args.push("--provider", o.provider);
      if (o.agent) args.push("--agent", o.agent);
      if (o.mode) args.push("--mode", o.mode);
      if (o.model) args.push("--model", o.model);
      if (o.worktree === true) args.push("--worktree");
      if (o.worktree === false) args.push("--no-worktree");
      return { ok: true, value: holdSession(runner.open(args), null) };
    },

    resume(key, o = {}) {
      const args = ["bridge", key];
      if (o.mode) args.push("--mode", o.mode);
      if (o.model) args.push("--model", o.model);
      return { ok: true, value: holdSession(runner.open(args), key) };
    },

    async history(key, o = {}) {
      const args = ["timeline", key, "--json"];
      if (o.limit !== undefined) args.push("--limit", String(o.limit));
      if (o.before !== undefined) args.push("--before", String(o.before));
      const r = await json("history", args);
      if (!r.ok) return r;
      const v = r.value;
      if (!isObj(v) || typeof v.key !== "string" || typeof v.provider !== "string" || !Array.isArray(v.events)) {
        return { ok: false, error: { kind: "malformed", operation: "history", message: "timeline --json has no key, provider and events", text: JSON.stringify(v) } };
      }
      return { ok: true, value: { ...v, key: v.key, provider: v.provider, events: v.events.map((e) => readValue({ event: e })) } };
    },

    async send(key, text, o = {}) {
      const label = inputLabel(o.input);
      if (o.input !== undefined && (label.mode !== OUTSIDE_INPUT.mode || label.seen !== OUTSIDE_INPUT.seen)) {
        return unsupported("send", "7, 8", "agent-nexus send labels every message remote and unseen; another label from outside the window is not offered yet");
      }
      const args = ["send", key, "-", "--json", ...(o.wait === false ? ["--no-wait"] : [])];
      const r = await runner.run(args, { stdin: text });
      const said = (r.stderr || r.stdout).trim();
      const failed = (): { ok: false; error: SdkError } => ({ ok: false, error: { kind: "failed", operation: "send", code: r.code, message: said || `agent-nexus send exited with ${r.code}`, stderr: r.stderr } });
      // 0 delivered or queued, 1 refused, 2 expired: each prints its line. Anything else is not the door's answer.
      if (r.code !== 0 && r.code !== 1 && r.code !== 2) return failed();
      let ack: unknown;
      try {
        ack = JSON.parse(r.stdout);
      } catch {
        // A usage error dies with a sentence and exit 1, before any line.
        if (r.code !== 0) return failed();
        return { ok: false, error: { kind: "malformed", operation: "send", message: "send did not answer JSON", text: r.stdout } };
      }
      const exitOf: Record<string, number> = { delivered: 0, queued: 0, refused: 1, expired: 2 };
      if (!isObj(ack) || ack.op !== "send" || typeof ack.status !== "string" || exitOf[ack.status] !== r.code) {
        return { ok: false, error: { kind: "malformed", operation: "send", message: `send --json is not a door answer matching exit ${r.code}`, text: r.stdout } };
      }
      return { ok: true, value: { ...ack, reason: String(ack.reason ?? "") } as SendAck };
    },

    async answer(key, a) {
      if ("question" in a) return unsupported("answer", "3.2", "answering a question from outside the chat window is not offered yet; only approvals are");
      const r = await runner.run(["needs", a.decision, key, a.approval, "--json"]);
      // Exit 2: Nexus ran and did not apply it; the ack on stdout says why.
      if (r.code !== 0 && r.code !== 2) {
        return { ok: false, error: { kind: "failed", operation: "answer", code: r.code, message: (r.stderr || r.stdout).trim() || `needs ${a.decision} exited with ${r.code}`, stderr: r.stderr } };
      }
      let ack: unknown;
      try {
        ack = JSON.parse(r.stdout);
      } catch {
        return { ok: false, error: { kind: "malformed", operation: "answer", message: "needs did not answer JSON", text: r.stdout } };
      }
      if (!isObj(ack) || !["applied", "rejected", "no-bridge"].includes(ack.status as string)) {
        return { ok: false, error: { kind: "malformed", operation: "answer", message: "needs --json has no status", text: r.stdout } };
      }
      return { ok: true, value: { status: ack.status as AnswerAck["status"], reason: String(ack.reason ?? "") } };
    },
  };
}

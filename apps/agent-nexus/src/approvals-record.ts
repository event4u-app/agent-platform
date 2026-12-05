/**
 * The interposer at the three approval points (roadmap
 * road-to-one-harness-under-every-product.md 4.1, H2): every approval request
 * of the Claude, Codex and ACP bridges is classified by the harness and written
 * to the approvals record. Recording only: the request reaches the person as
 * before and only the person answers it.
 *
 * The record (`<root>/approvals/approvals.jsonl`, store `approvals`): one line
 * per request once its card is final, one per answer. Every line passes the
 * store guard (`cleanJson`); while the guard does not work, the line is held in
 * its quarantine and replayed here once it works again.
 */

import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { intendQuote, lossFromStatus, ownerCard, statusPaths, classifyRequest, type OwnerCard, type OwnerTurn, type Reach, type TurnInput } from "./approvals.js";
import { ROOT } from "./profiles.js";
import { cleanJson, onRearm } from "./store-guard.js";
import type { AsEvent } from "./timeline/events.js";
import { nextTaint, taintEvent, classify, type Taint } from "./vendor/harness/index.js";

export const APPROVALS_STORE = "approvals";
/** The record is rotated to `approvals.jsonl.1` past this size; one older file is kept. */
export const APPROVALS_MAX_BYTES = 4 * 1024 * 1024;

export const approvalsFile = (root: string = ROOT) => path.join(root, "approvals", "approvals.jsonl");

export type BridgeAgent = "claude" | "codex" | "acp";

export interface RequestedRecord {
  v: 1;
  kind: "requested";
  at: string;
  key: string;
  agent: BridgeAgent;
  id: string;
  card: OwnerCard;
  reasons: string[];
  taint: Taint;
  /** How long classifying took, in milliseconds (4.1: the interposer adds no noticeable latency). */
  classifyMs: number;
}

export interface ResolvedRecord {
  v: 1;
  kind: "resolved";
  at: string;
  key: string;
  agent: BridgeAgent;
  id: string;
  decision: "allow" | "deny" | "cancelled";
  always: boolean;
  /** From the request to the answer. */
  waitedMs: number | null;
}

export type ApprovalRecord = RequestedRecord | ResolvedRecord;

function appendLine(file: string, line: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    if (fs.statSync(file).size > APPROVALS_MAX_BYTES) fs.renameSync(file, `${file}.1`);
  } catch {
    // no file yet
  }
  fs.appendFileSync(file, line + "\n", { mode: 0o600 });
}

/** Append one record through the store guard; while the guard fails, it is held (nothing written here). */
export function appendApproval(rec: ApprovalRecord, root: string = ROOT): void {
  const clean = cleanJson(APPROVALS_STORE, rec);
  if (clean === null) return;
  appendLine(approvalsFile(root), JSON.stringify(clean));
}

// A held record is the JSON text of the whole record; it passed the guard again before this runs.
onRearm(APPROVALS_STORE, (text) => {
  try {
    appendLine(approvalsFile(), text);
  } catch {
    // the record is a log; a replay that cannot write is dropped
  }
});

/** Every record, oldest first (the rotated file, then the current one); unreadable lines are skipped. */
export function readApprovals(root: string = ROOT): ApprovalRecord[] {
  const out: ApprovalRecord[] = [];
  for (const f of [`${approvalsFile(root)}.1`, approvalsFile(root)]) {
    let text = "";
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line) as ApprovalRecord);
      } catch {
        // a half-written line
      }
    }
  }
  return out;
}

/** `git status` of a folder: its repository root and the porcelain lines, or null when it is not a repository. */
export type StatusReader = (cwd: string, done: (r: { top: string; lines: string[] } | null) => void) => void;

export const gitStatus: StatusReader = (cwd, done) => {
  if (!fs.existsSync(cwd)) return done(null);
  execFile("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { timeout: 5000 }, (err, top) => {
    if (err) return done(null);
    execFile("git", ["-C", cwd, "status", "--porcelain=v1", "--untracked-files=all"], { timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (err2, out) => {
      if (err2) return done(null);
      done({ top: top.trim(), lines: out.split("\n").filter(Boolean) });
    });
  });
};

export interface InterposerOptions {
  agent: BridgeAgent;
  /** The session key; read at each record, since a new session learns its id later. */
  key: () => string;
  cwd: string;
  /** Where records go; default: the approvals record under the state folder. */
  write?: (rec: ApprovalRecord) => void;
  status?: StatusReader;
  now?: () => number;
}

interface Open {
  card: OwnerCard;
  tool: string;
  input: Record<string, unknown>;
  summary: string;
  reach: Reach | null;
  quote?: string;
  at: number;
  reasons: string[];
  classifyMs: number;
  recorded: boolean;
}

/**
 * Watches one bridge's timeline (owner turns, tool calls) and each approval
 * request. Never answers, delays or drops anything: a failure inside is
 * swallowed so the request still reaches the person unchanged.
 */
export class ApprovalInterposer {
  private readonly turns: OwnerTurn[] = [];
  private nextInput: TurnInput | undefined;
  private taint: Taint = "clean";
  private quote: string | undefined;
  private readonly inputs = new Map<string, Record<string, unknown>>();
  private readonly open = new Map<string, Open>();
  private readonly write: (rec: ApprovalRecord) => void;
  private readonly status: StatusReader;
  private readonly now: () => number;

  constructor(private readonly o: InterposerOptions) {
    this.write = o.write ?? ((r) => appendApproval(r));
    this.status = o.status ?? gitStatus;
    this.now = o.now ?? Date.now;
  }

  /** The owner turns seen so far, for tests and the quote check. */
  get ownerTurns(): readonly OwnerTurn[] {
    return this.turns;
  }

  /** Every event the bridge emits passes here (before it is written out); it is returned as it came. */
  observe(e: AsEvent): void {
    try {
      if (e.t === "turn") {
        this.nextInput = e.input;
        this.quote = undefined;
      } else if (e.t === "message" && e.role === "user") {
        this.turns.push({ text: e.text, ...(this.nextInput ? { input: this.nextInput } : {}) });
        this.nextInput = undefined;
        this.taint = nextTaint(this.taint, { kind: "owner" });
      } else if (e.t === "tool.started") {
        this.inputs.set(e.id, e.input);
        const command = typeof e.input.command === "string" ? e.input.command : "";
        const q = command ? intendQuote(command) : null;
        if (q) this.quote = q;
        this.taint = nextTaint(this.taint, taintEvent(classify({ tool: e.name, input: e.input }, { project: this.o.cwd, cwd: this.o.cwd })));
      }
    } catch {
      // watching never breaks the stream
    }
  }

  /**
   * One approval request: its card, computed before the request is shown.
   * `input` empty (ACP sends the call's input with the tool call, not with the
   * request): the tool call's own input is used. Returns null when classifying
   * failed; the request then goes out as before, without a card.
   */
  request(id: string, tool: string, summary: string, input: Record<string, unknown>, reach: Reach | null): OwnerCard | null {
    try {
      const started = performance.now();
      const used = Object.keys(input).length ? input : (this.inputs.get(id) ?? input);
      const card = ownerCard({ tool, summary, input: used, cwd: this.o.cwd, reach, taint: this.taint, ...(this.quote ? { quote: this.quote } : {}), turns: this.turns });
      const reasons = classifyRequest({ tool, input: used, cwd: this.o.cwd }).reasons;
      const classifyMs = performance.now() - started;
      this.open.set(id, { card, tool, input: used, summary, reach, ...(this.quote ? { quote: this.quote } : {}), at: this.now(), reasons, classifyMs, recorded: false });
      return card;
    } catch {
      return null;
    }
  }

  /**
   * After the request went out: the record is written, at once when the card
   * is final, else once the loss lookup answered. `update` is told a card that
   * changed while the request is still open.
   */
  settle(id: string, update: (card: OwnerCard) => void): void {
    const op = this.open.get(id);
    if (!op) return;
    if (op.card.lossState !== "computing") return this.record(id);
    this.status(this.o.cwd, (st) => {
      try {
        const cur = this.open.get(id);
        if (!cur) return;
        const c = classifyRequest({ tool: cur.tool, input: cur.input, cwd: this.o.cwd });
        const paths = st ? statusPaths(c, st.top) : null;
        const base = { tool: cur.tool, summary: cur.summary, input: cur.input, cwd: this.o.cwd, reach: cur.reach, taint: this.taint, ...(cur.quote ? { quote: cur.quote } : {}), turns: this.turns };
        const card = st && paths ? ownerCard({ ...base, loss: lossFromStatus(paths, st.lines) }) : ownerCard({ ...base, lossFailed: true });
        cur.card = card;
        if (!cur.recorded) update(card);
        this.record(id);
      } catch {
        // the record is a log; the person already has the request
      }
    });
  }

  private record(id: string): void {
    const op = this.open.get(id);
    if (!op || op.recorded) return;
    op.recorded = true;
    try {
      this.write({ v: 1, kind: "requested", at: new Date(op.at).toISOString(), key: this.o.key(), agent: this.o.agent, id, card: op.card, reasons: op.reasons, taint: this.taint, classifyMs: Math.round(op.classifyMs * 1000) / 1000 });
    } catch {
      // a full disk never blocks an approval
    }
  }

  /** The person answered (or the turn ended with the request open). */
  resolved(id: string, decision: ResolvedRecord["decision"], always = false): void {
    const op = this.open.get(id);
    this.open.delete(id);
    if (op && !op.recorded) {
      this.open.set(id, op);
      this.record(id);
      this.open.delete(id);
    }
    try {
      this.write({ v: 1, kind: "resolved", at: new Date(this.now()).toISOString(), key: this.o.key(), agent: this.o.agent, id, decision, always, waitedMs: op ? this.now() - op.at : null });
    } catch {
      // as above
    }
  }

  /** The card of an open request, for the Needs-you items. */
  cardOf(id: string): OwnerCard | undefined {
    return this.open.get(id)?.card;
  }
}

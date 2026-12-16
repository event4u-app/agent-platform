/**
 * The interposer at the three approval points (roadmap
 * road-to-one-harness-under-every-product.md 4.1, H2): every approval request
 * of the Claude, Codex and ACP bridges is classified by the harness and written
 * to the approvals record. Recording only: the request reaches the person as
 * before and only the person answers it.
 *
 * The record (`<root>/approvals/approvals.jsonl`, store `approvals`): one line
 * per request once its card is final, one per answer, and one per browser write
 * whose response never came (browser roadmap 4.4). A line holds no command
 * text, no summary and no quote: only the classification (class, verbs, target
 * class and source, loss counts, doubts) and a hash of the command to correlate
 * requests. Every line still passes the store guard; while the guard does not
 * work the line is not written and not held anywhere, like daemon output: a
 * quarantine copy would keep text this record never stores.
 */

import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

import { intendQuote, lossFolder, lossFromStatus, ownerCard, realFolder, statusPaths, classifyRequest, type BrowserCard, type Doubt, type LossCount, type LossState, type OwnerCard, type OwnerTurn, type Reach, type TurnInput } from "./approvals.js";
import { BrowserSessionGate, type BrowserSessionOptions, type UncertainWrite } from "./browser-gate.js";
import { isProviderId } from "./providers.js";
import { withFileLockSync } from "./locks.js";
import { ROOT } from "./profiles.js";
import { cleanJson, refuseSecrets, StoreRefused } from "./store-guard.js";
import type { AsEvent } from "./timeline/events.js";
import { browserTool, nextTaint, taintEvent, classify, type EffectClass, type Taint, type TargetClass, type TargetSource, type VerdictKind, type Verb } from "./vendor/harness/index.js";

export const APPROVALS_STORE = "approvals";
/** The record is rotated to `approvals.jsonl.1` past this size; one older file is kept. */
export const APPROVALS_MAX_BYTES = 4 * 1024 * 1024;

export const approvalsFile = (root: string = ROOT) => path.join(root, "approvals", "approvals.jsonl");

export type BridgeAgent = "claude" | "codex" | "acp";

/** A request as recorded: the card's classification without any text from the command or the turn. */
export interface RequestedRecord {
  v: 2;
  kind: "requested";
  at: string;
  key: string;
  agent: BridgeAgent;
  id: string;
  /** The tool's name when it is a plain identifier; anything else (an ACP title) is `other`. */
  tool: string;
  /** The first 16 hex digits of the command's SHA-256, to correlate requests; never the command. */
  commandHash: string;
  class: EffectClass;
  verbs: Verb[];
  target: { class: TargetClass; source: TargetSource };
  loss: LossCount | null;
  lossState: LossState;
  undoable: OwnerCard["undoable"];
  quote: { found: boolean; mode?: NonNullable<OwnerCard["quote"]>["mode"]; echoed?: true } | null;
  doubt: Doubt[];
  reach: Reach | null;
  shadow: VerdictKind;
  taint: Taint;
  /** How long classifying took, in milliseconds (4.1: the interposer adds no noticeable latency). */
  classifyMs: number;
  /** A browser tool call: the browser gate's decision (origins, classes, verdict, counts; never page text or values). */
  browser?: BrowserCard;
}

export interface ResolvedRecord {
  v: 2;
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

/** A browser write whose response never came (4.4, BD14): its effect is never replayed. Origin, verb and class only. */
export interface UncertainRecord {
  v: 2;
  kind: "uncertain";
  at: string;
  key: string;
  agent: BridgeAgent;
  id: string;
  browser: Omit<UncertainWrite, "id">;
}

export type ApprovalRecord = RequestedRecord | ResolvedRecord | UncertainRecord;

/** The command a request is about, for its hash: the shell line, or the input as JSON. */
const commandText = (input: Record<string, unknown>, summary: string): string =>
  typeof input.command === "string" ? input.command : Array.isArray(input.command) ? JSON.stringify(input.command) : Object.keys(input).length ? JSON.stringify(input) : summary;

export const commandHash = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;

/** The record of a request: the card's classification, no text from the command, the summary or the quote. Pure. */
export function requestedRecord(o: { at: string; key: string; agent: BridgeAgent; id: string; card: OwnerCard; command: string; taint: Taint; classifyMs: number }): RequestedRecord {
  const c = o.card;
  return {
    v: 2,
    kind: "requested",
    at: o.at,
    key: o.key,
    agent: o.agent,
    id: o.id,
    tool: TOOL_NAME.test(c.tool) ? c.tool : "other",
    commandHash: commandHash(o.command),
    class: c.class,
    verbs: c.verbs,
    target: { class: c.target.class, source: c.target.source },
    loss: c.loss,
    lossState: c.lossState,
    undoable: c.undoable,
    quote: c.quote ? { found: c.quote.found, ...(c.quote.mode ? { mode: c.quote.mode } : {}), ...(c.quote.echoed ? { echoed: true as const } : {}) } : null,
    doubt: c.doubt,
    reach: c.reach,
    shadow: c.shadow,
    taint: o.taint,
    classifyMs: o.classifyMs,
    ...(c.browser ? { browser: c.browser } : {}),
  };
}

/** A line waiting for its write: already through the store guard. */
interface Pending {
  line: string;
  maxBytes: number;
}

/** Past this many lines for one file the batch is written at once, so a loop that never yields holds little. */
const PENDING_CAP = 256;
const pending = new Map<string, Pending[]>();
let flushScheduled = false;
let exitHooked = false;

/**
 * Lines appended to one file under one lock: the rotation is checked before
 * every line from a size counted along (`> maxBytes`: the file moves to `.1`,
 * one older file is kept), and each run of lines between two rotations is one
 * append of whole lines. Under the lock two writers never rotate twice over
 * one file nor interleave half lines.
 */
function appendLines(file: string, lines: readonly Pending[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  withFileLockSync(file, () => {
    let size = 0;
    try {
      size = fs.statSync(file).size;
    } catch {
      // no file yet
    }
    let chunk = "";
    for (const p of lines) {
      if (size > p.maxBytes) {
        if (chunk) fs.appendFileSync(file, chunk, { mode: 0o600 });
        chunk = "";
        fs.renameSync(file, `${file}.1`);
        size = 0;
      }
      const text = p.line + "\n";
      chunk += text;
      size += Buffer.byteLength(text);
    }
    if (chunk) fs.appendFileSync(file, chunk, { mode: 0o600 });
  });
}

/**
 * Write every line still waiting. Runs once the tick that appended them is
 * over, before any read of the record and when the process exits. A batch that
 * cannot be written (a full disk, a lock that never frees) is dropped, as a
 * single line was before: an approval is never held up by its record.
 */
export function flushApprovals(): void {
  flushScheduled = false;
  for (const [file, lines] of [...pending]) {
    pending.delete(file);
    try {
      appendLines(file, lines);
    } catch {
      // as above
    }
  }
}

function queueLine(file: string, line: string, maxBytes: number): void {
  const lines = pending.get(file) ?? [];
  lines.push({ line, maxBytes });
  pending.set(file, lines);
  if (!exitHooked) {
    exitHooked = true;
    process.on("exit", flushApprovals);
  }
  if (lines.length >= PENDING_CAP) return flushApprovals();
  if (!flushScheduled) {
    flushScheduled = true;
    setImmediate(flushApprovals);
  }
}

/**
 * Append one record through the store guard. The guard is asked at once and
 * without a quarantine: while it does not work the record is skipped, never
 * held. What passes waits for the end of the tick and is written with the other
 * lines of that tick (file lock, rotation, append), off the request's path.
 */
export function appendApproval(rec: ApprovalRecord, root: string = ROOT, maxBytes: number = APPROVALS_MAX_BYTES): void {
  let text = JSON.stringify(rec);
  try {
    refuseSecrets(APPROVALS_STORE, text);
  } catch (err) {
    if (!(err instanceof StoreRefused) || err.refusal.reason !== "secret-found") return;
    // The guard just answered, so this redacts rather than holds; null is skipped all the same.
    const clean = cleanJson(APPROVALS_STORE, rec);
    if (clean === null) return;
    text = JSON.stringify(clean);
  }
  queueLine(approvalsFile(root), text, maxBytes);
}

/** Every record, oldest first (the rotated file, then the current one); lines still waiting are written first; unreadable lines are skipped. */
export function readApprovals(root: string = ROOT): ApprovalRecord[] {
  flushApprovals();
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

/**
 * `git status` of a folder: its repository root and the NUL-separated porcelain
 * output (`-z`: names unquoted; `--ignored`: ignored files listed too), or null
 * when it is not a repository or git failed.
 */
export type StatusReader = (cwd: string, done: (r: { top: string; out: string } | null) => void) => void;

export const gitStatus: StatusReader = (cwd, done) => {
  if (!fs.existsSync(cwd)) return done(null);
  execFile("git", ["-C", cwd, "rev-parse", "--show-toplevel"], { timeout: 5000 }, (err, top) => {
    if (err) return done(null);
    execFile("git", ["-C", cwd, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored"], { env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }, timeout: 10_000, maxBuffer: 8 * 1024 * 1024 }, (err2, out) => {
      if (err2) return done(null);
      done({ top: top.trim(), out });
    });
  });
};

export interface InterposerOptions {
  agent: BridgeAgent;
  /** The session key; read at each record, since a new session learns its id later. */
  key: () => string;
  cwd: string;
  /** The other checkouts the session reaches (projects 2.4): its launch record's reach without `cwd`. */
  roots?: readonly string[];
  /** Where records go; default: the approvals record under the state folder. */
  write?: (rec: ApprovalRecord) => void;
  status?: StatusReader;
  now?: () => number;
  /**
   * The provider echoes or replays user text (Codex items, ACP chunks, a
   * reopened thread): only turns the bridge recorded with {@link ApprovalInterposer.sent}
   * count as the owner's; every other user message is echoed.
   */
  echoes?: boolean;
  /**
   * The session's browser context (leg, account). Default: the account read
   * from the session key (`provider/account/…`), the public leg, the account's
   * agent seat as the origin list.
   */
  browser?: BrowserSessionOptions;
}

interface Open {
  card: OwnerCard;
  tool: string;
  input: Record<string, unknown>;
  summary: string;
  reach: Reach | null;
  quote?: string;
  at: number;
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
  /** Turns the bridge sent in this run, by turn id, with how they arrived. */
  private readonly sentTurns = new Map<string, TurnInput | undefined>();
  private taint: Taint = "clean";
  private quote: string | undefined;
  private readonly inputs = new Map<string, Record<string, unknown>>();
  private readonly open = new Map<string, Open>();
  private readonly write: (rec: ApprovalRecord) => void;
  private readonly status: StatusReader;
  private readonly now: () => number;
  private browserGate: BrowserSessionGate | null = null;

  constructor(private readonly o: InterposerOptions) {
    this.write = o.write ?? ((r) => appendApproval(r));
    this.status = o.status ?? gitStatus;
    this.now = o.now ?? Date.now;
  }

  /** The session's browser gate, made at its first browser call. */
  private browser(): BrowserSessionGate {
    if (!this.browserGate) {
      let opts: BrowserSessionOptions = this.o.browser ?? {};
      if (!this.o.browser) {
        const [provider, account] = this.o.key().split("/");
        if (provider && account && isProviderId(provider)) opts = { provider, account };
      }
      this.browserGate = new BrowserSessionGate({ project: this.o.cwd, ...opts });
    }
    return this.browserGate;
  }

  /** The browser decision for a call (cached per id), or null when it is no browser tool. */
  private browserCard(id: string, tool: string, input: Record<string, unknown>): BrowserCard | null {
    if (!browserTool(tool, input)) return null;
    const g = this.browser();
    return (g.decisionOf(id) ?? g.decide(id, tool, input, { taint: this.taint }))?.card ?? null;
  }

  /** Calls started without an answer: their response is not coming. Each becomes an uncertain line. */
  private dropUnanswered(): void {
    if (!this.browserGate) return;
    for (const id of this.browserGate.unanswered()) {
      const u = this.browserGate.finished(id, "none", new Date(this.now()).toISOString());
      if (!u) continue;
      const { id: _id, ...browser } = u;
      try {
        this.write({ v: 2, kind: "uncertain", at: new Date(this.now()).toISOString(), key: this.o.key(), agent: this.o.agent, id, browser });
      } catch {
        // a full disk never blocks a turn
      }
    }
  }

  /**
   * The agent ended (the bridge's exit): a browser call it started and never
   * answered will not be answered now, so it is uncertain from this moment, not
   * from a next owner turn that may never come (4.4). Once per call.
   */
  end(): void {
    try {
      this.dropUnanswered();
    } catch {
      // the exit is said either way
    }
  }

  /** The owner turns seen so far, for tests and the quote check. */
  get ownerTurns(): readonly OwnerTurn[] {
    return this.turns;
  }

  /** The bridge sends a turn with this id (before it emits it); `input` absent: typed. */
  sent(id: string, input?: TurnInput): void {
    this.sentTurns.set(id, input && input.mode !== "typed" ? input : undefined);
  }

  /** Every event the bridge emits passes here (before it is written out); it is returned as it came. */
  observe(e: AsEvent): void {
    try {
      if (e.t === "turn") {
        this.nextInput = e.input;
        this.quote = undefined;
        this.dropUnanswered();
        this.browserGate?.ownerTurn();
      } else if (e.t === "message" && e.role === "user") {
        if (this.o.echoes) {
          const own = this.sentTurns.has(e.id);
          const input = this.sentTurns.get(e.id);
          this.sentTurns.delete(e.id);
          this.turns.push(own ? { text: e.text, ...(input ? { input } : {}) } : { text: e.text, echoed: true });
        } else this.turns.push({ text: e.text, ...(this.nextInput ? { input: this.nextInput } : {}) });
        this.nextInput = undefined;
        this.taint = nextTaint(this.taint, { kind: "owner" });
        this.browserGate?.ownerTurn();
      } else if (e.t === "tool.started") {
        this.inputs.set(e.id, e.input);
        const command = typeof e.input.command === "string" ? e.input.command : "";
        const q = command ? intendQuote(command) : null;
        if (q) this.quote = q;
        if (this.browserCard(e.id, e.name, e.input)) this.browser().started(e.id);
        this.taint = nextTaint(this.taint, taintEvent(classify({ tool: e.name, input: e.input }, { project: this.o.cwd, cwd: this.o.cwd, ...(this.o.roots?.length ? { roots: [...this.o.roots] } : {}) })));
      } else if (e.t === "tool.finished") {
        this.browserGate?.finished(e.id, e.ok ? "ok" : "error");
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
      const card = ownerCard({ tool, summary, input: used, cwd: this.o.cwd, ...(this.o.roots?.length ? { roots: this.o.roots } : {}), reach, taint: this.taint, ...(this.quote ? { quote: this.quote } : {}), turns: this.turns });
      try {
        const b = this.browserCard(id, tool, used);
        if (b) card.browser = b;
      } catch {
        // the card goes out without the browser part
      }
      const classifyMs = performance.now() - started;
      this.open.set(id, { card, tool, input: used, summary, reach, ...(this.quote ? { quote: this.quote } : {}), at: this.now(), classifyMs, recorded: false });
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
    // J7: the lookup runs in the checkout the delete lands in, which a reached root may be.
    const roots = this.o.roots ?? [];
    const target = lossFolder(classifyRequest({ tool: op.tool, input: op.input, cwd: this.o.cwd, roots }), this.o.cwd, roots) ?? this.o.cwd;
    this.status(target, (st) => {
      try {
        const cur = this.open.get(id);
        if (!cur) return;
        // git prints the real path; a short name or a symlinked cwd is resolved so the two compare.
        const real = (p: string) => realFolder(p, fs.realpathSync.native);
        const cwd = real(this.o.cwd);
        const realRoots = roots.map(real);
        const c = classifyRequest({ tool: cur.tool, input: cur.input, cwd, roots: realRoots });
        const paths = st ? statusPaths(c, real(st.top)) : null;
        const base = { tool: cur.tool, summary: cur.summary, input: cur.input, cwd, roots: realRoots, reach: cur.reach, taint: this.taint, ...(cur.quote ? { quote: cur.quote } : {}), turns: this.turns };
        let card: OwnerCard;
        try {
          card = st && paths ? ownerCard({ ...base, loss: lossFromStatus(paths, st.out) }) : ownerCard({ ...base, lossFailed: true });
        } catch {
          // A status that does not parse is no fact: said as not computed, never left computing.
          card = ownerCard({ ...base, lossFailed: true });
        }
        if (cur.card.browser) card.browser = cur.card.browser;
        cur.card = card;
        if (!cur.recorded) update(card);
      } catch {
        // the person already has the request; the record below is still written
      }
      this.record(id);
    });
  }

  private record(id: string): void {
    const op = this.open.get(id);
    if (!op || op.recorded) return;
    op.recorded = true;
    try {
      this.write(requestedRecord({ at: new Date(op.at).toISOString(), key: this.o.key(), agent: this.o.agent, id, card: op.card, command: commandText(op.input, op.summary), taint: this.taint, classifyMs: Math.round(op.classifyMs * 1000) / 1000 }));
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
      this.write({ v: 2, kind: "resolved", at: new Date(this.now()).toISOString(), key: this.o.key(), agent: this.o.agent, id, decision, always, waitedMs: op ? this.now() - op.at : null });
    } catch {
      // as above
    }
  }

  /** The card of an open request, for the Needs-you items. */
  cardOf(id: string): OwnerCard | undefined {
    return this.open.get(id)?.card;
  }
}

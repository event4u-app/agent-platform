/**
 * `agent-nexus bridge <session> [--mode M] [--model M]` and
 * `agent-nexus bridge --new [profile] [--provider P] --cwd DIR` — the chat
 * view's connection to one session (ADR-009). JSON lines both ways: commands on
 * stdin, `{event}` / `{bridge}` lines on stdout.
 *
 * `agent-nexus timeline <session> [--json] [--limit N] [--before N] [--from N] [--if-rev REV]` — the
 * same session's history, read-only (ADR-010). A page counts drawn rows, not events.
 * `--json` names the transcript's `rev`; `--if-rev` with that rev answers `{unchanged: true}` unread.
 * Any part of a conversation across clears reads the whole chain, a `cleared` notice between parts and a
 * `part-missing` one for a part that is gone (road-to-a-window-that-keeps-its-conversation 2.1, 2.3).
 * `timeline <session> --image ID [--index N] --json`: one image of a user message, on demand.
 */

import { sessionAgentConfigEnv } from "../agent-config-root.js";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as path from "node:path";
import * as readline from "node:readline";

import { ClaudeBridge, PERMISSION_MODES, type BridgeCommand, type BridgeOutput, type PermissionMode, type Successor } from "../bridge/claude-bridge.js";
import { AppServer, CodexBridge } from "../bridge/codex-bridge.js";
import { AcpBridge, spawnAcp } from "../bridge/acp-bridge.js";
import { findAcpSession, parseAcpKey, recordAcpSession } from "../acp-sessions.js";
import { recordAcpUnknown } from "../acp-unknown.js";
import { recordAcpCapabilities } from "../acp-capabilities.js";
import { agentSearchPath } from "../agent-path.js";
import { CLASS_LABEL, findAgent, type Agent } from "../agents.js";
import { cleanStaging, MAX_ATTACHMENT_BYTES, sniffImage, stagingDir } from "../bridge/attachments.js";
import { bridgeApplier, clipBlobPath, drainInbox, type DraftOut } from "../bridge/inbox.js";
import { clearPending, writePending, type PendingFile, type PendingItem } from "../bridge/pending.js";
import { liveSessions } from "../api.js";
import { appendEvent, bridgeLineage, childrenOf, clearedRecord, eventFile, lastHookCwd, readEvents } from "../hooks.js";
import { SUBAGENT_STALE_MS } from "../hook-intake.js";
import { InputLeases, LeaseHeld, type Holder } from "../host/lease.js";
import { TmuxHost, type HostedRow, type HostedSession } from "../host/tmux-host.js";
import { judgeOf, JUDGE_STAYS } from "../host/judge.js";
import { logDebug } from "../debug-log.js";
import { inheritedMode } from "../bridge/permission-mode.js";
import { restoreAfterChat } from "./view.js";
import { hostedBrowserConfig } from "../agent-seat-session.js";
import { configDir, die, readBinaryPath, readPromptSuggestions, requireProfile, ROOT } from "../profiles.js";
import { provider as providerOf, type ProviderId } from "../providers.js";
import { codexSessionMeta, readSessionHeader } from "../sessions.js";
import { findClaudeImage, fromClaudeText, readClaudeTranscript } from "../timeline/claude.js";
import { readConfined, sessionFolder, subagentTranscript } from "../lineage.js";
import { workflowAgentTranscript } from "../workflows.js";
import * as fs from "node:fs";
import { fromCodexThread } from "../timeline/codex.js";
import type { AsEvent } from "../timeline/events.js";
import { DEFAULT_PAGE, page, redactEvents } from "../timeline/page.js";
import { timelineReaderId } from "../timeline/reader-id.js";
import { engineTimeline } from "../engine/client.js";
import { engineAddress } from "../protocol/messages.js";

export { drawsRow, page, redactEvents, type Page } from "../timeline/page.js";
import { resolveSession } from "./library.js";
import { vaultDir } from "../library.js";
import { readClearedEdges } from "../conversation-edges.js";
import { chainEvents, type ChainPart } from "../timeline/chain.js";
import type { Conversation } from "../vendor/agent-core/index.js";
import { resolveDir } from "./routing.js";
import { ownReach } from "../continuation-reach.js";
import { reachArgs } from "../reach-args.js";
import { bindSession, moveLaunch, unbindSession, defaultLivenessDeps, deleteLaunch, deriveStatus, findLaunch, gatherLiveness, LaunchWriter, REACH_ENV, reachFromEnv, reachRoots, recordResumeError, refreshLaunch } from "../launches.js";
import { launchFile, pruneLaunches, transcriptOf } from "./launches.js";
import { askedTree, madeLine, newWorktree, placeStart, treeOptions } from "../start-choice.js";
import { sessionEnvironmentOverlay } from "../environment-session.js";
import { sessionsSharing, sharedLine } from "./worktree-default.js";

export const LEASE_RENEW_MS = 5_000;
/** A resume that is still alive this long after it started worked; a failure before it is recorded. */
export const RESUME_GRACE_MS = 5_000;
const INBOX_POLL_MS = 300;

export interface Target {
  key: string;
  provider: ProviderId;
  account: string;
  sessionId: string | null;
  cwd: string;
  transcript: string | null;
}

/** A session id or key → where it lives and runs; why not, for a caller that must not exit (the MCP server). */
export function findTarget(arg: string): Target | { error: string } {
  const s = resolveSession(arg);
  if (!s) return { error: `no Claude or Codex session ${arg}` };
  const [provider, account, sessionId] = s.key.split("/") as [ProviderId, string, string];
  const events = provider === "claude" ? readEvents(eventFile(ROOT, provider, account)) : [];
  // A Codex rollout carries its folder in `session_meta.payload.cwd`; a Claude transcript on its lines.
  const start = (provider === "codex" ? (codexSessionMeta(s.files.transcript)?.cwd ?? null) : null) ?? readSessionHeader(s.files.transcript).cwd;
  const cwd = lastHookCwd(events, sessionId) ?? start;
  if (!cwd) return { error: `${s.key} names no folder` };
  return { key: s.key, provider, account, sessionId, cwd, transcript: s.files.transcript };
}

/** A session id or key → where it lives and runs. */
export function target(arg: string): Target {
  const t = findTarget(arg);
  if ("error" in t) die(t.error);
  return t;
}

/** A hosted Claude session before its first turn has no transcript yet; the host registry knows its account and folder. Pure. */
export function hostedTarget(key: string, hosted: readonly Pick<HostedSession, "key" | "provider" | "account" | "sessionId" | "cwd">[]): Target | null {
  const h = hosted.find((s) => s.key === key);
  if (!h || h.provider !== "claude") return null;
  return { key: h.key, provider: "claude", account: h.account, sessionId: h.sessionId, cwd: h.cwd, transcript: null };
}

/** The bridge cannot start on `key`: say why on stdout (the app reads only stdout) and give a parked window its program back. */
function refuse(key: string, message: string): void {
  logDebug({ kind: "bridge", what: "refused", key, ok: false, error: message });
  process.stdout.write(JSON.stringify({ bridge: "error", message }) + "\n");
  restoreAfterChat(key);
  process.exitCode = 1;
}

async function codexHistory(t: Target, spawn?: Parameters<typeof AppServer.spawn>[2]): Promise<AsEvent[]> {
  const server = AppServer.spawn(readBinaryPath("codex") ?? providerOf("codex").binary, configDir("codex", t.account), spawn);
  try {
    await server.initialize();
    const r = await server.call("thread/read", { threadId: t.sessionId, includeTurns: true });
    return fromCodexThread(r);
  } finally {
    server.close();
  }
}

/** How much of a subagent's transcript `timeline --subagent` reads: its newest part, enough for the view, never the whole of a long run. */
export const SUBAGENT_TIMELINE_BYTES = 4 * 1024 * 1024;

/**
 * One subagent's own transcript (`<session>/subagents/agent-<id>.jsonl`) as
 * events, read-only. Only its last `maxBytes` are read; `truncated` says the
 * head was left out. Throws for an id that is not a plain agent id, and for a
 * file that is not a regular file inside the session's folder.
 */
export function readSubagentTimeline(transcript: string, agentId: string, maxBytes = SUBAGENT_TIMELINE_BYTES): { events: AsEvent[]; version: string | null; newerThanFixtures: boolean; truncated: boolean } {
  const flat = subagentTranscript(transcript, agentId);
  if (!flat) throw new Error(`${agentId} is not a subagent id`);
  // A Workflow run's agents live one level down, under subagents/workflows/<runId>/.
  const file = fs.existsSync(flat) ? flat : (workflowAgentTranscript(transcript, agentId) ?? flat);
  const folder = sessionFolder(transcript);
  const read = folder && fs.existsSync(file) ? readConfined(folder, file, maxBytes) : null;
  if (!read) throw new Error(fs.existsSync(file) ? `subagent ${agentId}'s transcript is not a regular file inside this session's folder` : `subagent ${agentId} has no transcript next to this session`);
  return { ...fromClaudeText(read.text, { sidechain: true }), truncated: read.size > maxBytes };
}

/**
 * One image of one user message, read from a Claude transcript on demand: the timeline only counts
 * them, so a page stays small. Only a base64 image block whose bytes are PNG, JPEG, GIF or WEBP and
 * at most MAX_ATTACHMENT_BYTES; the type is the one its bytes show, never the one the line claims.
 * Throws for anything else.
 */
export function readTranscriptImage(file: string, messageId: string, index: number): { mediaType: string; data: string } {
  const src = findClaudeImage(fs.readFileSync(file, "utf8"), messageId, index);
  if (!src) throw new Error(`message ${messageId} has no image ${index} in this session's transcript`);
  if (src.sourceType !== "base64") throw new Error(`image ${index} of message ${messageId} is not stored in the transcript`);
  const data = src.data.replace(/\s+/g, "");
  if (data.length > Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4) throw new Error(`image ${index} of message ${messageId} is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
  if (!data || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error(`image ${index} of message ${messageId} is not valid base64`);
  const mediaType = sniffImage(Buffer.from(data.slice(0, 16), "base64"));
  if (!mediaType) throw new Error(`image ${index} of message ${messageId} is not a PNG, JPEG, GIF or WEBP image`);
  return { mediaType, data };
}

/**
 * A transcript's revision for `timeline --if-rev`: its size and modification time,
 * opaque to the caller. Read with `stat`, never by opening the file. Null when there
 * is no regular file.
 */
export function transcriptRev(file: string | null): string | null {
  if (!file) return null;
  try {
    const st = fs.statSync(file, { bigint: true });
    return st.isFile() ? `${st.size}-${st.mtimeNs}` : null;
  } catch {
    return null;
  }
}

/** Where a part of a conversation is read from: its transcript, else (Claude) its vault copy; null when neither is there. */
function partTranscript(key: string): string | null {
  const s = resolveSession(key, { part: true });
  if (s && fs.existsSync(s.files.transcript)) return s.files.transcript;
  if (!key.startsWith("claude/")) return null;
  try {
    const kept = path.join(vaultDir(ROOT, key), "transcript.jsonl");
    return fs.existsSync(kept) ? kept : null;
  } catch {
    return null;
  }
}

/** A conversation's revision: every part's, so a change in any part reads the chain again. */
function chainRev(conv: Conversation): string {
  return conv.parts.map((k) => transcriptRev(partTranscript(k)) ?? "0").join("+");
}

/**
 * A conversation's parts as the timeline reads them (window roadmap 2.1, 2.3), oldest first, with
 * what each clear carried. A part whose transcript is gone reads as null (one `part-missing`
 * notice); the tip before its first turn has none yet and reads as empty.
 */
async function readParts(conv: Conversation, spawn: TimelineDeps["spawn"]): Promise<{ parts: ChainPart[]; version: string | null; newerThanFixtures: boolean }> {
  const [provider, account] = conv.tip.split("/");
  const carryOf = new Map(readClearedEdges(provider, [account]).map((e) => [e.child, e.carry]));
  const parts: ChainPart[] = [];
  let version: string | null = null;
  let newerThanFixtures = false;
  for (const key of conv.parts) {
    const carry = carryOf.get(key);
    const file = partTranscript(key);
    let events: AsEvent[] | null = null;
    if (file && provider === "codex") {
      try {
        events = await codexHistory({ key, provider: "codex", account, sessionId: key.split("/")[2] ?? null, cwd: "", transcript: file }, spawn);
      } catch {
        events = null;
      }
    } else if (file) {
      const r = readClaudeTranscript(file);
      events = r.events;
      version = r.version ?? version;
      newerThanFixtures ||= r.newerThanFixtures;
    } else if (key === conv.tip) events = [];
    parts.push({ key, events, ...(carry ? { carry } : {}) });
  }
  return { parts, version, newerThanFixtures };
}

export interface TimelineDeps {
  /** How `codex app-server` is started (tests hand in a scripted one). */
  spawn?: Parameters<typeof AppServer.spawn>[2];
  /** Where the engine is asked for a Claude page first; null reads the file here (tests). Default: this root's engine. */
  engineAddress?: string | null;
}

export async function cmdTimeline(arg: string | undefined, flags: Record<string, string | boolean>, deps: TimelineDeps = {}): Promise<void> {
  if (!arg) die("usage: agent-nexus timeline <session> [--subagent ID] [--json] [--limit N] [--before N] [--from N] [--if-rev REV] | --image MESSAGE_ID [--index N] --json");
  const pageRead = flags.image === undefined && flags.subagent === undefined;
  // Before anything opens the transcript: a caller that already shows this revision is told so, and nothing is read.
  if (flags.json && pageRead && typeof flags["if-rev"] === "string") {
    const s = resolveSession(arg);
    const rev = s ? (s.conversation && s.conversation.parts.length > 1 ? chainRev(s.conversation) : transcriptRev(s.files.transcript)) : null;
    if (s && rev !== null && rev === flags["if-rev"]) return void console.log(JSON.stringify({ key: s.key, provider: s.key.split("/")[0], unchanged: true, rev }));
  }
  const t = target(arg);
  // Any part names its conversation; more than one part reads as one history (window roadmap 2.1).
  const conv = pageRead ? resolveSession(arg)?.conversation : undefined;
  const chained = conv && conv.parts.length > 1 ? conv : null;
  if (flags.image !== undefined) {
    if (typeof flags.image !== "string") die("usage: agent-nexus timeline <session> --image MESSAGE_ID [--index N] --json");
    if (t.provider !== "claude" || !t.transcript) die("--image reads images of Claude transcripts only");
    if (typeof flags.subagent === "string" || flags.subagent === true) die("--image reads the session's own transcript, not a subagent's");
    const index = flags.index === undefined ? 0 : typeof flags.index === "string" && /^\d+$/.test(flags.index) ? Number(flags.index) : -1;
    if (index < 0) die("--index takes a whole number from 0");
    // The part asked for, never followed to the tip: an image names the part its message sits in (R3).
    const part = resolveSession(arg, { part: true });
    const file = part?.key.startsWith("claude/") && part.files.transcript ? part.files.transcript : t.transcript;
    try {
      return void console.log(JSON.stringify(readTranscriptImage(file, flags.image, index)));
    } catch (err) {
      die((err as Error).message);
    }
  }
  const n = (v: string | boolean | undefined) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined);
  const q = { limit: n(flags.limit) ?? DEFAULT_PAGE, before: n(flags.before), from: n(flags.from) };
  // A running engine keeps the parsed transcript and reads only what was appended (views-that-are-told 1.3);
  // on any failure, an older engine or another build's reader, the file is read here. Same bytes either way.
  if (flags.json && pageRead && !chained && t.provider === "claude" && t.transcript && deps.engineAddress !== null) {
    const query = { limit: q.limit, ...(q.before !== undefined ? { before: q.before } : {}), ...(q.from !== undefined ? { from: q.from } : {}) };
    const a = await engineTimeline(deps.engineAddress ?? engineAddress(ROOT), path.resolve(t.transcript), query, timelineReaderId());
    if (a) return void console.log(JSON.stringify({ key: t.key, provider: t.provider, version: a.version, newerThanFixtures: a.newerThanFixtures, rev: a.rev, ...a.page }));
  }
  let events: AsEvent[];
  let version: string | null = null;
  let newerThanFixtures = false;
  let truncated = false;
  // Taken before the read: a write during it leaves an older rev, so the next poll reads again.
  const rev = pageRead ? (chained ? chainRev(chained) : transcriptRev(t.transcript)) : null;
  if (typeof flags.subagent === "string" || flags.subagent === true) {
    if (t.provider !== "claude" || !t.transcript) die("--subagent reads Claude subagent transcripts only");
    if (typeof flags.subagent !== "string") die("usage: agent-nexus timeline <session> --subagent ID");
    try {
      ({ events, version, newerThanFixtures, truncated } = readSubagentTimeline(t.transcript, flags.subagent));
    } catch (err) {
      die((err as Error).message);
    }
  } else if (chained) {
    const r = await readParts(chained, deps.spawn);
    events = chainEvents(r.parts);
    version = r.version;
    newerThanFixtures = r.newerThanFixtures;
  } else if (t.provider === "codex") events = await codexHistory(t, deps.spawn);
  else {
    const r = readClaudeTranscript(t.transcript!);
    events = r.events;
    version = r.version;
    newerThanFixtures = r.newerThanFixtures;
  }
  const p = page(events, q.limit, q.before, q.from);
  p.events = redactEvents(p.events);
  if (flags.json) return void console.log(JSON.stringify({ key: t.key, provider: t.provider, version, newerThanFixtures, ...(rev !== null ? { rev } : {}), ...(chained ? { conversation: chained } : {}), ...(typeof flags.subagent === "string" ? { subagent: flags.subagent, truncated } : {}), ...p }));
  for (const e of p.events) {
    if (e.t === "message") console.log(`${e.role === "user" ? "›" : " "} ${e.text.split("\n")[0]}`);
    else if (e.t === "tool.started") console.log(`  ${e.name} ${e.summary}`);
    else if (e.t === "notice") console.log(`  · ${e.text}`);
  }
}

/** Files of the session's repository whose path contains every word of `query`, for `@` in the composer. Pure. */
export function matchFiles(all: readonly string[], query: string, max = 50): string[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = all.filter((f) => words.every((w) => f.toLowerCase().includes(w)));
  // Shorter paths and name hits first: "store" finds src/store.ts before src/a/b/store-test/x.ts.
  const score = (f: string) => (words.some((w) => path.basename(f).toLowerCase().includes(w)) ? 0 : 1000) + f.length;
  return hits.sort((a, b) => score(a) - score(b)).slice(0, max);
}

export function cmdFiles(arg: string | undefined, flags: Record<string, string | boolean>): void {
  if (!arg) die("usage: agent-nexus files <session> [--query WORDS] [--json]");
  const t = target(arg);
  const r = spawnSync("git", ["-C", t.cwd, "ls-files", "--cached", "--others", "--exclude-standard"], { encoding: "utf8", timeout: 3000, maxBuffer: 32 * 1024 * 1024 });
  const all = r.status === 0 ? r.stdout.split("\n").filter(Boolean) : [];
  const files = matchFiles(all, typeof flags.query === "string" ? flags.query : "");
  if (flags.json) return void console.log(JSON.stringify({ key: t.key, files }));
  for (const f of files) console.log(f);
}

/** Refuse a session that runs elsewhere: the bridge must be its only writer. */
/**
 * Does a live hosted window run the session's program (not parked for a chat)? The window is
 * registered under the part it started as, so any part of the conversation (`parts`) counts. Pure.
 */
export function terminalHolds(key: string, hosted: readonly Pick<HostedRow, "key" | "parked" | "alive">[], parts: readonly string[] = [key]): boolean {
  return hosted.some((s) => (s.key === key || parts.includes(s.key)) && s.alive !== false && !s.parked);
}

function runsElsewhere(t: Target): boolean {
  if (!t.sessionId || t.provider !== "claude") return false;
  return liveSessions(configDir("claude", t.account)).some((s) => s.sessionId === t.sessionId);
}

/**
 * The resume pre-flight: an earlier start of this session in AS may still run (an agent
 * that outlived its killed bridge writes no pid file `runsElsewhere` could see). Live or
 * can't-tell refuses; a held lease is left to the lease check, which hands over.
 */
function stillRuns(t: Target): boolean {
  if (!t.sessionId) return false;
  const rec = findLaunch(launchFile(), t.provider, t.account, t.sessionId);
  if (!rec) return false;
  const held = new InputLeases(ROOT).read(t.key);
  if (held && !new InputLeases(ROOT).stale(held)) return false;
  const deps = defaultLivenessDeps(ROOT, (p, a) => configDir(p as ProviderId, a));
  const seen = transcriptOf(rec);
  const s = deriveStatus(rec, { liveness: gatherLiveness(rec, seen?.mtimeMs ?? null, deps), transcript: seen !== null }, deps.nowMs, deps.bootMs).status;
  return s === "live" || s === "unknown";
}

/**
 * The Needs-you entry of this bridge's open approvals (src/bridge/pending.ts). A write or clear refused
 * because the pending folder or a parent is a link must not stop the bridge: the approval still reaches
 * the person through the bridge itself, nothing is written behind the link, and stderr says so once per
 * bridge process (one keeper per root, made the first time it is asked for).
 */
export interface PendingKeeper {
  write(next: PendingFile): void;
  clear(key: string): void;
}

export function pendingKeeper(root: string, warn: (line: string) => void = (l) => void process.stderr.write(`${l}\n`)): PendingKeeper {
  let said = false;
  const keep = (what: string, key: string, step: () => void) => {
    try {
      step();
    } catch (err) {
      const message = (err as Error).message;
      logDebug({ kind: "bridge", what: `pending ${what} refused`, key, ok: false, error: message });
      if (said) return;
      said = true;
      warn(`agent-nexus bridge: open approvals are not listed for other windows (${message}); the chat goes on and asks here.`);
    }
  };
  return {
    write: (next) => keep("write", next.key, () => writePending(root, next)),
    clear: (key) => keep("clear", key, () => clearPending(root, key)),
  };
}

const keepers = new Map<string, PendingKeeper>();
const keeperFor = (root: string): PendingKeeper => keepers.get(root) ?? (keepers.set(root, pendingKeeper(root)), keepers.get(root)!);

/**
 * Where a chat's session lives while the bridge runs (window roadmap 1.5, D3): its key, its input lease,
 * its pending file, its launch record. A session is named once; a successor (a clear) moves all of it —
 * the edge first, then the launch, then the lease, then the pending file — before the window is told.
 */
export class SessionPlace {
  readonly t: { key: string; provider: string; account: string; sessionId: string | null };
  launch: LaunchWriter | null;
  /** Every key this chat ran under: the inbox of an earlier one is still read, for the session now. */
  private readonly keys: string[];

  constructor(private readonly o: { root: string; file: string; leases: InputLeases; holder: Holder; target: { key: string; provider: string; account: string; sessionId: string | null }; launch: LaunchWriter | null }) {
    this.t = o.target;
    this.launch = o.launch;
    this.keys = o.target.sessionId ? [o.target.key] : [];
  }

  get key(): string {
    return this.t.key;
  }

  get inboxKeys(): readonly string[] {
    return this.keys;
  }

  /**
   * The inboxes to read now: the session's own, and an earlier part's only while nobody else holds that
   * part's input — another bridge that opened it (its successor had no transcript yet) owns its inbox.
   */
  drainKeys(): string[] {
    return this.keys.filter((k) => {
      if (k === this.t.key) return true;
      const held = this.o.leases.read(k);
      return !held || held.holder.id === this.o.holder.id || this.o.leases.stale(held);
    });
  }

  /** The agent named its session: bound once; the same id again changes nothing; another id is a successor. */
  named(id: string): void {
    if (id === this.t.sessionId) return;
    if (this.t.sessionId) {
      return this.successor({ sessionId: id, key: `${this.t.provider}/${this.t.account}/${id}`, previousKey: this.t.key, carry: null, started: false, cwd: this.launch?.base.cwd ?? "" });
    }
    // First: the binding is by the process that owns the launch, never guessed later.
    if (this.launch) {
      bindSession(this.o.file, this.launch.id, id);
      this.launch.base = { ...this.launch.base, sessionId: id };
    }
    this.t.key = `${this.t.provider}/${this.t.account}/${id}`;
    this.t.sessionId = id;
    this.keys.push(this.t.key);
    try {
      this.o.leases.acquire(this.t.key, this.o.holder);
    } catch {
      /* a brand-new id: nobody else can hold it */
    }
  }

  /**
   * Write before repoint (D3): everything moves to the successor, then the caller tells the window.
   * A clear this bridge started moves in order — the successor's lease, the launch record, the edge —
   * and only then lets the old session go; any step that fails undoes the ones before and throws, so
   * nothing is published for a successor this bridge does not own. A successor the agent named itself
   * (a clear inside it) has already moved: it is followed as well as it can be, and its edge is the hook's (D2).
   */
  successor(s: Successor): void {
    if (s.sessionId === this.t.sessionId) return;
    const from = this.t.sessionId;
    const oldKey = this.t.key;
    if (s.started) this.handOver(s);
    else {
      if (this.launch && (from ? moveLaunch(this.o.file, this.launch.id, from, s.sessionId) : bindSession(this.o.file, this.launch.id, s.sessionId))) {
        this.launch.base = { ...this.launch.base, sessionId: s.sessionId };
      }
      try {
        this.o.leases.acquire(s.key, this.o.holder);
      } catch (err) {
        logDebug({ kind: "bridge", what: "successor lease held", key: s.key, ok: false, error: (err as Error).message });
      }
    }
    // Refused while anything was open, so nothing is pending; the old file goes with the old key.
    keeperFor(this.o.root).clear(oldKey);
    if (from) this.o.leases.release(oldKey, this.o.holder);
    this.t.key = s.key;
    this.t.sessionId = s.sessionId;
    if (!this.keys.includes(s.key)) this.keys.push(s.key);
  }

  /** Lease, launch, edge — each undone if a later one fails. Throws with a sentence for a person. */
  private handOver(s: Successor): void {
    try {
      this.o.leases.acquire(s.key, this.o.holder);
    } catch (err) {
      throw new Error(`the input of ${s.key} is held elsewhere (${(err as Error).message})`);
    }
    const bound = this.launch?.base.sessionId ?? null;
    if (this.launch && !(bound ? moveLaunch(this.o.file, this.launch.id, bound, s.sessionId) : bindSession(this.o.file, this.launch.id, s.sessionId))) {
      this.o.leases.release(s.key, this.o.holder);
      throw new Error(`the launch record could not move to ${s.key}`);
    }
    const lineage = bridgeLineage(s.previousKey, "cleared", s.carry);
    let written: string | null = null;
    try {
      written = lineage ? appendEvent(eventFile(this.o.root, this.t.provider, this.t.account), clearedRecord(s.sessionId, lineage, s.cwd || undefined, new Date().toISOString())) : null;
    } catch {
      written = null;
    }
    if (written === null) {
      if (this.launch) {
        if (bound) moveLaunch(this.o.file, this.launch.id, s.sessionId, bound);
        else unbindSession(this.o.file, this.launch.id, s.sessionId);
      }
      this.o.leases.release(s.key, this.o.holder);
      throw new Error(`the conversation edge to ${s.key} could not be recorded`);
    }
    if (this.launch) this.launch.base = { ...this.launch.base, sessionId: s.sessionId };
  }
}

/** What refuses a clear that the bridge cannot see itself: running subagents (from the hook ring), the input held by someone else. */
export function clearGuard(o: { root: string; leases: InputLeases; holder: Holder; key: string; now?: number }): "subagents" | "lease" | null {
  const [provider, account, sessionId] = o.key.split("/");
  if (sessionId) {
    const cutoff = (o.now ?? Date.now()) - SUBAGENT_STALE_MS;
    const running = childrenOf(readEvents(eventFile(o.root, provider, account)), sessionId).filter((c) => c.state === "running" && (!c.startedAt || Date.parse(c.startedAt) >= cutoff));
    if (running.length) return "subagents";
  }
  const held = o.leases.read(o.key);
  if (held && held.holder.id !== o.holder.id && !o.leases.stale(held)) return "lease";
  return null;
}

/** The folder a session works in now: the last its hooks saw (a worktree it moved into), else where it started. */
export function workingFolder(root: string, key: string, fallback: string): string {
  const [provider, account, sessionId] = key.split("/");
  if (provider !== "claude" || !sessionId) return fallback;
  return lastHookCwd(readEvents(eventFile(root, provider, account)), sessionId) ?? fallback;
}

/** A clear or compaction this agent's bridge does not do yet. Pure. */
export function unsupportedClear(provider: string, cmd: "clear" | "compact"): string {
  return `${cmd === "clear" ? "Clearing the context" : "Compacting"} is not available for ${provider} sessions in the chat yet`;
}

/** What the chat answers a clear or compaction its agent's bridge does not do: a compaction is a structured refusal (R2). Pure. */
export function unsupportedLine(provider: string, cmd: "clear" | "compact"): BridgeOutput {
  return cmd === "compact" ? { bridge: "compact-refused", reason: "unsupported" } : { bridge: "error", message: unsupportedClear(provider, cmd) };
}

/** What an ACP bridge runs: the agent row and, for a resume, the session. */
export function acpTarget(arg: string | undefined, flags: Record<string, string | boolean>, cwdNow: string = process.cwd()): { agent: Agent; sessionId: string | null; cwd: string; key: string } {
  if (flags.new) {
    const id = String(flags.agent);
    const agent = findAgent(id);
    if (!agent) die(`no agent ${id} — agent-nexus agents add ${id}`);
    if (agent.cls !== "acp") die(`${agent.name} is ${CLASS_LABEL[agent.cls]}, not an ACP agent`);
    if (!agent.enabled) die(`${agent.name} is switched off (agent-nexus agents on ${agent.id})`);
    return { agent, sessionId: null, cwd: path.resolve(typeof flags.cwd === "string" ? flags.cwd : cwdNow), key: `acp/${agent.id}/` };
  }
  const parts = parseAcpKey(arg ?? "");
  if (!parts) die(`not an ACP session key: ${arg}`);
  const agent = findAgent(parts.agent);
  if (!agent || agent.cls !== "acp") die(`no ACP agent ${parts.agent}`);
  const s = findAcpSession(arg!);
  if (!s) die(`${arg} was not started by Agent Nexus; its folder is unknown`);
  return { agent, sessionId: parts.sessionId, cwd: s.cwd, key: s.key };
}

/**
 * A clear's successor in an ACP chat (write before repoint): its input lease, the conversation edge in the
 * agent's event ring, the session record — each undone if a later one fails, with a sentence for a person —
 * and only then the old input is let go. The hook-ring subagent part of `clearGuard` has nothing to read for
 * ACP (no hooks write that ring), so only its lease part applies.
 */
export function acpHandOver(o: { root: string; leases: InputLeases; holder: Holder; agent: string; sessionsFile?: string }, s: Successor): void {
  try {
    o.leases.acquire(s.key, o.holder);
  } catch (err) {
    throw new Error(`the input of ${s.key} is held elsewhere (${(err as Error).message})`);
  }
  try {
    const lineage = bridgeLineage(s.previousKey, "cleared", s.carry);
    let written: string | null = null;
    try {
      written = lineage ? appendEvent(eventFile(o.root, "acp", o.agent), clearedRecord(s.sessionId, lineage, s.cwd || undefined, new Date().toISOString())) : null;
    } catch {
      written = null;
    }
    if (written === null) throw new Error(`the conversation edge to ${s.key} could not be recorded`);
    if (o.sessionsFile) recordAcpSession(o.agent, s.sessionId, s.cwd, o.sessionsFile);
    else recordAcpSession(o.agent, s.sessionId, s.cwd);
  } catch (err) {
    o.leases.release(s.key, o.holder);
    throw err;
  }
  keeperFor(o.root).clear(s.previousKey);
  o.leases.release(s.previousKey, o.holder);
}

async function cmdAcpBridge(arg: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  const t = acpTarget(arg, flags);
  const out = (o: BridgeOutput) => process.stdout.write(JSON.stringify(o) + "\n");
  const leases = new InputLeases(ROOT);
  const holder: Holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" };
  let key = t.key;
  if (t.sessionId) {
    try {
      leases.acquire(key, holder);
    } catch (err) {
      if (!(err instanceof LeaseHeld)) throw err;
      out({ bridge: "error", message: err.message });
      process.exitCode = 3;
      return;
    }
  }
  let pendingNow: PendingItem[] = [];
  const renew = setInterval(() => parseAcpKey(key) && leases.acquire(key, holder), LEASE_RENEW_MS);
  const searchPath = agentSearchPath();
  const server = spawnAcp(t.agent.binary, t.agent.args, t.cwd, searchPath, undefined, sessionEnvironmentOverlay(t.cwd));
  let send: (c: BridgeCommand) => void = () => {};
  let openNow: () => readonly string[] = () => [];
  let acpBusy: () => boolean = () => false;
  // A clip pasted from outside goes into the window's composer, never as a turn (clips C7).
  const toComposer = (d: DraftOut) => out({ bridge: "draft", text: d.text, attachments: d.attachments });
  // Answers and messages from outside the chat (CLI, SSH): the bridge decides, once (spec §13.5); messages between turns only.
  const inbox = setInterval(() => parseAcpKey(key) && drainInbox(ROOT, key, bridgeApplier(openNow, (c) => send(c), () => acpBusy(), toComposer, (sha) => clipBlobPath(ROOT, sha))), INBOX_POLL_MS);
  const finished = new Promise<void>((res) => {
    const b = new AcpBridge({
      key,
      sessionId: t.sessionId,
      cwd: t.cwd,
      server,
      out: (o) => (out(o), "bridge" in o && o.bridge === "exit" && res()),
      onSession: (id) => {
        key = recordAcpSession(t.agent.id, id, t.cwd).key;
        try {
          leases.acquire(key, holder);
        } catch {
          /* a brand-new id: nobody else can hold it */
        }
      },
      onSuccessor: (s) => {
        acpHandOver({ root: ROOT, leases, holder, agent: t.agent.id }, s);
        // The inbox and the lease renewal follow the chat from here on.
        key = s.key;
      },
      clearGuard: () => clearGuard({ root: ROOT, leases, holder, key }),
      onApprovals: (items) => {
        const since = new Date().toISOString();
        const prev = new Map(pendingNow.map((i) => [i.id, i.since]));
        pendingNow = items.map((i) => ({ ...i, since: prev.get(i.id) ?? since }));
        keeperFor(ROOT).write({ key, pid: process.pid, items: pendingNow });
      },
      onUnknown: (counts) => recordAcpUnknown(t.agent.id, counts),
      onCapabilities: (caps) => recordAcpCapabilities(t.agent.id, caps),
    });
    send = (c) => b.command(c);
    openNow = () => b.openApprovals;
    acpBusy = () => b.isRunning;
    b.start().catch((e: unknown) => {
      out({ bridge: "error", message: e instanceof Error ? e.message : String(e) });
      server.close();
    });
  });
  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let c: BridgeCommand;
    try {
      c = JSON.parse(line) as BridgeCommand;
    } catch {
      return out({ bridge: "error", message: "not a JSON command" });
    }
    try {
      send(c);
    } catch {
      out({ bridge: "error", message: "not a JSON command" });
    }
  });
  rl.on("close", () => send({ cmd: "close" }));
  await finished;
  rl.close();
  clearInterval(renew);
  clearInterval(inbox);
  keeperFor(ROOT).clear(key);
  if (parseAcpKey(key)) leases.release(key, holder);
}

export async function cmdBridge(providerId: ProviderId, arg: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if ((flags.new && typeof flags.agent === "string") || arg?.startsWith("acp/")) return cmdAcpBridge(arg, flags);
  // `inherit` (the default): the mode the session last ran in, as in the terminal (see permission-mode.ts).
  const askedMode = typeof flags.mode === "string" ? flags.mode : "inherit";
  if (askedMode !== "inherit" && !PERMISSION_MODES.includes(askedMode as PermissionMode)) die(`--mode is one of inherit, ${PERMISSION_MODES.join(", ")} (approvals are never bypassed)`);
  const model = typeof flags.model === "string" ? flags.model : undefined;
  let t: Target;
  // A hosted Claude session's own browser tool file (browser roadmap 3.2), so the chat keeps the tool.
  let mcpConfig: string | null = null;
  if (flags.new) {
    const asked = path.resolve(typeof flags.cwd === "string" ? flags.cwd : process.cwd());
    let tree: ReturnType<typeof treeOptions> = {};
    let wanted: boolean | undefined;
    try {
      wanted = askedTree(flags);
      tree = treeOptions(flags);
    } catch (e) {
      die((e as Error).message);
    }
    // The account is routed by the folder asked for, as a plain start there.
    const routed = arg ? requireProfile(providerId, arg, "bridge") : resolveDir(providerId, false, asked).name;
    if (!routed) die(`no ${providerId} account to start on`);
    // Where the chat works (ADR-012 3): as asked, else the repository default — the same decision as every start.
    const placed = placeStart(asked, wanted);
    let cwd = asked;
    if (placed.tree) {
      try {
        const made = newWorktree(asked, providerId, tree);
        console.error(madeLine(made));
        cwd = made.cwd;
      } catch (e) {
        die((e as Error).message);
      }
    } else if (placed.why !== "not-git") {
      // stdout is the chat's protocol; the person reads this in the app's debug log, the CLI on stderr.
      const line = sharedLine(sessionsSharing(asked));
      if (line) console.error(line);
    }
    // Claude: AS picks the id, so the session is known (and its lease held) from the start.
    const minted = providerId === "claude" ? crypto.randomUUID() : null;
    t = { key: `${providerId}/${routed}/${minted ?? "new"}`, provider: providerId, account: routed, sessionId: minted, cwd, transcript: null };
  } else {
    if (!arg) die("usage: agent-nexus bridge <session> [--mode inherit|default|acceptEdits|plan|auto] [--model M] · bridge --new [profile] --cwd DIR [--worktree [--base fresh|here] [--name N] | --no-worktree]");
    const hosted = TmuxHost.available() ? new TmuxHost(ROOT).list() : [];
    const found = resolveSession(arg) ? target(arg) : hostedTarget(arg, hosted);
    if (!found) return refuse(arg, `no Claude or Codex session ${arg}`);
    t = found;
    // A judge's conversation (swarm 4.5) is never resumed in a chat, even once its program ended: the chat
    // would run it without its read-only settings (review H8). The registry is read, not tmux.
    const judge = judgeOf(t.key, new TmuxHost(ROOT).records(), resolveSession(t.key)?.conversation?.parts);
    if (judge) return refuse(t.key, `${judge.key}: ${JUDGE_STAYS}`);
    // Its window in Agent Nexus runs the program (any provider): the chat starts only once the window is parked for it.
    if (terminalHolds(t.key, hosted, resolveSession(t.key)?.conversation?.parts)) return refuse(t.key, `${t.key} is open in its terminal in Agent Nexus; switch it to the chat there`);
    if (runsElsewhere(t)) return refuse(t.key, `${t.key} is running in a terminal; open it there, or take it over first`);
    if (stillRuns(t)) return refuse(t.key, `${t.key} is still running from an earlier start in Agent Nexus; wait for it to end, then resume it`);
    if (t.provider === "claude") mcpConfig = hostedBrowserConfig(ROOT, t.key, hosted, resolveSession(t.key)?.conversation?.parts);
  }

  const mode: PermissionMode =
    askedMode !== "inherit" ? (askedMode as PermissionMode) : t.provider === "claude" ? inheritedMode(t.transcript, configDir("claude", t.account)) : "default";
  const out = (o: BridgeOutput) => {
    if ("bridge" in o && o.bridge === "exit") exitCode = o.code;
    // What the chat showed as an error, and how the agent ended, without the conversation itself.
    if ("bridge" in o && o.bridge === "error") logDebug({ kind: "bridge", what: "error", key: t.key, ok: false, error: o.message });
    if ("bridge" in o && o.bridge === "exit") logDebug({ kind: "bridge", what: "agent exited", key: t.key, detail: { code: o.code ?? "signal" } });
    // A turn that failed, or an error the agent reported inside the conversation (its message only).
    if ("event" in o && o.event.t === "error") logDebug({ kind: "bridge", what: "agent error", key: t.key, ok: false, error: o.event.message });
    if ("event" in o && o.event.t === "turn.end" && o.event.ok === false) logDebug({ kind: "bridge", what: "turn failed", key: t.key, ok: false, ms: o.event.durationMs ?? undefined });
    process.stdout.write(JSON.stringify(o) + "\n");
  };
  cleanStaging(ROOT);
  // The launch record: best-effort throughout, never a reason for the chat not to start.
  const file = launchFile();
  const minted = !!flags.new && t.provider === "claude";
  let launch: LaunchWriter | null = null;
  if (flags.new) {
    const reach = reachFromEnv(process.env);
    launch = new LaunchWriter(file, { id: minted ? t.sessionId! : LaunchWriter.newId(t.provider), provider: t.provider, account: t.account, sessionId: t.sessionId, origin: "as-chat", cwd: t.cwd, mode, model: model ?? null, startedAt: new Date().toISOString(), ...(reach ? { reach } : {}) });
    launch.write({});
  } else if (t.sessionId) {
    // A session AS did not start gets no record.
    const rec = findLaunch(file, t.provider, t.account, t.sessionId);
    if (rec && refreshLaunch(file, rec.id, { pid: process.pid, mode, model: model ?? null })) {
      launch = new LaunchWriter(file, LaunchWriter.continuing(rec));
    }
  }
  // Read once, for this launch: the agent and anything it starts never inherit it.
  delete process.env[REACH_ENV];
  // Projects 2.4: the approval card counts the other checkouts the launch reaches as inside (J7).
  const roots = launch ? reachRoots({ cwd: launch.base.cwd, reach: launch.base.reach?.reach ?? [launch.base.cwd] }) : [];
  const resumed = !flags.new && launch !== null;
  // Projects 2.3: every agent this chat starts reaches what its start reached (Claude drops added folders on
  // resume, probe 0.2) — from this launch's own record, or a hosted session's registry entry; never a carried one.
  const reachedList = launch?.base.reach?.reach ?? (t.sessionId ? ownReach(t.provider, t.account, t.sessionId)?.reach : undefined) ?? [];
  const addDirArgs = reachArgs(t.provider, reachedList.filter((d) => fs.existsSync(d)), t.cwd);
  let spawnedAt = Date.now();
  let exitCode: number | null | undefined;
  let closedByUser = false;
  let firstPrompt = false;
  const spawned = (pid: number | undefined) => {
    spawnedAt = Date.now();
    if (!launch) return;
    launch.write(pid === undefined ? { pid: process.pid, failReason: "spawn-failed" } : { pid: process.pid, childPid: pid });
    launch.alive(true);
  };
  const leases = new InputLeases(ROOT);
  const holder: Holder = { id: `bridge:${process.pid}`, pid: process.pid, kind: "app" };
  let send: (c: BridgeCommand) => void = () => {};
  let busy: () => boolean = () => false;
  let openNow: () => readonly string[] = () => [];
  let handedOver = false;
  // Set once the agent is wired up and `send`/`busy` are its own.
  let wired = false;
  // `view <key> terminal` ends a chat the app lost track of: close as if the chat closed, so the
  // window gets its program back. Never mid-turn: the close waits for the turn (and anything
  // queued) to end. Listening from before the lease is taken: a signal that came before the
  // handlers would end this process without releasing it. A close asked before the agent is
  // wired waits for it; the timer never holds a bridge open that ended on its own.
  let closing = false;
  const onTerm = () => {
    if (closing) return;
    closing = true;
    logDebug({ kind: "bridge", what: handedOver ? "handover asked" : "close asked", key: t.key, detail: { busy: busy(), wired, approvals: openNow().length } });
    // An approval this chat still waits for is one nobody can see any more (the app lost the chat):
    // the person chose the other view, so it is denied, and the turn can end.
    const message = handedOver ? "Closed in Agent Nexus: the chat was opened again" : "Closed for the terminal in Agent Nexus";
    const tick = () => {
      if (!wired) return void setTimeout(tick, 250).unref();
      for (const id of openNow()) {
        logDebug({ kind: "bridge", what: "approval denied on close", key: t.key });
        send({ cmd: "deny", id, message });
      }
      if (busy()) return void setTimeout(tick, 250).unref();
      send({ cmd: "close" });
    };
    tick();
  };
  // `view <key> chat` from an app window that lost this chat (a reload) takes it over: same close, window stays parked.
  const onHandover = () => {
    handedOver = true;
    onTerm();
  };
  process.on("SIGTERM", onTerm);
  process.on("SIGUSR2", onHandover);
  if (t.sessionId) {
    try {
      leases.acquire(t.key, holder);
    } catch (err) {
      if (err instanceof LeaseHeld) {
        logDebug({ kind: "bridge", what: "lease held", key: t.key, ok: false, error: err.message });
        out({ bridge: "error", message: err.message });
        process.exitCode = 3;
        return;
      }
      throw err;
    }
  }
  let pendingNow: PendingItem[] = [];
  /** A new session gets its key once the agent names it; a clear's successor takes the lease, the queue entry and the launch with it. */
  const place = new SessionPlace({ root: ROOT, file, leases, holder, target: t, launch });
  const sessionNamed = (id: string) => place.named(id);
  const successor = (s: Successor) => {
    logDebug({ kind: "bridge", what: s.started ? "cleared, successor started" : "successor announced", key: s.key, detail: { from: s.previousKey } });
    place.successor(s);
  };
  const approvals = (items: { id: string; tool: string; summary: string }[]) => {
    const since = new Date().toISOString();
    const prev = new Map(pendingNow.map((i) => [i.id, i.since]));
    pendingNow = items.map((i) => ({ ...i, since: prev.get(i.id) ?? since }));
    keeperFor(ROOT).write({ key: t.key, pid: process.pid, items: pendingNow });
  };
  const renew = setInterval(() => {
    try {
      if (t.sessionId) leases.acquire(t.key, holder);
    } catch (err) {
      // Never an uncaught throw in a timer: the chat goes on, the lost lease is said in the debug log.
      logDebug({ kind: "bridge", what: "lease renewal failed", key: t.key, ok: false, error: (err as Error).message });
    }
    launch?.alive();
  }, LEASE_RENEW_MS);
  const done = () => {
    clearInterval(renew);
    clearInterval(inbox);
    keeperFor(ROOT).clear(t.key);
    // A hosted session switched to chat gets its terminal back (Phase 4) — while this bridge
    // still holds the lease, so nobody else can bring it back a second time in between.
    // Handed over to a new chat (SIGUSR2): the window stays parked for it.
    if (t.sessionId && !handedOver) restoreAfterChat(t.key, undefined, `${holder.kind} ${holder.id}`);
    if (t.sessionId) leases.release(t.key, holder);
  };

  // After a clear the old key's inbox is still read: a sender that knew the earlier part reaches the chat now.
  const inbox = setInterval(() => {
    if (!t.sessionId) return;
    for (const k of place.drainKeys()) drainInbox(ROOT, k, bridgeApplier(openNow, (c) => send(c), () => busy(), (d) => out({ bridge: "draft", text: d.text, attachments: d.attachments }), (sha) => clipBlobPath(ROOT, sha)));
  }, INBOX_POLL_MS);
  let finished: Promise<void>;
  if (t.provider === "codex") {
    const server = AppServer.spawn(readBinaryPath("codex") ?? providerOf("codex").binary, configDir("codex", t.account), undefined, sessionEnvironmentOverlay(t.cwd));
    spawned(server.pid ?? undefined);
    finished = new Promise((res) => {
      const b = new CodexBridge({ key: t.key, threadId: t.sessionId, cwd: t.cwd, ...(roots.length ? { roots } : {}), server, out: (o) => (out(o), "bridge" in o && o.bridge === "exit" && res()), onSession: (id) => sessionNamed(id), onSuccessor: (s) => successor(s), clearGuard: () => clearGuard({ root: ROOT, leases, holder, key: t.key }), onApprovals: (items) => approvals(items) });
      send = (c) => b.command(c);
      openNow = () => b.openApprovals;
      busy = () => b.isRunning || b.isClearing;
      b.start().catch((e: unknown) => {
        const message = e instanceof Error ? e.message : String(e);
        if (resumed && launch && Date.now() - spawnedAt < RESUME_GRACE_MS) recordResumeError(file, launch.id, message);
        out({ bridge: "error", message });
      });
    });
  } else {
    finished = new Promise((res) => {
      const b = new ClaudeBridge({
        key: t.key,
        bin: readBinaryPath("claude") ?? providerOf("claude").binary,
        configDir: configDir("claude", t.account),
        env: { ...sessionAgentConfigEnv("claude", t.account), ...sessionEnvironmentOverlay(t.cwd) },
        cwd: t.cwd,
        ...(roots.length ? { roots } : {}),
        sessionId: t.sessionId,
        fresh: !!t.sessionId && !t.transcript,
        ...(addDirArgs.length ? { addDirArgs } : {}),
        mode,
        model,
        suggestions: readPromptSuggestions(),
        ...(mcpConfig ? { mcpConfig } : {}),
        staging: stagingDir(ROOT, t.key),
        onSession: (id) => sessionNamed(id),
        onSuccessor: (s) => successor(s),
        clearGuard: () => clearGuard({ root: ROOT, leases, holder, key: t.key }),
        clearCwd: () => workingFolder(ROOT, t.key, t.cwd),
        onApprovals: (items) => approvals(items),
        onSpawn: (pid) => spawned(pid),
        ...(minted
          ? {
              onMintRejected: () => {
                // The agent refused the minted id: go on unnamed, bound at `init` like a Codex thread.
                logDebug({ kind: "bridge", what: "session id refused, starting unnamed", key: t.key, ok: false });
                leases.release(t.key, holder);
                if (launch) {
                  deleteLaunch(file, launch.id);
                  launch = new LaunchWriter(file, { ...launch.base, id: LaunchWriter.newId("codex"), sessionId: null, startedAt: new Date().toISOString() });
                  launch.write({});
                  place.launch = launch;
                }
                t.key = `${t.provider}/${t.account}/new`;
                t.sessionId = null;
                return t.key;
              },
            }
          : {}),
        out: (o) => {
          if (resumed && launch && "bridge" in o && o.bridge === "exit" && o.code !== 0 && Date.now() - spawnedAt < RESUME_GRACE_MS) {
            const id = launch.id;
            void b.stderrTail().then((tail) => recordResumeError(file, id, tail || `the agent exited with code ${o.code ?? "signal"}`)).finally(() => res());
            out(o);
            return;
          }
          out(o);
          if ("bridge" in o && o.bridge === "exit") res();
        },
      });
      send = (c) => b.command(c);
      openNow = () => b.openApprovals;
      busy = () => b.isRunning || b.queued > 0 || b.isClearing;
      b.start();
    });
  }

  const rl = readline.createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let c: BridgeCommand;
    try {
      c = JSON.parse(line) as BridgeCommand;
    } catch {
      return out({ bridge: "error", message: "not a JSON command" });
    }
    // Claude and Codex clear and compact in their bridges; any other agent says so, never sends it as text.
    if ((c?.cmd === "clear" || c?.cmd === "compact") && t.provider !== "claude" && t.provider !== "codex") return out(unsupportedLine(t.provider, c.cmd));
    if (c?.cmd === "send" && !firstPrompt) {
      firstPrompt = true;
      launch?.write({ firstPromptAt: new Date().toISOString() });
    }
    // Closed on purpose (the person closed the tab), not by the app going away: done, not paused.
    if (c?.cmd === "close" && c.reason === "user" && !closedByUser) {
      closedByUser = true;
      launch?.write({ closedReason: "user" });
    }
    send(c);
  });
  rl.on("close", () => send({ cmd: "close" }));
  wired = true;
  logDebug({ kind: "bridge", what: "started", key: t.key, ok: true, detail: { provider: t.provider, mode } });
  if (flags.new) setTimeout(() => pruneLaunches({ throttle: true }), 3_000).unref();
  await finished;
  rl.close();
  done();
  launch?.end({ code: exitCode, transcript: transcriptOf({ provider: t.provider, account: t.account, sessionId: t.sessionId }) !== null, ...(closedByUser ? { closedReason: "user" } : {}) });
  logDebug({ kind: "bridge", what: "ended", key: t.key, detail: { handedOver } });
  process.off("SIGTERM", onTerm);
  process.off("SIGUSR2", onHandover);
}

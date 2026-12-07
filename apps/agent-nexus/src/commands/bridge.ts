/**
 * `agent-nexus bridge <session> [--mode M] [--model M]` and
 * `agent-nexus bridge --new [profile] [--provider P] --cwd DIR` — the chat
 * view's connection to one session (ADR-009). JSON lines both ways: commands on
 * stdin, `{event}` / `{bridge}` lines on stdout.
 *
 * `agent-nexus timeline <session> [--json] [--limit N] [--before N] [--from N] [--if-rev REV]` — the
 * same session's history, read-only (ADR-010). A page counts drawn rows, not events.
 * `--json` names the transcript's `rev`; `--if-rev` with that rev answers `{unchanged: true}` unread.
 * `timeline <session> --image ID [--index N] --json`: one image of a user message, on demand.
 */

import { sessionAgentConfigEnv } from "../agent-config-root.js";
import { spawnSync } from "node:child_process";
import * as crypto from "node:crypto";
import * as path from "node:path";
import * as readline from "node:readline";

import { ClaudeBridge, PERMISSION_MODES, type BridgeCommand, type BridgeOutput, type PermissionMode } from "../bridge/claude-bridge.js";
import { AppServer, CodexBridge } from "../bridge/codex-bridge.js";
import { AcpBridge, spawnAcp } from "../bridge/acp-bridge.js";
import { findAcpSession, parseAcpKey, recordAcpSession } from "../acp-sessions.js";
import { agentSearchPath } from "../agent-path.js";
import { redactSecrets } from "../activity.js";
import { CLASS_LABEL, findAgent, type Agent } from "../agents.js";
import { cleanStaging, MAX_ATTACHMENT_BYTES, sniffImage, stagingDir } from "../bridge/attachments.js";
import { bridgeApplier, drainInbox } from "../bridge/inbox.js";
import { clearPending, writePending, type PendingItem } from "../bridge/pending.js";
import { liveSessions } from "../api.js";
import { eventFile, lastHookCwd, readEvents } from "../hooks.js";
import { InputLeases, LeaseHeld, type Holder } from "../host/lease.js";
import { TmuxHost, type HostedRow, type HostedSession } from "../host/tmux-host.js";
import { logDebug } from "../debug-log.js";
import { inheritedMode } from "../bridge/permission-mode.js";
import { restoreAfterChat } from "./view.js";
import { configDir, die, readBinaryPath, readPromptSuggestions, requireProfile, ROOT } from "../profiles.js";
import { provider as providerOf, type ProviderId } from "../providers.js";
import { readSessionHeader } from "../sessions.js";
import { findClaudeImage, fromClaudeText, readClaudeTranscript } from "../timeline/claude.js";
import { readConfined, sessionFolder, subagentTranscript } from "../lineage.js";
import { workflowAgentTranscript } from "../workflows.js";
import * as fs from "node:fs";
import { fromCodexThread } from "../timeline/codex.js";
import type { AsEvent } from "../timeline/events.js";
import { resolveSession } from "./library.js";
import { resolveDir } from "./routing.js";
import { bindSession, defaultLivenessDeps, deleteLaunch, deriveStatus, findLaunch, gatherLiveness, LaunchWriter, recordResumeError, refreshLaunch } from "../launches.js";
import { launchFile, pruneLaunches, transcriptOf } from "./launches.js";
import { askedTree, madeLine, newWorktree, placeStart, treeOptions } from "../start-choice.js";
import { sessionsSharing, sharedLine } from "./worktree-default.js";

export const LEASE_RENEW_MS = 5_000;
/** A resume that is still alive this long after it started worked; a failure before it is recorded. */
export const RESUME_GRACE_MS = 5_000;
const INBOX_POLL_MS = 300;
const DEFAULT_PAGE = 200;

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
  const cwd = lastHookCwd(events, sessionId) ?? readSessionHeader(s.files.transcript).cwd;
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

/** Events the chat never draws (bookkeeping lines, thinking blocks): dropped before a page
 *  is cut, so the budget goes to the conversation. They are counted in `hidden`. */
const BOOKKEEPING: ReadonlySet<AsEvent["t"]> = new Set(["unknown", "thinking"]);
/** Tools drawn by another event's row (their subagent row, their question card), as the chat folds them. */
const DRAWN_ELSEWHERE = new Set(["Agent", "Task", "AskUserQuestion"]);

/** The event starts a row of the chat (a prompt, an answer, a tool card, a subagent, a card). Pure. */
export function drawsRow(e: AsEvent): boolean {
  switch (e.t) {
    case "message":
    case "subagent.started":
    case "approval.requested":
    case "question.requested":
    case "plan":
    case "error":
    case "notice":
      return true;
    case "tool.started":
      return !DRAWN_ELSEWHERE.has(e.name);
    default:
      return false;
  }
}

export interface Page {
  events: AsEvent[];
  /** Index of the first event among the kept events (bookkeeping dropped). */
  from: number;
  total: number;
  /** User prompts before `from`: what loading earlier turns brings back. */
  earlierPrompts: number;
  /** Dropped bookkeeping events of the whole session, by kind. */
  hidden: Record<string, number>;
}

/**
 * One page, newest last: up to `limit` drawn rows ending before index `before`,
 * or every event from index `from` on when it is given. Bookkeeping is dropped
 * first, so indices count only kept events and stay stable as the session grows. Pure.
 */
export function page(events: readonly AsEvent[], limit = DEFAULT_PAGE, before?: number, from?: number): Page {
  const hidden: Record<string, number> = {};
  const kept: AsEvent[] = [];
  for (const e of events) {
    if (!BOOKKEEPING.has(e.t)) kept.push(e);
    else {
      const k = e.t === "unknown" ? e.kind : e.t;
      hidden[k] = (hidden[k] ?? 0) + 1;
    }
  }
  const end = Math.max(0, Math.min(before ?? kept.length, kept.length));
  let start = end;
  if (from !== undefined) start = Math.max(0, Math.min(from, end));
  else for (let rows = 0; start > 0 && rows < limit; ) if (drawsRow(kept[--start])) rows++;
  let earlierPrompts = 0;
  for (let i = 0; i < start; i++) {
    const e = kept[i];
    if (e.t === "message" && e.role === "user") earlierPrompts++;
  }
  return { events: kept.slice(start, end), from: start, total: kept.length, earlierPrompts, hidden };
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

/** Fields that name or link an event, never text from the transcript. */
const EVENT_REFS = new Set(["t", "id", "toolId", "parentToolId", "agentId", "kind", "role", "decision", "at", "resetsAt"]);

/**
 * Every text of the events with token-shaped strings masked, as `sessions preview` shows a turn. Only
 * the event's own reference fields (its top level) stay untouched; below it, a field named like one
 * (a tool input's `id`) is transcript text, and so is every object key. Pure.
 */
export function redactEvents(events: readonly AsEvent[]): AsEvent[] {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return redactSecrets(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [redactSecrets(k), walk(x)]));
    return v;
  };
  return events.map((e) => Object.fromEntries(Object.entries(e).map(([k, x]) => [k, EVENT_REFS.has(k) && typeof x === "string" ? x : walk(x)])) as AsEvent);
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

export interface TimelineDeps {
  /** How `codex app-server` is started (tests hand in a scripted one). */
  spawn?: Parameters<typeof AppServer.spawn>[2];
}

export async function cmdTimeline(arg: string | undefined, flags: Record<string, string | boolean>, deps: TimelineDeps = {}): Promise<void> {
  if (!arg) die("usage: agent-nexus timeline <session> [--subagent ID] [--json] [--limit N] [--before N] [--from N] [--if-rev REV] | --image MESSAGE_ID [--index N] --json");
  const pageRead = flags.image === undefined && flags.subagent === undefined;
  // Before anything opens the transcript: a caller that already shows this revision is told so, and nothing is read.
  if (flags.json && pageRead && typeof flags["if-rev"] === "string") {
    const s = resolveSession(arg);
    const rev = s ? transcriptRev(s.files.transcript) : null;
    if (s && rev !== null && rev === flags["if-rev"]) return void console.log(JSON.stringify({ key: s.key, provider: s.key.split("/")[0], unchanged: true, rev }));
  }
  const t = target(arg);
  if (flags.image !== undefined) {
    if (typeof flags.image !== "string") die("usage: agent-nexus timeline <session> --image MESSAGE_ID [--index N] --json");
    if (t.provider !== "claude" || !t.transcript) die("--image reads images of Claude transcripts only");
    if (typeof flags.subagent === "string" || flags.subagent === true) die("--image reads the session's own transcript, not a subagent's");
    const index = flags.index === undefined ? 0 : typeof flags.index === "string" && /^\d+$/.test(flags.index) ? Number(flags.index) : -1;
    if (index < 0) die("--index takes a whole number from 0");
    try {
      return void console.log(JSON.stringify(readTranscriptImage(t.transcript, flags.image, index)));
    } catch (err) {
      die((err as Error).message);
    }
  }
  let events: AsEvent[];
  let version: string | null = null;
  let newerThanFixtures = false;
  let truncated = false;
  // Taken before the read: a write during it leaves an older rev, so the next poll reads again.
  const rev = pageRead ? transcriptRev(t.transcript) : null;
  if (typeof flags.subagent === "string" || flags.subagent === true) {
    if (t.provider !== "claude" || !t.transcript) die("--subagent reads Claude subagent transcripts only");
    if (typeof flags.subagent !== "string") die("usage: agent-nexus timeline <session> --subagent ID");
    try {
      ({ events, version, newerThanFixtures, truncated } = readSubagentTimeline(t.transcript, flags.subagent));
    } catch (err) {
      die((err as Error).message);
    }
  } else if (t.provider === "codex") events = await codexHistory(t, deps.spawn);
  else {
    const r = readClaudeTranscript(t.transcript!);
    events = r.events;
    version = r.version;
    newerThanFixtures = r.newerThanFixtures;
  }
  const n = (v: string | boolean | undefined) => (typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined);
  const p = page(events, n(flags.limit) ?? DEFAULT_PAGE, n(flags.before), n(flags.from));
  p.events = redactEvents(p.events);
  if (flags.json) return void console.log(JSON.stringify({ key: t.key, provider: t.provider, version, newerThanFixtures, ...(rev !== null ? { rev } : {}), ...(typeof flags.subagent === "string" ? { subagent: flags.subagent, truncated } : {}), ...p }));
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
/** Does a live hosted window run the session's program (not parked for a chat)? Pure. */
export function terminalHolds(key: string, hosted: readonly Pick<HostedRow, "key" | "parked" | "alive">[]): boolean {
  return hosted.some((s) => s.key === key && s.alive !== false && !s.parked);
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
  const server = spawnAcp(t.agent.binary, t.agent.args, t.cwd, searchPath);
  let send: (c: BridgeCommand) => void = () => {};
  let openNow: () => readonly string[] = () => [];
  let acpBusy: () => boolean = () => false;
  // Answers and messages from outside the chat (CLI, SSH): the bridge decides, once (spec §13.5); messages between turns only.
  const inbox = setInterval(() => parseAcpKey(key) && drainInbox(ROOT, key, bridgeApplier(openNow, (c) => send(c), () => acpBusy())), INBOX_POLL_MS);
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
      onApprovals: (items) => {
        const since = new Date().toISOString();
        const prev = new Map(pendingNow.map((i) => [i.id, i.since]));
        pendingNow = items.map((i) => ({ ...i, since: prev.get(i.id) ?? since }));
        writePending(ROOT, { key, pid: process.pid, items: pendingNow });
      },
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
    try {
      send(JSON.parse(line) as BridgeCommand);
    } catch {
      out({ bridge: "error", message: "not a JSON command" });
    }
  });
  rl.on("close", () => send({ cmd: "close" }));
  await finished;
  rl.close();
  clearInterval(renew);
  clearInterval(inbox);
  clearPending(ROOT, key);
  if (parseAcpKey(key)) leases.release(key, holder);
}

export async function cmdBridge(providerId: ProviderId, arg: string | undefined, flags: Record<string, string | boolean>): Promise<void> {
  if ((flags.new && typeof flags.agent === "string") || arg?.startsWith("acp/")) return cmdAcpBridge(arg, flags);
  // `inherit` (the default): the mode the session last ran in, as in the terminal (see permission-mode.ts).
  const askedMode = typeof flags.mode === "string" ? flags.mode : "inherit";
  if (askedMode !== "inherit" && !PERMISSION_MODES.includes(askedMode as PermissionMode)) die(`--mode is one of inherit, ${PERMISSION_MODES.join(", ")} (approvals are never bypassed)`);
  const model = typeof flags.model === "string" ? flags.model : undefined;
  let t: Target;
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
    // Its window in Agent Nexus runs the program (any provider): the chat starts only once the window is parked for it.
    if (terminalHolds(t.key, hosted)) return refuse(t.key, `${t.key} is open in its terminal in Agent Nexus; switch it to the chat there`);
    if (runsElsewhere(t)) return refuse(t.key, `${t.key} is running in a terminal; open it there, or take it over first`);
    if (stillRuns(t)) return refuse(t.key, `${t.key} is still running from an earlier start in Agent Nexus; wait for it to end, then resume it`);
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
    launch = new LaunchWriter(file, { id: minted ? t.sessionId! : LaunchWriter.newId(t.provider), provider: t.provider, account: t.account, sessionId: t.sessionId, origin: "as-chat", cwd: t.cwd, mode, model: model ?? null, startedAt: new Date().toISOString() });
    launch.write({});
  } else if (t.sessionId) {
    // A session AS did not start gets no record.
    const rec = findLaunch(file, t.provider, t.account, t.sessionId);
    if (rec && refreshLaunch(file, rec.id, { pid: process.pid, mode, model: model ?? null })) {
      launch = new LaunchWriter(file, { id: rec.id, provider: rec.provider, account: rec.account, sessionId: rec.sessionId, origin: rec.origin, cwd: rec.cwd, startedAt: rec.startedAt });
    }
  }
  const resumed = !flags.new && launch !== null;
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
  /** A new session gets its key once the agent names it: the lease and the queue entry follow. */
  const sessionNamed = (id: string) => {
    if (t.sessionId) return;
    // First: the binding is by the process that owns the launch, never guessed later.
    if (launch) {
      bindSession(file, launch.id, id);
      launch.base = { ...launch.base, sessionId: id };
    }
    t.key = `${t.provider}/${t.account}/${id}`;
    t.sessionId = id;
    try {
      leases.acquire(t.key, holder);
    } catch {
      /* a brand-new id: nobody else can hold it */
    }
  };
  const approvals = (items: { id: string; tool: string; summary: string }[]) => {
    const since = new Date().toISOString();
    const prev = new Map(pendingNow.map((i) => [i.id, i.since]));
    pendingNow = items.map((i) => ({ ...i, since: prev.get(i.id) ?? since }));
    writePending(ROOT, { key: t.key, pid: process.pid, items: pendingNow });
  };
  const renew = setInterval(() => {
    if (t.sessionId) leases.acquire(t.key, holder);
    launch?.alive();
  }, LEASE_RENEW_MS);
  const done = () => {
    clearInterval(renew);
    clearInterval(inbox);
    clearPending(ROOT, t.key);
    // A hosted session switched to chat gets its terminal back (Phase 4) — while this bridge
    // still holds the lease, so nobody else can bring it back a second time in between.
    // Handed over to a new chat (SIGUSR2): the window stays parked for it.
    if (t.sessionId && !handedOver) restoreAfterChat(t.key, undefined, `${holder.kind} ${holder.id}`);
    if (t.sessionId) leases.release(t.key, holder);
  };

  const inbox = setInterval(() => t.sessionId && drainInbox(ROOT, t.key, bridgeApplier(openNow, (c) => send(c), () => busy())), INBOX_POLL_MS);
  let finished: Promise<void>;
  if (t.provider === "codex") {
    const server = AppServer.spawn(readBinaryPath("codex") ?? providerOf("codex").binary, configDir("codex", t.account));
    spawned(server.pid ?? undefined);
    finished = new Promise((res) => {
      const b = new CodexBridge({ key: t.key, threadId: t.sessionId, cwd: t.cwd, server, out: (o) => (out(o), "bridge" in o && o.bridge === "exit" && res()), onSession: (id) => sessionNamed(id), onApprovals: (items) => approvals(items) });
      send = (c) => b.command(c);
      openNow = () => b.openApprovals;
      busy = () => b.isRunning;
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
        env: sessionAgentConfigEnv("claude", t.account),
        cwd: t.cwd,
        sessionId: t.sessionId,
        fresh: !!t.sessionId && !t.transcript,
        mode,
        model,
        suggestions: readPromptSuggestions(),
        staging: stagingDir(ROOT, t.key),
        onSession: (id) => sessionNamed(id),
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
      busy = () => b.isRunning || b.queued > 0;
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

/**
 * Session inventory + per-session transfer ("takeover") between Claude profiles.
 *
 * Ground truth (docs + upstream issues, re-verified in scripts/spikes/): a
 * Claude Code session is one file — `<config>/projects/<encoded-cwd>/<id>.jsonl`
 * (plus an optional `<id>/` checkpoint subdir). An ACCOUNT handoff keeps the
 * cwd constant, so the encoded project dir is identical in source and target
 * profile; a takeover is moving that file between two same-named dirs and
 * resuming under the target's CLAUDE_CONFIG_DIR.
 *
 * Iron rules (roadmap: road-to-session-handoff):
 *   - Transcripts are OPAQUE, version-unstable blobs FOR TRANSFER. The only
 *     read in THIS module is `readSessionHeader` — first 64 KiB, capped,
 *     try/catch. There are exactly TWO sanctioned body readers, both guarded +
 *     capped + fenced + degraded-mode, and NO others: read-only TELEMETRY
 *     (context/token counts, `src/telemetry.ts`, road-to-agent-switch-session-
 *     telemetry gate D0) and read-only PREVIEW (the first few conversation
 *     turns for the GUI list, `src/session-preview.ts`, ADR-002). No other
 *     module parses a transcript body.
 *   - Transfers are copy → verify → delete (the `migrateLegacyLayout`
 *     precedent): no step ever leaves zero copies of a transcript.
 *   - Index files (`sessions-index.json`, `history.jsonl`) are never written —
 *     their format is not ours. Resume-by-id is the supported path.
 *   - Same-id divergence is forbidden by construction: move by default,
 *     `--fork-session` forced on keep-source, collision = hard refusal.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { LiveSession, liveSessionPids, liveSessions } from "./api.js";
import { UNCONFIRMED_AFTER_MS, runtimeState } from "./runtime-state.js";
import { readWorkflows } from "./workflows.js";
import { configDir as profileConfigDir, listProfiles } from "./profiles.js";
import {
  confineBelow,
  confineDir,
  copyTreeConfined,
  removeConfined as removeTreeConfined,
  stillConfined,
  writeConfined,
  type ConfinedDir,
} from "./plain-dir.js";
import { existingConfined, listConfined, readConfinedText, removeConfined as removeFileConfined } from "./plain-read.js";
import { sharedHistoryProjects } from "./share.js";

/** The documented encoding of a project cwd into its transcript dir name:
 *  every non-alphanumeric character of the absolute path becomes `-`. */
export function encodeProjectDir(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, "-");
}

/** Best-effort metadata (cwd, summary) from the complete lines in a
 *  transcript's first 64 KiB. Each parse is fenced, a line cut by the cap is
 *  ignored, and absence degrades to nulls — the format is internal and version-unstable,
 *  so a failed parse must never fail a listing. */
const HEADER_CAP = 64 * 1024;

export interface SessionHeader {
  cwd: string | null;
  summary: string | null;
}

function aiTitle(parsed: any): string | null {
  return parsed?.type === "ai-title" && typeof parsed.aiTitle === "string" && parsed.aiTitle.trim() ? parsed.aiTitle.trim() : null;
}

/** The user's own title (`/rename`). Claude Code repeats it like `ai-title`, so the tail sees it too. */
function customTitle(parsed: any): string | null {
  return parsed?.type === "custom-title" && typeof parsed.customTitle === "string" && parsed.customTitle.trim()
    ? parsed.customTitle.trim()
    : null;
}

/** agent-config's refined title (ADR-305): a sidecar beside the transcript,
 *  `<id>.agent-title.json`. Not a transcript read — the file is agent-config's
 *  own, written atomically; anything unreadable degrades to null. */
export const REFINED_TITLE_SUFFIX = ".agent-title.json";
export function refinedTitlePath(jsonl: string): string {
  return jsonl.replace(/\.jsonl$/, "") + REFINED_TITLE_SUFFIX;
}
/** agent-config's `sessions.auto_title` (ADR-305), user-global only, later file wins.
 *  Off hides refined titles already written. Read without a YAML parser: the
 *  key is a two-line block, and anything unreadable means on, the shipped default. */
let autoTitleCache: { at: number; on: boolean } | null = null;
export function refinedTitlesEnabled(env: NodeJS.ProcessEnv = process.env, now = Date.now()): boolean {
  if (autoTitleCache !== null && now - autoTitleCache.at < 5000) return autoTitleCache.on;
  const root = env.EVENT4U_CONFIG_HOME || path.join(os.homedir(), ".event4u", "agent-config");
  let on = true;
  for (const f of [path.join(root, "agent-settings.yml"), path.join(root, "settings", ".agent-settings.yml")]) {
    try {
      const m = /^sessions:[ \t]*\n(?:[ \t]+.*\n|[ \t]*\n)*?[ \t]+auto_title:[ \t]*["']?(\w+)/m.exec(fs.readFileSync(f, "utf8"));
      if (m) on = !["false", "off", "no"].includes((m[1] as string).toLowerCase());
    } catch {
      // Missing file: this layer does not decide.
    }
  }
  autoTitleCache = { at: now, on };
  return on;
}
export function resetRefinedTitlesCache(): void {
  autoTitleCache = null;
}

export function readRefinedTitle(file: string): string | null {
  if (!refinedTitlesEnabled()) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(refinedTitlePath(file), "utf8"));
    const t = typeof raw?.title === "string" ? raw.title.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim() : "";
    return t ? t.slice(0, 120) : null;
  } catch {
    return null;
  }
}

export function readSessionHeader(file: string): SessionHeader {
  const none: SessionHeader = { cwd: null, summary: null };
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return none;
  }
  try {
    const buf = Buffer.alloc(HEADER_CAP);
    const n = fs.readSync(fd, buf, 0, HEADER_CAP, 0);
    const chunk = buf.subarray(0, n).toString("utf8");
    // Claude Code 2.1.x opens with metadata lines that carry no cwd, so scan the
    // complete lines inside the cap. A trailing partial line (cut by the cap) is
    // dropped rather than guessed at.
    const lines = chunk.split("\n");
    if (n === HEADER_CAP) lines.pop();
    let cwd: string | null = null;
    let summary: string | null = null;
    let title: string | null = null;
    let custom: string | null = null;
    for (const line of lines) {
      let parsed: any;
      try {
        parsed = JSON.parse(line);
      } catch {
        continue;
      }
      if (cwd === null && typeof parsed?.cwd === "string") cwd = parsed.cwd;
      if (summary === null && typeof parsed?.summary === "string") summary = parsed.summary;
      title = aiTitle(parsed) ?? title;
      custom = customTitle(parsed) ?? custom;
    }
    // Current Claude Code writes no summary line but repeats an `ai-title`
    // record, the first one far past the head; the newest sits in the tail.
    const size = fs.fstatSync(fd).size;
    if (size > HEADER_CAP) {
      const len = Math.min(size - HEADER_CAP, TAIL_CAP);
      const tail = Buffer.alloc(len);
      fs.readSync(fd, tail, 0, len, size - len);
      for (const line of tail.toString("utf8").split("\n")) {
        try {
          const parsed = JSON.parse(line);
          title = aiTitle(parsed) ?? title;
          custom = customTitle(parsed) ?? custom;
        } catch {
          continue;
        }
      }
    }
    // User's own title > agent-config's refined title > host-generated title.
    return { cwd, summary: custom ?? readRefinedTitle(file) ?? title ?? summary };
  } catch {
    return none;
  } finally {
    fs.closeSync(fd);
  }
}

/** Encoded transcript dirs of the OS temp folders, the folder itself or anything under it. */
function tempProjectPrefixes(): string[] {
  const roots = ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders", os.tmpdir()];
  try {
    roots.push(fs.realpathSync(os.tmpdir()));
  } catch {
    // An unreadable temp dir only loses its realpath alias.
  }
  return [...new Set(roots.map(encodeProjectDir))];
}

/** A session in a temp folder: AI-council calls, scratchpad probes, test runs.
 *  Tool plumbing, not the user's work, so the list leaves it out (owner, 2026-11-24). */
function inTempFolder(projectDir: string, temp: readonly string[]): boolean {
  return temp.some((p) => projectDir === p || projectDir.startsWith(`${p}-`));
}

/** A session just started has nothing written yet; only one left that way this long is abandoned. */
const EMPTY_GRACE_MS = 10 * 60_000;

/** Opened and left before a word was said: no user or assistant record, and quiet past
 *  the grace time. Anything past the head cap has content; a smaller file is read
 *  whole, once per size. */
const emptyCache = new Map<string, { size: number; empty: boolean }>();
function isEmptyTranscript(file: string, st: fs.Stats): boolean {
  if (st.size > HEADER_CAP || Date.now() - st.mtimeMs < EMPTY_GRACE_MS) return false;
  const hit = emptyCache.get(file);
  if (hit && hit.size === st.size) return hit.empty;
  let empty = false;
  try {
    const text = fs.readFileSync(file, "utf8");
    empty = !text.includes('"type":"user"') && !text.includes('"type":"assistant"');
  } catch {
    // Unreadable: keep it listed rather than hide something by mistake.
  }
  emptyCache.set(file, { size: st.size, empty });
  return empty;
}

/** The newest event `timestamp` in a transcript's tail, or null when the tail
 *  names none (a single line longer than the tail, or no stamped records). */
export function lastEventMs(file: string): number | null {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, TAIL_CAP);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].includes('"timestamp"')) continue;
      try {
        const at = Date.parse(JSON.parse(lines[i])?.timestamp);
        if (Number.isFinite(at)) return at;
      } catch {
        continue;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

const activeCache = new Map<string, { mtimeMs: number; size: number; activeMs: number }>();

/** When a transcript was last active: its last recorded event, never later than
 *  the file time. Cached per file until its time or size changes. */
function activeAt(file: string, st: fs.Stats): number {
  const hit = activeCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.activeMs;
  const event = lastEventMs(file);
  const activeMs = event === null ? st.mtimeMs : Math.min(event, st.mtimeMs);
  activeCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, activeMs });
  return activeMs;
}

/** Tools that always stop for the user's answer. Other tools can't be told
 *  apart from one that is still running. */
const QUESTION_TOOLS = new Set(["AskUserQuestion", "ExitPlanMode"]);
const TAIL_CAP = 64 * 1024;

/** Whether the transcript ends on an open question to the user. */
export function awaitingAnswer(file: string): boolean {
  return openQuestion(file) !== null;
}

/**
 * The id of the question the transcript ends on — an AskUserQuestion /
 * ExitPlanMode call with no tool_result after it — or null. The id tells one
 * question from the next, so two in a row are two moments. Reads only the
 * last {@link TAIL_CAP} bytes.
 */
export function openQuestion(file: string): string | null {
  let text: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, TAIL_CAP);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      text = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const open = new Set<string>();
  // The first line may be cut off by the tail window; it fails to parse and is skipped.
  for (const line of text.split("\n")) {
    let d: { message?: { content?: unknown } };
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const content = d?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const p of content as { type?: string; name?: string; id?: string; tool_use_id?: string }[]) {
      if (p?.type === "tool_use" && p.id && p.name && QUESTION_TOOLS.has(p.name)) open.add(p.id);
      else if (p?.type === "tool_result" && p.tool_use_id) open.delete(p.tool_use_id);
    }
  }
  return open.size ? [...open][open.size - 1] : null;
}

export interface SessionRow {
  sessionId: string;
  /** Encoded project dir name (the on-disk truth). */
  projectDir: string;
  /** Decoded cwd when the header yields one (best-effort), else null. */
  cwd: string | null;
  summary: string | null;
  mtimeMs: number;
  /** File creation time — the session's "age" (when it started), distinct from
   *  `mtimeMs` (last activity). Falls back to `mtimeMs` on filesystems that do
   *  not report a birthtime. */
  birthtimeMs: number;
  live: boolean;
  /** Claude Desktop: written in the last minutes while no running process names
   *  it — shown as "recently active", never as live. */
  recentlyActive?: boolean;
  /** The host registry's state word for a live session (`idle`, `busy`, …). */
  hostStatus?: string;
  /** Epoch ms the host last changed that word (`statusUpdatedAt`); absent when it does not say. */
  hostStatusAt?: number;
  /** Codex: who started the thread, when it was not the user (a subagent thread is no root). */
  codexThreadSource?: string;
  /** A hosted Codex window's own OSC 7501 report (`idle`, `working`, `done`, …) and when it arrived. */
  programState?: string;
  programAt?: number;
  /** The hosted window (its host key) this Codex rollout was matched to. */
  hostKey?: string;
  /** The live process, when the host's registry names this session. */
  pid?: number;
  /** How `live` was decided: the registry named this session, or the cwd guess. */
  liveSource?: "registry" | "cwd";
  /** Waiting on the user: an open question in the transcript, or a hook prompt. */
  waiting?: boolean;
  /** What it waits on — the open question's id, or the prompt's time — so the
   *  next wait in the same session is a new one. */
  waitingFor?: string;
  /** Absolute transcript/rollout path — the sanctioned telemetry reader
   *  (src/telemetry.ts) consumes this. Optional so seeded fakes need not set it. */
  file?: string;
}

/** Recent sessions of one profile config dir, newest first, capped at `limit`.
 *  Pure directory scan — works on seeded fakes, shared trees, and win32. Sorts
 *  and caps on `stat` alone, so only the returned rows pay for a header read. */
export function listSessions(
  configDir: string,
  limit: number,
  readHeader: (file: string) => SessionHeader = readSessionHeader,
  /** The temp folders, encoded; injectable because a test's own home lives in one. */
  temp: readonly string[] = tempProjectPrefixes(),
): SessionRow[] {
  const projects = path.join(configDir, "projects");
  let dirs: fs.Dirent[];
  try {
    dirs = fs.readdirSync(projects, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: { file: string; sessionId: string; projectDir: string; st: fs.Stats }[] = [];
  // A profile that itself lives in a temp folder is a throwaway home (a sandbox,
  // a test run): there the temp folder is where the work is, so nothing is hidden.
  const sandbox = inTempFolder(encodeProjectDir(path.resolve(configDir)), temp);
  for (const d of dirs) {
    if (!sandbox && inTempFolder(d.name, temp)) continue;
    // A shared-history tree links `projects/` itself, not its children — but be
    // tolerant of either; only descend into directories (or links to them).
    const dirPath = path.join(projects, d.name);
    let entries: string[];
    try {
      if (!fs.statSync(dirPath).isDirectory()) continue;
      entries = fs.readdirSync(dirPath);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.endsWith(".jsonl")) continue;
      const file = path.join(dirPath, entry);
      let st: fs.Stats;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      // Left out before the cap, so a hidden session never takes a listed one's slot.
      if (isEmptyTranscript(file, st)) continue;
      found.push({ file, sessionId: entry.slice(0, -".jsonl".length), projectDir: d.name, st });
    }
  }
  // The file time is only an upper bound on activity: processes outside the
  // session rewrite old transcripts in bulk. Walk newest-file-first and stop
  // once no remaining file time can beat the cap's last true activity time.
  found.sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  const picked: { file: string; sessionId: string; projectDir: string; st: fs.Stats; activeMs: number }[] = [];
  for (const f of found) {
    if (picked.length >= limit && f.st.mtimeMs <= picked[picked.length - 1].activeMs) break;
    picked.push({ ...f, activeMs: activeAt(f.file, f.st) });
    picked.sort((a, b) => b.activeMs - a.activeMs);
    if (picked.length > limit) picked.pop();
  }
  return picked.map(({ file, sessionId, projectDir, st, activeMs }) => {
    const header = readHeader(file);
    return {
      sessionId,
      projectDir,
      cwd: header.cwd,
      summary: header.summary,
      mtimeMs: activeMs,
      birthtimeMs: st.birthtimeMs || st.mtimeMs,
      live: false,
      file,
    };
  });
}

/** A live pid's working directory, without elevated rights. Verified in
 *  scripts/spikes/g04: `/proc/<pid>/cwd` on linux, `lsof -d cwd` on darwin
 *  (works for same-user processes; claude/codex are node binaries, whose
 *  env/cwd are readable — unlike Apple platform binaries). win32: null
 *  (recent-only inventory there, per roadmap). */
export function pidCwd(pid: number): string | null {
  try {
    if (process.platform === "linux") return fs.readlinkSync(`/proc/${pid}/cwd`);
    if (process.platform === "darwin") {
      const out = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
      const m = /^n(.+)$/m.exec(out);
      return m ? m[1] : null;
    }
  } catch {
    /* fall through */
  }
  return null;
}

/** pid → cwd from an `lsof -Fpn` listing. Pure. */
export function parseLsofCwds(out: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid: number | null = null;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid !== null) cwds.set(pid, line.slice(1));
  }
  return cwds;
}

/** The working folders of many processes in one `lsof`: the daemon asks for
 *  every live session each round, and one call per pid held its loop for
 *  seconds. A pid that is gone is simply missing from the map. */
export function pidCwds(pids: readonly number[]): Map<number, string> {
  if (pids.length === 0) return new Map();
  if (process.platform !== "darwin") {
    const out = new Map<number, string>();
    for (const pid of pids) {
      const cwd = pidCwd(pid);
      if (cwd) out.set(pid, cwd);
    }
    return out;
  }
  const args = ["-a", "-p", pids.join(","), "-d", "cwd", "-Fpn"];
  try {
    return parseLsofCwds(execFileSync("lsof", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch (err: any) {
    // lsof exits 1 when any pid is gone, and still lists the others.
    return parseLsofCwds(typeof err?.stdout === "string" ? err.stdout : "");
  }
}

/**
 * Mark the sessions that belong to a live Claude process. When the process's
 * registry file names its session id, that row is live and carries the host's
 * status. A pid without a readable id falls back to the guess: its cwd encodes
 * to the row's project dir AND the row is that dir's newest transcript (a
 * running session appends to the newest file; older siblings are history).
 */
export function markLive(
  configDir: string,
  rows: SessionRow[],
  cwdOf: (pid: number) => string | null = pidCwd,
  live: LiveSession[] = liveSessions(configDir),
): void {
  if (live.length === 0) return;
  const byId = new Map(rows.map((r) => [r.sessionId, r]));
  const liveDirs = new Set<string>();
  for (const s of live) {
    const row = s.sessionId ? byId.get(s.sessionId) : undefined;
    if (row) {
      row.live = true;
      row.liveSource = "registry";
      row.pid = s.pid;
      if (s.status) row.hostStatus = s.status;
      if (s.statusUpdatedAt !== null) row.hostStatusAt = s.statusUpdatedAt;
      continue;
    }
    // A registry id that is not in the listing (older than the cap) needs no guess.
    if (s.sessionId) continue;
    const cwd = cwdOf(s.pid);
    if (cwd) liveDirs.add(encodeProjectDir(cwd));
  }
  if (liveDirs.size === 0) return;
  const newestPerDir = new Map<string, SessionRow>();
  for (const r of rows) {
    const seen = newestPerDir.get(r.projectDir);
    if (!seen || r.mtimeMs > seen.mtimeMs) newestPerDir.set(r.projectDir, r);
  }
  for (const [dir, row] of newestPerDir) {
    if (liveDirs.has(dir) && !row.live) {
      row.live = true;
      row.liveSource = "cwd";
    }
  }
}

/** Result of {@link detectRunningClaudeProfile}: exactly one profile running
 *  (safe to auto-target), more than one (ambiguous — caller must not guess), or
 *  none. */
export type RunningProfileResult =
  | { kind: "single"; profile: string }
  | { kind: "ambiguous"; profiles: string[] }
  | { kind: "none" };

/**
 * Auto-detect which Claude profile has a live session, for `rebind`'s
 * no-`--profile` resolution. A profile is "running" when its config dir carries
 * a live session pid (`<configDir>/sessions/<pid>.json` whose pid is alive).
 *
 * Returns `single` ONLY when exactly one profile is running — rebind writes a
 * credential store, so the caller must never guess a target across ambiguity;
 * `none` / `ambiguous` leave the caller on its explicit-`--profile` / active
 * fallback. Pure (`livePidsOf` injected) so every branch is unit-tested without
 * touching real processes.
 */
export function detectRunningClaudeProfile(
  profiles: string[],
  configDirOf: (profile: string) => string,
  livePidsOf: (configDir: string) => number[] = liveSessionPids,
): RunningProfileResult {
  const running = profiles.filter((p) => livePidsOf(configDirOf(p)).length > 0);
  if (running.length === 1) return { kind: "single", profile: running[0] };
  if (running.length > 1) return { kind: "ambiguous", profiles: running };
  return { kind: "none" };
}

// ---------- takeover (per-session transfer) ----------------------------------

export interface SessionLocation {
  configDir: string;
  projectDir: string;
  jsonl: string;
  /** The `<id>/` checkpoint subdir next to the transcript, when present. */
  checkpointDir: string | null;
}

/** Where a session id lives inside ONE profile config dir, or null. */
/**
 * The live programs that run a session OF this account. Left out is only a program whose session's
 * transcript lives on ANOTHER Claude account: one left over after its session moved on there (a
 * takeover whose old terminal stayed open) runs nothing here, though it still holds the account's
 * login. A session started a moment ago has no transcript anywhere yet and counts; so does a program
 * that names no session (an older Claude). For "does a session run on this account"; a login swap
 * asks `liveSessionPids` instead, which counts every program.
 */
export function liveSessionsHere(configDir: string): LiveSession[] {
  const here = path.resolve(configDir);
  let others: string[] | null = null;
  const elsewhere = (id: string) => (others ??= listProfiles("claude").map((n) => profileConfigDir("claude", n)).filter((d) => path.resolve(d) !== here)).some((d) => locateSession(d, id) !== null);
  return liveSessions(configDir).filter((x) => !x.sessionId || locateSession(configDir, x.sessionId) !== null || !elsewhere(x.sessionId));
}

/**
 * The live sessions on a profile that are doing something: a turn running, or a
 * workflow or agents still working under one that ended (runtime-state.ts). A
 * session waiting for the person, or whose turn ended minutes or days ago, is not: the limit
 * protection and the switch dialog act on these only (owner, 2026-12-01).
 */
export function activeSessionsHere(configDir: string, now: number = Date.now()): LiveSession[] {
  return liveSessionsHere(configDir).filter((s) => {
    const loc = s.sessionId ? locateSession(configDir, s.sessionId) : null;
    let mtimeMs = 0;
    try {
      if (loc) mtimeMs = fs.statSync(loc.jsonl).mtimeMs;
    } catch {
      /* no transcript yet: only the host's word can make it active */
    }
    const rt = runtimeState({ live: true, hostStatus: s.status ?? undefined, hostStatusAt: s.statusUpdatedAt ?? undefined, mtimeMs }, now);
    // Waiting for the person spends nothing until they act (owner, 2026-12-01).
    if (rt !== null && rt.state === "working") return true;
    // A turn that ended while a workflow or agents it started still run reads idle;
    // that work spends the account like a turn does (as the window shows it).
    return loc !== null && workRunsUnder(loc.jsonl, now);
  });
}

/** A subagent log written within this window: the agent is still at work. */
export const SUBAGENT_FRESH_MS = UNCONFIRMED_AFTER_MS;

/** A workflow with no end, or a subagent that wrote lately, under a live session's transcript. */
function workRunsUnder(transcript: string, now: number): boolean {
  if (readWorkflows(transcript, true, false).some((r) => r.status === "running")) return true;
  const agents = path.join(path.dirname(transcript), path.basename(transcript, ".jsonl"), "subagents");
  let names: string[];
  try {
    names = fs.readdirSync(agents);
  } catch {
    return false;
  }
  return names.some((n) => {
    try {
      return n.endsWith(".jsonl") && now - fs.statSync(path.join(agents, n)).mtimeMs <= SUBAGENT_FRESH_MS;
    } catch {
      return false;
    }
  });
}

export function locateSession(configDir: string, sessionId: string): SessionLocation | null {
  const projects = path.join(configDir, "projects");
  let dirs: string[];
  try {
    dirs = fs.readdirSync(projects);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const jsonl = path.join(projects, d, `${sessionId}.jsonl`);
    if (!fs.existsSync(jsonl)) continue;
    const sub = path.join(projects, d, sessionId);
    return {
      configDir,
      projectDir: d,
      jsonl,
      checkpointDir: fs.existsSync(sub) && fs.statSync(sub).isDirectory() ? sub : null,
    };
  }
  return null;
}

/** The mtime of the newest transcript ONE profile holds for `cwd` — the session
 *  `claude --continue` would open there — or null when it holds none. */
export function newestTranscriptMs(configDir: string, cwd: string): number | null {
  const dir = path.join(configDir, "projects", encodeProjectDir(cwd));
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  let newest: number | null = null;
  for (const e of entries) {
    if (!e.endsWith(".jsonl")) continue;
    try {
      const st = fs.statSync(path.join(dir, e));
      if (st.isFile() && (newest === null || st.mtimeMs > newest)) newest = st.mtimeMs;
    } catch {
      /* gone between the listing and the stat */
    }
  }
  return newest;
}

/** Do two profiles share one history tree (`share on --history`)? Then the
 *  transcript is already visible on the target and file ops would be self-moves
 *  — the takeover degrades to just the resume command. */
export function sharedHistory(srcConfigDir: string, tgtConfigDir: string): boolean {
  try {
    const a = fs.realpathSync(path.join(srcConfigDir, "projects"));
    const b = fs.realpathSync(path.join(tgtConfigDir, "projects"));
    return a === b;
  } catch {
    return false;
  }
}

export interface TransferResult {
  /** Human-readable actions, in execution order. */
  actions: string[];
  /** Target transcript path after the transfer. */
  targetJsonl: string;
}

/**
 * Transfer one session's files from its source location into the target
 * profile. copy → verify → delete-source (unless keepSource): the checkpoint
 * subdir first, the transcript LAST — the transcript is the resume trigger, so
 * any crash mid-way leaves the source fully resumable. Verification is
 * existence + byte size for the transcript (the blob is never read).
 *
 * Throws on a target collision — the caller surfaces it; an existing target
 * file under the same id is a divergence about to happen, never overwritten.
 */
export function transferSession(loc: SessionLocation, tgtConfigDir: string, keepSource: boolean): TransferResult {
  const name = path.basename(loc.jsonl);
  const tgtJsonl = path.join(tgtConfigDir, "projects", loc.projectDir, name);
  const collision = () => new Error(`target already has a transcript for this session id (${tgtJsonl}) — refusing to overwrite`);
  if (present(tgtJsonl)) throw collision();
  // Both sides are the project folder below each profile's `projects/` (which may itself be the
  // person's history link): a source folder swapped for a link is neither read nor emptied, and
  // nothing is copied behind a target folder that is one.
  const src = foundProjectFolder(loc.configDir, loc.projectDir);
  const tgt = projectFolder(tgtConfigDir, loc.projectDir);
  const actions: string[] = [];

  const cp = loc.checkpointDir ? path.basename(loc.checkpointDir) : null;
  // What the source was when its copy started: a move removes it only while it is still that.
  const seenCp = cp ? seenAt(src, cp) : null;
  const seen = seenAt(src, name);
  const made: [string, boolean][] = [];
  const takeBackAll = () => {
    for (const [n, isDir] of made.reverse()) takeBackCopy(tgt, n, isDir);
  };
  if (cp) {
    copyEntry(src, tgt, cp, true);
    made.push([cp, true]);
    actions.push(`copied checkpoint dir ${cp}/`);
  }

  const srcSize = Number(seen.size);
  try {
    // Exclusive, and checked to keep the source's size while it is copied.
    copyEntry(src, tgt, name, false);
  } catch (err) {
    takeBackAll();
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw collision();
    throw err;
  }
  made.push([name, false]);
  actions.push(`copied transcript (${srcSize} bytes, verified)`);
  // The refined title travels with its transcript; best-effort, a title is not data.
  const title = path.basename(refinedTitlePath(loc.jsonl));
  try {
    if (present(path.join(src.dir, title))) {
      copyEntry(src, tgt, title, false);
      made.push([title, false]);
    }
  } catch {
    // The session moves without its refined title; the host title remains.
  }

  if (!keepSource) {
    // A transcript written to (or a checkpoint replaced) after it was copied stays, and the copy goes:
    // two profiles never hold one session id, and nothing newer than the copy is removed.
    for (const [n, s] of [[name, seen], ...(cp && seenCp ? [[cp, seenCp] as const] : [])] as const) {
      if (!unchanged(src, n, s)) {
        takeBackAll();
        throw changedAfterCopy(n);
      }
    }
    if (!removeFileConfined(src, name)) throw new Error(`${src.message} (the transcript was copied to ${tgtJsonl}; its source was left because its folder changed)`);
    removeFileConfined(src, title);
    if (cp) removeTreeConfined(src, cp, { recursive: true });
    actions.push("removed source copy (move complete)");
  } else {
    actions.push("kept source (fork mode)");
  }
  return { actions, targetJsonl: tgtJsonl };
}

/** Remove the transfer copy that carries the ORIGINAL session id from the
 *  target after a keep-source fork: the fork got its own id, so the vehicle
 *  file must go, or two profiles would own the same id (the g02 trap).
 *  Nothing is removed through a project folder that is a link. */
export function cleanupForkVehicle(tgtConfigDir: string, projectDir: string, sessionId: string): void {
  let root: string;
  try {
    root = claudeProjectsRoot(tgtConfigDir);
  } catch {
    return; // a projects/ link share did not make: nothing is removed through it
  }
  const proj = existingConfined(root, [projectDir], projectsMessage);
  if (!proj) return;
  removeFileConfined(proj, `${sessionId}.jsonl`);
  removeFileConfined(proj, path.basename(refinedTitlePath(`${sessionId}.jsonl`)));
  removeTreeConfined(proj, sessionId, { recursive: true });
}

/** Anything at `p`, a link included (`existsSync` follows one). */
function present(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

/** A folder below `<cfg>/projects` is never a link. */
const projectsMessage = (d: string, real: string) => `${d} is a link; Claude sessions are kept only inside ${real}`;

/**
 * Where a profile's Claude sessions are: `<cfg>/projects` when it is a folder (or not there yet),
 * or the real shared history when it is the link `share on --history` made (`sharedHistoryProjects`).
 * Any other link there is refused, with the folder named: nothing is read, written or removed through it.
 */
export function claudeProjectsRoot(configDir: string): string {
  const p = path.join(configDir, "projects");
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return p;
  }
  if (!st.isSymbolicLink()) return p;
  const shared = sharedHistoryProjects(configDir);
  if (shared === null) throw new Error(`${p} is a link that share on --history did not make; Claude sessions are not read, written or removed through it`);
  return shared;
}

/** The project folder below the profile's projects root, made a plain folder when missing. */
function projectFolder(configDir: string, projectDir: string): ConfinedDir {
  return confineDir(claudeProjectsRoot(configDir), [projectDir], projectsMessage);
}

/** The project folder below the profile's projects root as it stands; throws when it is a link, missing or not a folder. */
function foundProjectFolder(configDir: string, projectDir: string): ConfinedDir {
  const c = existingConfined(claudeProjectsRoot(configDir), [projectDir], projectsMessage);
  if (!c) throw new Error(`${path.join(configDir, "projects", projectDir)} is a link or not a plain folder; nothing is taken from behind it`);
  return c;
}

/**
 * Copies `<from>/<name>` (a file, or a folder with everything below it; a link
 * inside is left out, never followed) to `<to>/<name>`, created exclusively.
 * When `from` changed while it was copied, the copy is taken back and it throws.
 */
function copyEntry(from: ConfinedDir, to: ConfinedDir, name: string, isDir: boolean): void {
  const existed = present(path.join(to.dir, name));
  const takeBack = () => {
    if (!existed) takeBackCopy(to, name, isDir);
  };
  try {
    if (isDir) copyTreeConfined(to, name, path.join(from.dir, name), { links: "skip", exclusive: true, message: (d) => `${d} is a link; ${to.message}` });
    else writeConfined(to, name, { copyOf: path.join(from.dir, name) }, { exclusive: true });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") takeBack();
    throw err;
  }
  if (!stillConfined(from)) {
    takeBack();
    throw new Error(`${from.message} (the folder changed while ${name} was copied; nothing was moved)`);
  }
}

/**
 * Moves `<from>/<name>` to `<to>/<name>`: an exclusive confined copy, the
 * file's times kept, then the source removed while its folder is still the one
 * checked. A copy never replaces a rename-through-a-link: Node has no renameat.
 */
function moveEntry(from: ConfinedDir, to: ConfinedDir, name: string, isDir: boolean): void {
  const st = fs.lstatSync(path.join(from.dir, name));
  const seen = seenAt(from, name);
  copyEntry(from, to, name, isDir);
  if (!isDir) keepTimes(to, name, st.atime, st.mtime);
  // Replaced or written to after the copy: the source stays as it is now and the copy goes.
  if (!unchanged(from, name, seen)) {
    takeBackCopy(to, name, isDir);
    throw changedAfterCopy(name);
  }
  const gone = isDir ? removeTreeConfined(from, name, { recursive: true }) : removeFileConfined(from, name);
  if (!gone) throw new Error(`${from.message} (${name} was copied to ${to.dir}; its source was left because its folder changed)`);
}

/** Removes a copy this call made at `<to>/<name>` (a folder with everything below it). */
function takeBackCopy(to: ConfinedDir, name: string, isDir: boolean): void {
  if (isDir) removeTreeConfined(to, name, { recursive: true });
  else removeFileConfined(to, name);
}

/** What `<c>/<name>` is: the entry itself (device, inode), and for a file its size and time. */
interface Seen {
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  isDir: boolean;
}

function seenAt(c: ConfinedDir, name: string): Seen {
  const st = fs.lstatSync(path.join(c.dir, name), { bigint: true });
  return { dev: st.dev, ino: st.ino, size: st.size, mtimeNs: st.mtimeNs, isDir: st.isDirectory() };
}

/** `<c>/<name>` is still what `seen` recorded, in the folder still the one checked: a folder the same folder, a file the same file with the same size and time. */
function unchanged(c: ConfinedDir, name: string, seen: Seen): boolean {
  try {
    if (!stillConfined(c)) return false;
    const now = seenAt(c, name);
    if (now.dev !== seen.dev || now.ino !== seen.ino || now.isDir !== seen.isDir) return false;
    return seen.isDir || (now.size === seen.size && now.mtimeNs === seen.mtimeNs);
  } catch {
    return false;
  }
}

const changedAfterCopy = (name: string) => new Error(`${name} changed after it was copied; it stays where it is and the copy was taken back`);

/** Sets a file's times through a descriptor of the file checked at its name; best-effort, times are metadata. */
function keepTimes(c: ConfinedDir, name: string, atime: Date, mtime: Date): void {
  let fd: number | null = null;
  try {
    if (!stillConfined(c)) return;
    const file = path.join(c.dir, name);
    const before = fs.lstatSync(file, { bigint: true });
    if (!before.isFile()) return;
    fd = fs.openSync(file, fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW ?? 0));
    const st = fs.fstatSync(fd, { bigint: true });
    if (st.dev === before.dev && st.ino === before.ino) fs.futimesSync(fd, atime, mtime);
  } catch {
    // the session moves with a fresh time
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

// ---------- per-session delete (Claude: files; Codex: native command) ---------
//
// Delete turns the latent takeover path-traversal (a raw id joined into an fs
// path) into DIRECT destruction, so a strict id gate runs before any fs access,
// and a realpath-prefix assertion is defense-in-depth behind it. Claude has no
// native session-delete, so deletion is a file op — trash-move by default
// (recoverable), true rm only on `purge`. Codex owns its store (.zst/indexes),
// so codex deletion is delegated to the native CLI, never a manual rollout rm.

/** Canonical UUID (both providers id sessions this way). */
const SESSION_ID_RE =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Strict session-id gate — a canonical UUID only. Rejects `/`, `\`, `..`, and
 *  anything else before the id is ever joined into a filesystem path. MUST be
 *  the first call on the `sessions rm` / `restore` path. */
export function assertValidSessionId(id: string): void {
  if (typeof id !== "string" || !SESSION_ID_RE.test(id)) {
    throw new Error(
      `invalid session id ${JSON.stringify(String(id))} — expected a canonical UUID`,
    );
  }
}

/** Defense-in-depth: the resolved target must live inside `rootDir` after
 *  symlink resolution, or we refuse to touch it. Both paths must exist. */
function assertInside(rootDir: string, target: string): void {
  const root = fs.realpathSync(rootDir);
  const resolved = fs.realpathSync(target);
  const rel = path.relative(root, resolved);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`refusing to operate on a path outside ${rootDir}: ${target}`);
  }
}

const TRASH_DIRNAME = ".agent-switch-trash";
const TRASH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const trashMessage = (d: string, real: string) => `${d} is a link; trashed sessions are kept only inside ${real}`;

export interface DeleteResult {
  mode: "trash" | "purge";
  /** Set when trashed — the handle `restoreSession` takes. */
  trashId: string | null;
  removed: string[];
  /** Anything a best-effort purge could not remove (privacy residue to surface). */
  residue: string[];
}

interface TrashManifest {
  id: string;
  projectDir: string;
  hadCheckpoint: boolean;
  trashedAt: string;
}

/**
 * Delete one Claude session. Ordering is ALWAYS checkpoint-dir first, transcript
 * LAST — a crash mid-delete then leaves a locatable, still-resumable session
 * (`locateSession` keys on `<id>.jsonl`) rather than an orphaned checkpoint.
 * Default is a recoverable trash-move into `<config>/.agent-switch-trash/`;
 * `purge` does the true irreversible `fs.rmSync`. `now` is injectable for tests.
 * Nothing is taken through a project folder that is a link, and nothing is put
 * behind a trash folder that is one.
 */
export function deleteSession(
  loc: SessionLocation,
  opts: { purge?: boolean; now?: number } = {},
): DeleteResult {
  const projectsRoot = path.join(loc.configDir, "projects");
  assertInside(projectsRoot, loc.jsonl);
  if (loc.checkpointDir) assertInside(projectsRoot, loc.checkpointDir);
  const src = foundProjectFolder(loc.configDir, loc.projectDir);
  const name = path.basename(loc.jsonl);
  const cp = loc.checkpointDir ? path.basename(loc.checkpointDir) : null;
  const title = path.basename(refinedTitlePath(loc.jsonl));

  const removed: string[] = [];
  const residue: string[] = [];

  if (opts.purge) {
    if (cp) {
      let gone = false;
      try {
        gone = removeTreeConfined(src, cp, { recursive: true });
      } catch {
        /* residue below */
      }
      (gone ? removed : residue).push(loc.checkpointDir!);
    }
    (removeFileConfined(src, name) ? removed : residue).push(loc.jsonl);
    removeFileConfined(src, title);
    return { mode: "purge", trashId: null, removed, residue };
  }

  const id = path.basename(loc.jsonl, ".jsonl");
  const trashId = `${opts.now ?? Date.now()}-${id}`;
  const entryExisted = present(path.join(loc.configDir, TRASH_DIRNAME, trashId));
  const entry = confineDir(loc.configDir, [TRASH_DIRNAME, trashId], trashMessage);
  const projectsExisted = present(path.join(entry.dir, "projects"));

  // Everything is copied into the entry and its manifest written before a single original is
  // removed: a failure on the way takes back what this call put in the trash and leaves the live
  // session as it was.
  const names: [string, boolean][] = [];
  if (cp) names.push([cp, true]);
  if (present(path.join(src.dir, title))) names.push([title, false]);
  names.push([name, false]);
  const seen = new Map(names.map(([n]) => [n, seenAt(src, n)] as const));
  const copied: [string, boolean][] = [];
  let destProj: ConfinedDir | null = null;
  try {
    destProj = confineBelow(entry, ["projects", loc.projectDir], (d) => `${d} is a link; ${entry.message}`);
    for (const [n, isDir] of names) {
      const st = fs.lstatSync(path.join(src.dir, n));
      copyEntry(src, destProj, n, isDir);
      copied.push([n, isDir]);
      if (!isDir) keepTimes(destProj, n, st.atime, st.mtime);
    }
    for (const [n] of names) if (!unchanged(src, n, seen.get(n)!)) throw changedAfterCopy(n);
    const manifest: TrashManifest = {
      id,
      projectDir: loc.projectDir,
      hadCheckpoint: cp !== null,
      trashedAt: new Date(opts.now ?? Date.now()).toISOString(),
    };
    writeConfined(entry, "manifest.json", JSON.stringify(manifest, null, 2));
  } catch (err) {
    try {
      const trash = existingConfined(loc.configDir, [TRASH_DIRNAME], trashMessage);
      if (!entryExisted && trash) removeTreeConfined(trash, trashId, { recursive: true });
      else if (!projectsExisted) removeTreeConfined(entry, "projects", { recursive: true });
      else if (destProj) for (const [n, isDir] of copied) takeBackCopy(destProj, n, isDir);
    } catch {
      /* the original error says why; the live session is untouched either way */
    }
    throw err;
  }

  // The originals go last, checkpoint first and transcript last (a cut-short delete leaves a
  // resumable session), each only while it is still what was copied.
  for (const [n, isDir] of names) {
    if (!unchanged(src, n, seen.get(n)!)) throw new Error(`${changedAfterCopy(n).message.replace(" and the copy was taken back", "")}; the trash entry ${trashId} holds the copy made before`);
    const gone = isDir ? removeTreeConfined(src, n, { recursive: true }) : removeFileConfined(src, n);
    if (!gone) throw new Error(`${src.message} (${n} was copied to the trash entry ${trashId}; its source was left because its folder changed)`);
    if (n === cp) removed.push(loc.checkpointDir!);
    if (n === name) removed.push(loc.jsonl);
  }

  return { mode: "trash", trashId, removed, residue };
}

/** Restore a trashed Claude session back to its origin. Refuses if a live
 *  transcript already occupies the id (never silently overwrites), and takes
 *  nothing out of, or puts nothing behind, a folder that is a link. */
export function restoreSession(configDir: string, trashId: string): { restored: string } {
  const entryPath = path.join(configDir, TRASH_DIRNAME, trashId);
  const entry = existingConfined(configDir, [TRASH_DIRNAME, trashId], trashMessage);
  if (!entry) throw new Error(`${entryPath} is a link or not a trash entry; nothing is restored from it`);
  const text = readConfinedText(entry, "manifest.json");
  if (text === null) throw new Error(`${path.join(entryPath, "manifest.json")} is not readable (or a link); nothing is restored`);
  const manifest = JSON.parse(text) as TrashManifest;
  if (typeof manifest.id !== "string" || typeof manifest.projectDir !== "string") throw new Error(`${path.join(entryPath, "manifest.json")} does not name a session; nothing is restored`);
  const backJsonl = path.join(configDir, "projects", manifest.projectDir, `${manifest.id}.jsonl`);
  if (present(backJsonl)) {
    throw new Error(`cannot restore: ${backJsonl} already exists`);
  }
  const trashProj = existingConfined(configDir, [TRASH_DIRNAME, trashId, "projects", manifest.projectDir], trashMessage);
  if (!trashProj) throw new Error(`${path.join(entryPath, "projects", manifest.projectDir)} is a link or not a plain folder; nothing is restored from it`);
  const back = projectFolder(configDir, manifest.projectDir);
  if (manifest.hadCheckpoint) moveEntry(trashProj, back, manifest.id, true);
  moveEntry(trashProj, back, `${manifest.id}.jsonl`, false);
  const title = path.basename(refinedTitlePath(`${manifest.id}.jsonl`));
  if (present(path.join(trashProj.dir, title))) moveEntry(trashProj, back, title, false);
  const trash = existingConfined(configDir, [TRASH_DIRNAME], trashMessage);
  if (trash) removeTreeConfined(trash, trashId, { recursive: true });
  return { restored: backJsonl };
}

/** Drop trashed sessions older than the TTL. Best-effort; `now`/`ttlMs`
 *  injectable for tests. Returns how many trash entries were removed; `onSwept`
 *  hears the session id of each one (the name after the first `-`). A trash
 *  folder that is a link is not swept. */
export function sweepTrash(configDir: string, now = Date.now(), ttlMs = TRASH_TTL_MS, onSwept?: (sessionId: string) => void): number {
  const trash = existingConfined(configDir, [TRASH_DIRNAME], trashMessage);
  if (!trash) return 0;
  let swept = 0;
  for (const name of listConfined(trash)) {
    try {
      if (!fs.lstatSync(path.join(trash.dir, name)).isDirectory()) continue;
    } catch {
      continue;
    }
    const ts = Number(name.split("-")[0]);
    if (Number.isFinite(ts) && now - ts > ttlMs && removeTreeConfined(trash, name, { recursive: true })) {
      swept++;
      onSwept?.(name.slice(name.indexOf("-") + 1));
    }
  }
  return swept;
}

/** Does a Claude trash entry with this id exist in this profile? (Lets the CLI
 *  find which profile owns a trash-id without re-deriving the trash path.) */
export function trashedSessionExists(configDir: string, trashId: string): boolean {
  const entry = existingConfined(configDir, [TRASH_DIRNAME, trashId], trashMessage);
  if (!entry) return false;
  try {
    return fs.lstatSync(path.join(entry.dir, "manifest.json")).isFile();
  } catch {
    return false;
  }
}

/** Native codex session action → argv. Spawned with `CODEX_HOME` set to the
 *  profile config dir; codex owns its store, so we never rm rollouts by hand.
 *  NB: codex exits 0 even when the id is not found — the caller inspects output. */
export function codexSessionCommand(action: "archive" | "delete" | "unarchive", sessionId: string): string[] {
  return [action, sessionId];
}

// ---------- Codex parity (verified in scripts/spikes/g03: outcome (a)) --------
//
// Codex CLI's on-disk layout differs from Claude Code's: a session is one
// date-partitioned rollout file — `<config>/sessions/YYYY/MM/DD/rollout-<ISO8601
// timestamp>-<uuid>.jsonl` (optionally `.jsonl.zst`) — with no encoded-cwd
// project dir and no checkpoint subdir. The session id is the trailing UUID in
// the filename. g03 confirmed outcome (a): a rollout MOVED into another
// authenticated CODEX_HOME (preserving the date-partitioned relative path)
// resumes immediately by id — full takeover parity, no index rebuild.
//
// Same iron rules as Claude: transcripts are opaque (never read here), transfers
// are copy → verify → delete, resume-by-id is the supported path. Codex fork
// (`--keep-source`) has NO verified spike, so codex takeover is MOVE-ONLY — the
// caller refuses keep-source rather than risk same-id divergence.

/** The trailing UUID of a codex rollout filename, or null. Anchored on the
 *  `.jsonl[.zst]` tail so the ISO8601 timestamp earlier in the name (which also
 *  contains hyphen-separated digits) can never be mistaken for the id. */
export function codexSessionId(filename: string): string | null {
  const m = /-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.jsonl(?:\.zst)?$/.exec(
    filename,
  );
  return m ? m[1] : null;
}

/** All rollout files under a codex home's `sessions/` tree, as [absPath, dirent-relative].
 *  Bounded recursive scan of the date partitions; tolerant of a missing tree. */
function walkCodexRollouts(sessionsDir: string): string[] {
  const out: string[] = [];
  const stack = [sessionsDir];
  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        stack.push(full);
      } else if (e.isFile() && codexSessionId(e.name) !== null) {
        out.push(full);
      }
    }
  }
  return out;
}

/** Recent codex sessions of one home, newest first, capped at `limit`. The
 *  rollout blob is never read (format is opaque + version-unstable), so `cwd`
 *  and `summary` are null; `projectDir` carries the date-partition path for
 *  display parity with the Claude listing. */
export function listCodexSessions(
  configDir: string,
  limit: number,
  /** The temp folders, encoded; injectable because a test's own home lives in one. */
  temp: readonly string[] = tempProjectPrefixes(),
): SessionRow[] {
  const sessionsDir = path.join(configDir, "sessions");
  const rows: SessionRow[] = [];
  // As for Claude: a profile that itself lives in a temp folder hides nothing.
  const sandbox = inTempFolder(encodeProjectDir(path.resolve(configDir)), temp);
  for (const file of walkCodexRollouts(sessionsDir)) {
    const id = codexSessionId(path.basename(file));
    if (id === null) continue;
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    // AI-council calls run `codex exec` in the OS temp folder: left out before the cap.
    if (!sandbox) {
      const cwd = codexCwdHint(file);
      if (cwd && inTempFolder(encodeProjectDir(cwd), temp)) continue;
    }
    rows.push({
      sessionId: id,
      projectDir: path.relative(sessionsDir, path.dirname(file)),
      cwd: null,
      summary: null,
      mtimeMs: st.mtimeMs,
      birthtimeMs: st.birthtimeMs || st.mtimeMs,
      live: false,
      file,
    });
  }
  rows.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const top = rows.slice(0, limit);
  for (const r of top) {
    const meta = r.file ? codexSessionMeta(r.file) : null;
    if (!meta) continue;
    r.cwd = meta.cwd;
    if (meta.threadSource && meta.threadSource !== "user") r.codexThreadSource = meta.threadSource;
  }
  return top;
}

/** The `cwd` a rollout's `session_meta` names, from its first 4 KiB: it sits ahead of
 *  the base instructions, so the whole line need not be read. Null when not there. */
const CWD_HINT_CAP = 4 * 1024;
function codexCwdHint(file: string): string | null {
  if (file.endsWith(".zst")) return null;
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(CWD_HINT_CAP);
    const n = fs.readSync(fd, buf, 0, CWD_HINT_CAP, 0);
    const m = /"cwd":("(?:[^"\\]|\\.)*")/.exec(buf.subarray(0, n).toString("utf8"));
    return m ? (JSON.parse(m[1]) as string) : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/**
 * What a Codex rollout's first line (`session_meta`) says about where the
 * session works and who started it. Reads at most 256 KiB — the line also
 * carries the base instructions — and keeps only these fields. Measured on
 * codex-cli 0.166.0: `cwd`, `source` (`exec`, …), `thread_source` (`user`, …).
 */
export function codexSessionMeta(file: string): { cwd: string | null; threadSource: string | null } | null {
  let head: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(256 * 1024);
      head = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const line = head.split("\n")[0];
  try {
    const o = JSON.parse(line);
    if (o?.type !== "session_meta") return null;
    const p = o.payload ?? {};
    return { cwd: typeof p.cwd === "string" ? p.cwd : null, threadSource: typeof p.thread_source === "string" ? p.thread_source : null };
  } catch {
    // A first line longer than the window: take the two fields by pattern, nothing else.
    const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec(line)?.[1];
    const ts = /"thread_source":"([a-z_]+)"/.exec(line)?.[1];
    if (!line.startsWith('{"') || !line.includes('"session_meta"')) return null;
    return { cwd: cwd ? JSON.parse(`"${cwd}"`) : null, threadSource: ts ?? null };
  }
}

export interface CodexSessionLocation {
  configDir: string;
  /** Absolute path to the rollout file. */
  rollout: string;
  /** Path of the rollout relative to `configDir` (e.g. `sessions/2026/07/14/rollout-….jsonl`),
   *  preserved verbatim on transfer so the target's date partitions match. */
  rel: string;
}

/** Where a codex session id lives inside ONE home, or null. */
export function locateCodexSession(configDir: string, sessionId: string): CodexSessionLocation | null {
  const sessionsDir = path.join(configDir, "sessions");
  for (const file of walkCodexRollouts(sessionsDir)) {
    if (codexSessionId(path.basename(file)) === sessionId) {
      return { configDir, rollout: file, rel: path.relative(configDir, file) };
    }
  }
  return null;
}

/**
 * Move one codex rollout into the target home, preserving its date-partitioned
 * relative path. copy → verify (byte size) → delete-source, mirroring
 * `transferSession`. Move-only: codex fork is unverified, so there is no
 * keep-source path here (the caller refuses it) — a same-id copy in two homes
 * would be exactly the divergence the move avoids. Throws on a target collision.
 */
export function transferCodexSession(loc: CodexSessionLocation, tgtConfigDir: string): TransferResult {
  const tgtRollout = path.join(tgtConfigDir, loc.rel);
  if (fs.existsSync(tgtRollout)) {
    throw new Error(
      `target already has a rollout for this session id (${tgtRollout}) — refusing to overwrite`,
    );
  }
  // Every date folder below the target home is a plain folder; the copy is created exclusively and
  // checked to keep the source's size, and nothing lands behind a folder swapped for a link.
  // `rel` comes from path.relative, so the host's separator; a POSIX name may hold a backslash.
  const parts = loc.rel.split(path.sep).filter(Boolean);
  const leaf = parts.pop() ?? "";
  // The source side the same way: the rollout is read and removed only in the source home's own
  // date folder, never through one swapped for a link.
  const from = existingConfined(loc.configDir, parts, (d, real) => `${d} is a link; Codex rollouts are taken only from inside ${real}`);
  if (!from) throw new Error(`${path.dirname(loc.rollout)} is a link or not a plain folder inside ${loc.configDir}; the rollout is not taken from behind it`);
  const box = confineDir(tgtConfigDir, parts, (d, real) => `${d} is a link; Codex rollouts are moved only inside ${real}`);
  const actions: string[] = [];

  const srcSize = fs.lstatSync(path.join(from.dir, leaf)).size;
  try {
    copyEntry(from, box, leaf, false);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new Error(`target already has a rollout for this session id (${tgtRollout}) — refusing to overwrite`);
    throw err;
  }
  actions.push(`copied rollout (${srcSize} bytes, verified)`);

  if (!removeFileConfined(from, leaf)) throw new Error(`${from.message} (the rollout was copied to ${tgtRollout}; its source was left because its folder changed)`);
  actions.push("removed source copy (move complete)");
  return { actions, targetJsonl: tgtRollout };
}

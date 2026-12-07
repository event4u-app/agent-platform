/**
 * Session refs on this machine (road-to-one-session-behind-every-door Phase 2):
 * the one resolver every command that takes a session goes through, and
 * `run -c` / `run -r [ref]`. The rules are pure in src/session-ref.ts; this file
 * gathers the sessions and does what the answer says.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";

import type { RunArgs } from "../args.js";
import { liveSessions } from "../api.js";
import { readPending } from "../bridge/pending.js";
import { windowOfSession } from "../host/codex-window.js";
import { InputLeases } from "../host/lease.js";
import { HostUnavailable, TmuxHost } from "../host/tmux-host.js";
import { libraryAll } from "../library.js";
import { configDir, die, listProfiles, ROOT } from "../profiles.js";
import type { ProviderId } from "../providers.js";
import { shellLine } from "../resume.js";
import {
  ambiguousText,
  continueAction,
  continueArgs,
  folderSessions,
  isFullKey,
  numberedList,
  pickFrom,
  resolveRef,
  type RefCandidate,
  type RefContext,
  type RunningFacts,
} from "../session-ref.js";
import { matchHostedRows } from "../program-status.js";
import { codexSessionMeta, listCodexSessions, listSessions, locateCodexSession, locateSession, readSessionHeader } from "../sessions.js";
import { Store, storeFile } from "../store/store.js";
import { claudePreflight, resolveSession } from "./library.js";
import { cmdRun } from "./profiles.js";

/** Sessions read per account: enough for `last`, a prefix and a title, without reading every transcript there is. */
const PER_ACCOUNT = 100;
/** Sessions the `-r` picker offers. */
const PICKER_ROWS = 20;

function real(dir: string, seen: Map<string, string>): string {
  let r = seen.get(dir);
  if (r === undefined) {
    try {
      r = fs.realpathSync.native(dir);
    } catch {
      r = path.resolve(dir);
    }
    seen.set(dir, r);
  }
  return r;
}

/** This folder, spelled as the gathered sessions spell theirs. */
export function hereFolder(cwd: string = process.cwd()): string {
  return real(cwd, new Map());
}

/** The user's own session names (`sessions name`), when the event store is there; never created here. */
async function libraryNames(): Promise<Map<string, string>> {
  const file = storeFile(ROOT);
  if (!fs.existsSync(file)) return new Map();
  try {
    const store = await Store.open(file);
    try {
      return new Map(libraryAll(store).flatMap((e) => (e.name ? [[e.key, e.name] as const] : [])));
    } finally {
      store.close();
    }
  } catch {
    return new Map();
  }
}

interface HostRow {
  key: string;
  provider: string;
  account: string;
  sessionId: string;
  cwd: string;
  startedAt: string;
  alive: boolean;
}

/** A session a ref can name; `hostKey`: the window that runs it, when the host keys it under another id (Codex picks its own thread id). */
export type Candidate = RefCandidate & { hostKey?: string };

/**
 * Join the host's windows to the gathered sessions. A Codex window is keyed by
 * the id the host chose, its rollout by the thread id Codex chose: the two are
 * joined as the sessions list joins them (matchHostedRows), so `run -r` on the
 * rollout attaches to its running window. Only a live window claims a rollout by
 * folder. A window not joined to any session stays a candidate of its own.
 */
export function linkHosted(out: Map<string, Candidate>, hosted: readonly HostRow[], codexRows: readonly { sessionId: string; profile: string; cwd: string | null; birthtimeMs: number }[], realOf: (dir: string) => string): void {
  const joined = new Set<HostRow>();
  for (const [row, h] of matchHostedRows(codexRows, hosted.filter((x) => x.provider === "codex" && x.alive))) {
    const c = out.get(`codex/${row.profile}/${row.sessionId}`);
    if (!c) continue;
    c.hosted = true;
    if (h.key !== c.key) c.hostKey = h.key;
    joined.add(h);
  }
  for (const h of hosted) {
    if (joined.has(h)) continue;
    const cur = out.get(h.key);
    if (cur) cur.hosted = true;
    else out.set(h.key, { key: h.key, provider: h.provider, account: h.account, sessionId: h.sessionId, cwd: realOf(h.cwd), title: null, activeMs: Date.parse(h.startedAt) || 0, hosted: true });
  }
}

/** The window that runs `c` is alive. Pure. */
export function hostedAliveFor(c: Candidate, hosted: readonly HostRow[]): boolean {
  const k = c.hostKey ?? c.key;
  return hosted.some((h) => h.key === k && h.alive);
}

function hostedRows(): HostRow[] {
  if (!TmuxHost.available()) return [];
  try {
    return new TmuxHost(ROOT).list();
  } catch (err) {
    if (err instanceof HostUnavailable) return [];
    throw err;
  }
}

/** How far a folder lookup pages through one account before it stops: bounded, so a huge history never stalls a start. */
const MAX_PER_ACCOUNT = 6_400;

type Row = ReturnType<typeof listSessions>[number];

/**
 * One account's rows, newest first, enough for `enough`: the first `start`
 * rows, then four times as many, until `enough` holds, the account has no
 * more, or `max` is reached. Pure but for `list`.
 */
export function pageRows<R>(list: (limit: number) => R[], enough: (rows: R[]) => boolean, start = PER_ACCOUNT, max = MAX_PER_ACCOUNT): R[] {
  for (let limit = start; ; limit = Math.min(limit * 4, max)) {
    const rows = list(limit);
    if (enough(rows) || rows.length < limit || limit >= max) return rows;
  }
}

/** One session by its full key, looked up directly in its own account: no window of newer sessions hides it. */
function rowsByKey(provider: "claude" | "codex", cfg: string, sessionId: string): Row[] {
  if (provider === "claude") {
    const loc = locateSession(cfg, sessionId);
    if (!loc) return [];
    const st = fs.statSync(loc.jsonl, { throwIfNoEntry: false });
    if (!st) return [];
    const h = readSessionHeader(loc.jsonl);
    return [{ sessionId, projectDir: loc.projectDir, cwd: h.cwd, summary: h.summary, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.mtimeMs, live: false, file: loc.jsonl }];
  }
  const loc = locateCodexSession(cfg, sessionId);
  if (!loc) return [];
  const st = fs.statSync(loc.rollout, { throwIfNoEntry: false });
  if (!st) return [];
  const meta = codexSessionMeta(loc.rollout);
  return [{ sessionId, projectDir: path.dirname(loc.rel), cwd: meta?.cwd ?? null, summary: null, mtimeMs: st.mtimeMs, birthtimeMs: st.birthtimeMs || st.mtimeMs, live: false, file: loc.rollout, ...(meta?.threadSource && meta.threadSource !== "user" ? { codexThreadSource: meta.threadSource } : {}) }];
}

/** What a lookup is for: one full key (read directly), or a folder (paged until `want` of its sessions are in hand per account). */
export interface GatherFor {
  key?: string;
  folder?: string;
  want?: number;
}

/** Every session a ref can name: Claude and Codex on every account, and the hosted ones before their first turn. */
export async function gatherCandidates(scope: RefScope = {}, want: GatherFor = {}): Promise<Candidate[]> {
  const seen = new Map<string, string>();
  const out = new Map<string, Candidate>();
  const codexRows: { sessionId: string; profile: string; cwd: string | null; birthtimeMs: number }[] = [];
  const byKey = want.key !== undefined && isFullKey(want.key) ? want.key.split("/") : null;
  if (byKey) scope = { provider: byKey[0] as ProviderId, account: byKey[1] };
  for (const provider of ["claude", "codex"] as const) {
    if (scope.provider !== undefined && scope.provider !== provider) continue;
    for (const account of listProfiles(provider)) {
      // A profile the command was not asked about is never opened (privacy profiles).
      if (scope.account !== undefined && scope.account !== account) continue;
      const cfg = configDir(provider, account);
      const list = (limit: number) => (provider === "claude" ? listSessions(cfg, limit) : listCodexSessions(cfg, limit));
      const inFolder = (rows: Row[]) => rows.filter((r) => r.cwd !== null && !r.codexThreadSource && real(r.cwd, seen) === want.folder).length >= (want.want ?? 1);
      const all = byKey ? rowsByKey(provider, cfg, byKey.slice(2).join("/")) : want.folder !== undefined ? pageRows(list, inFolder) : list(PER_ACCOUNT);
      // A Codex thread a subagent started is no session a person continues.
      const rows = provider === "claude" ? all : all.filter((r) => !r.codexThreadSource);
      for (const r of rows) {
        const key = `${provider}/${account}/${r.sessionId}`;
        out.set(key, { key, provider, account, sessionId: r.sessionId, cwd: r.cwd ? real(r.cwd, seen) : null, title: r.summary, activeMs: r.mtimeMs });
        if (provider === "codex") codexRows.push({ sessionId: r.sessionId, profile: account, cwd: r.cwd, birthtimeMs: r.birthtimeMs });
      }
    }
  }
  const hosted = hostedRows().filter((h) => (scope.provider === undefined || scope.provider === h.provider) && (scope.account === undefined || scope.account === h.account));
  linkHosted(out, hosted, codexRows, (d) => real(d, seen));
  const names = await libraryNames();
  for (const c of out.values()) c.title = names.get(c.key) ?? c.title;
  return [...out.values()];
}

function context(): RefContext {
  return { folder: hereFolder(), interactive: !!process.stdin.isTTY };
}

/** Which profiles a lookup may open: the account a command was told with --from, and its provider. */
export interface RefScope {
  provider?: ProviderId;
  account?: string;
}

// A full session id goes to the command as typed: its own rule picks the profile
// and names, without reading, the other profiles that hold the same id.
const FULL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One ref → one session, or the command stops with the list or the reason. Null: leave the argument as typed. */
async function resolveOrDie(ref: string, only: (c: RefCandidate) => boolean, scope: RefScope = {}, ctx: RefContext = context()): Promise<RefCandidate[] | null> {
  if (isFullKey(ref) || FULL_ID.test(ref)) return null;
  // Refused before anything is read: the answer does not depend on the sessions.
  const quick = ref === "last" && !ctx.interactive ? resolveRef(ref, [], ctx) : null;
  const r = quick ?? resolveRef(ref, (await gatherCandidates(scope, ref === "last" ? { folder: ctx.folder } : {})).filter(only), ctx);
  if (r.kind === "pass") return null;
  if (r.kind === "refused" || r.kind === "none") die(r.reason);
  if (r.kind === "ambiguous") die(ambiguousText(ref, r.matches));
  return r.matches;
}

/** For a command that takes a key (or a bare id it looks up itself): the key of the one session `ref` names. */
export async function refToKey(ref: string | undefined, only: (c: RefCandidate) => boolean = () => true, scope: RefScope = {}, opts: { window?: boolean } = {}): Promise<string | undefined> {
  if (ref === undefined) return undefined;
  const m = (await resolveOrDie(ref, only, scope)) as Candidate[] | null;
  if (!m) {
    if (!opts.window) return ref;
    const keys = await windowKeysOf(ref);
    if (keys.length > 1) die(`"${ref}" runs in ${keys.length} hosted windows; name one by its key:\n${keys.map((k, i) => `  ${i + 1}. ${k}`).join("\n")}`);
    return keys[0] ?? ref;
  }
  // One id in several accounts: a key-taking command needs the account too.
  if (m.length > 1) die(ambiguousText(ref, m));
  // A command that acts on the window takes the window's key: a hosted Codex is keyed by the host's id, not its thread id.
  return opts.window ? (m[0]!.hostKey ?? m[0]!.key) : m[0]!.key;
}

/**
 * The hosted windows a full key or a full id names. The host's own key wins; a
 * Codex rollout's key or thread id is joined to its window (src/host/codex-window.ts,
 * the sessions list's own join). Only an account with a live hosted Codex window
 * is read, so a lookup opens no profile nothing runs in.
 */
export async function windowKeysOf(ref: string, hosted: readonly HostRow[] = hostedRows(), rowsOf?: Parameters<typeof windowOfSession>[2]): Promise<string[]> {
  if (isFullKey(ref)) {
    const w = windowOfSession(ref, hosted, rowsOf);
    return w ? [w] : [];
  }
  if (!FULL_ID.test(ref)) return [];
  const exact = hosted.filter((h) => h.sessionId.toLowerCase() === ref.toLowerCase()).map((h) => h.key);
  const accounts = [...new Set(hosted.filter((h) => h.provider === "codex" && h.alive).map((h) => h.account))];
  const joined = accounts.flatMap((a) => windowOfSession(`codex/${a}/${ref}`, hosted, rowsOf) ?? []);
  return [...new Set([...exact, ...joined])];
}

/** A session that has a door now: its chat holds it (a live lease), Agent Nexus hosts it, or its bridge files approvals. Reads only the app's own files. */
function hasDoor(key: string): boolean {
  const leases = new InputLeases(ROOT);
  const l = leases.read(key);
  if (l && !leases.stale(l)) return true;
  if (hostedRows().some((h) => h.key === key && h.alive)) return true;
  return readPending(ROOT).some((f) => f.key === key);
}

/**
 * The key of the session a bare full id names, among the sessions with a door
 * (open in a chat, hosted, or filing approvals); several accounts → the list
 * and exit 1. Looked up by asking each account's door for the key, never by
 * reading a profile's transcripts (privacy profiles). Null: no door has it.
 */
export function doorKeyOf(id: string, hasDoorFn: (key: string) => boolean = hasDoor, profiles: (p: ProviderId) => string[] = listProfiles): string[] {
  if (!FULL_ID.test(id)) return [];
  return (["claude", "codex"] as const).flatMap((p) => profiles(p).map((a) => `${p}/${a}/${id}`)).filter(hasDoorFn);
}

/** For send / answer, which need a session's key: `refToKey`, and a bare full id becomes the key of the one door that holds it. */
export async function refToDoorKey(ref: string | undefined): Promise<string | undefined> {
  if (ref !== undefined && FULL_ID.test(ref)) {
    const keys = doorKeyOf(ref);
    if (keys.length > 1) die(`"${ref}" is open in ${keys.length} accounts; name one by its key:\n${keys.map((k, i) => `  ${i + 1}. ${k}`).join("\n")}`);
    if (keys.length === 1) return keys[0];
  }
  return refToKey(ref, () => true, {}, { window: true });
}

/** For a command that takes a bare id: the id, and the provider and account when only one account holds it. */
export async function refToId(ref: string | undefined, only: (c: RefCandidate) => boolean = () => true, scope: RefScope = {}): Promise<{ id: string | undefined; provider?: ProviderId; account?: string }> {
  if (ref === undefined) return { id: undefined };
  const m = await resolveOrDie(ref, only, scope);
  if (!m) return { id: ref };
  const first = m[0]!;
  // Several accounts hold this id: the command's own rule for that applies (it names them).
  return m.length === 1 ? { id: first.sessionId, provider: first.provider as ProviderId, account: first.account } : { id: first.sessionId };
}

async function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  const answer: string = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  return answer;
}

export function runningFacts(c: Candidate): RunningFacts {
  const leases = new InputLeases(ROOT);
  const lease = leases.read(c.key) ?? (c.hostKey ? leases.read(c.hostKey) : null);
  const hostedAlive = hostedAliveFor(c, hostedRows());
  // Codex leaves no per-session record of a running process; the lease and the host still speak for it.
  const livePid = c.provider === "claude" ? (liveSessions(configDir("claude", c.account)).find((s) => s.sessionId === c.sessionId)?.pid ?? null) : null;
  return { hostedAlive, lease, leaseStale: lease ? leases.stale(lease) : false, livePid };
}

/**
 * `run -c` (the newest session of this folder, across accounts and providers)
 * and `run -r [ref]` (a numbered picker of this folder's sessions, or the one
 * the ref names). Already running → attach; held by a chat → refused.
 */
export async function cmdRunPick(r: RunArgs): Promise<void> {
  const pick = r.pick!;
  if (r.cwd !== undefined && !(fs.existsSync(r.cwd) && fs.statSync(r.cwd).isDirectory())) die(`no such folder: ${r.cwd}`);
  const ctx: RefContext = { folder: hereFolder(r.cwd ?? process.cwd()), interactive: !!process.stdin.isTTY };
  const ref = pick.mode === "continue" ? "last" : pick.ref;
  let target: Candidate;
  if (ref !== undefined) {
    const quick = ref === "last" && !ctx.interactive ? resolveRef(ref, [], ctx) : null;
    const cands = quick ? [] : await gatherCandidates({}, isFullKey(ref) ? { key: ref } : ref === "last" ? { folder: ctx.folder } : {});
    const res = quick ?? resolveRef(ref, cands, ctx);
    if (res.kind === "refused" || res.kind === "none") die(res.reason);
    if (res.kind === "ambiguous") die(ambiguousText(ref, res.matches));
    const found = res.kind === "match" ? res.matches : cands.filter((c) => c.key === ref);
    if (found.length === 0) die(`no session matches "${ref}" by id or title (agent-nexus sessions lists them)`);
    if (found.length > 1) die(ambiguousText(ref, found));
    target = found[0]!;
  } else {
    const list = folderSessions(await gatherCandidates({}, { folder: ctx.folder, want: PICKER_ROWS }), ctx.folder).slice(0, PICKER_ROWS);
    if (list.length === 0) die(`no session has run in ${ctx.folder} yet`);
    if (!ctx.interactive) die(`which session? With no keyboard to ask on, name one: agent-nexus run -r <ref>\n${numberedList(list)}`);
    console.error(`Sessions of ${ctx.folder}:\n${numberedList(list)}`);
    const chosen = pickFrom(list, await ask(`Which one? [1-${list.length}] `));
    if (!chosen) die("no session picked");
    target = chosen;
  }

  const act = continueAction(target.key, runningFacts(target));
  if (act.do === "refuse") die(act.reason);
  if (act.do === "attach") {
    console.error(`${target.key} already runs in Agent Nexus; joining it here. Detaching leaves it running.`);
    const argv = new TmuxHost(ROOT).view(target.hostKey ?? target.key, `cli${process.pid}`);
    const res = spawnSync(argv[0]!, argv.slice(1), { stdio: "inherit" });
    process.exitCode = res.status ?? 0;
    return;
  }
  const cwd = target.cwd;
  if (!cwd || !fs.existsSync(cwd)) die(`the folder ${cwd ?? "(not recorded)"} of ${target.key} is gone; see what still fits: agent-nexus sessions resume ${target.key}`);
  // What does not fit is said before the start, as the `sessions resume` dry run says it.
  if (target.provider === "claude") {
    const s = resolveSession(target.key);
    if (s && fs.existsSync(s.files.transcript)) {
      const p = claudePreflight(s, "continue");
      for (const c of p.checks.filter((x) => !x.ok)) console.error(`! ${c.text}`);
      if (p.target === "new_worktree") console.error(`${p.suggestion} That is: ${shellLine(["agent-nexus", "sessions", "resume", target.key, "--yes"])}`);
    }
  }
  let args: string[];
  try {
    args = continueArgs(target, r.args);
  } catch (e) {
    die((e as Error).message);
  }
  console.error(`Continuing ${target.key}${target.title ? ` (${target.title})` : ""} in ${cwd}.`);
  return cmdRun(target.provider as ProviderId, target.account, args, cwd, {
    continuation: true,
    ...(r.tmux ? { tmux: true } : {}),
    ...(r.force ? { force: true } : {}),
    ...(r.model !== undefined ? { model: r.model } : {}),
    ...(r.effort !== undefined ? { effort: r.effort } : {}),
  });
}

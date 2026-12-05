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
import { listCodexSessions, listSessions } from "../sessions.js";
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

function hostedRows(): { key: string; provider: string; account: string; sessionId: string; cwd: string; startedAt: string; alive: boolean }[] {
  if (!TmuxHost.available()) return [];
  try {
    return new TmuxHost(ROOT).list();
  } catch (err) {
    if (err instanceof HostUnavailable) return [];
    throw err;
  }
}

/** Every session a ref can name: Claude and Codex on every account, and the hosted ones before their first turn. */
export async function gatherCandidates(scope: RefScope = {}): Promise<RefCandidate[]> {
  const seen = new Map<string, string>();
  const out = new Map<string, RefCandidate>();
  for (const provider of ["claude", "codex"] as const) {
    if (scope.provider !== undefined && scope.provider !== provider) continue;
    for (const account of listProfiles(provider)) {
      // A profile the command was not asked about is never opened (privacy profiles).
      if (scope.account !== undefined && scope.account !== account) continue;
      const cfg = configDir(provider, account);
      // A Codex thread a subagent started is no session a person continues.
      const rows = provider === "claude" ? listSessions(cfg, PER_ACCOUNT) : listCodexSessions(cfg, PER_ACCOUNT).filter((r) => !r.codexThreadSource);
      for (const r of rows) {
        const key = `${provider}/${account}/${r.sessionId}`;
        out.set(key, { key, provider, account, sessionId: r.sessionId, cwd: r.cwd ? real(r.cwd, seen) : null, title: r.summary, activeMs: r.mtimeMs });
      }
    }
  }
  for (const h of hostedRows()) {
    if ((scope.provider !== undefined && scope.provider !== h.provider) || (scope.account !== undefined && scope.account !== h.account)) continue;
    const cur = out.get(h.key);
    if (cur) cur.hosted = true;
    else out.set(h.key, { key: h.key, provider: h.provider, account: h.account, sessionId: h.sessionId, cwd: real(h.cwd, seen), title: null, activeMs: Date.parse(h.startedAt) || 0, hosted: true });
  }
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
  const r = quick ?? resolveRef(ref, (await gatherCandidates(scope)).filter(only), ctx);
  if (r.kind === "pass") return null;
  if (r.kind === "refused" || r.kind === "none") die(r.reason);
  if (r.kind === "ambiguous") die(ambiguousText(ref, r.matches));
  return r.matches;
}

/** For a command that takes a key (or a bare id it looks up itself): the key of the one session `ref` names. */
export async function refToKey(ref: string | undefined, only: (c: RefCandidate) => boolean = () => true, scope: RefScope = {}): Promise<string | undefined> {
  if (ref === undefined) return undefined;
  const m = await resolveOrDie(ref, only, scope);
  if (!m) return ref;
  // One id in several accounts: a key-taking command needs the account too.
  if (m.length > 1) die(ambiguousText(ref, m));
  return m[0]!.key;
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

function runningFacts(c: RefCandidate): RunningFacts {
  const leases = new InputLeases(ROOT);
  const lease = leases.read(c.key);
  const hostedAlive = hostedRows().some((h) => h.key === c.key && h.alive);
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
  let target: RefCandidate;
  if (ref !== undefined) {
    const quick = ref === "last" && !ctx.interactive ? resolveRef(ref, [], ctx) : null;
    const cands = quick ? [] : await gatherCandidates();
    const res = quick ?? resolveRef(ref, cands, ctx);
    if (res.kind === "refused" || res.kind === "none") die(res.reason);
    if (res.kind === "ambiguous") die(ambiguousText(ref, res.matches));
    const found = res.kind === "match" ? res.matches : cands.filter((c) => c.key === ref);
    if (found.length === 0) die(`no session matches "${ref}" by id or title (agent-nexus sessions lists them)`);
    if (found.length > 1) die(ambiguousText(ref, found));
    target = found[0]!;
  } else {
    const list = folderSessions(await gatherCandidates(), ctx.folder).slice(0, PICKER_ROWS);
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
    const argv = new TmuxHost(ROOT).view(target.key, `cli${process.pid}`);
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

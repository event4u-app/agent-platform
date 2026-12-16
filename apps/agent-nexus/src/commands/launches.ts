/**
 * `agent-nexus launches dismiss|undismiss <id>` and `launches list [--json]` —
 * the user's side of the launch records (src/launches.ts), plus the wiring the
 * bridge, `run` and the engine share: when a start is recorded, and the
 * bounded housekeeping run.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import {
  classifyStart,
  defaultLivenessDeps,
  deriveStatus,
  dismissLaunch,
  findLaunch,
  gatherLiveness,
  hostedKeys,
  launchJson,
  LaunchWriter,
  readLaunchesFrom,
  reconcileLaunches,
  reachFromEnv,
  refreshLaunch,
  type LaunchReach,
  undismissLaunch,
  validLaunchId,
  type LaunchRecord,
} from "../launches.js";
import { carriedLaunch, defaultCarryDeps } from "../launch-carry.js";
import { continuationReach } from "../continuation-reach.js";
import { configDir, die, listProfiles, ROOT } from "../profiles.js";
import { PROVIDER_IDS, type ProviderId } from "../providers.js";
import { listCodexSessions, listSessions, locateSession } from "../sessions.js";
import { sessionKey, storeFile } from "../store/store.js";

const USAGE = "usage: agent-nexus launches dismiss|undismiss <id> | list [--json]";
/** Housekeeping from a chat or run start at most this often; the engine runs it at its own start. */
const PRUNE_EVERY_MS = 60 * 60_000;

export function launchFile(root = ROOT): string {
  return storeFile(root);
}

export function cmdLaunches(sub: string | undefined, id: string | undefined, flags: Record<string, string | boolean> = {}): void {
  const file = launchFile();
  if (sub === "list") {
    const rows = readLaunchesFrom(file);
    if (flags.json) return void console.log(JSON.stringify(rows, null, 2));
    for (const r of rows) console.log(`${r.id}  ${r.provider}/${r.account}  ${r.origin}  ${r.lastAliveAt ?? r.startedAt}${r.dismissedAt ? "  [dismissed]" : ""}`);
    return;
  }
  if (sub !== "dismiss" && sub !== "undismiss") die(USAGE);
  if (!id || !validLaunchId(id)) die(USAGE);
  let found: boolean;
  try {
    found = sub === "dismiss" ? dismissLaunch(file, id) : undismissLaunch(file, id);
  } catch (err) {
    die(`launch records are not readable: ${(err as Error).message}`);
  }
  if (!found) die(`no launch ${id}`);
  if (flags.json) console.log(JSON.stringify({ id, dismissed: sub === "dismiss" }));
  else console.log(sub === "dismiss" ? `Dismissed ${id}.` : `${id} is listed again.`);
}

/** Does the record's session have a transcript? Codex: a thread is only bound once it exists. */
export function transcriptOf(r: Pick<LaunchRecord, "provider" | "account" | "sessionId">): { file: string; mtimeMs: number } | null {
  if (!r.sessionId) return null;
  if (r.provider !== "claude") return { file: "", mtimeMs: 0 };
  try {
    const loc = locateSession(configDir("claude", r.account), r.sessionId);
    return loc ? { file: loc.jsonl, mtimeMs: fs.statSync(loc.jsonl).mtimeMs } : null;
  } catch {
    return null;
  }
}

/**
 * Bring the records in line with what can be observed. `scan` lists the bounded
 * recent sessions per account so redundant records can go; without it (a chat or
 * run start) nothing is dropped as redundant. `throttle` skips the run when one
 * happened in the last hour, so a start never pays for it twice.
 */
export function pruneLaunches(o: { root?: string; scan?: boolean; throttle?: boolean; now?: number } = {}): void {
  const root = o.root ?? ROOT;
  const file = launchFile(root);
  if (!fs.existsSync(file)) return;
  const now = o.now ?? Date.now();
  const marker = path.join(path.dirname(file), "launches-pruned");
  try {
    if (o.throttle && now - fs.statSync(marker).mtimeMs < PRUNE_EVERY_MS) return;
  } catch {
    // never pruned here
  }
  try {
    fs.writeFileSync(marker, "");
  } catch {
    // the next start tries again
  }
  const accounts = new Map(PROVIDER_IDS.map((p) => [p, safe(() => listProfiles(p), [] as string[])]));
  let scanned: Set<string> | undefined;
  if (o.scan) {
    scanned = new Set();
    for (const p of ["claude", "codex"] as const) {
      for (const a of accounts.get(p) ?? []) {
        const rows = safe(() => (p === "codex" ? listCodexSessions(configDir(p, a), 50) : listSessions(configDir(p, a), 50)), []);
        for (const r of rows) scanned.add(sessionKey(p, a, r.sessionId));
      }
    }
  }
  const deps = defaultLivenessDeps(root, (p, a) => configDir(p as ProviderId, a), now);
  reconcileLaunches(file, {
    now,
    accounts: (p) => accounts.get(p as ProviderId) ?? [],
    transcript: (r) => transcriptOf(r) !== null,
    liveness: (r) => gatherLiveness(r, transcriptOf(r)?.mtimeMs ?? null, deps),
    scanned,
    busyMs: o.scan ? 2_000 : undefined,
  });
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/**
 * `run`'s record for a Claude start: a fresh interactive start gets a minted
 * `--session-id`; a resume of a session AS started refreshes its record; anything
 * else (a print run, a subcommand, an unknown flag) is passed on untouched and
 * unrecorded. Never throws.
 */
export function runLaunch(account: string, args: string[], env: NodeJS.ProcessEnv = process.env, startReach?: LaunchReach): { args: string[]; writer: LaunchWriter | null } {
  const kind = classifyStart(args);
  if (!kind.interactive) return { args, writer: null };
  const file = launchFile();
  const origin = env.AGENT_SWITCH_ORIGIN === "pty" ? "as-pty" : "as-terminal";
  let writer: LaunchWriter | null = null;
  try {
    if (!kind.resumes) {
      const id = LaunchWriter.newId("claude");
      args = ["--session-id", id, ...args];
      const now = new Date().toISOString();
      const reach = startReach ?? reachFromEnv(env);
      writer = new LaunchWriter(file, { id, provider: "claude", account, sessionId: id, origin, cwd: process.cwd(), startedAt: now, ...(reach ? { reach } : {}) });
      // `run` blocks in its spawn and cannot beat: alive is written here and at the end only.
      writer.write({ pid: process.pid, lastAliveAt: now });
    } else if (kind.existing) {
      // Claude drops added folders on resume (probe 0.2): the session's own recorded reach is passed again.
      args = [...continuationReach("claude", account, kind.existing, process.cwd(), args, { launchFile: file }), ...args];
      const rec = findLaunch(file, "claude", account, kind.existing);
      if (rec && refreshLaunch(file, rec.id, { pid: process.pid })) {
        writer = new LaunchWriter(file, LaunchWriter.continuing(rec));
      }
    }
    pruneLaunches({ throttle: true });
  } catch {
    // a record is never a reason not to start
  }
  return { args, writer };
}

/** What `sessions --json` needs of a scanned row to attach its launch facts. */
export interface ScannedRow {
  profile: string;
  sessionId: string;
  live: boolean;
  liveSource?: "registry" | "cwd";
  hostKey?: string;
  mtimeMs: number;
}

const APPEND_MAX = 50;
const APPEND_LOOK = 200;

/**
 * `origin`, `launch` and `status` for the rows of `sessions --json`, and the rows
 * AS started that the bounded scan did not reach (newest first, at most 50).
 * Read-only: derives, never writes. An unreadable store gives provenance only.
 */
export function launchFields(
  provider: ProviderId,
  rows: readonly ScannedRow[],
  profiles: readonly string[],
  root = ROOT,
  now = Date.now(),
): { of: (r: ScannedRow) => Record<string, unknown>; extra: Record<string, unknown>[]; reachOf: (r: ScannedRow) => string[] | null } {
  const records = readLaunchesFrom(launchFile(root)).filter((r) => r.provider === provider && profiles.includes(r.account));
  const byKey = new Map<string, LaunchRecord>();
  for (const r of records) if (r.sessionId && !byKey.has(sessionKey(r.provider, r.account, r.sessionId))) byKey.set(sessionKey(r.provider, r.account, r.sessionId), r);
  const hosted = hostedKeys(root);
  let deps: ReturnType<typeof defaultLivenessDeps> | null = null;
  const liveness = () => (deps ??= defaultLivenessDeps(root, (p, a) => configDir(p as ProviderId, a), now));
  const facts = (rec: LaunchRecord, transcript: boolean, mtimeMs: number | null, rowLive: boolean) => {
    const d = liveness();
    const derived = deriveStatus(rec, { liveness: gatherLiveness(rec, mtimeMs, d, rowLive), transcript }, d.nowMs, d.bootMs);
    return { derived, fields: { origin: rec.origin, launch: { ...launchJson(rec, derived), ...(rec.dismissedAt ? { dismissedAt: rec.dismissedAt } : {}) }, ...(derived.status ? { status: derived.status } : {}) } };
  };
  const of = (r: ScannedRow): Record<string, unknown> => {
    const key = sessionKey(provider, r.profile, r.sessionId);
    const rec = byKey.get(key);
    if (!rec) return { origin: hosted.has(key) || r.hostKey ? "as-hosted" : "external" };
    try {
      // A live mark the scan proved (a registry pid file, a hosted window), not the folder guess.
      return facts(rec, true, r.mtimeMs, r.live && (r.liveSource === "registry" || !!r.hostKey)).fields;
    } catch {
      return { origin: rec.origin };
    }
  };
  const seen = new Set(rows.map((r) => sessionKey(provider, r.profile, r.sessionId)));
  const extra: Record<string, unknown>[] = [];
  let looked = 0;
  for (const rec of records) {
    if (extra.length >= APPEND_MAX || looked >= APPEND_LOOK) break;
    if (rec.dismissedAt || (rec.sessionId && seen.has(sessionKey(rec.provider, rec.account, rec.sessionId)))) continue;
    looked++;
    try {
      const t = transcriptOf(rec);
      const { derived, fields } = facts(rec, t !== null, t?.mtimeMs || null, false);
      if (!derived.status) continue;
      if (rec.sessionId) seen.add(sessionKey(rec.provider, rec.account, rec.sessionId));
      extra.push({
        provider,
        profile: rec.account,
        // An unnamed Codex launch has no session id yet: its launch id stands in (`launch.id === sessionId`).
        sessionId: rec.sessionId ?? rec.id,
        projectDir: "",
        cwd: rec.cwd,
        summary: null,
        mtimeMs: t?.mtimeMs || Date.parse(rec.lastAliveAt ?? rec.startedAt),
        birthtimeMs: Date.parse(rec.startedAt),
        live: derived.status === "live",
        ...(t?.file ? { file: t.file } : {}),
        context: null,
        armed: null,
        cache: null,
        git: null,
        prs: [],
        ...fields,
      });
    } catch {
      // one bad record never blocks the list
    }
  }
  /** The checkouts the row's launch reaches, its start checkout first (projects 4.1); null without a launch record. */
  // The listed accounts' records are already in memory; only a takeover from an unlisted account opens the store.
  const store = defaultCarryDeps(root);
  const carry = { ...store, find: (p: string, a: string, s: string) => (p === provider && profiles.includes(a) ? (byKey.get(sessionKey(p, a, s)) ?? null) : store.find(p, a, s)) };
  const reachOf = (r: ScannedRow): string[] | null => {
    const key = sessionKey(provider, r.profile, r.sessionId);
    return byKey.get(key)?.reach ?? carriedLaunch(key, carry)?.record.reach ?? null;
  };
  return { of, extra, reachOf };
}

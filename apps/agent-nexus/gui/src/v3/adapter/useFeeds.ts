/** The reads only the v3 window needs, polled next to the 2.11 engines. Each
 *  feed keeps its last good value and the time it was read; a failing read
 *  leaves the previous value in place, so one broken CLI call never blanks a
 *  zone. */

import { useEffect, useRef, useState } from "react";

import * as ipc from "../../ipc.js";
import type { SessionRow } from "../../transforms.js";
import type { AwayDigest, NeedItem } from "../needs.js";
import type { AgentsList, RemoteState, EngineHealth, HistoryRow, HostList, LibraryList, OpenTargetsGlobal } from "./feeds.js";
import { readSnapshot, saveSnapshot } from "../../vm/snapshot.js";
import { feedSnapshotsPaused } from "../../vm/view-caches.js";
import { pollTopic } from "./engine-notices.js";

export const FEEDS_POLL_MS = 10_000;
/** Library, Open-in, Agents and Remote settings change only through the app: every 6th tick. */
export const SLOW_EVERY = 6;

export interface V3Feeds {
  needs: { items: NeedItem[]; away: AwayDigest | null; history: HistoryRow[] } | null;
  engine: EngineHealth | null;
  host: HostList | null;
  library: LibraryList | null;
  openTargets: OpenTargetsGlobal | null;
  agents: AgentsList | null;
  remote: RemoteState | null;
  /** `terminal-sync --json`: Settings › Open in. */
  terminalSync: { enabled: boolean } | null;
  /** `sessions --provider codex --json`; the 2.11 poll reads Claude only. */
  codexRows: SessionRow[];
  /** `activity --limit 200 --json`: the History sheet (owner, 2026-11-24, as v2). */
  activity: ipc.ActivityEntry[] | null;
  /** `dir --provider <tool> --plain --json`: the account a plain start lands on, per tool (null: none); absent until read. */
  plainStart?: PlainStart;
  /** `needs questions --json`: the owner questions (road-to-a-memory-that-travels-with-its-owner 3.4). Their titles are
   *  another party's text, so this feed lives in memory only: never in the snapshot below, never in any store. */
  ownerQuestions?: ipc.OwnerQuestions | null;
  /** Feed name → epoch ms of its last good read. */
  readAt: Partial<Record<FeedName, number>>;
  /** Stopped-engine readings in a row since it was last seen running, and
   *  when the first of them was read. */
  engineMisses?: number;
  engineMissSince?: number;
}

export type FeedName = "needs" | "engine" | "host" | "library" | "openTargets" | "agents" | "remote" | "terminalSync" | "codexRows" | "activity" | "plainStart" | "ownerQuestions";

export type PlainStart = Partial<Record<"claude" | "codex", string | null>>;

/** Each tool's plain-start account; a tool whose read fails is left out. */
export async function readPlainStart(resolve: (p: "claude" | "codex") => Promise<ipc.DirResolution> = ipc.resolvePlainStart): Promise<PlainStart> {
  const out: PlainStart = {};
  await Promise.all(
    (["claude", "codex"] as const).map((t) =>
      resolve(t).then(
        (r) => void (out[t] = r.profile ? r.profile.slice(r.profile.indexOf("/") + 1) : null),
        () => undefined,
      ),
    ),
  );
  return out;
}

export const emptyFeeds = (): V3Feeds => ({ needs: null, engine: null, host: null, library: null, openTargets: null, agents: null, remote: null, terminalSync: null, codexRows: [], activity: null, readAt: {} });

export interface FeedDeps {
  needs: () => Promise<NonNullable<V3Feeds["needs"]>>;
  engine: () => Promise<EngineHealth>;
  host: () => Promise<HostList>;
  library: () => Promise<LibraryList>;
  openTargets: () => Promise<OpenTargetsGlobal>;
  agents: () => Promise<AgentsList>;
  remote: () => Promise<RemoteState>;
  terminalSync: () => Promise<{ enabled: boolean }>;
  codexRows: () => Promise<SessionRow[]>;
  /** Optional: a caller without it simply has no History. */
  activity?: () => Promise<ipc.ActivityEntry[]>;
  /** Optional: a caller without it shows no owner questions (the tray). */
  ownerQuestions?: () => Promise<ipc.OwnerQuestions>;
  /** Optional: without it the active profile stands in for the plain-start account. */
  plainStart?: () => Promise<PlainStart>;
}

export const realDeps: FeedDeps = {
  needs: ipc.listNeeds,
  engine: ipc.engineStatus,
  host: ipc.hostList,
  library: ipc.libraryList,
  openTargets: ipc.openTargetsGlobal,
  agents: ipc.agentsList,
  remote: ipc.remoteStatus,
  terminalSync: async () => ({ enabled: await ipc.getTerminalSync() }),
  codexRows: () => ipc.listSessions(undefined, 20, "codex"),
  activity: () => ipc.listActivity(200),
  plainStart: () => readPlainStart(),
  ownerQuestions: ipc.listOwnerQuestions,
};

/** One poll round. `slow` adds the reads that change rarely. The owner questions are not read here: that read walks git
 *  in every repository and may take a minute, so it runs on its own ({@link useV3Feeds}) and never holds a round. */
export async function pollFeeds(prev: V3Feeds, deps: FeedDeps, slow: boolean, now: number): Promise<V3Feeds> {
  const names: FeedName[] = ["needs", "engine", "host", "codexRows", ...(deps.activity ? (["activity"] as FeedName[]) : []), ...(slow ? (["library", "openTargets", "agents", "remote", "terminalSync", ...(deps.plainStart ? (["plainStart"] as FeedName[]) : [])] as FeedName[]) : [])];
  const results = await Promise.allSettled(names.map((n) => deps[n]!()));
  const next: V3Feeds = { ...prev, readAt: { ...prev.readAt } };
  results.forEach((r, i) => {
    if (r.status !== "fulfilled") return;
    const n = names[i];
    if (n === "engine" && holdEngine(next, r.value as EngineHealth, now)) return;
    (next as unknown as Record<FeedName, unknown>)[n] = r.value;
    next.readAt[n] = n === "engine" && next.engineMisses ? (next.engineMissSince ?? now) : now;
  });
  return next;
}

/** One stopped reading after a running one is held back from the banner: a
 *  busy engine loop or a restart is gone by the next round, a stopped engine is
 *  still stopped. A service of another install is never held, and a miss older
 *  than a few rounds starts the hold over rather than dating a new stop. */
const ENGINE_MISSES_SHOWN = 2;
const ENGINE_MISS_STALE_MS = 3 * FEEDS_POLL_MS;

function holdEngine(next: V3Feeds, read: EngineHealth, now: number): boolean {
  if (read.running) {
    next.engineMisses = 0;
    next.engineMissSince = undefined;
    return false;
  }
  if (next.engineMissSince !== undefined && now - next.engineMissSince > ENGINE_MISS_STALE_MS && next.engine?.running) {
    next.engineMisses = 0;
    next.engineMissSince = undefined;
  }
  next.engineMisses = (next.engineMisses ?? 0) + 1;
  next.engineMissSince ??= now;
  return next.engine?.running === true && !read.elsewhere && next.engineMisses < ENGINE_MISSES_SHOWN;
}

/** Whether the last engine reading failed, held from the banner or not: a
 *  caller that would hand work to the service must not rely on it. */
export function engineSuspect(f: V3Feeds): boolean {
  return (f.engineMisses ?? 0) > 0 || f.engine?.running === false;
}

/** Poll the v3 feeds; a hidden window polls every other tick. `refresh()` runs
 *  a full round now (after an action). */
/** Feeds from the last run (`vm/snapshot.ts`): shown until read again. Their read times and the engine's
 *  state are dropped — nothing may treat an old value as just read, or an old engine state as now. */
function fromSnapshot(key: string | undefined): V3Feeds {
  const snap = key ? readSnapshot<Partial<V3Feeds>>(key) : null;
  return snap ? { ...emptyFeeds(), ...snap, engine: null, ownerQuestions: null, readAt: {} } : emptyFeeds();
}
/** A snapshot is written at most this often: the feeds are read every few seconds. */
const SNAPSHOT_EVERY_MS = 30_000;

/** `snapshotKey`: open with the last values this window read and keep saving them (one key per window, as each reads its own set). */
export function useV3Feeds(deps: FeedDeps = realDeps, snapshotKey?: string): { feeds: V3Feeds; refresh: () => void } {
  const [feeds, setFeeds] = useState<V3Feeds>(() => fromSnapshot(snapshotKey));
  const ref = useRef(feeds);
  ref.current = feeds;
  const kick = useRef<() => void>(() => {});
  useEffect(() => {
    let alive = true;
    let busy = false;
    let tick = 0;
    let savedAt = 0;
    const round = async (slow: boolean) => {
      if (busy) return;
      busy = true;
      try {
        const next = await pollFeeds(ref.current, deps, slow, Date.now());
        // The owner questions arrive on their own: a round never writes back the value it started from.
        if (alive) setFeeds((cur) => ({ ...next, ownerQuestions: cur.ownerQuestions, readAt: { ...next.readAt, ...(cur.readAt.ownerQuestions !== undefined ? { ownerQuestions: cur.readAt.ownerQuestions } : {}) } }));
        if (alive && snapshotKey && !feedSnapshotsPaused() && Date.now() - savedAt >= SNAPSHOT_EVERY_MS) {
          savedAt = Date.now();
          saveSnapshot(snapshotKey, { ...next, ownerQuestions: undefined });
        }
      } finally {
        busy = false;
      }
    };
    // The owner questions: their own in-flight guard, started with a slow round and merged when read. A read that is
    // still running is never joined by a second, and a failed one leaves the last value.
    let oqBusy = false;
    const readOwnerQuestions = async () => {
      if (oqBusy || !deps.ownerQuestions) return;
      oqBusy = true;
      try {
        const value = await deps.ownerQuestions();
        if (alive) setFeeds((cur) => ({ ...cur, ownerQuestions: value, readAt: { ...cur.readAt, ownerQuestions: Date.now() } }));
      } catch {
        // keeps what it last read
      } finally {
        oqBusy = false;
      }
    };
    const slowRound = (slow: boolean) => {
      if (slow) void readOwnerQuestions();
      return round(slow);
    };
    kick.current = () => void slowRound(true);
    void slowRound(true);
    // Told by the engine (views-that-are-told 2.3): a session or a need changed → one fast round.
    // While the watch holds the timer runs once a minute, each round a full one (the slow feeds
    // were read every 6th tick, once a minute, anyway).
    const stop = pollTopic({
      topics: ["sessions", "needs"],
      fastMs: FEEDS_POLL_MS,
      tick: ({ cause, watching }) => {
        if (cause === "notice") return round(false);
        if (watching) return slowRound(true);
        tick++;
        if (document.visibilityState === "hidden" && tick % 2 === 1) return;
        return slowRound(tick % SLOW_EVERY === 0);
      },
    });
    // A hidden webview's timers are throttled (the tray is hidden most of the
    // time): whatever is shown must be read when it is shown, not on the next tick.
    const onShow = () => {
      if (document.visibilityState !== "hidden") void round(false);
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    return () => {
      alive = false;
      stop();
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
    };
  }, [deps, snapshotKey]);
  return { feeds, refresh: () => kick.current() };
}

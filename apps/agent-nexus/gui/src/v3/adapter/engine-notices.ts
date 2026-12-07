/**
 * Told instead of asking (road-to-views-that-are-told 2.3). The window holds one
 * `agent-nexus engine watch` process through the app's spawn path; each line it
 * prints names a topic that changed (D1: a notice, never data). Poll loops
 * subscribe per topic: a notice makes a loop re-read once, and while the watch
 * holds a loop's timer falls to {@link NOTICE_SLOW_MS} (D2). Without a watch
 * (no engine, an older one, the tray window, a browser preview) nothing is ever
 * watching and every loop runs at its own interval, as before.
 */

import * as ipc from "../../ipc.js";

export type NoticeTopic = "sessions" | "needs" | "limits";
export const NOTICE_TOPICS: readonly NoticeTopic[] = ["sessions", "needs", "limits"];

/** A loop's interval while the watch holds; a lost notice costs at most this long. */
export const NOTICE_SLOW_MS = 60_000;
/** The longest wait between two attempts to start the watch. */
export const WATCH_RETRY_MAX_MS = 5 * 60_000;

export interface NoticeSource {
  watching(): boolean;
  /** `cb` once per burst of notices of any of `topics`: several before it runs are one call. */
  subscribe(topics: readonly NoticeTopic[], cb: () => void): () => void;
  /** `cb` on every change of {@link watching}. */
  onStatus(cb: (watching: boolean) => void): () => void;
}

export class NoticeHub implements NoticeSource {
  private live = false;
  private readonly subs = new Set<{ topics: readonly NoticeTopic[]; fire: () => void }>();
  private readonly statusSubs = new Set<(watching: boolean) => void>();

  watching(): boolean {
    return this.live;
  }

  subscribe(topics: readonly NoticeTopic[], cb: () => void): () => void {
    let due: ReturnType<typeof setTimeout> | null = null;
    const sub = {
      topics,
      fire: () => {
        if (due) return;
        due = setTimeout(() => {
          due = null;
          cb();
        }, 0);
      },
    };
    this.subs.add(sub);
    return () => {
      this.subs.delete(sub);
      if (due) clearTimeout(due);
      due = null;
    };
  }

  onStatus(cb: (watching: boolean) => void): () => void {
    this.statusSubs.add(cb);
    return () => void this.statusSubs.delete(cb);
  }

  emit(topic: NoticeTopic): void {
    for (const s of [...this.subs]) if (s.topics.includes(topic)) s.fire();
  }

  setWatching(watching: boolean): void {
    if (watching === this.live) return;
    this.live = watching;
    for (const cb of [...this.statusSubs]) cb(watching);
  }
}

/** Starts `engine watch`: every stdout line to `onLine`, `onClose` when the process ends. */
export type WatchSpawn = (onLine: (line: string) => void, onClose: () => void) => Promise<{ kill(): Promise<void> }>;

/** One watch per window, started again with backoff whenever it ends. */
export class EngineWatcher {
  private started = false;
  private child: { kill(): Promise<void> } | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  /** Attempts in a row that never reached `watching`. */
  private misses = 0;
  private generation = 0;

  constructor(
    private readonly hub: NoticeHub,
    private readonly spawn: WatchSpawn,
    private readonly backoff: { minMs: number; maxMs: number } = { minMs: NOTICE_SLOW_MS, maxMs: WATCH_RETRY_MAX_MS },
  ) {}

  start(): void {
    if (this.started) return;
    this.started = true;
    this.attempt();
  }

  stop(): void {
    this.started = false;
    this.generation++;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    void this.child?.kill().catch(() => {});
    this.child = null;
    this.hub.setWatching(false);
  }

  private attempt(): void {
    const gen = ++this.generation;
    let reached = false;
    let ended = false;
    const end = () => {
      if (ended || gen !== this.generation) return;
      ended = true;
      this.child = null;
      this.hub.setWatching(false);
      this.misses = reached ? 0 : this.misses + 1;
      const wait = Math.min(this.backoff.minMs * 2 ** this.misses, this.backoff.maxMs);
      this.retry = setTimeout(() => {
        this.retry = null;
        if (this.started) this.attempt();
      }, wait);
    };
    const onLine = (line: string) => {
      if (ended || gen !== this.generation) return;
      const msg = parseNoticeLine(line);
      if (!msg) return;
      if ("status" in msg) {
        reached ||= msg.status === "watching";
        this.hub.setWatching(msg.status === "watching");
      } else if (this.hub.watching()) this.hub.emit(msg.topic);
    };
    this.spawn(onLine, end).then(
      (child) => {
        if (gen === this.generation && !ended) this.child = child;
        else void child.kill().catch(() => {});
      },
      () => end(),
    );
  }
}

/** One line of `engine watch`; null for anything else. */
export function parseNoticeLine(line: string): { status: string } | { topic: NoticeTopic } | null {
  let msg: unknown;
  try {
    msg = JSON.parse(line);
  } catch {
    return null;
  }
  if (!msg || typeof msg !== "object") return null;
  const o = msg as Record<string, unknown>;
  if (typeof o.status === "string") return { status: o.status };
  if (typeof o.topic === "string" && (NOTICE_TOPICS as readonly string[]).includes(o.topic)) return { topic: o.topic as NoticeTopic };
  return null;
}

const windowHub = new NoticeHub();
let current: NoticeSource = windowHub;
let watcher: EngineWatcher | null = null;

/** What this window's loops listen to. */
export function noticeSource(): NoticeSource {
  return current;
}

/** Tests: listen to `source` instead; returns the restore. */
export function setNoticeSource(source: NoticeSource): () => void {
  const before = current;
  current = source;
  return () => void (current = before);
}

/** Hold this window's watch (the main window only: the allow-list gives `engine watch` to no other). */
export function startEngineNotices(spawn: WatchSpawn = ipc.watchEngineNotices): void {
  watcher ??= new EngineWatcher(windowHub, spawn);
  watcher.start();
}

export interface PollTick {
  cause: "timer" | "notice";
  watching: boolean;
}

/**
 * A loop's timer and its notices. `tick` runs every `fastMs` without a watch and
 * every `max(fastMs, slowMs)` with one (`fastMs` as a function is asked at each scheduling), and once after each burst of notices of
 * `topics`. A notice during a read (a `tick` whose promise has not settled) is
 * read once after it. Returns the stop.
 */
export function pollTopic(o: { topics: readonly NoticeTopic[]; fastMs: number | (() => number); slowMs?: number; tick: (t: PollTick) => unknown; source?: NoticeSource }): () => void {
  const source = o.source ?? noticeSource();
  const fast = typeof o.fastMs === "function" ? o.fastMs : () => o.fastMs as number;
  let alive = true;
  // An interval, not a chain of timeouts: a loop's tests that fake only setInterval keep working.
  let timer: ReturnType<typeof setInterval> | null = null;
  let every = 0;
  let inflight = false;
  let again = false;
  const delay = () => (source.watching() ? Math.max(fast(), o.slowMs ?? NOTICE_SLOW_MS) : fast());
  const schedule = () => {
    if (timer) clearInterval(timer);
    every = delay();
    timer = alive ? setInterval(onTimer, every) : null;
  };
  const run = (cause: PollTick["cause"]) => {
    const r = o.tick({ cause, watching: source.watching() });
    if (r && typeof (r as Promise<unknown>).then === "function") {
      inflight = true;
      void Promise.resolve(r)
        .catch(() => {})
        .finally(() => {
          inflight = false;
          if (again && alive) {
            again = false;
            onNotice();
          }
        });
    }
  };
  function onTimer() {
    if (delay() !== every) schedule();
    run("timer");
  }
  function onNotice() {
    if (!alive) return;
    if (inflight) {
      again = true;
      return;
    }
    schedule();
    run("notice");
  }
  const unsub = source.subscribe(o.topics, onNotice);
  const unstatus = source.onStatus(() => schedule());
  schedule();
  return () => {
    alive = false;
    if (timer) clearInterval(timer);
    unsub();
    unstatus();
  };
}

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

export type NoticeTopic = "sessions" | "needs" | "limits" | "runs";
export const NOTICE_TOPICS: readonly NoticeTopic[] = ["sessions", "needs", "limits", "runs"];
/**
 * Topics the engine sends only when named, because they cost it folder watches:
 * `runs` (a run file changed, road-to-boards-that-show-what-the-run-recorded 1.5).
 * The window asks for one through its own `engine watch --topics …` while a loop
 * listens and the window is shown ({@link holdOptInTopic}).
 */
export const OPT_IN_TOPICS: readonly NoticeTopic[] = ["runs"];

/** A loop's interval while the watch holds; a lost notice costs at most this long. */
export const NOTICE_SLOW_MS = 60_000;
/** The longest wait between two attempts to start the watch. */
export const WATCH_RETRY_MAX_MS = 5 * 60_000;

export interface NoticeSource {
  watching(): boolean;
  /**
   * Whether every one of `topics` reaches the loops now: the window's watch holds and no opt-in topic among them
   * has a gap (its own watch was asked for and ended or was refused). A loop runs slow only while this holds.
   * Absent on a source without opt-in topics: {@link watching} stands for it.
   */
  delivering?(topics: readonly NoticeTopic[]): boolean;
  /** `cb` on every change of {@link delivering} for any topic (the window's watch or an opt-in topic's gap). */
  onDelivery?(cb: () => void): () => void;
  /** `cb` once per burst of notices of any of `topics`: several before it runs are one call. */
  subscribe(topics: readonly NoticeTopic[], cb: () => void): () => void;
  /** `cb` on every change of {@link watching}. */
  onStatus(cb: (watching: boolean) => void): () => void;
}

export class NoticeHub implements NoticeSource {
  private live = false;
  private readonly subs = new Set<{ topics: readonly NoticeTopic[]; fire: () => void }>();
  private readonly statusSubs = new Set<(watching: boolean) => void>();
  private readonly demand = new Set<{ topic: NoticeTopic; on: boolean; cb: (on: boolean) => void }>();
  /** Opt-in topics whose own watch was asked for and is not delivering: refused by an older engine, or ended. */
  private readonly gaps = new Set<NoticeTopic>();
  private readonly deliverySubs = new Set<() => void>();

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
    this.demandChanged();
    return () => {
      this.subs.delete(sub);
      if (due) clearTimeout(due);
      due = null;
      this.demandChanged();
    };
  }

  /** Whether a loop listens for `topic`. */
  wanted(topic: NoticeTopic): boolean {
    for (const s of this.subs) if (s.topics.includes(topic)) return true;
    return false;
  }

  /** `cb(true)` when the first loop of `topic` subscribes, `cb(false)` when the last one leaves. Returns the stop. */
  onDemand(topic: NoticeTopic, cb: (on: boolean) => void): () => void {
    const d = { topic, on: this.wanted(topic), cb };
    this.demand.add(d);
    if (d.on) cb(true);
    return () => void this.demand.delete(d);
  }

  private demandChanged(): void {
    for (const d of [...this.demand]) {
      const on = this.wanted(d.topic);
      if (on === d.on) continue;
      d.on = on;
      d.cb(on);
    }
  }

  onStatus(cb: (watching: boolean) => void): () => void {
    this.statusSubs.add(cb);
    return () => void this.statusSubs.delete(cb);
  }

  delivering(topics: readonly NoticeTopic[]): boolean {
    return this.live && !topics.some((t) => this.gaps.has(t));
  }

  onDelivery(cb: () => void): () => void {
    this.deliverySubs.add(cb);
    return () => void this.deliverySubs.delete(cb);
  }

  /** An opt-in topic's watch: `true` while it is wanted but not delivering, `false` once it watches or is withheld on purpose. */
  setTopicGap(topic: NoticeTopic, gap: boolean): void {
    if (gap === this.gaps.has(topic)) return;
    if (gap) this.gaps.add(topic);
    else this.gaps.delete(topic);
    for (const cb of [...this.deliverySubs]) cb();
  }

  emit(topic: NoticeTopic): void {
    for (const s of [...this.subs]) if (s.topics.includes(topic)) s.fire();
  }

  setWatching(watching: boolean): void {
    if (watching === this.live) return;
    this.live = watching;
    for (const cb of [...this.statusSubs]) cb(watching);
    for (const cb of [...this.deliverySubs]) cb();
  }
}

/** Starts `engine watch` (with `--topics` when `topics` is given): every stdout line to `onLine`, `onClose` when the process ends. */
export type WatchSpawn = (onLine: (line: string) => void, onClose: () => void, topics?: readonly NoticeTopic[]) => Promise<{ kill(): Promise<void> }>;

/**
 * One watch, started again with backoff whenever it ends. Without `topics` it is the
 * window's watch: its status is the hub's {@link NoticeHub.watching}. With `topics`
 * (an opt-in topic) it only forwards those notices and leaves `watching` alone.
 */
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
    private readonly topics?: readonly NoticeTopic[],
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
    if (!this.topics) this.hub.setWatching(false);
    // Withheld on purpose (no loop wants it, or the window is hidden): no gap.
    else this.gap(false);
  }

  private gap(on: boolean): void {
    for (const t of this.topics ?? []) this.hub.setTopicGap(t, on);
  }

  private attempt(): void {
    const gen = ++this.generation;
    let reached = false;
    let ended = false;
    let live = false;
    const end = () => {
      if (ended || gen !== this.generation) return;
      ended = true;
      this.child = null;
      if (!this.topics) this.hub.setWatching(false);
      // An opt-in watch that ended (or never watched: an older engine refusing the topic) leaves its loops a gap.
      else this.gap(true);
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
        live = msg.status === "watching";
        reached ||= live;
        if (!this.topics) this.hub.setWatching(live);
        else this.gap(!live);
      } else if (this.topics ? live && this.topics.includes(msg.topic) : this.hub.watching()) this.hub.emit(msg.topic);
    };
    (this.topics ? this.spawn(onLine, end, this.topics) : this.spawn(onLine, end)).then(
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

/** Whether the window is shown, and a way to hear when that changes. */
export interface WindowView {
  hidden(): boolean;
  onChange(cb: () => void): () => void;
}

function documentView(): WindowView {
  return {
    hidden: () => typeof document !== "undefined" && document.hidden,
    onChange: (cb) => {
      if (typeof document === "undefined") return () => {};
      document.addEventListener("visibilitychange", cb);
      return () => document.removeEventListener("visibilitychange", cb);
    },
  };
}

/**
 * A watch of `engine watch --topics <topic>` held only while a loop of `hub` listens
 * for `topic` and the window is shown (AC-1: nothing for a closed board or a hidden
 * window). An engine that does not know the topic ends the watch; its loops keep
 * their timers. Returns the stop, which ends the watch.
 */
export function holdOptInTopic(hub: NoticeHub, topic: NoticeTopic, spawn: WatchSpawn, view: WindowView = documentView()): () => void {
  const w = new EngineWatcher(hub, spawn, undefined, [topic]);
  let wanted = false;
  const sync = () => (wanted && !view.hidden() ? w.start() : w.stop());
  const stopDemand = hub.onDemand(topic, (on) => ((wanted = on), sync()));
  const stopView = view.onChange(sync);
  return () => {
    stopDemand();
    stopView();
    w.stop();
  };
}

/** Hold this window's watch (the main window only: the allow-list gives `engine watch` to no other). */
export function startEngineNotices(spawn: WatchSpawn = ipc.watchEngineNotices): void {
  if (watcher) return watcher.start();
  watcher = new EngineWatcher(windowHub, spawn);
  watcher.start();
  for (const topic of OPT_IN_TOPICS) holdOptInTopic(windowHub, topic, spawn);
}

export interface PollTick {
  /** `start`: the read an `immediate` loop makes when it starts. */
  cause: "start" | "timer" | "notice";
  watching: boolean;
}

/**
 * A loop's timer and its notices. `tick` runs every `fastMs` without a watch and
 * every `max(fastMs, slowMs)` while every one of `topics` is delivered ({@link NoticeSource.delivering}) (`fastMs` as a function is asked at each scheduling), and once after each burst of notices of
 * `topics`; with `immediate`, once at once. One read at a time: a timer or a notice
 * during a read (a `tick` whose promise has not settled) is read once after it.
 * `wake` lets the caller ask for such a read itself (the board, shown again).
 * Returns the stop.
 */
export function pollTopic(o: {
  topics: readonly NoticeTopic[];
  fastMs: number | (() => number);
  slowMs?: number;
  tick: (t: PollTick) => unknown;
  source?: NoticeSource;
  immediate?: boolean;
  /** Given `now`, which reads once as a notice does (after a read in flight); returns its stop. */
  wake?: (now: () => void) => () => void;
}): () => void {
  const source = o.source ?? noticeSource();
  const fast = typeof o.fastMs === "function" ? o.fastMs : () => o.fastMs as number;
  let alive = true;
  // An interval, not a chain of timeouts: a loop's tests that fake only setInterval keep working.
  let timer: ReturnType<typeof setInterval> | null = null;
  let every = 0;
  let inflight = false;
  let again = false;
  // Slow only while every topic of this loop is delivered: a refused opt-in topic keeps the loop's own interval.
  const delivered = () => (source.delivering ? source.delivering(o.topics) : source.watching());
  const delay = () => (delivered() ? Math.max(fast(), o.slowMs ?? NOTICE_SLOW_MS) : fast());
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
    if (inflight) {
      again = true;
      return;
    }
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
  const unstatus = source.onDelivery ? source.onDelivery(() => schedule()) : source.onStatus(() => schedule());
  const unwake = o.wake?.(() => onNotice());
  schedule();
  if (o.immediate) run("start");
  return () => {
    alive = false;
    if (timer) clearInterval(timer);
    unsub();
    unstatus();
    unwake?.();
  };
}

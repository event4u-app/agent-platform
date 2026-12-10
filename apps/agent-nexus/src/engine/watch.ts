/**
 * The engine's `watch` side (road-to-views-that-are-told, Phase 2): who listens
 * for which topic, and how a notice reaches them without ever holding up an
 * answer.
 *
 * A notice is `{"topic":…}` and nothing else (D1): the app re-reads that topic
 * through its own read path, so a lost or merged notice costs one re-read, never
 * a wrong screen. That is what makes the buffer bounded by construction: a
 * watcher has at most one pending notice per topic, merged until the socket can
 * take more. A watcher whose socket stays backed up longer than `lagMs` is
 * disconnected; its app falls back to polling.
 */

import { WATCH_TOPICS, type WatchTopic } from "../protocol/messages.js";
import type { UsageSnapshot } from "../usage.js";

/** The part of a socket the hub uses; a `net.Socket` fits. */
export interface WatchSocket {
  write(chunk: string): boolean;
  readonly writableNeedDrain: boolean;
  once(event: "drain", fn: () => void): unknown;
  once(event: "close", fn: () => void): unknown;
  destroy(): void;
}

interface Watcher {
  topics: ReadonlySet<WatchTopic>;
  pending: Set<WatchTopic>;
  /** When the socket last asked for a drain and has not drained since; null while it keeps up. */
  stuckSince: number | null;
  scheduled: boolean;
}

/** How long a watcher may stay backed up before it is cut off. */
export const WATCH_LAG_MS = 30_000;

export class WatchHub {
  private readonly watchers = new Map<WatchSocket, Watcher>();
  private readonly demand: { topic: WatchTopic; on: boolean; cb: (on: boolean) => void }[] = [];
  private readonly published: { topic: WatchTopic; cb: () => void }[] = [];
  private readonly lagMs: number;
  private readonly now: () => number;

  constructor(opts: { lagMs?: number; now?: () => number } = {}) {
    this.lagMs = opts.lagMs ?? WATCH_LAG_MS;
    this.now = opts.now ?? Date.now;
  }

  /** Start telling `sock` about `topics`. Asking again on the same socket replaces its topics. */
  add(sock: WatchSocket, topics: readonly WatchTopic[]): void {
    const known = this.watchers.get(sock);
    if (known) {
      known.topics = new Set(topics);
      this.demandChanged();
      return;
    }
    this.watchers.set(sock, { topics: new Set(topics), pending: new Set(), stuckSince: null, scheduled: false });
    sock.once("close", () => {
      this.watchers.delete(sock);
      this.demandChanged();
    });
    this.demandChanged();
  }

  /** Whether a connected watcher asked for `topic`. */
  wanted(topic: WatchTopic): boolean {
    for (const w of this.watchers.values()) if (w.topics.has(topic)) return true;
    return false;
  }

  /** `cb(true)` when the first watcher of `topic` arrives, `cb(false)` when the last one leaves. Returns the stop. */
  onDemand(topic: WatchTopic, cb: (on: boolean) => void): () => void {
    const d = { topic, on: this.wanted(topic), cb };
    this.demand.push(d);
    if (d.on) cb(true);
    return () => void this.demand.splice(this.demand.indexOf(d) >>> 0, 1);
  }

  /** `cb` on every publish of `topic`, watched or not (the engine's own follow-ups). Returns the stop. */
  onPublish(topic: WatchTopic, cb: () => void): () => void {
    const p = { topic, cb };
    this.published.push(p);
    return () => void this.published.splice(this.published.indexOf(p) >>> 0, 1);
  }

  private demandChanged(): void {
    for (const d of [...this.demand]) {
      const on = this.wanted(d.topic);
      if (on === d.on) continue;
      d.on = on;
      d.cb(on);
    }
  }

  /** Queue `topic` for every watcher of it. Never writes synchronously, never waits. */
  publish(topic: WatchTopic): void {
    for (const p of [...this.published]) if (p.topic === topic) p.cb();
    const t = this.now();
    for (const [sock, w] of this.watchers) {
      if (!w.topics.has(topic)) continue;
      if (w.stuckSince !== null && t - w.stuckSince > this.lagMs) {
        this.drop(sock);
        continue;
      }
      w.pending.add(topic);
      this.schedule(sock, w);
    }
  }

  /** Pending notices per watcher (each at most the number of topics). */
  pendingCounts(): number[] {
    return [...this.watchers.values()].map((w) => w.pending.size);
  }

  /** Hang up on every watcher (engine shutdown: a server closes only once its connections end). */
  closeAll(): void {
    for (const sock of [...this.watchers.keys()]) this.drop(sock);
  }

  private drop(sock: WatchSocket): void {
    this.watchers.delete(sock);
    sock.destroy();
    this.demandChanged();
  }

  private schedule(sock: WatchSocket, w: Watcher): void {
    if (w.scheduled || w.stuckSince !== null) return;
    w.scheduled = true;
    // After the current answer is written: a notice never goes out ahead of the reply that caused it.
    setImmediate(() => {
      w.scheduled = false;
      this.flush(sock, w);
    });
  }

  private flush(sock: WatchSocket, w: Watcher): void {
    if (!this.watchers.has(sock) || w.pending.size === 0) return;
    if (sock.writableNeedDrain) {
      this.waitDrain(sock, w);
      return;
    }
    const chunk = WATCH_TOPICS.filter((t) => w.pending.has(t)).map((t) => JSON.stringify({ topic: t }) + "\n").join("");
    w.pending.clear();
    if (!sock.write(chunk)) this.waitDrain(sock, w);
  }

  private waitDrain(sock: WatchSocket, w: Watcher): void {
    if (w.stuckSince !== null) return;
    w.stuckSince = this.now();
    sock.once("drain", () => {
      w.stuckSince = null;
      this.flush(sock, w);
    });
  }
}

/** The usage numbers alone, so a new capture time with the same numbers is no change. Pure. */
export function limitsFingerprint(profiles: Record<string, UsageSnapshot>): string {
  return JSON.stringify(
    Object.keys(profiles)
      .sort()
      .map((k) => {
        const { capturedAt: _at, source: _src, ...numbers } = profiles[k] ?? ({} as UsageSnapshot);
        return [k, numbers];
      }),
  );
}

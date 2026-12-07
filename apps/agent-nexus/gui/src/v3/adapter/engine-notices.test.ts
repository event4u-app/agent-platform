// The window's one engine watch and the poll loops that listen to it
// (road-to-views-that-are-told 2.3). A fake listener stands in for
// `agent-nexus engine watch`; time is fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngineWatcher, NOTICE_SLOW_MS, NoticeHub, WATCH_RETRY_MAX_MS, pollTopic, type WatchSpawn } from "./engine-notices.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A scripted `engine watch` process per spawn. */
function fakeSpawns() {
  const procs: { line: (l: string) => void; close: () => void; killed: boolean }[] = [];
  const spawn: WatchSpawn = vi.fn(async (onLine, onClose) => {
    const p = { line: onLine, close: onClose, killed: false };
    procs.push(p);
    return { kill: async () => void (p.killed = true) };
  });
  return { procs, spawn };
}

describe("the notice hub", () => {
  it("a subscriber hears its topics only, and several notices before it runs are one call", async () => {
    const hub = new NoticeHub();
    const needs = vi.fn();
    const limits = vi.fn();
    hub.subscribe(["needs"], needs);
    hub.subscribe(["limits"], limits);
    hub.emit("needs");
    hub.emit("needs");
    hub.emit("sessions");
    expect(needs).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(needs).toHaveBeenCalledTimes(1);
    expect(limits).not.toHaveBeenCalled();
  });
});

describe("the engine watcher", () => {
  it("starts one watch per window; watching once the status says so, notices only then", async () => {
    const hub = new NoticeHub();
    const { procs, spawn } = fakeSpawns();
    const w = new EngineWatcher(hub, spawn);
    w.start();
    w.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(spawn).toHaveBeenCalledTimes(1);
    const heard = vi.fn();
    hub.subscribe(["needs"], heard);
    procs[0]!.line('{"topic":"needs"}');
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).not.toHaveBeenCalled();
    procs[0]!.line('{"status":"watching"}');
    expect(hub.watching()).toBe(true);
    procs[0]!.line('{"topic":"needs"}');
    procs[0]!.line("not json");
    procs[0]!.line('{"topic":"prompts"}');
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toHaveBeenCalledTimes(1);
    w.stop();
    expect(procs[0]!.killed).toBe(true);
  });

  it("a child that ends marks the window not watching and is started again with backoff, never sooner than the slow interval", async () => {
    const hub = new NoticeHub();
    const { procs, spawn } = fakeSpawns();
    const status = vi.fn();
    hub.onStatus(status);
    const w = new EngineWatcher(hub, spawn);
    w.start();
    await vi.advanceTimersByTimeAsync(0);
    procs[0]!.line('{"status":"watching"}');
    procs[0]!.close();
    expect(hub.watching()).toBe(false);
    expect(status.mock.calls).toEqual([[true], [false]]);
    await vi.advanceTimersByTimeAsync(NOTICE_SLOW_MS - 1);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawn).toHaveBeenCalledTimes(2);
    // No engine: each attempt that never watched doubles the wait, up to the cap.
    procs[1]!.line('{"status":"unreachable"}');
    procs[1]!.close();
    await vi.advanceTimersByTimeAsync(NOTICE_SLOW_MS);
    expect(spawn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(NOTICE_SLOW_MS);
    expect(spawn).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 8; i++) {
      procs[procs.length - 1]!.close();
      await vi.advanceTimersByTimeAsync(WATCH_RETRY_MAX_MS);
    }
    const n = procs.length;
    procs[n - 1]!.close();
    await vi.advanceTimersByTimeAsync(WATCH_RETRY_MAX_MS - 1);
    expect(procs.length).toBe(n);
    await vi.advanceTimersByTimeAsync(1);
    expect(procs.length).toBe(n + 1);
    w.stop();
  });

  it("a spawn the shell refuses counts as an ended child", async () => {
    const hub = new NoticeHub();
    const spawn: WatchSpawn = vi.fn(async () => {
      throw new Error("refused");
    });
    const w = new EngineWatcher(hub, spawn);
    w.start();
    await vi.advanceTimersByTimeAsync(2 * NOTICE_SLOW_MS - 1);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(hub.watching()).toBe(false);
    w.stop();
  });
});

describe("a poll loop on a topic", () => {
  it("without a watch it ticks at today's interval", async () => {
    const hub = new NoticeHub();
    const tick = vi.fn();
    const stop = pollTopic({ topics: ["needs"], fastMs: 5000, tick, source: hub });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tick).toHaveBeenCalledTimes(12);
    expect(tick.mock.calls.every(([c]) => c.cause === "timer" && c.watching === false)).toBe(true);
    stop();
  });

  it("a fake listener: a needs notice triggers exactly one needs read; while watching the interval is the slow one; listener closed → today's interval", async () => {
    const hub = new NoticeHub();
    hub.setWatching(true);
    const needs = vi.fn();
    const sessions = vi.fn();
    const stopN = pollTopic({ topics: ["needs"], fastMs: 5000, tick: needs, source: hub });
    const stopS = pollTopic({ topics: ["sessions"], fastMs: 5000, tick: sessions, source: hub });
    await vi.advanceTimersByTimeAsync(NOTICE_SLOW_MS - 1);
    expect(needs).not.toHaveBeenCalled();
    hub.emit("needs");
    hub.emit("needs");
    hub.emit("needs");
    await vi.advanceTimersByTimeAsync(0);
    expect(needs).toHaveBeenCalledTimes(1);
    expect(needs.mock.calls[0]![0]).toEqual({ cause: "notice", watching: true });
    expect(sessions).not.toHaveBeenCalled();
    // A read was just made: the slow interval counts from it.
    await vi.advanceTimersByTimeAsync(NOTICE_SLOW_MS - 1);
    expect(needs).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(needs).toHaveBeenCalledTimes(2);
    needs.mockClear();
    hub.setWatching(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(needs).toHaveBeenCalledTimes(12);
    stopN();
    stopS();
  });

  it("a notice during a read waits for it and then reads once", async () => {
    const hub = new NoticeHub();
    hub.setWatching(true);
    let finish!: () => void;
    const tick = vi.fn(() => new Promise<void>((r) => (finish = r)));
    const stop = pollTopic({ topics: ["sessions"], fastMs: 4000, tick, source: hub });
    hub.emit("sessions");
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);
    hub.emit("sessions");
    await vi.advanceTimersByTimeAsync(0);
    hub.emit("sessions");
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(2);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stopped, it neither ticks nor hears notices", async () => {
    const hub = new NoticeHub();
    hub.setWatching(true);
    const tick = vi.fn();
    pollTopic({ topics: ["needs"], fastMs: 5000, tick, source: hub })();
    hub.emit("needs");
    await vi.advanceTimersByTimeAsync(5 * NOTICE_SLOW_MS);
    expect(tick).not.toHaveBeenCalled();
  });
});

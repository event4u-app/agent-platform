// The window's one engine watch and the poll loops that listen to it
// (road-to-views-that-are-told 2.3). A fake listener stands in for
// `agent-nexus engine watch`; time is fake.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EngineWatcher, NOTICE_SLOW_MS, NoticeHub, WATCH_RETRY_MAX_MS, holdOptInTopic, parseNoticeLine, pollTopic, type PollTick, type WatchSpawn } from "./engine-notices.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A scripted `engine watch` process per spawn. */
function fakeSpawns() {
  const procs: { line: (l: string) => void; close: () => void; killed: boolean; topics?: readonly string[] }[] = [];
  const spawn: WatchSpawn = vi.fn(async (onLine, onClose, topics) => {
    const p = { line: onLine, close: onClose, killed: false, topics };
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

describe("one read in flight (road-to-boards-that-show-what-the-run-recorded 1.5, F9)", () => {
  it("`immediate` reads once at start; a timer and notices during a pending read start no second read; it settles, then exactly one more", async () => {
    const hub = new NoticeHub();
    const settles: (() => void)[] = [];
    const tick = vi.fn((_t: PollTick) => new Promise<void>((r) => settles.push(r)));
    const stop = pollTopic({ topics: ["sessions", "runs"], fastMs: 3000, tick, source: hub, immediate: true });
    expect(tick).toHaveBeenCalledTimes(1);
    expect(tick.mock.calls[0]![0]).toEqual({ cause: "start", watching: false });
    await vi.advanceTimersByTimeAsync(3000 * 3);
    hub.emit("sessions");
    hub.emit("runs");
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(1);
    settles[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(2);
    settles[1]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it("a timer during a pending read is read once after it, not beside it", async () => {
    const hub = new NoticeHub();
    const settles: (() => void)[] = [];
    let open = 0;
    let most = 0;
    const tick = vi.fn(() => {
      most = Math.max(most, ++open);
      return new Promise<void>((r) => settles.push(() => (open--, r())));
    });
    const stop = pollTopic({ topics: ["sessions"], fastMs: 1000, tick, source: hub });
    await vi.advanceTimersByTimeAsync(1000);
    expect(tick).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(tick).toHaveBeenCalledTimes(1);
    settles[0]!();
    await vi.advanceTimersByTimeAsync(0);
    expect(tick).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
    stop();
  });
});

describe("the `runs` topic: asked for only while a loop listens and the window is shown (AC-1)", () => {
  it("a notice line names runs", () => {
    expect(parseNoticeLine('{"topic":"runs"}')).toEqual({ topic: "runs" });
  });

  it("the hub tells when the first loop of a topic arrives and the last one leaves", () => {
    const hub = new NoticeHub();
    const states: boolean[] = [];
    hub.onDemand("runs", (on) => states.push(on));
    const a = hub.subscribe(["sessions"], () => {});
    const b = hub.subscribe(["sessions", "runs"], () => {});
    const c = hub.subscribe(["runs"], () => {});
    expect(states).toEqual([true]);
    b();
    c();
    a();
    expect(states).toEqual([true, false]);
  });

  it("a second watch with `--topics runs` runs only while demanded and shown; its notices reach `runs` loops and leave `watching` alone", async () => {
    const hub = new NoticeHub();
    const { procs, spawn } = fakeSpawns();
    let hidden = false;
    const viewers = new Set<() => void>();
    const view = { hidden: () => hidden, onChange: (cb: () => void) => (viewers.add(cb), () => void viewers.delete(cb)) };
    const stopHold = holdOptInTopic(hub, "runs", spawn, view);
    await vi.advanceTimersByTimeAsync(0);
    expect(spawn).not.toHaveBeenCalled();
    const heard = vi.fn();
    const unsub = hub.subscribe(["runs"], heard);
    await vi.advanceTimersByTimeAsync(0);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(procs[0]!.topics).toEqual(["runs"]);
    procs[0]!.line('{"status":"watching"}');
    expect(hub.watching()).toBe(false);
    procs[0]!.line('{"topic":"runs"}');
    await vi.advanceTimersByTimeAsync(0);
    expect(heard).toHaveBeenCalledTimes(1);
    // Hidden window: the watch ends; shown again: a new one.
    hidden = true;
    viewers.forEach((f) => f());
    expect(procs[0]!.killed).toBe(true);
    hidden = false;
    viewers.forEach((f) => f());
    await vi.advanceTimersByTimeAsync(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    unsub();
    expect(procs[1]!.killed).toBe(true);
    await vi.advanceTimersByTimeAsync(10 * WATCH_RETRY_MAX_MS);
    expect(spawn).toHaveBeenCalledTimes(2);
    stopHold();
    expect(viewers.size).toBe(0);
  });
});

describe("M1: the slow interval holds only while every topic a loop listens to is delivered", () => {
  const shown = { hidden: () => false, onChange: () => () => {} };

  it("an older engine that takes the window's watch but refuses `runs`: a loop of sessions + runs keeps its own interval; a sessions-only loop stays slow", async () => {
    const hub = new NoticeHub();
    hub.setWatching(true);
    const { procs, spawn } = fakeSpawns();
    const stopHold = holdOptInTopic(hub, "runs", spawn, shown);
    const board = vi.fn();
    const list = vi.fn();
    const stopBoard = pollTopic({ topics: ["sessions", "runs"], fastMs: 3000, tick: board, source: hub });
    const stopList = pollTopic({ topics: ["sessions"], fastMs: 3000, tick: list, source: hub });
    await vi.advanceTimersByTimeAsync(0);
    expect(procs.length).toBe(1);
    procs[0]!.close(); // `engine watch --topics runs` refused: the process ends before it watches
    await vi.advanceTimersByTimeAsync(30_000);
    expect(board.mock.calls.length).toBeGreaterThanOrEqual(9);
    expect(list).not.toHaveBeenCalled();
    // A later attempt that does watch `runs`: the board's loop is slow again.
    await vi.advanceTimersByTimeAsync(NOTICE_SLOW_MS * 2);
    const last = procs[procs.length - 1]!;
    last.line('{"status":"watching"}');
    board.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(board).not.toHaveBeenCalled();
    // The watch ends again: fast at once.
    last.close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(board.mock.calls.length).toBeGreaterThanOrEqual(9);
    stopBoard();
    stopList();
    stopHold();
  });

  it("a `runs` watch withheld on purpose (no loop wants it, or the window is hidden) is no gap", async () => {
    const hub = new NoticeHub();
    hub.setWatching(true);
    expect(hub.delivering(["sessions", "runs"])).toBe(true);
    const { procs, spawn } = fakeSpawns();
    let hidden = false;
    const viewers = new Set<() => void>();
    const view = { hidden: () => hidden, onChange: (cb: () => void) => (viewers.add(cb), () => void viewers.delete(cb)) };
    const stopHold = holdOptInTopic(hub, "runs", spawn, view);
    const unsub = hub.subscribe(["runs"], () => {});
    await vi.advanceTimersByTimeAsync(0);
    procs[0]!.close();
    expect(hub.delivering(["sessions", "runs"])).toBe(false);
    expect(hub.delivering(["sessions"])).toBe(true);
    hidden = true;
    viewers.forEach((f) => f());
    expect(hub.delivering(["sessions", "runs"])).toBe(true);
    hub.setWatching(false);
    expect(hub.delivering(["sessions"])).toBe(false);
    unsub();
    stopHold();
  });
});

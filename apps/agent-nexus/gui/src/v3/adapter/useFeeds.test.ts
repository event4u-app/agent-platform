import { beforeEach, describe, expect, it, vi } from "vitest";
import { installMemoryStorage } from "../../redesign/engines/test-storage.js";
import { readSnapshot, saveSnapshot } from "../../vm/snapshot.js";
import { act, renderHook, waitFor } from "@testing-library/react";
import { emptyFeeds, engineSuspect, pollFeeds, useV3Feeds, type FeedDeps } from "./useFeeds.js";

const ok = <T,>(v: T) => vi.fn(async () => v);
const fail = () => vi.fn(async () => { throw new Error("cli down"); });

function deps(over: Partial<FeedDeps> = {}): FeedDeps {
  return {
    needs: ok({ items: [], away: null, history: [] }),
    engine: ok({ running: true, reason: null, hostedRunning: 1 }),
    host: ok({ mode: "persistent" as const, hosted: [] }),
    library: ok({ autoKeep: true, vaultBytes: 0, entries: [] }),
    openTargets: ok({ default: null, perRepo: {}, lastUsed: null, targets: [], terminal: null, terminals: [] }),
    agents: ok({ agents: [], suggestions: [] }),
    terminalSync: ok({ enabled: true }),
    remote: ok({ remoteControlAccounts: [], ssh: false, clipDrafts: false, doors: [], start: { projects: [], productionProjects: [], production: false, unknown: false, elevated: false }, refused: 0 }),
    codexRows: ok([]),
    ...over,
  };
}

describe("pollFeeds", () => {
  it("a fast round leaves the slow feeds unread", async () => {
    const d = deps();
    const f = await pollFeeds(emptyFeeds(), d, false, 100);
    expect(d.library).not.toHaveBeenCalled();
    expect(d.openTargets).not.toHaveBeenCalled();
    expect(d.agents).not.toHaveBeenCalled();
    expect(d.remote).not.toHaveBeenCalled();
    expect(f.engine?.running).toBe(true);
    expect(f.readAt).toEqual({ needs: 100, engine: 100, host: 100, codexRows: 100 });
  });

  it("a slow round reads everything", async () => {
    const f = await pollFeeds(emptyFeeds(), deps(), true, 5);
    expect(Object.keys(f.readAt).sort()).toEqual(["agents", "codexRows", "engine", "host", "library", "needs", "openTargets", "remote", "terminalSync"]);
  });

  it("a failing read keeps the last good value and its time", async () => {
    const first = await pollFeeds(emptyFeeds(), deps(), true, 1);
    const second = await pollFeeds(first, deps({ engine: fail(), host: fail() }), false, 2);
    expect(second.engine).toEqual(first.engine);
    expect(second.readAt.engine).toBe(1);
    expect(second.readAt.needs).toBe(2);
    expect(second.host).toEqual(first.host);
  });

  it("one stopped reading after a running one is held; the second in a row shows", async () => {
    const down = ok({ running: false, reason: "no answer from the engine within 800 ms", hostedRunning: 1 });
    const up = await pollFeeds(emptyFeeds(), deps(), false, 1);
    const once = await pollFeeds(up, deps({ engine: down }), false, 2);
    expect(once.engine?.running).toBe(true);
    expect(once.readAt.engine).toBe(1);
    const twice = await pollFeeds(once, deps({ engine: down }), false, 3);
    expect(twice.engine?.running).toBe(false);
    expect(twice.readAt.engine).toBe(2);
    const back = await pollFeeds(twice, deps(), false, 4);
    expect(back.engine?.running).toBe(true);
    const blipAgain = await pollFeeds(back, deps({ engine: down }), false, 5);
    expect(blipAgain.engine?.running).toBe(true);
  });

  it("a held miss still counts: whoever must not rely on the service sees it at once", async () => {
    const down = ok({ running: false, reason: "engine not reachable", hostedRunning: 0 });
    const up = await pollFeeds(emptyFeeds(), deps(), false, 1);
    expect(engineSuspect(up)).toBe(false);
    const once = await pollFeeds(up, deps({ engine: down }), false, 2);
    expect(once.engine?.running).toBe(true);
    expect(engineSuspect(once)).toBe(true);
  });

  it("a service of another install is never held: a restart cannot fix it", async () => {
    const elsewhere = ok({ running: false, reason: "another install", hostedRunning: 0, elsewhere: true as const });
    const up = await pollFeeds(emptyFeeds(), deps(), false, 1);
    expect((await pollFeeds(up, deps({ engine: elsewhere }), false, 2)).engine?.running).toBe(false);
  });

  it("a miss long ago does not date a new stop: the hold starts over", async () => {
    const down = ok({ running: false, reason: "engine not reachable", hostedRunning: 0 });
    const up = await pollFeeds(emptyFeeds(), deps(), false, 1);
    const once = await pollFeeds(up, deps({ engine: down }), false, 2);
    const hourLater = await pollFeeds(once, deps({ engine: down }), false, 2 + 3_600_000);
    expect(hourLater.engine?.running).toBe(true);
    const next = await pollFeeds(hourLater, deps({ engine: down }), false, 2 + 3_610_000);
    expect(next.engine?.running).toBe(false);
    expect(next.readAt.engine).toBe(2 + 3_600_000);
  });

  it("a stopped engine on the very first read shows at once", async () => {
    const down = ok({ running: false, reason: "engine not reachable", hostedRunning: 0 });
    const f = await pollFeeds(emptyFeeds(), deps({ engine: down }), false, 1);
    expect(f.engine?.running).toBe(false);
  });

  it("everything failing on the first read leaves the empty state", async () => {
    const all = fail();
    const f = await pollFeeds(emptyFeeds(), { needs: all, engine: all, host: all, library: all, openTargets: all, agents: all, remote: all, terminalSync: all, codexRows: all }, true, 1);
    expect(f).toEqual(emptyFeeds());
  });
});

describe("useV3Feeds", () => {
  it("reads at once when the window is shown or focused, not on the next tick", async () => {
    const d = deps();
    const { result, unmount } = renderHook(() => useV3Feeds(d));
    await waitFor(() => expect(result.current.feeds.readAt.needs).toBeDefined());
    expect(d.needs).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(d.needs).toHaveBeenCalledTimes(2));
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() => expect(d.needs).toHaveBeenCalledTimes(3));
    unmount();
    window.dispatchEvent(new Event("focus"));
    await new Promise((r) => setTimeout(r, 20));
    expect(d.needs).toHaveBeenCalledTimes(3);
  });
});

describe("the activity feed (owner, 2026-11-24)", () => {
  it("is read every round when given, and its last good value stays on a failed read", async () => {
    const entries = [{ at: "2026-11-24T10:00:00Z", kind: "switch", action: "moved", target: "work", ok: true }] as never;
    const first = await pollFeeds(emptyFeeds(), deps({ activity: ok(entries) }), false, 1);
    expect(first.activity).toEqual(entries);
    const second = await pollFeeds(first, deps({ activity: fail() }), false, 2);
    expect(second.activity).toEqual(entries);
    expect(second.readAt.activity).toBe(1);
  });
});

describe("owner questions are a slow feed, held in memory only", () => {
  beforeEach(() => installMemoryStorage());
  const rep = { count: 1, repos: [{ repo: "/r", name: "r", questions: [{ id: "OQ-1", title: "CANARY-e4-7f3a", trees: [{ path: "/r", branch: "main" }] }], unreadable: [] }] };

  it("is never part of the awaited poll round", async () => {
    const oq = ok(rep);
    await pollFeeds(emptyFeeds(), deps({ ownerQuestions: oq }), true, 1);
    expect(oq).not.toHaveBeenCalled();
  });

  it("a read that never answers delays no approval: the needs feed lands and refreshes on its own", async () => {
    const oq = vi.fn(() => new Promise<never>(() => {}));
    const needs = vi.fn(async () => ({ items: [] as never[], away: null, history: [] }));
    const d = deps({ ownerQuestions: oq, needs });
    const { result, unmount } = renderHook(() => useV3Feeds(d));
    await waitFor(() => expect(result.current.feeds.readAt.needs).toBeDefined());
    expect(oq).toHaveBeenCalledTimes(1);
    needs.mockResolvedValue({ items: [{ id: "appr-new", kind: "approval" }] as never[], away: null, history: [] });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(result.current.feeds.needs?.items.map((i) => i.id)).toEqual(["appr-new"]));
    // Still one read in flight: a slow round does not start a second.
    await act(async () => {
      result.current.refresh();
    });
    expect(oq).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("the result is merged when it arrives, and a failing read keeps the last value", async () => {
    let release!: (v: typeof rep) => void;
    const oq = vi.fn(() => new Promise<typeof rep>((r) => (release = r)));
    const d = deps({ ownerQuestions: oq });
    const { result, unmount } = renderHook(() => useV3Feeds(d));
    await waitFor(() => expect(result.current.feeds.readAt.needs).toBeDefined());
    expect(result.current.feeds.ownerQuestions ?? null).toBeNull();
    await act(async () => release(rep));
    await waitFor(() => expect(result.current.feeds.ownerQuestions).toEqual(rep));
    // A later needs round does not overwrite it with the stale value it started from.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(d.needs).toHaveBeenCalledTimes(2));
    expect(result.current.feeds.ownerQuestions).toEqual(rep);
    oq.mockRejectedValue(new Error("boom"));
    await act(async () => {
      result.current.refresh();
    });
    await waitFor(() => expect(oq).toHaveBeenCalledTimes(2));
    expect(result.current.feeds.ownerQuestions).toEqual(rep);
    unmount();
  });

  it("never written to the snapshot, and one found there is dropped", async () => {
    saveSnapshot("feeds.oq", { ...emptyFeeds(), ownerQuestions: rep });
    const d = deps({ ownerQuestions: ok(rep) });
    const { result, unmount } = renderHook(() => useV3Feeds(d, "feeds.oq"));
    expect(result.current.feeds.ownerQuestions ?? null).toBeNull();
    await waitFor(() => expect(result.current.feeds.ownerQuestions).toEqual(rep));
    // The round that read it also saved the snapshot: the title is in neither the saved value nor the store.
    expect(readSnapshot<{ ownerQuestions?: unknown }>("feeds.oq")?.ownerQuestions).toBeUndefined();
    expect(readSnapshot("feeds.oq")).not.toBeNull();
    expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i)!)).join("\n")).not.toContain("CANARY-e4-7f3a");
    unmount();
  });
});

describe("feeds open with the last values read (no empty start)", () => {
  beforeEach(() => installMemoryStorage());
  it("shows the snapshot until the first read lands, without its read times or engine state, then saves the fresh one", async () => {
    const hosted = [{ key: "claude/w/1", alive: true }];
    saveSnapshot("feeds.window", { ...emptyFeeds(), host: { mode: "persistent", hosted }, engine: { running: false }, readAt: { host: 5 } });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const fresh = { mode: "persistent" as const, hosted: [] };
    const d = deps({ host: vi.fn(async () => (await gate, fresh)) });
    const { result, unmount } = renderHook(() => useV3Feeds(d, "feeds.window"));
    expect(result.current.feeds.host?.hosted).toEqual(hosted);
    expect(result.current.feeds.engine).toBeNull();
    expect(result.current.feeds.readAt).toEqual({});
    await act(async () => release());
    await waitFor(() => expect(result.current.feeds.host?.hosted).toEqual([]));
    expect(readSnapshot<{ host: unknown }>("feeds.window")?.host).toEqual(fresh);
    unmount();
  });
});

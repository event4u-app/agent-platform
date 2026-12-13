// How often the window asks the CLI in one idle minute. Each loop runs on fake
// timers with its read functions counted; one counted call is one CLI process,
// except where a read is split below into the calls it makes. Nothing changes
// during the minute: every read answers the same. The numbers are pinned, so a
// loop that starts asking more, or less, fails here.
//
// With the engine connected (road-to-views-that-are-told 2.4) a fake notice
// source stands in for `engine watch`: every loop that has a topic falls to the
// slow interval and re-reads on a notice of it. The ceiling below is a budget
// for the roadmap's scenario; a loop that ignores notices breaks it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";

import { emptyViewModel } from "../../vm/load.js";
import { ASProvider } from "../../vm/store.js";
import { installMemoryStorage } from "../../redesign/engines/test-storage.js";
import { setSessionMonitoringFlag } from "../../settings-store.js";
import { useNotificationEngine } from "../../redesign/engines/notifications.js";
import { useSessionsPoll } from "../../redesign/engines/sessions-poll.js";
import { useSignInRequests } from "../../redesign/engines/sign-in-requests.js";
import { useResumeRequests } from "./resume-requests.js";
import { readPlainStart, useV3Feeds, type FeedDeps } from "./useFeeds.js";
import { useTimeline, type TimelineRead } from "./useTimeline.js";
import { ReviewHost } from "./ReviewHost.js";
import { SwarmsSlot } from "./swarms.js";
import { BoardPage } from "../board/BoardPage.js";
import { NOTICE_SLOW_MS, NoticeHub, setNoticeSource, type NoticeTopic } from "./engine-notices.js";


const h = vi.hoisted(() => ({ calls: {} as Record<string, number> }));
const count = (name: string) => void (h.calls[name] = (h.calls[name] ?? 0) + 1);

vi.mock("../../ipc.js", async (orig) => ({
  ...(await orig<typeof import("../../ipc.js")>()),
  listSessions: async () => (count("sessions"), []),
  reportVisibility: async () => count("reportVisibility"),
  takeResumeRequests: async () => (count("resume-requests"), []),
  takeSignInRequests: async () => (count("sign-in-requests"), []),
  listNotifications: async () => (count("notifications"), []),
  getNoticeMutes: async () => (count("notice-mutes"), { set: true, muted: [] }),
  installSessionHooks: async () => count("install-hooks"),
  getQuietHours: async () => (count("quiet-hours"), null),
  getOsNotify: async () => (count("os-notify"), false),
}));

const MINUTE = 60_000;
const KEY = "claude/work/0b6f1c2e-1111-4222-8333-944455556666";

/** Mounts `node`, lets its first reads settle, then counts the calls of one idle minute. */
async function idleMinute(node: ReactNode): Promise<Record<string, number>> {
  render(<ASProvider initial={emptyViewModel()}>{node}</ASProvider>);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  h.calls = {};
  // A second at a time: React renders a state change only when an act() ends, and a loop
  // that waits for its own render before setting the next timer would stall inside one long act().
  for (let t = 0; t < MINUTE; t += 1000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
  return { ...h.calls };
}

function Hook({ use }: { use: () => void }) {
  use();
  return null;
}

beforeEach(() => {
  installMemoryStorage();
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  h.calls = {};
});

let restoreNotices: (() => void) | null = null;
afterEach(() => {
  cleanup();
  restoreNotices?.();
  restoreNotices = null;
  vi.useRealTimers();
});

/** The engine connected: a watch that holds and never tells, until `tell` is called. */
function connect(): { tell: (topic: NoticeTopic) => Promise<Record<string, number>> } {
  const hub = new NoticeHub();
  hub.setWatching(true);
  restoreNotices = setNoticeSource(hub);
  return {
    async tell(topic) {
      h.calls = {};
      await act(async () => {
        hub.emit(topic);
        hub.emit(topic);
        await vi.advanceTimersByTimeAsync(1000);
      });
      return { ...h.calls };
    },
  };
}

/** The main window's feeds, each feed one CLI process; the plain-start feed asks once per tool. */
function feedDeps(): FeedDeps {
  const one =
    <T,>(name: string, v: T) =>
    async () => (count(name), v);
  return {
    needs: one("needs", { items: [], away: null, history: [] }),
    engine: one("engine", { running: true } as never),
    host: one("host", { sessions: [] } as never),
    library: one("library", {} as never),
    openTargets: one("openTargets", {} as never),
    agents: one("agents", {} as never),
    remote: one("remote", {} as never),
    terminalSync: one("terminalSync", { enabled: false }),
    codexRows: one("codexRows", []),
    activity: one("activity", []),
    plainStart: () => readPlainStart(async () => (count("plainStart"), { profile: null }) as never),
  };
}

describe("one idle minute, counted", () => {
  it("feeds (useFeeds, main window): every 10 s, the slow ones every 6th tick", async () => {
    const deps = feedDeps();
    expect(await idleMinute(<Hook use={() => void useV3Feeds(deps)} />)).toEqual({
      needs: 6, engine: 6, host: 6, codexRows: 6, activity: 6,
      library: 1, openTargets: 1, agents: 1, remote: 1, terminalSync: 1, plainStart: 2,
    });
  });

  it("timeline (useTimeline): the visible read-only session is read every 4 s", async () => {
    const read: TimelineRead = async () => (count("timeline"), { events: [], version: null, newerThanFixtures: false, from: 0, earlierPrompts: 0 });
    expect(await idleMinute(<Hook use={() => void useTimeline(KEY, read)} />)).toEqual({ timeline: 15 });
  });

  it("resume requests: every 5 s, whatever is shown", async () => {
    expect(await idleMinute(<Hook use={() => useResumeRequests(() => null)} />)).toEqual({ "resume-requests": 12 });
  });

  it("sign-in requests: every 3 s", async () => {
    expect(await idleMinute(<Hook use={() => useSignInRequests()} />)).toEqual({ "sign-in-requests": 20 });
  });

  it("sessions poll: every 10 s", async () => {
    expect(await idleMinute(<Hook use={() => useSessionsPoll()} />)).toEqual({ sessions: 6 });
  });

  it("notifications: nothing on a timer with session monitoring off, every 5 s with it on", async () => {
    expect(await idleMinute(<Hook use={() => useNotificationEngine()} />)).toEqual({});
    cleanup();
    setSessionMonitoringFlag(true);
    expect(await idleMinute(<Hook use={() => useNotificationEngine()} />)).toEqual({ notifications: 12 });
  });

  it("review (ReviewHost, only while its page is open): nothing for an idle session, every 5 s after a read settles while it runs", async () => {
    const io = () => ({
      sessionReview: vi.fn(async () => (count("review"), { files: [], shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, fingerprint: "fp1" }) as never),
      reviewAct: vi.fn(async () => ""),
      reviewUndo: vi.fn(async () => ""),
      reviewCommit: vi.fn(async () => ""),
    });
    const props = { sessionKey: KEY, title: "t", toast: vi.fn(), askMessage: vi.fn() };
    expect(await idleMinute(<ReviewHost {...props} running={false} io={io()} />)).toEqual({});
    cleanup();
    expect(await idleMinute(<ReviewHost {...props} running io={io()} />)).toEqual({ review: 12 });
  });

  it("swarms (only while its page is open): every 5 s", async () => {
    const read = async () => (count("swarms"), { swarms: [] }) as never;
    expect(await idleMinute(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={vi.fn()} read={read} evaluate={vi.fn()} remove={vi.fn()} />)).toEqual({ swarms: 12 });
  });

  // Swarm roadmap 2.2: a running swarm adds its `swarm status` read to the same tick, one
  // process per running swarm. Its task is read from a member's transcript until found, at
  // most 3 times per mount: here it is never found, so once on mount and twice in the minute.
  it("swarms with one running swarm: its status in the same 5 s tick, its task tried at most 3 times", async () => {
    const sw = { id: "sw-1", createdAt: "", folder: "/repo", worktree: true, taskSha: "f".repeat(64), members: [{ tool: "claude", model: "", effort: "", account: "w", state: "started", key: KEY }], evaluations: [] };
    const read = async () => (count("swarms"), { hostable: true, swarms: [sw] }) as never;
    const status = async () => (count("swarm-status"), { id: "sw-1", members: [], gate: { ready: false, waiting: [] }, modes: {} }) as never;
    const timeline = async () => (count("timeline"), { events: [{ t: "message", id: "1", role: "user", text: "x", images: 0 }] }) as never;
    // The task match hashes with crypto.subtle, whose answer comes in real time, outside the fake
    // clock, and the poller folds its ticks into one while a read is in flight. The fake minute
    // passes in a few ms of real time: a digest 50 ms slow leaves 1 of the 12 ticks counted.
    // Answered as a microtask the count is the poller's alone; all zeros never matches the sha.
    const digest = vi.spyOn(crypto.subtle, "digest").mockImplementation(async () => new ArrayBuffer(32));
    try {
      expect(await idleMinute(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={vi.fn()} read={read} status={status} timeline={timeline} evaluate={vi.fn()} remove={vi.fn()} />)).toEqual({ swarms: 12, "swarm-status": 12, timeline: 2 });
    } finally {
      digest.mockRestore();
    }
  });

  it("board (BoardPage, only while it is open): every 3 s", async () => {
    const read = async () => (count("board"), { key: KEY, live: false, workflows: [], brackets: [], councils: [] }) as never;
    expect(await idleMinute(<BoardPage sessionKey={KEY} title="t" live={false} read={read} />)).toEqual({ board: 20 });
  });
});

/**
 * The ceiling with the engine connected, for the roadmap's scenario (main window
 * visible, one read-only session on screen, no Review, Swarms or board page,
 * session monitoring off). 0.1's table sums to 90 per idle minute for the loops
 * one at a time; mounted together it is 96 (test below), because every sessions
 * poll changes the account list and the notification engine re-reads its log on
 * that. With the watch held every loop with a topic reads once per
 * NOTICE_SLOW_MS, once per idle minute: useFeeds 37 → 12 (one full round, 10
 * feeds and the plain start for 2 tools), useTimeline 15 → 1, resume requests
 * 12 → 1, sessions poll 6 → 1 and the log read after it 6 → 1. Sign-in requests
 * stay at 20: `agent-nexus login` in a terminal leaves them, not the engine, so
 * no notice would ever come and a slow poll would leave a person waiting a
 * minute. 12 + 1 + 1 + 1 + 1 + 20 = 36; the held `engine watch` starts no
 * process in a steady minute.
 */
const CONNECTED_CEILING = 36;

/** The scenario's loops in one tree. */
function scenario(): () => void {
  const deps = feedDeps();
  const read: TimelineRead = async () => (count("timeline"), { events: [], version: null, newerThanFixtures: false, from: 0, earlierPrompts: 0 });
  return () => {
    useV3Feeds(deps);
    useTimeline(KEY, read);
    useResumeRequests(() => null);
    useSignInRequests();
    useSessionsPoll();
    useNotificationEngine();
  };
}

describe("one idle minute with the engine connected", () => {
  it("without it, the scenario mounted together: 96, the 90 of the loops on their own plus a notification-log read after each sessions poll", async () => {
    setSessionMonitoringFlag(false);
    expect(await idleMinute(<Hook use={scenario()} />)).toEqual({
      needs: 6, engine: 6, host: 6, codexRows: 6, activity: 6,
      library: 1, openTargets: 1, agents: 1, remote: 1, terminalSync: 1, plainStart: 2,
      timeline: 15, "resume-requests": 12, "sign-in-requests": 20, sessions: 6, notifications: 6,
    });
  });

  it(`the roadmap's scenario stays at or under ${CONNECTED_CEILING} CLI processes`, async () => {
    connect();
    setSessionMonitoringFlag(false);
    const got = await idleMinute(<Hook use={scenario()} />);
    const total = Object.values(got).reduce((a, b) => a + b, 0);
    expect(got).toEqual({
      needs: 1, engine: 1, host: 1, codexRows: 1, activity: 1,
      library: 1, openTargets: 1, agents: 1, remote: 1, terminalSync: 1, plainStart: 2,
      timeline: 1, "resume-requests": 1, "sign-in-requests": 20, sessions: 1, notifications: 1,
    });
    expect(total).toBeLessThanOrEqual(CONNECTED_CEILING);
  });

  it("feeds: one full round a minute; a sessions or needs notice is one fast round", async () => {
    const e = connect();
    const deps = feedDeps();
    expect(await idleMinute(<Hook use={() => void useV3Feeds(deps)} />)).toEqual({
      needs: 1, engine: 1, host: 1, codexRows: 1, activity: 1,
      library: 1, openTargets: 1, agents: 1, remote: 1, terminalSync: 1, plainStart: 2,
    });
    const fast = { needs: 1, engine: 1, host: 1, codexRows: 1, activity: 1 };
    expect(await e.tell("needs")).toEqual(fast);
    expect(await e.tell("sessions")).toEqual(fast);
    expect(await e.tell("limits")).toEqual({});
  });

  it("timeline: once a minute; a sessions notice reads it once", async () => {
    const e = connect();
    const read: TimelineRead = async () => (count("timeline"), { events: [], version: null, newerThanFixtures: false, from: 0, earlierPrompts: 0 });
    expect(await idleMinute(<Hook use={() => void useTimeline(KEY, read)} />)).toEqual({ timeline: 1 });
    expect(await e.tell("sessions")).toEqual({ timeline: 1 });
    expect(await e.tell("needs")).toEqual({});
  });

  it("resume requests: once a minute; a needs or limits notice reads them once (the daemon queues them when a limit resets)", async () => {
    const e = connect();
    expect(await idleMinute(<Hook use={() => useResumeRequests(() => null)} />)).toEqual({ "resume-requests": 1 });
    expect(await e.tell("needs")).toEqual({ "resume-requests": 1 });
    expect(await e.tell("limits")).toEqual({ "resume-requests": 1 });
    expect(await e.tell("sessions")).toEqual({});
  });

  it("sign-in requests: every 3 s still, no notice tells about them", async () => {
    connect();
    expect(await idleMinute(<Hook use={() => useSignInRequests()} />)).toEqual({ "sign-in-requests": 20 });
  });

  it("sessions poll: once a minute; a sessions notice reads it once", async () => {
    const e = connect();
    expect(await idleMinute(<Hook use={() => useSessionsPoll()} />)).toEqual({ sessions: 1 });
    expect(await e.tell("sessions")).toEqual({ sessions: 1 });
    expect(await e.tell("limits")).toEqual({});
  });

  it("notifications (monitoring on): once a minute; a needs or sessions notice reads the log once", async () => {
    const e = connect();
    setSessionMonitoringFlag(true);
    expect(await idleMinute(<Hook use={() => useNotificationEngine()} />)).toEqual({ notifications: 1 });
    expect(await e.tell("needs")).toEqual({ notifications: 1 });
    expect(await e.tell("sessions")).toEqual({ notifications: 1 });
  });

  it("review: nothing for an idle session, once a minute while it runs; a sessions notice reads it once", async () => {
    const e = connect();
    const io = () => ({
      sessionReview: vi.fn(async () => (count("review"), { files: [], shared: [], base: null, baseRef: "HEAD", note: null, omitted: 0, fingerprint: "fp1" }) as never),
      reviewAct: vi.fn(async () => ""),
      reviewUndo: vi.fn(async () => ""),
      reviewCommit: vi.fn(async () => ""),
    });
    const props = { sessionKey: KEY, title: "t", toast: vi.fn(), askMessage: vi.fn() };
    expect(await idleMinute(<ReviewHost {...props} running={false} io={io()} />)).toEqual({});
    cleanup();
    expect(await idleMinute(<ReviewHost {...props} running io={io()} />)).toEqual({ review: 1 });
    expect(await e.tell("sessions")).toEqual({ review: 1 });
  });

  it("swarms: once a minute; a sessions notice reads them once", async () => {
    const e = connect();
    const read = async () => (count("swarms"), { swarms: [] }) as never;
    expect(await idleMinute(<SwarmsSlot onNew={vi.fn()} open={vi.fn()} exists={() => true} toast={vi.fn()} read={read} evaluate={vi.fn()} remove={vi.fn()} />)).toEqual({ swarms: 1 });
    expect(await e.tell("sessions")).toEqual({ swarms: 1 });
  });

  it("board: once a minute; a sessions notice reads it once", async () => {
    const e = connect();
    const read = async () => (count("board"), { key: KEY, live: false, workflows: [], brackets: [], councils: [] }) as never;
    expect(await idleMinute(<BoardPage sessionKey={KEY} title="t" live={false} read={read} />)).toEqual({ board: 1 });
    expect(await e.tell("sessions")).toEqual({ board: 1 });
  });

  it("the slow interval is a minute, so each loop with a topic reads once per idle minute", () => {
    expect(NOTICE_SLOW_MS).toBe(60_000);
  });
});

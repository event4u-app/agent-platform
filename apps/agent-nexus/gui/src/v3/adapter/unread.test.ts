import { beforeEach, describe, expect, it } from "vitest";
import type { SessionRow } from "../../transforms.js";
import { clearSeenMarks, loadSeenMarks, saveSeenMarks } from "../../settings-store.js";
import { SEEN_AGE_MS, SEEN_CAP, ageSeen, lastReplyOf, markSeen, rowReading, type SeenMarks } from "./unread.js";
import { toV3Data, type AdapterEnv } from "./data.js";
import { emptyFeeds } from "./useFeeds.js";
import { emptyViewModel } from "../../vm/load.js";
import type { ViewModel } from "../../vm/types.js";
import { DEFAULT_APPEARANCE } from "../themes/resolve.js";

// road-to-the-workbench-second-pass 6.3: a row is unread when its last reply is newer than the moment
// the person last had that session open; the preview is the reply's text, as the list may show it.

const row = (over: Omit<Partial<SessionRow>, "lastReply"> & { lastReply?: unknown } = {}): SessionRow =>
  ({ provider: "claude", profile: "work", sessionId: "s1", projectDir: "-p", cwd: "/p", mtimeMs: 10, live: true, summary: "t", ...over }) as SessionRow;
const seen = (since: number, marks: Record<string, number> = {}): SeenMarks => ({ since, marks });

describe("the last reply from a sessions --json row", () => {
  it("takes a well-formed field and ignores anything else (an older engine sends none)", () => {
    expect(lastReplyOf(row({ lastReply: { text: "Done.", at: 5 } }))).toEqual({ text: "Done.", at: 5 });
    // No time of its own (the engine sends at: null): the preview stands, it never reads unread.
    expect(lastReplyOf(row({ lastReply: { text: "Done.", at: null } }))).toEqual({ text: "Done.", at: null });
    for (const bad of [undefined, null, "x", { text: "" }, { text: "a", at: "5" }, { text: 3, at: 5 }, { text: "a", at: Number.NaN }, { text: "a" }]) expect(lastReplyOf(row({ lastReply: bad }))).toBeNull();
  });
});

describe("a row's reading: preview and unread", () => {
  const r = row({ lastReply: { text: "All <b>done</b>.", at: 200 } });
  const NOW = 1000;
  it("a reply newer than the session's mark is unread; at or before it is read", () => {
    expect(rowReading(r, "k", seen(0, { k: 199 }), false, NOW)).toEqual({ preview: "All <b>done</b>.", unread: true, replyAt: 200 });
    expect(rowReading(r, "k", seen(0, { k: 200 }), false, NOW).unread).toBe(false);
  });
  it("a session never opened is measured against the first-run mark: older replies read, newer unread", () => {
    expect(rowReading(r, "k", seen(300), false, NOW).unread).toBe(false);
    expect(rowReading(r, "k", seen(100), false, NOW).unread).toBe(true);
  });
  it("no reply, or no marks read yet, is never unread", () => {
    expect(rowReading(row(), "k", seen(0), false, NOW)).toEqual({ preview: null, unread: false, replyAt: null });
    expect(rowReading(r, "k", null, false, NOW).unread).toBe(false);
  });
  it("a reply without a time of its own shows its preview and is never unread", () => {
    expect(rowReading(row({ lastReply: { text: "No time.", at: null } }), "k", seen(0), false, NOW)).toEqual({ preview: "No time.", unread: false, replyAt: null });
  });
  it("a reply older than the age-out window is read, whatever the marks say (its mark may have aged out)", () => {
    const now = 100 * SEEN_AGE_MS;
    const old = row({ lastReply: { text: "Old.", at: now - SEEN_AGE_MS - 1 } });
    // `since` long before, no mark left: still read.
    expect(rowReading(old, "k", seen(0), false, now).unread).toBe(false);
    expect(rowReading(row({ lastReply: { text: "New.", at: now - SEEN_AGE_MS + 1 } }), "k", seen(0), false, now).unread).toBe(true);
  });
  it("Hide session summaries hides the preview too (it would show what the title hides)", () => {
    expect(rowReading(r, "k", seen(0), true, NOW).preview).toBeNull();
  });
});

describe("the seen marks", () => {
  it("markSeen keeps the newest time and returns the same value when nothing changes", () => {
    const m = seen(1, { a: 10 });
    expect(markSeen(m, "a", 5)).toBe(m);
    expect(markSeen(m, "a", 10)).toBe(m);
    expect(markSeen(m, "b", 7).marks).toEqual({ a: 10, b: 7 });
    expect(m.marks).toEqual({ a: 10 });
  });
  it("ageSeen never prunes on presence: a session that drops out of the limited listing keeps its mark", () => {
    const now = 10 * SEEN_AGE_MS;
    const m = seen(1, { listed: now - 5, droppedOut: now - 10 });
    expect(ageSeen(m, now)).toBe(m);
  });
  it("ageSeen drops marks older than the age-out window and keeps at most the newest SEEN_CAP", () => {
    const now = 10 * SEEN_AGE_MS;
    expect(ageSeen(seen(1, { fresh: now - SEEN_AGE_MS, old: now - SEEN_AGE_MS - 1 }), now).marks).toEqual({ fresh: now - SEEN_AGE_MS });
    const many = Object.fromEntries(Array.from({ length: SEEN_CAP + 10 }, (_, i) => [`k${i}`, now - i]));
    const kept = ageSeen(seen(1, many), now).marks;
    expect(Object.keys(kept)).toHaveLength(SEEN_CAP);
    expect(kept.k0).toBe(now);
    expect(kept[`k${SEEN_CAP + 9}`]).toBeUndefined();
  });
  it("an aged-out mark does not light up an old reply when its session comes back", () => {
    const t0 = 50 * SEEN_AGE_MS;
    const r = row({ lastReply: { text: "Seen long ago.", at: t0 } });
    // Seen then; a month and more later the mark has aged out, `since` is older than the reply.
    const later = t0 + SEEN_AGE_MS + 1;
    const aged = ageSeen(markSeen(seen(0), "k", t0), later);
    expect(aged.marks.k).toBeUndefined();
    expect(rowReading(r, "k", aged, false, later).unread).toBe(false);
  });
});

describe("the seen marks in local storage", () => {
  // An in-memory Storage, as settings-store.test.ts does: jsdom's is not reliable in this env.
  beforeEach(() => {
    const map = new Map<string, string>();
    const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, String(v)), removeItem: (k) => void map.delete(k), clear: () => map.clear() };
    Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
  });
  it("the first load starts the marks now, so an upgrade does not light up every row", () => {
    expect(loadSeenMarks(1000)).toEqual({ since: 1000, marks: {} });
    expect(loadSeenMarks(5000)).toEqual({ since: 1000, marks: {} });
  });
  it("round-trips, drops broken entries, survives garbage and clears", () => {
    saveSeenMarks({ since: 7, marks: { a: 9 } });
    expect(loadSeenMarks(1)).toEqual({ since: 7, marks: { a: 9 } });
    localStorage.setItem("agent-nexus-session-seen", JSON.stringify({ since: 7, marks: { a: 9, b: "x", c: null } }));
    expect(loadSeenMarks(1)).toEqual({ since: 7, marks: { a: 9 } });
    localStorage.setItem("agent-nexus-session-seen", "{not json");
    expect(loadSeenMarks(42)).toEqual({ since: 42, marks: {} });
    clearSeenMarks();
    expect(localStorage.getItem("agent-nexus-session-seen")).toBeNull();
  });
});

describe("toV3Data carries preview and unread on the session rows", () => {
  const NOW = Date.parse("2026-12-08T15:00:00");
  const env = (over: Partial<AdapterEnv> = {}): AdapterEnv => ({ now: NOW, appearance: DEFAULT_APPEARANCE, prefersDark: true, focusTerminal: true, engineDownSince: null, plan: { folder: "/p", gitState: null, worktree: false, tool: "claude", model: "opus", thinking: "high", where: "hosted" }, terminalApp: "Terminal.app", changes: new Map(), wantChanges: () => {}, ...over });
  const rows = [row({ sessionId: "a", mtimeMs: NOW - 60_000, lastReply: { text: "New answer", at: NOW - 60_000 } }), row({ sessionId: "b", mtimeMs: NOW - 60_000, lastReply: { text: "Old answer", at: NOW - 120_000 } }), row({ sessionId: "c", mtimeMs: NOW - 60_000 })];
  const vm = (hide = false): ViewModel => ({ ...emptyViewModel(NOW), now: NOW, sessionRows: rows, hideSummaries: hide });
  it("unread against the marks, the preview from the reply, none without one", () => {
    const d = toV3Data(vm(), emptyFeeds(), env({ seen: { since: NOW - 90_000, marks: {} } }));
    const by = (id: string) => d.sessions.find((s) => s.key === `claude/work/${id}`)!;
    expect([by("a").unread, by("a").preview, by("a").replyAt]).toEqual([true, "New answer", NOW - 60_000]);
    expect([by("b").unread, by("b").preview]).toEqual([false, "Old answer"]);
    expect([by("c").unread, by("c").preview]).toEqual([false, null]);
    const after = toV3Data(vm(), emptyFeeds(), env({ seen: { since: NOW - 90_000, marks: { "claude/work/a": NOW - 60_000 } } }));
    expect(after.sessions.find((s) => s.key === "claude/work/a")!.unread).toBe(false);
  });
  it("marks not read yet: nothing unread; hidden summaries: no preview", () => {
    expect(toV3Data(vm(), emptyFeeds(), env()).sessions.some((s) => s.unread)).toBe(false);
    expect(toV3Data(vm(true), emptyFeeds(), env({ seen: { since: 0, marks: {} } })).sessions.map((s) => s.preview)).toEqual([null, null, null]);
  });
  it("markSeen reaches the window through the data", () => {
    const calls: string[] = [];
    toV3Data(vm(), emptyFeeds(), env({ markSeen: (k) => void calls.push(k) })).markSeen?.("claude/work/a");
    expect(calls).toEqual(["claude/work/a"]);
  });
});

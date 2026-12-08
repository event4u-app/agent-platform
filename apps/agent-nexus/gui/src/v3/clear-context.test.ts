import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { carryPrepare, carryPlan } = vi.hoisted(() => ({
  carryPrepare: vi.fn(async (_key: string, kind: string): Promise<{ kind: string; pins?: number }> => ({ kind, pins: 1 })),
  carryPlan: vi.fn(async () => ({ ladder: [], chosen: "handoff", pins: [], budget: { tokens: 0, used: 0 } })),
}));
vi.mock("../ipc.js", async (orig) => ({ ...(await orig<typeof import("../ipc.js")>()), carryPrepare, carryPlan }));

import { autoClearDue, cacheIsCold, closeClearDialog, contextAction, forgetChats, openWorkOf, pinsWithFit, publishChat, refusalOf, refusalText, runClear, runCompact, runSlash, slashAction, type ChatHandle, type OpenWork } from "./clear-context.js";
import { CONTEXT_HINT_MIN_TOKENS, CONTEXT_HINT_PCT } from "./hints.js";
import type { AsEvent } from "./timeline.js";

const NOW = Date.parse("2026-12-06T12:00:00Z");
const idle: OpenWork = { turn: false, approval: false, question: false, queued: 0, subagents: 0 };
const cold = { state: "cold" as const, ttl: null, lastResponseAt: "2026-12-06T10:00:00Z", expiresAt: null, resendTokens: 300_000, source: "transcript" as const };
const warm = (till: number) => ({ state: "warm" as const, ttl: "5m" as const, lastResponseAt: null, expiresAt: new Date(till).toISOString(), resendTokens: null, source: "transcript" as const });
const high = { tool: "claude", contextPct: CONTEXT_HINT_PCT + 5, contextTokens: CONTEXT_HINT_MIN_TOKENS + 10_000, cache: cold, work: idle };
const handle = (over: Partial<OpenWork> = {}, ready = true): ChatHandle & { sent: object[] } => {
  const sent: object[] = [];
  return { ready, work: { ...idle, ...over }, command: (c) => void sent.push(c), sent };
};

beforeEach(() => {
  carryPrepare.mockClear();
  closeClearDialog();
});
afterEach(() => forgetChats());

describe("the gate: what must be at rest before a clear or compact (3.2)", () => {
  it("names the first open thing, in the order the bridge checks it", () => {
    expect(refusalOf(idle)).toBeNull();
    expect(refusalOf({ ...idle, turn: true, approval: true })).toBe("turn");
    expect(refusalOf({ ...idle, approval: true, question: true })).toBe("approval");
    expect(refusalOf({ ...idle, question: true })).toBe("question");
    expect(refusalOf({ ...idle, queued: 2 })).toBe("queued");
    expect(refusalOf({ ...idle, subagents: 1 })).toBe("subagents");
    expect(refusalOf({ ...idle, lease: true })).toBe("lease");
  });

  it("every reason the bridge can refuse with is one distinct sentence; an unknown reason still gets one", () => {
    const reasons = ["turn", "approval", "question", "queued", "subagents", "lease"];
    const texts = reasons.map(refusalText);
    expect(new Set(texts).size).toBe(reasons.length);
    for (const s of texts) expect(s).toMatch(/\.$/);
    expect(refusalText("something-new")).toMatch(/\.$/);
  });

  it("reads what is open from the events: an unanswered card, a running subagent, an open turn; a stale card waits for nobody", () => {
    const ev: AsEvent[] = [
      { t: "turn", id: "t1", at: null },
      { t: "approval.requested", id: "a1", tool: "Bash", summary: "ls", input: {} },
      { t: "question.requested", id: "q1", questions: [] },
      { t: "subagent.started", id: "s1", type: "x", description: "d" },
    ];
    expect(openWorkOf(ev, { turnOpen: true, queued: 1 })).toEqual({ turn: true, approval: true, question: true, queued: 1, subagents: 1 });
    expect(openWorkOf(ev, { turnOpen: false, queued: 0, stale: new Set(["a1", "q1"]) })).toMatchObject({ approval: false, question: false });
    const done: AsEvent[] = [...ev, { t: "approval.resolved", id: "a1", decision: "allow" }, { t: "question.resolved", id: "q1", answers: null }, { t: "subagent.finished", id: "s1", ok: true }];
    expect(openWorkOf(done, { turnOpen: false, queued: 0 })).toMatchObject({ approval: false, question: false, subagents: 0 });
  });
});

describe("what typed in the composer is an action (3.2)", () => {
  it("is exactly /clear or /compact; anything after it, or any other text, is a message", () => {
    expect(slashAction("/clear")).toBe("clear");
    expect(slashAction("  /Compact  ")).toBe("compact");
    expect(slashAction("/clear everything")).toBeNull();
    expect(slashAction("please /clear")).toBeNull();
    expect(slashAction("/clearance")).toBeNull();
    expect(slashAction("")).toBeNull();
  });

  it("/compact runs the bridge command, never text; refused, it says why in one sentence and sends nothing", () => {
    const h = handle();
    expect(runSlash("k", "compact", h)).toBeNull();
    expect(h.sent).toEqual([{ cmd: "compact" }]);
    const busy = handle({ turn: true });
    expect(runSlash("k", "compact", busy)).toBe(refusalText("turn"));
    expect(busy.sent).toEqual([]);
  });

  it("/clear opens the dialog (which sends the clear on confirm); refused or not connected, nothing opens", () => {
    const h = handle();
    expect(runSlash("k", "clear", h)).toBeNull();
    expect(h.sent).toEqual([]);
    expect(runSlash("k", "clear", handle({ queued: 1 }))).toBe(refusalText("queued"));
    expect(runSlash("k", "clear", null)).toMatch(/not connected/);
    expect(runSlash("k", "clear", handle({}, false))).toMatch(/not connected/);
  });

  it("the chip and the hint take the same road: Clear opens the dialog, Compact compacts, a hosted terminal falls back", () => {
    const h = handle();
    expect(contextAction("k", "compact", h)).toBeNull();
    expect(h.sent).toEqual([{ cmd: "compact" }]);
    const terminal = vi.fn();
    expect(contextAction("k", "compact", null, terminal)).toBeNull();
    expect(terminal).toHaveBeenCalledWith("compact");
    expect(contextAction("k", "compact", handle({ approval: true }))).toBe(refusalText("approval"));
  });
});

describe("a clear carries what the CLI prepared, and is never queued (3.3)", () => {
  it("prepares the carry, then sends {cmd: clear, carry}", async () => {
    const h = handle();
    expect(await runClear("claude/work/s1", h, "note")).toBeNull();
    expect(carryPrepare).toHaveBeenCalledWith("claude/work/s1", "note");
    expect(h.sent).toEqual([{ cmd: "clear", carry: { kind: "note", pins: 1 } }]);
  });

  it("refused up front: nothing is prepared, nothing is sent", async () => {
    const h = handle({ turn: true });
    expect(await runClear("k", h, "handoff")).toBe(refusalText("turn"));
    expect(carryPrepare).not.toHaveBeenCalled();
    expect(h.sent).toEqual([]);
  });

  it("something opened while the carry was being prepared: the gate is read again, and the clear is dropped, not queued", async () => {
    const h = handle();
    carryPrepare.mockImplementationOnce(async (_k: string, kind: string) => {
      h.work = { ...h.work, turn: true };
      return { kind };
    });
    expect(await runClear("k", h, "handoff")).toBe(refusalText("turn"));
    expect(h.sent).toEqual([]);
  });

  it("an automatic clear says so on the carry", async () => {
    const h = handle();
    await runClear("k", h, "handoff", { automatic: true });
    expect(h.sent).toEqual([{ cmd: "clear", carry: { kind: "handoff", pins: 1, automatic: true } }]);
  });

  it("runCompact on a busy chat is refused with its sentence", () => {
    expect(runCompact(handle({ subagents: 2 }))).toBe(refusalText("subagents"));
  });
});

describe("pins and the budget (4.4)", () => {
  it("never drops a pin silently: past the budget a pin is marked as not fitting, in pin order", () => {
    const plan = { budget: { tokens: 1000, used: 0 }, pins: [{ id: "a", key: "k", tokens: 600 }, { id: "b", key: "k", tokens: 600 }, { id: "c", key: "k", tokens: 300 }] };
    const out = pinsWithFit(plan);
    expect(out.map((p) => [p.id, p.fits])).toEqual([["a", true], ["b", false], ["c", true]]);
    expect(out).toHaveLength(plan.pins.length);
  });

  it("the CLI's own answer on `fits` wins", () => {
    const out = pinsWithFit({ budget: { tokens: 10, used: 0 }, pins: [{ id: "a", key: "k", tokens: 999, fits: true }] });
    expect(out[0]!.fits).toBe(true);
  });
});

describe("auto-clear (5.2): decided by a pure function", () => {
  it("a fixture session above the threshold with a cold cache is cleared only with the setting on", () => {
    expect(autoClearDue(false, high, NOW)).toBe(false);
    expect(autoClearDue(true, high, NOW)).toBe(true);
  });

  it("needs a cold cache: a warm one (till later) or an unknown one is left alone; one that expired counts as cold", () => {
    expect(autoClearDue(true, { ...high, cache: warm(NOW + 60_000) }, NOW)).toBe(false);
    expect(autoClearDue(true, { ...high, cache: null }, NOW)).toBe(false);
    expect(autoClearDue(true, { ...high, cache: { ...cold, state: "unknown" } }, NOW)).toBe(false);
    expect(autoClearDue(true, { ...high, cache: warm(NOW - 1) }, NOW)).toBe(true);
    expect(cacheIsCold(cold, NOW)).toBe(true);
  });

  it("needs the context above the hint threshold, by share and by tokens", () => {
    expect(autoClearDue(true, { ...high, contextPct: CONTEXT_HINT_PCT - 1 }, NOW)).toBe(false);
    expect(autoClearDue(true, { ...high, contextTokens: CONTEXT_HINT_MIN_TOKENS - 1 }, NOW)).toBe(false);
    expect(autoClearDue(true, { ...high, contextPct: CONTEXT_HINT_PCT, contextTokens: CONTEXT_HINT_MIN_TOKENS }, NOW)).toBe(true);
    expect(autoClearDue(true, { ...high, contextPct: null }, NOW)).toBe(false);
  });

  it("never with anything open, whatever the numbers say", () => {
    for (const open of [{ turn: true }, { approval: true }, { question: true }, { queued: 1 }, { subagents: 1 }, { lease: true }]) expect(autoClearDue(true, { ...high, work: { ...idle, ...open } }, NOW), JSON.stringify(open)).toBe(false);
  });

  it("only Claude chats", () => {
    expect(autoClearDue(true, { ...high, tool: "codex" }, NOW)).toBe(false);
  });
});

describe("the published handle", () => {
  it("is read by key and withdrawn with null", () => {
    const h = handle();
    publishChat("k", h);
    publishChat("k", null);
    expect(() => publishChat("never-published", null)).not.toThrow();
  });
});

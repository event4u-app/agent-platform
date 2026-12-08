/** 5.2: a fixture session above the threshold with a cold cache is cleared only with the global setting on. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

const { carryPlan, carryPrepare } = vi.hoisted(() => ({
  carryPlan: vi.fn(async () => ({ ladder: [], chosen: "handoff", pins: [], budget: { tokens: 0, used: 0 } })),
  carryPrepare: vi.fn(async (_k: string, kind: string): Promise<{ kind: string; pins?: number }> => ({ kind, pins: 2 })),
}));
vi.mock("../ipc.js", async (orig) => ({ ...(await orig<typeof import("../ipc.js")>()), carryPlan, carryPrepare }));

import { forgetChats, publishChat, useAutoClear, type OpenWork } from "./clear-context.js";
import { CONTEXT_HINT_MIN_TOKENS, CONTEXT_HINT_PCT } from "./hints.js";
import { setAutoClearContextFlag } from "../settings-store.js";

const KEY = "claude/work/s1";
const idle: OpenWork = { turn: false, approval: false, question: false, queued: 0, subagents: 0 };
const cold = { state: "cold" as const, ttl: null, lastResponseAt: "2026-12-06T10:00:00Z", expiresAt: null, resendTokens: 300_000, source: "transcript" as const };
const session = { key: KEY, tool: "claude", contextPct: CONTEXT_HINT_PCT + 10, contextTokens: CONTEXT_HINT_MIN_TOKENS + 50_000, cache: cold };

function Probe({ s }: { s: Parameters<typeof useAutoClear>[0] }) {
  useAutoClear(s);
  return null;
}
const chat = (work: Partial<OpenWork> = {}) => {
  const sent: object[] = [];
  publishChat(KEY, { ready: true, work: { ...idle, ...work }, command: (c) => void sent.push(c) });
  return sent;
};

beforeEach(() => {
  const map = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", { value: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, String(v)), removeItem: (k: string) => void map.delete(k), clear: () => map.clear() }, configurable: true });
  carryPlan.mockClear();
  carryPrepare.mockClear();
});
afterEach(() => {
  cleanup();
  forgetChats();
});

describe("auto-clear (5.2)", () => {
  it("with the setting off nothing is cleared, however full and cold the session is", async () => {
    const sent = chat();
    render(<Probe s={session} />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(sent).toEqual([]);
    expect(carryPlan).not.toHaveBeenCalled();
  });

  it("with the setting on, the session is cleared once, carrying the plan's choice, marked automatic", async () => {
    setAutoClearContextFlag(true);
    const sent = chat();
    const { rerender } = render(<Probe s={session} />);
    await waitFor(() => expect(sent).toEqual([{ cmd: "clear", carry: { kind: "handoff", pins: 2, automatic: true } }]));
    // A re-render with the same numbers (the clear has not shown yet) does not clear twice.
    rerender(<Probe s={{ ...session, contextPct: session.contextPct + 1 }} />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(sent).toHaveLength(1);
  });

  it("never with something open: the turn ends, then it is cleared", async () => {
    setAutoClearContextFlag(true);
    const sent = chat({ turn: true });
    render(<Probe s={session} />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(sent).toEqual([]);
    const after = chat();
    await waitFor(() => expect(after).toHaveLength(1));
  });

  it("a warm cache, a small context, a chat that is not open: left alone", async () => {
    setAutoClearContextFlag(true);
    const sent = chat();
    render(<Probe s={{ ...session, cache: { ...cold, state: "warm", expiresAt: new Date(Date.now() + 120_000).toISOString() } }} />);
    cleanup();
    render(<Probe s={{ ...session, contextPct: 10 }} />);
    cleanup();
    forgetChats();
    render(<Probe s={session} />);
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(sent).toEqual([]);
  });

  it("turning the setting off while the plan is prepared sends no clear (review 11)", async () => {
    setAutoClearContextFlag(true);
    const sent = chat();
    carryPrepare.mockImplementationOnce(async (_k: string, kind: string) => {
      setAutoClearContextFlag(false);
      return { kind, pins: 2 };
    });
    render(<Probe s={session} />);
    await waitFor(() => expect(carryPrepare).toHaveBeenCalled());
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(sent).toEqual([]);
  });

  it("a turn that opened while the plan was prepared holds the clear back (review 11: the work state is read again)", async () => {
    setAutoClearContextFlag(true);
    const sent = chat();
    carryPrepare.mockImplementationOnce(async (_k: string, kind: string) => {
      publishChat(KEY, { ready: true, work: { ...idle, turn: true }, command: (c) => void sent.push(c) });
      return { kind, pins: 2 };
    });
    render(<Probe s={session} />);
    await waitFor(() => expect(carryPrepare).toHaveBeenCalled());
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    expect(sent).toEqual([]);
  });
});

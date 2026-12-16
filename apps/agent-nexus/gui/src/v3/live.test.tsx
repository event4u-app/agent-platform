/** Live sessions (owner, 2026-11-30): the board of what runs now, from the stripe above Councils;
 *  a card opens the session's info in a flyout, whose footer shows the session. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { LivePage, contextTone, conversationStats, liveCards } from "./live.js";
import { leftItems } from "./frame.js";
import type { RowSession } from "./sessions.js";
import type { BarSession } from "./workbench.js";
import type { RunRow } from "./runs.js";
import type { AsEvent } from "./timeline.js";

afterEach(cleanup);

const s = (key: string, over: Partial<RowSession> = {}): RowSession => ({ key, title: `session ${key}`, state: "idle", account: { name: key.split("/")[1], nearLimit: false, color: "teal" }, branch: "main", pr: null, children: [], needsYou: false, ...over });
const bar = (key: string): BarSession | null => ({ key, hosted: true, chatAvailable: true, view: "terminal", account: { name: "work", color: "teal", fiveH: 40, protect: 90 }, model: "Opus 5.5", thinking: "High", contextPct: key.endsWith("1") ? 85 : 30, contextTokens: 120_000, windowTokens: 1_000_000, startedMs: 0 });
const sessions = [
  s("claude/work/1", { state: "working", children: [{ id: "a", label: "Explore", kind: "subagent", state: "working", source: "hook" }, { id: "b", label: "Plan", kind: "subagent", state: "done", source: "hook" }] }),
  s("claude/work/2", { state: "needs-you", needsYou: true }),
  s("claude/side/3"),
  s("claude/side/4", { state: "done" }),
];
const runs: RunRow[] = [{ id: "board:claude/work/1|arena", kind: "arena", label: "Arena · x", sessionKey: "claude/work/1", sessionTitle: "", running: true }];
const events: AsEvent[] = [
  { t: "message", id: "u1", role: "user", text: "fix it", images: 0 },
  { t: "message", id: "m1:0:x", role: "assistant", text: "on it", images: 0 },
  { t: "message", id: "m1:2:y", role: "assistant", text: "done", images: 0 },
  { t: "usage", id: "m1", input: 10, output: 200, cacheRead: 5000, cacheWrite: 300 },
  { t: "tool.started", id: "t1", name: "Edit", summary: "a.ts", input: {}, parentToolId: null },
  { t: "diff", toolId: "t1", path: "a.ts", added: 3, removed: 1, hunks: [] },
  { t: "tool.finished", id: "t1", ok: true, summary: "+3 −1" },
  { t: "tool.started", id: "t2", name: "Bash", summary: "npm test", input: {}, parentToolId: null },
  { t: "tool.finished", id: "t2", ok: false, summary: "1 failed" },
  { t: "notice", id: "c", kind: "compacted", text: "" },
  { t: "turn.end", ok: true, durationMs: 90_000, costUsd: null },
  { t: "message", id: "u2", role: "user", text: "again", images: 0 },
  { t: "usage", id: "m2", input: 5, output: 100, cacheRead: 6000, cacheWrite: 0 },
];

describe("liveCards / conversationStats", () => {
  it("lists the live sessions in the list's order, with model, context, subagents and the runs under them", () => {
    const cards = liveCards(sessions, bar, runs);
    expect(cards.map((c) => c.key)).toEqual(["claude/work/2", "claude/work/1", "claude/side/3"]);
    expect(cards.find((c) => c.key === "claude/work/1")).toMatchObject({ group: "Running", model: "Opus 5.5", contextPct: 85, windowTokens: 1_000_000, where: "Hosted", subagents: { running: 1, total: 2 }, runs: { arena: 1 }, startedMs: 0 });
  });
  it("adds up the conversation: one reply per message, tools and failures, files, compactions, time at work, tokens", () => {
    expect(conversationStats(events)).toEqual({ prompts: 2, replies: 1, tools: 2, toolsFailed: 1, files: 1, added: 3, removed: 1, subagents: 0, compactions: 1, errors: 0, workMs: 90_000, costUsd: null, tokens: { input: 15, output: 300, cacheRead: 11_000, cacheWrite: 300 } });
    expect(conversationStats([]).tokens).toBeNull();
  });
  it("cost is the latest total a host stated, never a sum: Claude and ACP report the session's cost so far (probe 4.1, 2026-12-16)", () => {
    // Captured: Claude 2.1.332 `result.total_cost_usd` 0.00847 then 0.03627 in one session, 0.04969 after `--resume`.
    const turn = (costUsd: number | null): AsEvent => ({ t: "turn.end", ok: true, durationMs: 1_000, costUsd });
    expect(conversationStats([turn(0.00847), turn(0.03627)]).costUsd).toBe(0.03627);
    expect(conversationStats([turn(0.00847), turn(0.03627), turn(0.04969)]).costUsd).toBe(0.04969);
    expect(conversationStats([turn(0.03627), turn(null)]).costUsd).toBe(0.03627);
    expect(conversationStats([turn(null), turn(null)]).costUsd).toBeNull();
  });
  it("context warns past 80 %, alerts past 92 %", () => {
    expect([contextTone(null), contextTone(50), contextTone(85), contextTone(95)]).toEqual(["none", "ok", "warn", "alert"]);
  });
});

describe("the Live sessions page", () => {
  it("has no accounts section; counts what works and filters the cards by state", () => {
    render(<LivePage sessions={sessions} bar={bar} runs={runs} nowMs={0} onOpen={vi.fn()} />);
    expect(screen.queryByRole("region", { name: "Accounts" })).toBeNull();
    const head = within(screen.getByRole("banner"));
    expect(head.getByText("1 working")).toBeTruthy();
    expect(head.getByText("1 needs you")).toBeTruthy();
    const region = screen.getByRole("region", { name: "Sessions" });
    const cards = () => [...region.querySelectorAll<HTMLElement>("[data-live-session]")];
    expect(cards()).toHaveLength(3);
    fireEvent.click(screen.getByRole("radio", { name: /^Needs you/ }));
    expect(cards().map((c) => c.dataset.liveSession)).toEqual(["claude/work/2"]);
  });

  it("a card opens its info in a flyout — context, conversation, tokens — and Show session opens it", async () => {
    const onOpen = vi.fn();
    const read = vi.fn(async () => events);
    render(<LivePage sessions={sessions} bar={bar} runs={runs} nowMs={3 * 3600_000} onOpen={onOpen} read={read} />);
    await act(async () => fireEvent.click(document.querySelector<HTMLElement>('[data-live-session="claude/work/1"]')!));
    const info = within(screen.getByRole("dialog", { name: /details$/ }));
    expect(read).toHaveBeenCalledWith("claude/work/1");
    expect(info.getByText("120,000 tokens")).toBeTruthy();
    expect(info.getByText("3h")).toBeTruthy();
    expect(within(info.getByRole("region", { name: "Conversation" })).getByText("Your messages").nextElementSibling?.textContent).toBe("2");
    expect(within(info.getByRole("region", { name: "Tokens so far" })).getByText("Output").nextElementSibling?.textContent).toBe("300");
    fireEvent.click(info.getByRole("button", { name: "Show session" }));
    expect(onOpen).toHaveBeenCalledWith("claude/work/1");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("session info of a cleared conversation (road-to-a-window-that-keeps-its-conversation 2.4)", () => {
  it("shows how often the context was cleared beside Compacted; a never-cleared one shows nothing", async () => {
    const rows = [s("claude/work/1", { state: "working", clears: 2, parts: ["claude/work/1", "claude/work/9", "claude/work/10"] }), s("claude/work/2")];
    const read = vi.fn(async () => events);
    render(<LivePage sessions={rows} bar={bar} runs={runs} nowMs={0} onOpen={vi.fn()} read={read} />);
    await act(async () => fireEvent.click(document.querySelector<HTMLElement>('[data-live-session="claude/work/1"]')!));
    let conv = within(screen.getByRole("region", { name: "Conversation" }));
    expect(conv.getByText("Context cleared").nextElementSibling?.textContent).toBe("2 times");
    expect(conv.getByText("Compacted")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => fireEvent.click(document.querySelector<HTMLElement>('[data-live-session="claude/work/2"]')!));
    conv = within(screen.getByRole("region", { name: "Conversation" }));
    expect(conv.queryByText("Context cleared")).toBeNull();
  });
});

describe("its stripe button", () => {
  it("sits right above Councils at the bottom, counting the sessions that work", () => {
    const items = leftItems(false, undefined, 3);
    const at = items.findIndex((i) => i.id === "live");
    expect(items[at + 1].id).toBe("councils");
    expect(items[at]).toMatchObject({ label: "Live sessions", badge: 3, bottom: true });
  });
});

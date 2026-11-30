/** Live sessions (owner, 2026-11-30): the board of what runs now, from the stripe above Councils. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { LivePage, contextTone, liveAccounts, liveCards } from "./live.js";
import { leftItems } from "./frame.js";
import type { RowSession } from "./sessions.js";
import type { LimitAccount } from "./limits.js";
import type { BarSession } from "./workbench.js";
import type { RunRow } from "./runs.js";

afterEach(cleanup);

const s = (key: string, over: Partial<RowSession> = {}): RowSession => ({ key, title: `session ${key}`, state: "idle", account: { name: key.split("/")[1], nearLimit: false, color: "teal" }, branch: "main", pr: null, children: [], needsYou: false, ...over });
const acc = (name: string, over: Partial<LimitAccount> = {}): LimitAccount => ({ key: `claude/${name}`, tool: "claude", name, color: "teal", protect: 90, next: false, signIn: false, checkedMs: 0, windows: [{ label: "5h", used: 40, resetsAtMs: null, pace: 30 }], ...over });
const bar = (key: string): BarSession | null => ({ key, hosted: true, chatAvailable: true, view: "terminal", account: { name: "work", color: "teal", fiveH: 40, protect: 90 }, model: "Opus 5.5", thinking: "High", contextPct: key.endsWith("1") ? 85 : 30, contextTokens: 120_000 });
const sessions = [
  s("claude/work/1", { state: "working", children: [{ id: "a", label: "Explore", kind: "subagent", state: "working", source: "hook" }, { id: "b", label: "Plan", kind: "subagent", state: "done", source: "hook" }] }),
  s("claude/work/2", { state: "needs-you", needsYou: true }),
  s("claude/side/3"),
  s("claude/side/4", { state: "done" }),
];
const runs: RunRow[] = [{ id: "board:claude/work/1|arena", kind: "arena", label: "Arena · x", sessionKey: "claude/work/1", sessionTitle: "", running: true }];

describe("liveCards / liveAccounts", () => {
  it("lists the live sessions in the list's order, with model, context, subagents and the runs under them", () => {
    const cards = liveCards(sessions, bar, runs);
    expect(cards.map((c) => c.key)).toEqual(["claude/work/2", "claude/work/1", "claude/side/3"]);
    const one = cards.find((c) => c.key === "claude/work/1")!;
    expect(one).toMatchObject({ group: "Running", model: "Opus 5.5", contextPct: 85, where: "Hosted", subagents: { running: 1, total: 2 }, runs: { arena: 1 }, accountKey: "claude/work" });
  });
  it("puts the accounts in use first, busiest first; the rest after; a turned-off one not at all", () => {
    const cards = liveCards(sessions, bar, runs);
    const { inUse, rest } = liveAccounts(cards, [acc("side"), acc("free"), acc("work"), acc("off", { disabled: true })]);
    expect(inUse.map((x) => [x.a.name, x.sessions, x.working, x.needs])).toEqual([["work", 2, 1, 1], ["side", 1, 0, 0]]);
    expect(rest.map((a) => a.name)).toEqual(["free"]);
  });
  it("context warns past 80 %, alerts past 92 %", () => {
    expect([contextTone(null), contextTone(50), contextTone(85), contextTone(95)]).toEqual(["none", "ok", "warn", "alert"]);
  });
});

describe("the Live sessions page", () => {
  it("counts what works, shows every account and session, filters by state, and a card opens its session", () => {
    const onOpen = vi.fn();
    render(<LivePage sessions={sessions} bar={bar} runs={runs} accounts={[acc("work"), acc("side")]} nowMs={0} onOpen={onOpen} />);
    const head = within(screen.getByRole("banner"));
    expect(head.getByText("1 working")).toBeTruthy();
    expect(head.getByText("1 need you")).toBeTruthy();
    const region = screen.getByRole("region", { name: "Sessions" });
    const cards = () => [...region.querySelectorAll<HTMLElement>("[data-live-session]")];
    expect(cards()).toHaveLength(3);
    fireEvent.click(screen.getByRole("radio", { name: /^Needs you/ }));
    expect(cards().map((c) => c.dataset.liveSession)).toEqual(["claude/work/2"]);
    fireEvent.click(cards()[0]);
    expect(onOpen).toHaveBeenCalledWith("claude/work/2");
    expect(within(screen.getByRole("region", { name: "Accounts" })).getAllByRole("button")).toHaveLength(2);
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

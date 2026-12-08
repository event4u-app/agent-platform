import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NO_SESSION_WHY, V3Window, type V3Data } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { paneTab } from "./pane-tabs.test-helper.js";
import { AFTER_TURN_DOWN_WHY } from "./workbench.js";

afterEach(cleanup);

const READY: V3Data["health"] = { state: "ready" };
const allow = { id: "a", kind: "approval" as const, subject: "s1", who: "Bash · npm test", what: "wants your approval", verb: "Allow", since: new Date().toISOString(), version: "toolu_1" };

function mount(over: Partial<V3Data> = {}) {
  const act = vi.fn();
  render(<V3Window data={{ ...data(), ...over }} slots={slots} act={act} platform="mac" layout={{ load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() }} />);
  return act;
}
const sessionMenu = () => fireEvent.click(screen.getByLabelText("Session actions"));

describe("engine stopped: the session pane is stale; only what needs the background service waits", () => {
  it("the pane says it shows the last known state and drops its live look", () => {
    mount();
    expect(screen.getByText("Engine stopped — showing the last known state")).toBeTruthy();
    expect(screen.getByText("terminal body").closest("[data-stale]")).not.toBeNull();
  });

  it("with the engine up the pane is live", () => {
    mount({ health: READY });
    expect(screen.queryByText("Engine stopped — showing the last known state")).toBeNull();
    expect(screen.getByText("terminal body").closest("[data-stale]")).toBeNull();
  });

  // Decide opens the decision sheet; a switch now is a CLI rebind and needs no service.
  it("Decide in Needs you opens the decision sheet; there, After this turn waits for the service and says so", () => {
    mount();
    paneTab("Needs you");
    const decide = screen.getByRole("button", { name: "Decide" });
    expect(decide.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(decide);
    const sheet = screen.getByRole("dialog");
    const after = within(sheet).getByRole("radio", { name: /After this turn/ });
    expect(after.getAttribute("aria-disabled")).toBe("true");
    expect(after.textContent).toContain(AFTER_TURN_DOWN_WHY);
    // The sheet starts on what works: a switch now.
    expect(within(sheet).getByRole("radio", { name: /Switch now/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("with the engine up After this turn is offered and chosen first", () => {
    mount({ health: READY });
    paneTab("Needs you");
    fireEvent.click(screen.getByRole("button", { name: "Decide" }));
    const after = within(screen.getByRole("dialog")).getByRole("radio", { name: /After this turn/ });
    expect(after.getAttribute("aria-disabled")).toBeNull();
    expect(after.getAttribute("aria-checked")).toBe("true");
  });

  // An answer goes through the chat's inbox (`needs allow`), never through the engine (arena r3 07 #1).
  it("Allow acts, and its keys answer", () => {
    const act = mount({ needs: [allow] });
    paneTab("Needs you");
    const btn = screen.getByRole("button", { name: "Allow" });
    expect(btn.getAttribute("aria-disabled")).toBeNull();
    fireEvent.keyDown(window, { key: "j", metaKey: true });
    fireEvent.keyDown(window, { key: "y" });
    expect(act).toHaveBeenCalledWith(expect.objectContaining({ type: "need-answer", decision: "allow" }));
  });

  // Take over is `host adopt` and Hand off a brief plus a start: tmux and the CLI, no service.
  it("the session menu's moves stay usable: Hand off acts, Move opens the decision sheet", () => {
    const act = mount();
    sessionMenu();
    for (const name of ["Move to another account…", "Take over here…", "Hand off…"]) expect(screen.getByRole("menuitem", { name }).getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Hand off…" }));
    expect(act).toHaveBeenCalledWith({ type: "session-menu", key: "s1", item: "Hand off…" });
    sessionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Move to another account…" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("End… opens the End dialog", () => {
  const withKid = () => [{ ...data().sessions[0], children: [{ id: "k", label: "general-purpose", kind: "subagent", state: "working" as const, source: "hook" as const, worktree: "agent-a1" }] }];

  it("names what stops with the session and whether it is kept; End session ends it", () => {
    const act = mount({ health: READY, sessions: withKid(), library: [{ key: "s1", name: "Event store", summary: null, tags: [], color: "teal", project: null, branch: null, pr: null, lastMs: 0, pinned: true, archived: false, vault: { state: "saved", bytes: 1 }, transcript: true }] });
    sessionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "End…" }));
    expect(screen.getByRole("dialog", { name: /End “Event store”\?/ })).toBeTruthy();
    expect(screen.getByText("subagent general-purpose in .claude/worktrees/agent-a1")).toBeTruthy();
    expect(screen.getByText("Its transcript is kept in the vault.")).toBeTruthy();
    expect(act).not.toHaveBeenCalledWith(expect.objectContaining({ type: "session-menu", item: "End…" }));
    fireEvent.click(screen.getByRole("button", { name: "End session" }));
    expect(act).toHaveBeenCalledWith({ type: "end", key: "s1" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("in the main tab End offers no Just close the tab: that tab stays (owner, 2026-11-25)", () => {
    const act = mount({ health: READY });
    sessionMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "End…" }));
    expect(screen.queryByRole("button", { name: "Just close the tab" })).toBeNull();
    expect(act).not.toHaveBeenCalledWith(expect.objectContaining({ type: "end" }));
  });
});

describe("engine stopped: moves and sends go through the CLI, so their entry points still act (8.5)", () => {
  const sendNext = () => ({ text: "CI failing: lint", action: "Send to agent" });
  const summaryFacts = () => ({ next: sendNext(), pr: null, git: null, limit: null, more: { id: "s1", host: "Hosted by Agent Nexus", library: "Kept in the vault", children: "0 child sessions" } });
  const accountChip = () => screen.getAllByRole("button").find((b) => b.tagName === "BUTTON" && b.textContent?.startsWith("work"))!;

  it("the account chip opens the decision sheet", () => {
    mount();
    const chip = accountChip();
    expect(chip.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(chip);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("⌘⇧M opens the decision sheet", () => {
    mount();
    fireEvent.keyDown(window, { key: "m", metaKey: true, shiftKey: true });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("the limit hint's Move… opens the decision sheet", () => {
    mount();
    fireEvent.click(screen.getByRole("button", { name: "Move…" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("the Limits popover's Move its session… opens the decision sheet", () => {
    mount();
    fireEvent.click(within(screen.getByLabelText("Limits")).getByText("work"));
    const move = within(screen.getByRole("dialog", { name: "work limits" })).getByText("Move its session…");
    expect(move.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(move);
    expect(screen.queryByRole("dialog", { name: "work limits" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("the Limits popover's Move its session… is off with a reason when no session runs on the account", () => {
    const d = data();
    mount({ decision: (k) => ({ ...d.decision(k)!, sessions: [] }) });
    fireEvent.click(within(screen.getByLabelText("Limits")).getByText("work"));
    const move = within(screen.getByRole("dialog", { name: "work limits" })).getByText("Move its session…");
    expect(move.getAttribute("aria-disabled")).toBe("true");
    expect(move.getAttribute("title")).toBe(NO_SESSION_WHY);
    fireEvent.click(move);
    expect(screen.getByRole("dialog", { name: "work limits" })).toBeTruthy();
  });

  it("the blocker strip's Send to agent sends (continue types through tmux); Copy prompt still works", () => {
    const act = mount({ next: sendNext });
    const send = screen.getByRole("button", { name: "Send to agent" });
    expect(send.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(send);
    expect(act).toHaveBeenCalledWith({ type: "blocker", key: "s1" });
    cleanup();
    const act2 = mount({ next: () => ({ text: "CI failing: lint", action: "Copy prompt" }) });
    fireEvent.click(screen.getByRole("button", { name: "Copy prompt" }));
    expect(act2).toHaveBeenCalledWith({ type: "blocker", key: "s1" });
  });

  it("Summary's Send to agent sends", () => {
    const act = mount({ summary: summaryFacts });
    fireEvent.keyDown(window, { key: "i", metaKey: true });
    fireEvent.click(screen.getByRole("button", { name: "Send to agent" }));
    expect(act).toHaveBeenCalledWith({ type: "blocker", key: "s1" });
  });
});

describe("Move to another account needs the account's usage (7.6)", () => {
  it("without it the menu item says why and nothing opens, from the menu or ⌘⇧M", () => {
    mount({ health: READY, decision: () => null });
    sessionMenu();
    const item = screen.getByRole("menuitem", { name: "Move to another account…" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    expect(item.getAttribute("title")).toMatch(/usage/);
    fireEvent.click(item);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.keyDown(window, { key: "m", metaKey: true, shiftKey: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(accountChipTitle()).toMatch(/usage/);
  });
  const accountChipTitle = () => screen.getAllByRole("button").find((b) => b.tagName === "BUTTON" && b.textContent?.startsWith("work"))!.getAttribute("title");
});

describe("Open in › Bring its terminal to the front is offered only where focusing works (7.6)", () => {
  const own = (key: string) => () => ({ key, hosted: false, chatAvailable: true, view: "chat" as const, account: { name: "work", color: "teal" as const, fiveH: 10, protect: 98 }, model: "Opus", thinking: "high", contextPct: 10 });
  const sessions = (key: string) => [{ ...data().sessions[0], key }];
  const items = () => {
    fireEvent.click(screen.getByLabelText("Open in…"));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Terminal/ }));
    return screen.queryByText("Bring its terminal to the front");
  };

  it.each([
    ["the switch is off", "claude/work/a", false],
    ["a Codex session", "codex/work/c", true],
  ])("not when %s", (_, key, on) => {
    render(<V3Window data={{ ...data(), health: READY, sessions: sessions(key), bar: own(key), openIn: { ...data().openIn, focusTerminal: on } }} slots={slots} act={vi.fn()} platform="mac" layout={{ load: () => ({ tabs: [key], active: key }), save: vi.fn() }} />);
    expect(items()).toBeNull();
  });

  it("with the switch on, a Claude session in your terminal offers it", () => {
    render(<V3Window data={{ ...data(), health: READY, sessions: sessions("claude/work/a"), bar: own("claude/work/a") }} slots={slots} act={vi.fn()} platform="mac" layout={{ load: () => ({ tabs: ["claude/work/a"], active: "claude/work/a" }), save: vi.fn() }} />);
    expect(items()).not.toBeNull();
  });
});

describe("the tray's Start session opens the v3 New-session dialog (8.5)", () => {
  it("each request opens it once, as ⌘N does", () => {
    const props = { data: { ...data(), health: READY }, slots, act: vi.fn(), platform: "mac" as const, layout: { load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() } };
    const { rerender } = render(<V3Window {...props} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    rerender(<V3Window {...props} newSession={{ n: 1 }} />);
    expect(screen.getByRole("dialog", { name: /in ~\/code\/x/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    rerender(<V3Window {...props} newSession={{ n: 1 }} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("a tray verb goes to its item in the main window (7.6)", () => {
  it("the item is focused, with its keys; ↵ then acts as in the window", () => {
    const props = { data: { ...data(), health: READY }, slots, platform: "mac" as const, layout: { load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() } };
    const act = vi.fn();
    const { rerender } = render(<V3Window {...props} act={act} />);
    expect(screen.queryByText("↵ decide · L later")).toBeNull();
    rerender(<V3Window {...props} act={act} needFocus={{ id: "l", n: 1 }} />);
    expect(screen.getByText("↵ decide · L later")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

describe("the Compact hint is offered only where Compact works (7.6)", () => {
  const full = (hosted: boolean) => () => ({ key: "s1", hosted, chatAvailable: true, view: "terminal" as const, account: { name: "work", color: "teal" as const, fiveH: 10, protect: 98 }, model: "Opus", thinking: "high", contextPct: 70, contextTokens: 120_000, tool: "claude" });

  it("a session Agent Nexus does not host keeps the words (/compact) and gets no button", () => {
    mount({ health: READY, bar: full(false), menu: () => ["Rename…", "Pin"] });
    expect(screen.getByText(/\/compact keeps the gist/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Compact" })).toBeNull();
  });

  it("a hosted session gets the button, and it compacts", () => {
    const act = mount({ health: READY, bar: full(true), menu: () => ["Rename…", "Compact"] });
    fireEvent.click(screen.getByRole("button", { name: "Compact" }));
    expect(act).toHaveBeenCalledWith({ type: "session-menu", key: "s1", item: "Compact" });
  });

  it("the hint offers Clear context… beside Compact on a hosted Claude session (F4); its dialog's confirm is the terminal's confirmed clear", () => {
    const act = mount({ health: READY, bar: full(true), menu: () => ["Rename…", "Compact"] });
    fireEvent.click(screen.getByRole("button", { name: "Clear context…" }));
    expect(act).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog", { name: "Clear context" });
    expect(dialog.textContent).toMatch(/memory of this chat/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear context" }));
    expect(act).toHaveBeenCalledWith({ type: "context", key: "s1", kind: "clear" });
  });

  it("a session in the user's own terminal gets neither button, and its chip's actions are off with the reason", () => {
    mount({ health: READY, bar: full(false), menu: () => ["Rename…", "Pin"] });
    expect(screen.queryByRole("button", { name: "Clear context…" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /ctx 70%/ }));
    expect(screen.getByRole("menuitem", { name: "Clear context…" }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("menuitem", { name: "Compact" }).getAttribute("title")).toMatch(/your own terminal/);
  });
});

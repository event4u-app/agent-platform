import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NeedsZone, keysFor, nextFocus, type NeedItem } from "./needs.js";

afterEach(cleanup);
const item = (id: string, kind: NeedItem["kind"], over: Partial<NeedItem> = {}): NeedItem => ({ id, kind, subject: id, who: `who-${id}`, what: kind, verb: "Allow", since: "2026-11-02T10:00:00Z", version: "1", ...over });
/** An approval whose "always" has a reach (3.1): only such an item offers ⇧↵. */
const reached = { card: { reach: "project" } as NeedItem["card"] };

describe("Needs-you zone (spec §5.1)", () => {
  it("hidden when nothing waits", () => {
    const { container } = render(<NeedsZone items={[]} away={null} onVerb={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(container.textContent).toBe("");
  });

  it("at most three rows, the top one open with its detail, then 'N more'", () => {
    const items = [item("a", "approval", { detail: "npx vitest run src/v3" }), item("b", "question", { verb: "Reply" }), item("c", "limit", { verb: "Decide" }), item("d", "signin", { verb: "Sign in" }), item("e", "update", { verb: "Update" })];
    const more = vi.fn();
    render(<NeedsZone items={items} away={null} onVerb={vi.fn()} onMore={more} onAway={vi.fn()} />);
    expect(screen.getByText("npx vitest run src/v3")).toBeTruthy();
    expect(screen.queryByText("who-d")).toBeNull();
    fireEvent.click(screen.getByText("2 more ›"));
    expect(more).toHaveBeenCalledOnce();
    expect(screen.getByText("5")).toBeTruthy();
  });

  it("the verb button answers for its item; a focused item further down shows with its keys", () => {
    const onVerb = vi.fn();
    const items = [item("a", "approval"), item("b", "question", { verb: "Reply" }), item("c", "limit", { verb: "Decide" }), item("d", "ci", { verb: "Fix" })];
    render(<NeedsZone items={items} away={null} focusedId="d" onVerb={onVerb} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.getByText("↵ fix · L later")).toBeTruthy();
    fireEvent.click(screen.getByText("Fix"));
    expect(onVerb).toHaveBeenCalledWith(items[3]);
  });

  it("one row for a long absence, never several", () => {
    const onAway = vi.fn();
    render(<NeedsZone items={[]} away={{ finishedTurns: 3, stoppedOnError: 1, resolved: 0, mergedPrs: 2, ciBreaks: 0 }} onVerb={vi.fn()} onMore={vi.fn()} onAway={onAway} />);
    fireEvent.click(screen.getByText("While you were away · 6 updates ›"));
    expect(onAway).toHaveBeenCalledOnce();
  });

  it("keys per kind, and where AS cannot answer the keys say so (D-approve)", () => {
    expect(keysFor(item("a", "approval", reached))).toBe("↵ once · ⇧↵ always · ⌫ deny · L later");
    expect(keysFor(item("a", "question", { verb: "Reply" }))).toBe("↵ reply · Y yes · L later");
    expect(keysFor(item("a", "approval", { verb: "Focus terminal" }))).toBe("↵ focus terminal · L later");
  });

  it("a chat's approval lists Y once; 'always' only where it can be answered", () => {
    const chat = item("a", "approval", { verb: "Open chat", ...reached });
    expect(keysFor(chat)).toBe("↵ open chat · Y once · ⇧↵ always · ⌫ deny · L later");
    expect(keysFor(chat, false)).toBe("↵ open chat · Y once · ⌫ deny · L later");
    expect(keysFor(item("a", "approval"), false)).toBe("↵ once · ⌫ deny · L later");
    expect(keysFor(item("a", "approval", { verb: "Focus terminal" }), false)).toBe("↵ focus terminal · L later");
  });

  it("an approval without a reach offers no 'always', wherever it is answered (3.2)", () => {
    expect(keysFor(item("a", "approval"))).toBe("↵ once · ⌫ deny · L later");
    expect(keysFor(item("a", "approval", { verb: "Open chat" }))).toBe("↵ open chat · Y once · ⌫ deny · L later");
    expect(keysFor(item("a", "approval", { verb: "Open chat", card: { reach: null } as NeedItem["card"] }))).toBe("↵ open chat · Y once · ⌫ deny · L later");
    render(<NeedsZone items={[item("a", "approval", { verb: "Open chat" })]} away={null} focusedId="a" always={() => true} onVerb={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.getByText("↵ open chat · Y once · ⌫ deny · L later")).toBeTruthy();
  });

  it("a focused row shows the keys its 'always' predicate allows", () => {
    const items = [item("a", "approval", { verb: "Open chat" })];
    render(<NeedsZone items={items} away={null} focusedId="a" always={() => false} onVerb={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.getByText("↵ open chat · Y once · ⌫ deny · L later")).toBeTruthy();
  });

  it("⌘J walks the queue and wraps", () => {
    const items = [item("a", "approval"), item("b", "ci")];
    expect(nextFocus(items, null)).toBe("a");
    expect(nextFocus(items, "a")).toBe("b");
    expect(nextFocus(items, "b")).toBe("a");
    expect(nextFocus([], "a")).toBeNull();
  });
});

describe("an MCP proposal (road-to-one-session-behind-every-door 7.5)", () => {
  const ID = "0123456789abcdef";
  const start = item("p", "proposal", { subject: ID, who: "other-setup", what: "proposes to start a session in shop", verb: "Decide", detail: "Write the tests and more", origin: "mcp", client: "other-setup", proposal: { id: ID, kind: "start", cwd: "/repos/shop", account: "claude/work", text: "Write the tests\nand more" } });
  const message = item("m", "proposal", { subject: ID, who: "other-setup", what: "proposes a message", verb: "Decide", origin: "mcp", client: "other-setup", proposal: { id: ID, kind: "message", session: "claude/work/aaaa1111", text: "Run lint" } });

  it("shows what is proposed, from which MCP client, as someone else's words, with an icon", () => {
    const { container } = render(<NeedsZone full items={[start]} away={null} onVerb={vi.fn()} onDecide={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    const row = container.querySelector('[data-need="p"]')!;
    expect(row.querySelector("svg"), "an icon like every other kind").toBeTruthy();
    expect(screen.getByText("other-setup").getAttribute("title")).toBe("The client chose this name itself; it does not prove who it is");
    expect(screen.getByText("MCP client")).toBeTruthy();
    expect(screen.getByText("proposes to start a session")).toBeTruthy();
    expect(screen.getByText("/repos/shop")).toBeTruthy();
    expect(screen.getByText("claude/work")).toBeTruthy();
    const words = screen.getByRole("group", { name: "Written by other-setup, not by you" });
    expect(words.textContent).toContain("Write the tests\nand more");
    expect(row.textContent).not.toMatch(/always/i);
  });

  it("a message names its session; a start without an account says the default", () => {
    const def = { ...start, id: "d", proposal: { id: ID, kind: "start" as const, cwd: "/repos/shop", account: null, text: "go" } };
    render(<NeedsZone full items={[message, def]} away={null} onVerb={vi.fn()} onDecide={vi.fn()} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.getByText("proposes a message")).toBeTruthy();
    expect(screen.getByText("claude/work/aaaa1111")).toBeTruthy();
    expect(screen.getByText("Run lint")).toBeTruthy();
    expect(screen.getByText("default")).toBeTruthy();
  });

  it("Accept and Decline answer it; there is no third answer", () => {
    const onDecide = vi.fn();
    const onVerb = vi.fn();
    const { container } = render(<NeedsZone full items={[start]} away={null} onVerb={onVerb} onDecide={onDecide} onMore={vi.fn()} onAway={vi.fn()} />);
    expect([...container.querySelectorAll('[data-need="p"] button')].map((b) => b.textContent)).toEqual(["Accept", "Decline"]);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    fireEvent.click(screen.getByRole("button", { name: "Decline" }));
    expect(onDecide.mock.calls).toEqual([[start, "accept"], [start, "decline"]]);
    expect(onVerb).not.toHaveBeenCalled();
  });

  it("where it cannot be answered (the tray), one Decide button takes it to the window", () => {
    const onVerb = vi.fn();
    render(<NeedsZone tray items={[start]} away={null} onVerb={onVerb} onMore={vi.fn()} onAway={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Decide" }));
    expect(onVerb).toHaveBeenCalledWith(start);
  });

  it("focused, its keys do not claim ↵ answers it", () => {
    expect(keysFor(start)).toBe("Accept or decline with the buttons · L later");
  });
});

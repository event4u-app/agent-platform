import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { InboxPopover, Palette, PeekCard, Switcher, filterPalette, type PaletteEntry } from "./overlays.js";

afterEach(cleanup);
const NOW = Date.UTC(2026, 10, 2, 12);
const entries: PaletteEntry[] = [
  { id: "s1", group: "sessions", title: "Rebind ADR discussion", meta: "Library · kept", hint: "↵ Resume…", state: "idle", old: true },
  { id: "s2", group: "sessions", title: "Fix wedge on daemon restart", meta: "side · fix/wedge", state: "working" },
  { id: "b1", group: "branches", title: "#120 docs: ADR-003 rebind", meta: "merged" },
  { id: "c1", group: "commands", title: "Move session to another account…", meta: "opens the decision sheet", hint: "⌘⇧M" },
];

describe("⌘K palette (spec §7.1)", () => {
  it("filters on every word; '>' keeps commands only; 'Last week' hides older sessions", () => {
    expect(filterPalette(entries, "rebind", "all").map((e) => e.id)).toEqual(["s1", "b1"]);
    expect(filterPalette(entries, "> move", "all").map((e) => e.id)).toEqual(["c1"]);
    expect(filterPalette(entries, "", "week").map((e) => e.id)).toEqual(["s2", "b1", "c1"]);
  });

  it("grouped, the cursor row has the raise fill and its hint; ↓ and ↵ open, ⌘↵ in a new tab", () => {
    const onOpen = vi.fn();
    render(<Palette entries={entries} onOpen={onOpen} onClose={vi.fn()} />);
    expect(screen.getByRole("tab", { name: /^Sessions/ })).toBeTruthy();
    expect(screen.getAllByText("Sessions").length).toBe(2);
    expect(screen.getAllByText("Branches & PRs").length).toBe(2);
    const first = screen.getAllByRole("option")[0];
    expect(first.className).toContain("bg-ac-raise");
    expect(screen.getByText("↵ Resume…")).toBeTruthy();
    const input = screen.getByLabelText("Search");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(onOpen).toHaveBeenCalledWith(entries[1], true);
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.getByText("Nothing matches.")).toBeTruthy();
  });
});

describe("⌘K palette secondary action (road-to-the-workbench-second-pass 4.1)", () => {
  const rows: PaletteEntry[] = [
    { id: "k", group: "sessions", title: "Kept chat", secondary: "resume" },
    { id: "cmd:end", group: "commands", title: "End Billing…" },
  ];
  it("⌘↵ on a resume row asks for the resume; the row and footer say so", () => {
    const onOpen = vi.fn();
    render(<Palette entries={rows} onOpen={onOpen} onClose={vi.fn()} />);
    expect(screen.getByText("⌘↵ Resume…")).toBeTruthy();
    expect(screen.getByText("resume…")).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("Search"), { key: "Enter", metaKey: true });
    expect(onOpen).toHaveBeenCalledWith(rows[0], false, "resume");
  });
  it("an action command has no ⌘↵ hint and ⌘↵ does what ↵ does", () => {
    const onOpen = vi.fn();
    render(<Palette entries={rows} onOpen={onOpen} onClose={vi.fn()} platform="other" />);
    const input = screen.getByLabelText("Search");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.queryByText("Ctrl+↵")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter", ctrlKey: true });
    expect(onOpen).toHaveBeenCalledWith(rows[1], false);
  });
});

/** A full owner card whose "always" reaches the session (3.1): only such an approval offers ⇧↵. */
const SESSION_CARD = { tool: "Bash", summary: "ls", verbs: ["read"], class: "A" as const, target: { class: "local" as const, source: "none" }, loss: null, lossState: "none" as const, undoable: "yes" as const, quote: null, doubt: [], reach: "session" as const, shadow: "allow" };

describe("⌃Tab switcher, peek card, inbox (spec §7.2–§7.4)", () => {
  it("the current pick has the Marker; a waiting session says so", () => {
    render(
      <Switcher
        pick={1}
        onClose={vi.fn()}
        recent={[
          { key: "a", title: "Theme system", state: "needs-you", account: "work", color: "teal", branch: "feat/themes", needsYou: true },
          { key: "b", title: "Event store", state: "working", account: "work", color: "teal", branch: "feat/store", needsYou: false },
        ]}
      />,
    );
    const rows = screen.getAllByText(/Theme system|Event store/).map((t) => t.closest("[class*='h-11']")!);
    expect(rows[1].getAttribute("aria-current")).toBe("true");
    expect(rows[1].querySelector(".border-l-ac-brand")).toBeTruthy();
    expect(screen.getByText("needs you")).toBeTruthy();
  });

  it("the peek card holds what left the row", () => {
    render(<PeekCard nowMs={NOW} f={{ title: "Event store", lastActiveMs: NOW - 5 * 60_000, tool: "Claude", account: "work", color: "teal", model: "Opus 5.5", thinking: "high", branch: "feat/store", pr: { number: 142, state: "open" }, children: 2, lastLine: "41 passed" }} />);
    expect(screen.getByText("5m ago")).toBeTruthy();
    expect(screen.getByText(/Claude · work · Opus 5.5 · high/)).toBeTruthy();
    expect(screen.getByText(/#142 open/)).toBeTruthy();
    expect(screen.getByText("41 passed")).toBeTruthy();
  });

  it("the inbox: the full queue with the first focused, 'All later', and today's history", () => {
    const onAllLater = vi.fn();
    render(
      <InboxPopover
        nowMs={NOW}
        focusedId={null}
        onVerb={vi.fn()}
        onAllLater={onAllLater}
        always={(n) => n.subject === "s"}
        items={[{ id: "1", kind: "approval", subject: "s", who: "Theme system", what: "wants to run", verb: "Allow", since: "", version: "1", card: SESSION_CARD }]}
        history={[{ id: "h", who: "Checkout flow", what: "asked you", doneAt: new Date(NOW - 20 * 60_000).toISOString() }]}
      />,
    );
    expect(screen.getByText("↵ once · ⇧↵ always · ⌫ deny · L later")).toBeTruthy();
    expect(screen.getByText("Earlier today")).toBeTruthy();
    expect(screen.getByText("20m ago")).toBeTruthy();
    fireEvent.click(screen.getByText("All later"));
    expect(onAllLater).toHaveBeenCalledOnce();
  });

  it("the inbox answers an MCP proposal in its row: Accept or Decline (7.5)", () => {
    const onDecide = vi.fn();
    const p = { id: "p", kind: "proposal" as const, subject: "0123456789abcdef", who: "other-setup", what: "proposes a message", verb: "Decide", since: "", version: "0123456789abcdef", origin: "mcp" as const, client: "other-setup", proposal: { id: "0123456789abcdef", kind: "message" as const, session: "claude/work/s1", text: "Run lint" } };
    render(<InboxPopover nowMs={NOW} focusedId={null} onVerb={vi.fn()} onDecide={onDecide} onAllLater={vi.fn()} items={[p]} history={[]} />);
    fireEvent.click(screen.getByRole("button", { name: "Accept" }));
    expect(onDecide).toHaveBeenCalledWith(p, "accept");
  });

  it("the inbox offers ⇧↵ always only for a chat this window runs", () => {
    const item = (id: string, subject: string) => ({ id, kind: "approval" as const, subject, who: id, what: "wants to run", verb: "Allow", since: "", version: id, card: SESSION_CARD });
    const { rerender } = render(<InboxPopover nowMs={NOW} focusedId="b" onVerb={vi.fn()} onAllLater={vi.fn()} always={(n) => n.subject === "here"} items={[item("a", "here"), item("b", "elsewhere")]} history={[]} />);
    expect(screen.getByText("↵ once · ⌫ deny · L later")).toBeTruthy();
    expect(screen.queryByText(/⇧↵ always/)).toBeNull();
    rerender(<InboxPopover nowMs={NOW} focusedId="a" onVerb={vi.fn()} onAllLater={vi.fn()} always={(n) => n.subject === "here"} items={[item("a", "here"), item("b", "elsewhere")]} history={[]} />);
    expect(screen.getByText("↵ once · ⇧↵ always · ⌫ deny · L later")).toBeTruthy();
    rerender(<InboxPopover nowMs={NOW} focusedId="a" onVerb={vi.fn()} onAllLater={vi.fn()} items={[item("a", "here")]} history={[]} />);
    expect(screen.queryByText(/⇧↵ always/)).toBeNull();
  });
});

describe("⌘K palette tabs, as in PhpStorm's Search Everywhere (owner, 2026-11-25)", () => {
  it("All, or one kind: a tab narrows the list; Tab and ⇧Tab step through them", async () => {
    const { Palette } = await import("./overlays.js");
    const entries = [
      { id: "s", group: "sessions" as const, title: "Event store" },
      { id: "b", group: "branches" as const, title: "feat/store" },
      { id: "c", group: "commands" as const, title: "New session" },
    ];
    render(<Palette entries={entries} onOpen={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("tab", { name: /^All/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getAllByRole("option")).toHaveLength(3);
    fireEvent.click(screen.getByRole("tab", { name: /^Commands/ }));
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["New session"]);
    const box = screen.getByLabelText("Search");
    fireEvent.keyDown(box, { key: "Tab" });
    expect(screen.getByRole("tab", { name: /^All/ }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(box, { key: "Tab", shiftKey: true });
    expect(screen.getByRole("tab", { name: /^Commands/ }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("a screenshot ask in today's history (review L10)", () => {
  afterEach(() => setLangForTests("en"));
  it("reads in the window's language, not the CLI's English; other kinds stay as the CLI wrote them", () => {
    setLangForTests("de");
    render(
      <InboxPopover
        nowMs={NOW}
        focusedId={null}
        onVerb={vi.fn()}
        onAllLater={vi.fn()}
        items={[]}
        history={[
          { id: "s", kind: "shot", who: "Fix the login", what: "asks you for a screenshot", doneAt: new Date(NOW - 5 * 60_000).toISOString() },
          { id: "c", who: "Checkout flow", what: "asked you", doneAt: new Date(NOW - 20 * 60_000).toISOString() },
        ]}
      />,
    );
    expect(screen.getByText("Fix the login hat dich um einen Screenshot gebeten")).toBeTruthy();
    expect(screen.queryByText(/asks you for a screenshot/)).toBeNull();
    expect(screen.getByText("Checkout flow asked you")).toBeTruthy();
  });
});

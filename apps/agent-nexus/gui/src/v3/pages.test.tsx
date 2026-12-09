import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { AccountsPage, AllSessionsPage, LibraryPage, byProject, filterSessions, inListOrder, nextDeadline, type LibraryRow, type PageAccount, type TableSession } from "./pages.js";

afterEach(cleanup);
const NOW = Date.UTC(2026, 10, 2, 12);
const acct = (over: Partial<PageAccount>): PageAccount => ({ key: "claude/work", tool: "claude", name: "work", color: "teal", protect: 98, next: false, signIn: false, checkedMs: NOW - 30_000, windows: [{ label: "5h", used: 39, resetsAtMs: null, pace: null }], email: "me@example.com", label: null, isDefault: true, running: 2, ...over });
const actions = () => ({ add: vi.fn(), refresh: vi.fn(), start: vi.fn(), signIn: vi.fn(), terminal: vi.fn(), more: vi.fn() });
const sess = (key: string, over: Partial<TableSession> = {}): TableSession => ({ key, title: `session ${key}`, state: "idle", live: true, tool: "claude", account: { name: "work", color: "teal" }, branch: "main", pr: null, model: "Opus", thinking: "high", contextPct: 40, lastActiveMs: NOW - 60_000, ...over });
const lib = (key: string, over: Partial<LibraryRow> = {}): LibraryRow => ({ key, name: `entry ${key}`, summary: null, tags: [], color: "teal", project: "agent-switch", branch: "main", pr: null, lastMs: NOW - 3_600_000, pinned: false, archived: false, vault: { state: "none", cleanupInDays: 20 }, transcript: true, ...over });

describe("Accounts page (spec §10.1)", () => {
  it("grouped per tool with the plain-command account; Use, Sign in, and the 2.11 views", () => {
    const on = actions();
    const onView = vi.fn();
    const { rerender } = render(<AccountsPage nowMs={NOW} nextRefreshMs={5 * 60_000} view="accounts" onView={onView} history={<p>history view</p>} pools={null} poolCount={4} on={on} accounts={[acct({}), acct({ key: "claude/side", name: "side", isDefault: false, running: 0 }), acct({ key: "codex/x", tool: "codex", name: "x", signIn: true, windows: [] })]} />);
    expect(screen.getByText("Claude")).toBeTruthy();
    expect(screen.getByText("Codex")).toBeTruthy();
    expect(screen.getByText("No usage before the first sign-in")).toBeTruthy();
    expect(screen.getAllByText("checked just now")).toHaveLength(2);
    // No "Use" (owner, 2026-11-26): every usable account starts a session on it, the default one too.
    expect(screen.queryByText("Use")).toBeNull();
    const starts = screen.getAllByRole("button", { name: /^New session on / });
    expect(starts.map((b) => b.getAttribute("aria-label"))).toEqual(["New session on work", "New session on side"]);
    fireEvent.click(starts[1]);
    expect(on.start).toHaveBeenCalledWith("claude/side");
    fireEvent.click(screen.getByText("Sign in"));
    expect(on.signIn).toHaveBeenCalledWith("codex/x");
    fireEvent.click(screen.getByRole("radio", { name: "Usage history" }));
    expect(onView).toHaveBeenCalledWith("history");
    rerender(<AccountsPage nowMs={NOW} nextRefreshMs={null} view="history" onView={onView} history={<p>history view</p>} pools={null} poolCount={4} on={on} accounts={[acct({})]} />);
    expect(screen.getByText("history view")).toBeTruthy();
  });
});

describe("Accounts page › what each row claims", () => {
  const page = (accounts: PageAccount[]) => render(<AccountsPage nowMs={NOW} nextRefreshMs={null} view="accounts" onView={vi.fn()} history={null} pools={null} poolCount={0} on={actions()} accounts={accounts} />);
  const row = (name: string) => screen.getByText(name, { selector: "span.font-medium" }).closest("div.grid") as HTMLElement;

  it("the plain-start line names where a plain start lands; next is only marked when it differs from Default", () => {
    page([acct({}), acct({ key: "claude/side", name: "side", isDefault: false, next: true })]);
    expect(screen.getByText(/starts on/).parentElement!.textContent).toMatch(/starts on\s*side$/);
    expect(row("side").textContent).toContain("next");
    cleanup();
    page([acct({ next: true })]);
    expect(row("work").textContent).not.toContain("next");
  });

  it("Protect says Off for an account whose protection is off", () => {
    page([acct({ protectOn: false }), acct({ key: "claude/side", name: "side", isDefault: false })]);
    expect(row("work").textContent).toContain("Off");
    expect(row("work").textContent).not.toContain("98%");
    expect(row("side").textContent).toContain("98%");
  });

  it("an Antigravity account has its own section; a disabled account says so and offers no New session", () => {
    page([acct({}), acct({ key: "claude/old", name: "old", isDefault: false, disabled: true }), acct({ key: "antigravity:mx", tool: "antigravity", name: "mx", isDefault: false, disabled: true, windows: [] })]);
    expect(screen.getByText("Antigravity")).toBeTruthy();
    expect(row("mx")).toBeTruthy();
    expect(row("old").textContent).toContain("Disabled");
    expect(screen.queryByRole("button", { name: "New session on old" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New session on mx" })).toBeNull();
  });

  it("a stale reading of a signed-out account asks for a sign-in instead of promising a refresh", () => {
    page([acct({ signIn: true, checkedMs: NOW - 7 * 3_600_000 })]);
    expect(screen.getByText(/sign in to update/)).toBeTruthy();
    expect(screen.queryByText(/refreshing/)).toBeNull();
  });

  it("an account at its protect line reads At limit, one in the warn band Near limit", () => {
    page([acct({ windows: [{ label: "week", used: 100, resetsAtMs: null, pace: null }] }), acct({ key: "claude/side", name: "side", isDefault: false, windows: [{ label: "5h", used: 90, resetsAtMs: null, pace: null }] })]);
    expect(row("work").textContent).toContain("At limit");
    expect(row("work").textContent).not.toContain("Near limit");
    expect(row("side").textContent).toContain("Near limit");
  });
});

describe("Accounts page › copy e-mail", () => {
  const page = () => render(<AccountsPage nowMs={NOW} nextRefreshMs={null} view="accounts" onView={vi.fn()} history={null} pools={null} poolCount={0} on={actions()} accounts={[acct({})]} />);
  const clip = (writeText: (t: string) => Promise<void>) => Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

  it("copies the address and says so", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clip(writeText);
    page();
    fireEvent.click(screen.getByRole("button", { name: "Copy me@example.com" }));
    expect(writeText).toHaveBeenCalledWith("me@example.com");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("a refused clipboard is caught, never an unhandled rejection", async () => {
    const unhandled = vi.fn();
    // The GUI tsconfig carries no Node types; vitest still runs under Node.
    const process = (globalThis as unknown as { process: { on(e: string, f: () => void): void; off(e: string, f: () => void): void } }).process;
    process.on("unhandledRejection", unhandled);
    clip(() => Promise.reject(new Error("Write permission denied.")));
    page();
    fireEvent.click(screen.getByRole("button", { name: "Copy me@example.com" }));
    await new Promise((r) => setTimeout(r, 20));
    process.off("unhandledRejection", unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });
});

describe("Accounts page in German", () => {
  afterEach(() => setLangForTests("en"));
  it("a row's running count, routines, usage fallback and stale check age are German, never mixed", () => {
    setLangForTests("de");
    render(<AccountsPage nowMs={NOW} nextRefreshMs={null} view="accounts" onView={vi.fn()} history={null} pools={null} poolCount={0} on={actions()} accounts={[acct({ running: 1, routines: { used: 1, limit: 5 }, checkedMs: NOW - 4 * 3_600_000 }), acct({ key: "claude/side", name: "side", isDefault: false, running: 0, windows: [] }), acct({ key: "antigravity/a", tool: "antigravity", name: "a", isDefault: false, running: 0, windows: [] })]} />);
    expect(screen.getByText("1 läuft")).toBeTruthy();
    expect(screen.getAllByText("wartet").length).toBeGreaterThan(0);
    expect(screen.getByText("Routinen heute 1/5")).toBeTruthy();
    expect(screen.getByText("Keine Nutzung vor der ersten Anmeldung")).toBeTruthy();
    expect(screen.getByText("Für Antigravity wird die Nutzung nicht gelesen")).toBeTruthy();
    expect(screen.getByText(/^vor 4h.* geprüft · veraltet, (wird aktualisiert|zum Aktualisieren anmelden)$/)).toBeTruthy();
    expect(screen.queryByText(/running|Routines|stale|idle/)).toBeNull();
  });
});

describe("Accounts page › routines", () => {
  const page = (a: PageAccount) => render(<AccountsPage nowMs={NOW} nextRefreshMs={null} view="accounts" onView={vi.fn()} history={null} pools={null} poolCount={0} on={actions()} accounts={[a]} />);

  it("shows the routines the readout carries, used of limit, a used count of 0 included", () => {
    page(acct({ routines: { used: 3, limit: 15 } }));
    expect(screen.getByText("Routines 3/15 today")).toBeTruthy();
    cleanup();
    page(acct({ routines: { used: 0, limit: 5 } }));
    expect(screen.getByText("Routines 0/5 today")).toBeTruthy();
  });

  it("a readout without routines draws no row, never a zero", () => {
    page(acct({ routines: null }));
    expect(screen.queryByText(/Routines/)).toBeNull();
    cleanup();
    page(acct({}));
    expect(screen.queryByText(/Routines/)).toBeNull();
  });
});

describe("All sessions page (spec §10.2)", () => {
  it("filters by words, state and tool; selecting shows the labelled batch bar", () => {
    const rows = [sess("a", { title: "Event store", branch: "feat/store" }), sess("b", { live: false }), sess("c", { tool: "codex" })];
    expect(filterSessions(rows, "store", "all", "any").map((r) => r.key)).toEqual(["a"]);
    expect(filterSessions(rows, "", "done", "any").map((r) => r.key)).toEqual(["b"]);
    expect(filterSessions(rows, "", "all", "codex").map((r) => r.key)).toEqual(["c"]);
    expect(filterSessions(rows, "", "all", new Set(["codex"] as const)).map((r) => r.key)).toEqual(["c"]);
    expect(filterSessions(rows, "", "all", new Set()).length, "nothing ticked = every tool").toBe(3);
    // Ended sessions split like the sidebar (owner, 2026-11-27): within 7 days is Last 7 days, before is Older.
    const old = sess("o", { live: false, lastActiveMs: NOW - 7 * 86_400_000 - 60_000 });
    expect(filterSessions([...rows, old], "", "week", "any", NOW).map((r) => r.key)).toEqual(["b"]);
    expect(filterSessions([...rows, old], "", "older", "any", NOW).map((r) => r.key)).toEqual(["o"]);
    const onOpen = vi.fn();
    const batch = vi.fn(() => ({ onClear: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onClean: vi.fn(), onEnd: vi.fn() }));
    render(<AllSessionsPage sessions={rows} nowMs={NOW} onOpen={onOpen} batch={batch} />);
    // Status tabs with counts; a tab with nothing behind it is hidden (proposal E).
    // Status, tool and time are dropdowns (owner, 2026-11-24); only List | Projects stays a switch.
    expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["List", "Projects"]);
    expect(screen.getByRole("button", { name: "Status: All 3" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Active: Any time" })).toBeTruthy();
    // Tools: a multi-select dropdown (owner, 2026-11-24); nothing ticked reads "All tools".
    expect(screen.getByRole("button", { name: "Tool: All tools" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Select Event store"));
    expect(onOpen).not.toHaveBeenCalled();
    expect(batch).toHaveBeenLastCalledWith(["a"]);
    fireEvent.click(screen.getByText("Event store"));
    expect(onOpen).toHaveBeenCalledWith("a");
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "zzz" } });
    expect(screen.getByText("No session matches.")).toBeTruthy();
  });
});


describe("Library resume of a vault-only entry", () => {
  it("says it restores from the vault first and passes that on", () => {
    const resume = vi.fn();
    render(<LibraryPage rows={[lib("v", { transcript: false, vault: { state: "saved", bytes: 10 } }), lib("t")]} vaultBytes={0} autoKeep={false} nowMs={NOW} on={{ autoKeep: vi.fn(), pin: vi.fn(), resume, archive: vi.fn() }} />);
    const [restore, plain] = screen.getAllByRole("button", { name: /Resume…/ });
    expect(restore.getAttribute("title")).toBe("Its transcript is gone: restores it from the vault, then resumes");
    fireEvent.click(restore);
    expect(resume).toHaveBeenLastCalledWith("v", true);
    expect(plain.getAttribute("title")).toBeNull();
    fireEvent.click(plain);
    expect(resume).toHaveBeenLastCalledWith("t", false);
  });
});

describe("All sessions batch bar ends the page's selection", () => {
  it("Clear (X or Esc), Pin and Archive untick every row and hide the bar; the window's action still runs", () => {
    const acts = { onClear: vi.fn(), onPin: vi.fn(), onArchive: vi.fn(), onClean: vi.fn(), onEnd: vi.fn() };
    render(<AllSessionsPage sessions={[sess("a"), sess("b")]} nowMs={NOW} onOpen={vi.fn()} batch={() => acts} />);
    const pick = () => (fireEvent.click(screen.getByLabelText("Select session a")), fireEvent.click(screen.getByLabelText("Select session b")));
    const ticked = () => screen.getAllByRole("checkbox").filter((c) => (c as HTMLInputElement).checked || c.getAttribute("aria-checked") === "true").length;
    pick();
    expect(ticked()).toBe(2);
    fireEvent.click(screen.getByRole("button", { name: /Clear selection/ }));
    expect(acts.onClear).toHaveBeenCalled();
    expect(ticked()).toBe(0);
    expect(screen.queryByRole("button", { name: /Clear selection/ })).toBeNull();
    pick();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(ticked()).toBe(0);
    pick();
    fireEvent.click(screen.getByRole("button", { name: "Pin" }));
    expect(acts.onPin).toHaveBeenCalled();
    expect(ticked()).toBe(0);
    pick();
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(acts.onArchive).toHaveBeenCalled();
    expect(ticked()).toBe(0);
  });
});

describe("All sessions follows the sidebar's order (8.6)", () => {
  it("rows in the sidebar's order first, then the rest newest first", () => {
    const rows = [sess("a", { lastActiveMs: NOW - 1_000 }), sess("b"), sess("done-old", { live: false, lastActiveMs: NOW - 9_000_000 }), sess("done-new", { live: false, lastActiveMs: NOW - 5_000 }), sess("c")];
    expect(inListOrder(rows, ["c", "b", "a"]).map((r) => r.key)).toEqual(["c", "b", "a", "done-new", "done-old"]);
  });

  it("the page lists the rows in the order it is given", () => {
    const rows = [sess("a", { title: "Newest" }), sess("b", { title: "Needs you" })];
    render(<AllSessionsPage sessions={rows} order={["b", "a"]} nowMs={NOW} onOpen={vi.fn()} batch={() => ({}) as never} />);
    const titles = screen.getAllByText(/Newest|Needs you/).map((e) => e.textContent);
    expect(titles).toEqual(["Needs you", "Newest"]);
  });
});

describe("Library page (spec §10.3)", () => {
  it("the deadline banner names the soonest unkept entry; Keep it pins it", () => {
    const rows = [lib("a", { vault: { state: "none", cleanupInDays: 5 } }), lib("b", { name: "Release notes", vault: { state: "none", cleanupInDays: 3 } }), lib("c", { pinned: true, vault: { state: "saved", bytes: 2_097_152 } })];
    expect(nextDeadline(rows)?.key).toBe("b");
    const on = { autoKeep: vi.fn(), pin: vi.fn(), resume: vi.fn(), archive: vi.fn() };
    render(<LibraryPage rows={rows} vaultBytes={12_163_481} autoKeep nowMs={NOW} on={on} />);
    expect(screen.getByText("“Release notes” will be deleted by Claude in 3 days.")).toBeTruthy();
    fireEvent.click(screen.getByText("Keep it"));
    expect(on.pin).toHaveBeenCalledWith("b", true);
    expect(screen.getByText("vault 11.6 MB")).toBeTruthy();
    expect(screen.getByText(/kept · 2.0 MB/)).toBeTruthy();
  });

  it("a gone transcript cannot resume; All shows archived rows with their chip (G1); Pinned and Archived views; archive toggles", () => {
    const on = { autoKeep: vi.fn(), pin: vi.fn(), resume: vi.fn(), archive: vi.fn() };
    const rows = [lib("a", { name: "Gone", pinned: true, transcript: false, vault: { state: "unavailable" } }), lib("b", { name: "Old", archived: true })];
    render(<LibraryPage rows={rows} vaultBytes={0} autoKeep={false} nowMs={NOW} on={on} />);
    expect(screen.getByText("can't resume")).toBeTruthy();
    // As on the boards: All is everything, an archived row carries its chip.
    expect(screen.getByText("Old")).toBeTruthy();
    expect(screen.getByText("archived")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "Pinned 1" }));
    expect(screen.queryByText("Old")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Archived 1" }));
    expect(screen.getByText("Old")).toBeTruthy();
    expect(screen.queryByText("Gone")).toBeNull();
    fireEvent.click(screen.getByLabelText("Restore"));
    expect(on.archive).toHaveBeenCalledWith("b", false);
  });

  // A fresh vault is the common case. A header row in its own box with a
  // footnote under it read as a broken table; the message sits in the table.
  it("an empty library says how sessions get there, inside the table", () => {
    const on = { autoKeep: vi.fn(), pin: vi.fn(), resume: vi.fn(), archive: vi.fn() };
    const { rerender } = render(<LibraryPage rows={[]} vaultBytes={0} autoKeep nowMs={NOW} on={on} />);
    const empty = screen.getByRole("status");
    expect(empty.textContent).toMatch(/pin a session/i);
    expect(empty.textContent).toMatch(/merged sessions/i);
    expect(empty.closest(".rounded-\\[10px\\]")).not.toBeNull();
    rerender(<LibraryPage rows={[lib("a", { name: "Kept" })]} vaultBytes={0} autoKeep nowMs={NOW} on={on} />);
    fireEvent.change(screen.getByPlaceholderText(/Name, summary/), { target: { value: "zzz" } });
    expect(screen.getByRole("status").textContent).toBe("No entry matches “zzz”.");
  });
});

describe("All sessions › Projects", () => {
  it("groups by project, most recently active first, no project last; List is the default", () => {
    const rows = [
      sess("a", { title: "A", project: "agent-switch", lastActiveMs: NOW - 9_000 }),
      sess("b", { title: "B", project: null, lastActiveMs: NOW }),
      sess("c", { title: "C", project: "web", lastActiveMs: NOW - 1_000 }),
      sess("d", { title: "D", project: "agent-switch", lastActiveMs: NOW - 2_000 }),
    ];
    expect(byProject(rows).map((g) => [g.project, g.rows.map((r) => r.key)])).toEqual([
      ["web", ["c"]],
      ["agent-switch", ["a", "d"]],
      [null, ["b"]],
    ]);
    // List or Projects is the page's own switch (owner, 2026-11-24); it starts from the sidebar's grouping.
    render(<AllSessionsPage sessions={rows} nowMs={NOW} onOpen={vi.fn()} batch={() => ({}) as never} />);
    expect(screen.queryByText("No project")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Projects" }));
    expect(screen.getByText("agent-switch")).toBeTruthy();
    cleanup();
    render(<AllSessionsPage sessions={rows} group="project" nowMs={NOW} onOpen={vi.fn()} batch={() => ({}) as never} />);
    expect(screen.getByText("No project")).toBeTruthy();
  });

  it("says each switch between List and Projects, so the window can keep it (owner, 2026-11-24)", () => {
    const onGroup = vi.fn();
    render(<AllSessionsPage sessions={[sess("a")]} nowMs={NOW} onOpen={vi.fn()} batch={() => ({}) as never} onGroup={onGroup} />);
    fireEvent.click(screen.getByRole("radio", { name: "Projects" }));
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(onGroup.mock.calls).toEqual([["project"], ["none"]]);
  });
});

describe("All sessions, fewer columns (proposal E)", () => {
  it("Needs you counts waiting and CI-failing sessions; one tool hides the tool filter", () => {
    const rows = [sess("a", { state: "needs-you" }), sess("b", { pr: { number: 1, ci: "FAILURE" } }), sess("c", { state: "working" }), sess("d")];
    expect(filterSessions(rows, "", "needs", "any").map((r) => r.key)).toEqual(["a", "b"]);
    const { unmount } = render(<AllSessionsPage sessions={rows} nowMs={NOW} onOpen={vi.fn()} batch={() => ({}) as never} />);
    expect(screen.getByRole("button", { name: "Status: All 4" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Tool:/ }), "one tool: no tool filter").toBeNull();
    unmount();
    render(<AllSessionsPage sessions={rows} nowMs={NOW} status="needs" onOpen={vi.fn()} batch={() => ({}) as never} />);
    expect(screen.getAllByLabelText(/^Select /)).toHaveLength(2);
  });

  it("a value every row shares is said once above the table, not in every row; the tool is named only where it is not Claude", () => {
    const same = [sess("a", { model: "Opus 5.5", thinking: "High" }), sess("b", { model: "Opus 5.5", thinking: "High" })];
    const { rerender } = render(<AllSessionsPage sessions={same} nowMs={NOW} onOpen={vi.fn()} batch={() => ({}) as never} />);
    expect(screen.getByText(/^Every session here runs on .+ · Opus 5.5 · High\.$/)).toBeTruthy();
    expect(screen.queryByText("Account")).toBeNull();
    expect(screen.queryByText("Model")).toBeNull();
    rerender(<AllSessionsPage sessions={[...same, sess("c", { tool: "codex", model: "default", thinking: "medium" })]} nowMs={NOW} onOpen={vi.fn()} batch={() => ({}) as never} />);
    expect(screen.getByText("Account")).toBeTruthy();
    expect(screen.getAllByText(/ · Codex$/)).toHaveLength(1);
  });
});

describe("All sessions opens on the tab the sidebar asked for (owner, 2026-11-24)", () => {
  it("Older opens on Older and lists only what ended over a week ago", () => {
    const rows = [sess("t", { live: false, title: "Today one", lastActiveMs: NOW - 6 * 86_400_000 }), sess("o", { live: false, title: "Old one", lastActiveMs: NOW - 8 * 86_400_000 })];
    render(<AllSessionsPage sessions={rows} nowMs={NOW} status="older" onOpen={vi.fn()} batch={() => ({}) as never} />);
    expect(screen.getByRole("button", { name: "Status: Older" })).toBeTruthy();
    expect(screen.getByText("Old one")).toBeTruthy();
    expect(screen.queryByText("Today one")).toBeNull();
  });
});

describe("All sessions by time (owner, 2026-11-24)", () => {
  it("a day range from the calendar keeps only sessions active inside it; a time narrows it; Any time clears it", () => {
    const day = (d: number, h: number) => new Date(2026, 10, d, h).getTime();
    const now = day(24, 15);
    const rows = [sess("a", { title: "Early", lastActiveMs: day(20, 9) }), sess("b", { title: "Late", lastActiveMs: day(24, 14) }), sess("c", { title: "Morning", lastActiveMs: day(21, 7) })];
    render(<AllSessionsPage sessions={rows} nowMs={now} onOpen={vi.fn()} batch={() => ({}) as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Active: Any time" }));
    const cell = (label: RegExp) => screen.getByRole("gridcell", { name: label });
    fireEvent.click(cell(/^Friday,? 20 November/));
    fireEvent.click(cell(/^Saturday,? 21 November/));
    expect(screen.getByText("Early")).toBeTruthy();
    expect(screen.getByText("Morning")).toBeTruthy();
    expect(screen.queryByText("Late")).toBeNull();
    // The end time narrows the last day: 06:30 leaves the 07:00 session out.
    const to = screen.getByLabelText("To time");
    fireEvent.change(to, { target: { value: "06:30" } });
    fireEvent.blur(to);
    expect(screen.queryByText("Morning")).toBeNull();
    expect(screen.getByText("Early")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Any time" }));
    expect(screen.getByText("Late")).toBeTruthy();
  });
  it("days after today cannot be picked", () => {
    const now = new Date(2026, 10, 24, 15).getTime();
    render(<AllSessionsPage sessions={[sess("a")]} nowMs={now} onOpen={vi.fn()} batch={() => ({}) as never} />);
    fireEvent.click(screen.getByRole("button", { name: "Active: Any time" }));
    expect((screen.getByRole("gridcell", { name: /^Wednesday,? 25 November/ }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the Accounts page before any account is read (skeleton)", () => {
  it("shows placeholder cards while loading with no data, none once read", () => {
    const on = actions();
    const props = { nowMs: NOW, nextRefreshMs: null, view: "accounts" as const, onView: vi.fn(), history: null, pools: null, poolCount: 0, on };
    const { rerender } = render(<AccountsPage {...props} accounts={[]} loading />);
    expect(screen.getByRole("status", { name: "Loading accounts" })).toBeTruthy();
    rerender(<AccountsPage {...props} accounts={[]} />);
    expect(screen.queryByRole("status", { name: "Loading accounts" })).toBeNull();
  });
});

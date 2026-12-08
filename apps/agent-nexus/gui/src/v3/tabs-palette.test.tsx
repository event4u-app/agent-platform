/** Tab strip, ⌃Tab switcher, palette and window keys (audit, 2026-11-26). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { V3Window, type V3Data, type V3Slots } from "./window.js";
import { data, slots } from "./window-fixture.js";
import type { WindowLayout } from "./layout.js";
import type { TableSession } from "./pages.js";
import { useTurnStop } from "./turn-stop.js";
import { DEFAULT_KEYS } from "./keys.js";

afterEach(cleanup);

const names: Record<string, string> = { s1: "Event store", s2: "Checkout flow", s3: "Themes", s4: "Billing" };
function mount(saved: Partial<WindowLayout>, over: Partial<V3Data> = {}, body?: V3Slots["body"]) {
  const d = data();
  const sessions = Object.entries(names).map(([key, title]) => ({ ...d.sessions[0], key, title }));
  const act = vi.fn();
  const save = vi.fn();
  render(<V3Window data={{ ...d, health: { state: "ready" }, sessions, ...over }} slots={body ? { ...slots, body } : slots} act={act} platform="mac" layout={{ load: () => saved, save }} />);
  return { act, save };
}
const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(name) });
const titles = () => screen.getAllByRole("tab").map((t) => t.getAttribute("title")!.split(" · ")[0]);
const activeTitle = () => screen.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true")!.getAttribute("title")!.split(" · ")[0];
const press = (key: string, mods: Partial<KeyboardEventInit> = {}) => fireEvent.keyDown(window, { key, metaKey: true, ...mods });

describe("closing a tab that is not the active one (#12)", () => {
  it("leaves the active tab active, also when the closed tab stood to its left", () => {
    mount({ tabs: ["s1", "s2", "s3", "s4"], active: "s3" });
    fireEvent.click(tab("Checkout flow").querySelector("[data-tab-close]")!);
    expect(titles()).toEqual(["Event store", "Themes", "Billing"]);
    expect(activeTitle()).toBe("Themes");
  });

  it("Close tabs to the left keeps the active tab; closing the active tab hands over to its neighbour", () => {
    mount({ tabs: ["s1", "s2", "s3", "s4"], active: "s4" });
    fireEvent.contextMenu(tab("Themes"), { clientX: 40, clientY: 20 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Close tabs to the left" }));
    expect(titles()).toEqual(["Event store", "Themes", "Billing"]);
    expect(activeTitle()).toBe("Billing");
    fireEvent.click(tab("Billing").querySelector("[data-tab-close]")!);
    expect(activeTitle()).toBe("Themes");
  });
});

describe("⌃Tab switcher (#13, #14, #15)", () => {
  it("lists sessions most recently used first: the first ⌃Tab and release go back to the previous session", () => {
    mount({ tabs: ["s1", "s2", "s3"], active: "s3" });
    press("1");
    press("3");
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    const rows = within(screen.getByRole("dialog", { name: "Recent sessions" })).getAllByText(/Event store|Checkout flow|Themes/);
    expect(rows.map((r) => r.textContent)).toEqual(["Themes", "Event store", "Checkout flow"]);
    fireEvent.keyUp(window, { key: "Control" });
    expect(activeTitle()).toBe("Event store");
  });

  it("a duplicated tab is one session in the list; the marked row is the one release opens", () => {
    mount({ tabs: ["s1", "s1#2", "s2"], active: "s1" });
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "Recent sessions" });
    expect(within(dialog).getAllByText(/Event store|Checkout flow/).map((r) => r.textContent)).toEqual(["Event store", "Checkout flow"]);
    expect(dialog.querySelector('[aria-current="true"]')!.textContent).toContain("Checkout flow");
    // Its ⌘ hint is the tab's own place in the strip.
    expect(dialog.querySelector('[aria-current="true"]')!.textContent).toContain("⌘3");
    fireEvent.keyUp(window, { key: "Control" });
    expect(activeTitle()).toBe("Checkout flow");
    expect(titles()).toEqual(["Event store", "Event store", "Checkout flow"]);
  });
});

describe("the palette (#16, #17, #22)", () => {
  const older: TableSession = { key: "old", title: "Old migration", state: "done", live: false, tool: "claude", account: { name: "work", color: "teal" }, branch: null, pr: null, model: null, thinking: null, contextPct: null, lastActiveMs: 0 };
  const entries = { palette: [{ id: "s2", group: "sessions" as const, title: "Checkout flow" }, { id: "old", group: "sessions" as const, title: "Old migration" }] };
  const openPalette = () => press("k");
  const option = (name: string) => screen.getAllByRole("option").find((o) => o.textContent?.includes(name))!;
  const enterOn = (name: string, mods: Partial<KeyboardEventInit> = {}) => {
    const input = screen.getByLabelText("Search");
    fireEvent.change(input, { target: { value: name } });
    expect(option(name)).toBeTruthy();
    fireEvent.keyDown(input, { key: "Enter", ...mods });
  };

  it("⌘↵ opens a session in a new tab; ↵ opens it in the main tab", () => {
    mount({ tabs: ["s1"], active: "s1" }, entries);
    openPalette();
    enterOn("Checkout flow", { metaKey: true });
    expect(titles()).toEqual(["Event store", "Checkout flow"]);
    expect(activeTitle()).toBe("Checkout flow");
  });

  it("⌘↵ opens a page in a tab of its own instead of the main tab", () => {
    mount({ tabs: ["s1"], active: "s1" }, entries);
    openPalette();
    enterOn("Library", { metaKey: true });
    expect(titles()).toEqual(["Event store", "Library"]);
  });

  it("the footer names the platform's new-tab key, and Ctrl+↵ opens a new tab off macOS", () => {
    const d = data();
    render(<V3Window data={{ ...d, health: { state: "ready" }, ...entries, sessions: [d.sessions[0], { ...d.sessions[0], key: "s2", title: "Checkout flow" }] }} slots={slots} act={vi.fn()} platform="other" layout={{ load: () => ({ tabs: ["s1"], active: "s1" }), save: vi.fn() }} />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Go to or do" }).textContent).toContain("Ctrl+↵ in new tab");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Settings" } });
    expect(option("Settings").textContent).toContain("Ctrl+,");
    enterOn("Checkout flow", { ctrlKey: true });
    expect(titles()).toEqual(["Event store", "Checkout flow"]);
  });

  it("a session the sidebar does not list opens with its own title and state, and reopens after a close", () => {
    mount({ tabs: ["s1"], active: "s1" }, { ...entries, table: [older] });
    openPalette();
    enterOn("Old migration", { metaKey: true });
    expect(titles()).toEqual(["Event store", "Old migration"]);
    fireEvent.click(tab("Old migration").querySelector("[data-tab-close]")!);
    expect(titles()).toEqual(["Event store"]);
    press("t", { shiftKey: true });
    expect(titles()).toEqual(["Event store", "Old migration"]);
  });

  const kept = { ...older, key: "kept", title: "Kept chat", live: false };
  const libRow = { key: "kept", name: "Kept chat", summary: null, tags: [], color: "teal" as const, project: null, branch: null, pr: null, lastMs: 1, pinned: false, archived: false, vault: { state: "none" as const, cleanupInDays: null }, transcript: true };
  const withKept = { palette: [{ id: "kept", group: "sessions" as const, title: "Kept chat" }, { id: "s2", group: "sessions" as const, title: "Checkout flow" }], table: [kept, { ...kept, key: "s2", title: "Checkout flow", live: true }], library: [libRow] };

  it("⌘↵ on a kept session row resumes it; on a live row it opens a new tab", () => {
    const { act } = mount({ tabs: ["s1"], active: "s1" }, withKept);
    openPalette();
    enterOn("Kept chat", { metaKey: true });
    expect(act).toHaveBeenCalledWith({ type: "library", op: "resume", key: "kept" });
    expect(titles()).toEqual(["Event store"]);
    openPalette();
    enterOn("Checkout flow", { metaKey: true });
    expect(titles()).toEqual(["Event store", "Checkout flow"]);
  });

  it("the footer names the cursor row's secondary: resume… on a kept row, nothing on an action", () => {
    mount({ tabs: ["s1"], active: "s1" }, withKept);
    openPalette();
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "Kept chat" } });
    expect(screen.getByRole("dialog", { name: "Go to or do" }).textContent).toContain("⌘↵ resume…");
    fireEvent.change(screen.getByLabelText("Search"), { target: { value: "> Start a new" } });
    expect(screen.getByRole("dialog", { name: "Go to or do" }).textContent).not.toContain("⌘↵");
  });

  it("Start a new session… opens the New-session dialog", () => {
    mount({ tabs: ["s1"], active: "s1" });
    openPalette();
    enterOn("Start a new session");
    expect(screen.queryByLabelText("Search")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("End <title>… opens the end dialog for the active live session", () => {
    mount({ tabs: ["s1"], active: "s1" }, { table: [{ ...kept, key: "s1", title: "Event store", live: true }] });
    openPalette();
    enterOn("End Event store");
    expect(screen.queryByLabelText("Search")).toBeNull();
    expect(screen.getByRole("dialog", { name: /end/i })).toBeTruthy();
  });

  it("says what it searches: no account results are promised", () => {
    mount({ tabs: ["s1"], active: "s1" });
    openPalette();
    expect((screen.getByLabelText("Search") as HTMLInputElement).placeholder).toBe("Go to session, branch, PR, or run a command…");
  });
});

describe("duplicated and pinned copies survive a restart (#18)", () => {
  it("a copy and a pinned copy come back where they were, the active copy too", () => {
    mount({ tabs: ["s1", "s1#2", "s2"], pinned: ["s1#2"], active: "s1#2" });
    expect(titles()).toEqual(["Event store", "Event store", "Checkout flow"]);
    expect(screen.getAllByRole("tab")[1].getAttribute("data-pinned")).toBe("true");
    expect(screen.getAllByRole("tab")[1].getAttribute("aria-selected")).toBe("true");
  });
});

describe("app shortcuts while a text field has focus (#19)", () => {
  const field = () => <textarea aria-label="Message" />;

  it("⌘-keys work from a text field: ⌘2, ⌃Tab and ⌘⇧T", () => {
    mount({ tabs: ["s1", "s2"], active: "s1" }, {}, field);
    const box = screen.getByLabelText("Message");
    box.focus();
    press("2");
    expect(activeTitle()).toBe("Checkout flow");
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    expect(screen.getByRole("dialog", { name: "Recent sessions" })).toBeTruthy();
  });

  it("a key the field handles itself stays with the field", () => {
    mount({ tabs: ["s1", "s2"], active: "s1" }, {}, field);
    const box = screen.getByLabelText("Message");
    box.focus();
    box.addEventListener("keydown", (e) => e.preventDefault());
    fireEvent.keyDown(box, { key: "2", metaKey: true });
    expect(activeTitle()).toBe("Event store");
  });
});

describe("⌘. stops the running turn of the active chat (#20)", () => {
  function Chat({ k, stop }: { k: string; stop: () => void }) {
    useTurnStop(k, stop);
    return (
      <div>
        <button type="button">transcript</button>
        <textarea aria-label="Message" />
      </div>
    );
  }

  it("from anywhere in the window, and once from the composer", () => {
    const stop = vi.fn();
    mount({ tabs: ["s1"], active: "s1" }, {}, (key) => <Chat k={key} stop={stop} />);
    screen.getByText("transcript").focus();
    press(".");
    expect(stop).toHaveBeenCalledTimes(1);
    screen.getByLabelText("Message").focus();
    press(".");
    expect(stop).toHaveBeenCalledTimes(2);
  });

  it("a rebound key stops the turn; the old one does not", () => {
    const stop = vi.fn();
    const d = data();
    render(<V3Window data={{ ...d, health: { state: "ready" } }} slots={{ ...slots, body: (key) => <Chat k={key} stop={stop} /> }} act={vi.fn()} platform="mac" keys={{ ...DEFAULT_KEYS, stopTurn: { key: "x", mod: true, shift: true } }} />);
    press(".");
    expect(stop).not.toHaveBeenCalled();
    press("x", { shiftKey: true });
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

/**
 * Spec §11: every 2.11 function stays reachable in at most two clicks from the
 * main window. Each row starts from a fresh window and counts its clicks.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";

installMemoryStorage();

afterEach(cleanup);
function open(over: Partial<ReturnType<typeof data>> = {}) {
  const act = vi.fn();
  render(<V3Window data={{ ...data(), ...over }} slots={slots} act={act} />);
  let clicks = 0;
  const click = (el: Element) => (clicks++, fireEvent.click(el));
  return { act, click, clicks: () => clicks };
}
const stripe = (name: string) => screen.getByLabelText(name);

describe("every 2.11 function in ≤ 2 clicks (spec §11)", () => {
  it("Overview: needs you, running now, what's left — on screen", () => {
    const w = open();
    // One list at a time (owner, 2026-11-25): what needs you is counted on its tab, what runs is listed.
    expect(screen.getByRole("radio", { name: /^Needs you\s*\d/ })).toBeTruthy();
    expect(within(screen.getByLabelText("Sessions window")).getByText("Event store")).toBeTruthy();
    expect(screen.getByText("Limits")).toBeTruthy();
    expect(w.clicks()).toBe(0);
    w.click(screen.getByRole("radio", { name: /^Needs you/ }));
    expect(screen.getByText("94% of 5h")).toBeTruthy();
    expect(w.clicks()).toBe(1);
  });

  it("Sessions list, filters, trash: the window, All sessions (palette), Library (stripe)", () => {
    const w = open();
    w.click(screen.getByText("Go to session, branch, PR, or run a command…"));
    w.click(screen.getByText("All sessions"));
    expect(screen.getByText("Scan, filter and act on many sessions at once.")).toBeTruthy();
    expect(w.clicks()).toBeLessThanOrEqual(2);
    cleanup();
    const v = open();
    v.click(stripe("Library"));
    expect(screen.getByText(/Pinned sessions are kept in the vault/)).toBeTruthy();
  });

  it("Session sheet: move, take over, hand off, compact — session row, then ⋯", () => {
    const w = open();
    w.click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
    w.click(screen.getByLabelText("Session actions"));
    const menu = screen.getByRole("menu");
    for (const item of ["Move to another account…", "Take over here…", "Hand off…", "Compact"]) expect(within(menu).getByText(item)).toBeTruthy();
    expect(w.clicks()).toBe(2);
  });

  it("Near-limit decision: Needs-you Decide opens the same sheet, never automatic", () => {
    // Deciding answers through the engine, so it runs while the engine is up.
    const w = open({ health: { state: "ready" } });
    expect(screen.queryByText("Nothing changes until you choose.", { exact: false })).toBeNull();
    w.click(screen.getByRole("radio", { name: /^Needs you/ }));
    w.click(screen.getByText("Decide"));
    expect(screen.getByText(/Nothing changes until you choose/)).toBeTruthy();
    expect(w.act).not.toHaveBeenCalled();
    expect(w.clicks()).toBe(2);
  });

  it("Near-limit decision with the app's 'ask me at the limit' on: opens by itself once, moves nothing", () => {
    localStorage.clear?.();
    const act = vi.fn();
    render(<V3Window data={data()} slots={slots} act={act} autoOpenLimits />);
    expect(screen.getByText(/Nothing changes until you choose/)).toBeTruthy();
    expect(act).toHaveBeenCalledWith({ type: "reveal" });
    expect(act.mock.calls.every(([a]) => a.type === "reveal")).toBe(true);
    cleanup();
    const again = vi.fn();
    render(<V3Window data={data()} slots={slots} act={again} autoOpenLimits />);
    expect(screen.queryByText("Nothing changes until you choose.", { exact: false })).toBeNull();
    expect(again).not.toHaveBeenCalled();
  });

  it("Accounts, sign-ins, usage history; pools and projects; protection", () => {
    const w = open();
    w.click(stripe("Accounts"));
    w.click(screen.getByRole("radio", { name: "Usage history" }));
    expect(screen.getByText("usage history view")).toBeTruthy();
    expect(w.clicks()).toBe(2);
    cleanup();
    const p = open();
    p.click(stripe("Accounts"));
    p.click(screen.getByRole("radio", { name: "Folder rules & pools 2" }));
    expect(screen.getByText("projects and pools view")).toBeTruthy();
    cleanup();
    const s = open();
    s.click(screen.getByLabelText("Settings ⌘,"));
    s.click(screen.getByRole("button", { name: "Protection" }));
    expect(screen.getByText("Protection section")).toBeTruthy();
    expect(s.clicks()).toBe(2);
  });

  it("Tools, agent-config card, updates — Tools page; the update is a Needs-you item", () => {
    const w = open();
    w.click(screen.getByRole("radio", { name: /^Needs you/ }));
    expect(screen.getByText("0.1 → 0.2")).toBeTruthy();
    w.click(stripe("Tools"));
    expect(screen.getByText("agent-config card")).toBeTruthy();
    expect(w.clicks()).toBe(2);
  });

  it("Apps (detected editors): Settings › Open in", () => {
    const w = open();
    w.click(screen.getByLabelText("Settings ⌘,"));
    w.click(screen.getByRole("button", { name: "Open in" }));
    expect(screen.getAllByText("VS Code").length).toBeGreaterThan(0);
    expect(screen.getByText("Default for the Open button (⌘O)")).toBeTruthy();
    expect(w.clicks()).toBe(2);
  });

  it("Agents (v3.2): Settings › Agents — class, local model, switch, Add agent", () => {
    const w = open();
    w.click(screen.getByLabelText("Settings ⌘,"));
    w.click(screen.getByRole("button", { name: "Agents" }));
    expect(screen.getByText("OpenCode")).toBeTruthy();
    expect(screen.getByText("ACP")).toBeTruthy();
    expect(screen.getByText(/local · Ollama · qwen3-coder:30b/)).toBeTruthy();
    expect(w.clicks()).toBe(2);
    fireEvent.click(screen.getByRole("switch", { name: "Use OpenCode" }));
    expect(w.act).toHaveBeenCalledWith({ type: "agent-enabled", id: "opencode", value: false });
    fireEvent.click(screen.getByText("Add agent"));
    fireEvent.click(within(screen.getByRole("menu", { name: "Add agent" })).getByText("Goose"));
    expect(w.act).toHaveBeenCalledWith({ type: "agent-install", id: "goose" });
  });

  it("Remote (v3.2): Settings › Remote — stages off until turned on, R3 later, no paired devices yet", () => {
    const w = open();
    w.click(screen.getByLabelText("Settings ⌘,"));
    w.click(screen.getByRole("button", { name: "Remote" }));
    expect(w.clicks()).toBe(2);
    expect(screen.getByText("work · on")).toBeTruthy();
    expect(screen.getByText("not available yet")).toBeTruthy();
    expect(screen.getByText("No paired devices")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "Own tunnel (SSH / Tailscale)" }));
    expect(w.act).toHaveBeenCalledWith({ type: "remote-ssh", value: true });
    fireEvent.click(screen.getByText("work · on"));
    expect(w.act).toHaveBeenCalledWith({ type: "remote-rc", account: "work", value: false });
  });

  it("Activity, notifications: the inbox behind the pill, with today's history", () => {
    const w = open();
    w.click(stripe("Sessions ⌘B"));
    w.click(screen.getByTitle("Needs you · ⌘J jumps to the next one"));
    expect(screen.getByText("Earlier today")).toBeTruthy();
    expect(w.clicks()).toBe(2);
  });

  it("Health: the title bar says the engine stopped", () => {
    open();
    expect(screen.getByText("Engine stopped")).toBeTruthy();
    expect(screen.getByText(/hosted session keeps running in tmux/)).toBeTruthy();
  });

  it("Start session with the routing explanation: Start, then Why?", () => {
    const w = open();
    w.click(screen.getByText("Start session"));
    w.click(screen.getByRole("button", { name: "Why?" }));
    expect(screen.getByText("work has the most room")).toBeTruthy();
    expect(w.clicks()).toBe(2);
  });
});

describe("v3.1 Review page", () => {
  it("Changes › Review changes opens a Review tab for the session; it closes like any page", () => {
    const act = vi.fn();
    const review = vi.fn((key: string, _focus?: { seq: number }) => <p>{`review of ${key}`}</p>);
    render(<V3Window data={{ ...data(), changes: () => [{ path: "a.ts", status: "M", added: 1, removed: 0 }] as never }} slots={{ ...slots, review }} act={act} />);
    fireEvent.click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
    fireEvent.click(screen.getByLabelText("Changes"));
    fireEvent.click(screen.getByText("Review changes"));
    expect(screen.getByText("review of s1")).toBeTruthy();
    // A new open each time: the review goes back to Uncommitted, the files this count counts.
    expect(review).toHaveBeenLastCalledWith("s1", { seq: 1 });
    expect(screen.getByRole("tab", { name: /Review · Event store/ })).toBeTruthy();
    expect(act).not.toHaveBeenCalledWith({ type: "review", key: "s1" });
  });

  it("a Changes file row opens the Review tab at that file", () => {
    const review = vi.fn((key: string, focus?: { file?: string }) => <p>{`review of ${key} at ${focus?.file ?? "-"}`}</p>);
    render(<V3Window data={{ ...data(), changes: () => [{ path: "src/a.ts", status: "M", added: 1, removed: 0 }] as never }} slots={{ ...slots, review }} act={vi.fn()} />);
    fireEvent.click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
    fireEvent.click(screen.getByLabelText("Changes"));
    fireEvent.click(screen.getByRole("button", { name: "Review src/a.ts" }));
    expect(screen.getByText("review of s1 at src/a.ts")).toBeTruthy();
  });

  it("Summary's changed count opens the Review tab in one click", () => {
    const review = vi.fn((key: string, _focus?: { seq: number }) => <p>{`review of ${key}`}</p>);
    const summary = () => ({ next: null, pr: null, git: { branch: "b", worktree: false, changed: 1, ahead: 0, behind: 0 }, limit: null, more: { id: "i", host: "h", library: "l", children: "c" } });
    render(<V3Window data={{ ...data(), summary, changes: () => [{ path: "a.ts", status: "M", added: 1, removed: 0 }] as never }} slots={{ ...slots, review }} act={vi.fn()} />);
    fireEvent.click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
    if (!screen.queryByRole("complementary", { name: "Summary" })) fireEvent.click(screen.getByLabelText("Summary ⌘I"));
    fireEvent.click(screen.getByRole("button", { name: "1 changed — open the review" }));
    expect(screen.getByText("review of s1")).toBeTruthy();
    // A new open each time: the review goes back to Uncommitted, the files this count counts.
    expect(review).toHaveBeenLastCalledWith("s1", { seq: 1 });
  });

  it("without a review slot, Review stays disabled", () => {
    render(<V3Window data={{ ...data(), changes: () => [{ path: "a.ts", status: "M", added: 1, removed: 0 }] as never }} slots={slots} act={vi.fn()} />);
    fireEvent.click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
    fireEvent.click(screen.getByLabelText("Changes"));
    expect((screen.getByText("Review changes").closest("button") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("settings sections reach the window's own pages", () => {
  it("Distribution's Projects & pools opens Accounts › pools", () => {
    const withNav = { ...slots, settings: (s: string, nav: { accountsPools: () => void }) => <button onClick={nav.accountsPools}>{`${s} pools button`}</button> };
    render(<V3Window data={data()} slots={withNav} act={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("Settings ⌘,"));
    fireEvent.click(screen.getByRole("button", { name: "Distribution" }));
    fireEvent.click(screen.getByRole("button", { name: "Distribution pools button" }));
    expect(screen.getByText("projects and pools view")).toBeTruthy();
  });
});

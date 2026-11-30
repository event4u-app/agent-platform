/**
 * The Sessions window, alternative B (owner, 2026-11-25): three tabs — Needs you, Current, 24h (2026-11-29) —
 * one list at a time, and alternative A's filter at the foot over Last 7 days and Older.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";
import { paneTab } from "./pane-tabs.test-helper.js";

afterEach(cleanup);

const sessions = () => {
  const base = data().sessions[0];
  return [
    base,
    { ...base, key: "s2", title: "Checkout flow", branch: "a11y/checkout", state: "idle" as const },
    { ...base, key: "s3", title: "Release notes", state: "done" as const, lastWeek: true },
  ];
};
const mount = () => {
  const act = vi.fn();
  render(<V3Window data={{ ...data(), sessions: sessions() }} slots={slots} act={act} />);
  return within(screen.getByLabelText("Sessions window"));
};

describe("the Sessions window's tabs", () => {
  it("opens on Current: what works or was active in the last hour, waiting ones too; 24h holds every session of the day; ended ones stay out (owner, 2026-11-29)", () => {
    const base = data().sessions[0];
    const now = data().nowMs;
    const min = 60_000;
    render(
      <V3Window
        data={{
          ...data(),
          sessions: [
            { ...base, key: "w", title: "Works now", state: "working" as const, lastActiveMs: now - 3 * 60 * min },
            { ...base, key: "q", title: "Quiet 30 min", state: "idle" as const, lastActiveMs: now - 30 * min },
            { ...base, key: "o", title: "Quiet 3 h", state: "idle" as const, lastActiveMs: now - 3 * 60 * min },
            { ...base, key: "n", title: "Waits on you", state: "needs-you" as const, needsYou: true, lastActiveMs: now - 10 * min },
            { ...base, key: "e", title: "Ended last week", state: "done" as const, lastWeek: true },
          ],
        }}
        slots={slots}
        act={vi.fn()}
      />,
    );
    const win = within(screen.getByLabelText("Sessions window"));
    const tabs = win.getAllByRole("radio").map((r) => r.textContent);
    expect(tabs[0]).toMatch(/^Needs you\s*\d+$/);
    expect(tabs.slice(1)).toEqual(["Current 3", "24h 4"]);
    expect(win.getByRole("radio", { name: /^Current/ }).getAttribute("aria-checked")).toBe("true");
    const listed = () => ["Works now", "Quiet 30 min", "Quiet 3 h", "Waits on you", "Ended last week"].filter((t) => win.queryByText(t));
    expect(listed()).toEqual(["Works now", "Quiet 30 min", "Waits on you"]);
    paneTab("24h");
    expect(listed()).toEqual(["Works now", "Quiet 30 min", "Quiet 3 h", "Waits on you"]);
    paneTab("Needs you");
    expect(listed()).toEqual(["Waits on you"]);
  });

  it("lists newest activity first, with no groups to fold and no sort control", () => {
    const base = data().sessions[0];
    const t0 = data().nowMs ?? Date.now();
    render(
      <V3Window
        data={{ ...data(), sessions: ["Old", "New", "Mid"].map((title, i) => ({ ...base, key: `r${i}`, title, needsYou: false, lastActiveMs: t0 - [90, 1, 30][i] * 60_000 })) }}
        slots={slots}
        act={vi.fn()}
      />,
    );
    const win = within(screen.getByLabelText("Sessions window"));
    const order = [...document.querySelectorAll("[data-session-card]")].map((c) => c.textContent);
    expect(order.map((t) => ["New", "Mid", "Old"].find((x) => t!.includes(x)))).toEqual(["New", "Mid", "Old"]);
    expect(win.queryByTitle("Sort and group")).toBeNull();
    expect(win.queryByRole("button", { expanded: true })).toBeNull();
  });

  it("Needs you lists every item, with no N more", () => {
    const win = mount();
    paneTab("Needs you");
    expect(win.getByText("94% of 5h")).toBeTruthy();
    expect(win.queryByText(/more ›/)).toBeNull();
  });

  it("the pane has no filter of its own: the title bar's search finds sessions", () => {
    const win = mount();
    expect(win.queryByLabelText("Filter sessions")).toBeNull();
  });

  it("Last 7 days and Older live in the left stripe as icons, no count; each opens All sessions on its tab", () => {
    const win = mount();
    expect(win.queryByText("Last 7 days")).toBeNull();
    const done = screen.getByRole("button", { name: "Last 7 days" });
    expect(done.textContent).toBe("");
    fireEvent.click(done);
    expect(screen.getByRole("tab", { name: /All sessions/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("button", { name: "Older" })).toBeTruthy();
  });
});

describe("one default tab; more tabs by right-click (owner, 2026-11-25)", () => {
  const two = () => {
    const base = data().sessions[0];
    render(<V3Window data={{ ...data(), sessions: [base, { ...base, key: "s2", title: "Checkout flow" }] }} slots={slots} act={vi.fn()} />);
    return within(screen.getByLabelText("Sessions window"));
  };
  const tabs = () => screen.getAllByRole("tab").map((t) => t.textContent ?? "");

  it("a click opens the session in the default tab, in place of the one there", () => {
    const win = two();
    fireEvent.click(win.getByText("Event store"));
    const before = tabs().length;
    fireEvent.click(win.getByText("Checkout flow"));
    expect(tabs().length).toBe(before);
    expect(tabs().some((t) => t.includes("Checkout flow"))).toBe(true);
    expect(tabs().some((t) => t.includes("Event store"))).toBe(false);
  });

  it("right-click › Open in new tab keeps the default tab and adds one; Duplicate tab copies a tab", () => {
    const win = two();
    fireEvent.click(win.getByText("Event store"));
    const before = tabs().length;
    fireEvent.contextMenu(win.getByText("Checkout flow"));
    const menu = screen.getByRole("menu", { name: "Session" });
    expect(within(menu).getByText("Open")).toBeTruthy();
    fireEvent.click(within(menu).getByText("Open in new tab"));
    expect(tabs().length).toBe(before + 1);
    fireEvent.contextMenu(screen.getByRole("tab", { name: /Checkout flow/ }));
    fireEvent.click(within(screen.getByRole("menu", { name: "Tab" })).getByText("Duplicate tab"));
    expect(tabs().filter((t) => t.includes("Checkout flow")).length).toBe(2);
  });
});

describe("no red ✕ in the session bar (owner, 2026-11-25)", () => {
  it("End stays in ⋯ only", () => {
    render(<V3Window data={{ ...data(), health: { state: "ready" } }} slots={slots} act={vi.fn()} />);
    fireEvent.click(within(screen.getByLabelText("Sessions window")).getByText("Event store"));
    expect(screen.queryByLabelText("End session…")).toBeNull();
  });
});

describe("Needs you: Sessions | System (owner, 2026-11-25)", () => {
  it("splits what a session asks from what the app asks; a waiting session is listed under 24h too (owner, 2026-11-29: Needs you is a filter)", () => {
    const base = data().sessions[0];
    const ask = { id: "q", kind: "question" as const, who: "Checkout flow", what: "asks you", verb: "Reply", subject: "s2" };
    render(<V3Window data={{ ...data(), needs: [...data().needs, ask] as never, sessions: [base, { ...base, key: "s2", title: "Checkout flow", state: "needs-you" as const, needsYou: true }] }} slots={slots} act={vi.fn()} />);
    const win = within(screen.getByLabelText("Sessions window"));
    paneTab("24h");
    expect(win.getByText("Checkout flow")).toBeTruthy();
    paneTab("Needs you");
    expect(win.getByRole("radio", { name: /^Sessions/ }).getAttribute("aria-checked")).toBe("true");
    expect(win.getByText("asks you")).toBeTruthy();
    expect(win.queryByText("94% of 5h")).toBeNull();
    fireEvent.click(win.getByRole("radio", { name: /^System/ }));
    expect(win.getByText("94% of 5h")).toBeTruthy();
    expect(win.queryByText("asks you")).toBeNull();
  });

  it("after working in Needs you, Current and 24h still open: a focused item pulls its tab forward once, not on every switch", () => {
    const at = new Date(data().nowMs ?? Date.now()).toISOString();
    const item = (id: string) => ({ id, kind: "limit" as const, subject: "claude/work", who: "work", what: id, verb: "Decide", since: at, version: "1" });
    render(<V3Window data={{ ...data(), needs: [item("a"), item("b")] }} slots={slots} act={vi.fn()} needFocus={{ id: "a", n: 1 }} />);
    const win = within(screen.getByLabelText("Sessions window"));
    const checked = () => win.getAllByRole("radio").find((r) => r.getAttribute("aria-checked") === "true" && /^(Needs you|Current|24h)/.test(r.textContent ?? ""))?.textContent;
    expect(checked()).toMatch(/^Needs you/);
    paneTab("Current");
    expect(checked()).toMatch(/^Current/);
    paneTab("24h");
    expect(checked()).toMatch(/^24h/);
  });

  it("Needs you counts what waits, in one unit: its number is Sessions plus System", () => {
    const at = new Date(data().nowMs ?? Date.now()).toISOString();
    const item = (id: string, kind: "approval" | "ci" | "limit", subject: string) => ({ id, kind, subject, who: subject, what: id, verb: "Go", since: at, version: "1" });
    const base = data().sessions[0];
    render(
      <V3Window
        data={{
          ...data(),
          // s1 asks twice (an approval and its CI); s2 waits on you with no item of its own; one limit is the app's.
          needs: [item("allow", "approval", "s1"), item("ci", "ci", "s1"), item("limit", "limit", "claude/work")],
          sessions: [base, { ...base, key: "s2", title: "Checkout flow", state: "waiting" as const, needsYou: true }],
        }}
        slots={slots}
        act={vi.fn()}
      />,
    );
    const win = within(screen.getByLabelText("Sessions window"));
    paneTab("Needs you");
    const n = (name: RegExp) => Number(win.getByRole("radio", { name }).textContent!.match(/\d+/)![0]);
    expect(n(/^Sessions/)).toBe(3);
    // The limit, plus any tool update the fixture's tools carry.
    expect(n(/^System/)).toBeGreaterThanOrEqual(1);
    expect(n(/^Needs you/)).toBe(n(/^Sessions/) + n(/^System/));
  });
});

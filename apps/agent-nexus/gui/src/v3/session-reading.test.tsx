import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setLangForTests } from "../i18n/index.js";
import { SessionRow, type RowSession } from "./sessions.js";
import { V3Window } from "./window.js";
import { data, slots } from "./window-fixture.js";

// road-to-the-workbench-second-pass 6.3: the row's last-reply line and its unread dot.

afterEach(() => {
  cleanup();
  setLangForTests("en");
  vi.restoreAllMocks();
});

/** The window as the person sees it: shown and focused, or hidden / in the background. */
const attending = (on: boolean) => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue(on ? "visible" : "hidden");
  vi.spyOn(document, "hasFocus").mockReturnValue(on);
};

const noop = vi.fn();
const s = (over: Partial<RowSession> = {}): RowSession => ({ key: "claude/work/a", title: "Login rewrite", state: "idle", account: { name: "work", nearLimit: false }, branch: "main", pr: null, children: [], needsYou: false, ...over });
const one = (row: RowSession, active = false) => render(<SessionRow s={row} active={active} onSelect={noop} onToggleChildren={noop} onCheck={noop} />);

describe("the session row's last reply and unread dot", () => {
  it("the preview is plain text: markup in a reply shows literally, never as elements", () => {
    const { container } = one(s({ preview: "All <b>done</b> & <img src=x onerror=alert(1)>" }));
    const line = container.querySelector("[data-preview]")!;
    expect(line.textContent).toBe("All <b>done</b> & <img src=x onerror=alert(1)>");
    expect(line.querySelector("b, img")).toBeNull();
    expect(line.getAttribute("title")).toBe("All <b>done</b> & <img src=x onerror=alert(1)>");
  });

  it("the preview line truncates on one line and stays legible (11px or more, no faded opacity)", () => {
    const { container } = one(s({ preview: "x" }));
    const cls = container.querySelector("[data-preview]")!.className;
    expect(cls).toContain("truncate");
    expect(cls).toMatch(/text-\[11px\]/);
    expect(cls).not.toMatch(/opacity-|text-\[(10|9)/);
  });

  it("no preview: no line", () => {
    const { container } = one(s({ preview: null }));
    expect(container.querySelector("[data-preview]")).toBeNull();
  });

  it("an unread row carries a labelled dot; read or open rows do not", () => {
    one(s({ unread: true, preview: "x" }));
    expect(screen.getByLabelText("New reply since you last had it open")).toBeTruthy();
    cleanup();
    one(s({ unread: false }));
    expect(screen.queryByLabelText("New reply since you last had it open")).toBeNull();
    cleanup();
    one(s({ unread: true }), true);
    expect(screen.queryByLabelText("New reply since you last had it open")).toBeNull();
  });

  it("the dot speaks German", () => {
    setLangForTests("de");
    one(s({ unread: true }));
    expect(screen.getByLabelText("Neue Antwort, seit du sie zuletzt offen hattest")).toBeTruthy();
  });
});

describe("the window marks the open session's reply as read", () => {
  it("opening a session marks it, and a reply arriving while it is open marks it again", () => {
    attending(true);
    const markSeen = vi.fn();
    const base = data();
    const rows = (at: number): RowSession[] => [
      { ...base.sessions[0]!, key: "s1", replyAt: at, unread: true, preview: "first" },
      { ...base.sessions[0]!, key: "s2", title: "Other session", replyAt: at, unread: true, preview: "second" },
    ];
    const { rerender } = render(<V3Window data={{ ...base, sessions: rows(100), markSeen }} slots={slots} act={vi.fn()} />);
    fireEvent.click(screen.getAllByText("Other session")[0]!);
    expect(markSeen).toHaveBeenLastCalledWith("s2");
    const n = markSeen.mock.calls.length;
    rerender(<V3Window data={{ ...base, sessions: rows(200), markSeen }} slots={slots} act={vi.fn()} />);
    expect(markSeen.mock.calls.length).toBeGreaterThan(n);
    expect(markSeen).toHaveBeenLastCalledWith("s2");
  });

  it("a reply arriving while the window is hidden or in the background is not read; showing the window reads it", () => {
    attending(true);
    const markSeen = vi.fn();
    const base = data();
    const rows = (at: number): RowSession[] => [
      { ...base.sessions[0]!, key: "s1", replyAt: at, unread: false, preview: "first" },
      { ...base.sessions[0]!, key: "s2", title: "Other session", replyAt: at, unread: false, preview: "second" },
    ];
    const { rerender } = render(<V3Window data={{ ...base, sessions: rows(100), markSeen }} slots={slots} act={vi.fn()} />);
    fireEvent.click(screen.getAllByText("Other session")[0]!);
    expect(markSeen).toHaveBeenLastCalledWith("s2");
    // Minimised: the reply arrives, nobody saw it.
    attending(false);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    markSeen.mockClear();
    rerender(<V3Window data={{ ...base, sessions: rows(200), markSeen }} slots={slots} act={vi.fn()} />);
    expect(markSeen).not.toHaveBeenCalled();
    // Shown but another app in front: still not seen.
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(markSeen).not.toHaveBeenCalled();
    // Focused again: the open session's reply is read now.
    attending(true);
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(markSeen).toHaveBeenLastCalledWith("s2");
  });

  it("the listeners go when the window unmounts", () => {
    attending(true);
    const doc = vi.spyOn(document, "removeEventListener");
    const win = vi.spyOn(window, "removeEventListener");
    const { unmount } = render(<V3Window data={{ ...data(), markSeen: vi.fn() }} slots={slots} act={vi.fn()} />);
    unmount();
    expect(doc.mock.calls.some(([type]) => type === "visibilitychange")).toBe(true);
    expect(win.mock.calls.some(([type]) => type === "focus")).toBe(true);
  });

  it("an open paused row is marked too, also when its reply changes (it is in the paused list, not the live one)", () => {
    attending(true);
    const markSeen = vi.fn();
    const base = data();
    const paused = (at: number): RowSession => ({ ...base.sessions[0]!, key: "p1", title: "Paused work", state: "done", replyAt: at, unread: true, preview: "paused reply", paused: { status: "paused", note: "Paused · not running", launchId: "L1" } });
    const view = (at: number) => <V3Window data={{ ...base, paused: [paused(at)], markSeen }} slots={slots} act={vi.fn()} />;
    const { rerender } = render(view(300));
    fireEvent.click(screen.getAllByText("Paused work")[0]!);
    expect(markSeen).toHaveBeenLastCalledWith("p1");
    markSeen.mockClear();
    rerender(view(400));
    expect(markSeen).toHaveBeenLastCalledWith("p1");
  });
});

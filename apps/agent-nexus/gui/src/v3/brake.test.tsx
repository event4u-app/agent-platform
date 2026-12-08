import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fx from "./fixtures/timeline-claude-2.1.316.json";
import { ChatView } from "./chatview.js";
import { BrakeBar, requestMove, setMoveOpener } from "./brake.js";
import type { Chat } from "./adapter/chats.js";
import type { AsEvent } from "./timeline.js";
import { setLangForTests } from "../i18n/index.js";

afterEach(() => {
  cleanup();
  setMoveOpener(null);
  setLangForTests("en");
});

const NOW = Date.parse("2026-12-01T12:00:00.000Z");
const brake = { account: "MathiasB", pct: 98, window: "5h", threshold: 98, resetsAt: "2026-12-01T13:30:00.000Z" };

function chat(): Chat {
  return {
    events: fx.stream as AsEvent[], live: 0, status: "ready", error: null, queued: 0, mode: "default",
    session: { key: "claude/MathiasB/s", model: null, commands: [] }, earlier: null, stale: new Set(),
    loadEarlier: vi.fn(async () => {}), allEvents: vi.fn(async () => []), send: vi.fn(), steer: vi.fn(), approve: vi.fn(), deny: vi.fn(),
    answer: vi.fn(), interrupt: vi.fn(), review: vi.fn(), setModel: vi.fn(), setMode: vi.fn(), close: vi.fn(), turnOpen: false,
  };
}

describe("the protection brake in the window — a bar, no popup (owner, 2026-12-01)", () => {
  it("says why the session waits and opens the move for just that session", () => {
    const open = vi.fn();
    setMoveOpener(open);
    render(<BrakeBar sessionKey="claude/MathiasB/s" brake={brake} nowMs={NOW} />);
    expect(screen.getByRole("status").textContent).toContain("MathiasB is at 98% of its 5h limit — this session is paused. Resets in 1h 30m.");
    fireEvent.click(screen.getByRole("button", { name: "Continue on another account" }));
    expect(open).toHaveBeenCalledWith("claude/MathiasB/s");
    setMoveOpener(null);
    expect(requestMove("claude/MathiasB/s")).toBe(false);
  });

  it("a paused chat shows the bar and does not send; without a brake it sends as before", () => {
    const c = chat();
    const { unmount } = render(<ChatView b={c} sessionKey="claude/MathiasB/s" brake={brake} />);
    expect(screen.getByText(/this session is paused/)).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "weiter" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(c.send).not.toHaveBeenCalled();
    unmount();
    const free = chat();
    render(<ChatView b={free} sessionKey="claude/MathiasB/s" />);
    expect(screen.queryByText(/this session is paused/)).toBeNull();
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "weiter" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(free.send).toHaveBeenCalled();
  });

  it("speaks German when German is set", () => {
    setLangForTests("de");
    render(<BrakeBar sessionKey="claude/MathiasB/s" brake={brake} nowMs={NOW} />);
    expect(screen.getByText(/MathiasB steht bei 98 % des 5h-Limits — diese Sitzung ist pausiert\./)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Auf anderem Konto weiter" })).toBeTruthy();
  });
});

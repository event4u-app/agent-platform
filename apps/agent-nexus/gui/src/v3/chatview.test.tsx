import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fx from "./fixtures/timeline-claude-2.1.316.json";
import { ChatView } from "./chatview.js";
import { stopTurn } from "./turn-stop.js";
import type { Chat } from "./adapter/chats.js";
import { fold, type AsEvent } from "./timeline.js";

afterEach(cleanup);

function chat(over: Partial<Chat> = {}): Chat {
  return {
    events: fx.stream as AsEvent[],
    live: 0,
    status: "ready",
    error: null,
    queued: 0,
    mode: "default",
    session: { key: "claude/w/s", model: "claude-haiku-5-5", commands: ["compact"] },
    earlier: null,
    stale: new Set(),
    loadEarlier: vi.fn(async () => {}),
    allEvents: vi.fn(async () => []),
    send: vi.fn(),
    steer: vi.fn(),
    approve: vi.fn(),
    deny: vi.fn(),
    answer: vi.fn(),
    interrupt: vi.fn(),
    review: vi.fn(),
    setModel: vi.fn(),
    setMode: vi.fn(),
    close: vi.fn(),
    ...over,
    // As a live bridge that sent all of these events would report it.
    turnOpen: over.turnOpen ?? fold(over.events ?? (fx.stream as AsEvent[])).running,
  };
}

describe("ChatView", () => {
  it("registers its stop for the window's ⌘. while a turn runs, under the tab's key", () => {
    const running = [{ t: "turn", id: "u", at: null }, { t: "message", id: "u", role: "user", text: "go", images: 0 }] as AsEvent[];
    const c = chat({ events: running });
    const { unmount } = render(<ChatView b={c} sessionKey="claude/w/tab" />);
    expect(stopTurn("claude/w/tab")).toBe(true);
    expect(c.interrupt).toHaveBeenCalledTimes(1);
    unmount();
    expect(stopTurn("claude/w/tab")).toBe(false);
    render(<ChatView b={chat({ turnOpen: false })} sessionKey="claude/w/idle" />);
    expect(stopTurn("claude/w/idle")).toBe(false);
  });

  it("no header line of its own (owner, 2026-11-30): no model, last turn or cost; the approval card answers through the bridge", () => {
    const c = chat();
    render(<ChatView b={c} />);
    expect(screen.queryByTitle("claude-haiku-5-5")).toBeNull();
    expect(screen.queryByText(/^last turn /)).toBeNull();
    expect(screen.queryByText(/^\$0\.004$/)).toBeNull();
    fireEvent.click(screen.getByText("Allow once"));
    expect(c.approve).toHaveBeenCalledWith(expect.any(String), false);
  });

  it("a question is answered with the picked option", () => {
    const c = chat({ events: [{ t: "question.requested", id: "q1", questions: [{ question: "Colour?", options: ["Red", "Blue"] }] }] });
    render(<ChatView b={c} />);
    fireEvent.click(screen.getByText("Blue"));
    expect(c.answer).toHaveBeenCalledWith("q1", { "Colour?": "Blue" });
  });

  it("while starting nothing can be sent; an error and an ended chat say so; nothing is answerable then", () => {
    const { unmount } = render(<ChatView b={chat({ status: "starting", events: [] })} />);
    expect(screen.getByText("Connecting…")).toBeTruthy();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).disabled).toBe(true);
    unmount();
    const e = render(<ChatView b={chat({ status: "error", error: "spawn ENOENT" })} />);
    expect(screen.getByRole("alert").textContent).toContain("spawn ENOENT");
    expect(screen.queryByText("Allow once")).toBeNull();
    e.unmount();
    render(<ChatView b={chat({ status: "closed" })} />);
    expect(screen.getByText(/The chat ended/)).toBeTruthy();
  });

  it("Codex: ⌥↵ during a turn steers it; Claude has no steering", () => {
    const running = [{ t: "turn", id: "u", at: null }, { t: "message", id: "u", role: "user", text: "go", images: 0 }] as AsEvent[];
    const c = chat({ events: running, session: { key: "codex/w/t", model: "gpt", commands: [] } });
    const { unmount } = render(<ChatView b={c} />);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "also check x" } });
    fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter", altKey: true });
    expect(c.steer).toHaveBeenCalledWith("also check x");
    expect(c.send).not.toHaveBeenCalled();
    unmount();
    const k = chat({ events: running });
    render(<ChatView b={k} />);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "later" } });
    fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter", altKey: true });
    expect(k.steer).not.toHaveBeenCalled();
    expect(k.send).toHaveBeenCalledWith("later", []);
  });

  it("the composer sends through the bridge and Stop interrupts while a turn runs", () => {
    const c = chat({ events: [{ t: "turn", id: "u", at: null }, { t: "message", id: "u", role: "user", text: "go", images: 0 }] });
    render(<ChatView b={c} />);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "more" } });
    fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter" });
    expect(c.send).toHaveBeenCalledWith("more", []);
    fireEvent.click(screen.getByText("Stop"));
    expect(c.interrupt).toHaveBeenCalled();
  });
});

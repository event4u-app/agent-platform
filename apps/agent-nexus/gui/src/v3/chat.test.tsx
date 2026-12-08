import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import fx from "./fixtures/timeline-claude-2.1.316.json";
import { ChatTimeline } from "./chat.js";
import type { AsEvent } from "./timeline.js";

afterEach(cleanup);

describe("ChatTimeline", () => {
  it("draws the recorded session: bubbles, Update with its diff, the Task row; no footer for hidden lines", () => {
    render(<ChatTimeline events={fx.transcript as AsEvent[]} />);
    expect(screen.getByText(/Create a file notes\.md/)).toBeTruthy();
    expect(screen.getAllByText("Update").length).toBeGreaterThan(0);
    // The row comes from the transcript's Task call, never from a hook (arena r2 04 F4).
    const subagentRow = screen.getByText("subagent · from transcript").parentElement!;
    expect(subagentRow.textContent).toContain("Task");
    expect(screen.queryByText(/via hook/)).toBeNull();
    // The reply's `Task` is markdown inline code now, not literal backticks.
    expect(screen.getAllByText("Task").some((el) => el.tagName === "CODE")).toBe(true);
    // The count moved into the "read-only here" tooltip (gap §5e).
    expect(screen.queryByText(/internal lines? not shown/)).toBeNull();
    const edit = screen.getAllByRole("button", { expanded: false }).find((b) => b.textContent?.includes("−1"))!;
    expect(screen.getAllByText("beta").filter((el) => el.tagName === "SPAN")).toHaveLength(0);
    fireEvent.click(edit);
    // The diff line (a span in the diff view), not the reply's inline code.
    expect(screen.getAllByText("beta").filter((el) => el.tagName === "SPAN")).toHaveLength(1);
  });

  it("a message sent from outside the window says so on its bubble; a typed one carries no mark (session 3.2)", () => {
    const events: AsEvent[] = [
      { t: "turn", id: "t1", at: null },
      { t: "message", id: "u1", role: "user", text: "typed here", images: 0 },
      { t: "turn.end", ok: true, durationMs: 1, costUsd: null },
      { t: "turn", id: "t2", at: null, input: { mode: "remote", seen: false } },
      { t: "message", id: "u2", role: "user", text: "sent from the CLI", images: 0 },
      { t: "turn.end", ok: true, durationMs: 1, costUsd: null },
    ];
    render(<ChatTimeline events={events} />);
    const marks = screen.getAllByText("Sent from outside this window");
    expect(marks).toHaveLength(1);
    expect(marks[0]!.closest("[data-row]")?.textContent).toContain("sent from the CLI");
    expect(marks[0]!.getAttribute("title")).toBe("Not counted as your typed words");
  });

  it("a background task's notification and the compaction are small system rows, not your bubbles (arena r3 03 #1)", () => {
    const events = [
      { t: "turn", id: "u1", at: null },
      { t: "message", id: "u1", role: "user", text: "Run the audit", images: 0 },
      { t: "turn", id: "u2", at: null },
      { t: "notice", id: "u2", kind: "task", text: 'Agent "Audit" finished' },
      { t: "notice", id: "u3", kind: "compacted", text: "Conversation compacted here" },
    ] as AsEvent[];
    render(<ChatTimeline events={events} />);
    const task = screen.getByText('Agent "Audit" finished');
    expect(task.closest("[data-row=notice]")).toBeTruthy();
    expect(screen.getByText("Conversation compacted here").closest("[data-row=notice]")).toBeTruthy();
    expect(document.querySelectorAll("[data-row=notice]")).toHaveLength(2);
  });

  it("a clear is a divider: what the agent lost, what was carried; the rows above stay (D4, 2.2)", () => {
    const events = [
      { t: "turn", id: "u1", at: null },
      { t: "message", id: "u1", role: "user", text: "Before the clear", images: 0 },
      { t: "notice", id: "c1", kind: "cleared", text: "", carry: { kind: "handoff", pins: 2, automatic: true } },
      { t: "notice", id: "c2", kind: "cleared", text: "" },
      { t: "turn", id: "u2", at: null },
      { t: "message", id: "u2", role: "user", text: "After the clear", images: 0 },
    ] as AsEvent[];
    render(<ChatTimeline events={events} />);
    expect(screen.getByText("Before the clear")).toBeTruthy();
    expect(screen.getByText("After the clear")).toBeTruthy();
    const dividers = [...document.querySelectorAll("[data-row=notice][data-kind=cleared]")];
    expect(dividers).toHaveLength(2);
    expect(dividers[0]!.textContent).toContain("Context cleared here — the agent does not have what is above");
    expect(dividers[0]!.textContent).toContain("Carried over: handoff · 2 pinned messages · automatically");
    expect(dividers[1]!.textContent).toContain("Carried over: nothing");
  });

  it("a part gone from disk says so, never a silently shorter history (F9, 2.3)", () => {
    render(<ChatTimeline events={[{ t: "notice", id: "m1", kind: "part-missing", text: "" }] as AsEvent[]} />);
    expect(screen.getByText("An earlier part is no longer on disk").closest("[data-row=notice]")).toBeTruthy();
  });

  it("a running Task row asks for its worktree by the Task call's id, before the subagent's id is known (arena r2 04 F4)", () => {
    const events = [{ t: "subagent.started", id: "toolu_1", type: "general-purpose", description: "Phase 1" }] as AsEvent[];
    const worktreeOf = vi.fn((id: string) => (id === "toolu_1" ? "agent-a7" : null));
    render(<ChatTimeline events={events} on={{ worktreeOf }} />);
    expect(screen.getByText("agent-a7")).toBeTruthy();
  });

  it("an open approval offers allow once, always and deny only when the session is bridged", () => {
    const events = fx.stream as AsEvent[];
    const { unmount } = render(<ChatTimeline events={events} />);
    expect(screen.getByText(/Claude wants to change a file/)).toBeTruthy();
    expect(screen.queryByText("Allow once")).toBeNull();
    unmount();
    const approve = vi.fn();
    const deny = vi.fn();
    render(<ChatTimeline events={events} on={{ approve, deny }} />);
    // ↵ belongs to the composer; the card prints no key it does not answer to (7.6).
    expect(screen.getByText("Allow once").closest("button")!.textContent).not.toContain("↵");
    fireEvent.click(screen.getByText("Allow once"));
    fireEvent.click(screen.getByText("Always: accept edits for this session"));
    fireEvent.click(screen.getByText("Deny"));
    expect(approve.mock.calls.map((c) => c[1])).toEqual([false, true]);
    expect(deny).toHaveBeenCalledTimes(1);
    expect(screen.getByText("Same rule as the terminal prompt · never bypassed")).toBeTruthy();
  });

  it("a subagent with a worktree from its hook shows the violet badge; without one, none", () => {
    const ev = fx.transcript as AsEvent[];
    const agentId = (ev.find((e) => e.t === "subagent.finished") as { agentId?: string }).agentId!;
    const { unmount } = render(<ChatTimeline events={ev} on={{ worktreeOf: (id) => (id === agentId ? "es-migrate" : null) }} />);
    expect(screen.getByText("es-migrate")).toBeTruthy();
    unmount();
    render(<ChatTimeline events={ev} />);
    expect(screen.queryByText("es-migrate")).toBeNull();
  });

  it("an empty session says so", () => {
    render(<ChatTimeline events={[]} />);
    expect(screen.getByText("Nothing in this session yet.")).toBeTruthy();
  });
});


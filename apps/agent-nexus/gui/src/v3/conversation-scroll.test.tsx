/** road-to-a-window-that-keeps-its-conversation AC2: reading back past a clear in the window.
 *  The newest page holds only the part after the clear; loading earlier turns brings in the divider
 *  (what the agent lost, what was carried) and the earlier part above it, in one history. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ChatTimeline, earlierLabel } from "./chat.js";
import { useTimeline, type TimelineRead } from "./adapter/useTimeline.js";
import { useBridge, type BridgeDeps } from "./adapter/useBridge.js";
import type { AsEvent } from "./timeline.js";

afterEach(cleanup);

const chain: AsEvent[] = [
  { t: "turn", id: "t1", at: null },
  { t: "message", id: "a1", role: "user", text: "plan the migration", images: 0 },
  { t: "message", id: "a2", role: "assistant", text: "three steps, first the schema", images: 0 },
  { t: "turn.end", ok: true, durationMs: 1, costUsd: null },
  { t: "notice", id: "cleared:claude/work/b", kind: "cleared", text: "", carry: { kind: "note", pins: 1 } },
  { t: "turn", id: "t2", at: null },
  { t: "message", id: "c1", role: "user", text: "continue with step two", images: 0 },
  { t: "message", id: "c2", role: "assistant", text: "step two done", images: 0 },
  { t: "turn.end", ok: true, durationMs: 1, costUsd: null },
] as AsEvent[];

/** The CLI's paging over the whole chain (one index space, `timeline --before`). */
const TIP_FROM = 5;
const read = vi.fn(async (_key: string, at?: { before?: number; from?: number }) => {
  const end = at?.before ?? chain.length;
  const from = at?.from ?? (at?.before !== undefined ? 0 : TIP_FROM);
  return { events: chain.slice(from, end), from, earlierPrompts: from === 0 ? 0 : 1, version: null, newerThanFixtures: false };
}) as unknown as TimelineRead;

function Chat() {
  const tl = useTimeline("claude/work/c", read);
  return <ChatTimeline events={tl.events} earlier={tl.earlier} />;
}

/** The live chat, wired as ChatView wires it: `earlier` loads through the bridge's history (`timeline --before`). */
const history = vi.fn(async (_key: string, before?: number) => {
  const end = before ?? chain.length;
  const from = before === undefined ? TIP_FROM : 0;
  return { events: chain.slice(from, end), from, earlierPrompts: from === 0 ? 0 : 1 };
});
const deps: BridgeDeps = { history: history as unknown as BridgeDeps["history"], open: vi.fn(async () => ({ send: async () => {}, kill: async () => {} })) };
function LiveChat() {
  const b = useBridge({ key: "claude/work/c", mode: "default" }, deps);
  return <ChatTimeline events={b.events} earlier={b.earlier ? { prompts: b.earlier.prompts, load: b.loadEarlier, all: b.allEvents } : null} />;
}

describe("a conversation read back across a clear (AC2)", () => {
  it("loading earlier turns crosses the divider into the earlier part; the divider says what was carried", async () => {
    render(<Chat />);
    await act(async () => void (await Promise.resolve()));
    expect(await screen.findByText("step two done")).toBeTruthy();
    expect(screen.queryByText("plan the migration")).toBeNull();
    expect(document.querySelector("[data-row=notice][data-kind=cleared]")).toBeNull();

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: new RegExp(earlierLabel(1)) })));
    const earlierMsg = await screen.findByText("plan the migration");
    const divider = document.querySelector("[data-row=notice][data-kind=cleared]")!;
    expect(divider).toBeTruthy();
    expect(divider.textContent).toContain("Context cleared here — the agent does not have what is above");
    expect(divider.textContent).toContain("Carried over: note · 1 pinned message");
    const later = screen.getByText("continue with step two");
    // One history, oldest first: the earlier part above the divider, the later part below.
    expect(earlierMsg.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(divider.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("the live chat (bridge history) crosses the divider the same way", async () => {
    render(<LiveChat />);
    expect(await screen.findByText("step two done")).toBeTruthy();
    expect(document.querySelector("[data-row=notice][data-kind=cleared]")).toBeNull();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: new RegExp(earlierLabel(1)) })));
    const earlierMsg = await screen.findByText("plan the migration");
    const divider = document.querySelector("[data-row=notice][data-kind=cleared]")!;
    expect(divider.textContent).toContain("Carried over: note · 1 pinned message");
    expect(history).toHaveBeenLastCalledWith("claude/work/c", TIP_FROM);
    expect(earlierMsg.compareDocumentPosition(divider) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(divider.compareDocumentPosition(screen.getByText("continue with step two")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

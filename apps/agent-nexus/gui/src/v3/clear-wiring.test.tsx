/** The chat view's side of clear context: /clear and /compact in the composer, the pins on messages, the handle it publishes. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";

const { listPins, pinMessage, carryPlan, carryPrepare } = vi.hoisted(() => ({
  carryPrepare: vi.fn(async (_k: string, kind: string) => ({ kind })),
  listPins: vi.fn(async (_key: string) => [] as { id: string; key: string; tokens: number }[]),
  pinMessage: vi.fn(async (_key: string, _id: string, _on: boolean) => {}),
  carryPlan: vi.fn(async () => ({ ladder: [], chosen: "none", pins: [], budget: { tokens: 0, used: 0 } })),
}));
vi.mock("../ipc.js", async (orig) => ({ ...(await orig<typeof import("../ipc.js")>()), listPins, pinMessage, carryPlan, carryPrepare }));

import { ChatView } from "./chatview.js";
import { ClearDialogHost } from "./clear-dialog.js";
import { chatHandleOf, closeClearDialog, forgetChats, usePins } from "./clear-context.js";
import { CliLacksCommand } from "../ipc.js";
import { Pinnable } from "./pin-button.js";
import type { Chat } from "./adapter/chats.js";
import type { AsEvent } from "./timeline.js";

const KEY = "claude/work/s1";
const history: AsEvent[] = [
  { t: "turn", id: "t1", at: null },
  { t: "message", id: "m-user", role: "user", text: "keep the API stable", images: 0 },
  { t: "message", id: "m-asst", role: "assistant", text: "Understood.", images: 0 },
  { t: "turn.end", ok: true, durationMs: 10, costUsd: null },
];

function chat(over: Partial<Chat> & { command?: (c: object) => void } = {}): Chat {
  return {
    events: history,
    live: 0,
    status: "ready",
    error: null,
    queued: 0,
    mode: "default",
    session: { key: KEY, model: "claude-opus-5", commands: ["compact", "clear"] },
    earlier: null,
    stale: new Set(),
    turnOpen: false,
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
  } as Chat;
}
const enter = (text: string) => {
  const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: text, selectionStart: text.length } });
  fireEvent.keyDown(box, { key: "Enter" });
  return box;
};

beforeEach(() => {
  listPins.mockReset().mockImplementation(async () => []);
  pinMessage.mockReset().mockImplementation(async () => {});
});
afterEach(() => {
  cleanup();
  forgetChats();
  closeClearDialog();
});

/** The one status line that is not the mic element's own live region. */
const notMic = () => {
  const all = screen.getAllByRole("status").filter((el) => !el.closest("[data-mic-state]"));
  expect(all).toHaveLength(1);
  return all[0]!;
};

describe("/clear and /compact in the chat composer (3.2)", () => {
  it("/compact runs the bridge command and is never sent as a message", () => {
    const command = vi.fn();
    const c = chat({ command });
    render(<ChatView b={c} sessionKey={KEY} />);
    enter("/compact ");
    expect(command).toHaveBeenCalledWith({ cmd: "compact" });
    expect(c.send).not.toHaveBeenCalled();
  });

  it("/clear opens the dialog instead of sending, and the dialog's confirm clears over the bridge", async () => {
    const command = vi.fn();
    const c = chat({ command });
    render(
      <>
        <ChatView b={c} sessionKey={KEY} />
        <ClearDialogHost s={{ key: KEY, contextPct: 70 }} />
      </>,
    );
    enter("/clear ");
    expect(c.send).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Clear context" }));
    // The plan could not be read here: only "without carry-over" is on offer, and it clears.
    await waitFor(() => expect(command).toHaveBeenCalledWith({ cmd: "clear", carry: { kind: "none" } }));
  });

  it("with a turn running it says one sentence, sends nothing and queues nothing", () => {
    const command = vi.fn();
    const running = chat({ command, turnOpen: true, events: [{ t: "turn", id: "t2", at: null }] as AsEvent[] });
    render(<ChatView b={running} sessionKey={KEY} />);
    enter("/clear ");
    expect(notMic().textContent).toMatch(/A turn is running/);
    expect(command).not.toHaveBeenCalled();
    expect(running.send).not.toHaveBeenCalled();
  });

  it("queued messages, an open approval and a running subagent each have their own sentence", () => {
    const command = vi.fn();
    const sentence = (c: Chat) => {
      cleanup();
      render(<ChatView b={c} sessionKey={KEY} />);
      enter("/compact ");
      return notMic().textContent ?? "";
    };
    expect(sentence(chat({ command, queued: 2 }))).toMatch(/waiting in the queue/);
    expect(sentence(chat({ command, events: [...history, { t: "approval.requested", id: "a1", tool: "Bash", summary: "ls", input: {} }] as AsEvent[] }))).toMatch(/approval is waiting/);
    expect(sentence(chat({ command, events: [...history, { t: "subagent.started", id: "s1", type: "x", description: "d" }] as AsEvent[] }))).toMatch(/Subagents are still running/);
    expect(command).not.toHaveBeenCalled();
  });

  it("/clear typed in the composer reaches command and is never sent as text (AC3)", async () => {
    const command = vi.fn();
    const c = chat({ command });
    render(<ChatView b={c} sessionKey={KEY} />);
    enter("/clear");
    expect(c.send).not.toHaveBeenCalled();
    enter("/compact");
    expect(command).toHaveBeenCalledWith({ cmd: "compact" });
    expect(c.send).not.toHaveBeenCalled();
  });

  it("a refusal or failure the bridge reported is one line in the chat; the chat stays as it was (AC4)", () => {
    const refused = chat({ command: vi.fn(), notice: { text: "A turn is running. Wait for it to end or stop it, then try again.", error: false } } as never);
    render(<ChatView b={refused} sessionKey={KEY} />);
    expect(notMic().textContent).toMatch(/A turn is running/);
    cleanup();
    render(<ChatView b={chat({ command: vi.fn(), notice: { text: "The chat could not be cleared: no space", error: true } } as never)} sessionKey={KEY} />);
    expect(screen.getByRole("alert").textContent).toMatch(/could not be cleared: no space/);
    expect(screen.getByLabelText("Message")).toBeTruthy();
  });

  it("a Codex chat keeps /clear as text: clearing is Claude's for now", () => {
    const c = chat({ session: { key: "codex/work/t1", model: "gpt-5", commands: [] }, command: vi.fn() });
    render(<ChatView b={c} sessionKey="codex/work/t1" />);
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "/clear ", selectionStart: 7 } });
    fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter" });
    expect(c.send).toHaveBeenCalledWith("/clear", []);
  });

  it("publishes its handle by key for the chip, withdraws it when the chat goes", () => {
    const { unmount } = render(<ChatView b={chat({ command: vi.fn(), queued: 1 })} sessionKey="claude/work/tab" />);
    expect(chatHandleOf("claude/work/tab")).toMatchObject({ ready: true, work: { queued: 1, turn: false } });
    // a new chat is also known by the key its agent names
    expect(chatHandleOf(KEY)).not.toBeNull();
    unmount();
    expect(chatHandleOf("claude/work/tab")).toBeNull();
    expect(chatHandleOf(KEY)).toBeNull();
  });

  it("a mounted chat's published handle carries the chat's own command: the 5.2 auto-clear reaches the bridge through it", () => {
    const command = vi.fn();
    render(<ChatView b={chat({ command })} sessionKey={KEY} />);
    chatHandleOf(KEY)!.command({ cmd: "clear", carry: { kind: "none", automatic: true } });
    expect(command).toHaveBeenCalledWith({ cmd: "clear", carry: { kind: "none", automatic: true } });
  });

  it("a bridge that cannot take the command yet publishes nothing: /clear then stays text", () => {
    const c = chat();
    render(<ChatView b={c} sessionKey={KEY} />);
    expect(chatHandleOf(KEY)).toBeNull();
  });
});

describe("pins on messages (4.4)", () => {
  it("each user and assistant message has a pin control that pins by message id, and reads the CLI back", async () => {
    listPins.mockResolvedValueOnce([]).mockResolvedValue([{ id: "m-user", key: KEY, tokens: 12 }]);
    render(<ChatView b={chat()} sessionKey={KEY} />);
    const pins = await screen.findAllByRole("button", { name: "Pin to carry over" });
    expect(pins).toHaveLength(2);
    await act(async () => void fireEvent.click(pins[0]!));
    expect(pinMessage).toHaveBeenCalledWith(KEY, "m-user", true);
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Unpin" })).toHaveLength(1));
  });

  it("pins name the part a message came from (review 9); without one, the chat's current key", async () => {
    const events: AsEvent[] = [
      { t: "turn", id: "t1", at: null },
      { t: "message", id: "m-old", role: "user", text: "from before the clear", images: 0, part: "claude/work/s0" } as AsEvent,
      { t: "message", id: "m-new", role: "assistant", text: "after", images: 0 },
      { t: "turn.end", ok: true, durationMs: 10, costUsd: null },
    ];
    render(<ChatView b={chat({ events })} sessionKey={KEY} />);
    const pins = await screen.findAllByRole("button", { name: "Pin to carry over" });
    await act(async () => void fireEvent.click(pins[0]!));
    expect(pinMessage).toHaveBeenCalledWith("claude/work/s0", "m-old", true);
    await act(async () => void fireEvent.click(screen.getAllByRole("button", { name: /Pin to carry over|Unpin/ })[1]!));
    expect(pinMessage).toHaveBeenCalledWith(KEY, "m-new", true);
  });

  it("a live message with a local id has no pin button (it has no transcript id yet)", async () => {
    const events: AsEvent[] = [
      { t: "turn", id: "t1", at: null },
      { t: "message", id: "local-123", role: "user", text: "just typed", images: 0 },
      { t: "message", id: "m-asst", role: "assistant", text: "ok", images: 0 },
    ];
    render(<ChatView b={chat({ events })} sessionKey={KEY} />);
    expect(await screen.findAllByRole("button", { name: "Pin to carry over" })).toHaveLength(1);
  });

  it("is only a wrapper when there is something to pin with: other rows and a missing handler draw as before", () => {
    const { container, rerender } = render(<Pinnable row={{ k: "tool", id: "x" }} pin={{ pinned: new Set(), toggle: vi.fn() }}>text</Pinnable>);
    expect(container.innerHTML).toBe("text");
    rerender(<Pinnable row={{ k: "user", id: "x" }}>text</Pinnable>);
    expect(container.innerHTML).toBe("text");
  });
});

/** A promise the test settles by hand. */
function later<T>() {
  let ok!: (v: T) => void;
  let no!: (e: unknown) => void;
  const p = new Promise<T>((a, b) => ((ok = a), (no = b)));
  return { p, ok, no };
}
type Pins = { id: string; key: string; tokens: number }[];
const lacks = (c: string) => new CliLacksCommand(c);

describe("pins against an older CLI (older-cli.ts `pin`, `pins`)", () => {
  it("nothing is offered until the first read answered: a toggle before it draws and sends nothing", async () => {
    const first = later<Pins>();
    listPins.mockImplementationOnce(() => first.p);
    const { result } = renderHook(() => usePins(KEY));
    expect(result.current.available).toBe(false);
    act(() => result.current.toggle("m-user"));
    expect([...result.current.pinned]).toEqual([]);
    expect(pinMessage).not.toHaveBeenCalled();
    await act(async () => first.ok([]));
    expect(result.current.available).toBe(true);
  });

  it("a successful read for another conversation offers pins again after a CLI said it lacks them", async () => {
    listPins.mockImplementation(async (k: string) => {
      if (k === "claude/work/a") throw lacks("pins");
      return [];
    });
    const { result, rerender } = renderHook(({ k }) => usePins(k), { initialProps: { k: "claude/work/a" } });
    await waitFor(() => expect(listPins).toHaveBeenCalledWith("claude/work/a"));
    await act(async () => {});
    expect(result.current.available).toBe(false);
    rerender({ k: "claude/work/b" });
    await waitFor(() => expect(result.current.available).toBe(true));
  });

  it("a late answer to chat A's toggle does not touch chat B's pins or availability", async () => {
    const pin = later<void>();
    listPins.mockImplementation(async (k: string) => (k === "claude/work/b" ? [{ id: "b1", key: k, tokens: 2 }] : []));
    pinMessage.mockImplementationOnce(() => pin.p);
    const { result, rerender } = renderHook(({ k }) => usePins(k), { initialProps: { k: "claude/work/a" } });
    await waitFor(() => expect(result.current.available).toBe(true));
    act(() => result.current.toggle("a1"));
    rerender({ k: "claude/work/b" });
    await waitFor(() => expect([...result.current.pinned]).toEqual(["b1"]));
    // A's CLI answers late that it lacks `pin`: B is not told so, and keeps what it read.
    await act(async () => pin.no(lacks("pin")));
    expect(result.current.available).toBe(true);
    expect([...result.current.pinned]).toEqual(["b1"]);
  });

  it("a late read-back of chat A's toggle does not overwrite chat B's pins", async () => {
    const back = later<Pins>();
    listPins.mockImplementation(async (k: string) => (k === "claude/work/b" ? [{ id: "b1", key: k, tokens: 2 }] : []));
    const { result, rerender } = renderHook(({ k }) => usePins(k), { initialProps: { k: "claude/work/a" } });
    await waitFor(() => expect(result.current.available).toBe(true));
    listPins.mockImplementationOnce(() => back.p);
    await act(async () => result.current.toggle("a1"));
    await waitFor(() => expect(listPins).toHaveBeenCalledTimes(2));
    rerender({ k: "claude/work/b" });
    await waitFor(() => expect([...result.current.pinned]).toEqual(["b1"]));
    await act(async () => back.ok([{ id: "a1", key: "claude/work/a", tokens: 1 }]));
    expect([...result.current.pinned]).toEqual(["b1"]);
  });

  it("ChatView draws no pin control while the CLI lacks `pins`, and draws it with one that has it", async () => {
    listPins.mockImplementation(async () => {
      throw lacks("pins");
    });
    render(<ChatView b={chat()} sessionKey={KEY} />);
    await waitFor(() => expect(listPins).toHaveBeenCalled());
    await act(async () => {});
    expect(screen.queryAllByRole("button", { name: "Pin to carry over" })).toHaveLength(0);
    expect(screen.getByText("keep the API stable")).toBeTruthy();
    cleanup();
    listPins.mockImplementation(async () => []);
    render(<ChatView b={chat()} sessionKey={KEY} />);
    expect(await screen.findAllByRole("button", { name: "Pin to carry over" })).toHaveLength(2);
  });
});

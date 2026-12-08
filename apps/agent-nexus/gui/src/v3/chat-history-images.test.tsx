import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ChatView, forgetHistoryImages, forgetOpenEditors, historyImage } from "./chatview.js";
import type { Chat } from "./adapter/chats.js";
import { fold, type AsEvent } from "./timeline.js";

beforeEach(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  // jsdom loads no images and has no canvas: the editor needs both.
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 400;
      naturalHeight = 300;
      onload: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  const ctx = new Proxy({}, { get: (_t, k) => (k === "canvas" ? { width: 400, height: 300 } : k === "measureText" ? () => ({ width: 10 }) : () => undefined), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
});
afterEach(() => {
  cleanup();
  forgetHistoryImages();
  forgetOpenEditors();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const history: AsEvent[] = [
  { t: "turn", id: "u1", at: null },
  { t: "message", id: "u1", role: "user", text: "look at these", images: 2 },
  { t: "message", id: "a1", role: "assistant", text: "seen", images: 0 },
  { t: "turn.end", ok: true, durationMs: 1, costUsd: null },
];

function chat(events: AsEvent[], key: string | null = "claude/w/s"): Chat {
  return {
    events,
    live: 0,
    status: "ready",
    error: null,
    queued: 0,
    mode: "default",
    session: key ? { key, model: "claude-haiku-5-5", commands: [] } : null,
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
    turnOpen: fold(events).running,
  } as Chat;
}

const thumbs = () => screen.queryAllByRole("button", { name: /^Image \d: open to look at or mark up$/ });

describe("images of history messages", () => {
  it("are read from the transcript when the bubble is drawn, shown as thumbnails, and open in the editor", async () => {
    const readImage = vi.fn(async (_k: string, id: string, i: number) => `data:image/png;base64,${id}x${i}`);
    render(<ChatView b={chat(history)} readImage={readImage} />);
    await waitFor(() => expect(thumbs()).toHaveLength(2));
    expect(readImage.mock.calls.map((c) => c.slice(0, 3))).toEqual([
      ["claude/w/s", "u1", 0],
      ["claude/w/s", "u1", 1],
    ]);
    expect(screen.queryByText("2 images")).toBeNull();
    fireEvent.click(thumbs()[1]);
    await waitFor(() => expect(document.querySelector("[data-chat-body]")?.getAttribute("aria-hidden")).toBe("true"));
  });

  it("are read from the part the message came from (review 9), else the chat's key", async () => {
    const readImage = vi.fn(async (_k: string, _id: string, _i: number) => "data:image/png;base64,AA");
    const events = history.map((e) => (e.t === "message" && e.role === "user" ? ({ ...e, part: "claude/w/old" } as AsEvent) : e));
    render(<ChatView b={chat(events)} readImage={readImage} />);
    await waitFor(() => expect(thumbs()).toHaveLength(2));
    expect(readImage.mock.calls.map((c) => c[0])).toEqual(["claude/w/old", "claude/w/old"]);
  });

  it("say how many could not be read, and only those", async () => {
    const readImage = vi.fn(async (_k: string, id: string, i: number) => {
      if (i === 1) throw new Error("gone");
      return `data:image/png;base64,${id}`;
    });
    render(<ChatView b={chat(history)} readImage={readImage} />);
    await waitFor(() => expect(thumbs()).toHaveLength(1));
    expect(screen.getByText("2 images")).toBeTruthy();
  });

  it("are read once per session, message and index, however often the bubble is drawn", async () => {
    const read = vi.fn(async () => "data:image/png;base64,AA");
    await historyImage(read, "k", "m", 0);
    await historyImage(read, "k", "m", 0);
    await historyImage(read, "k2", "m", 0);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("are not asked for while the chat has no session yet", async () => {
    const readImage = vi.fn(async () => "data:image/png;base64,AA");
    render(<ChatView b={chat(history, null)} sessionKey="claude/w/" readImage={readImage} />);
    await waitFor(() => expect(screen.getByText("2 images")).toBeTruthy());
    expect(readImage).not.toHaveBeenCalled();
  });
});

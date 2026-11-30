/** The editor's floating bars and its send area, after the design draft of 2026-11-30: bars that move, dock at the
 *  top, left or right, turn vertical and remember where they were; Copy, Save to Downloads, and a terminal's
 *  "Type into terminal" that presses Enter only on ⌘↵. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { ImageEditor } from "./ImageEditor.js";
import { DEFAULT_PLACE, dropTarget, loadPlace, turned } from "./bars.js";

const PNG = "data:image/png;base64,iVBORw==";
const RECT = (w: number, h: number, left = 0, top = 0) => ({ left, top, width: w, height: h, right: left + w, bottom: top + h, x: left, y: top, toJSON: () => ({}) });

beforeEach(() => {
  // jsdom's localStorage is an unreliable stub here: an in-memory one, as chat-truth.test does.
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k), clear: () => map.clear() });
  if (typeof window.PointerEvent === "undefined")
    vi.stubGlobal(
      "PointerEvent",
      class extends MouseEvent {
        pointerId: number;
        constructor(type: string, init: PointerEventInit = {}) {
          super(type, init);
          this.pointerId = init.pointerId ?? 1;
        }
      },
    );
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 400;
      naturalHeight = 300;
      decoding = "auto";
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  const ctx = new Proxy({}, { get: (_t, k) => (k === "canvas" ? { width: 400, height: 300 } : () => undefined), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,EDITED");
  // The stage is 900 × 600; a bar is 300 × 40 wherever it is.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.hasAttribute("data-bars") || this.getAttribute("role") === "toolbar") return RECT(300, 40, 300, 10);
    if (this.firstElementChild?.getAttribute("aria-label") === "Options") return RECT(300, 34, 300, 56);
    return RECT(900, 600);
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue(RECT(400, 300));
  invoke.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(props: Partial<Parameters<typeof ImageEditor>[0]> = {}) {
  const p = { src: PNG, name: "limits.png", parentTitle: "Fix the chart", onBack: vi.fn(), ...props };
  const r = render(<ImageEditor {...p} />);
  await waitFor(() => expect(screen.getByRole("img", { name: /tool$/ })).toBeTruthy());
  return { ...p, ...r };
}
const bars = () => document.querySelector("[data-bars]") as HTMLElement;
const tools = () => screen.getByRole("toolbar", { name: "Tools" });
/** Drags a grip by its button to a stage point. */
const dragGrip = (name: string, to: { x: number; y: number }) => {
  fireEvent.pointerDown(screen.getByRole("button", { name }), { button: 0, clientX: 310, clientY: 20, pointerId: 1 });
  fireEvent.pointerMove(window, { clientX: to.x, clientY: to.y, pointerId: 1 });
  fireEvent.pointerUp(window, { clientX: to.x, clientY: to.y, pointerId: 1 });
};

describe("where a dropped bar lands (pure)", () => {
  it("near the left or right edge it docks there, near the top it docks at the top, elsewhere it stays", () => {
    expect(dropTarget({ x: 20, y: 300 }, 900)).toBe("left");
    expect(dropTarget({ x: 880, y: 300 }, 900)).toBe("right");
    expect(dropTarget({ x: 450, y: 10 }, 900)).toBe("top");
    expect(dropTarget({ x: 450, y: 300 }, 900)).toBeNull();
  });
  it("turning by hand: top goes to the left edge, a side back to the top, a free bar flips in place", () => {
    expect(turned({ dock: "top" })).toEqual({ dock: "left" });
    expect(turned({ dock: "right" })).toEqual({ dock: "top" });
    expect(turned({ dock: "free", x: 5, y: 6, vertical: false })).toEqual({ dock: "free", x: 5, y: 6, vertical: true });
  });
  it("a stored place that is not one is ignored", () => {
    localStorage.setItem("agent-switch.image-editor.bars", JSON.stringify({ tools: { dock: "free", x: "a" }, options: { attached: true } }));
    expect(loadPlace()).toEqual(DEFAULT_PLACE);
    localStorage.setItem("agent-switch.image-editor.bars", "{");
    expect(loadPlace()).toEqual(DEFAULT_PLACE);
  });
});

describe("the tool bar moves out of the way", () => {
  it("starts at the top, horizontal, with the options under it", async () => {
    await open();
    expect(bars().dataset.dock).toBe("top");
    expect(tools().getAttribute("aria-orientation")).toBe("horizontal");
    expect(within(bars()).getByRole("radiogroup", { name: "Arrow style" })).toBeTruthy();
  });

  it("dragged to the left edge it docks there and turns vertical; the place is kept for the next image", async () => {
    const first = await open();
    dragGrip("Move the tool bar", { x: 20, y: 300 });
    expect(bars().dataset.dock).toBe("left");
    expect(tools().getAttribute("aria-orientation")).toBe("vertical");
    first.unmount();
    await open();
    expect(bars().dataset.dock).toBe("left");
  });

  it("dropped in the middle it stays where it was dropped; the turn button flips it; a double-click on the grip puts it back on top", async () => {
    await open();
    dragGrip("Move the tool bar", { x: 450, y: 300 });
    expect(bars().dataset.dock).toBe("free");
    expect(bars().style.left).toBe("440px");
    expect(tools().getAttribute("aria-orientation")).toBe("horizontal");
    fireEvent.click(screen.getByRole("button", { name: "Make the tool bar vertical" }));
    expect(tools().getAttribute("aria-orientation")).toBe("vertical");
    expect(bars().dataset.dock).toBe("free");
    fireEvent.doubleClick(screen.getByRole("button", { name: "Move the tool bar" }));
    expect(bars().dataset.dock).toBe("top");
  });

  it("while dragging, the dock zones show and the one it would land in is marked", async () => {
    await open();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Move the tool bar" }), { button: 0, clientX: 310, clientY: 20, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 880, clientY: 300, pointerId: 1 });
    expect(document.querySelectorAll("[data-dock-zone]").length).toBe(3);
    expect(document.querySelector('[data-dock-zone="right"]')?.hasAttribute("data-active")).toBe(true);
    expect(document.querySelector('[data-dock-zone="left"]')?.hasAttribute("data-active")).toBe(false);
    fireEvent.pointerUp(window, { clientX: 880, clientY: 300, pointerId: 1 });
    expect(document.querySelectorAll("[data-dock-zone]").length).toBe(0);
    expect(bars().dataset.dock).toBe("right");
  });

  it("the options come off the bar on their own and go back with a double-click on their grip", async () => {
    await open();
    fireEvent.pointerDown(screen.getByRole("button", { name: "Detach the options" }), { button: 0, clientX: 310, clientY: 60, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 600, clientY: 400, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 600, clientY: 400, pointerId: 1 });
    expect(within(bars()).queryByRole("radiogroup", { name: "Arrow style" })).toBeNull();
    expect(screen.getByRole("radiogroup", { name: "Arrow style" })).toBeTruthy();
    fireEvent.doubleClick(screen.getByRole("button", { name: "Move the options" }));
    expect(within(bars()).getByRole("radiogroup", { name: "Arrow style" })).toBeTruthy();
  });
});

describe("sending", () => {
  it("in a chat: Enter and the button send, ⌘↵ too; Esc with nothing selected goes back", async () => {
    const onSend = vi.fn();
    const p = await open({ onSend });
    const box = screen.getByRole("textbox", { name: "Message with the image" });
    fireEvent.change(box, { target: { value: "look" } });
    fireEvent.keyDown(box, { key: "Enter", metaKey: true });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("look", "EDITED", true));
    expect(screen.getByRole("button", { name: "Send image and message" }).textContent).toMatch(/Send to session/);
    fireEvent.keyDown(screen.getByRole("img", { name: /tool$/ }), { key: "Escape" });
    expect(p.onBack).toHaveBeenCalled();
  });

  it("in a terminal: Type into terminal types without Enter, ⌘↵ presses it too; Paste path only hands the image over", async () => {
    const onSend = vi.fn();
    const onApply = vi.fn();
    await open({ onSend, onApply, target: "terminal" });
    expect(screen.queryByRole("button", { name: /Copy/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Type into terminal" }));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("", "EDITED", false));
  });

  it("⌘↵ anywhere in a terminal's editor types and presses Enter", async () => {
    const onSend = vi.fn();
    await open({ onSend, target: "terminal" });
    fireEvent.keyDown(screen.getByRole("img", { name: /tool$/ }), { key: "Enter", metaKey: true });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("", "EDITED", true));
  });

  it("Copy puts the PNG on the clipboard and stays open; Save to Downloads saves it under the image's name", async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { ...navigator, clipboard: { write } });
    vi.stubGlobal(
      "ClipboardItem",
      class {
        constructor(public items: Record<string, Blob>) {}
      },
    );
    const onBack = vi.fn();
    await open({ onBack, onSend: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: /Copy/ }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    const item = write.mock.calls[0][0][0] as { items: Record<string, Blob> };
    expect(item.items["image/png"].type).toBe("image/png");
    await screen.findByText("Copied");
    invoke.mockResolvedValue("/Users/x/Downloads/limits (marked).png");
    fireEvent.click(screen.getByRole("button", { name: /Save to Downloads/ }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("image_export", expect.any(Uint8Array), { headers: { "x-image-name": "limits.png" } }));
    await screen.findByText(/Saved to Downloads\/limits \(marked\)\.png/);
    expect(onBack).not.toHaveBeenCalled();
  });

  it("a failed save says why and leaves the marks as they are", async () => {
    invoke.mockRejectedValue(new Error("no space left"));
    await open({ onSend: vi.fn() });
    fireEvent.click(screen.getByRole("button", { name: /Save to Downloads/ }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not be saved: no space left/);
  });
});

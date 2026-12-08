/** The image editor (owner, 2026-11-29): an attached image opened as a sub-view of the tab, marked up with
 *  marks that stay editable objects, and sent with a message. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ImageEditor } from "./ImageEditor.js";
import { ChatView, forgetOpenEditors } from "../chatview.js";
import { Bubble } from "../chat.js";
import type { Chat } from "../adapter/chats.js";

const PNG = "data:image/png;base64,iVBORw==";

// jsdom loads no images and has no 2D canvas: an image that loads at 400×300, and a canvas that records.
beforeEach(() => {
  // jsdom has no PointerEvent: without one, pointer events arrive without button and coordinates.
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
  // Shown at 1:1, so a client point is the image point.
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => {
  cleanup();
  forgetOpenEditors();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const canvas = () => screen.getByRole("img", { name: /tool$/ }) as HTMLCanvasElement;
const ptr = (x: number, y: number, extra: Record<string, unknown> = {}) => ({ button: 0, clientX: x, clientY: y, pointerId: 1, ...extra });
const drag = (from: [number, number], to: [number, number], on: Element = canvas()) => {
  fireEvent.pointerDown(on, ptr(...from));
  fireEvent.pointerMove(canvas(), ptr((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
  fireEvent.pointerMove(canvas(), ptr(...to));
  fireEvent.pointerUp(canvas(), ptr(...to));
};
const click = (x: number, y: number) => {
  fireEvent.pointerDown(canvas(), ptr(x, y));
  fireEvent.pointerUp(canvas(), ptr(x, y));
};
const handle = (h: string) => document.querySelector(`[data-handle="${h}"]`) as SVGElement | null;
/** Where a box handle's centre is (handles are 9 image px at 1:1). */
const at = (h: string) => {
  const el = handle(h);
  if (!el) return null;
  return el.tagName === "circle" ? [Number(el.getAttribute("cx")), Number(el.getAttribute("cy"))] : [Number(el.getAttribute("x")) + 4.5, Number(el.getAttribute("y")) + 4.5];
};
const btn = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const key = (k: string, extra: Record<string, unknown> = {}) => fireEvent.keyDown(canvas(), { key: k, ...extra });

async function open(props: Partial<Parameters<typeof ImageEditor>[0]> = {}) {
  const p = { src: PNG, name: "shot.png", parentTitle: "Fix the chart", onBack: vi.fn(), ...props };
  render(<ImageEditor {...p} />);
  await waitFor(() => expect(canvas()).toBeTruthy());
  return p;
}

describe("ImageEditor — a sub-view of the tab", () => {
  it("renders in place with the sub-view bar, not as a dialog; Back returns at once when nothing was drawn", async () => {
    const p = await open();
    expect(screen.getByRole("region", { name: "Edit image shot.png" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[data-subview-bar]")).toBeTruthy();
    // The keyboard lands on the image, so shortcuts work without a click first — once it has loaded, which a slow
    // runner reaches a moment after the canvas appears.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Image canvas")));
    fireEvent.click(btn("Back to Fix the chart"));
    expect(p.onBack).toHaveBeenCalledTimes(1);
  });

  it("with marks drawn, Back asks first: Keep editing stays, Discard marks leaves", async () => {
    const p = await open();
    drag([50, 50], [150, 120]);
    fireEvent.click(btn("Back to Fix the chart"));
    expect(p.onBack).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/Leave without your marks/);
    fireEvent.click(btn("Keep editing"));
    expect(screen.queryByText(/Leave without your marks/)).toBeNull();
    fireEvent.click(btn("Back to Fix the chart"));
    fireEvent.click(btn("Discard marks"));
    expect(p.onBack).toHaveBeenCalledTimes(1);
  });

  it("every tool has a name and a key; letters pick tools, never while typing a message", async () => {
    await open({ onSend: vi.fn() });
    for (const name of ["Select", "Arrow", "Rectangle", "Ellipse", "Line", "Pen", "Highlighter", "Text", "Numbered step", "Pixelate", "Blur", "Spotlight", "Crop"]) expect(btn(name)).toBeTruthy();
    expect(btn("Arrow").getAttribute("aria-pressed")).toBe("true");
    key("x");
    expect(btn("Pixelate").getAttribute("aria-pressed")).toBe("true");
    fireEvent.keyDown(screen.getByLabelText("Message with the image"), { key: "r" });
    expect(btn("Pixelate").getAttribute("aria-pressed")).toBe("true");
    key("v");
    expect(btn("Select").getAttribute("aria-pressed")).toBe("true");
  });
});

describe("marks stay editable objects", () => {
  it("a drawn box is selected; it is moved by dragging, resized by a handle, and undo / redo step through both", async () => {
    await open();
    key("r");
    drag([50, 50], [150, 120]);
    expect(screen.getByRole("status").textContent).toMatch(/^Rectangle \(1 of 1\) selected/);

    key("v");
    expect(at("nw")).toEqual([50, 50]);
    expect(at("se")).toEqual([150, 120]);
    drag([50, 80], [70, 100]); // grabbed by its left edge
    expect(at("nw")).toEqual([70, 70]);

    drag([170, 140], [200, 160], handle("se")!);
    expect(at("se")).toEqual([200, 160]);
    expect(at("nw")).toEqual([70, 70]);

    fireEvent.click(btn(/^Undo/));
    expect(at("se")).toEqual([170, 140]);
    fireEvent.click(btn(/^Undo/));
    expect(at("nw")).toEqual([50, 50]);
    key("z", { shiftKey: true, metaKey: true });
    expect(at("nw")).toEqual([70, 70]);
    key("z", { metaKey: true });
    expect(at("nw")).toEqual([50, 50]);
  });

  it("clicking an empty spot deselects, clicking a mark selects it; Delete removes it and undo brings it back", async () => {
    await open();
    drag([20, 20], [200, 20]); // an arrow
    key("v");
    expect(at("a")).toEqual([20, 20]);
    click(300, 250);
    expect(handle("a")).toBeNull();
    click(100, 21);
    expect(at("b")).toEqual([200, 20]);
    key("Delete");
    expect(handle("a")).toBeNull();
    click(100, 21);
    expect(handle("a")).toBeNull(); // gone: nothing to select
    key("z", { metaKey: true });
    click(100, 21);
    expect(at("a")).toEqual([20, 20]);
    key("Backspace");
    expect(handle("a")).toBeNull();
  });

  it("an arrow is reshaped by its end points, and arrow keys nudge the selection", async () => {
    await open();
    drag([20, 20], [200, 20]);
    key("v");
    drag([200, 20], [220, 90], handle("b")!);
    expect(at("a")).toEqual([20, 20]);
    expect(at("b")).toEqual([220, 90]);
    key("ArrowRight");
    key("ArrowDown", { shiftKey: true });
    expect(at("a")).toEqual([21, 30]);
  });

  it("with a drawing tool, a mark just drawn does not take the next drag: a second arrow starts on the first one's tip", async () => {
    await open();
    drag([20, 20], [200, 20]);
    // No handles to catch the press: only the outline shows while a drawing tool is active.
    expect(handle("b")).toBeNull();
    drag([200, 20], [250, 80]);
    key("v");
    expect(at("a")).toEqual([200, 20]); // the new arrow, selected
    expect(at("b")).toEqual([250, 80]);
    click(100, 21);
    expect(at("a")).toEqual([20, 20]); // the first arrow, unchanged
    expect(at("b")).toEqual([200, 20]);
  });

  it("⌘ held picks and moves a mark with any tool; a mark picked on purpose is then dragged by its stroke or handles", async () => {
    await open();
    key("r");
    drag([50, 50], [150, 120]);
    drag([50, 80], [60, 90], canvas()); // without ⌘, on its edge: a new box, not a move
    fireEvent.pointerDown(canvas(), ptr(150, 80, { metaKey: true }));
    fireEvent.pointerMove(canvas(), ptr(160, 90, { metaKey: true }));
    fireEvent.pointerUp(canvas(), ptr(160, 90, { metaKey: true }));
    expect(at("nw")).toEqual([60, 60]); // the first box, moved, its handles live under the Rectangle tool
    drag([160, 70], [170, 80]); // picked on purpose: its right edge drags it without ⌘
    expect(at("nw")).toEqual([70, 70]);
    expect(btn("Rectangle").getAttribute("aria-pressed")).toBe("true");
  });

  it("the keyboard alone selects, moves, resizes and deletes: Tab walks the marks, ⌥ + arrows resize", async () => {
    await open();
    drag([20, 20], [200, 20]); // an arrow
    key("r");
    drag([50, 50], [150, 120]); // a box
    key("Escape");
    expect(screen.getByRole("status").textContent).toBe("");
    key("Tab");
    expect(screen.getByRole("status").textContent).toMatch(/^Arrow \(1 of 2\) selected/);
    key("Tab");
    expect(screen.getByRole("status").textContent).toMatch(/^Rectangle \(2 of 2\) selected/);
    key("ArrowRight", { altKey: true, shiftKey: true }); // the bottom-right corner, 10 px out
    key("v");
    expect(at("se")).toEqual([160, 120]);
    key("Tab", { shiftKey: true });
    expect(screen.getByRole("status").textContent).toMatch(/^Arrow \(1 of 2\)/);
    key("ArrowDown", { altKey: true }); // the arrow's tip
    expect(at("b")).toEqual([200, 21]);
    key("Delete");
    key("Tab");
    expect(screen.getByRole("status").textContent).toMatch(/^Rectangle \(1 of 1\)/);
    // Past the last mark, Tab lets the keyboard move on instead of trapping it.
    const ev = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    act(() => void screen.getByLabelText("Image canvas").dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(false);
    expect(screen.getByRole("status").textContent).toBe("");
  });

  it("colour and size change the selected mark (one undo step) and become the defaults", async () => {
    await open();
    drag([20, 20], [200, 20]);
    fireEvent.click(screen.getByRole("radio", { name: "Blue" }));
    expect(screen.getByRole("radio", { name: "Blue" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Thick" }));
    fireEvent.click(btn(/^Undo/));
    fireEvent.click(btn(/^Undo/));
    // Undoing the restyles leaves the arrow itself.
    key("v");
    expect(at("a")).toEqual([20, 20]);
    expect(btn(/^Undo/).disabled).toBe(false);
  });

  it("duplicate places a copy, selected; the selection bar names it and offers re-ordering", async () => {
    await open();
    key("r");
    drag([50, 50], [150, 120]);
    fireEvent.click(btn(/^Duplicate/));
    expect(at("nw")).toEqual([62, 62]); // offset by 6 stroke units (2 px each here)
    // The selection's own bar (design draft): duplicate, to front, delete; to back is ⌘[.
    expect(btn(/^Bring to front/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Send to back/ })).toBeNull();
    key("d", { metaKey: true });
    expect(at("nw")).toEqual([74, 74]);
  });
});

describe("arrow styles", () => {
  it("a style picked before drawing makes the arrow; a bent one has a middle handle; the selection restyles in one undo step", async () => {
    await open();
    const style = () => screen.getByRole("radiogroup", { name: "Arrow style" }).querySelector('[aria-checked="true"]')?.getAttribute("aria-label");
    expect(style()).toBe("Arrow");
    fireEvent.click(screen.getByRole("radio", { name: "Curved arrow" }));
    expect(style()).toBe("Curved arrow");
    drag([40, 40], [240, 40]);
    expect(screen.getByRole("status").textContent).toMatch(/^Arrow /);
    // Handles show with the select tool, so the next drag with the arrow tool starts a new arrow.
    expect(handle("c")).toBeNull();
    key("v");
    expect(handle("c")).toBeTruthy();
    // With the select tool the options row has no style; the selected arrow's own bar has.
    expect(screen.queryByRole("radiogroup", { name: "Arrow style" })).toBeNull();
    const selStyle = () => screen.getByRole("radiogroup", { name: "Style of the selected arrow" }).querySelector('[aria-checked="true"]')?.getAttribute("aria-label");
    expect(selStyle()).toBe("Curved arrow");
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Style of the selected arrow" })).getByRole("radio", { name: "Double arrow" }));
    expect(handle("c")).toBeNull();
    expect(selStyle()).toBe("Double arrow");
    fireEvent.click(btn(/^Undo/));
    expect(handle("c")).toBeTruthy();
  });
});

describe("numbered steps and the highlighter", () => {
  it("a step keeps its number when it is layered; Earlier / Later change its place in the sequence; deleting renumbers", async () => {
    await open();
    key("n");
    click(50, 50);
    click(120, 50);
    click(190, 50);
    key("v");
    click(50, 50);
    expect(screen.getByRole("status").textContent).toMatch(/^Step 1 /);
    fireEvent.click(btn(/^Bring to front/));
    expect(screen.getByRole("status").textContent).toMatch(/^Step 1 /); // layering is not numbering
    fireEvent.click(btn("Later step"));
    expect(screen.getByRole("status").textContent).toMatch(/^Step 2 /);
    click(120, 50);
    expect(screen.getByRole("status").textContent).toMatch(/^Step 1 /); // the one it swapped with
    key("Delete");
    click(50, 50);
    expect(screen.getByRole("status").textContent).toMatch(/^Step 1 /);
    click(190, 50);
    expect(screen.getByRole("status").textContent).toMatch(/^Step 2 /);
    key("d", { metaKey: true }); // a copy is a new, last step
    expect(screen.getByRole("status").textContent).toMatch(/^Step 3 /);
  });

  it("an image this editor made opens again on its original with its marks as objects; a new step follows the old ones", async () => {
    const onSend = vi.fn();
    await open({ onSend });
    key("n");
    click(50, 50);
    click(120, 50);
    fireEvent.click(btn("Send image and message"));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("", "EDITED", false));
    cleanup();
    // The sent PNG, opened again from its thumbnail: the steps are still objects, not pixels.
    await open({ src: "data:image/png;base64,EDITED" });
    key("v");
    click(120, 50);
    expect(screen.getByRole("status").textContent).toMatch(/^Step 2 /);
    key("n");
    click(190, 50);
    expect(screen.getByRole("status").textContent).toMatch(/^Step 3 /);
  });

  it("the highlighter keeps its own colour: picking a highlight does not change the next arrow's colour", async () => {
    await open();
    const checked = (group: string) => screen.getByRole("radiogroup", { name: group }).querySelector('[aria-checked="true"]')?.getAttribute("aria-label");
    expect(checked("Colour")).toBe("Red");
    key("h");
    expect(checked("Highlight colour")).toBe("Yellow");
    drag([20, 20], [200, 60]);
    key("v");
    click(100, 40);
    // The selected highlight's own bar shows its colour.
    fireEvent.click(btn("Colour of the selection"));
    expect(checked("Selection colour")).toBe("Yellow");
    key("Escape");
    key("a");
    expect(checked("Colour")).toBe("Red");
    drag([20, 200], [200, 200]);
    key("v");
    click(100, 201);
    fireEvent.click(btn("Colour of the selection"));
    expect(checked("Selection colour")).toBe("Red");
  });
});

describe("text", () => {
  it("is typed in place, kept on Esc and on Enter, re-edited by double-click, and undo restores the earlier words", async () => {
    await open();
    key("t");
    click(30, 40);
    const input = screen.getByLabelText("Text on the image") as HTMLTextAreaElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "here" } });
    // Visible while typing: the input shows the words in the mark's colour, at the click.
    expect(input.value).toBe("here");
    expect(input.style.left).toBe("30px");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByLabelText("Text on the image")).toBeNull();
    expect(btn(/^Undo/).disabled).toBe(false);
    expect(btn(/^Edit text/)).toBeTruthy();

    key("v");
    fireEvent.doubleClick(canvas(), { clientX: 40, clientY: 40 });
    const again = screen.getByLabelText("Text on the image") as HTMLTextAreaElement;
    expect(again.value).toBe("here");
    fireEvent.change(again, { target: { value: "here and\nthere" } });
    fireEvent.keyDown(again, { key: "Enter", shiftKey: true }); // a new line, not the end
    expect(screen.getByLabelText("Text on the image")).toBeTruthy();
    fireEvent.keyDown(again, { key: "Enter" });
    expect(screen.queryByLabelText("Text on the image")).toBeNull();

    fireEvent.click(btn(/^Undo/));
    fireEvent.doubleClick(canvas(), { clientX: 40, clientY: 40 });
    expect((screen.getByLabelText("Text on the image") as HTMLTextAreaElement).value).toBe("here");
  });

  it("the box is as wide as the painted words, measured in the canvas font, so capitals and wide glyphs stay visible", async () => {
    // A font where W is 30 px and everything else 5 px, as a canvas would measure it.
    const measuring = new Proxy({}, { get: (_t, k) => (k === "canvas" ? { width: 400, height: 300 } : k === "measureText" ? (s: string) => ({ width: [...s].reduce((w, c) => w + (c === "W" ? 30 : 5), 0) }) : () => undefined), set: () => true });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => measuring as unknown as CanvasRenderingContext2D);
    await open();
    key("t");
    click(30, 40);
    const input = screen.getByLabelText("Text on the image") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "WWWWWWWWWW" } });
    expect(parseFloat(input.style.width)).toBeGreaterThanOrEqual(300);
    fireEvent.change(input, { target: { value: "WWWWWWWWWW\nok" } });
    expect(parseFloat(input.style.width)).toBeGreaterThanOrEqual(300);
  });

  it("clicking elsewhere keeps the text; emptying an existing text removes it; Enter on a selected text edits it", async () => {
    await open();
    key("t");
    click(30, 40);
    fireEvent.change(screen.getByLabelText("Text on the image"), { target: { value: "first" } });
    click(300, 250); // ends the text, does not start another
    expect(screen.queryByLabelText("Text on the image")).toBeNull();
    expect(btn(/^Edit text/)).toBeTruthy();
    key("Enter");
    const input = screen.getByLabelText("Text on the image");
    fireEvent.change(input, { target: { value: "  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.queryByRole("button", { name: /^Edit text/ })).toBeNull();
    key("v");
    fireEvent.doubleClick(canvas(), { clientX: 40, clientY: 40 });
    expect(screen.queryByLabelText("Text on the image")).toBeNull();
    key("z", { metaKey: true });
    fireEvent.doubleClick(canvas(), { clientX: 40, clientY: 40 });
    expect((screen.getByLabelText("Text on the image") as HTMLTextAreaElement).value).toBe("first");
  });
});

describe("crop, zoom and sending", () => {
  it("a crop is drawn, then moved and resized by its handles, and removed", async () => {
    await open();
    key("c");
    drag([100, 100], [300, 250]);
    expect(screen.getByText(/^Crop 200 × 150/)).toBeTruthy();
    drag([300, 250], [350, 280], handle("crop:se")!);
    expect(screen.getByText(/^Crop 250 × 180/)).toBeTruthy();
    fireEvent.click(btn("Remove crop"));
    expect(screen.queryByText(/^Crop \d/)).toBeNull();
  });

  it("zooms in and out by steps and back to fit", async () => {
    await open();
    expect(btn(/^Zoom 100%/)).toBeTruthy();
    fireEvent.click(btn(/^Zoom in/));
    expect(btn(/^Zoom 150%/)).toBeTruthy();
    key("-", { metaKey: true });
    key("-", { metaKey: true });
    expect(btn(/^Zoom 75%/)).toBeTruthy();
    fireEvent.click(btn(/^Zoom 75%/));
    expect(btn(/^Zoom 100%/)).toBeTruthy();
  });

  it("Send hands over the edited PNG with the message; Enter in the message sends too; Use in message hands it back", async () => {
    const onSend = vi.fn();
    const onApply = vi.fn();
    await open({ onSend, onApply });
    drag([10, 10], [120, 90]);
    fireEvent.change(screen.getByLabelText("Message with the image"), { target: { value: "  the 54% is wrong  " } });
    fireEvent.click(btn("Send image and message"));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("the 54% is wrong", "EDITED", false));
    fireEvent.keyDown(screen.getByLabelText("Message with the image"), { key: "Enter" });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    fireEvent.click(btn("Use in message"));
    await waitFor(() => expect(onApply).toHaveBeenCalledWith("EDITED"));
  });

  it("a text still being typed is part of what is sent", async () => {
    const onSend = vi.fn();
    await open({ onSend });
    key("t");
    click(30, 40);
    fireEvent.change(screen.getByLabelText("Text on the image"), { target: { value: "look" } });
    fireEvent.click(btn("Send image and message"));
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("", "EDITED", false));
    expect(btn(/^Undo/).disabled).toBe(false);
  });
});

function chat(over: Partial<Chat> = {}): Chat {
  return {
    events: [],
    live: 0,
    status: "ready",
    error: null,
    queued: 0,
    mode: "default",
    session: { key: "claude/w/s", model: "claude-haiku-5-5", commands: [] },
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
    turnOpen: false,
    ...over,
  };
}

describe("in the chat: the composer chip and the timeline", () => {
  it("a pasted image's thumbnail opens the editor in place of the chat; Use in message swaps in the marked copy", async () => {
    const c = chat();
    render(<ChatView b={c} title="Fix the chart" />);
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(screen.getByLabelText("Message"), { clipboardData: { files: [png] } });
    });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "draft kept" } });
    fireEvent.click(await screen.findByRole("button", { name: "Open shot.png to look at or mark up" }));
    await waitFor(() => expect(canvas()).toBeTruthy());
    expect(document.querySelector("[data-chat-body]")?.getAttribute("aria-hidden")).toBe("true");
    expect(btn("Back to Fix the chart")).toBeTruthy();
    drag([10, 10], [200, 150]);
    fireEvent.click(btn("Use in message"));
    await waitFor(() => expect(screen.queryByRole("region", { name: /Edit image/ })).toBeNull());
    expect(document.querySelector("[data-chat-body]")?.getAttribute("aria-hidden")).toBeNull();
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("draft kept");
    expect(screen.getByRole("button", { name: "Open shot (marked).png to look at or mark up" })).toBeTruthy();
  });

  it("Send from the chip's editor sends the marked copy with the message and takes the chip off", async () => {
    const c = chat();
    render(<ChatView b={c} title="Fix the chart" />);
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(screen.getByLabelText("Message"), { clipboardData: { files: [png] } });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open shot.png to look at or mark up" }));
    await waitFor(() => expect(canvas()).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Message with the image"), { target: { value: "see" } });
    fireEvent.click(btn("Send image and message"));
    await waitFor(() => expect(c.send).toHaveBeenCalledWith("see", [{ image: { mediaType: "image/png", data: "EDITED" } }]));
    expect(screen.queryByRole("region", { name: /Edit image/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Open shot/ })).toBeNull();
  });

  it("the editor belongs to its session: another chat tab neither shows nor sends it, and coming back finds the marks", async () => {
    const a = chat();
    const b = chat({ session: { key: "claude/w/other", model: "claude-haiku-5-5", commands: [] } });
    // One ChatView for every chat tab, as the window renders it: the same element, another bridge and key.
    const { rerender } = render(<ChatView b={a} sessionKey="claude/w/s" title="Fix the chart" />);
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(screen.getByLabelText("Message"), { clipboardData: { files: [png] } });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open shot.png to look at or mark up" }));
    await waitFor(() => expect(canvas()).toBeTruthy());
    drag([10, 10], [200, 150]);

    rerender(<ChatView b={b} sessionKey="claude/w/other" title="Other work" />);
    expect(screen.queryByRole("region", { name: /Edit image/ })).toBeNull();
    expect(document.querySelector("[data-chat-body]")?.getAttribute("aria-hidden")).toBeNull();

    rerender(<ChatView b={a} sessionKey="claude/w/s" title="Fix the chart" />);
    await waitFor(() => expect(canvas()).toBeTruthy());
    expect(btn(/^Undo/).disabled).toBe(false); // the box drawn before the switch
    fireEvent.change(screen.getByLabelText("Message with the image"), { target: { value: "see" } });
    fireEvent.click(btn("Send image and message"));
    await waitFor(() => expect(a.send).toHaveBeenCalledWith("see", [{ image: { mediaType: "image/png", data: "EDITED" } }]));
    expect(b.send).not.toHaveBeenCalled();
  });

  it("a remount (the tab back from the terminal) reopens the editor with its marks and the message, and sends to that session", async () => {
    const a = chat();
    const first = render(<ChatView b={a} sessionKey="claude/w/s" title="Fix the chart" />);
    const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" });
    await act(async () => {
      fireEvent.paste(screen.getByLabelText("Message"), { clipboardData: { files: [png] } });
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open shot.png to look at or mark up" }));
    await waitFor(() => expect(canvas()).toBeTruthy());
    drag([10, 10], [200, 150]);
    key("t");
    click(250, 200);
    fireEvent.change(screen.getByLabelText("Text on the image"), { target: { value: "still typing" } });
    fireEvent.change(screen.getByLabelText("Message with the image"), { target: { value: "half a thought" } });
    first.unmount();

    render(<ChatView b={a} sessionKey="claude/w/s" title="Fix the chart" />);
    await waitFor(() => expect(canvas()).toBeTruthy());
    expect((screen.getByLabelText("Message with the image") as HTMLTextAreaElement).value).toBe("half a thought");
    key("v");
    fireEvent.doubleClick(canvas(), { clientX: 260, clientY: 200 });
    expect((screen.getByLabelText("Text on the image") as HTMLTextAreaElement).value).toBe("still typing");
    fireEvent.keyDown(screen.getByLabelText("Text on the image"), { key: "Escape" });
    // The chip went with the old composer: the edited copy is sent as a new image, to this session.
    expect(screen.queryByRole("button", { name: "Use in message" })).toBeNull();
    fireEvent.click(btn("Send image and message"));
    await waitFor(() => expect(a.send).toHaveBeenCalledWith("half a thought", [{ image: { mediaType: "image/png", data: "EDITED" } }]));
    expect(screen.queryByRole("region", { name: /Edit image/ })).toBeNull();
  });

  it("a sent image shows in its bubble and opens on click; one this window lacks stays a count", () => {
    const onOpen = vi.fn();
    const { rerender } = render(
      <Bubble images={1} shots={[PNG]} onOpen={onOpen}>
        look
      </Bubble>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Image 1: open to look at or mark up" }));
    expect(onOpen).toHaveBeenCalledWith(PNG, 1);
    expect(screen.queryByText("1 image")).toBeNull();
    rerender(<Bubble images={1}>look</Bubble>);
    expect(screen.getByText("1 image")).toBeTruthy();
  });
});

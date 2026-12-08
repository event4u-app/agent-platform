/** The editor's marks leave it as objects (roadmap step 7.2, marks kept beside a clip): `onMarks` hears every
 *  committed change, never a drag in progress, and `seed` brings saved marks back as objects. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

import { ImageEditor } from "./ImageEditor.js";
import type { Doc } from "./annotate.js";

beforeEach(() => {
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
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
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
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0, width: 400, height: 300, right: 400, bottom: 300, x: 0, y: 0, toJSON: () => ({}) });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const canvas = () => screen.getByRole("img", { name: /tool$/ }) as HTMLCanvasElement;
const ptr = (x: number, y: number) => ({ button: 0, clientX: x, clientY: y, pointerId: 1 });

describe("ImageEditor onMarks", () => {
  it("reports each committed change as a Doc, a drag only once it is let go, and undo too", async () => {
    const onMarks = vi.fn<(d: Doc) => void>();
    render(<ImageEditor src="data:image/png;base64,iVBORw==" name="clip.png" parentTitle="Clips" onBack={vi.fn()} onMarks={onMarks} />);
    await waitFor(() => expect(canvas()).toBeTruthy());
    expect(onMarks).not.toHaveBeenCalled();
    fireEvent.pointerDown(canvas(), ptr(50, 50));
    fireEvent.pointerMove(canvas(), ptr(100, 90));
    fireEvent.pointerMove(canvas(), ptr(150, 120));
    expect(onMarks).not.toHaveBeenCalled();
    fireEvent.pointerUp(canvas(), ptr(150, 120));
    await waitFor(() => expect(onMarks).toHaveBeenCalledTimes(1));
    const first = onMarks.mock.calls[0]![0];
    expect(first.marks).toHaveLength(1);
    expect(first.marks[0]!.kind).toBe("arrow");
    expect(JSON.parse(JSON.stringify(first))).toEqual(first);
    fireEvent.click(screen.getByRole("button", { name: /^Undo/ }));
    await waitFor(() => expect(onMarks).toHaveBeenCalledTimes(2));
    expect(onMarks.mock.calls[1]![0].marks).toHaveLength(0);
  });

  it("opens with saved marks as objects (seed) and does not report them back unchanged", async () => {
    const onMarks = vi.fn();
    const seed: Doc = { marks: [{ id: "k1", kind: "rect", color: "#ef4444", width: 4, a: { x: 10, y: 10 }, b: { x: 80, y: 60 } } as Doc["marks"][number]], crop: null };
    render(<ImageEditor src="data:image/png;base64,iVBORw==" name="clip.png" parentTitle="Clips" onBack={vi.fn()} seed={seed} onMarks={onMarks} />);
    await waitFor(() => expect(canvas()).toBeTruthy());
    expect(screen.getByRole("button", { name: /^Undo/ }).hasAttribute("disabled")).toBe(true);
    expect(onMarks).not.toHaveBeenCalled();
  });
});

/** Files dropped on the window: the zone under the pointer lights up and takes them — the chat as attachments,
 *  the terminal as typed paths (owner, 2026-11-29). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useRef, useState } from "react";
import type { DragDropEvent } from "@tauri-apps/api/webview";
import { DropOverlay, dropPoint, shellPath, useFileDrop, type Dropped } from "./file-drop.js";
import { Composer, chipOfPath } from "./composer.js";

type Handler = (e: { payload: DragDropEvent }) => void;
const native = vi.hoisted(() => ({ handler: null as null | ((e: { payload: unknown }) => void) }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async (h: (e: { payload: unknown }) => void) => {
      native.handler = h;
      return () => {};
    },
  }),
}));

afterEach(cleanup);

/** jsdom has no layout: the element under the pointer is whatever the test says. */
function pointAt(el: Element) {
  const fn = vi.fn((_x: number, _y: number): Element | null => el);
  document.elementFromPoint = fn;
  return { mockReturnValue: (e: Element) => fn.mockImplementation(() => e), mockRestore: () => undefined };
}

function Zone({ name, onDrop }: { name: string; onDrop: (d: Dropped) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const over = useFileDrop(ref, onDrop);
  return (
    <div ref={ref} data-testid={name}>
      <span data-testid={`${name}-inner`}>inside</span>
      {over && <DropOverlay label={`${name} takes it`} />}
    </div>
  );
}

const fire = (payload: DragDropEvent) => act(() => (native.handler as Handler)({ payload }));
const at = { x: 20, y: 20, toLogical: () => ({ x: 20, y: 20 }) } as unknown as DragDropEvent extends { position: infer P } ? P : never;

describe("native drop", () => {
  it("lights up only the zone under the pointer, gives it the paths, and clears on leave", async () => {
    const a = vi.fn();
    const b = vi.fn();
    render(
      <>
        <Zone name="chat" onDrop={a} />
        <Zone name="term" onDrop={b} />
      </>,
    );
    await waitFor(() => expect(native.handler).not.toBeNull());
    const under = pointAt(screen.getByTestId("term-inner"));

    fire({ type: "enter", paths: ["/Users/me/shot one.png"], position: at });
    expect(screen.getByText("term takes it")).toBeTruthy();
    expect(screen.queryByText("chat takes it")).toBeNull();

    under.mockReturnValue(screen.getByTestId("chat-inner"));
    fire({ type: "over", position: at });
    expect(screen.getByText("chat takes it")).toBeTruthy();
    expect(screen.queryByText("term takes it")).toBeNull();

    fire({ type: "leave" });
    expect(screen.queryByText("chat takes it")).toBeNull();

    under.mockReturnValue(screen.getByTestId("term-inner"));
    fire({ type: "drop", paths: ["/Users/me/shot one.png", "/tmp/a.txt"], position: at });
    expect(b).toHaveBeenCalledWith({ paths: ["/Users/me/shot one.png", "/tmp/a.txt"], files: [] });
    expect(a).not.toHaveBeenCalled();
    expect(screen.queryByText("term takes it")).toBeNull();
    under.mockRestore();
  });

  it("a drop outside every zone goes nowhere", async () => {
    const a = vi.fn();
    render(<Zone name="chat" onDrop={a} />);
    await waitFor(() => expect(native.handler).not.toBeNull());
    const under = pointAt(document.body);
    fire({ type: "drop", paths: ["/tmp/a.txt"], position: at });
    expect(a).not.toHaveBeenCalled();
    under.mockRestore();
  });

  it("a dropped path becomes a composer chip that sends the path", async () => {
    const onSend = vi.fn();
    function Chat() {
      const zone = useRef<HTMLDivElement>(null);
      const attach = useRef<((d: Dropped) => void) | null>(null);
      const [, rerender] = useState(0);
      useFileDrop(zone, (d) => (attach.current?.(d), rerender((n) => n + 1)));
      return (
        <div ref={zone} data-testid="chat">
          <Composer running={false} queued={0} mode="default" onMode={() => {}} onSend={onSend} onStop={() => {}} attachRef={attach} />
        </div>
      );
    }
    render(<Chat />);
    await waitFor(() => expect(native.handler).not.toBeNull());
    const under = pointAt(screen.getByLabelText("Message"));
    fire({ type: "drop", paths: ["/Users/me/shot.png"], position: at });
    under.mockRestore();
    expect(screen.getByRole("button", { name: "Remove shot.png" })).toBeTruthy();
    fireEvent.keyDown(screen.getByLabelText("Message"), { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("", [{ path: "/Users/me/shot.png" }], [null]);
  });
});

describe("chipOfPath", () => {
  it("names the file and guesses an image by its extension; the bridge reads the bytes", () => {
    expect(chipOfPath("/a/b/Screen Shot.PNG")).toMatchObject({ label: "Screen Shot.PNG", kind: "image", attachment: { path: "/a/b/Screen Shot.PNG" } });
    expect(chipOfPath("C:\\x\\notes.md")).toMatchObject({ label: "notes.md", kind: "file" });
  });
});

describe("dropPoint", () => {
  it("macOS hands over AppKit points: already CSS pixels, never divided by the Retina ratio", () => {
    expect(dropPoint({ x: 900, y: 600 }, true, 2)).toEqual({ x: 900, y: 600 });
  });
  it("elsewhere the point is physical: divided by the ratio", () => {
    expect(dropPoint({ x: 900, y: 600 }, false, 2)).toEqual({ x: 450, y: 300 });
    expect(dropPoint({ x: 90, y: 60 }, false, 0)).toEqual({ x: 90, y: 60 });
  });
});

describe("shellPath", () => {
  it("escapes what a shell would split or expand, as a terminal drop types it", () => {
    expect(shellPath("/Users/me/Screen Shot (2).png")).toBe("/Users/me/Screen\\ Shot\\ \\(2\\).png");
    expect(shellPath("/tmp/it's&$x")).toBe("/tmp/it\\'s\\&\\$x");
    expect(shellPath("/tmp/plain-file_1.txt")).toBe("/tmp/plain-file_1.txt");
  });
});

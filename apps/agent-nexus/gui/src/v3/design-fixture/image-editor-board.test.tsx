/** The canvas's image-editor board (owner, 2026-11-30): a marked screenshot open in the editor, a sub-view of the
 *  tab in place of the chat; Back returns to the chat, as in the app. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BOARDS } from "./embed.js";
import { Scene } from "./scene.js";
import { SAMPLE_IMAGE, SAMPLE_MARKS } from "./image-sample.js";

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options = {};
    loadAddon() {}
    open() {}
    focus() {}
    onData() {}
    onRender() {
      return { dispose() {} };
    }
    write() {}
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { fit() {} } }));
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

afterEach(cleanup);

describe("the image-editor board", () => {
  it("opens the editor in place of the chat, on a sample with every kind of mark; Back shows the chat", () => {
    expect(BOARDS["image-editor"].scene).toEqual({ chat: true, image: true });
    expect(SAMPLE_IMAGE.startsWith("data:image/svg+xml")).toBe(true);
    expect(new Set(SAMPLE_MARKS.marks.map((m) => m.kind))).toEqual(new Set(["rect", "counter", "arrow", "pixelate", "text"]));
    render(<Scene chat image />);
    const back = screen.getByRole("button", { name: /^Back to / });
    expect(screen.queryByLabelText("Message")).toBeNull();
    fireEvent.click(back);
    expect(screen.getByLabelText("Message")).toBeTruthy();
  });

  it("the terminal boards: a dropped screenshot in the strip above the hosted terminal; a click opens the editor in its place", async () => {
    expect(BOARDS["image-terminal"].scene).toEqual({ terminalImages: true });
    expect(BOARDS["image-terminal-open"].steps).toEqual([{ click: "Open limits.png" }, { wait: 300 }]);
    render(<Scene terminalImages />);
    const open = await screen.findByRole("button", { name: "Open limits.png to look at or mark up" });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    expect(await screen.findByRole("region", { name: "Edit image limits.png" })).toBeTruthy();
    expect(document.querySelector("[data-terminal-drop]")?.className).toMatch(/\bhidden\b/);
  });

  it("other boards start with an empty strip", () => {
    render(<Scene />);
    expect(screen.queryByRole("list", { name: "Images in this session" })).toBeNull();
  });
});

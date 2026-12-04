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
    registerLinkProvider() {
      return { dispose() {} };
    }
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

  it("the showcase boards: the curved arrow selected with its own bar; the tool bar docked at the left, vertical", async () => {
    expect(BOARDS["image-editor-selected"].scene).toEqual({ chat: true, image: "selected" });
    expect(BOARDS["image-editor-docked"].scene).toEqual({ chat: true, image: "docked" });
    const a = render(<Scene chat image="selected" />);
    // jsdom loads no image, so the canvas (and the bar on it) is not drawn here; the selection is.
    expect(screen.getByRole("status").textContent).toMatch(/^Arrow \(\d of \d\) selected/);
    expect(screen.getByRole("button", { name: "Select" }).getAttribute("aria-pressed")).toBe("true");
    a.unmount();
    render(<Scene chat image="docked" />);
    expect(screen.getByRole("toolbar", { name: "Tools" }).getAttribute("aria-orientation")).toBe("vertical");
    expect(document.querySelector("[data-bars]")?.getAttribute("data-dock")).toBe("left");
  });

  it("other boards start with an empty strip", () => {
    render(<Scene />);
    expect(screen.queryByRole("list", { name: "Images in this session" })).toBeNull();
  });
});

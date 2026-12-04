/** The canvas's chat boards show the prompt the view is answering in the strip under the session bar, as
 *  the app does — only while that prompt is scrolled out of view (owner, 2026-11-29). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { promptAbove } from "../chat.js";
import { fold } from "../timeline.js";
import { topRow } from "../virtual.js";
import { BOARDS } from "./embed.js";
import { longChat } from "./long-chat.js";
import { Scene } from "./scene.js";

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

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const strip = () => screen.queryByRole("status", { name: /^Your (last|earlier) message$/ })?.querySelector("[data-prompt-text]")?.textContent ?? null;

describe("the canvas's prompt strip on a chat board", () => {
  it("chat-long: none while the top is in view; scrolled down, the prompt above the top row", () => {
    vi.useFakeTimers();
    render(<Scene {...BOARDS["chat-long"].scene} />);
    const log = screen.getByRole("log", { name: "Conversation" });
    log.scrollTop = 0;
    fireEvent.scroll(log);
    act(() => void vi.advanceTimersByTime(50));
    expect(strip()).toBeNull();
    const at = 64 * 12;
    log.scrollTop = at;
    fireEvent.scroll(log);
    act(() => void vi.advanceTimersByTime(50));
    const rows = fold(longChat(40, "themes")).rows;
    // jsdom measures nothing, so every row counts as the list's estimate (64 px).
    const expected = promptAbove(rows, topRow(rows.map(() => undefined), 64, at));
    expect(expected).not.toBeNull();
    expect(strip()).toBe(expected!.text);
  });
});

describe("switching sessions in the terminal (owner, 2026-11-29: the strips piled up)", () => {
  it("keeps one prompt strip, however often you switch", () => {
    render(<Scene view="main" />);
    const list = within(screen.getByLabelText("Sessions window"));
    for (const t of ["v3 engine", "Theme system", "v3 engine", "Release plan", "v3 engine"]) {
      fireEvent.click(list.getAllByText(new RegExp(t))[0]);
      expect(document.querySelectorAll("[data-prompt-text]").length).toBeLessThanOrEqual(1);
    }
  });
});

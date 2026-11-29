import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { Tip } from "./kit.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mount() {
  render(
    <div data-v3-shell>
      <Tip text="Archive the selected sessions">
        <button>a</button>
      </Tip>
    </div>,
  );
  return screen.getByRole("button");
}

const shown = () => screen.queryAllByRole("tooltip").some((t) => !t.className.includes("opacity-0"));

describe("Tip: only hover and keyboard focus open it, never a focus the app sets (tooltip-on-start, 2026-11-29)", () => {
  it("a focus set by code — the window coming forward, focus restored — shows nothing", () => {
    vi.useFakeTimers();
    const button = mount();
    act(() => button.focus());
    act(() => void vi.advanceTimersByTime(300));
    expect(shown()).toBe(false);
  });

  it("the window losing focus forgets the keyboard, so coming back shows nothing", () => {
    vi.useFakeTimers();
    const button = mount();
    fireEvent.keyDown(document, { key: "Tab" });
    fireEvent.blur(window);
    act(() => button.focus());
    act(() => void vi.advanceTimersByTime(300));
    expect(shown()).toBe(false);
  });

  it("tabbing onto the control shows it", () => {
    vi.useFakeTimers();
    const button = mount();
    fireEvent.keyDown(document, { key: "Tab" });
    act(() => button.focus());
    act(() => void vi.advanceTimersByTime(300));
    expect(shown()).toBe(true);
  });

  it("hovering shows it", () => {
    vi.useFakeTimers();
    const button = mount();
    fireEvent.mouseEnter(button.parentElement!);
    act(() => void vi.advanceTimersByTime(300));
    expect(shown()).toBe(true);
  });
});

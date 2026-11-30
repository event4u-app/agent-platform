import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));

import { followSlot, signInSlot } from "./sign-in-slot.js";

const box = (left: number, top: number, width: number, height: number) => ({ getBoundingClientRect: () => ({ left, top, width, height }) }) as unknown as HTMLElement;

describe("the sign-in slot", () => {
  it("is the marked box in page pixels; none, or a collapsed one, means a window of its own", () => {
    expect(signInSlot({ querySelector: () => box(100.4, 220.6, 592, 540) } as never)).toEqual({ x: 100, y: 221, width: 592, height: 540 });
    expect(signInSlot({ querySelector: () => null } as never)).toBeNull();
    expect(signInSlot({ querySelector: () => box(0, 0, 0, 0) } as never)).toBeNull();
  });

  it("follows the box, telling the window only when it really moved", () => {
    vi.useFakeTimers();
    let r = { left: 10, top: 20, width: 600, height: 500 };
    const el = { getBoundingClientRect: () => r } as unknown as HTMLElement;
    const place = vi.fn();
    const stop = followSlot(el, place);
    vi.advanceTimersByTime(260);
    vi.advanceTimersByTime(260);
    expect(place).toHaveBeenCalledTimes(1);
    r = { ...r, top: 40 };
    vi.advanceTimersByTime(260);
    expect(place).toHaveBeenLastCalledWith({ x: 10, y: 40, width: 600, height: 500 });
    stop();
    r = { ...r, top: 80 };
    vi.advanceTimersByTime(1000);
    expect(place).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });
});

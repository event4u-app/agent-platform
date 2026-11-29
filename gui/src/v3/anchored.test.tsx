import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { Anchored } from "./menus.js";

afterEach(cleanup);

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

/** A frame that clips, a small positioned trigger inside it, and a layer anchored to the trigger. */
function setup(layer: DOMRect) {
  const { container } = render(
    <div data-frame style={{ overflow: "hidden" }}>
      <span data-trigger style={{ position: "relative" }}>
        <Anchored onClose={() => {}} className="absolute">
          <div>menu</div>
        </Anchored>
      </span>
    </div>,
  );
  return { container, layer };
}

describe("Anchored: a layer cut off by the frame that clips it moves back in (modus-overflow, 2026-11-29)", () => {
  it("measures against the clipping frame, not the small trigger it is positioned in", () => {
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-frame")) return rect(0, 0, 400, 300);
      if (this.hasAttribute("data-trigger")) return rect(330, 280, 50, 20);
      // The layer: 300 wide, right edge past the frame by 150.
      return rect(250, 100, 300, 180);
    });
    const { container } = setup(rect(250, 100, 300, 180));
    const layer = container.querySelector(".absolute") as HTMLElement;
    expect(layer.style.transform).toBe("translate(-154px, 0px)");
    spy.mockRestore();
  });

  it("a layer that fits stays where it was placed", () => {
    const spy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.hasAttribute("data-frame")) return rect(0, 0, 400, 300);
      if (this.hasAttribute("data-trigger")) return rect(330, 280, 50, 20);
      return rect(80, 100, 300, 180);
    });
    const { container } = setup(rect(80, 100, 300, 180));
    const layer = container.querySelector(".absolute") as HTMLElement;
    expect(layer.style.transform).toBe("");
    spy.mockRestore();
  });
});

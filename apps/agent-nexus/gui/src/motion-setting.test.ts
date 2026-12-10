import boardCss from "./v3/board/board.css?raw";
import { beforeEach, describe, expect, it } from "vitest";
import { MOTION_KEY, getMotion, motionAnimates, setMotionFlag } from "./settings-store.js";

const map = new Map<string, string>();
beforeEach(() => {
  map.clear();
  const mem: Pick<Storage, "getItem" | "setItem" | "removeItem" | "clear"> = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
  Object.defineProperty(globalThis, "localStorage", { value: mem, configurable: true });
});

describe("one motion setting", () => {
  it("defaults to auto", () => {
    expect(getMotion()).toBe("auto");
  });

  it("migrates the pet-only value once: old key off reads as off, and lands in the new key", () => {
    map.set("agent-switch-pet-motion", "off");
    expect(getMotion()).toBe("off");
    expect(map.get(MOTION_KEY)).toBe("off");
    expect(getMotion()).toBe("off");
  });

  it("an invalid old value is ignored", () => {
    map.set("agent-switch-pet-motion", "sideways");
    expect(getMotion()).toBe("auto");
  });

  it("the new key wins over the old one", () => {
    map.set("agent-switch-pet-motion", "off");
    map.set(MOTION_KEY, "on");
    expect(getMotion()).toBe("on");
  });

  it("removing the key returns auto (the way out)", () => {
    setMotionFlag("off");
    expect(getMotion()).toBe("off");
    map.delete(MOTION_KEY);
    expect(getMotion()).toBe("auto");
  });

  it("the pet animates by the one setting: off never, on always, auto unless the system reduces motion", () => {
    setMotionFlag("off");
    expect([motionAnimates(getMotion(), false), motionAnimates(getMotion(), true)]).toEqual([false, false]);
    setMotionFlag("on");
    expect([motionAnimates(getMotion(), false), motionAnimates(getMotion(), true)]).toEqual([true, true]);
    map.delete(MOTION_KEY);
    expect([motionAnimates(getMotion(), false), motionAnimates(getMotion(), true)]).toEqual([true, false]);
  });

  it("the boards' css switches animation off for data-motion=off and on for data-motion=on under reduced motion", () => {
    const css = boardCss.replace(/\r\n/g, "\n");
    expect(css).toMatch(/\[data-motion="off"\][^{]*\{[^}]*animation: none !important/);
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.ab-board:not\(\[data-motion="on"\]\)/);
  });
});

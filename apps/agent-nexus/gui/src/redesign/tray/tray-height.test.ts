import { describe, expect, it } from "vitest";
import { TRAY_MAX_HEIGHT, trayMaxHeight } from "./tray-height.js";

describe("how tall the tray card may be (owner, 2026-11-29: the footer was cut off)", () => {
  it("is 720 px on a tall screen, the work area less a margin on a short one", () => {
    expect(trayMaxHeight(1400)).toBe(TRAY_MAX_HEIGHT);
    expect(trayMaxHeight(600)).toBe(552);
  });
  it("never collapses, and falls back to 720 without a screen", () => {
    expect(trayMaxHeight(100)).toBe(240);
    expect(trayMaxHeight(undefined)).toBe(TRAY_MAX_HEIGHT);
    expect(trayMaxHeight(Number.NaN)).toBe(TRAY_MAX_HEIGHT);
  });
});

import { describe, expect, it } from "vitest";
import { activeClock, forValue, initialChoice, msLeft, parseDuration, parts } from "./lifetime.js";
import { NOW, record } from "./test/fixture.js";

describe("lifetime", () => {
  it("reads the CLI's durations and nothing else", () => {
    expect(parseDuration("30m")).toBe(1_800_000);
    expect(parseDuration("8h")).toBe(28_800_000);
    expect(parseDuration("7d")).toBe(604_800_000);
    for (const bad of ["0m", "8", "h", "1.5h", "-1h", "04h", "00m", "007d", "never", "8 hours", ""]) expect(parseDuration(bad), bad).toBeNull();
  });

  it("turns a choice into a --for value, and an end time in the past into none", () => {
    expect(forValue({ kind: "duration", value: "4h" }, NOW)).toBe("4h");
    expect(forValue({ kind: "duration", value: "4 h" }, NOW)).toBeNull();
    expect(forValue({ kind: "never" }, NOW)).toBe("never");
    expect(forValue({ kind: "until", at: new Date("2026-12-12T18:30:00.400Z") }, NOW)).toBe("2026-12-12T18:30:00Z");
    expect(forValue({ kind: "until", at: new Date("2026-12-12T09:00:00Z") }, NOW)).toBeNull();
    expect(forValue({ kind: "until", at: new Date("x") }, NOW)).toBeNull();
  });

  it("presets the picker from the resolved default; never only for a person", () => {
    expect(initialChoice("4h", false)).toEqual({ kind: "duration", value: "4h" });
    expect(initialChoice("never", true)).toEqual({ kind: "never" });
    expect(initialChoice("never", false)).toEqual({ kind: "duration", value: "8h" });
    expect(initialChoice("2026-12-24T18:00:00Z", false)).toEqual({ kind: "until", at: new Date("2026-12-24T18:00:00Z") });
  });

  it("counts the lifetime while running and the retention once stopped", () => {
    expect(activeClock(record())?.name).toBe("lifetime");
    expect(activeClock(record({ state: "stopped" }))?.name).toBe("retention");
    expect(activeClock(record({ state: "failed" }))).toBeNull();
    expect(msLeft("2026-12-12T12:00:00Z", NOW)).toBe(7_200_000);
    expect(msLeft(null, NOW)).toBeNull();
    expect(parts(90_061_000)).toEqual({ d: 1, h: 1, m: 1 });
  });
});

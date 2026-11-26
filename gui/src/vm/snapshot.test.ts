import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";
import { readSnapshot, saveSnapshot, SNAPSHOT_MAX_AGE_MS, SNAPSHOT_MAX_BYTES } from "./snapshot.js";

beforeEach(() => installMemoryStorage());
afterEach(() => vi.restoreAllMocks());

describe("the last data, kept across a restart so the app opens with something", () => {
  it("reads back what was saved", () => {
    saveSnapshot("vm", { sessions: [1, 2] }, 1000);
    expect(readSnapshot("vm", 2000)).toEqual({ sessions: [1, 2] });
  });
  it("nothing saved, an old entry, a foreign shape or broken JSON: nothing comes back", () => {
    expect(readSnapshot("vm", 0)).toBeNull();
    saveSnapshot("vm", { a: 1 }, 0);
    expect(readSnapshot("vm", SNAPSHOT_MAX_AGE_MS + 1)).toBeNull();
    localStorage.setItem("agent-switch.snapshot.v1.vm", JSON.stringify({ v: 0, at: 1, data: {} }));
    expect(readSnapshot("vm", 2)).toBeNull();
    localStorage.setItem("agent-switch.snapshot.v1.vm", "{not json");
    expect(readSnapshot("vm", 2)).toBeNull();
  });
  it("one that is too large is not written, and a full or blocked storage never throws", () => {
    saveSnapshot("big", { s: "x".repeat(SNAPSHOT_MAX_BYTES) }, 1);
    expect(readSnapshot("big", 2)).toBeNull();
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("quota");
    });
    expect(() => saveSnapshot("vm", { a: 1 }, 1)).not.toThrow();
    vi.spyOn(localStorage, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    expect(readSnapshot("vm", 2)).toBeNull();
  });
});

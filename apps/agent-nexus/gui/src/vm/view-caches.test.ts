// road-to-stores-that-leave-with-their-owner 2.2: the view-model snapshots and
// the slow cache (session titles, summaries, doctor and tooling output) leave
// localStorage on sign-out and from Settings › Stored data; the app's own
// settings stay.
import { beforeEach, describe, expect, it } from "vitest";
import { installMemoryStorage } from "../redesign/engines/test-storage.js";
import { readSnapshot, saveSnapshot } from "./snapshot.js";
import { cachedDoctor, SHARED_KEY } from "./slow-cache.js";
import { clearViewCaches } from "./view-caches.js";

beforeEach(() => installMemoryStorage());

describe("clearViewCaches", () => {
  it("removes every snapshot and the slow cache, and leaves other keys alone", async () => {
    saveSnapshot("vm", { sessions: ["Release notes"] }, Date.now());
    saveSnapshot("v3-feeds", { a: 1 }, Date.now());
    await cachedDoctor(async () => ({ ok: true }));
    localStorage.setItem("agent-switch.theme", "dark");
    expect(localStorage.getItem(SHARED_KEY)).not.toBeNull();

    expect(clearViewCaches()).toBe(3);
    expect(readSnapshot("vm")).toBeNull();
    expect(readSnapshot("v3-feeds")).toBeNull();
    expect(localStorage.getItem(SHARED_KEY)).toBeNull();
    expect(localStorage.getItem("agent-switch.theme")).toBe("dark");
    expect(clearViewCaches()).toBe(0);
  });

  it("the slow cache's in-window copy goes too: the next read runs again", async () => {
    let runs = 0;
    const run = async () => ++runs;
    await cachedDoctor(run);
    await cachedDoctor(run);
    expect(runs).toBe(1);
    clearViewCaches();
    await cachedDoctor(run);
    expect(runs).toBe(2);
  });

  it("a missing or blocked storage never throws", () => {
    Object.defineProperty(globalThis, "localStorage", {
      value: {
        get length(): number {
          throw new Error("blocked");
        },
      },
      configurable: true,
    });
    expect(() => clearViewCaches()).not.toThrow();
  });
});

// The webview caches that hold text from the product's reads pass the credential
// check (privacy roadmap 2.2): a planted credential from the shared corpus is in
// no stored value, a failing check keeps nothing, and a check that passes
// everything lets the same value through (the positive control).
import { beforeEach, describe, expect, it, vi } from "vitest";

import googleRaw from "../../../../tests/fixtures/secrets/found/google-api-key.txt?raw";
import { installMemoryStorage } from "./redesign/engines/test-storage.js";

const ctl = vi.hoisted(() => ({ mode: "real" as "real" | "pass" | "throw" }));
vi.mock("../../src/vendor/secret-guard/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/vendor/secret-guard/index.js")>();
  return {
    ...real,
    guardWrite: (store: string, text: string) => {
      if (ctl.mode === "pass") return { ok: true, store };
      if (ctl.mode === "throw") throw new Error("boom");
      return real.guardWrite(store, text);
    },
  };
});

const { readSnapshot, saveSnapshot } = await import("./vm/snapshot.js");
const slow = await import("./vm/slow-cache.js");

// The shared corpus (tests/fixtures/secrets at the repository root); `{{cut}}` keeps scanners off the file.
const GOOGLE = /AIza\w+/.exec(googleRaw.split("{{cut}}").join(""))![0];
const NEEDLE = "FAKEfixtureNOTaREAL";

/** Both caches' stored values, as one text. */
function stored(): string {
  return ["agent-switch.snapshot.v1.vm", slow.SHARED_KEY].map((k) => localStorage.getItem(k) ?? "").join("\n");
}

beforeEach(() => {
  installMemoryStorage();
  slow.resetSlowCache();
  ctl.mode = "real";
});

describe("webview caches through the credential check", () => {
  it("the snapshot cache keeps no planted credential and drops an older copy", () => {
    saveSnapshot("vm", { sessions: [{ title: "fine" }] }, 1);
    expect(readSnapshot("vm", 2)).toEqual({ sessions: [{ title: "fine" }] });
    saveSnapshot("vm", { sessions: [{ title: `uses ${GOOGLE}` }] }, 3);
    expect(stored()).not.toContain(NEEDLE);
    expect(readSnapshot("vm", 4)).toBeNull();
  });

  it("the slow cache keeps no planted credential from doctor or tooling output", async () => {
    await slow.cachedDoctor(async () => ({ checks: [{ detail: `token ${GOOGLE}` }] }));
    expect(stored()).not.toContain(NEEDLE);
  });

  it("a failing check keeps nothing", () => {
    ctl.mode = "throw";
    saveSnapshot("vm", { sessions: [{ title: "fine" }] }, 1);
    expect(readSnapshot("vm", 2)).toBeNull();
    expect(stored()).toBe("\n");
  });

  it("positive control: a check that passes everything lets the value through", async () => {
    ctl.mode = "pass";
    saveSnapshot("vm", { sessions: [{ title: `uses ${GOOGLE}` }] }, 1);
    await slow.cachedDoctor(async () => ({ checks: [{ detail: `token ${GOOGLE}` }] }));
    expect(stored().split(NEEDLE).length - 1).toBe(2);
  });
});

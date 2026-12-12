/** What a held start says (road-to-environments-started-from-nexus 4.2): the product's capacity reading, in the window's language. */
import { afterEach, describe, expect, it } from "vitest";
import { setLangForTests, t } from "./i18n/index.js";
import { capacityReasonOf, heldStartOf, refusedCapacityOf } from "./environment-capacity.js";
import type { EnvironmentAnswer } from "./ipc.js";

afterEach(() => setLangForTests("en"));

const MACHINE_HOLD = { verdict: "hold", reason: "memory-low", source: "nexus", holds: true };
const ENGINE_HOLD = { verdict: "hold", reason: "the engine would have under 10% of its memory free" };
const GO = { verdict: "go", reason: "ok" };

describe("capacityReasonOf", () => {
  it("a machine hold names the reason code inside a translated sentence", () => {
    expect(capacityReasonOf({ verdict: "hold", wouldHold: ["the machine holds new starts (memory-low)"], machine: MACHINE_HOLD, engine: GO })).toBe("The machine is short of memory.");
    setLangForTests("de");
    expect(capacityReasonOf({ verdict: "hold", wouldHold: ["x"], machine: MACHINE_HOLD, engine: GO })).toBe("Der Rechner hat zu wenig Arbeitsspeicher.");
  });

  it("an engine hold says the engine's memory is nearly full, never the product's English sentence", () => {
    setLangForTests("de");
    const text = capacityReasonOf({ wouldHold: ["the engine would have under 10% of its memory free"], machine: GO, engine: ENGINE_HOLD });
    expect(text).toBe(t("environments.capacity.engine"));
    expect(text).not.toContain("engine would");
  });

  it("both holding say both", () => {
    expect(capacityReasonOf({ wouldHold: ["a", "b"], machine: MACHINE_HOLD, engine: ENGINE_HOLD })).toBe("The machine is short of memory. The container engine's memory is nearly full.");
  });

  it("a hold whose readings are not readable still says something; no hold says nothing", () => {
    expect(capacityReasonOf({ wouldHold: ["something"] })).toBe(t("environments.capacity.generic"));
    expect(capacityReasonOf({ wouldHold: [], machine: GO, engine: GO })).toBeNull();
    expect(capacityReasonOf({ machine: GO })).toBeNull();
    expect(capacityReasonOf(null)).toBeNull();
    expect(capacityReasonOf("hold")).toBeNull();
  });

  const heldFor = (reason: unknown) => capacityReasonOf({ wouldHold: ["a"], machine: { verdict: "hold", reason }, engine: GO });

  it("every memory code says memory, in both languages", () => {
    for (const code of ["memory-low", "cgroup-memory", "memory-pressure", "mac-pressure-warn", "mac-pressure-critical"]) {
      expect(heldFor(code), code).toBe("The machine is short of memory.");
    }
    setLangForTests("de");
    expect(heldFor("cgroup-memory")).toBe("Der Rechner hat zu wenig Arbeitsspeicher.");
  });

  it("load and processor codes say the machine is busy, in both languages", () => {
    for (const code of ["load-high", "cpu-pressure"]) expect(heldFor(code), code).toBe("The machine is busy.");
    setLangForTests("de");
    expect(heldFor("load-high")).toBe("Der Rechner ist stark ausgelastet.");
  });

  it("any other or unknown code says the generic sentence and never shows the code", () => {
    for (const code of ["hold-pending", "stale", "no-reading", "ok", "some-new-code", "a long English sentence", undefined, 7]) {
      const text = capacityReasonOf({ wouldHold: ["a"], machine: { verdict: "hold", reason: code }, engine: GO });
      expect(text, String(code)).toBe(t("environments.capacity.generic"));
      if (typeof code === "string") expect(text).not.toContain(code);
    }
  });
});

describe("heldStartOf / refusedCapacityOf", () => {
  const held = (capacity: unknown): EnvironmentAnswer => ({ ok: true, value: { contract: 1, capacity } });

  it("a start that would have held carries its reason; a clear one carries none", () => {
    expect(heldStartOf(held({ verdict: "hold", wouldHold: ["a"], machine: MACHINE_HOLD, engine: GO }))).toBe("The machine is short of memory.");
    expect(heldStartOf(held({ verdict: "go", wouldHold: [], machine: GO, engine: GO }))).toBeNull();
    expect(heldStartOf(held(null))).toBeNull();
    expect(heldStartOf({ ok: true, value: { contract: 1 } })).toBeNull();
    expect(heldStartOf({ ok: false, reason: "failed", message: "", code: 1 })).toBeNull();
  });

  it("an agent's refusal for capacity is 'Not started: <reason>'; any other refusal is not this", () => {
    const refused: EnvironmentAnswer = { ok: false, reason: "failed", message: "env is not started: the machine holds new starts (memory-low)", code: 3, detail: { exit: 3, needs: "capacity", capacity: { wouldHold: ["x"], machine: MACHINE_HOLD, engine: GO } } };
    expect(refusedCapacityOf(refused)).toBe("Not started: The machine is short of memory.");
    setLangForTests("de");
    expect(refusedCapacityOf(refused)).toBe("Nicht gestartet: Der Rechner hat zu wenig Arbeitsspeicher.");
    expect(refusedCapacityOf({ ...refused, detail: { needs: "something" } })).toBeNull();
    expect(refusedCapacityOf({ ...refused, detail: undefined })).toBeNull();
    expect(refusedCapacityOf({ ok: true, value: {} })).toBeNull();
  });

  it("a refusal for capacity whose readings cannot be read is still 'Not started', with the generic reason", () => {
    expect(refusedCapacityOf({ ok: false, reason: "failed", message: "m", code: 3, detail: { needs: "capacity" } })).toBe(`Not started: ${t("environments.capacity.generic")}`);
  });
});

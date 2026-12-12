/** The start dialog's weight estimate (road-to-environments-started-from-nexus 2.2), tied to the measured page. */
import { describe, expect, it } from "vitest";
import page from "../../../../docs/evidence/environment-baseline-reading.md?raw";
import contract from "../../../agent-environment/docs/contracts/environment.md?raw";
import { BASELINE_MIB, DEV_SERVER_MIB, estimateWeightMiB } from "./environment-weight.js";

const text = (s: string) => s.replace(/\r\n/g, "\n");

describe("estimateWeightMiB", () => {
  it("one environment with built assets and no watched dev server weighs the baseline", () => {
    expect(estimateWeightMiB({ switches: [] })).toBe(BASELINE_MIB);
    expect(estimateWeightMiB({ switches: [{ name: "assets", kind: "dev", value: "built" }, { name: "gps", kind: "switch", value: "off" }] })).toBe(BASELINE_MIB);
  });

  it("each dev server that watches adds its own", () => {
    const plan = { switches: [{ name: "web", kind: "dev", value: "watch" }, { name: "frontend", kind: "dev", value: "watch" }, { name: "search", kind: "stack", value: "own" }] };
    expect(estimateWeightMiB(plan)).toBe(BASELINE_MIB + 2 * DEV_SERVER_MIB);
  });

  it("a plan without switches reads as the baseline", () => {
    expect(estimateWeightMiB({})).toBe(BASELINE_MIB);
    expect(estimateWeightMiB({ switches: "nope" as never })).toBe(BASELINE_MIB);
  });

  it("the constants are the measured ones: 0.31 GiB without the queue worker, 803 MiB a web dev server after a compile", () => {
    expect(text(page)).toContain("without the queue worker **≈ 0.31 GiB**");
    expect(text(page)).toContain("the web dev server **803 MiB** after a compile");
    expect(text(contract)).toContain("an own watcher costs about 0.8 GiB");
    expect(BASELINE_MIB).toBe(Math.round(0.31 * 1024));
    expect(DEV_SERVER_MIB).toBe(803);
  });
});

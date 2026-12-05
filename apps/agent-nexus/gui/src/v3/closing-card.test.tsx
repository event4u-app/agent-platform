/** 5.8: the closing lines as a card — written by code, never from the worker's summary. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ClosingCard, type ClosingView } from "./closing-card.js";
import { setLangForTests } from "../i18n/index.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

/** The run's summary said "Nothing else changed"; code found the billing file anyway. */
const codeOnly: ClosingView = {
  textVersion: "closing-v1",
  source: "code",
  unrequested: ["src/billing/rounding.ts"],
  readings: [],
  alteredMeaning: [],
  process: [{ instruction: "tests", item: "u1", state: "not-met", count: 0 }],
  overall: null,
  status: { reviewer: "unavailable", unrequested: "enforced", process: "enforced" },
};

describe("closing card (5.8)", () => {
  it("verify: a run whose summary omits an unrequested file still ends with it named (en)", () => {
    render(<ClosingCard closing={codeOnly} />);
    const card = screen.getByRole("region", { name: "Result against the order" });
    expect(card.textContent).toContain("src/billing/rounding.ts");
    expect(card.textContent).toContain("Unrequested");
    expect(card.textContent).toContain("Not met: run the tests (0)");
    expect(card.textContent).toContain("Reviewer: unavailable — this run is not checked");
    expect(card.textContent).not.toContain("Nothing else changed");
  });

  it("verify: the same in German", () => {
    setLangForTests("de");
    render(<ClosingCard closing={codeOnly} />);
    const card = screen.getByRole("region", { name: "Ergebnis gegen den Auftrag" });
    expect(card.textContent).toContain("src/billing/rounding.ts");
    expect(card.textContent).toContain("Nicht verlangt");
    expect(card.textContent).toContain("Nicht erfüllt: Tests laufen lassen (0)");
    expect(card.textContent).toContain("Prüfer: nicht verfügbar – dieser Lauf ist nicht geprüft");
  });

  it("readings and altered meaning come from the verdict; departs says it waits in Needs you", () => {
    render(
      <ClosingCard
        closing={{
          ...codeOnly,
          source: "verdict",
          readings: ["'button' read as the export button"],
          alteredMeaning: [{ what: "rounding", before: "half up", after: "half even" }],
          process: [],
          overall: "departs",
          status: { reviewer: "enforced", unrequested: "enforced", process: "enforced" },
        }}
      />,
    );
    const card = screen.getByRole("region", { name: "Result against the order" });
    expect(card.textContent).toContain("'button' read as the export button");
    expect(card.textContent).toContain("rounding: half up → half even");
    expect(card.textContent).toContain("Departs from the order — waiting for you in Needs you");
    expect(card.textContent).not.toContain("unavailable");
  });

  it("an order that names no files: unrequested is unavailable, not an empty all-clear", () => {
    render(<ClosingCard closing={{ ...codeOnly, unrequested: [], status: { ...codeOnly.status, unrequested: "unavailable" } }} />);
    expect(screen.getByRole("region").textContent).toContain("Unrequested: cannot tell without a reviewer");
  });
});

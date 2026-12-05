/** 8.2: the session header shows taint and target. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TrustChip } from "./trust-chip.js";
import { setLangForTests } from "../i18n/index.js";

afterEach(() => {
  cleanup();
  setLangForTests("en");
});

describe("trust chip (8.2)", () => {
  it("a clean local session says so", () => {
    render(<TrustChip trust={{ taint: "clean", target: "local" }} />);
    const chip = screen.getByRole("status", { name: "Untrusted text: none · Target: local" });
    expect(chip.textContent).toBe("Clean · local");
  });

  it("a tainted session names the taint and the worst target (en)", () => {
    render(<TrustChip trust={{ taint: "tainted", target: "production" }} />);
    expect(screen.getByRole("status").textContent).toBe("Tainted · production");
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Untrusted text: entered this session · Target: production");
  });

  it("German, with no target yet", () => {
    setLangForTests("de");
    render(<TrustChip trust={{ taint: "suspected", target: null }} />);
    expect(screen.getByRole("status").textContent).toBe("Verdacht · kein Ziel");
    expect(screen.getByRole("status").getAttribute("aria-label")).toBe("Fremder Text: Verdacht auf Einschleusung · Ziel: noch keins");
  });
});

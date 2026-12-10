import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { CapacitySetting, PressureChip, PressureLine, waitReasonText } from "./capacity.js";
import { setLangForTests } from "../i18n/index.js";
import type { CapacityStatusJson } from "../ipc.js";

afterEach(() => (cleanup(), setLangForTests("en")));

const status = (over: Partial<CapacityStatusJson> = {}): CapacityStatusJson => ({
  verdict: "hold", reason: "memory-low", sampledAt: Date.parse("2026-12-10T10:00:00Z"), ageMs: 1000, stale: false, writer: { pid: 1, product: "agent-nexus" },
  hold: true, sample: {}, candidates: { r10: "go", r15: "go", r20: "hold" }, active: "r15", waiting: 2, ...over,
});

describe("waitReasonText", () => {
  it("words a known code in both languages and falls back for an unknown one", () => {
    expect(waitReasonText("memory-low")).toBe("the machine is short on memory");
    expect(waitReasonText("something-new")).toBe("waiting for room on this machine");
    expect(waitReasonText(undefined)).toBe("waiting for room on this machine");
    setLangForTests("de");
    expect(waitReasonText("load-high")).toBe("der Rechner ist stark ausgelastet");
  });

  it("has its own words for every code the CLI emits", () => {
    for (const lang of ["en", "de"] as const) {
      setLangForTests(lang);
      const generic = waitReasonText("something-new");
      for (const code of ["cpu-pressure", "mac-pressure-critical", "hold-pending"]) expect(waitReasonText(code), `${lang} ${code}`).not.toBe(generic);
    }
  });
});

describe("PressureChip", () => {
  it("shows nothing on go, on unknown or before a reading", () => {
    const { container, rerender } = render(<PressureChip status={status({ verdict: "go" })} />);
    expect(container.textContent).toBe("");
    rerender(<PressureChip status={status({ verdict: "unknown" })} />);
    expect(container.textContent).toBe("");
    rerender(<PressureChip status={null} />);
    expect(container.textContent).toBe("");
  });

  it("shows Machine busy with the waiting count and the reason on a hold", () => {
    render(<PressureChip status={status()} />);
    const chip = screen.getByRole("status");
    expect(chip.textContent).toContain("Machine busy");
    expect(chip.textContent).toContain("2 waiting");
    expect(chip.getAttribute("aria-label")).toBe("Machine busy: the machine is short on memory");
  });

  it("leaves the count out when nothing waits and reads one waiting in the singular", () => {
    const { rerender } = render(<PressureChip status={status({ waiting: 0 })} />);
    expect(screen.getByRole("status").textContent).not.toMatch(/waiting/);
    rerender(<PressureChip status={status({ waiting: 1 })} />);
    expect(screen.getByRole("status").textContent).toContain("1 waiting");
  });

  it("says readout only when the hold setting is off", () => {
    render(<PressureChip status={status({ hold: false })} />);
    const chip = screen.getByRole("status");
    expect(chip.textContent).toContain("readout only");
    expect(chip.getAttribute("data-shadow")).toBe("true");
  });

  it("is German with the German plural", () => {
    setLangForTests("de");
    const { rerender } = render(<PressureChip status={status({ waiting: 1 })} />);
    expect(screen.getByRole("status").textContent).toContain("Rechner ausgelastet");
    expect(screen.getByRole("status").textContent).toContain("1 wartet");
    rerender(<PressureChip status={status({ waiting: 3 })} />);
    expect(screen.getByRole("status").textContent).toContain("3 warten");
  });
});

describe("PressureLine (tray)", () => {
  it("shows when the machine holds, or when something waits, and not otherwise", () => {
    const { container, rerender } = render(<PressureLine status={status({ verdict: "go", waiting: 0 })} />);
    expect(container.textContent).toBe("");
    rerender(<PressureLine status={status({ verdict: "go", waiting: 2 })} />);
    expect(container.textContent).toContain("2 waiting");
    rerender(<PressureLine status={status({ verdict: "hold", waiting: 0 })} />);
    expect(container.textContent).toContain("Machine busy");
    rerender(<PressureLine status={status({ verdict: "unknown", waiting: 0 })} />);
    expect(container.textContent).toBe("");
  });
});

describe("CapacitySetting", () => {
  it("shows the switch from the read and flips it through capacity hold", async () => {
    const read = vi.fn().mockResolvedValue(status({ hold: false }));
    const set = vi.fn().mockResolvedValue({ hold: true });
    render(<CapacitySetting read={read} set={set} />);
    const sw = await screen.findByRole("switch", { name: "Hold agent starts while the machine is short" });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(sw);
    await waitFor(() => expect(set).toHaveBeenCalledWith(true));
    await waitFor(() => expect(sw.getAttribute("aria-checked")).toBe("true"));
  });

  it("is German and shows nothing when the CLI cannot answer", async () => {
    setLangForTests("de");
    const { container, rerender } = render(<CapacitySetting read={vi.fn().mockResolvedValue(status())} set={vi.fn()} />);
    await screen.findByRole("switch", { name: "Agent-Starts anhalten, solange der Rechner knapp ist" });
    rerender(<CapacitySetting read={vi.fn().mockRejectedValue(new Error("unknown command"))} set={vi.fn()} key="x" />);
    await waitFor(() => expect(container.textContent).toBe(""));
  });
});
